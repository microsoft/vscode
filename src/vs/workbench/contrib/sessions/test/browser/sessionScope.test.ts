/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun, constObservable, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { GITHUB_REMOTE_FILE_SCHEME, IChat, ISession, ISessionGitRepository, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { SessionScopeMatcher, SessionsInScope, SessionsListingScopeFilter } from '../../browser/sessionScope.js';
import { ISessionChangeEvent } from '../../common/sessionsProvider.js';
import { buildTestSession, buildTestWorkspace, getTestWorkspaceFile } from '../common/testSessionBuilder.js';
import { buildAgentHostChatWorkspace, buildAgentHostSessionWorkspace } from '../../common/agentHostSessionWorkspace.js';
import { Codicon } from '../../../../../base/common/codicons.js';

suite('SessionsListingScopeFilter', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A session working in the folder `/home/user/projects/<folder>`, which can move to another folder. */
	function createSession(id: string, folder: string): ISession & { readonly workspace: ISettableObservable<ISessionWorkspace | undefined> } {
		return { ...buildTestSession({ id, title: id }).session, workspace: observableValue<ISessionWorkspace | undefined>(id, buildTestWorkspace(folder)) };
	}

	test('reports a session entering the scope as added, one leaving it as changed, and every removal as removed', () => {
		const here = createSession('here', 'repo');
		const elsewhere = createSession('elsewhere', 'other');
		const hydrating = createSession('hydrating', 'other');
		const sessions = [here, elsewhere, hydrating];
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, changes.event));
		const ids = (list: readonly ISession[]) => list.map(session => session.sessionId).sort().join(',');
		const events: string[] = [];
		disposables.add(filter.onDidChangeSessions(e => events.push(`added=${ids(e.added)} removed=${ids(e.removed)} changed=${ids(e.changed)}`)));
		const listed: string[] = [ids(filter.getSessions())];

		// A session's workspace hydrates into the scope, without an event of its provider
		hydrating.workspace.set(buildTestWorkspace('repo'), undefined);
		listed.push(ids(filter.getSessions()));
		// Changes of hidden sessions are not reported, those of listed ones are
		changes.fire({ added: [], removed: [], changed: [elsewhere, here] });
		// The window's folder changes: the listed sessions are hidden, not removed
		folders.set([URI.file('/home/user/projects/other')], undefined);
		listed.push(ids(filter.getSessions()));
		// A removal of a hidden session is still reported, as an open of it can show it
		sessions.splice(sessions.indexOf(here), 1);
		changes.fire({ added: [], removed: [here], changed: [] });
		// Without folders, every session is listed
		folders.set([], undefined);
		listed.push(ids(filter.getSessions()));

		assert.deepStrictEqual({ listed, events }, {
			listed: ['here', 'here,hydrating', 'elsewhere', 'elsewhere,hydrating'],
			events: [
				'added=hydrating removed= changed=',
				'added= removed= changed=here',
				'added=elsewhere removed= changed=here,hydrating',
				'added= removed=here changed=',
				'added=hydrating removed= changed=',
			],
		});
	});

	test('reports a confirmed deletion after an out-of-scope session was removed', () => {
		const here = createSession('here', 'repo');
		const elsewhere = createSession('elsewhere', 'other');
		const sessions = [here, elsewhere];
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const folders = constObservable([URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, changes.event));
		const events: ISessionChangeEvent[] = [];
		disposables.add(filter.onDidChangeSessions(event => events.push(event)));

		sessions.pop();
		changes.fire({ added: [], removed: [elsewhere], changed: [] });
		const deleted = [{ sessionId: elsewhere.sessionId, chatResources: [elsewhere.resource] }];
		changes.fire({ added: [], removed: [], changed: [here], deleted });

		assert.deepStrictEqual(events, [
			{ added: [], removed: [elsewhere], changed: [] },
			{ added: [], removed: [], changed: [here], deleted },
		]);
	});

	test('forwards a deletion-only event', () => {
		const here = createSession('here', 'repo');
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const folders = constObservable([URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => [here], changes.event));
		const events: ISessionChangeEvent[] = [];
		disposables.add(filter.onDidChangeSessions(event => events.push(event)));

		const deleted = [{ sessionId: 'gone', chatResources: [URI.parse('test:///gone')] }];
		changes.fire({ added: [], removed: [], changed: [], deleted });

		assert.deepStrictEqual(events, [{ added: [], removed: [], changed: [], deleted }]);
	});

	test('lists the replacement of a session, as a change of its sessions only reports it, and matches it to the scope again', () => {
		const here = createSession('here', 'repo');
		const other = createSession('other', 'repo');
		const sessions: ISession[] = [here, other];
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, changes.event));
		const events: { readonly added: readonly ISession[]; readonly removed: readonly ISession[]; readonly changed: readonly ISession[] }[] = [];
		disposables.add(filter.onDidChangeSessions(e => events.push(e)));

		// A pending session committed under the same ID: another object, which comes as a change only
		const committed = createSession('here', 'repo');
		sessions[0] = committed;
		changes.fire({ added: [], removed: [], changed: [committed] });
		const listedCommitted = filter.getSessions().find(session => session.sessionId === 'here');
		// A replacement that works elsewhere leaves the scope
		const moved = createSession('other', 'elsewhere');
		sessions[1] = moved;
		changes.fire({ added: [], removed: [], changed: [moved] });

		assert.deepStrictEqual({
			listedCommitted: listedCommitted === committed,
			listed: filter.getSessions().map(session => session.sessionId),
			events: events.map(e => ({ added: e.added.length, removed: e.removed.length, changed: e.changed.map(session => session === committed ? 'committed' : session === other ? 'other' : session === moved ? 'moved' : 'stale') })),
		}, {
			listedCommitted: true,
			listed: ['here'],
			events: [{ added: 0, removed: 0, changed: ['committed'] }, { added: 0, removed: 0, changed: ['other'] }],
		});
	});

	test('lists the replacement of a hidden session that moves into the scope, and the session a draft graduates into', () => {
		const hidden = createSession('hidden', 'other');
		const draft = createSession('draft', 'repo');
		const sessions: ISession[] = [hidden];
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, changes.event));
		const listed = () => filter.getSessions().map(session => session === hidden ? 'hidden (stale)' : session === draft ? 'draft' : session.sessionId === 'hidden' ? 'hidden (replacement)' : session.sessionId);

		// A replacement under the same ID that works in the scope, reported as a change only
		const moved = createSession('hidden', 'repo');
		sessions[0] = moved;
		changes.fire({ added: [], removed: [], changed: [moved] });
		const afterMove = listed();
		// A draft is added and listed; its provider then drops it for the session it committed, with no change, and matches again
		sessions.push(draft);
		changes.fire({ added: [draft], removed: [], changed: [] });
		const withDraft = listed();
		sessions.splice(sessions.indexOf(draft), 1, createSession('committed', 'repo'));
		filter.rematch();

		assert.deepStrictEqual({ afterMove, withDraft, graduated: listed() }, {
			afterMove: ['hidden (replacement)'],
			withDraft: ['hidden (replacement)', 'draft'],
			graduated: ['hidden (replacement)', 'committed'],
		});
	});

	test('announces how it lists the sessions differently from those listed before it', () => {
		const here = createSession('here', 'repo');
		const elsewhere = createSession('elsewhere', 'other');
		const sessions = [here, elsewhere];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, Event.None));
		const ids = (list: readonly ISession[]) => list.map(session => session.sessionId).sort().join(',');
		const events: string[] = [];
		disposables.add(filter.onDidChangeSessions(e => events.push(`added=${ids(e.added)} removed=${ids(e.removed)} changed=${ids(e.changed)}`)));

		// From every session, as without a scope; from an earlier scope of the other folder; from the same sessions
		filter.announceFrom(sessions);
		filter.announceFrom([elsewhere]);
		filter.announceFrom([here]);

		assert.deepStrictEqual(events, [
			'added= removed= changed=elsewhere',
			'added=here removed= changed=elsewhere',
		]);
	});

	test('lists workspace-less quick chats only in an empty window, not in a window with folders, nor a session whose workspace is still hydrating until it arrives', () => {
		const quickChat: ISession = { ...createSession('quickChat', 'scratch'), workspace: observableValue<ISessionWorkspace | undefined>('quickChat', undefined), isQuickChat: constObservable(true) };
		const hydrating = { ...createSession('hydrating', 'repo'), isQuickChat: constObservable(false) };
		hydrating.workspace.set(undefined, undefined);
		const sessions = [quickChat, hydrating];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, Event.None));
		const ids = () => filter.getSessions().map(session => session.sessionId).sort().join(',');
		const listed: string[] = [ids()];

		// The hydrating session's workspace arrives, in the scope
		hydrating.workspace.set(buildTestWorkspace('repo'), undefined);
		listed.push(ids());
		// The window's folders are closed: an empty window lists every session
		folders.set([], undefined);
		listed.push(ids());

		assert.deepStrictEqual(listed, ['', 'hydrating', 'hydrating,quickChat']);
	});

	test('reports changes of sessions only for those it lists, without matching the sessions to the scope again', () => {
		const here = createSession('here', 'repo');
		const elsewhere = createSession('elsewhere', 'other');
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		let reads = 0;
		const filter = disposables.add(new SessionsListingScopeFilter({ folders: constObservable([URI.file('/home/user/projects/repo')]) }, () => { reads++; return [here, elsewhere]; }, changes.event));
		const events: string[] = [];
		disposables.add(filter.onDidChangeSessions(e => events.push(`added=${e.added.length} removed=${e.removed.length} changed=${e.changed.map(session => session.sessionId).join(',')}`)));
		const initialReads = reads;

		// Such as of the sessions' status as they stream
		changes.fire({ added: [], removed: [], changed: [here, elsewhere] });
		changes.fire({ added: [], removed: [], changed: [elsewhere] });
		const afterChanges = reads - initialReads;
		// A change of what the provider lists, such as as it hides another agent's sessions, matches them again
		changes.fire({ added: [], removed: [], changed: [] });

		assert.deepStrictEqual({ afterChanges, afterRequery: reads - initialReads, events }, {
			afterChanges: 0,
			afterRequery: 1,
			events: ['added=0 removed=0 changed=here'],
		});
	});

	test('lists the sessions on GitHub of the repositories of the folders\' origin, on any branch, and every session in an empty window', () => {
		const onGitHub = (id: string, path: string) => {
			const root = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path });
			return { ...buildTestSession({ id, title: id }).session, workspace: constObservable<ISessionWorkspace | undefined>({ ...buildTestWorkspace(id), folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }] }) };
		};
		const sessions = [onGitHub('main', '/Microsoft/VSCode/HEAD'), onGitHub('branch', '/microsoft/vscode/feature%2Fx'), onGitHub('other', '/microsoft/vscode-tools/HEAD'), createSession('local', 'repo')];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/elsewhere')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders, gitHubRepositories: constObservable(['microsoft/vscode']) }, () => sessions, Event.None));
		const listed = () => filter.getSessions().map(session => session.sessionId).sort();
		const scoped = listed();
		folders.set([], undefined);

		assert.deepStrictEqual({ scoped, emptyWindow: listed() }, {
			scoped: ['branch', 'main'],
			emptyWindow: ['branch', 'local', 'main', 'other'],
		});
	});

	test('lists a session that works in a folder of the scope, or whose root or repository is one, not by a project only inside one, by the path of a worktree alone, by a repository it shares with a listed session, nor by a worktree of its repository', () => {
		const folderOf = (path: string, root: string, repository?: string, workTree?: string) => ({ root: URI.file(root), workingDirectory: URI.file(path), name: path, description: undefined, gitRepository: repository ? upcastPartial<ISessionGitRepository>({ uri: URI.file(repository), workTreeUri: workTree ? URI.file(workTree) : undefined }) : undefined });
		const sessionOf = (id: string, folder: ReturnType<typeof folderOf>): ISession => ({ ...buildTestSession({ id, title: id }).session, workspace: constObservable<ISessionWorkspace | undefined>({ ...buildTestWorkspace(id), folders: [folder] }) });
		const sessions = [
			sessionOf('inRepository', folderOf('/work/repo', '/work/repo', '/work/repo')),
			sessionOf('inSubfolder', folderOf('/work/repo/src/app', '/work/repo/src/app', '/elsewhere/shared')),
			sessionOf('worktreeByRoot', folderOf('/work/repo.worktrees/feature', '/work/repo')),
			sessionOf('worktreeByRepository', folderOf('/work/repo.worktrees/fix', '/work/repo.worktrees/fix', '/work/repo')),
			// A project inside a folder of the scope, such as a package of a monorepo, is not one of the scope
			sessionOf('nestedProject', folderOf('/work/trees/pkg-x', '/work/repo/pkg', '/work/repo/pkg')),
			sessionOf('worktreePathOnly', folderOf('/work/repo.worktrees/draft', '/work/repo.worktrees/draft')),
			sessionOf('sharesRepository', folderOf('/elsewhere/clone', '/elsewhere/clone', '/elsewhere/shared')),
			sessionOf('worktreeOfScopeOnly', folderOf('/elsewhere/other', '/elsewhere/other', '/elsewhere/other', '/work/repo/src/tree')),
			sessionOf('elsewhere', folderOf('/elsewhere/repo', '/elsewhere/repo')),
		];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/work/repo')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, Event.None));
		const listed = () => filter.getSessions().map(session => session.sessionId).sort();
		const repositoryWindow = listed();
		// A window of a subfolder of the repository lists what works in that subfolder only
		folders.set([URI.file('/work/repo/src')], undefined);

		assert.deepStrictEqual({ repositoryWindow, subfolderWindow: listed() }, {
			repositoryWindow: ['inRepository', 'inSubfolder', 'worktreeByRepository', 'worktreeByRoot'],
			subfolderWindow: ['inSubfolder'],
		});
	});

	test('a session is in the scope by every folder its main chat sets itself, else by its main chat\'s first folder, not by the folders its other chats add, unless its main chat has none, also a legacy Copilot CLI session', () => {
		// Built as the agent-host provider builds them: the session's workspace from its project and working directories, its
		// main chat's from its own working directories, or the session's when it sets none, with each folder's GitHub info
		const options = { fallbackIcon: Codicon.folder, requiresWorkspaceTrust: true };
		const folderGitHubInfo = () => constObservable(undefined);
		const sessionOf = (id: string, project: string, workingDirectories: string[], mainChatWorkingDirectories?: string[]): ISession => {
			const built = buildTestSession({ id, title: id }).session;
			const workspace = buildAgentHostSessionWorkspace({ uri: URI.file(project), displayName: id }, workingDirectories.map(path => URI.file(path)), options, constObservable(undefined));
			const mainChatWorkspace = buildAgentHostChatWorkspace(workspace, mainChatWorkingDirectories?.map(path => URI.file(path)), folderGitHubInfo);
			const ownWorkingDirectories = constObservable(mainChatWorkingDirectories?.map(path => URI.file(path)));
			return { ...built, mainChat: constObservable({ ...built.mainChat.get(), workspace: constObservable(mainChatWorkspace), ownWorkingDirectories }), workspace: constObservable(workspace) };
		};
		const aphWorktree = '/work/aph.worktrees/update-docs-33abcbc0';
		const vscodeWorktree = '/work/vscode.worktrees/sync-docs';
		const sessions = [
			// The user's session: its main chat works in a worktree of another repository, a nested chat in one of the scope
			// folder's, with the main chat having the session's folders, or its own
			sessionOf('nestedChatInScope', '/work/aph', [aphWorktree, vscodeWorktree]),
			sessionOf('nestedChatInScopeMainChatOwnFolder', '/work/aph', [aphWorktree, vscodeWorktree], [aphWorktree]),
			sessionOf('mainChatSecondFolderInScope', '/work/aph', [aphWorktree, vscodeWorktree], [aphWorktree, vscodeWorktree]),
			sessionOf('mainChatInScopeWorktree', '/work/vscode', [vscodeWorktree, aphWorktree]),
			sessionOf('mainChatInScopeOwnFolder', '/work/vscode', [vscodeWorktree, aphWorktree], [vscodeWorktree]),
			// A main chat without a folder: the folders its other chats add place the session
			sessionOf('mainChatWithoutFolder', '/work/aph', [aphWorktree, vscodeWorktree], []),
			// A legacy Copilot CLI session, in a worktree of its repository, alone and once a chat it gained after its adoption
			// added a folder of another repository
			sessionOf('legacy', '/work/aph', [aphWorktree]),
			sessionOf('legacyAdopted', '/work/aph', [aphWorktree, vscodeWorktree]),
		];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/work/vscode')]);
		const filter = disposables.add(new SessionsListingScopeFilter({ folders }, () => sessions, Event.None));
		const listed = () => filter.getSessions().map(session => session.sessionId).sort();
		const vscodeWindow = listed();
		folders.set([URI.file('/work/aph')], undefined);

		assert.deepStrictEqual({ vscodeWindow, aphWindow: listed() }, {
			vscodeWindow: ['mainChatInScopeOwnFolder', 'mainChatInScopeWorktree', 'mainChatSecondFolderInScope', 'mainChatWithoutFolder'],
			aphWindow: ['legacy', 'legacyAdopted', 'mainChatSecondFolderInScope', 'mainChatWithoutFolder', 'nestedChatInScope', 'nestedChatInScopeMainChatOwnFolder'],
		});
	});

	test('matches a session to the scope again as its main chat, or its main chat\'s folders, change', () => {
		const options = { fallbackIcon: Codicon.folder, requiresWorkspaceTrust: true };
		const workspace = buildAgentHostSessionWorkspace({ uri: URI.file('/work/aph'), displayName: 'aph' }, [URI.file('/work/aph.worktrees/docs'), URI.file('/work/vscode.worktrees/sync')], options, constObservable(undefined));
		const mainChatWorkspaceOf = (workingDirectories: string[] | undefined) => buildAgentHostChatWorkspace(workspace, workingDirectories?.map(path => URI.file(path)), () => constObservable(undefined));
		const built = buildTestSession({ id: 'session', title: 'session' }).session;
		const mainChatWorkspace = observableValue<ISessionWorkspace | undefined>('mainChatWorkspace', mainChatWorkspaceOf(undefined));
		const mainChat = observableValue<IChat>('mainChat', { ...built.mainChat.get(), workspace: mainChatWorkspace });
		const session: ISession = { ...built, mainChat, workspace: constObservable(workspace) };
		const filter = disposables.add(new SessionsListingScopeFilter({ folders: constObservable([URI.file('/work/vscode')]) }, () => [session], Event.None));
		const listed: boolean[] = [filter.getSessions().length > 0];

		// Its main chat comes to work in the scope folder's worktree only
		mainChatWorkspace.set(mainChatWorkspaceOf(['/work/vscode.worktrees/sync']), undefined);
		listed.push(filter.getSessions().length > 0);
		// Another chat becomes its main chat, with the session's folders
		mainChat.set({ ...built.mainChat.get(), workspace: constObservable(mainChatWorkspaceOf(undefined)) }, undefined);
		listed.push(filter.getSessions().length > 0);

		assert.deepStrictEqual(listed, [false, true, false]);
	});
});

