/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as cp from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../../../base/common/async.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { getWorkingDirectoryScopeId } from '../../../common/agentHostWorkingDirectories.js';
import { buildBranchChangesetUri, buildFolderChangesetOwnerUri, buildRepositoryChangesetUriTemplate, buildSessionChangesetUri, buildUncommittedChangesetUri, ChangesetKind, expandRepositoryChangesetUriTemplate } from '../../../common/changesetUri.js';
import { ChangesetOperationTargetKind } from '../../../common/state/protocol/channels-changeset/commands.js';
import { ListSessionsResult, SubscribeResult } from '../../../common/state/protocol/commands.js';
import type { ChangesetContentChangedAction, SessionAddedParams, SessionSummaryChangedParams } from '../../../common/state/sessionActions.js';
import { PROTOCOL_VERSION } from '../../../common/state/protocol/version/registry.js';
import { AhpErrorCodes } from '../../../common/state/sessionProtocol.js';
import { ChangesetStatus, ROOT_STATE_URI, type Changeset, type ChangesetState, type ChatState, type SessionState } from '../../../common/state/sessionState.js';
import { defaultChatChannel } from '../hostDefaultChats.js';
import {
	dispatchTurnStarted,
	getAgentHostE2ETestTimeout,
	getActionEnvelope,
	IServerHandle,
	isActionNotification,
	nextSessionUri,
	startServer,
	stopServer,
	TestProtocolClient,
} from '../serverIntegrationTestHelpers.js';

const hasGit = (() => {
	try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

(hasGit ? suite : suite.skip)('Protocol WebSocket — Git-driven session changeset', function () {

	let server: IServerHandle;
	let client: TestProtocolClient;
	let tmpRoot: string;
	let userDataDir: string;

	suiteSetup(async function () {
		this.timeout(getAgentHostE2ETestTimeout(15_000, 60_000));
		userDataDir = mkdtempSync(join(tmpdir(), 'agent-host-proto-diff-user-data-'));
		server = await startServer({ userDataDir });
	});

	suiteTeardown(async function () {
		this.timeout(getAgentHostE2ETestTimeout(20_000, 50_000));
		await stopServer(server);
		rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});

	setup(async function () {
		this.timeout(getAgentHostE2ETestTimeout(10_000, 30_000));
		// Initialize a tmp git repo as the session's working directory.
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-proto-diff-'));
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		// The agent-host subprocess also needs an identity for its checkpoint commits.
		run('config', 'user.name', 'Agent Host Test');
		run('config', 'user.email', 'agent-host-test@example.com');
		writeFileSync(join(tmpRoot, 'seed.txt'), 'seed\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		client = new TestProtocolClient(server.port);
		await client.connect();
	});

	teardown(function () {
		client.close();
		if (tmpRoot) {
			try {
				rmSync(`${tmpRoot}.worktrees`, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
				// On Windows, freshly-spawned `git` child processes and the
				// agent host server may still hold handles on files under
				// `tmpRoot` (e.g. `.git/index`) when teardown runs, causing
				// `EBUSY`/`ENOTEMPTY`. `maxRetries` is Node's built-in
				// workaround for exactly this case.
				rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
			} catch {
				// Best-effort: leave the temp dir for the OS to clean up
				// rather than fail the test on a stale Windows file lock.
			}
		}
	});

	/** Reads a changeset once any in-flight computation has settled. */
	async function settledChangeset(channel: string): Promise<ChangesetState> {
		const isPending = (status: ChangesetStatus) => status === ChangesetStatus.Computing || status === ChangesetStatus.Recomputing;
		let snapshot = (await client.call<SubscribeResult>('subscribe', { channel })).snapshot!;
		while (isPending((snapshot.state as ChangesetState).status)) {
			const fromSeq = snapshot.fromSeq;
			await client.waitForNotification(n =>
				isActionNotification(n, 'changeset/statusChanged')
				&& getActionEnvelope(n).channel === channel
				&& getActionEnvelope(n).serverSeq > fromSeq
				&& !isPending((getActionEnvelope(n).action as { readonly status: ChangesetStatus }).status),
				getAgentHostE2ETestTimeout(10_000, 30_000),
			);
			snapshot = (await client.call<SubscribeResult>('subscribe', { channel })).snapshot!;
		}
		return snapshot.state as ChangesetState;
	}

	/** Waits until the chat that runs `turnId` completes it. */
	async function waitForTurnComplete(turnId: string): Promise<void> {
		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/turnComplete')
			&& (getActionEnvelope(n).action as { readonly turnId?: string }).turnId === turnId,
			getAgentHostE2ETestTimeout(10_000, 30_000),
		);
	}

	const changesetFileNames = (state: ChangesetState) => state.files.map(file => (file.edit.after?.uri ?? file.edit.before?.uri)?.split('/').pop());

	// Session Changes come only from tracked file-tool edits, so a terminal-driven
	// edit reaches Branch Changes through Git but never Session Changes.
	test('terminal-driven file edit lands in Branch Changes but not Session Changes', async function () {
		this.timeout(getAgentHostE2ETestTimeout(15_000, 90_000));

		// Create a session whose working directory is the tmp git repo.
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-git-diffs' });

		const workingDirectory = URI.file(tmpRoot).toString();
		await client.call('createSession', { channel: nextSessionUri(), provider: 'mock', workingDirectories: [workingDirectory] });

		const addedNotif = await client.waitForNotification(n =>
			n.method === 'root/sessionAdded'
		);
		const sessionUri = (addedNotif.params as SessionAddedParams).summary.resource;

		await client.call<SubscribeResult>('subscribe', { channel: sessionUri });
		// Changeset envelopes are scoped to their own channels, so the session
		// subscription does not receive Branch or Session Changes updates.
		const branchChangesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionUri, getWorkingDirectoryScopeId([workingDirectory])));
		const sessionChangesetUri = buildSessionChangesetUri(sessionUri);
		await client.call<SubscribeResult>('subscribe', { channel: defaultChatChannel(sessionUri) });
		await client.call<SubscribeResult>('subscribe', { channel: branchChangesetUri });
		await client.call<SubscribeResult>('subscribe', { channel: sessionChangesetUri });
		client.clearReceived();

		// Fire a turn that runs the `terminal-edit:<path>` mock prompt. The mock
		// agent writes the file via fs.writeFile (no ToolResultFileEditContent),
		// so only the git-driven Branch Changes can see it.
		const editedFile = join(tmpRoot, 'from-terminal.txt');
		dispatchTurnStarted(client, sessionUri, 'turn-1', `terminal-edit:${editedFile}`, 1);
		await waitForTurnComplete('turn-1');

		// Wait for a `changeset/contentChanged` action whose file list
		// includes the edited file. On macOS, git's `--show-toplevel`
		// resolves symlinks (/var → /private/var) so the URI may differ in
		// prefix; match by basename.
		const fileUri = (edit: ChangesetContentChangedAction['files'][number]['edit']) =>
			edit.after?.uri ?? edit.before?.uri;
		const notification = await client.waitForNotification(n => {
			if (!isActionNotification(n, 'changeset/contentChanged') || getActionEnvelope(n).channel !== branchChangesetUri) {
				return false;
			}
			return (getActionEnvelope(n).action as ChangesetContentChangedAction).files.some(f => {
				const u = fileUri(f.edit);
				return typeof u === 'string' && u.endsWith('/from-terminal.txt');
			});
		}, getAgentHostE2ETestTimeout(10_000, 30_000));
		const branchFile = (getActionEnvelope(notification).action as ChangesetContentChangedAction).files.find(f => fileUri(f.edit)?.endsWith('/from-terminal.txt'));
		const sessionChangeset = await settledChangeset(sessionChangesetUri);
		assert.deepStrictEqual({
			branch: { before: branchFile?.edit.before, hasAfter: !!branchFile?.edit.after },
			session: { status: sessionChangeset.status, files: changesetFileNames(sessionChangeset) },
		}, {
			branch: { before: undefined, hasAfter: true },
			session: { status: ChangesetStatus.Ready, files: [] },
		});
	});

	test('folder summary follows Session Changes and excludes terminal edits and pre-existing working-tree changes', async function () {
		this.timeout(getAgentHostE2ETestTimeout(15_000, 90_000));
		writeFileSync(join(tmpRoot, 'pre-existing.txt'), 'pre-existing change\n');
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-folder-summary' });
		const session = nextSessionUri();
		await client.call('createSession', {
			channel: session, provider: 'mock', workingDirectories: [URI.file(tmpRoot).toString()],
			config: { isolation: 'folder' },
		});
		const changeset = `${session}/changeset/session`;
		await client.call('subscribe', { channel: session });
		await client.call('subscribe', { channel: defaultChatChannel(session) });
		await client.call('subscribe', { channel: changeset });
		client.clearReceived();

		const editedFile = join(tmpRoot, 'session-edit.txt');
		dispatchTurnStarted(client, session, 'turn-folder-summary', `terminal-edit:${editedFile}`, 1);
		await waitForTurnComplete('turn-folder-summary');
		const sessionChangeset = await settledChangeset(changeset);
		const listed = await client.call<ListSessionsResult>('listSessions', { channel: ROOT_STATE_URI });

		assert.deepStrictEqual({
			edited: readFileSync(editedFile, 'utf8'),
			session: { status: sessionChangeset.status, files: changesetFileNames(sessionChangeset) },
			listedFiles: listed.items.find(item => item.resource === session)?.changes?.files ?? 0,
		}, {
			edited: 'edited-from-terminal\n',
			session: { status: ChangesetStatus.Ready, files: [] },
			listedFiles: 0,
		});
	});

	test('worktree summary matches Branch Changes including committed edits predating the session', async function () {
		this.timeout(getAgentHostE2ETestTimeout(30_000, 120_000));

		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot, stdio: 'pipe' });
		run('update-ref', 'refs/remotes/origin/main', 'main');
		run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
		run('checkout', '-q', '-b', 'feature/summary');
		writeFileSync(join(tmpRoot, 'seed.txt'), 'branch edit\nanother branch line\nthird branch line\n');
		writeFileSync(join(tmpRoot, 'committed.txt'), 'committed before session\nsecond committed line\n');
		run('add', '.');
		run('commit', '-q', '-m', 'branch edits before session');
		run('checkout', '-q', 'main');
		const worktree = join(`${tmpRoot}.worktrees`, 'summary');
		run('worktree', 'add', '-q', worktree, 'feature/summary');

		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-worktree-summary' });
		const session = nextSessionUri();
		await client.call('createSession', {
			channel: session, provider: 'mock', workingDirectories: [URI.file(worktree).toString()],
			config: { isolation: 'worktree', branch: 'main' },
		});
		const snapshot = await client.call<SubscribeResult>('subscribe', { channel: session });
		const state = snapshot.snapshot!.state as SessionState;
		assert.deepStrictEqual({
			isolation: state.config?.values.isolation,
			branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: worktree, encoding: 'utf8' }).trim(),
			linked: cp.execFileSync('git', ['rev-parse', '--git-dir'], { cwd: worktree, encoding: 'utf8' }).trim().replace(/\\/g, '/').includes('/worktrees/'),
		}, { isolation: 'worktree', branch: 'feature/summary', linked: true });

		const branchChangeset = buildBranchChangesetUri(buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([URI.file(worktree).toString()])));
		const sessionChangeset = `${session}/changeset/session`;
		await client.call('subscribe', { channel: branchChangeset });
		await client.call('subscribe', { channel: sessionChangeset });
		client.clearReceived();

		dispatchTurnStarted(client, session, 'turn-worktree-summary', `terminal-edit:${join(worktree, 'session-edit.txt')}`, 1);
		const branchNotification = await client.waitForNotification(n =>
			isActionNotification(n, 'changeset/contentChanged')
			&& getActionEnvelope(n).channel === branchChangeset
			&& (getActionEnvelope(n).action as ChangesetContentChangedAction).files.some(file => file.edit.after?.uri.endsWith('/session-edit.txt')),
			getAgentHostE2ETestTimeout(10_000, 30_000),
		);
		const branchFiles = (getActionEnvelope(branchNotification).action as ChangesetContentChangedAction).files;
		const sessionChangesetState = await settledChangeset(sessionChangeset);
		const fileStats = (files: ChangesetContentChangedAction['files']) => files.map(file => ({
			name: (file.edit.after?.uri ?? file.edit.before?.uri)?.split('/').pop(),
			additions: file.edit.diff?.added,
			deletions: file.edit.diff?.removed,
		})).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
		assert.deepStrictEqual({
			branch: fileStats(branchFiles),
			session: changesetFileNames(sessionChangesetState),
		}, {
			branch: [
				{ name: 'committed.txt', additions: 2, deletions: 0 },
				{ name: 'seed.txt', additions: 3, deletions: 1 },
				{ name: 'session-edit.txt', additions: 1, deletions: 0 },
			],
			session: [],
		});

		const changes = branchFiles.reduce((total, file) => ({
			additions: total.additions + (file.edit.diff?.added ?? 0),
			deletions: total.deletions + (file.edit.diff?.removed ?? 0),
			files: total.files + 1,
		}), { additions: 0, deletions: 0, files: 0 });
		const summary = await client.waitForNotification(n =>
			n.method === 'root/sessionSummaryChanged'
			&& (n.params as SessionSummaryChangedParams).session === session
			&& (n.params as SessionSummaryChangedParams).changes.changes?.files === changes.files,
			getAgentHostE2ETestTimeout(10_000, 30_000),
		);
		const listed = await client.call<ListSessionsResult>('listSessions', { channel: ROOT_STATE_URI });
		assert.deepStrictEqual({
			notified: (summary.params as SessionSummaryChangedParams).changes.changes,
			listed: listed.items.find(item => item.resource === session)?.changes,
		}, {
			notified: changes,
			listed: changes,
		});
	});
});