suite('SessionScopeMatcher', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('matches a window\'s workspace by the workspace file its sessions record, where its providers list them and in its Sessions list: a folder window has none of a workspace file, a workspace window only those of its own file', () => {
		const session = (id: string, folders: readonly [string, ...string[]], workspaceFile?: string): ISession => ({ ...buildTestSession({ id, title: id }).session, workspace: constObservable(buildTestWorkspace(folders[0], folders, undefined, { workspaceFile })) });
		// Recording no workspace file: one in a worktree of the folder's repository, one on GitHub in its repository, such as a Copilot Cloud session
		const located = (id: string, workingDirectory: URI): ISession => ({ ...buildTestSession({ id, title: id }).session, workspace: constObservable<ISessionWorkspace | undefined>({ ...buildTestWorkspace(id), folders: [{ root: workingDirectory, workingDirectory, name: id, description: undefined, gitRepository: upcastPartial<ISessionGitRepository>({ uri: URI.file('/home/user/projects/repo'), workTreeUri: workingDirectory }) }] }) });
		const sessions = [
			session('folder', ['repo']),
			located('worktree', URI.file('/home/user/projects/repo.worktrees/feature')),
			located('cloud', URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/microsoft/repo/main' })),
			// Created in a workspace file that includes the folder
			session('team-file', ['repo', 'tools'], 'team'),
			session('other-file', ['repo'], 'other'),
			// Created in the workspace file before it was renamed to `team`
			session('renamed-file', ['repo', 'tools'], 'old-team'),
		];
		const folders = observableValue<readonly URI[]>('folders', [URI.file('/home/user/projects/repo')]);
		const gitHubRepositories = constObservable(['microsoft/repo']);
		const workspaceFile = observableValue<URI | undefined>('workspaceFile', undefined);
		const previousWorkspaceFiles = observableValue<readonly URI[]>('previousWorkspaceFiles', []);
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const listing = disposables.add(new SessionsListingScopeFilter({ folders, gitHubRepositories, workspaceFile, previousWorkspaceFiles }, () => sessions, changes.event));
		const inList = new SessionsInScope(folders, gitHubRepositories, () => sessions, Event.None, extUriBiasedIgnorePathCase, workspaceFile, previousWorkspaceFiles);
		const read = () => ({ listed: listing.getSessions().map(s => s.sessionId).sort(), inList: [...inList.sessionIds.get() ?? []].sort() });
		const reader = disposables.add(autorun(reader => inList.sessionIds.read(reader)));

		const folderWindow = read();
		folders.set([URI.file('/home/user/projects/repo'), URI.file('/home/user/projects/tools')], undefined);
		transaction(tx => {
			workspaceFile.set(getTestWorkspaceFile('team'), tx);
			previousWorkspaceFiles.set([getTestWorkspaceFile('old-team')], tx);
		});
		const workspaceWindow = read();
		reader.dispose();

		assert.deepStrictEqual({ folderWindow, workspaceWindow }, {
			// Its repository's worktree and cloud sessions, which record no workspace file, stay
			folderWindow: { listed: ['cloud', 'folder', 'worktree'], inList: ['cloud', 'folder', 'worktree'] },
			// Also the session of its file under its former name
			workspaceWindow: { listed: ['renamed-file', 'team-file'], inList: ['renamed-file', 'team-file'] },
		});
	});

	test('places drafts by the working directories that match the scope only: a main chat\'s second folder in a worktree of the scope, not its first, and the session\'s folders when the main chat has none', () => {
		const options = { fallbackIcon: Codicon.folder, requiresWorkspaceTrust: true };
		const sessionOf = (id: string, workingDirectories: string[], mainChatWorkingDirectories?: string[]): ISession => {
			const built = buildTestSession({ id, title: id }).session;
			const workspace = buildAgentHostSessionWorkspace({ uri: URI.file('/work/aph'), displayName: id }, workingDirectories.map(path => URI.file(path)), options, constObservable(undefined));
			const mainChatWorkspace = buildAgentHostChatWorkspace(workspace, mainChatWorkingDirectories?.map(path => URI.file(path)), () => constObservable(undefined));
			return { ...built, mainChat: constObservable({ ...built.mainChat.get(), workspace: constObservable(mainChatWorkspace), ownWorkingDirectories: constObservable(mainChatWorkingDirectories?.map(path => URI.file(path))) }), workspace: constObservable(workspace) };
		};
		const sessions = [
			sessionOf('mainChatSecondFolderInScope', ['/work/aph.worktrees/docs', '/work/vscode.worktrees/sync'], ['/work/aph.worktrees/docs', '/work/vscode.worktrees/sync']),
			sessionOf('mainChatWithoutFolder', ['/work/aph.worktrees/notes', '/work/vscode.worktrees/fix'], []),
		];

		const drafts = new SessionScopeMatcher([URI.file('/work/vscode')], []).withWorkingDirectoriesOf(sessions, undefined);
		const paths = ['/work/vscode/src', '/work/vscode.worktrees/sync', '/work/vscode.worktrees/fix', '/work/aph.worktrees/docs', '/work/aph.worktrees/notes'];

		assert.deepStrictEqual(paths.filter(path => drafts.worksInScope(URI.file(path))), ['/work/vscode/src', '/work/vscode.worktrees/sync', '/work/vscode.worktrees/fix']);
	});

	test('places drafts on GitHub in the scope\'s repositories, such as Copilot Cloud drafts, once widened by working directories', () => {
		const gitHub = (path: string) => URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path });
		const drafts = new SessionScopeMatcher([URI.file('/work/vscode')], ['microsoft/vscode']).withWorkingDirectoriesOf([], undefined);
		const uris = [gitHub('/microsoft/vscode/main'), gitHub('/Microsoft/VSCode/feature/x'), gitHub('/microsoft/other/main'), URI.file('/work/vscode'), URI.file('/work/other')];

		assert.deepStrictEqual(uris.map(uri => drafts.worksInScope(uri)), [true, true, false, true, false]);
	});
});