(hasGit ? suite : suite.skip)('Protocol WebSocket — changesets of each repository of a session of several', function () {

	let server: IServerHandle;
	let client: TestProtocolClient;
	let tmpRoot: string;
	let userDataDir: string;

	suiteSetup(async function () {
		this.timeout(getAgentHostE2ETestTimeout(15_000, 60_000));
		userDataDir = mkdtempSync(join(tmpdir(), 'agent-host-proto-repositories-user-data-'));
		server = await startServer({ userDataDir, env: { VSCODE_AGENT_HOST_MOCK_MULTIPLE_WORKING_DIRECTORIES: '1' } });
	});

	suiteTeardown(async function () {
		this.timeout(getAgentHostE2ETestTimeout(20_000, 50_000));
		await stopServer(server);
		rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});

	setup(async function () {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-proto-repositories-'));
		client = new TestProtocolClient(server.port);
		await client.connect();
	});

	teardown(function () {
		client.close();
		try {
			rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		} catch {
			// Best-effort, as a Windows file lock can outlive the test
		}
	});

	function createRepository(name: string): string {
		const root = join(tmpRoot, name);
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: root, stdio: 'pipe' });
		mkdirSync(root);
		run('init', '-q', '-b', 'main');
		run('config', 'user.name', 'Agent Host Test');
		run('config', 'user.email', 'agent-host-test@example.com');
		writeFileSync(join(root, 'README.md'), `# ${name}\n`);
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		return root;
	}

	interface IChangesetSnapshot {
		readonly operations: readonly string[];
		readonly files: readonly (string | undefined)[];
	}

	/** The changeset once it is computed and is as `expected`, or as it is after a while. */
	async function readChangeset(channel: string, expected: IChangesetSnapshot): Promise<IChangesetSnapshot & { readonly uris: readonly string[] }> {
		const isPending = (state: ChangesetState) => state.status === ChangesetStatus.Computing || state.status === ChangesetStatus.Recomputing;
		const read = async () => {
			const state = (await client.call<SubscribeResult>('subscribe', { channel })).snapshot!.state as ChangesetState;
			const uris = state.files.map(file => file.edit.after?.uri ?? file.edit.before?.uri ?? '').sort();
			return { state, uris, snapshot: { operations: (state.operations ?? []).map(operation => operation.id).sort(), files: uris.map(uri => uri.split('/').pop()) } };
		};
		let result = await read();
		for (let attempt = 0; (isPending(result.state) || JSON.stringify(result.snapshot) !== JSON.stringify(expected)) && attempt < 100; attempt++) {
			await timeout(100);
			result = await read();
		}
		return { ...result.snapshot, uris: result.uris };
	}

	const snapshotOf = ({ operations, files }: IChangesetSnapshot): IChangesetSnapshot => ({ operations, files });
	const uncommittedOf = (session: string, root: string) => buildUncommittedChangesetUri(buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([URI.file(root).toString()])));
	const withCommit = (...files: string[]): IChangesetSnapshot => ({ operations: ['commit', 'discard-changes'], files });
	const withoutCommit = (...files: string[]): IChangesetSnapshot => ({ operations: files.length ? ['discard-changes'] : [], files });

	async function runTerminalEdit(session: string, turnId: string, file: string): Promise<void> {
		dispatchTurnStarted(client, session, turnId, `terminal-edit:${file}`, 1);
		await client.waitForNotification(n => isActionNotification(n, 'chat/turnComplete') && (getActionEnvelope(n).action as { readonly turnId?: string }).turnId === turnId, getAgentHostE2ETestTimeout(10_000, 30_000));
	}

	test('a session on a folder with repositories inside it lists their Uncommitted changes, and each repository offers Commit on its own', async function () {
		this.timeout(getAgentHostE2ETestTimeout(30_000, 120_000));
		const [frontend, backend] = [createRepository('frontend'), createRepository('backend')];
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-nested-repository-commit' });
		const session = nextSessionUri();
		await client.call('createSession', { channel: session, provider: 'mock', workingDirectories: [URI.file(tmpRoot).toString()], config: { isolation: 'folder' } });
		await client.call('subscribe', { channel: session });
		const chat = defaultChatChannel(session);
		await client.call('subscribe', { channel: chat });
		for (const [turnId, root] of [['turn-frontend', frontend], ['turn-backend', backend]] as const) {
			await runTerminalEdit(session, turnId, join(root, 'README.md'));
		}
		// The repositories inside the folder are found in the background
		const catalogue = async () => ((await client.call<SubscribeResult>('subscribe', { channel: chat })).snapshot!.state as ChatState).changesets?.map(changeset => changeset.changeKind) ?? [];
		let kinds = await catalogue();
		for (let attempt = 0; !kinds.includes(ChangesetKind.Uncommitted) && attempt < 50; attempt++) {
			await timeout(100);
			kinds = await catalogue();
		}

		assert.deepStrictEqual({
			listsUncommitted: kinds.includes(ChangesetKind.Uncommitted),
			frontend: snapshotOf(await readChangeset(uncommittedOf(session, frontend), withCommit('README.md'))),
			backend: snapshotOf(await readChangeset(uncommittedOf(session, backend), withCommit('README.md'))),
			// The chat's has no Git state of its own, so offers no operation on the changes of every repository
			all: snapshotOf(await readChangeset(buildUncommittedChangesetUri(chat), { operations: [], files: ['README.md', 'README.md'] })),
		}, {
			listsUncommitted: true,
			frontend: withCommit('README.md'),
			backend: withCommit('README.md'),
			all: { operations: [], files: ['README.md', 'README.md'] },
		});
	});
	test('a session of several folders gives the repository of a folder other than the first its own Uncommitted changes, with Commit and Discard, as Git changes them', async function () {
		this.timeout(getAgentHostE2ETestTimeout(60_000, 180_000));
		const [frontend, backend] = [createRepository('frontend'), createRepository('backend')];
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-folder-repository-uncommitted' });
		const session = nextSessionUri();
		await client.call('createSession', { channel: session, provider: 'mock', workingDirectories: [frontend, backend].map(root => URI.file(root).toString()), config: { isolation: 'folder' } });
		await client.call('subscribe', { channel: session });
		await client.call('subscribe', { channel: defaultChatChannel(session) });
		await runTerminalEdit(session, 'turn-frontend', join(frontend, 'README.md'));
		await runTerminalEdit(session, 'turn-backend', join(backend, 'README.md'));
		const [ofFrontend, ofBackend] = [uncommittedOf(session, frontend), uncommittedOf(session, backend)];
		const steps: Record<string, { readonly frontend: IChangesetSnapshot; readonly backend: IChangesetSnapshot }> = {};
		const record = async (step: string, frontendExpected: IChangesetSnapshot, backendExpected: IChangesetSnapshot) => {
			steps[step] = { frontend: snapshotOf(await readChangeset(ofFrontend, frontendExpected)), backend: snapshotOf(await readChangeset(ofBackend, backendExpected)) };
		};

		await record('edited', withCommit('README.md'), withCommit('README.md'));
		// A change made outside a turn
		writeFileSync(join(backend, 'notes.md'), 'notes\n');
		await record('editedOutsideTurn', withCommit('README.md'), withCommit('README.md', 'notes.md'));
		// Discard one file of the second folder's repository
		const notes = (await readChangeset(ofBackend, withCommit('README.md', 'notes.md'))).uris.find(uri => uri.endsWith('/notes.md'))!;
		await client.call('invokeChangesetOperation', { channel: ofBackend, operationId: 'discard-changes', target: { kind: ChangesetOperationTargetKind.Resource, resource: notes } }, getAgentHostE2ETestTimeout(10_000, 30_000));
		await record('discarded', withCommit('README.md'), withCommit('README.md'));
		// A commit made outside the agent host
		cp.execFileSync('git', ['commit', '-q', '-am', 'backend edit'], { cwd: backend, stdio: 'pipe' });
		await record('committed', withCommit('README.md'), withoutCommit());

		assert.deepStrictEqual({ steps, notesExists: existsSync(join(backend, 'notes.md')) }, {
			steps: {
				edited: { frontend: withCommit('README.md'), backend: withCommit('README.md') },
				editedOutsideTurn: { frontend: withCommit('README.md'), backend: withCommit('README.md', 'notes.md') },
				discarded: { frontend: withCommit('README.md'), backend: withCommit('README.md') },
				committed: { frontend: withCommit('README.md'), backend: withoutCommit() },
			},
			notesExists: false,
		});
	});

	/** The state of `channel` once `ready` holds for it, or as it is after a while. */
	async function waitForState<T>(channel: string, ready: (state: T) => boolean): Promise<T> {
		let state = (await client.call<SubscribeResult>('subscribe', { channel })).snapshot!.state as T;
		for (let attempt = 0; !ready(state) && attempt < 100; attempt++) {
			await timeout(100);
			state = (await client.call<SubscribeResult>('subscribe', { channel })).snapshot!.state as T;
		}
		return state;
	}

	const templatesOf = (changesets: readonly Changeset[] | undefined) => (changesets ?? [])
		.filter(changeset => changeset.changeKind === ChangesetKind.Branch || changeset.changeKind === ChangesetKind.Uncommitted)
		.map(changeset => `${changeset.changeKind} ${changeset.uriTemplate}`);

	test('a client with repositoryChangesets gets each repository of a session of several folders, and its own changes and operations under its id', async function () {
		this.timeout(getAgentHostE2ETestTimeout(60_000, 180_000));
		const [frontend, backend] = [createRepository('frontend'), createRepository('backend')];
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-repository-changesets-folders', capabilities: { repositoryChangesets: {} } });
		const session = nextSessionUri();
		await client.call('createSession', { channel: session, provider: 'mock', workingDirectories: [frontend, backend].map(root => URI.file(root).toString()), config: { isolation: 'folder' } });
		const chat = defaultChatChannel(session);
		await client.call('subscribe', { channel: chat });
		await runTerminalEdit(session, 'turn-frontend', join(frontend, 'README.md'));
		await runTerminalEdit(session, 'turn-backend', join(backend, 'README.md'));
		const sessionState = await waitForState<SessionState>(session, state => state.repositories?.length === 2);
		const chatState = await waitForState<ChatState>(chat, state => state.repositories?.length === 2 && templatesOf(state.changesets).length === 2);
		const [ofFrontend, ofBackend] = sessionState.repositories!;
		const uncommitted = (id: string) => expandRepositoryChangesetUriTemplate(buildRepositoryChangesetUriTemplate(chat, ChangesetKind.Uncommitted), id);
		const branch = (id: string) => expandRepositoryChangesetUriTemplate(buildRepositoryChangesetUriTemplate(chat, ChangesetKind.Branch), id);

		const frontendChanges = snapshotOf(await readChangeset(uncommitted(ofFrontend.id), withCommit('README.md')));
		const backendChanges = await readChangeset(uncommitted(ofBackend.id), withCommit('README.md'));
		const backendBranch = await waitForState<ChangesetState>(branch(ofBackend.id), state => state.status === ChangesetStatus.Ready && state.files.length > 0);
		// Discarding through the repository's own changeset changes that repository only
		await client.call('invokeChangesetOperation', { channel: uncommitted(ofBackend.id), operationId: 'discard-changes', target: { kind: ChangesetOperationTargetKind.Resource, resource: backendChanges.uris[0] } }, getAgentHostE2ETestTimeout(10_000, 30_000));

		assert.deepStrictEqual({
			roots: sessionState.repositories!.map(repository => repository.root),
			chatIds: chatState.repositories!.map(repository => repository.id),
			chatTemplates: templatesOf(chatState.changesets),
			sessionTemplates: templatesOf(sessionState.changesets),
			frontend: frontendChanges,
			backend: snapshotOf(backendChanges),
			backendBranchFiles: backendBranch.files.map(file => (file.edit.after?.uri ?? file.edit.before?.uri)?.split('/').pop()),
			backendAfterDiscard: snapshotOf(await readChangeset(uncommitted(ofBackend.id), withoutCommit())),
			frontendAfterDiscard: snapshotOf(await readChangeset(uncommitted(ofFrontend.id), withCommit('README.md'))),
		}, {
			// Git's root of each folder's repository
			roots: [frontend, backend].map(root => URI.file(realpathSync(root)).toString()),
			chatIds: [ofFrontend.id, ofBackend.id],
			chatTemplates: [`branch ${chat}/changeset/branch/{repositoryId}`, `uncommitted ${chat}/changeset/uncommitted/{repositoryId}`],
			sessionTemplates: [`branch ${session}/changeset/branch/{repositoryId}`, `uncommitted ${session}/changeset/uncommitted/{repositoryId}`],
			frontend: withCommit('README.md'),
			backend: withCommit('README.md'),
			backendBranchFiles: ['README.md'],
			backendAfterDiscard: withoutCommit(),
			frontendAfterDiscard: withCommit('README.md'),
		});
	});

	test('a client with repositoryChangesets gets the repositories found in a folder, each with its own Uncommitted changes and Commit', async function () {
		this.timeout(getAgentHostE2ETestTimeout(30_000, 120_000));
		const [frontend, backend] = [createRepository('frontend'), createRepository('backend')];
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-repository-changesets-nested', capabilities: { repositoryChangesets: {} } });
		const session = nextSessionUri();
		await client.call('createSession', { channel: session, provider: 'mock', workingDirectories: [URI.file(tmpRoot).toString()], config: { isolation: 'folder' } });
		const chat = defaultChatChannel(session);
		await client.call('subscribe', { channel: chat });
		for (const [turnId, root] of [['turn-frontend', frontend], ['turn-backend', backend]] as const) {
			await runTerminalEdit(session, turnId, join(root, 'README.md'));
		}
		const chatState = await waitForState<ChatState>(chat, state => state.repositories?.length === 2);
		const uncommitted = (name: string) => expandRepositoryChangesetUriTemplate(buildRepositoryChangesetUriTemplate(chat, ChangesetKind.Uncommitted), chatState.repositories!.find(repository => repository.root.endsWith(`/${name}`))!.id);

		assert.deepStrictEqual({
			names: chatState.repositories!.map(repository => repository.root.split('/').pop()).sort(),
			frontend: snapshotOf(await readChangeset(uncommitted('frontend'), withCommit('README.md'))),
			backend: snapshotOf(await readChangeset(uncommitted('backend'), withCommit('README.md'))),
		}, {
			names: ['backend', 'frontend'],
			frontend: withCommit('README.md'),
			backend: withCommit('README.md'),
		});
	});

	test('an id that is not one of the owner\'s repositories gives an error state and keeps the subscription, and a client without repositoryChangesets keeps the static entries', async function () {
		this.timeout(getAgentHostE2ETestTimeout(30_000, 120_000));
		const [frontend, backend] = [createRepository('frontend'), createRepository('backend')];
		await client.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'test-repository-changesets-unknown' });
		const session = nextSessionUri();
		await client.call('createSession', { channel: session, provider: 'mock', workingDirectories: [frontend, backend].map(root => URI.file(root).toString()), config: { isolation: 'folder' } });
		const chat = defaultChatChannel(session);
		const chatState = await waitForState<ChatState>(chat, state => state.repositories?.length === 2 && templatesOf(state.changesets).length === 2);
		const unknown = expandRepositoryChangesetUriTemplate(buildRepositoryChangesetUriTemplate(chat, ChangesetKind.Uncommitted), 'unknown');
		const state = (await client.call<SubscribeResult>('subscribe', { channel: unknown })).snapshot!.state as ChangesetState;

		assert.deepStrictEqual({
			templates: templatesOf(chatState.changesets).filter(template => template.includes('{repositoryId}')),
			listsRepositories: chatState.repositories!.length,
			status: state.status,
			errorType: state.error?.errorType,
			errorCode: state.error?.errorCode,
			files: state.files,
		}, {
			templates: [],
			listsRepositories: 2,
			status: ChangesetStatus.Error,
			errorType: 'repositoryNotFound',
			errorCode: AhpErrorCodes.RepositoryNotFound,
			files: [],
		});
	});
});