suite('SessionsInScope', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('places drafts in the worktree of a session that a provider replaces under its ID', () => {
		const options = { fallbackIcon: Codicon.folder, requiresWorkspaceTrust: true };
		const sessionIn = (worktree: string): ISession => {
			const built = buildTestSession({ id: 'session', title: 'session' }).session;
			const workspace = buildAgentHostSessionWorkspace({ uri: URI.file('/work/vscode'), displayName: 'vscode' }, [URI.file(worktree)], options, constObservable(undefined));
			return { ...built, workspace: constObservable(workspace), mainChat: constObservable({ ...built.mainChat.get(), workspace: constObservable(buildAgentHostChatWorkspace(workspace, undefined, () => constObservable(undefined))) }) };
		};
		let sessions = [sessionIn('/work/vscode.worktrees/old')];
		const changes = disposables.add(new Emitter<ISessionChangeEvent>());
		const scope = new SessionsInScope(constObservable([URI.file('/work/vscode')]), constObservable([]), () => sessions, changes.event, extUriBiasedIgnorePathCase);
		const draft = URI.file('/work/vscode.worktrees/new/src');
		const placed: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { placed.push(scope.work.read(reader)?.worksInScope(draft)); }));

		// The provider replaces the session under its ID, now working in another worktree
		sessions = [sessionIn('/work/vscode.worktrees/new')];
		changes.fire({ added: [], removed: [], changed: sessions });

		assert.deepStrictEqual({ placed, sessionIds: [...scope.sessionIds.get() ?? []] }, { placed: [false, true], sessionIds: ['session'] });
	});
});
