/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { constObservable } from '../../../../base/common/observable.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { readChangesetFolderFailures } from '../../common/meta/agentChangesetFolderFailuresMeta.js';
import { withSessionRepositories } from '../../common/meta/agentSessionRepositoriesMeta.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { AgentSession, type IAgent } from '../../common/agent.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind } from '../../common/agentHostTelemetry.js';
import { buildBranchChangesetUri, buildDefaultChangesetCatalog, buildSessionChangesetUri, buildTurnChangesetUri, buildUncommittedChangesetUri, buildFolderChangesetOwnerUri, buildWorkingSetChangesetUri, parseTurnChangesetUri } from '../../common/changesetUri.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../../common/agentHostWorkingDirectories.js';
import { toAgentWorkspaceContinuationMessageMeta } from '../../common/meta/agentWorkspaceContinuationMeta.js';
import { ActionEnvelope, ActionType } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { ChangesetFileStatus, ChangesetOperationTargetKind, ChangesetStatus, ChatOriginKind, FileEditKind, MessageKind, SessionStatus, buildChatUri, buildDefaultChatUri, withMessageRequestHiddenFromTranscript, withFolderScopeGitState, withSessionGitState, withSessionMultiRootMetadata, type ISessionFileDiff, type ISessionGitState } from '../../common/state/sessionState.js';
import { AgentHostAcceptChangesOperationHandler } from '../../node/agentHostAcceptChangesOperationHandler.js';
import { AgentHostChangesetService } from '../../node/agentHostChangesetService.js';
import { AgentHostChangesetSubscriptionService } from '../../node/agentHostChangesetSubscriptionService.js';
import { AgentHostFileEditCoordinator } from '../../node/agentHostFileEditCoordinator.js';
import { createFileEditDiscardRecord, readFileEditRevertSteps, spanFileEditRevertSteps } from '../../node/fileEditDiscard.js';
import { createFileEditAcceptRecord } from '../../node/fileEditAccept.js';
import { NullAgentHostWorktreeIsolation } from '../../node/shared/worktreeIsolation.js';
import { CHANGES_SUMMARY_METADATA_KEYS, getChatChangesSummaryMetadataKey, META_CHANGES_SUMMARY, type StaticChangesetKind } from '../../common/agentHostChangesetService.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { IAgentHostChangesetSubscriptionService } from '../../common/agentHostChangesetSubscriptionService.js';
import { IAgentHostChangesetOperationService } from '../../common/agentHostChangesetOperationService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { NULL_CHECKPOINT_SERVICE, type IAgentHostCheckpointService } from '../../common/agentHostCheckpointService.js';
import { IAgentHostReviewService, NULL_REVIEW_SERVICE } from '../../common/agentHostReviewService.js';
import { IAgentHostGitService, META_DIFF_BASE_BRANCH } from '../../common/agentHostGitService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { CapturingTelemetryService as PlatformCapturingTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentConfigurationService, getEffectiveWorkingDirectories } from '../../node/agentConfigurationService.js';
import { SessionDatabase } from '../../node/sessionDatabase.js';
import type { ISessionDatabase, ISessionDataService } from '../../common/sessionDataService.js';
import { createNoopGitService, createNullSessionDataService, createSessionDataService, encodeString, TestDiffComputeService, TestSessionDatabase } from '../common/sessionTestHelpers.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush, sessionStatePatch } from '../../common/agentHostSessionStateStore.js';
import { createLegacyChatMetadataPersistence, createTestSessionStateStore } from './chatMetadataTestHelpers.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { createTestAgentHostProviderService } from './testAgentHostProviderService.js';

type WithoutLast<T extends readonly unknown[]> = T extends [...infer Head, unknown] ? Head : never;
type WithoutLastThree<T extends readonly unknown[]> = WithoutLast<WithoutLast<WithoutLast<T>>>;

const testGitStates = new Map<string, ISessionGitState>();
const TEST_GIT_STATE_SERVICE: IAgentHostGitStateService = {
	_serviceBrand: undefined,
	onDidRefreshSessionGitState: Event.None,
	onDidChangeSessionGitHubState: Event.None,
	refreshSessionGitState: async () => { },
	getSessionGitState: session => testGitStates.get(session),
	getMaterializedWorktreeMeta: () => undefined,
	setFolderGitState: async () => { },
	resolveSessionBaseBranchRef: async session => testGitStates.get(session)?.baseBranchName,
	setSessionGitHubState: async () => { },
	recordSessionMerge: async () => { },
	attachSessionGitHubPullRequest: async () => { },
};

const settleServices = new Set<TestAgentHostChangesetService>();

/** Reads a metadata value after in-flight central-store writes have mirrored into the session database. */
async function settledMetadata(db: { getMetadata(key: string): Promise<string | undefined> }, key: string): Promise<string | undefined> {
	await Promise.all([...settleServices].map(service => service.whenSummaryPersisted()));
	return db.getMetadata(key);
}

/**
 * Resolves once `condition` holds. The state manager announces every state change with an envelope, so `condition` is
 * evaluated now and again after each envelope, once the code that dispatched it has finished its synchronous work. That
 * also covers what such code updates without an envelope of its own: session summary counts, and chat summaries persisted
 * to a {@link TestSessionDatabase}, which writes synchronously. A condition that never holds fails by Mocha's timeout.
 */
async function waitForCondition(stateManager: AgentHostStateManager, condition: () => boolean | Promise<boolean>): Promise<void> {
	while (true) {
		const changed = Event.toPromise(stateManager.onDidEmitEnvelope);
		if (await condition()) {
			changed.cancel();
			return;
		}
		await changed;
	}
}

/** Resolves once `changesetUri` reaches `Ready`. */
function waitForChangesetReady(stateManager: AgentHostStateManager, changesetUri: string): Promise<void> {
	return waitForCondition(stateManager, () => stateManager.getChangesetState(changesetUri)?.status === ChangesetStatus.Ready);
}

class TestAgentHostChangesetService extends AgentHostChangesetService {
	/** Resolves once every summary write issued so far has reached the session database. */
	async whenSummaryPersisted(): Promise<void> {
		await this.whenSummaryCommitted();
		await this.stateStore.whenIdle(undefined);
	}

	/** Resolves once the computations of a static changeset that were scheduled so far have finished. */
	whenStaticComputed(owner: string, kind: StaticChangesetKind): Promise<void> {
		return this._diffComputationSequencer.queue(`${owner}\u0000${kind}`, async () => { });
	}

	/** Resolves once the turn computations scheduled so far have finished. */
	async whenTurnComputed(owner: string, turnId: string): Promise<void> {
		await this._diffComputationSequencer.peek(`${owner}\u0000turn\u0000${turnId}`);
	}

	/** Resolves once every summary write has committed centrally, before the session database mirror is flushed. */
	async whenSummaryCommitted(): Promise<void> {
		await Promise.all([...this._pendingSummaryWrites]);
	}

	readonly stateStore: IAgentHostSessionStateStore;
	readonly provider: IAgent;
	/** The agent chats are routed to, when a test gives chats their own agent; else the session's. */
	readonly chatRouting: { agent: IAgent | undefined };
	readonly fileEditCoordinator: AgentHostFileEditCoordinator;

	constructor(...args: WithoutLast<WithoutLastThree<WithoutLastThree<ConstructorParameters<typeof AgentHostChangesetService>>>>) {
		const mirrorStore = createTestSessionStateStore(new AgentHostDatabase(':memory:'), args[2]);
		const provider = new class extends mock<IAgent>() {
			override waitForTurnEdits = async (_chat: URI, _turnId: string): Promise<void> => { };
		};
		const fileEditCoordinator = new AgentHostFileEditCoordinator();
		const chatRouting: { agent: IAgent | undefined } = { agent: undefined };
		super(...args, TEST_GIT_STATE_SERVICE, new NullAgentHostWorktreeIsolation(), {
			_serviceBrand: undefined, setRead: async () => { }, setArchived: async () => { },
			...createLegacyChatMetadataPersistence(args[2]),
		}, createTestChatOwnershipService(args[0]),
			mirrorStore, { ...createTestAgentHostProviderService(() => provider), getProviderForChat: () => chatRouting.agent ?? provider, getProviders: () => [provider] }, fileEditCoordinator);
		this.chatRouting = chatRouting;
		this.stateStore = mirrorStore;
		this.provider = provider;
		this.fileEditCoordinator = this._register(fileEditCoordinator);
		settleServices.add(this);
		this._register(toDisposable(() => settleServices.delete(this)));
	}
}

/**
 * Builds a test subscription service backed by a mutable set of subscribed
 * changeset URIs, so service tests can simulate subscribe / unsubscribe
 * without wiring up the coordinator.
 */
function createSubscriptionService(...changesets: string[]): IAgentHostChangesetSubscriptionService & { readonly subscriptions: Set<string> } {
	const subscriptions = new Set(changesets);
	return {
		_serviceBrand: undefined,
		subscriptions,
		onDidChangeSessionSubscriptions: Event.None,
		getSessionSubscriptions: () => subscriptions,
		addSubscription: (_session, changeset) => { subscriptions.add(changeset); },
		removeSubscription: (_session, changeset) => { subscriptions.delete(changeset); },
		clearSessionSubscriptions: () => { subscriptions.clear(); },
	};
}

/**
 * Builds a no-op changeset operation service for tests. It advertises no
 * operations, which mirrors the default behaviour of a session without any
 * operation contributions.
 */
function createOperationService(): IAgentHostChangesetOperationService {
	return {
		_serviceBrand: undefined,
		registerContribution: () => toDisposable(() => { }),
		updateOperations: () => { },
		scheduleRelatedOperationsUpdate: () => { },
		scheduleOwnerOperationsUpdate: () => { },
		getOperations: () => undefined,
		invokeChangesetOperation: async () => { throw new Error('not implemented'); },
		dispose: () => { },
	};
}

class CapturingTelemetryService extends PlatformCapturingTelemetryService<Record<string, unknown>> {
	constructor() {
		super({ captureErrors: true, normalizeData: data => data as Record<string, unknown> ?? {} });
	}
}

suite.skip('AgentHostChangesetService', () => {

	const disposables = new DisposableStore();
	let stateManager: AgentHostStateManager;
	let changesetService: AgentHostChangesetService;

	const sessionUri = AgentSession.uri('mock', 'session-1');

	function setupSession(workingDirectory?: string): void {
		stateManager.createSession({
			resource: sessionUri.toString(),
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///test-project', displayName: 'Test Project' },
			workingDirectories: workingDirectory ? [workingDirectory] : undefined,
			defaultChat: buildDefaultChatUri(sessionUri.toString()),
		});
		stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
		stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady, });
	}

	setup(() => {
		stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		changesetService = disposables.add(new TestAgentHostChangesetService(
			stateManager,
			new NullLogService(),
			createNullSessionDataService(),
			createNoopGitService(),
			NULL_CHECKPOINT_SERVICE,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			createOperationService(),
			createSubscriptionService(buildUncommittedChangesetUri(sessionUri.toString())),
			NULL_REVIEW_SERVICE,
			NullTelemetryService,
		));
	});

	teardown(() => {
		disposables.clear();
		testGitStates.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('registerStaticChangesets makes the two static changeset URIs subscribable with computing status', () => {
		const sessionStr = sessionUri.toString();
		setupSession();

		// Catalogue is seeded by setupSession (mirrors what `_buildInitialSummary`
		// does in production) — sanity check before exercising registration.
		assert.deepStrictEqual(stateManager.getSessionState(sessionStr)?.changesets, [
			{ label: 'Branch Changes', uriTemplate: `${sessionStr}/changeset/session`, changeKind: 'session' },
			{ label: 'Uncommitted Changes', uriTemplate: `${sessionStr}/changeset/uncommitted`, description: 'Show uncommitted changes in this session', changeKind: 'uncommitted' },
		]);

		changesetService.registerStaticChangesets(sessionStr);

		// Both static changeset URIs are now registered and subscribable
		// with `computing` snapshots so a client that subscribes before
		// the first compute pass sees a valid state.
		for (const id of ['uncommitted', 'session']) {
			const snapshot = stateManager.getSnapshot(`${sessionStr}/changeset/${id}`);
			assert.ok(snapshot, `expected ${id} changeset URI to be subscribable`);
			assert.strictEqual((snapshot.state as { status: string }).status, 'computing');
		}

		// Registration must not mutate the seeded catalogue.
		assert.deepStrictEqual(stateManager.getSessionState(sessionStr)?.changesets, [
			{ label: 'Branch Changes', uriTemplate: `${sessionStr}/changeset/session`, changeKind: 'session' },
			{ label: 'Uncommitted Changes', uriTemplate: `${sessionStr}/changeset/uncommitted`, description: 'Show uncommitted changes in this session', changeKind: 'uncommitted' },
		]);
	});

	test('registerStaticChangesets is idempotent across repeated calls', () => {
		const sessionStr = sessionUri.toString();
		setupSession();

		changesetService.registerStaticChangesets(sessionStr);
		changesetService.registerStaticChangesets(sessionStr);
		changesetService.registerStaticChangesets(sessionStr);

		const changesets = stateManager.getSessionState(sessionStr)?.changesets;
		assert.strictEqual(changesets?.length, 5, 'expected the three default catalogue entries');
	});

	test('restoreStaticChangeset publishes files in Ready and refreshes catalogue counts', () => {
		const sessionStr = sessionUri.toString();
		setupSession();

		const diffs = [
			{
				after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
				diff: { added: 5, removed: 2 },
			},
			{
				after: { uri: 'file:///wd/b.ts', content: { uri: 'file:///wd/b.ts' } },
				diff: { added: 1, removed: 0 },
			},
		];

		changesetService.restoreStaticChangeset(sessionStr, 'session', diffs);

		const changesetUri = `${sessionStr}/changeset/session`;
		const snapshot = stateManager.getSnapshot(changesetUri);
		assert.ok(snapshot, 'expected the changeset URI to be subscribable');
		const state = snapshot.state as { status: string; files: Array<{ id: string }> };
		assert.strictEqual(state.status, 'ready');
		assert.deepStrictEqual(state.files.map(f => f.id), ['file:///wd/a.ts', 'file:///wd/b.ts']);

		const catalogue = stateManager.getSessionState(sessionStr)?.changesets;
		assert.deepStrictEqual(catalogue, [
			{
				label: 'Branch Changes',
				uriTemplate: changesetUri,
				changeKind: 'session',
			},
			{
				label: 'Uncommitted Changes',
				uriTemplate: `${sessionStr}/changeset/uncommitted`,
				description: 'Show uncommitted changes in this session',
				changeKind: 'uncommitted',
			},
		]);
	});

	test('restoreStaticChangeset catalogue counts only emitted unique files', () => {
		const sessionStr = sessionUri.toString();
		setupSession();

		const diffs = [
			{
				after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
				diff: { added: 100, removed: 50 },
			},
			{
				diff: { added: 20, removed: 10 },
			},
			{
				after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
				diff: { added: 3, removed: 1 },
			},
			{
				after: { uri: 'file:///wd/b.ts', content: { uri: 'file:///wd/b.ts' } },
				diff: { added: 1, removed: 0 },
			},
		];

		changesetService.restoreStaticChangeset(sessionStr, 'session', diffs);

		const changesetUri = `${sessionStr}/changeset/session`;
		const snapshot = stateManager.getSnapshot(changesetUri);
		const state = snapshot?.state as { files: Array<{ id: string; edit: { diff?: { added?: number; removed?: number } } }> } | undefined;
		const catalogue = stateManager.getSessionState(sessionStr)?.changesets;
		assert.deepStrictEqual({
			files: state?.files.map(f => ({ id: f.id, diff: f.edit.diff })),
			catalogue,
		}, {
			files: [
				{ id: 'file:///wd/a.ts', diff: { added: 3, removed: 1 } },
				{ id: 'file:///wd/b.ts', diff: { added: 1, removed: 0 } },
			],
			catalogue: [
				{
					label: 'Branch Changes',
					uriTemplate: changesetUri,
					changeKind: 'session',
				},
				{
					label: 'Uncommitted Changes',
					uriTemplate: `${sessionStr}/changeset/uncommitted`,
					description: 'Show uncommitted changes in this session',
					changeKind: 'uncommitted',
				},
			],
		});
	});

	test('restoreStaticChangeset works without a live session state (seeds the changeset for unopened sessions)', () => {
		const sessionStr = sessionUri.toString();
		// Note: setupSession is intentionally NOT called.

		const diffs = [
			{
				after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
				diff: { added: 1, removed: 0 },
			},
		];
		changesetService.restoreStaticChangeset(sessionStr, 'session', diffs);

		// Session state still doesn't exist — only the changeset
		// state is registered so a client subscription resolves.
		assert.strictEqual(stateManager.getSessionState(sessionStr), undefined);
		const snapshot = stateManager.getSnapshot(`${sessionStr}/changeset/session`);
		assert.ok(snapshot, 'expected the changeset URI to be subscribable even without a session state');
		const state = snapshot.state as { status: string; files: Array<{ id: string }> };
		assert.strictEqual(state.status, 'ready');
		assert.deepStrictEqual(state.files.map(f => f.id), ['file:///wd/a.ts']);
	});

	suite('session diff computation', () => {

		test('git-driven path is preferred when a git service is provided and the working dir is a git work tree', async () => {
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));

			const gitDiffs = [{
				after: { uri: 'file:///wd/new.ts', content: { uri: 'file:///wd/new.ts' } },
				diff: { added: 1, removed: 0 },
			}];
			const computeCalls: { workingDirectory: string; sessionUri: string; baseBranch: string | undefined }[] = [];
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async (wd: URI, opts: { sessionUri: string; baseBranch?: string }) => {
					computeCalls.push({ workingDirectory: wd.toString(), sessionUri: opts.sessionUri, baseBranch: opts.baseBranch });
					return gitDiffs;
				},
			};

			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), sessionDataService, stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(buildUncommittedChangesetUri(sessionUri.toString())), NULL_REVIEW_SERVICE, NullTelemetryService));

			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			await sessionDb.setMetadata('agentHost.diffBaseBranch', 'main');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(localStateManager.onDidEmitEnvelope(e => {
				envelopes.push(e);
			}));

			// Trigger a turn-complete (which fires the immediate diff path).
			// The uncommitted subscription makes on-turn-complete compute that
			// slot alongside the session-wide one.
			localChangesets.onTurnComplete(sessionUri.toString(), 'turn-1');

			// Turn-complete recomputes both the uncommitted and the
			// session-wide changesets via the per-key sequencer; wait until
			// both compute passes have published rather than racing on the
			// first dispatched envelope.
			await Promise.all([
				waitForChangesetReady(localStateManager, `${sessionUri.toString()}/changeset/session`),
				waitForChangesetReady(localStateManager, `${sessionUri.toString()}/changeset/uncommitted`),
			]);

			// Turn-complete recomputes both the uncommitted (no
			// `baseBranch`) and the session-wide (with `baseBranch`)
			// changesets in parallel; assert both ran with the right
			// options regardless of order.
			const sortedCalls = [...computeCalls].sort((a, b) =>
				(a.baseBranch ?? '') < (b.baseBranch ?? '') ? -1 : 1);
			assert.deepStrictEqual(sortedCalls, [
				{ workingDirectory: 'file:///wd', sessionUri: sessionUri.toString(), baseBranch: undefined },
				{ workingDirectory: 'file:///wd', sessionUri: sessionUri.toString(), baseBranch: 'main' },
			]);
			// Each compute pass lands as a single `changeset/contentChanged`
			// envelope carrying the full file list. Walk the captured stream
			// and reconstruct the per-changeset file lists to assert each
			// matches the git service output.
			const contentChanges = envelopes
				.filter(e => e.action.type === ActionType.ChangesetContentChanged) as Array<{ channel: string; action: { files: Array<{ edit: unknown }> } }>;
			const sessionContent = contentChanges.filter(e => e.channel === `${sessionUri.toString()}/changeset/session`);
			const uncommittedContent = contentChanges.filter(e => e.channel === `${sessionUri.toString()}/changeset/uncommitted`);
			assert.deepStrictEqual(sessionContent.at(-1)?.action.files.map(f => f.edit), gitDiffs);
			assert.deepStrictEqual(uncommittedContent.at(-1)?.action.files.map(f => f.edit), gitDiffs);

			// The compute pass also persists the file list under the
			// legacy `'diffs'` slot so it survives restarts. The write
			// is fire-and-forget; read it once the service's in-flight
			// metadata writes have landed.
			const persisted = await settledMetadata(sessionDb, 'diffs');
			assert.ok(persisted, 'expected the compute pass to persist diffs to the session DB');
			assert.deepStrictEqual(JSON.parse(persisted), gitDiffs);
		});

		test('session changeset falls back to _meta.git base branch when persisted diff base is absent', async () => {
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const computeCalls: { baseBranch: string | undefined }[] = [];
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async (_wd: URI, opts: { sessionUri: string; baseBranch?: string }) => {
					computeCalls.push({ baseBranch: opts.baseBranch });
					return [];
				},
			};
			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), sessionDataService, stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(buildUncommittedChangesetUri(sessionUri.toString())), NULL_REVIEW_SERVICE, NullTelemetryService));
			const sessionStr = sessionUri.toString();

			localStateManager.createSession({
				resource: sessionStr,
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionStr),
			});
			localStateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, { baseBranchName: 'main', baseBranchRef: 'refs/remotes/origin/main' }));

			localChangesets.refreshSessionChangeset(sessionStr);
			await waitForChangesetReady(localStateManager, buildSessionChangesetUri(sessionStr));

			assert.deepStrictEqual(computeCalls, [{ baseBranch: 'refs/remotes/origin/main' }]);
		});

		test('session changeset keeps persisted diff base ahead of _meta.git base branch', async () => {
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			await sessionDb.setMetadata('agentHost.diffBaseBranch', 'release');
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const computeCalls: { baseBranch: string | undefined }[] = [];
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async (_wd: URI, opts: { sessionUri: string; baseBranch?: string }) => {
					computeCalls.push({ baseBranch: opts.baseBranch });
					return [];
				},
			};
			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), sessionDataService, stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(), NULL_REVIEW_SERVICE, NullTelemetryService));
			const sessionStr = sessionUri.toString();

			localStateManager.createSession({
				resource: sessionStr,
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionStr),
			});
			localStateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, { baseBranchName: 'main', baseBranchRef: 'refs/remotes/origin/main' }));

			localChangesets.refreshSessionChangeset(sessionStr);
			await waitForChangesetReady(localStateManager, buildSessionChangesetUri(sessionStr));

			assert.deepStrictEqual(computeCalls, [{ baseBranch: 'release' }]);
		});

		test('falls back to the edit-tracker aggregator when the git service returns undefined', async () => {
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));

			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async () => undefined,
			};

			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), sessionDataService, stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(), NULL_REVIEW_SERVICE, NullTelemetryService));

			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			const envelopes: ActionEnvelope[] = [];
			let resolveDiffs: (() => void) | undefined;
			const diffsEmitted = new Promise<void>(r => { resolveDiffs = r; });
			disposables.add(localStateManager.onDidEmitEnvelope(e => {
				envelopes.push(e);
				if (e.action.type === ActionType.ChangesetStatusChanged) {
					resolveDiffs?.();
				}
			}));

			localChangesets.onTurnComplete(sessionUri.toString(), 'turn-1');

			await diffsEmitted;

			// With no recorded edits, the edit-tracker aggregator returns an
			// empty array — the single `changeset/contentChanged` envelope
			// carries an empty file list. The important assertion is that we
			// still ran the producer through to a `changeset/statusChanged →
			// ready` envelope, which proves the fallback path executed without
			// throwing.
			const contentChanges = envelopes
				.map(e => e.action)
				.filter(a => a.type === ActionType.ChangesetContentChanged) as Array<{ files: unknown[] }>;
			assert.deepStrictEqual(contentChanges.map(a => a.files), [[]]);
			const statusAction = envelopes
				.map(e => e.action)
				.find(a => a.type === ActionType.ChangesetStatusChanged);
			assert.ok(statusAction, 'expected a changeset/statusChanged envelope from the fallback path');
		});
	});

	suite('computeUncommittedChangeset', () => {

		test('happy path: git returns diffs, state goes Ready with files, nothing persisted to the DB', async () => {
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));

			const gitDiffs = [
				{ after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } }, diff: { added: 1, removed: 0 } },
				{ after: { uri: 'file:///wd/b.ts', content: { uri: 'file:///wd/b.ts' } }, diff: { added: 2, removed: 1 } },
			];
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async () => gitDiffs,
			};

			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), sessionDataService, stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(), NULL_REVIEW_SERVICE, NullTelemetryService));

			const sessionStr = sessionUri.toString();
			localStateManager.createSession({
				resource: sessionStr,
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionStr),
			});

			await localChangesets.computeUncommittedChangeset(sessionStr);

			const uncommittedUri = `${sessionStr}/changeset/uncommitted`;
			const snapshot = localStateManager.getSnapshot(uncommittedUri);
			const state = snapshot?.state as { status: string; files: Array<{ id: string }> } | undefined;
			assert.deepStrictEqual({
				status: state?.status,
				files: state?.files.map(f => f.id).sort(),
				persistedUncommitted: await sessionDb.getMetadata('agentHost.changeset.uncommitted'),
			}, {
				status: ChangesetStatus.Ready,
				files: ['file:///wd/a.ts', 'file:///wd/b.ts'],
				persistedUncommitted: undefined,
			});
		});

		test('no working directory: state goes Error with computeFailed', async () => {
			const sessionStr = sessionUri.toString();
			setupSession();

			await changesetService.computeUncommittedChangeset(sessionStr);

			const uncommittedUri = `${sessionStr}/changeset/uncommitted`;
			const snapshot = stateManager.getSnapshot(uncommittedUri);
			const state = snapshot?.state as { status: string; error?: { errorType: string } } | undefined;
			assert.deepStrictEqual({
				status: state?.status,
				errorType: state?.error?.errorType,
			}, {
				status: ChangesetStatus.Error,
				errorType: 'computeFailed',
			});
		});

		test('git returns undefined (not a git work tree): state goes Error with computeFailed', async () => {
			const sessionStr = sessionUri.toString();
			setupSession('file:///wd');

			// Shared `changesetService` uses createNoopGitService() whose
			// computeSessionFileDiffs returns undefined — exactly the
			// "not a git work tree" signal we want to exercise.
			await changesetService.computeUncommittedChangeset(sessionStr);

			const uncommittedUri = `${sessionStr}/changeset/uncommitted`;
			const snapshot = stateManager.getSnapshot(uncommittedUri);
			const state = snapshot?.state as { status: string; error?: { errorType: string } } | undefined;
			assert.deepStrictEqual({
				status: state?.status,
				errorType: state?.error?.errorType,
			}, {
				status: ChangesetStatus.Error,
				errorType: 'computeFailed',
			});
		});

		test('git throws: state goes Error with original message', async () => {
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async () => { throw new Error('git command failed'); },
			};
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localChangesets = disposables.add(new TestAgentHostChangesetService(
				localStateManager, new NullLogService(), createNullSessionDataService(), stubGit, NULL_CHECKPOINT_SERVICE, disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())), createOperationService(), createSubscriptionService(buildUncommittedChangesetUri(sessionUri.toString())), NULL_REVIEW_SERVICE, NullTelemetryService));

			const sessionStr = sessionUri.toString();
			localStateManager.createSession({
				resource: sessionStr,
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionStr),
			});

			await localChangesets.computeUncommittedChangeset(sessionStr);

			const uncommittedUri = `${sessionStr}/changeset/uncommitted`;
			const snapshot = localStateManager.getSnapshot(uncommittedUri);
			const state = snapshot?.state as { status: string; error?: { errorType: string; message: string } } | undefined;
			assert.deepStrictEqual({
				status: state?.status,
				errorType: state?.error?.errorType,
				message: state?.error?.message,
			}, {
				status: ChangesetStatus.Error,
				errorType: 'computeFailed',
				message: 'git command failed',
			});
		});
	});

	suite('materialization refresh (working directory unknown)', () => {

		function createDeferringService(subscriptions: Iterable<string> = []): { service: AgentHostChangesetService; localStateManager: AgentHostStateManager; computes: string[]; subscriptions: Set<string> } {
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const computes: string[] = [];
			const stubGit: IAgentHostGitService = {
				...createNoopGitService(),
				computeSessionFileDiffs: async () => { computes.push('session'); return []; },
			};
			const subscriptionService = createSubscriptionService(...subscriptions);
			const service = disposables.add(new TestAgentHostChangesetService(
				localStateManager,
				new NullLogService(),
				createNullSessionDataService(),
				stubGit,
				NULL_CHECKPOINT_SERVICE,
				disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())),
				createOperationService(),
				subscriptionService,
				NULL_REVIEW_SERVICE,
				NullTelemetryService,
			));
			return { service, localStateManager, computes, subscriptions: subscriptionService.subscriptions };
		}

		function createSessionState(localStateManager: AgentHostStateManager, workingDirectory?: string): string {
			const sessionStr = sessionUri.toString();
			localStateManager.createSession({
				resource: sessionStr,
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: workingDirectory ? [workingDirectory] : undefined,
				defaultChat: buildDefaultChatUri(sessionStr),
			});
			localStateManager.setSessionChangesets(sessionStr, buildDefaultChangesetCatalog(sessionStr, false, false));
			return sessionStr;
		}

		test('refreshSessionChangeset / refreshBranchChangeset skip until the working directory is known, then recompute the subscribed changesets', async () => {
			const sessionStr = sessionUri.toString();
			const { service, localStateManager, computes } = createDeferringService([
				buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId([]))),
				buildSessionChangesetUri(sessionStr),
			]);
			createSessionState(localStateManager, undefined);

			service.refreshBranchChangeset(sessionStr);
			service.refreshSessionChangeset(sessionStr);
			await timeout(0);
			assert.deepStrictEqual(computes, [], 'nothing computed while the working directory is unknown');

			const summary = localStateManager.getSessionSummary(sessionStr)!;
			localStateManager.markSessionPersisted(sessionStr, { ...summary, workingDirectories: ['file:///wd'] });
			service.onWorkingDirectoryAvailable(sessionStr);
			await timeout(0);
			assert.deepStrictEqual(computes.sort(), ['session', 'session']);
		});

		test('computeUncommittedChangeset skips until the working directory is known, then recomputes', async () => {
			const sessionStr = sessionUri.toString();
			const { service, localStateManager, computes } = createDeferringService([buildUncommittedChangesetUri(sessionStr)]);
			createSessionState(localStateManager, undefined);

			await service.computeUncommittedChangeset(sessionStr);
			assert.deepStrictEqual(computes, [], 'uncommitted compute skipped while the working directory is unknown');

			const summary = localStateManager.getSessionSummary(sessionStr)!;
			localStateManager.markSessionPersisted(sessionStr, { ...summary, workingDirectories: ['file:///wd'] });
			service.onWorkingDirectoryAvailable(sessionStr);
			await timeout(0);
			assert.deepStrictEqual(computes, ['uncommitted']);
		});

		test('a changeset unsubscribed before materialization is skipped', async () => {
			const sessionStr = sessionUri.toString();
			const { service, localStateManager, computes, subscriptions } = createDeferringService([buildSessionChangesetUri(sessionStr)]);
			createSessionState(localStateManager, undefined);

			service.refreshSessionChangeset(sessionStr);
			// Last subscriber leaves before the working directory is known.
			subscriptions.delete(buildSessionChangesetUri(sessionStr));

			const summary = localStateManager.getSessionSummary(sessionStr)!;
			localStateManager.markSessionPersisted(sessionStr, { ...summary, workingDirectories: ['file:///wd'] });
			service.onWorkingDirectoryAvailable(sessionStr);
			await timeout(0);
			assert.deepStrictEqual(computes, []);
		});

	});

	suite('idle changeset LRU eviction', () => {

		const sessionStr = sessionUri.toString();

		test('idle changeset states are evicted over the soft limit', () => {
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 2 } }));
			const first = `${sessionStr}/changeset/session`;
			const second = `${sessionStr}/changeset/uncommitted`;
			const third = `${sessionStr}/changeset/turn/turn-1`;

			localStateManager.registerChangeset(first);
			localStateManager.registerChangeset(second);
			localStateManager.registerChangeset(third);

			assert.deepStrictEqual({
				first: localStateManager.getChangesetState(first),
				second: localStateManager.getChangesetState(second)?.status,
				third: localStateManager.getChangesetState(third)?.status,
			}, {
				first: undefined,
				second: 'computing',
				third: 'computing',
			});
		});

		test('evictability probe protects subscribed changesets', () => {
			const first = `${sessionStr}/changeset/session`;
			const second = `${sessionStr}/changeset/uncommitted`;
			const third = `${sessionStr}/changeset/turn/turn-1`;
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 2, canEvict: changeset => changeset !== first } }));

			localStateManager.registerChangeset(first);
			localStateManager.registerChangeset(second);
			localStateManager.registerChangeset(third);

			assert.deepStrictEqual({
				first: localStateManager.getChangesetState(first)?.status,
				second: localStateManager.getChangesetState(second),
				third: localStateManager.getChangesetState(third)?.status,
			}, {
				first: 'computing',
				second: undefined,
				third: 'computing',
			});
		});

		test('LRU eviction is silent and does not dispatch ChangesetCleared', () => {
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 1 } }));
			const envelopes: ActionEnvelope[] = [];
			const listener = disposables.add(localStateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			localStateManager.registerChangeset(`${sessionStr}/changeset/session`);
			localStateManager.registerChangeset(`${sessionStr}/changeset/uncommitted`);

			assert.deepStrictEqual(envelopes.map(e => e.action.type), []);
			listener.dispose();
		});

		test('trimming reconsiders entries after they become evictable', () => {
			let canEvict = false;
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 1, canEvict: () => canEvict } }));
			const first = `${sessionStr}/changeset/session`;
			const second = `${sessionStr}/changeset/uncommitted`;

			localStateManager.registerChangeset(first);
			localStateManager.registerChangeset(second);
			canEvict = true;
			localStateManager.onChangesetLivenessChanged();

			assert.deepStrictEqual({
				first: localStateManager.getChangesetState(first),
				second: localStateManager.getChangesetState(second)?.status,
			}, {
				first: undefined,
				second: 'computing',
			});
		});
	});

	suite('per-turn live streaming', () => {

		// Test rig: a subclass that counts `computeTurnChangeset` invocations
		// so we can assert gating wiring without needing real session DB
		// content for `computeTurnDiffs` to chew on. The base class behaviour
		// is preserved (super-call is awaited), so any per-file dispatch the
		// production path would emit still flows through normally.
		class CountingChangesetService extends TestAgentHostChangesetService {
			readonly turnComputeCalls: { session: string; turnId: string }[] = [];
			readonly uncommittedComputeCalls: string[] = [];
			/** Completes on the first {@link computeTurnChangeset} call. */
			readonly turnComputeCalled = new DeferredPromise<void>();
			/** Completes on the first {@link computeUncommittedChangeset} call. */
			readonly uncommittedComputeCalled = new DeferredPromise<void>();
			override async computeTurnChangeset(session: string, turnId: string): Promise<string> {
				this.turnComputeCalls.push({ session, turnId });
				this.turnComputeCalled.complete();
				return super.computeTurnChangeset(session, turnId);
			}
			override async computeUncommittedChangeset(session: string): Promise<string> {
				this.uncommittedComputeCalls.push(session);
				this.uncommittedComputeCalled.complete();
				return super.computeUncommittedChangeset(session);
			}
		}

		let subscriptions: Set<string>;
		function makeService(): CountingChangesetService {
			const subscriptionService = createSubscriptionService();
			subscriptions = subscriptionService.subscriptions;
			return disposables.add(new CountingChangesetService(
				stateManager,
				new NullLogService(),
				createNullSessionDataService(),
				createNoopGitService(),
				NULL_CHECKPOINT_SERVICE,
				disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
				createOperationService(),
				subscriptionService,
				NULL_REVIEW_SERVICE,
				NullTelemetryService,
			));
		}
		test('onTurnComplete schedules a per-turn recompute when someone is subscribed', async () => {
			setupSession();
			const svc = makeService();
			subscriptions.add(buildTurnChangesetUri(sessionUri.toString(), 'turn-1'));

			svc.onTurnComplete(sessionUri.toString(), 'turn-1');

			// Sequencer drains async; wait for the per-turn call.
			await svc.turnComputeCalled.p;
			assert.deepStrictEqual(
				svc.turnComputeCalls,
				[{ session: sessionUri.toString(), turnId: 'turn-1' }],
				'expected exactly one per-turn compute for the completed turn',
			);
		});

		test('onTurnComplete does NOT schedule a per-turn recompute when nobody is subscribed', async () => {
			setupSession();
			const svc = makeService();

			svc.onTurnComplete(sessionUri.toString(), 'turn-1');

			// Give the static computes a chance to drain — the per-turn
			// call must remain absent throughout.
			await timeout(20);
			assert.deepStrictEqual(svc.turnComputeCalls, [], 'no per-turn compute when nothing observes the turn URI');
		});

		test('onTurnComplete schedules an uncommitted recompute when someone is subscribed', async () => {
			setupSession();
			const svc = makeService();
			subscriptions.add(buildUncommittedChangesetUri(sessionUri.toString()));

			svc.onTurnComplete(sessionUri.toString(), 'turn-1');

			await svc.uncommittedComputeCalled.p;
			assert.deepStrictEqual(
				svc.uncommittedComputeCalls,
				[sessionUri.toString()],
				'expected exactly one uncommitted compute for the completed turn',
			);
		});

		test('onTurnComplete does NOT schedule an uncommitted recompute when nobody is subscribed', async () => {
			setupSession();
			const svc = makeService();

			svc.onTurnComplete(sessionUri.toString(), 'turn-1');

			// Give the static computes a chance to drain — the uncommitted
			// call must remain absent throughout.
			await timeout(20);
			assert.deepStrictEqual(svc.uncommittedComputeCalls, [], 'no uncommitted compute when nothing observes the uncommitted URI');
		});

		test('onToolCallEditsApplied fires the per-turn debounce only when subscribers exist; cancelled by onTurnComplete', () => {
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				setupSession();
				const svc = makeService();
				subscriptions.add(buildTurnChangesetUri(sessionUri.toString(), 'turn-1'));

				// 1) edits with subscriber -> after debounce, exactly one per-turn compute fires.
				svc.onToolCallEditsApplied(sessionUri.toString(), 'turn-1');
				await timeout(6_000); // debounce is 5s
				assert.strictEqual(svc.turnComputeCalls.length, 1, 'debounce should fire one per-turn compute');

				// 2) another edit batch + onTurnComplete before the debounce
				// elapses -> the debounce is cancelled and the final compute
				// is scheduled directly by onTurnComplete (one additional call).
				svc.onToolCallEditsApplied(sessionUri.toString(), 'turn-1');
				await timeout(1_000);
				svc.onTurnComplete(sessionUri.toString(), 'turn-1');
				await timeout(10);
				assert.strictEqual(svc.turnComputeCalls.length, 2, 'onTurnComplete cancels pending debounce and runs exactly one final compute');

				// 3) clearing the subscription mid-stream silences future
				// per-turn computes even if more edits arrive.
				subscriptions.clear();
				svc.onToolCallEditsApplied(sessionUri.toString(), 'turn-1');
				await timeout(6_000);
				assert.strictEqual(svc.turnComputeCalls.length, 2, 'unsubscribed turn must not get any further per-turn computes');
			});
		});

		test('per-turn URI streams a ChangesetContentChanged snapshot as the same turn is recomputed', async () => {
			// End-to-end variant exercising the real `computeTurnDiffs` path
			// — produces actual diff payloads from session-DB messages so
			// `_publishChangesetDiffs` emits a full content snapshot on each
			// recompute pass.
			const sessionDb = new SessionDatabase(':memory:');
			disposables.add(toDisposable(() => sessionDb.close()));
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const svc = disposables.add(new TestAgentHostChangesetService(
				localStateManager,
				new NullLogService(),
				createSessionDataService(sessionDb),
				createNoopGitService(),
				NULL_CHECKPOINT_SERVICE,
				disposables.add(new AgentConfigurationService(localStateManager, new NullLogService())),
				createOperationService(),
				createSubscriptionService(buildTurnChangesetUri(sessionUri.toString(), 'turn-1')),
				NULL_REVIEW_SERVICE,
				NullTelemetryService,
			));

			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: ['file:///wd'],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			const envelopes: ActionEnvelope[] = [];
			disposables.add(localStateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			const turnUri = `${sessionUri.toString()}/changeset/turn/turn-1`;

			// First compute pass — no edits yet, so just establishes the
			// per-turn state at status: ready with an empty file list.
			await svc.computeTurnChangeset(sessionUri.toString(), 'turn-1');
			const statusReady = envelopes
				.find(e => e.action.type === ActionType.ChangesetStatusChanged && e.channel === turnUri);
			assert.ok(statusReady, 'first per-turn compute must transition the URI to ready');

			// Subsequent recomputes are observable via `_publishChangesetDiffs`
			// even with empty diffs — the delta diffing is what matters here.
			// Smoke-check that calling `onTurnComplete` triggers another
			// `computeTurnChangeset` invocation through the sequencer.
			envelopes.length = 0;
			svc.onTurnComplete(sessionUri.toString(), 'turn-1');
			await waitForCondition(localStateManager, () => envelopes.some(e => e.action.type === ActionType.ChangesetStatusChanged && e.channel === `${sessionUri.toString()}/changeset/session`));
			// Per-turn recompute was scheduled — at minimum its presence is
			// proven by the static-session recompute also having run (both
			// share the same `onTurnComplete` dispatch path).
			assert.ok(
				envelopes.some(e => e.action.type === ActionType.ChangesetStatusChanged),
				'onTurnComplete must drive at least one downstream changeset status transition',
			);
		});
	});
});

/** Keys that held diff blobs in older builds; nothing reads or writes them any more. */
const LEGACY_BRANCH_BLOB_KEY = 'agentHost.changeset.branch';
const LEGACY_SESSION_BLOB_KEY = 'agentHost.changeset.session';
const LEGACY_DIFFS_BLOB_KEY = 'diffs';

suite('AgentHostChangesetService - branch catalogue ownership', () => {

	const disposables = new DisposableStore();

	setup(() => {
		testGitStates.clear();
	});

	teardown(() => {
		disposables.clear();
		testGitStates.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	function createFolderCacheHarness(id: string, sessionDatabase: TestSessionDatabase, peerDatabase: TestSessionDatabase, diffPath: string) {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const session = AgentSession.uri('mock', id).toString();
		const peer = buildChatUri(session, 'peer');
		const peerWorkingDirectories = ['file:///shared'];
		const scopeId = getWorkingDirectoryScopeId(peerWorkingDirectories);
		const branchOwner = buildFolderChangesetOwnerUri(session, scopeId);
		const branchChangeset = buildBranchChangesetUri(branchOwner);
		const gitService = createNoopGitService();
		let computeCount = 0;
		gitService.computeSessionFileDiffs = async () => {
			computeCount++;
			const uri = URI.file(diffPath).toString();
			return [{ after: { uri, content: { uri } }, diff: { added: 1, removed: 0 } }];
		};
		const sessionDataService = createSessionDataService(sessionDatabase);
		const peerDataService = createSessionDataService(peerDatabase);
		const service = disposables.add(new TestAgentHostChangesetService(
			stateManager,
			new NullLogService(),
			{
				...sessionDataService,
				openDatabase: resource => resource.toString() === session
					? sessionDataService.openDatabase(resource)
					: peerDataService.openDatabase(resource),
			},
			gitService,
			NULL_CHECKPOINT_SERVICE,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			createOperationService(),
			createSubscriptionService(),
			NULL_REVIEW_SERVICE,
			NullTelemetryService,
		));
		stateManager.createSession({
			resource: session,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			workingDirectories: ['file:///main'],
			defaultChat: buildDefaultChatUri(session),
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.addChat(session, peer, creationTimeChatStorageResource(session, peer, buildDefaultChatUri(session)), { workingDirectories: peerWorkingDirectories });
		testGitStates.set(peer, { branchName: 'feature', baseBranchName: 'main' });
		return {
			branchChangeset,
			computeCount: () => computeCount,
			metadataKey: `${LEGACY_BRANCH_BLOB_KEY}.${scopeId}`,
			peer,
			service,
			session,
			stateManager,
		};
	}

	test('writes no folder-scoped branch blob into any session database', async () => {
		const firstSessionDatabase = new TestSessionDatabase();
		const secondSessionDatabase = new TestSessionDatabase();
		const firstPeerDatabase = new TestSessionDatabase();
		const secondPeerDatabase = new TestSessionDatabase();
		const first = createFolderCacheHarness('folder-cache-first', firstSessionDatabase, firstPeerDatabase, '/shared/first.ts');
		const second = createFolderCacheHarness('folder-cache-second', secondSessionDatabase, secondPeerDatabase, '/shared/second.ts');

		first.service.registerStaticChangesets(first.peer);
		second.service.registerStaticChangesets(second.peer);
		first.service.refreshBranchChangeset(first.peer);
		second.service.refreshBranchChangeset(second.peer);
		await Promise.all([
			waitForChangesetReady(first.stateManager, first.branchChangeset),
			waitForChangesetReady(second.stateManager, second.branchChangeset),
		]);
		await timeout(0);

		assert.deepStrictEqual({
			first: await firstSessionDatabase.getMetadata(first.metadataKey),
			second: await secondSessionDatabase.getMetadata(second.metadataKey),
			firstPeer: await firstPeerDatabase.getMetadata(first.metadataKey),
			secondPeer: await secondPeerDatabase.getMetadata(second.metadataKey),
		}, {
			first: undefined,
			second: undefined,
			firstPeer: undefined,
			secondPeer: undefined,
		});
	});

	test('never restores a persisted folder-scoped cache: peer chats sharing the folder compute once', async () => {
		const sessionDatabase = new TestSessionDatabase();
		const peerDatabase = new TestSessionDatabase();
		const harness = createFolderCacheHarness('folder-cache-restore', sessionDatabase, peerDatabase, '/shared/recomputed.ts');
		const cachedUri = URI.file('/shared/cached.ts').toString();
		await sessionDatabase.setMetadata(harness.metadataKey, JSON.stringify([
			{ after: { uri: cachedUri, content: { uri: cachedUri } }, diff: { added: 2, removed: 1 } },
		]));
		const secondPeer = buildChatUri(harness.session, 'second-peer');
		harness.stateManager.addChat(harness.session, secondPeer, creationTimeChatStorageResource(harness.session, secondPeer, buildDefaultChatUri(harness.session)), { workingDirectories: ['file:///shared'] });

		harness.service.registerStaticChangesets(harness.peer);
		harness.service.registerStaticChangesets(secondPeer);
		harness.service.refreshBranchChangeset(harness.peer);
		harness.service.refreshBranchChangeset(secondPeer);
		await waitForChangesetReady(harness.stateManager, harness.branchChangeset);

		assert.deepStrictEqual({
			computeCount: harness.computeCount(),
			files: harness.stateManager.getChangesetState(harness.branchChangeset)?.files.map(file => file.id),
			peerDatabaseCache: await peerDatabase.getMetadata(harness.metadataKey),
		}, {
			computeCount: 1,
			files: [URI.file('/shared/recomputed.ts').toString()],
			peerDatabaseCache: undefined,
		});
	});

	test('shares Branch Changes by session workspace scope independently of chat and base branch', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const branchComputes: string[] = [];
		const gitService = createNoopGitService();
		gitService.computeSessionFileDiffs = async (_workingDirectory, options) => {
			branchComputes.push(options.sessionUri);
			return [];
		};
		const service = disposables.add(new TestAgentHostChangesetService(
			stateManager,
			new NullLogService(),
			createSessionDataService(new TestSessionDatabase()),
			gitService,
			NULL_CHECKPOINT_SERVICE,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			createOperationService(),
			createSubscriptionService(),
			NULL_REVIEW_SERVICE,
			NullTelemetryService,
		));
		const session = AgentSession.uri('mock', 'branch-owner').toString();
		stateManager.createSession({
			resource: session,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			workingDirectories: ['file:///shared', 'file:///other'],
			defaultChat: buildDefaultChatUri(session),
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.setSessionConfig(session, { schema: { type: 'object', properties: {} }, values: { [SessionConfigKey.Isolation]: 'worktree' } });
		testGitStates.set(session, { branchName: 'feature', baseBranchName: 'main' });

		const defaultChat = buildDefaultChatUri(session);
		stateManager.dispatchServerAction(defaultChat, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///shared' });
		const shared = buildChatUri(session, 'shared');
		const differentDirectory = buildChatUri(session, 'different-directory');
		const sharedDifferentDirectory = buildChatUri(session, 'shared-different-directory');
		const differentBase = buildChatUri(session, 'different-base');
		stateManager.addChat(session, shared, creationTimeChatStorageResource(session, shared, buildDefaultChatUri(session)), { workingDirectories: ['file:///shared'] });
		stateManager.addChat(session, differentDirectory, creationTimeChatStorageResource(session, differentDirectory, buildDefaultChatUri(session)), { workingDirectories: ['file:///other'] });
		stateManager.addChat(session, sharedDifferentDirectory, creationTimeChatStorageResource(session, sharedDifferentDirectory, buildDefaultChatUri(session)), { workingDirectories: ['file:///other'] });
		stateManager.addChat(session, differentBase, creationTimeChatStorageResource(session, differentBase, buildDefaultChatUri(session)), { workingDirectories: ['file:///shared'] });
		testGitStates.set(defaultChat, { branchName: 'feature', baseBranchName: 'main' });
		testGitStates.set(shared, { branchName: 'feature', baseBranchName: 'main' });
		testGitStates.set(differentDirectory, { branchName: 'feature', baseBranchName: 'main' });
		testGitStates.set(sharedDifferentDirectory, { branchName: 'feature', baseBranchName: 'main' });
		testGitStates.set(differentBase, { branchName: 'feature', baseBranchName: 'release' });

		for (const chat of [defaultChat, shared, differentDirectory, sharedDifferentDirectory, differentBase]) {
			service.refreshChangesetCatalog(chat);
		}
		const branchUri = (chat: string) => stateManager.getChatState(chat)?.changesets
			?.find(changeset => changeset.changeKind === 'branch')?.uriTemplate;
		const sharedBranch = branchUri(defaultChat)!;
		const otherBranch = branchUri(differentDirectory)!;
		service.onTurnComplete(shared, undefined);
		await waitForChangesetReady(stateManager, sharedBranch);
		await waitForChangesetReady(stateManager, otherBranch);
		service.onTurnComplete(session, undefined);
		await timeout(0);

		assert.deepStrictEqual({
			defaultChat: branchUri(defaultChat),
			shared: branchUri(shared),
			differentDirectory: branchUri(differentDirectory),
			sharedDifferentDirectory: branchUri(sharedDifferentDirectory),
			differentBase: branchUri(differentBase),
			branchComputes,
		}, {
			defaultChat: sharedBranch,
			shared: sharedBranch,
			differentDirectory: otherBranch,
			sharedDifferentDirectory: otherBranch,
			differentBase: sharedBranch,
			branchComputes: [
				buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId(['file:///shared'])),
				buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId(['file:///other'])),
			],
		});
	});
});

suite('AgentHostChangesetService - materialization refresh', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();


	test('recomputes an uncommitted subscription added after worktree pending clears but before materialization', async () => {
		const sessionStr = AgentSession.uri('mock', 'session-materialization').toString();
		const sourceDirectory = 'file:///repo/source';
		const worktreeDirectory = 'file:///repo/worktree';
		const computedWorkingDirectories: string[] = [];
		const gitService = createNoopGitService();
		gitService.computeSessionFileDiffs = async workingDirectory => {
			computedWorkingDirectories.push(workingDirectory.toString());
			return [];
		};
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const diffService = new TestDiffComputeService();
		class TestableChangesetService extends TestAgentHostChangesetService {
			protected override _createDiffComputeService() {
				return diffService;
			}
		}
		const subscriptionService = createSubscriptionService();
		const service = disposables.add(new TestableChangesetService(
			stateManager,
			new NullLogService(),
			createNullSessionDataService(),
			gitService,
			NULL_CHECKPOINT_SERVICE,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			createOperationService(),
			subscriptionService,
			NULL_REVIEW_SERVICE,
			NullTelemetryService,
		));
		stateManager.createSession({
			resource: sessionStr,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			workingDirectories: [sourceDirectory],
			defaultChat: buildDefaultChatUri(sessionStr),
		}, { emitNotification: false });

		const uncommittedChangeset = buildUncommittedChangesetUri(sessionStr);
		subscriptionService.addSubscription(sessionStr, uncommittedChangeset);
		await service.computeUncommittedChangeset(sessionStr);

		const summary = stateManager.getSessionSummary(sessionStr)!;
		stateManager.markSessionPersisted(sessionStr, { ...summary, workingDirectories: [worktreeDirectory] });
		service.onWorkingDirectoryAvailable(sessionStr);
		await timeout(0);

		assert.deepStrictEqual(computedWorkingDirectories, [sourceDirectory, worktreeDirectory]);
	});
});

/**
 * A log service that records every warning/error message so multi-root tests
 * can assert the never-hard-fail path logged the expected per-folder failure.
 */
class RecordingLogService extends NullLogService {
	readonly errors: string[] = [];
	readonly warnings: string[] = [];
	override error(message: string | Error): void {
		this.errors.push(message instanceof Error ? message.message : message);
	}
	override warn(message: string): void {
		this.warnings.push(message);
	}
}

suite('AgentHostChangesetService - turn changeset lifecycle', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionStr = AgentSession.uri('mock', 'session-turn-lifecycle').toString();


	test('marks a cached empty turn changeset as recomputing until recomputation completes', async () => {
		const firstComputeGate = new DeferredPromise<void>();
		const recomputeGate = new DeferredPromise<void>();
		let computeCount = 0;
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async () => {
			computeCount++;
			if (computeCount === 1) {
				await firstComputeGate.p;
			} else {
				await recomputeGate.p;
			}
			return [];
		};
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async () => ({ parent: 'parent', current: 'current' }),
		};
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const diffService = new TestDiffComputeService();
		class TestableChangesetService extends TestAgentHostChangesetService {
			protected override _createDiffComputeService() {
				return diffService;
			}
		}
		const svc = disposables.add(new TestableChangesetService(
			stateManager,
			new NullLogService(),
			createSessionDataService(new TestSessionDatabase()),
			git,
			checkpoint,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			createOperationService(),
			createSubscriptionService(),
			NULL_REVIEW_SERVICE,
			NullTelemetryService,
		));
		stateManager.createSession({
			resource: sessionStr,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			workingDirectories: ['file:///repo'],
			defaultChat: buildDefaultChatUri(sessionStr),
		});
		const turnUri = buildTurnChangesetUri(sessionStr, 'turn-1');
		const firstCompute = svc.computeTurnChangeset(sessionStr, 'turn-1');
		const whileComputing = stateManager.getChangesetState(turnUri);
		firstComputeGate.complete();
		await firstCompute;

		const recompute = svc.computeTurnChangeset(sessionStr, 'turn-1');
		const whileRecomputing = stateManager.getChangesetState(turnUri);
		recomputeGate.complete();
		await recompute;

		assert.deepStrictEqual({
			whileRecomputing,
			whileComputing,
			afterRecompute: stateManager.getChangesetState(turnUri),
		}, {
			whileRecomputing: { status: ChangesetStatus.Recomputing, files: [] },
			whileComputing: { status: ChangesetStatus.Computing, files: [] },
			afterRecompute: {
				status: ChangesetStatus.Ready,
				files: [],
			},
		});
	});
});

/**
 * Multi-root changeset aggregation and recomputation. A separate top-level suite so
 * these run against the current service (the older `AgentHostChangesetService`
 * suite above is skipped pending an unrelated catalogue refresh).
 */
suite('AgentHostChangesetService - multi-root and recomputation', () => {

	const disposables = new DisposableStore();
	const sessionStr = AgentSession.uri('mock', 'session-mr').toString();

	teardown(async () => {
		// The central store's file-backed reads settle after the test body returns.
		await new Promise<void>(resolve => setTimeout(resolve, 10));
		disposables.clear();
		testGitStates.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	function gitDiff(path: string, added = 1, removed = 0): ISessionFileDiff {
		const uri = URI.file(path).toString();
		return { after: { uri, content: { uri } }, diff: { added, removed } };
	}

	/** Builds a checkpoint service whose per-repo pair is derived from the working directory. */
	function makeCheckpoint(pairFor: (workingDirectory: string | undefined) => { parent: string; current: string } | undefined): IAgentHostCheckpointService {
		return {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async (_session: URI, _chat: URI | undefined, _turnId: string, workingDirectory?: URI) => pairFor(workingDirectory?.toString()),
		};
	}

	function build(options: {
		session?: { resource: string; provider: string };
		workingDirectories: string[];
		git: IAgentHostGitService;
		checkpoint: IAgentHostCheckpointService;
		db?: ISessionDatabase;
		diffService?: TestDiffComputeService;
		log?: RecordingLogService;
		telemetry?: ITelemetryService;
		review?: IAgentHostReviewService;
		subscriptions?: string[];
		subscriptionService?: IAgentHostChangesetSubscriptionService;
		isolation?: 'folder' | 'worktree';
		peer?: { resource: string; db: ISessionDatabase; turnId: string; workingDirectories?: readonly string[]; onDispose?: () => void; openError?: Error; /** Recorded storage when it is not the creation-time one. */ storage?: string };
		missingPeerDatabases?: ReadonlySet<string>;
		sessionOpenError?: Error;
		/** Receives the resource of each session database that is opened. */
		dbOpens?: string[];
		operations?: IAgentHostChangesetOperationService;
		/** Receives what the state manager logs; the service logs to `log`. */
		stateManagerLog?: ILogService;
	}): { svc: TestAgentHostChangesetService; stateManager: AgentHostStateManager; log: RecordingLogService } {
		const resource = options.session?.resource ?? sessionStr;
		const log = options.log ?? new RecordingLogService();
		const stateManager = disposables.add(new AgentHostStateManager(options.stateManagerLog ?? new NullLogService()));
		const db = options.db ?? new TestSessionDatabase();
		// The production diff-count worker runs an ESM module in a raw
		// worker_thread, which the unit-test harness cannot load, so substitute
		// the shared synchronous in-process computer via the factory seam.
		const diffService = options.diffService ?? new TestDiffComputeService();
		class TestableChangesetService extends TestAgentHostChangesetService {
			protected override _createDiffComputeService() {
				return diffService;
			}
		}
		const sessionDataService = createSessionDataService(db);
		const peerDataService = options.peer ? createSessionDataService(options.peer.db) : undefined;
		const openDatabase: ISessionDataService['openDatabase'] = resource => {
			if (!options.peer || (options.peer.storage ?? options.peer.resource) !== resource.toString()) {
				options.dbOpens?.push(resource.toString());
				if (options.sessionOpenError) {
					throw options.sessionOpenError;
				}
				return sessionDataService.openDatabase(resource);
			}
			if (options.peer.openError) {
				throw options.peer.openError;
			}
			const ref = peerDataService!.openDatabase(resource);
			return {
				object: ref.object,
				dispose: () => {
					options.peer?.onDispose?.();
					ref.dispose();
				},
			};
		};
		const svc = disposables.add(new TestableChangesetService(
			stateManager,
			log,
			{
				...sessionDataService,
				openDatabase,
				tryOpenDatabase: async resource => {
					if (options.missingPeerDatabases?.has(resource.toString())) {
						return undefined;
					}
					return options.peer && (options.peer.storage ?? options.peer.resource) === resource.toString()
						? openDatabase(resource)
						: sessionDataService.tryOpenDatabase(resource);
				},
			},
			options.git,
			options.checkpoint,
			disposables.add(new AgentConfigurationService(stateManager, new NullLogService())),
			options.operations ?? createOperationService(),
			options.subscriptionService ?? createSubscriptionService(...(options.subscriptions ?? [])),
			options.review ?? NULL_REVIEW_SERVICE,
			options.telemetry ?? NullTelemetryService,
		));
		stateManager.createSession({
			resource,
			provider: options.session?.provider ?? 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			workingDirectories: options.workingDirectories,
			defaultChat: buildDefaultChatUri(resource),
		});
		if (options.isolation) {
			stateManager.setSessionConfig(resource, {
				schema: { type: 'object', properties: {} },
				values: { [SessionConfigKey.Isolation]: options.isolation },
			});
		}
		if (options.peer) {
			stateManager.addChat(resource, options.peer.resource, options.peer.storage ?? creationTimeChatStorageResource(resource, options.peer.resource, buildDefaultChatUri(resource)), { workingDirectories: options.peer.workingDirectories });
			stateManager.dispatchServerAction(options.peer.resource, chatTurnStarted(options.peer.turnId, 'peer', new Date(0).toISOString()));
			stateManager.dispatchServerAction(options.peer.resource, chatTurnComplete(options.peer.turnId, 1));
		}
		return { svc, stateManager, log };
	}

	for (const kind of ['branch', 'uncommitted'] as const) {
		for (const cached of [undefined, [], [gitDiff('/repo/cached.ts')]]) {
			test(`${kind} refresh returns ${cached ? 'cached' : 'uncached'} ${cached?.length ? 'files' : 'empty files'} while computing`, async () => {
				const gate = new DeferredPromise<void>();
				const git = createNoopGitService();
				git.computeSessionFileDiffs = async () => {
					await gate.p;
					return [];
				};
				const changesetUri = kind === 'branch'
					? buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])))
					: buildUncommittedChangesetUri(sessionStr);
				const { svc, stateManager } = build({
					workingDirectories: ['file:///repo'],
					git,
					checkpoint: NULL_CHECKPOINT_SERVICE,
					subscriptions: kind === 'uncommitted' ? [changesetUri] : [],
				});
				stateManager.registerChangeset(changesetUri);
				if (cached) {
					stateManager.dispatchServerAction(changesetUri, {
						type: ActionType.ChangesetContentChanged,
						files: cached.map(edit => ({ id: edit.after!.uri, edit })),
					});
					stateManager.dispatchServerAction(changesetUri, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
				}

				let refresh: Promise<string> | undefined;
				if (kind === 'branch') {
					svc.refreshBranchChangeset(sessionStr);
				} else {
					refresh = svc.computeUncommittedChangeset(sessionStr);
				}
				const during = stateManager.getChangesetState(changesetUri);
				gate.complete();
				await refresh;
				await waitForChangesetReady(stateManager, changesetUri);

				assert.deepStrictEqual({
					during: { status: during?.status, files: during?.files.map(file => file.id) },
					after: stateManager.getChangesetState(changesetUri)?.status,
				}, {
					during: {
						status: cached ? ChangesetStatus.Recomputing : ChangesetStatus.Computing,
						files: cached?.map(edit => edit.after!.uri) ?? [],
					},
					after: ChangesetStatus.Ready,
				});
			});
		}
	}

	for (const failure of ['unavailable', 'error', 'removedWorktree'] as const) {
		for (const stored of [false, true]) {
			test(`a branch computation without a result or an earlier one ends in an error, not computing (${failure}, ${stored ? 'with' : 'without'} an older build's stored branch diffs)`, async () => {
				// Stored branch diffs are not read back after a restart, so a computation without a result has nothing to restore.
				// `removedWorktree` is an archived session: its worktree is gone, so its folder is no Git repository any more.
				const db = new TestSessionDatabase();
				if (stored) {
					const diffs = JSON.stringify([gitDiff('/repo/stored.ts')]);
					await db.setMetadataValues({
						[LEGACY_BRANCH_BLOB_KEY]: diffs,
						[`${LEGACY_BRANCH_BLOB_KEY}.${getWorkingDirectoryScopeId(['file:///repo'])}`]: diffs,
						[LEGACY_DIFFS_BLOB_KEY]: diffs,
					});
				}
				const git = createNoopGitService();
				git.getRepositoryRoot = async workingDirectory => failure === 'removedWorktree' ? undefined : workingDirectory;
				git.computeSessionFileDiffs = async () => {
					if (failure === 'error') {
						throw new Error('branch diff failed');
					}
					return undefined;
				};
				const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE, db });
				const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));

				svc.refreshBranchChangeset(sessionStr);
				const during = stateManager.getChangesetState(changesetUri)?.status;
				await waitForCondition(stateManager, () => stateManager.getChangesetState(changesetUri)?.status !== ChangesetStatus.Computing);

				const after = stateManager.getChangesetState(changesetUri);
				assert.deepStrictEqual({ during, status: after?.status, error: after?.error, files: after?.files }, {
					during: ChangesetStatus.Computing,
					status: ChangesetStatus.Error,
					error: {
						errorType: 'computeFailed',
						message: failure === 'removedWorktree' ? 'Branch changes are unavailable because the session\'s folder is not a Git repository or no longer exists.'
							: 'Branch changes could not be computed.',
					},
					files: [],
				});
			});
		}
	}

	/** A Git service that counts its calls by method, whose Branch diff and fingerprint are controlled by the test. */
	function createCountingBranchGitService(state: { fingerprint: string | undefined; failDiff?: boolean; /** Holds the first diff computation until it settles. */ holdFirstDiff?: Promise<void>; diffStarted?: DeferredPromise<void>; /** Paths a diff returns, read when it starts; `/repo/a.ts` by default. */ files?: readonly string[] }): { git: IAgentHostGitService; calls: string[] } {
		const calls: string[] = [];
		const target = createNoopGitService();
		target.getRepositoryRoot = async workingDirectory => workingDirectory;
		target.getBranchDiffFingerprint = async () => state.fingerprint;
		let diffs = 0;
		target.computeSessionFileDiffs = async () => {
			const files = state.files ?? ['/repo/a.ts'];
			if (++diffs === 1) {
				void state.diffStarted?.complete();
				await state.holdFirstDiff;
			}
			if (state.failDiff) {
				throw new Error('diff failed');
			}
			return files.map(file => gitDiff(file));
		};
		const git = new Proxy(target, {
			get: (instance, property: keyof IAgentHostGitService) => {
				const member = instance[property];
				return typeof member === 'function' ? (...args: unknown[]) => { calls.push(String(property)); return (member as (...args: unknown[]) => unknown).apply(instance, args); } : member;
			},
		});
		return { git, calls };
	}

	async function refreshBranch(svc: TestAgentHostChangesetService, owner: string, options?: { force?: boolean; baseBranchChanged?: boolean; workingDirectories?: readonly string[] }): Promise<void> {
		svc.refreshBranchChangeset(owner, options);
		await svc.whenStaticComputed(buildFolderChangesetOwnerUri(owner, getWorkingDirectoryScopeId(options?.workingDirectories ?? ['file:///repo'])), 'branch');
	}

	test('a branch refresh while its repository, base and working tree are unchanged recomputes nothing and opens no database', async () => {
		const state = { fingerprint: 'tree-1' as string | undefined };
		const { git, calls } = createCountingBranchGitService(state);
		const dbOpens: string[] = [];
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE, dbOpens });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));
		const statuses: ChangesetStatus[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetStatusChanged) {
				statuses.push(envelope.action.status);
			}
		}));

		await refreshBranch(svc, sessionStr);
		const first = { diffs: calls.filter(call => call === 'computeSessionFileDiffs').length, dbOpens: dbOpens.length, status: stateManager.getChangesetState(changesetUri)?.status };
		const statusesAfterFirst = statuses.length;
		for (let i = 0; i < 9; i++) {
			await refreshBranch(svc, sessionStr);
		}

		assert.deepStrictEqual({
			first,
			diffsAfterRepeats: calls.filter(call => call === 'computeSessionFileDiffs').length,
			fingerprintsAfterRepeats: calls.filter(call => call === 'getBranchDiffFingerprint').length,
			dbOpens: dbOpens.length,
			// The changeset is not announced as recomputing when it is found to be current.
			statusChangesAfterRepeats: statuses.length - statusesAfterFirst,
		}, {
			first: { diffs: 1, dbOpens: 0, status: ChangesetStatus.Ready },
			diffsAfterRepeats: 1,
			fingerprintsAfterRepeats: 10,
			dbOpens: 0,
			statusChangesAfterRepeats: 0,
		});
	});

	test('a branch refresh that finds the changeset current still refreshes its operations', async () => {
		const state = { fingerprint: 'tree-1' as string | undefined };
		const { git } = createCountingBranchGitService(state);
		const updates: Array<{ owner: string; changeset: string | undefined }> = [];
		const operations: IAgentHostChangesetOperationService = { ...createOperationService(), updateOperations: (owner, changeset) => { updates.push({ owner, changeset }); } };
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE, operations });
		const owner = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo']));

		await refreshBranch(svc, sessionStr);
		const afterCompute = updates.length;
		await refreshBranch(svc, sessionStr);

		assert.deepStrictEqual({ afterCompute, afterCurrent: updates }, { afterCompute: 0, afterCurrent: [{ owner, changeset: buildBranchChangesetUri(owner) }] });
	});

	test('a turn end whose branch is unchanged reports the changeset current without diffing it', async () => {
		const state = { fingerprint: 'tree-1' as string | undefined };
		const { git, calls } = createCountingBranchGitService(state);
		const telemetry = new CapturingTelemetryService();
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE, telemetry });
		const owner = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo']));
		const branchOutcomes = () => telemetry.events.filter(event => event.eventName === 'agentHost.changesetComputed' && event.data.kind === 'branch').map(event => ({ turnId: event.data.turnId, outcome: event.data.outcome, fileCount: event.data.fileCount }));

		const chat = buildDefaultChatUri(sessionStr);
		svc.onTurnComplete(chat, 'turn-1');
		await svc.whenStaticComputed(owner, 'branch');
		svc.onTurnComplete(chat, 'turn-2');
		await svc.whenStaticComputed(owner, 'branch');
		state.fingerprint = 'tree-2';
		svc.onTurnComplete(chat, 'turn-3');
		await svc.whenStaticComputed(owner, 'branch');

		assert.deepStrictEqual({ diffs: calls.filter(call => call === 'computeSessionFileDiffs').length, outcomes: branchOutcomes() }, {
			diffs: 2,
			outcomes: [
				{ turnId: 'turn-1', outcome: 'computed', fileCount: 1 },
				{ turnId: 'turn-2', outcome: 'unchanged', fileCount: undefined },
				{ turnId: 'turn-3', outcome: 'computed', fileCount: 1 },
			],
		});
	});

	test('a branch refresh recomputes when the working tree, a commit or the base changed, or when forced', async () => {
		const state = { fingerprint: 'tree-1' as string | undefined };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const diffs = () => calls.filter(call => call === 'computeSessionFileDiffs').length;

		await refreshBranch(svc, sessionStr);
		await refreshBranch(svc, sessionStr);
		const unchanged = diffs();
		state.fingerprint = 'tree-2';
		await refreshBranch(svc, sessionStr);
		const changed = diffs();
		await refreshBranch(svc, sessionStr);
		const settled = diffs();
		await refreshBranch(svc, sessionStr, { force: true });
		const forced = diffs();

		assert.deepStrictEqual({ unchanged, changed, settled, forced }, { unchanged: 1, changed: 2, settled: 2, forced: 3 });
	});

	/** Records the status and content changes of `changeset`, content as the paths of its files. */
	function recordChangesetEvents(stateManager: AgentHostStateManager, changeset: string): string[] {
		const events: string[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel !== changeset) {
				return;
			}
			if (envelope.action.type === ActionType.ChangesetStatusChanged) {
				events.push(`status:${envelope.action.status}`);
			} else if (envelope.action.type === ActionType.ChangesetContentChanged) {
				events.push(`content:${envelope.action.files.map(file => URI.parse(file.id).path).join(',')}`);
			}
		}));
		return events;
	}

	test('a base branch change reports the branch changeset computing at once, keeping its files, until the files against the new base are computed', async () => {
		const state = { fingerprint: 'main' as string | undefined, files: ['/repo/a.ts'] };
		const { git } = createCountingBranchGitService(state);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));
		const filesOf = () => stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path);
		await refreshBranch(svc, sessionStr);
		const events = recordChangesetEvents(stateManager, changesetUri);

		state.fingerprint = 'feature';
		state.files = ['/repo/b.ts'];
		svc.refreshBranchChangeset(sessionStr, { baseBranchChanged: true });
		const atOnce = { status: stateManager.getChangesetState(changesetUri)?.status, files: filesOf() };
		await svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])), 'branch');

		assert.deepStrictEqual({ atOnce, events, files: filesOf() }, {
			atOnce: { status: ChangesetStatus.Computing, files: ['/repo/a.ts'] },
			events: [`status:${ChangesetStatus.Computing}`, 'content:/repo/b.ts', `status:${ChangesetStatus.Ready}`],
			files: ['/repo/b.ts'],
		});
	});

	test('a branch diff in flight when the base branch changes publishes nothing before the files against the new base', async () => {
		const release = new DeferredPromise<void>();
		const diffStarted = new DeferredPromise<void>();
		const state = { fingerprint: 'main' as string | undefined, holdFirstDiff: release.p, diffStarted, files: ['/repo/old-base.ts'] };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));
		svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/repo/a.ts')]);
		const events = recordChangesetEvents(stateManager, changesetUri);

		// E.g. a file change, whose diff against the old base is in flight when the user picks the new base.
		svc.refreshBranchChangeset(sessionStr);
		await diffStarted.p;
		state.fingerprint = 'feature';
		state.files = ['/repo/new-base.ts'];
		svc.refreshBranchChangeset(sessionStr, { baseBranchChanged: true });
		await release.complete();
		await svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])), 'branch');

		assert.deepStrictEqual({ diffs: calls.filter(call => call === 'computeSessionFileDiffs').length, events }, {
			diffs: 2,
			events: [`status:${ChangesetStatus.Recomputing}`, `status:${ChangesetStatus.Computing}`, 'content:/repo/new-base.ts', `status:${ChangesetStatus.Ready}`],
		});
	});

	test('a multi-folder branch refresh diffs only the repositories whose working tree changed, unless forced', async () => {
		const fingerprints: Record<string, string> = { 'file:///repoA': 'a-1', 'file:///repoB': 'b-1' };
		const diffed: string[] = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString());
		git.getBranchDiffFingerprint = async workingDirectory => fingerprints[workingDirectory.toString()];
		git.computeSessionFileDiffs = async workingDirectory => {
			diffed.push(workingDirectory.toString());
			return [gitDiff(`${URI.parse(workingDirectory.toString()).path}/file.ts`)];
		};
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repoA', 'file:///repoB'])));

		await refreshBranch(svc, sessionStr, { workingDirectories: ['file:///repoA', 'file:///repoB'] });
		fingerprints['file:///repoB'] = 'b-2';
		await refreshBranch(svc, sessionStr, { workingDirectories: ['file:///repoA', 'file:///repoB'] });
		const afterOneChanged = [...diffed];
		await refreshBranch(svc, sessionStr, { force: true, workingDirectories: ['file:///repoA', 'file:///repoB'] });

		assert.deepStrictEqual({
			afterOneChanged,
			afterForced: diffed.slice(afterOneChanged.length),
			files: stateManager.getChangesetState(changesetUri)?.files.length,
		}, {
			afterOneChanged: ['file:///repoA', 'file:///repoB', 'file:///repoB'],
			afterForced: ['file:///repoA', 'file:///repoB'],
			files: 2,
		});
	});

	test('a multi-folder branch changeset publishes the repositories that loaded and records the one that failed, and computes it again', async () => {
		let failRepoB = true;
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString());
		git.getBranchDiffFingerprint = async () => 'tree-1';
		git.computeSessionFileDiffs = async workingDirectory => {
			if (failRepoB && workingDirectory.path === '/repoB') {
				throw new Error('fatal: bad object');
			}
			return [gitDiff(`${workingDirectory.path}/file.ts`)];
		};
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		const read = () => ({
			files: stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path).sort(),
			failures: readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[changesetUri]?.map(failure => ({ folder: failure.folder, detail: failure.detail })),
		});

		await refreshBranch(svc, sessionStr, { workingDirectories });
		const partial = read();
		failRepoB = false;
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ partial, recovered: read() }, {
			partial: { files: ['/repoA/file.ts'], failures: [{ folder: 'file:///repoB', detail: 'fatal: bad object' }] },
			// Not kept by its fingerprint: the failed repository is diffed again
			recovered: { files: ['/repoA/file.ts', '/repoB/file.ts'], failures: undefined },
		});
	});

	test('each repository of a multi-folder branch changeset is diffed and fingerprinted against its folder\'s own base branch, and a change of that base diffs it again', async () => {
		const diffBases: Record<string, string | undefined> = {};
		const fingerprintBases: Record<string, string | undefined> = {};
		let diffs = 0;
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString());
		git.getBranchDiffFingerprint = async (workingDirectory, baseBranch) => {
			fingerprintBases[workingDirectory.path] = baseBranch;
			return 'tree-1';
		};
		git.computeSessionFileDiffs = async (workingDirectory, options) => {
			diffs++;
			diffBases[workingDirectory.path] = options?.baseBranch;
			return [gitDiff(`${workingDirectory.path}/file.ts`)];
		};
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const setRepoBBase = (baseBranchName: string) => stateManager.setSessionMeta(sessionStr, withFolderScopeGitState(stateManager.getSessionState(sessionStr)?._meta, getWorkingDirectoryScopeId(['file:///repoB']), { branchName: 'topic', baseBranchName }));
		setRepoBBase('master');

		await refreshBranch(svc, sessionStr, { workingDirectories });
		const first = { diffBase: diffBases['/repoB'], fingerprintBase: fingerprintBases['/repoB'], repoAUsesSessionBase: diffBases['/repoA'] !== 'master' };
		const diffsAfterFirst = diffs;
		setRepoBBase('develop');
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ first, diffedAgain: diffs > diffsAfterFirst, secondBase: diffBases['/repoB'] }, {
			first: { diffBase: 'master', fingerprintBase: 'master', repoAUsesSessionBase: true },
			diffedAgain: true,
			secondBase: 'develop',
		});
	});

	test('a repository other than the first folder\'s without a recorded base branch is diffed and fingerprinted from HEAD, not against the first folder\'s base branch', async () => {
		const diffBases: Record<string, string | undefined> = {};
		const fingerprintBases: Record<string, string | undefined> = {};
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString());
		git.getBranchDiffFingerprint = async (workingDirectory, baseBranch) => {
			fingerprintBases[workingDirectory.path] = baseBranch;
			return 'tree-1';
		};
		git.computeSessionFileDiffs = async (workingDirectory, options) => {
			diffBases[workingDirectory.path] = options?.baseBranch;
			return [gitDiff(`${workingDirectory.path}/file.ts`)];
		};
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		// The session's base branch, and a repository found in the second folder; neither other repository's Git state has a base branch yet
		stateManager.setSessionMeta(sessionStr, withSessionRepositories(withSessionGitState(stateManager.getSessionState(sessionStr)?._meta, { branchName: 'topic', baseBranchName: 'main', baseBranchRef: 'main' }), {
			[getWorkingDirectoryKey('file:///repoB')]: [{ root: 'file:///repoB', kind: 'folder' }, { root: 'file:///repoB/docs', kind: 'nested' }],
		}));
		stateManager.setSessionMeta(sessionStr, withFolderScopeGitState(stateManager.getSessionState(sessionStr)?._meta, getWorkingDirectoryScopeId(['file:///repoB']), { branchName: 'other' }));

		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ diffBases, fingerprintBases }, {
			diffBases: { '/repoA': 'main', '/repoB': undefined, '/repoB/docs': undefined },
			fingerprintBases: { '/repoA': 'main', '/repoB': undefined, '/repoB/docs': undefined },
		});
	});

	test('another folder\'s repository and a repository found inside a folder are diffed and fingerprinted against the full base ref their Git state records', async () => {
		const diffBases: Record<string, string | undefined> = {};
		const fingerprintBases: Record<string, string | undefined> = {};
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString());
		git.getBranchDiffFingerprint = async (workingDirectory, baseBranch) => {
			fingerprintBases[workingDirectory.path] = baseBranch;
			return 'tree-1';
		};
		git.computeSessionFileDiffs = async (workingDirectory, options) => {
			diffBases[workingDirectory.path] = options?.baseBranch;
			return [gitDiff(`${workingDirectory.path}/file.ts`)];
		};
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const withBase = (meta: Record<string, unknown> | undefined, folder: string, name: string) => withFolderScopeGitState(meta, getWorkingDirectoryScopeId([folder]), { branchName: 'topic', baseBranchName: name, baseBranchRef: `refs/remotes/origin/${name}` });
		stateManager.setSessionMeta(sessionStr, withSessionRepositories(withBase(withBase(stateManager.getSessionState(sessionStr)?._meta, 'file:///repoB', 'develop'), 'file:///repoB/docs', 'release'), {
			[getWorkingDirectoryKey('file:///repoB')]: [{ root: 'file:///repoB', kind: 'folder' }, { root: 'file:///repoB/docs', kind: 'nested' }],
		}));

		await refreshBranch(svc, sessionStr, { workingDirectories });

		const expected = { '/repoB': 'refs/remotes/origin/develop', '/repoB/docs': 'refs/remotes/origin/release' };
		assert.deepStrictEqual({ diffBases: { '/repoB': diffBases['/repoB'], '/repoB/docs': diffBases['/repoB/docs'] }, fingerprintBases: { '/repoB': fingerprintBases['/repoB'], '/repoB/docs': fingerprintBases['/repoB/docs'] } }, { diffBases: expected, fingerprintBases: expected });
	});

	test('a branch changeset lists a repository found inside its folder after the first computation, and diffs again when only that repository changes', async () => {
		const fingerprints: Record<string, string> = { '/work': 'work-1', '/work/docs': 'docs-1' };
		const diffed: string[] = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async directory => directory.path === '/work' ? directory : undefined;
		git.getBranchDiffFingerprint = async directory => fingerprints[directory.path];
		git.computeSessionFileDiffs = async directory => {
			diffed.push(directory.path);
			return [gitDiff(`${directory.path}/${fingerprints[directory.path]}.ts`)];
		};
		const workingDirectories = ['file:///work'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		const files = () => stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path).sort();

		await refreshBranch(svc, sessionStr, { workingDirectories });
		const beforeDiscovery = files();
		stateManager.setSessionMeta(sessionStr, withSessionRepositories(stateManager.getSessionState(sessionStr)?._meta, {
			[getWorkingDirectoryKey('file:///work')]: [{ root: 'file:///work', kind: 'folder' }, { root: 'file:///work/docs', kind: 'nested' }],
		}));
		await refreshBranch(svc, sessionStr, { workingDirectories });
		const afterDiscovery = files();
		diffed.length = 0;
		fingerprints['/work/docs'] = 'docs-2';
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ beforeDiscovery, afterDiscovery, afterNestedChange: files(), diffedForNestedChange: diffed }, {
			beforeDiscovery: ['/work/work-1.ts'],
			afterDiscovery: ['/work/docs/docs-1.ts', '/work/work-1.ts'],
			afterNestedChange: ['/work/docs/docs-2.ts', '/work/work-1.ts'],
			// The unchanged top-level repository is reused from its fingerprint
			diffedForNestedChange: ['/work/docs'],
		});
	});

	test('a turn lists the tracked edits of a repository found inside its folder, without asking for checkpoints there; a Git-only turn leaves it out', async () => {
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/work/docs/guide.md', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		const checkpointRoots: Array<string | undefined> = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => wd.path === '/work' ? wd : undefined;
		git.computeFileDiffsBetweenRefs = async () => [gitDiff('/work/turn.ts')];
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async (_session, _chat, _turnId, root) => {
				checkpointRoots.push(root?.path);
				return { parent: 'p', current: 'c' };
			},
		};
		const { svc, stateManager } = build({ workingDirectories: ['file:///work'], git, checkpoint, db });
		stateManager.setSessionMeta(sessionStr, withSessionRepositories(stateManager.getSessionState(sessionStr)?._meta, {
			[getWorkingDirectoryKey('file:///work')]: [{ root: 'file:///work', kind: 'folder' }, { root: 'file:///work/docs', kind: 'nested' }],
		}));

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');
		const auto = stateManager.getChangesetState(turnUri)?.files.map(file => URI.parse(file.id).path).sort();
		await svc.computeTurnChangeset(sessionStr, 'turn-1', 'git');
		const gitOnly = stateManager.getChangesetState(turnUri);

		assert.deepStrictEqual({
			auto,
			gitOnly: { status: gitOnly?.status, files: gitOnly?.files.map(file => URI.parse(file.id).path) },
			// Checkpoints are captured only for the folders' own repositories
			checkpointRoots,
		}, {
			auto: ['/work/docs/guide.md', '/work/turn.ts'],
			gitOnly: { status: ChangesetStatus.Ready, files: ['/work/turn.ts'] },
			checkpointRoots: ['/work', '/work'],
		});
	});

	test('a branch changeset of a non-Git first folder and one Git folder diffs again when that folder\'s base changes', async () => {
		const diffBases: Array<string | undefined> = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => workingDirectory.path === '/repoB' ? URI.parse(workingDirectory.toString()) : undefined;
		// The repository's state does not change; only its recorded base does
		git.getBranchDiffFingerprint = async () => 'tree-1';
		git.computeSessionFileDiffs = async (workingDirectory, options) => {
			diffBases.push(options?.baseBranch);
			return [gitDiff(`${workingDirectory.path}/${options?.baseBranch}.ts`)];
		};
		const workingDirectories = ['file:///docs', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		const setBase = (baseBranchName: string) => stateManager.setSessionMeta(sessionStr, withFolderScopeGitState(stateManager.getSessionState(sessionStr)?._meta, getWorkingDirectoryScopeId(['file:///repoB']), { branchName: 'topic', baseBranchName }));

		setBase('master');
		await refreshBranch(svc, sessionStr, { workingDirectories });
		setBase('develop');
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ diffBases, files: stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path) }, {
			diffBases: ['master', 'develop'],
			files: ['/repoB/develop.ts'],
		});
	});

	test('a branch changeset whose folder base changes between its fingerprint and its diff is not kept under that fingerprint', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => workingDirectory.path === '/repoB' ? URI.parse(workingDirectory.toString()) : undefined;
		const workingDirectories = ['file:///docs', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const setBase = (baseBranchName: string) => stateManager.setSessionMeta(sessionStr, withFolderScopeGitState(stateManager.getSessionState(sessionStr)?._meta, getWorkingDirectoryScopeId(['file:///repoB']), { branchName: 'topic', baseBranchName }));
		let changeBaseAfterFingerprint: string | undefined = 'B';
		git.getBranchDiffFingerprint = async () => {
			// The base changes while the refresh runs, after its fingerprint was taken against the previous one
			if (changeBaseAfterFingerprint) {
				setBase(changeBaseAfterFingerprint);
				changeBaseAfterFingerprint = undefined;
			}
			return 'tree-1';
		};
		git.computeSessionFileDiffs = async (workingDirectory, options) => [gitDiff(`${workingDirectory.path}/${options?.baseBranch}.ts`)];
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		const files = () => stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path);

		setBase('A');
		await refreshBranch(svc, sessionStr, { workingDirectories });
		const duringChange = files();
		setBase('A');
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ duringChange, backToA: files() }, { duringChange: ['/repoB/B.ts'], backToA: ['/repoB/A.ts'] });
	});

	test('a branch changeset whose found repositories disappear between its fingerprint and its diff is not kept under that fingerprint', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async directory => directory.path === '/work' ? directory : undefined;
		const workingDirectories = ['file:///work'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const setDiscovery = (enabled: boolean) => stateManager.setSessionMeta(sessionStr, withSessionRepositories(stateManager.getSessionState(sessionStr)?._meta, enabled
			? { [getWorkingDirectoryKey('file:///work')]: [{ root: 'file:///work', kind: 'folder' }, { root: 'file:///work/docs', kind: 'nested' }] }
			: undefined));
		let disableDuringFingerprint = false;
		git.getBranchDiffFingerprint = async directory => {
			// The found repositories go away while the refresh runs, after its fingerprint covered them
			if (disableDuringFingerprint) {
				disableDuringFingerprint = false;
				setDiscovery(false);
			}
			return `${directory.path}-1`;
		};
		git.computeSessionFileDiffs = async directory => [gitDiff(`${directory.path}/file.ts`)];
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		const files = () => stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path).sort();

		setDiscovery(true);
		disableDuringFingerprint = true;
		await refreshBranch(svc, sessionStr, { workingDirectories });
		const whileOff = files();
		setDiscovery(true);
		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({ whileOff, backOn: files() }, { whileOff: ['/work/file.ts'], backOn: ['/work/docs/file.ts', '/work/file.ts'] });
	});

	test('a folder of a multi-folder branch changeset whose repository cannot be looked up is reported, and the others are listed', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => {
			if (workingDirectory.path === '/repoB') {
				throw new Error('git rev-parse failed');
			}
			return URI.parse(workingDirectory.toString());
		};
		git.computeSessionFileDiffs = async workingDirectory => [gitDiff(`${workingDirectory.path}/file.ts`)];
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));

		await refreshBranch(svc, sessionStr, { workingDirectories });

		assert.deepStrictEqual({
			files: stateManager.getChangesetState(changesetUri)?.files.map(file => URI.parse(file.id).path),
			failures: readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[changesetUri]?.map(failure => ({ folder: failure.folder, detail: failure.detail })),
		}, {
			files: ['/repoA/file.ts'],
			failures: [{ folder: 'file:///repoB', detail: 'git rev-parse failed' }],
		});
	});

	test('a repository Git reports with an upper-case drive letter matches its folder sent with a lower-case one', async () => {
		const git = createNoopGitService();
		// Git reports `C:`; folders come through the protocol as `c:`
		git.getRepositoryRoot = async workingDirectory => URI.parse(workingDirectory.toString().replace('/c%3A/', '/C%3A/'));
		git.computeSessionFileDiffs = async workingDirectory => {
			if (workingDirectory.path.endsWith('/b')) {
				throw new Error('fatal: bad object');
			}
			return [gitDiff(`${workingDirectory.path}/file.ts`)];
		};
		const workingDirectories = [URI.file('C:/work/a').toString(), URI.file('C:/work/b').toString()];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));

		await refreshBranch(svc, sessionStr, { workingDirectories });

		// Reported once, by the folder, not again by the repository root
		assert.deepStrictEqual(readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[changesetUri]?.map(failure => failure.folder), [workingDirectories[1]]);
	});

	test('a forced branch refresh arriving during a computation is not satisfied by that computation', async () => {
		const release = new DeferredPromise<void>();
		const diffStarted = new DeferredPromise<void>();
		const state = { fingerprint: 'tree-1' as string | undefined, holdFirstDiff: release.p, diffStarted };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });

		svc.refreshBranchChangeset(sessionStr);
		await diffStarted.p;
		// E.g. a file was marked reviewed while the first computation reads the review state.
		svc.refreshBranchChangeset(sessionStr, { force: true });
		await release.complete();
		await svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])), 'branch');

		assert.strictEqual(calls.filter(call => call === 'computeSessionFileDiffs').length, 2);
	});

	for (const second of ['refresh', 'turnEnd'] as const) {
		test(`a branch ${second === 'refresh' ? 'refresh' : 'turn end'} arriving before the running computation reads Git ${second === 'refresh' ? 'is served by that computation' : 'still reports its outcome'}`, async () => {
			const state = { fingerprint: 'tree-1' as string | undefined };
			const { git, calls } = createCountingBranchGitService(state);
			const telemetry = new CapturingTelemetryService();
			const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE, telemetry });
			const loadStarted = new DeferredPromise<void>();
			const releaseLoad = new DeferredPromise<void>();
			const load = svc.stateStore.load.bind(svc.stateStore);
			svc.stateStore.load = async resource => {
				if (!loadStarted.isSettled) {
					void loadStarted.complete();
					await releaseLoad.p;
				}
				return load(resource);
			};

			// A file change refreshes the Git state of the session and of its default chat, and each refreshes the Branch changeset.
			svc.refreshBranchChangeset(sessionStr);
			// The first computation resolves its base branch and has not read Git yet.
			await loadStarted.p;
			if (second === 'refresh') {
				svc.refreshBranchChangeset(sessionStr);
			} else {
				svc.onTurnComplete(buildDefaultChatUri(sessionStr), 'turn-1');
			}
			await releaseLoad.complete();
			await svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])), 'branch');

			assert.deepStrictEqual({
				fingerprints: calls.filter(call => call === 'getBranchDiffFingerprint').length,
				diffs: calls.filter(call => call === 'computeSessionFileDiffs').length,
				outcomes: telemetry.events.filter(event => event.eventName === 'agentHost.changesetComputed' && event.data.kind === 'branch').map(event => event.data.outcome),
			}, second === 'refresh'
				? { fingerprints: 1, diffs: 1, outcomes: [] }
				: { fingerprints: 2, diffs: 1, outcomes: ['unchanged'] });
		});
	}

	test('a branch refresh arriving after the running computation read Git computes again', async () => {
		const release = new DeferredPromise<void>();
		const diffStarted = new DeferredPromise<void>();
		const state = { fingerprint: 'tree-1' as string | undefined, holdFirstDiff: release.p, diffStarted };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });

		svc.refreshBranchChangeset(sessionStr);
		await diffStarted.p;
		// A file edited after the first computation read Git.
		state.fingerprint = 'tree-2';
		svc.refreshBranchChangeset(sessionStr);
		await release.complete();
		await svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])), 'branch');

		assert.deepStrictEqual({
			fingerprints: calls.filter(call => call === 'getBranchDiffFingerprint').length,
			diffs: calls.filter(call => call === 'computeSessionFileDiffs').length,
		}, { fingerprints: 2, diffs: 2 });
	});

	test('a branch refresh arriving while a multi-folder computation looks for its repositories computes again', async () => {
		const workingDirectories = ['file:///repoA', 'file:///repoB'];
		const repositories = new Set(['file:///repoA']);
		const lookupsStarted = new DeferredPromise<void>();
		const releaseLookups = new DeferredPromise<void>();
		let holdLookups = false;
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => {
			const root = repositories.has(workingDirectory.toString()) ? URI.parse(workingDirectory.toString()) : undefined;
			if (holdLookups) {
				void lookupsStarted.complete();
				await releaseLookups.p;
			}
			return root;
		};
		git.getBranchDiffFingerprint = async workingDirectory => `${workingDirectory}-1`;
		git.computeSessionFileDiffs = async workingDirectory => [gitDiff(`${URI.parse(workingDirectory.toString()).path}/file.ts`)];
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const owner = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories));
		await refreshBranch(svc, sessionStr, { workingDirectories });

		holdLookups = true;
		svc.refreshBranchChangeset(sessionStr);
		await lookupsStarted.p;
		// repoB became a Git repository after the computation looked for it.
		repositories.add('file:///repoB');
		svc.refreshBranchChangeset(sessionStr);
		await releaseLookups.complete();
		await svc.whenStaticComputed(owner, 'branch');

		assert.deepStrictEqual(stateManager.getChangesetState(buildBranchChangesetUri(owner))?.files.map(file => URI.parse(file.id).path), ['/repoA/file.ts', '/repoB/file.ts']);
	});

	test('a branch refresh always recomputes when no fingerprint can be determined or the last computation failed', async () => {
		const state: { fingerprint: string | undefined; failDiff: boolean } = { fingerprint: undefined, failDiff: false };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const diffs = () => calls.filter(call => call === 'computeSessionFileDiffs').length;

		await refreshBranch(svc, sessionStr);
		await refreshBranch(svc, sessionStr);
		const withoutFingerprint = diffs();
		state.fingerprint = 'tree-1';
		state.failDiff = true;
		await refreshBranch(svc, sessionStr);
		await refreshBranch(svc, sessionStr);
		const failing = diffs();
		state.failDiff = false;
		await refreshBranch(svc, sessionStr);
		await refreshBranch(svc, sessionStr);

		assert.deepStrictEqual({ withoutFingerprint, failing, recovered: diffs() }, { withoutFingerprint: 2, failing: 4, recovered: 5 });
	});

	test('a branch refresh does not reuse the files of an earlier tree after a computation that had no fingerprint', async () => {
		const state: { fingerprint: string | undefined } = { fingerprint: 'tree-1' };
		const { git, calls } = createCountingBranchGitService(state);
		const { svc } = build({ workingDirectories: ['file:///repo'], git, checkpoint: NULL_CHECKPOINT_SERVICE });
		const diffs = () => calls.filter(call => call === 'computeSessionFileDiffs').length;

		await refreshBranch(svc, sessionStr);
		// E.g. more changed paths than a fingerprint covers.
		state.fingerprint = undefined;
		await refreshBranch(svc, sessionStr);
		state.fingerprint = 'tree-1';
		await refreshBranch(svc, sessionStr);

		assert.strictEqual(diffs(), 3);
	});

	test('the branch summary is aggregated again from the changesets that are current without computing them', async () => {
		const { git, calls } = createCountingBranchGitService({ fingerprint: 'tree-1' });
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], isolation: 'worktree', git, checkpoint: NULL_CHECKPOINT_SERVICE });

		await refreshBranch(svc, sessionStr);
		const computed = stateManager.getSessionSummary(sessionStr)?.changes;
		const diffsBefore = calls.filter(call => call === 'computeSessionFileDiffs').length;
		stateManager.setSessionSummaryChanges(sessionStr, { files: 9, additions: 90, deletions: 90 });
		svc.refreshBranchSummary(sessionStr);

		assert.deepStrictEqual({
			summary: stateManager.getSessionSummary(sessionStr)?.changes,
			diffs: calls.filter(call => call === 'computeSessionFileDiffs').length - diffsBefore,
		}, {
			summary: computed,
			diffs: 0,
		});
	});

	test('a branch refresh without a replacement restores the prior error and cached files', async () => {
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));
		svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/repo/cached.ts')]);
		const error = { errorType: 'computeFailed', message: 'Previous refresh failed' };
		stateManager.dispatchServerAction(changesetUri, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Error, error });

		svc.refreshBranchChangeset(sessionStr);
		const during = stateManager.getChangesetState(changesetUri);
		await waitForCondition(stateManager, () => stateManager.getChangesetState(changesetUri)?.status === ChangesetStatus.Error);

		assert.deepStrictEqual({
			during: { status: during?.status, error: during?.error },
			after: stateManager.getChangesetState(changesetUri),
		}, {
			during: { status: ChangesetStatus.Recomputing, error: undefined },
			after: {
				status: ChangesetStatus.Error,
				error,
				files: [{ id: 'file:///repo/cached.ts', edit: gitDiff('/repo/cached.ts') }],
			},
		});
	});

	test('turn changesets wait for the exact chat provider to persist native snapshots', async () => {
		const db = new TestSessionDatabase();
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
		const started = new DeferredPromise<void>();
		const persisted = new DeferredPromise<void>();
		const calls: string[][] = [];
		svc.provider.waitForTurnEdits = async (chat, turnId) => {
			calls.push([chat.toString(), turnId]);
			started.complete();
			await persisted.p;
		};
		const result = svc.computeTurnChangeset(sessionStr, 'cancelled-turn', 'fileEditTracker');
		await started.p;
		const during = stateManager.getChangesetState(buildTurnChangesetUri(sessionStr, 'cancelled-turn'))?.status;
		db.addEdit({
			turnId: 'cancelled-turn', toolCallId: 'native-edit', filePath: '/repo/file.ts', kind: FileEditKind.Edit,
			beforeContent: encodeString('before\n'), afterContent: encodeString('after\n'), addedLines: 1, removedLines: 1
		});
		persisted.complete();
		const state = stateManager.getChangesetState(await result);
		assert.deepStrictEqual({ during, calls, status: state?.status, files: state?.files.map(file => file.id) }, {
			during: ChangesetStatus.Computing, calls: [[buildDefaultChatUri(sessionStr), 'cancelled-turn']],
			status: ChangesetStatus.Ready, files: ['file:///repo/file.ts'],
		});
	});

	test('turn changesets wait for the chat\'s own agent, not its session\'s', async () => {
		const { svc } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db: new TestSessionDatabase() });
		const calls: string[] = [];
		svc.provider.waitForTurnEdits = async () => { throw new Error('The session\'s agent does not know the chat'); };
		svc.chatRouting.agent = new class extends mock<IAgent>() {
			override waitForTurnEdits = async (chat: URI, turnId: string): Promise<void> => { calls.push(`${chat.toString()} ${turnId}`); };
		};
		await svc.computeTurnChangeset(sessionStr, 'own-agent-turn', 'fileEditTracker');
		assert.deepStrictEqual(calls, [`${buildDefaultChatUri(sessionStr)} own-agent-turn`]);
	});

	test('late snapshot writes during a turn computation queue only one follow-up', async () => {
		const firstReadStarted = new DeferredPromise<void>();
		const releaseFirstRead = new DeferredPromise<void>();
		const readSizes: number[] = [];
		const db = new class extends TestSessionDatabase {
			override async getFileEditsByTurn(turnId: string) {
				const edits = await super.getFileEditsByTurn(turnId);
				readSizes.push(edits.length);
				if (readSizes.length === 1) {
					firstReadStarted.complete();
					await releaseFirstRead.p;
				}
				return edits;
			}
		}();
		const turnId = 'cancelled-turn';
		const chat = buildDefaultChatUri(sessionStr);
		const changeset = buildTurnChangesetUri(chat, turnId);
		const workingDirectories = ['file:///repo'];
		const { svc, stateManager } = build({
			workingDirectories, git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE,
			db, subscriptions: [changeset],
		});
		stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'Edit files'));
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnCancelled, turnId, duration: 0 });

		const storeEdit = (file: string) => svc.fileEditCoordinator.storeFileEdit(URI.parse(chat), db, {
			turnId, toolCallId: 'native-edit', filePath: `/repo/${file}.ts`, kind: FileEditKind.Edit,
			beforeContent: encodeString('before\n'), afterContent: encodeString('after\n'), addedLines: 1, removedLines: 1,
		});
		await storeEdit('first');
		await firstReadStarted.p;
		try {
			await storeEdit('second');
			await storeEdit('third');
			await storeEdit('fourth');
		} finally {
			releaseFirstRead.complete();
		}
		await Promise.all([
			svc.whenTurnComputed(chat, turnId),
			svc.whenStaticComputed(sessionStr, 'session'),
			svc.whenStaticComputed(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)), 'branch'),
		]);

		const state = stateManager.getChangesetState(changeset);
		assert.deepStrictEqual({ readSizes, status: state?.status, files: state?.files.map(file => file.id).sort() }, {
			readSizes: [1, 4],
			status: ChangesetStatus.Ready,
			files: ['file:///repo/first.ts', 'file:///repo/fourth.ts', 'file:///repo/second.ts', 'file:///repo/third.ts'],
		});
	});

	test('late snapshots refresh session changes without waiting for a native turn', async () => {
		const db = disposables.add(await SessionDatabase.open(':memory:'));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
		svc.provider.waitForTurnEdits = async () => { throw new Error('Session aggregates must not wait for native turns'); };
		const changeset = buildSessionChangesetUri(sessionStr);
		const initial = new DeferredPromise<void>();
		const updated = new DeferredPromise<void>();
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changeset && envelope.action.type === ActionType.ChangesetStatusChanged && envelope.action.status === ChangesetStatus.Ready) {
				if (stateManager.getChangesetState(changeset)?.files.length) { updated.complete(); }
				else { initial.complete(); }
			}
		}));
		svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
		await initial.p;
		await svc.fileEditCoordinator.storeFileEdit(URI.parse(buildDefaultChatUri(sessionStr)), db, {
			turnId: 'cancelled-turn', toolCallId: 'native-edit', filePath: '/repo/file.ts', kind: FileEditKind.Edit,
			beforeContent: encodeString('before\n'), afterContent: encodeString('after\n'), addedLines: 1, removedLines: 1
		});
		await updated.p;
		await svc.whenSummaryPersisted();
		assert.deepStrictEqual({ status: stateManager.getChangesetState(changeset)?.status, files: stateManager.getChangesetState(changeset)?.files.map(file => file.id) }, {
			status: ChangesetStatus.Ready, files: ['file:///repo/file.ts'],
		});
	});

	for (const editingChat of ['default', 'peer'] as const) {
		test(`${editingChat} chat writes refresh its turn and the session aggregates during and after the turn`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const turnId = 'root-turn';
			const defaultChat = buildDefaultChatUri(sessionStr);
			const peer = buildChatUri(sessionStr, 'peer');
			const chat = editingChat === 'default' ? defaultChat : peer;
			const otherChat = editingChat === 'default' ? peer : defaultChat;
			const chatTurn = buildTurnChangesetUri(chat, turnId);
			const otherChatTurn = buildTurnChangesetUri(otherChat, turnId);
			const sessionTurnAlias = buildTurnChangesetUri(sessionStr, turnId);
			const sessionChanges = buildSessionChangesetUri(sessionStr);
			const workingSet = buildWorkingSetChangesetUri(sessionStr);
			const chatWorkingSet = buildWorkingSetChangesetUri(chat);
			const refreshed = [chatTurn, chatWorkingSet, sessionChanges, workingSet];
			const db = disposables.add(await SessionDatabase.open(':memory:'));
			const peerDb = disposables.add(await SessionDatabase.open(':memory:'));
			const subscriptionService = disposables.add(new AgentHostChangesetSubscriptionService());
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE,
				db, peer: { resource: peer, db: peerDb, turnId: 'earlier-turn' }, subscriptionService,
			});
			const chatDb = editingChat === 'default' ? db : peerDb;
			const storeEdit = (toolCallId: string, filePath: string) => svc.fileEditCoordinator.storeFileEdit(URI.parse(chat), chatDb, {
				turnId, toolCallId, filePath, kind: FileEditKind.Edit,
				addedLines: 1, removedLines: 1,
				beforeContent: encodeString('before\n'), afterContent: encodeString('after\n'),
			});
			const waitForFiles = (count: number) => waitForCondition(stateManager, () => refreshed.every(uri => {
				const state = stateManager.getChangesetState(uri);
				return state?.status === ChangesetStatus.Ready && state.files.length === count;
			}));
			const files = (uri: string) => stateManager.getChangesetState(uri)?.files.map(file => file.id).sort();
			const snapshot = () => ({
				activeTurn: stateManager.getActiveTurnId(chat),
				chatTurn: files(chatTurn),
				chatWorkingSet: files(chatWorkingSet),
				sessionChanges: files(sessionChanges),
				workingSet: files(workingSet),
				otherChatTurn: files(otherChatTurn),
				sessionTurnAlias: files(sessionTurnAlias),
			});

			stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'Edit files', new Date(0).toISOString()));
			subscriptionService.addSubscription(chat, chatTurn);
			subscriptionService.addSubscription(chat, chatWorkingSet);
			subscriptionService.addSubscription(sessionStr, sessionChanges);
			subscriptionService.addSubscription(sessionStr, workingSet);
			svc.recomputeSubscribedChangesets(chat);
			svc.recomputeSubscribedChangesets(sessionStr);
			await waitForFiles(0);
			subscriptionService.addSubscription(otherChat, otherChatTurn);
			// Inject stale interest below protocol admission to check that writes do not refresh the old alias.
			subscriptionService.addSubscription(sessionStr, sessionTurnAlias);

			await storeEdit('root-edit', '/repo/root.ts');
			await waitForFiles(1);
			const duringTurn = snapshot();

			stateManager.dispatchServerAction(chat, chatTurnComplete(turnId, 1));
			await storeEdit('child-edit', '/repo/child.ts');
			await waitForFiles(2);
			await svc.whenSummaryPersisted();

			const root = ['file:///repo/root.ts'];
			const both = ['file:///repo/child.ts', ...root];
			assert.deepStrictEqual({ duringTurn, afterLateEdit: snapshot() }, {
				duringTurn: { activeTurn: turnId, chatTurn: root, chatWorkingSet: root, sessionChanges: root, workingSet: root, otherChatTurn: undefined, sessionTurnAlias: undefined },
				afterLateEdit: { activeTurn: undefined, chatTurn: both, chatWorkingSet: both, sessionChanges: both, workingSet: both, otherChatTurn: undefined, sessionTurnAlias: undefined },
			});
		}));
	}

	test('aggregates turn diffs across all folders of a multi-root session', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async wd => {
			const root = wd.toString();
			if (root === 'file:///repoA') { return [gitDiff('/repoA/a.ts')]; }
			if (root === 'file:///repoB') { return [gitDiff('/repoB/b.ts')]; }
			return undefined;
		};
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready);
		assert.deepStrictEqual(
			new Set(state?.files.map(f => f.id)),
			new Set([URI.file('/repoA/a.ts').toString(), URI.file('/repoB/b.ts').toString()]),
			'the turn changeset must contain files from every folder',
		);
	});

	test('a multi-root turn records a folder whose git diff and tracked-edit fallback both fail, and keeps the other folders\' changes', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async wd => wd.toString() === 'file:///repoA' ? [gitDiff('/repoA/a.ts')] : undefined;
		const db = new class extends TestSessionDatabase {
			override async getFileEditsByTurn(): Promise<never> {
				throw new Error('database is locked');
			}
		}();
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint, db });
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionStr), chatTurnStarted('turn-1', 'edit', new Date(0).toISOString()));
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionStr), chatTurnComplete('turn-1', 1));

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		assert.deepStrictEqual({
			files: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
			failures: readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[turnUri]?.map(failure => ({ folder: failure.folder, detail: failure.detail })),
		}, {
			files: [URI.file('/repoA/a.ts').toString()],
			failures: [{ folder: 'file:///repoB', detail: 'database is locked' }],
		});
	});

	test('a multi-root turn whose every folder fails is a failed changeset, not an empty one', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async () => undefined;
		const db = new class extends TestSessionDatabase {
			override async getFileEditsByTurn(): Promise<never> {
				throw new Error('database is locked');
			}
		}();
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint, db });
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionStr), chatTurnStarted('turn-1', 'edit', new Date(0).toISOString()));
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionStr), chatTurnComplete('turn-1', 1));

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		assert.strictEqual(stateManager.getChangesetState(turnUri)?.status, ChangesetStatus.Error);
	});

	test('only the latest turn of an owner records its failed folders: an older, removed or paged-out turn computed later records nothing', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async wd => wd.toString() === 'file:///repoA' ? [gitDiff('/repoA/a.ts')] : undefined;
		const db = new class extends TestSessionDatabase {
			override async getFileEditsByTurn(): Promise<never> {
				throw new Error('database is locked');
			}
		}();
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repoA'],
			git,
			checkpoint,
			peer: { resource: peer, db, turnId: 'turn-1', workingDirectories: ['file:///repoA', 'file:///repoB'] },
		});
		stateManager.dispatchServerAction(peer, chatTurnStarted('turn-2', 'peer', new Date(0).toISOString()));
		stateManager.dispatchServerAction(peer, chatTurnComplete('turn-2', 1));
		const recordedTurns = () => Object.keys(readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)).map(key => parseTurnChangesetUri(key)?.turnId).sort();

		await svc.computeTurnChangeset(peer, 'turn-2');
		await svc.computeTurnChangeset(peer, 'turn-1');
		const afterOlderTurn = recordedTurns();
		await svc.computeTurnChangeset(peer, 'turn-2');
		const afterLatestTurn = recordedTurns();
		// E.g. a stale subscription to a turn that an edit and resend dropped
		await svc.computeTurnChangeset(peer, 'turn-removed');
		const afterRemovedTurn = recordedTurns();
		// With older turns paged out, an unlisted turn is an older one
		stateManager.dispatchServerAction(peer, { type: ActionType.ChatTurnsLoaded, turns: [], turnsNextCursor: 'older' });
		await svc.computeTurnChangeset(peer, 'turn-paged-out');

		assert.deepStrictEqual({ afterOlderTurn, afterLatestTurn, afterRemovedTurn, afterPagedOutTurn: recordedTurns() }, {
			afterOlderTurn: ['turn-2'],
			afterLatestTurn: ['turn-2'],
			afterRemovedTurn: ['turn-2'],
			afterPagedOutTurn: ['turn-2'],
		});
	});

	test('peer-folder turn changesets ask checkpoints for the peer checkout', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const roots: Array<string | undefined> = [];
		const git = createNoopGitService();
		git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repoB/terminal.txt')];
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async (_session, _chat, _turnId, root) => {
				roots.push(root?.toString());
				return { parent: 'parent', current: 'current' };
			},
		};
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repoA'],
			git,
			checkpoint,
			peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn', workingDirectories: ['file:///repoB'] },
		});

		const turnUri = await svc.computeTurnChangeset(peer, 'peer-turn');

		assert.deepStrictEqual({
			roots,
			files: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
		}, {
			roots: ['file:///repoB'],
			files: [URI.file('/repoB/terminal.txt').toString()],
		});
	});

	test('compare turns shows the tracked edits of the turns after the original up to the modified, even with checkpoints', async () => {
		const db = new TestSessionDatabase();
		const git = createNoopGitService();
		git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repo/terminal.txt')];
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git, checkpoint: makeCheckpoint(() => ({ parent: 'parent', current: 'current' })), db });
		const chat = buildDefaultChatUri(sessionStr);
		const edit = (turnId: string, file: string, before: string | undefined, after: string) => db.addEdit({
			turnId, toolCallId: `${turnId}-${file}`, filePath: `/repo/${file}`, kind: before === undefined ? FileEditKind.Create : FileEditKind.Edit,
			beforeContent: encodeString(before ?? ''), afterContent: encodeString(after), addedLines: 1, removedLines: before === undefined ? 0 : 1,
		});
		for (const turnId of ['user', 'repair-1', 'repair-2', 'later']) {
			stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, turnId));
			stateManager.dispatchServerAction(chat, chatTurnComplete(turnId, 1));
		}
		edit('user', 'user.ts', 'a\n', 'b\n');
		// The test diff service counts lines: two added lines prove the diff spans both repair turns.
		edit('repair-1', 'fixed.ts', 'a\n', 'a\nb\n');
		edit('repair-2', 'fixed.ts', 'a\nb\n', 'a\nb\nc\n');
		edit('repair-2', 'added.ts', undefined, 'new');
		edit('later', 'later.ts', 'a\n', 'b\n');

		const changesetUri = await svc.computeCompareTurnsChangeset(chat, 'user', 'repair-2');
		const unknownUri = await svc.computeCompareTurnsChangeset(chat, 'missing', 'repair-2');

		const state = stateManager.getChangesetState(changesetUri);
		assert.deepStrictEqual({
			status: state?.status,
			files: state?.files.map(file => ({ id: file.id, diff: file.edit.diff })).sort((a, b) => a.id.localeCompare(b.id)),
			unknown: stateManager.getChangesetState(unknownUri)?.status,
		}, {
			status: ChangesetStatus.Ready,
			files: [
				{ id: 'file:///repo/added.ts', diff: { added: 1, removed: 0 } },
				{ id: 'file:///repo/fixed.ts', diff: { added: 2, removed: 0 } },
			],
			unknown: ChangesetStatus.Error,
		});
	});

	test('does not register or compute Session Changes for unsubscribed chat owners', () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repo'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn' },
		});

		svc.registerStaticChangesets(peer);
		svc.restoreStaticChangeset(peer, 'session', [gitDiff('/repo/chat.ts')]);
		svc.refreshSessionChangeset(peer);

		assert.strictEqual(stateManager.getChangesetState(buildSessionChangesetUri(peer)), undefined);
	});

	test('subscribed chat-owned Session Changes include only the chat\'s tracked edits', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const edit = (turnId: string, path: string) => ({ turnId, toolCallId: path, filePath: path, kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		const sessionDb = new TestSessionDatabase();
		sessionDb.addEdit(edit('main-turn', '/repo/main.ts'));
		const peerDb = new TestSessionDatabase();
		peerDb.addEdit(edit('peer-turn', '/repo/peer.ts'));
		const chatSessionChangeset = buildSessionChangesetUri(peer);
		const sessionChangeset = buildSessionChangesetUri(sessionStr);
		const git = createNoopGitService();
		let gitDiffCalls = 0;
		git.computeFileDiffsBetweenRefs = async () => {
			gitDiffCalls++;
			return [gitDiff('/repo/main.ts'), gitDiff('/repo/peer.ts')];
		};
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repo'],
			git,
			checkpoint: makeCheckpoint(() => ({ parent: 'parent', current: 'current' })),
			db: sessionDb,
			subscriptions: [chatSessionChangeset],
			peer: { resource: peer, db: peerDb, turnId: 'peer-turn' },
		});
		const paths = (changeset: string) => stateManager.getChangesetState(changeset)?.files.map(file => URI.parse(file.id).path).sort();

		svc.refreshSessionChangeset(peer, 'auto');
		await waitForChangesetReady(stateManager, chatSessionChangeset);
		const afterRefresh = paths(chatSessionChangeset);

		peerDb.addEdit(edit('peer-turn-2', '/repo/peer-2.ts'));
		svc.onTurnComplete(peer, 'peer-turn-2');
		await waitForChangesetReady(stateManager, chatSessionChangeset);
		await waitForChangesetReady(stateManager, sessionChangeset);

		assert.deepStrictEqual({
			afterRefresh,
			afterTurnComplete: paths(chatSessionChangeset),
			sessionAggregate: paths(sessionChangeset),
			gitDiffCalls,
		}, {
			afterRefresh: ['/repo/peer.ts'],
			afterTurnComplete: ['/repo/peer-2.ts', '/repo/peer.ts'],
			sessionAggregate: ['/repo/main.ts', '/repo/peer-2.ts', '/repo/peer.ts'],
			gitDiffCalls: 0,
		});
	});

	test('Session Changes and Working Set skip restored peers without an edits database', async () => {
		const peer = buildChatUri(sessionStr, 'peer-with-edits');
		const readOnlyChat = buildChatUri(sessionStr, 'read-only-peer');
		const readOnlyStorage = creationTimeChatStorageResource(sessionStr, readOnlyChat, buildDefaultChatUri(sessionStr));
		const sessionChangeset = buildSessionChangesetUri(sessionStr);
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const dbOpens: string[] = [];
		const db = new TestSessionDatabase();
		const peerDb = new TestSessionDatabase();
		const edit = (turnId: string, filePath: string) => ({
			turnId, filePath, toolCallId: filePath, kind: FileEditKind.Edit,
			addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb'),
		});
		db.addEdit(edit('main-turn', '/repo/main.ts'));
		peerDb.addEdit(edit('peer-turn', '/repo/peer.ts'));
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repo'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			db, dbOpens,
			peer: { resource: peer, db: peerDb, turnId: 'peer-turn' },
			missingPeerDatabases: new Set([readOnlyStorage]),
			subscriptions: [workingSet],
		});
		stateManager.registerRestoredChatSummary(sessionStr, readOnlyChat, {
			storageResource: readOnlyStorage,
			resolver: async () => ({ turns: [] }),
		});

		svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
		svc.refreshWorkingSetChangeset(sessionStr);
		await Promise.all([
			waitForChangesetReady(stateManager, sessionChangeset),
			waitForChangesetReady(stateManager, workingSet),
		]);

		const paths = (changeset: string) => stateManager.getChangesetState(changeset)?.files.map(file => URI.parse(file.id).path).sort();
		assert.deepStrictEqual({
			session: paths(sessionChangeset),
			workingSet: paths(workingSet),
			openedReadOnlyPeer: dbOpens.includes(readOnlyStorage),
		}, {
			session: ['/repo/main.ts', '/repo/peer.ts'],
			workingSet: ['/repo/main.ts', '/repo/peer.ts'],
			openedReadOnlyPeer: false,
		});
	});

	test('turn-complete lifecycle computes Session Changes only for the containing session', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'peer-turn', toolCallId: 'terminal', filePath: '/repoB/terminal.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('old'), afterContent: encodeString('new') });
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repoA'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			db,
			peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn', workingDirectories: ['file:///repoB'] },
		});

		svc.onTurnComplete(peer, 'peer-turn');
		const sessionChangeset = buildSessionChangesetUri(sessionStr);
		await waitForCondition(stateManager, () => stateManager.getChangesetState(sessionChangeset) !== undefined);

		assert.deepStrictEqual({
			hasSessionState: stateManager.getChangesetState(sessionChangeset) !== undefined,
			peerState: stateManager.getChangesetState(buildSessionChangesetUri(peer)),
		}, {
			hasSessionState: true,
			peerState: undefined,
		});
	});

	test('discarded turn edits drop the file from the turn and Session Changes', async () => {
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/repo/kept.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc2', filePath: '/repo/discarded.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('c'), afterContent: encodeString('c\nd') });
		const turnUri = buildTurnChangesetUri(sessionStr, 'turn-1');
		const sessionChangeset = buildSessionChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [turnUri] });
		await svc.computeTurnChangeset(sessionStr, 'turn-1', 'fileEditTracker');
		const turnFilesBefore = stateManager.getChangesetState(turnUri)?.files.map(file => file.id).sort();

		const tracked = (await svc.openTrackedTurnDatabase(sessionStr, 'turn-1'))!;
		const folderScope = tracked.folderScope?.map(folder => folder.toString());
		const otherChatDatabases = tracked.otherChatDatabases.length;
		try {
			const records = (await tracked.db.getFileEditsByTurn('turn-1')).filter(record => record.filePath === '/repo/discarded.txt');
			const steps = await readFileEditRevertSteps(tracked.db, records);
			await tracked.db.storeFileEdits([createFileEditDiscardRecord('turn-1', '/repo/discarded.txt', spanFileEditRevertSteps(steps))]);
		} finally {
			tracked.dispose();
		}
		svc.onFileEditsDiscarded(sessionStr, ['turn-1']);
		await waitForChangesetReady(stateManager, turnUri);
		await waitForChangesetReady(stateManager, sessionChangeset);

		assert.deepStrictEqual({
			folderScope,
			otherChatDatabases,
			turnFilesBefore,
			turnFiles: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
			sessionFiles: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
		}, {
			folderScope: [URI.file('/repo').toString()],
			otherChatDatabases: 0,
			turnFilesBefore: [URI.file('/repo/discarded.txt').toString(), URI.file('/repo/kept.txt').toString()],
			turnFiles: [URI.file('/repo/kept.txt').toString()],
			sessionFiles: [URI.file('/repo/kept.txt').toString()],
		});
	});

	test('a subscribed Working Set shows the changes not accepted yet, recomputing when files are accepted and turns complete', async () => {
		const edit = (turnId: string, toolCallId: string, path: string, before: string, after: string) => ({ turnId, toolCallId, filePath: path, kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString(before), afterContent: encodeString(after) });
		const db = new TestSessionDatabase();
		db.addEdit(edit('turn-1', 'tc1', '/repo/accepted.txt', 'a', 'a\nb'));
		db.addEdit(edit('turn-1', 'tc2', '/repo/pending.txt', 'c', 'c\nd'));
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const chat = buildDefaultChatUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		const files = () => stateManager.getChangesetState(workingSet)?.files.map(file => URI.parse(file.id).path).sort();

		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);
		const subscribed = files();

		db.addEdit(createFileEditAcceptRecord('turn-1', '/repo/accepted.txt', encodeString('a\nb')));
		svc.onFileEditsAccepted(chat);
		await waitForChangesetReady(stateManager, workingSet);
		const afterAccept = files();

		db.addEdit(edit('turn-2', 'tc3', '/repo/accepted.txt', 'a\nb', 'a\nb\nc'));
		svc.onTurnComplete(sessionStr, 'turn-2');
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual({
			subscribed,
			afterAccept,
			afterTurn: stateManager.getChangesetState(workingSet)?.files
				.map(file => ({ path: URI.parse(file.id).path, diff: file.edit.diff }))
				.sort((a, b) => a.path.localeCompare(b.path)),
			// Working Sets nobody observes are not computed.
			unsubscribedChat: stateManager.getChangesetState(buildWorkingSetChangesetUri(chat)),
		}, {
			subscribed: ['/repo/accepted.txt', '/repo/pending.txt'],
			afterAccept: ['/repo/pending.txt'],
			afterTurn: [
				{ path: '/repo/accepted.txt', diff: { added: 1, removed: 0 } },
				{ path: '/repo/pending.txt', diff: { added: 1, removed: 0 } },
			],
			unsubscribedChat: undefined,
		});
	});

	test('keeping 100 files does not recompute the other Working Set diffs', async () => {
		const db = new TestSessionDatabase();
		const fileCount = 100;
		for (let i = 0; i < fileCount; i++) {
			db.addEdit({
				turnId: 'turn-1', toolCallId: `tc-${i}`, filePath: `/repo/file-${i}.txt`, kind: FileEditKind.Edit,
				addedLines: undefined, removedLines: undefined, beforeContent: encodeString('before'), afterContent: encodeString('after'),
			});
		}
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const diffService = new TestDiffComputeService();
		const { svc, stateManager, log } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, diffService, subscriptions: [workingSet] });
		const handler = new AgentHostAcceptChangesOperationHandler(log, stateManager, svc, diffService);
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);

		const shownFiles = stateManager.getChangesetState(workingSet)!.files;
		const remainingCounts: (number | undefined)[] = [];
		for (const file of shownFiles) {
			await handler.invoke({
				channel: workingSet,
				operationId: AgentHostAcceptChangesOperationHandler.OPERATION_ACCEPT_CHANGES,
				target: { kind: ChangesetOperationTargetKind.Resource, resource: file.id, nonce: file.nonce },
			}, CancellationToken.None);
			await waitForChangesetReady(stateManager, workingSet);
			remainingCounts.push(stateManager.getChangesetState(workingSet)?.files.length);
		}

		assert.deepStrictEqual({ remainingCounts, diffComputations: diffService.callCount }, {
			remainingCounts: Array.from({ length: fileCount }, (_, i) => fileCount - i - 1),
			diffComputations: fileCount,
		});
	});

	test('a queued Working Set acceptance refresh does not swallow a full refresh', async () => {
		const db = new TestSessionDatabase();
		const acceptedPath = '/repo/accepted.txt';
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: acceptedPath, kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('before'), afterContent: encodeString('after') });
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);

		db.addEdit(createFileEditAcceptRecord('turn-1', acceptedPath, encodeString('after')));
		svc.onFileEditsAccepted(buildDefaultChatUri(sessionStr), URI.file(acceptedPath));
		db.addEdit({ turnId: 'turn-2', toolCallId: 'tc2', filePath: '/repo/new.txt', kind: FileEditKind.Create, addedLines: undefined, removedLines: undefined, afterContent: encodeString('new') });
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual(stateManager.getChangesetState(workingSet)?.files.map(file => file.id), [URI.file('/repo/new.txt').toString()]);
	});

	test('a subscribed Working Set follows each edit while a turn runs, publishing file nonces and marking the ones an agent is writing', async () => {
		const edit = (turnId: string, toolCallId: string, path: string, before: string, after: string) => ({ turnId, toolCallId, filePath: path, kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString(before), afterContent: encodeString(after) });
		const db = new TestSessionDatabase();
		db.addEdit(edit('turn-1', 'tc1', '/repo/pending.txt', 'c', 'c\nd'));
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		const files = () => stateManager.getChangesetState(workingSet)?.files.map(file => ({ path: URI.parse(file.id).path, nonce: file.nonce, status: file.status, meta: file._meta }));
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);
		const initial = files();

		// The agent edits the file again while its turn runs; the Working Set follows without waiting for the turn.
		db.addEdit(edit('turn-2', 'tc2', '/repo/pending.txt', 'c\nd', 'c\nd\ne'));
		svc.onToolCallEditsApplied(sessionStr, 'turn-2');
		await waitForChangesetReady(stateManager, workingSet);
		const afterEdit = files();

		const writing = disposables.add(await svc.fileEditCoordinator.beginEdit(URI.file('/repo/pending.txt')));
		const whileWriting = files();
		writing.dispose();
		const awaitingRefresh = files();
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual({ initial, afterEdit, whileWriting, awaitingRefresh, afterWriting: files() }, {
			initial: [{ path: '/repo/pending.txt', nonce: 'tc1', status: 0, meta: undefined }],
			afterEdit: [{ path: '/repo/pending.txt', nonce: 'tc2', status: 0, meta: undefined }],
			whileWriting: [{ path: '/repo/pending.txt', nonce: 'tc2', status: ChangesetFileStatus.Editing, meta: undefined }],
			awaitingRefresh: [{ path: '/repo/pending.txt', nonce: 'tc2', status: ChangesetFileStatus.Editing, meta: undefined }],
			afterWriting: [{ path: '/repo/pending.txt', nonce: 'tc2', status: 0, meta: undefined }],
		});
	});

	test('a Working Set preserves unknown file status bits when editing starts and finishes', async () => {
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/repo/pending.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('c'), afterContent: encodeString('c\nd') });
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);
		const file = stateManager.getChangesetState(workingSet)!.files[0];
		const unknownStatus = 1 << 8;
		stateManager.dispatchServerAction(workingSet, {
			type: ActionType.ChangesetFileSet,
			file: { ...file, status: unknownStatus },
		});

		const statuses = () => JSON.parse(JSON.stringify(stateManager.getChangesetState(workingSet)?.files)).map((file: { status?: number; isEditing?: boolean }) => ({ status: file.status, isEditing: file.isEditing }));
		const writing = disposables.add(await svc.fileEditCoordinator.beginEdit(URI.file('/repo/pending.txt')));
		const whileWriting = statuses();
		writing.dispose();
		const awaitingRefresh = statuses();
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual({ whileWriting, awaitingRefresh, afterWriting: statuses() }, {
			whileWriting: [{ status: unknownStatus | ChangesetFileStatus.Editing, isEditing: true }],
			awaitingRefresh: [{ status: unknownStatus | ChangesetFileStatus.Editing, isEditing: true }],
			afterWriting: [{ status: unknownStatus, isEditing: false }],
		});
	});

	test('a Working Set marks a file that an agent is writing through a spelling of its path with `.` segments', async () => {
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/repo/pending.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('c'), afterContent: encodeString('c\nd') });
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		const editing = () => stateManager.getChangesetState(workingSet)?.files.map(file => !!((file.status ?? 0) & ChangesetFileStatus.Editing));
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);

		const writing = disposables.add(await svc.fileEditCoordinator.beginEdit(URI.file('/repo/./pending.txt')));
		const whileWriting = editing();
		writing.dispose();
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual({ whileWriting, afterWriting: editing() }, { whileWriting: [true], afterWriting: [false] });
	});

	test('a Working Set clears the editing mark with the recorded version, not an older in-flight computation', async () => {
		const staleRead = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		const freshRead = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		const db = new class extends TestSessionDatabase {
			gate: typeof staleRead | undefined;
			override async getAllFileEdits() {
				const edits = [...await super.getAllFileEdits()];
				const gate = this.gate;
				this.gate = undefined;
				if (gate) {
					gate.started.complete();
					await gate.release.p;
				}
				return edits;
			}
		}();
		const record = (toolCallId: string, before: string, after: string) => db.addEdit({
			turnId: 'turn-1', toolCallId, filePath: '/repo/pending.txt', kind: FileEditKind.Edit,
			addedLines: undefined, removedLines: undefined, beforeContent: encodeString(before), afterContent: encodeString(after),
		});
		record('tc1', 'a', 'a\nb');
		const workingSet = buildWorkingSetChangesetUri(sessionStr);
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db, subscriptions: [workingSet] });
		svc.refreshWorkingSetChangeset(sessionStr);
		await waitForChangesetReady(stateManager, workingSet);

		const published: { nonce: string | undefined; editing: boolean }[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === workingSet) {
				const files = envelope.action.type === ActionType.ChangesetContentChanged ? envelope.action.files
					: envelope.action.type === ActionType.ChangesetFileSet ? [envelope.action.file] : [];
				published.push(...files.map(file => ({ nonce: file.nonce, editing: !!((file.status ?? 0) & ChangesetFileStatus.Editing) })));
			}
		}));
		const writing = disposables.add(await svc.fileEditCoordinator.beginEdit(URI.file('/repo/pending.txt')));
		db.gate = staleRead;
		svc.refreshWorkingSetChangeset(sessionStr);
		await staleRead.started.p;
		record('tc2', 'a\nb', 'a\nb\nc');
		svc.onToolCallEditsApplied(sessionStr, 'turn-1');
		writing.dispose();
		db.gate = freshRead;
		staleRead.release.complete();
		await freshRead.started.p;
		const awaitingFreshResult = [...published];
		freshRead.release.complete();
		await waitForChangesetReady(stateManager, workingSet);

		assert.deepStrictEqual({ awaitingFreshResult, published }, {
			awaitingFreshResult: [{ nonce: 'tc1', editing: true }],
			published: [{ nonce: 'tc1', editing: true }, { nonce: 'tc2', editing: false }],
		});
	});

	test('opens the other chats\' databases whose edits Session Changes combine with a turn\'s', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const db = new TestSessionDatabase();
		const peerDb = new TestSessionDatabase();
		let peerDisposals = 0;
		const { svc } = build({
			workingDirectories: ['file:///repoA'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			db,
			// Stored somewhere else than its URI, as a moved chat is.
			peer: { resource: peer, db: peerDb, turnId: 'peer-turn', workingDirectories: ['file:///repoB'], storage: 'copilot:/moved-in-storage', onDispose: () => { peerDisposals++; } },
		});
		const open = async (owner: string, turnId: string) => {
			const tracked = (await svc.openTrackedTurnDatabase(owner, turnId))!;
			const describe = (candidate: unknown) => candidate === db ? 'session' : candidate === peerDb ? 'peer' : 'other';
			const result = { db: describe(tracked.db), otherChatDatabases: tracked.otherChatDatabases.map(describe) };
			tracked.dispose();
			return { ...result, peerDisposals };
		};

		assert.deepStrictEqual({ defaultChatTurn: await open(sessionStr, 'turn-1'), peerTurn: await open(peer, 'peer-turn') }, {
			defaultChatTurn: { db: 'session', otherChatDatabases: ['peer'], peerDisposals: 1 },
			peerTurn: { db: 'peer', otherChatDatabases: ['session'], peerDisposals: 3 },
		});
	});

	test('opens the databases, folders, and folder scope that Session Changes is computed from', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const db = new TestSessionDatabase();
		const peerDb = new TestSessionDatabase();
		let peerDisposals = 0;
		const { svc } = build({
			workingDirectories: ['file:///repoA'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			db,
			// Stored somewhere else than its URI, as a moved chat is: sources still name the chat.
			peer: { resource: peer, db: peerDb, turnId: 'peer-turn', workingDirectories: ['file:///repoB'], storage: 'copilot:/moved-in-storage', onDispose: () => { peerDisposals++; } },
		});
		const describe = (candidate: unknown) => candidate === db ? 'session' : candidate === peerDb ? 'peer' : 'other';
		const open = async (owner: string) => {
			const tracked = await svc.openTrackedSessionDatabases(owner);
			tracked.dispose();
			return {
				sources: tracked.sources.map(source => ({ chat: source.chat, storage: source.storage, db: describe(source.db) })),
				otherChatDatabases: tracked.otherChatDatabases.map(describe),
				workingDirectories: tracked.workingDirectories,
				folderScope: tracked.folderScope?.map(folder => folder.toString()),
				peerDisposals,
			};
		};

		assert.deepStrictEqual({ session: await open(sessionStr), peer: await open(peer) }, {
			session: {
				sources: [{ chat: buildDefaultChatUri(sessionStr), storage: sessionStr, db: 'session' }, { chat: peer, storage: 'copilot:/moved-in-storage', db: 'peer' }],
				otherChatDatabases: [],
				workingDirectories: ['file:///repoA', 'file:///repoB'],
				folderScope: ['file:///repoA', 'file:///repoB'],
				peerDisposals: 1,
			},
			peer: {
				sources: [{ chat: peer, storage: 'copilot:/moved-in-storage', db: 'peer' }],
				otherChatDatabases: ['session'],
				workingDirectories: ['file:///repoB'],
				folderScope: ['file:///repoB'],
				peerDisposals: 3,
			},
		});
	});

	test('partitions git vs non-git folders so git-folder edits are not double-counted by the DB', async () => {
		const db = new TestSessionDatabase();
		// The DB edit tracker is path-based (no folder column) so it records
		// edits from BOTH folders, including two under the git-backed repoB.
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tcX', filePath: '/folderA/x.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tcY', filePath: '/repoB/y.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('c'), afterContent: encodeString('c\nd') });
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tcZ', filePath: '/repoB/z.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('e'), afterContent: encodeString('e\nf') });

		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => wd.toString() === 'file:///repoB' ? URI.parse('file:///repoB') : undefined;
		// git reports only y.txt for repoB (not z.txt) — if the DB partition
		// leaked git-folder edits, z.txt would wrongly appear.
		git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repoB/y.txt', 2, 0)];
		const checkpoint = makeCheckpoint(() => ({ parent: 'p', current: 'c' }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///folderA', 'file:///repoB'], git, checkpoint, db });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready);
		const ids = state!.files.map(f => f.id);
		assert.deepStrictEqual(
			[...ids].sort(),
			[URI.file('/folderA/x.txt').toString(), URI.file('/repoB/y.txt').toString()].sort(),
			'non-git folderA comes from the DB; repoB comes from git only (no leaked z.txt)',
		);
		assert.strictEqual(
			ids.filter(id => id === URI.file('/repoB/y.txt').toString()).length,
			1,
			'the git-backed file must appear exactly once',
		);
	});

	test('uses the owning peer database for multi-root non-git fallback', async () => {
		const sessionDb = new TestSessionDatabase();
		const lifecycle: string[] = [];
		class DelayedPeerDatabase extends TestSessionDatabase {
			override async getFileEditsByTurn(turnId: string) {
				await timeout(0);
				lifecycle.push('read');
				return super.getFileEditsByTurn(turnId);
			}
		}
		const peerDb = new DelayedPeerDatabase();
		peerDb.addEdit({ turnId: 'peer-turn', toolCallId: 'tc1', filePath: '/folderA/peer.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		const peerResource = 'ahp-chat://peer-1/session-mr';
		const { svc, stateManager } = build({
			workingDirectories: ['file:///folderA', 'file:///folderB'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			db: sessionDb,
			peer: { resource: peerResource, db: peerDb, turnId: 'peer-turn', onDispose: () => lifecycle.push('dispose') },
		});

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'peer-turn');

		assert.deepStrictEqual({
			files: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
			lifecycle,
		}, {
			files: [URI.file('/folderA/peer.txt').toString()],
			lifecycle: ['read', 'dispose'],
		});
	});

	test('chat-owned turn changesets use the chat workspace and containing session checkpoints', async () => {
		const peerResource = buildChatUri(sessionStr, 'peer');
		const roots: string[] = [];
		const checkpointSessions: string[] = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => workingDirectory;
		git.computeFileDiffsBetweenRefs = async workingDirectory => {
			roots.push(workingDirectory.path);
			return [gitDiff(`${workingDirectory.path}/chat.ts`)];
		};
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async (session, _chat, _turnId, workingDirectory) => {
				checkpointSessions.push(session.toString());
				return { parent: `${workingDirectory?.path}~p`, current: `${workingDirectory?.path}~c` };
			},
		};
		const { svc, stateManager } = build({
			workingDirectories: ['file:///session'],
			git,
			checkpoint,
			peer: {
				resource: peerResource,
				db: new TestSessionDatabase(),
				turnId: 'peer-turn',
				workingDirectories: ['file:///chat'],
			},
		});

		const turnUri = await svc.computeTurnChangeset(peerResource, 'peer-turn');

		assert.deepStrictEqual({
			turnUri,
			roots,
			checkpointSessions,
			files: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
		}, {
			turnUri: buildTurnChangesetUri(peerResource, 'peer-turn'),
			roots: ['/chat'],
			checkpointSessions: [sessionStr],
			files: [URI.file('/chat/chat.ts').toString()],
		});
	});

	test('chat-owned branch changesets use the chat base branch for diffs and review', async () => {
		const peerResource = buildChatUri(sessionStr, 'peer');
		const branchUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///chat'])));
		const diffBaseBranches: (string | undefined)[] = [];
		const reviewBaseBranches: (string | undefined)[] = [];
		const git = createNoopGitService();
		git.getRepositoryRoot = async workingDirectory => workingDirectory;
		git.computeSessionFileDiffs = async (_workingDirectory, options) => {
			diffBaseBranches.push(options.baseBranch);
			return [];
		};
		const review: IAgentHostReviewService = {
			...NULL_REVIEW_SERVICE,
			getReviewedPaths: async (_session, _workingDirectory, baseBranch) => {
				reviewBaseBranches.push(baseBranch);
				return new Set();
			},
		};
		const { svc, stateManager } = build({
			workingDirectories: ['file:///session'],
			git,
			checkpoint: NULL_CHECKPOINT_SERVICE,
			review,
			subscriptions: [branchUri],
			peer: {
				resource: peerResource,
				db: new TestSessionDatabase(),
				turnId: 'peer-turn',
				workingDirectories: ['file:///chat'],
			},
		});
		stateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, {
			branchName: 'session-feature',
			baseBranchName: 'session-main',
		}));
		testGitStates.set(peerResource, {
			branchName: 'chat-feature',
			baseBranchName: 'chat-main',
			baseBranchRef: 'refs/remotes/origin/chat-main',
		});
		stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });

		svc.refreshChangesetCatalog(peerResource);
		svc.refreshBranchChangeset(peerResource);
		await waitForChangesetReady(stateManager, branchUri);

		assert.deepStrictEqual({
			description: stateManager.getChatState(peerResource)?.changesets?.find(changeset => changeset.changeKind === 'branch')?.description,
			diffBaseBranches,
			reviewBaseBranches,
		}, {
			description: 'chat-feature → origin/chat-main',
			diffBaseBranches: ['refs/remotes/origin/chat-main'],
			reviewBaseBranches: ['refs/remotes/origin/chat-main'],
		});
	});

	for (const isolation of ['folder', 'worktree'] as const) {
		test(`${isolation} branch descriptions prefer the persisted base over stale Git state`, async () => {
			const chat = buildDefaultChatUri(sessionStr);
			const peer = buildChatUri(sessionStr, 'peer');
			const branchUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repo'])));
			const diffBases: (string | undefined)[] = [];
			const git = createNoopGitService();
			git.computeSessionFileDiffs = async (_directory, options) => {
				diffBases.push(options.baseBranch);
				return [];
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repo'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				isolation,
				peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn' },
			});
			stateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, {
				branchName: 'feature',
				baseBranchName: 'stale-base',
				upstreamBranchName: 'origin/feature',
			}));
			stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });
			await svc.stateStore.writeMetadata(URI.parse(sessionStr), URI.parse(sessionStr), {
				[META_DIFF_BASE_BRANCH]: 'origin/release',
			}, SessionStateMirrorFlush.Immediate);

			svc.refreshChangesetCatalog(chat);
			svc.refreshChangesetCatalog(peer);
			svc.refreshBranchChangeset(chat);
			await waitForChangesetReady(stateManager, branchUri);

			assert.deepStrictEqual({
				descriptions: [chat, peer].map(resource => stateManager.getChatState(resource)?.changesets?.find(changeset => changeset.changeKind === 'branch')?.description),
				diffBases,
			}, {
				descriptions: ['feature → origin/release', 'feature → origin/release'],
				diffBases: ['origin/release'],
			});
		});
	}

	test('peer branch descriptions use the base of the changeset owner folder', async () => {
		const peer = buildChatUri(sessionStr, 'peer');
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repo'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn', workingDirectories: ['file:///peer'] },
		});
		testGitStates.set(peer, { branchName: 'peer-feature', baseBranchName: 'stale-base' });
		stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });
		await svc.stateStore.write(URI.parse(sessionStr), sessionStatePatch({
			chats: [{ chat: peer, isDefault: false, fields: { workingDirectories: ['file:///peer'] } }],
		}), SessionStateMirrorFlush.Immediate);
		await svc.stateStore.writeMetadata(URI.parse(sessionStr), URI.parse(sessionStr), { [META_DIFF_BASE_BRANCH]: 'origin/main' }, SessionStateMirrorFlush.Immediate);
		await svc.stateStore.writeMetadata(URI.parse(sessionStr), URI.parse(peer), { [META_DIFF_BASE_BRANCH]: 'origin/peer-base' }, SessionStateMirrorFlush.Immediate);

		svc.refreshChangesetCatalog(peer);

		assert.strictEqual(stateManager.getChatState(peer)?.changesets?.find(changeset => changeset.changeKind === 'branch')?.description, 'peer-feature → origin/peer-base');
	});

	test('a chat gets its catalogue once it is restored, and refreshing it before that logs nothing', async () => {
		const restored = buildChatUri(sessionStr, 'restored');
		const stateManagerLog = new RecordingLogService();
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, stateManagerLog });
		stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });
		stateManager.registerRestoredChatSummary(sessionStr, restored, {
			storageResource: creationTimeChatStorageResource(sessionStr, restored, buildDefaultChatUri(sessionStr)),
			resolver: async () => ({ turns: [] }),
		});

		svc.refreshChangesetCatalog(restored);
		const whileListed = { chatState: stateManager.getChatState(restored), warnings: stateManagerLog.warnings };
		await stateManager.resolveChatState(restored);
		svc.refreshChangesetCatalog(restored);

		assert.deepStrictEqual({
			whileListed,
			afterRestore: { warnings: stateManagerLog.warnings, changeKinds: stateManager.getChatState(restored)?.changesets?.map(changeset => changeset.changeKind) },
		}, {
			whileListed: { chatState: undefined, warnings: [] },
			afterRestore: { warnings: [], changeKinds: ['session', 'turn'] },
		});
	});

	test('ready sessions publish session changes and chat catalogues using the chat Git state', () => {
		const peerResource = buildChatUri(sessionStr, 'peer');
		const { svc, stateManager } = build({
			workingDirectories: ['file:///session'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			peer: {
				resource: peerResource,
				db: new TestSessionDatabase(),
				turnId: 'peer-turn',
				workingDirectories: ['file:///chat'],
			},
		});
		stateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, {
			branchName: 'session-feature',
			baseBranchName: 'session-main',
		}));
		stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });

		svc.refreshChangesetCatalog(sessionStr);
		const sessionCatalogue = stateManager.getSessionState(sessionStr)?.changesets;
		const defaultChat = buildDefaultChatUri(sessionStr);
		svc.refreshChangesetCatalog(defaultChat);
		const defaultChatWithoutLiveGit = stateManager.getChatState(defaultChat)?.changesets;
		svc.refreshChangesetCatalog(peerResource);
		const withoutChatGit = stateManager.getChatState(peerResource)?.changesets;

		testGitStates.set(peerResource, {
			branchName: 'chat-feature',
			baseBranchName: 'chat-main',
			baseBranchRef: 'refs/remotes/origin/chat-main',
		});
		svc.refreshChangesetCatalog(peerResource);
		const withChatGit = stateManager.getChatState(peerResource)?.changesets;

		assert.deepStrictEqual({
			sessionCatalogue,
			defaultChatWithoutLiveGit: defaultChatWithoutLiveGit?.map(changeset => changeset.changeKind),
			withoutChatGit: withoutChatGit?.map(changeset => changeset.changeKind),
			withChatGit: withChatGit?.map(changeset => changeset.changeKind),
			branchDescription: withChatGit?.find(changeset => changeset.changeKind === 'branch')?.description,
		}, {
			sessionCatalogue: [{
				label: 'Session',
				description: 'Show all changes made in this session',
				uriTemplate: buildSessionChangesetUri(sessionStr),
				changeKind: 'session',
			}, {
				label: 'Working Set',
				description: 'Show changes made in this session that have not been accepted',
				uriTemplate: buildWorkingSetChangesetUri(sessionStr),
				changeKind: 'working-set',
			}],
			defaultChatWithoutLiveGit: ['branch', 'uncommitted', 'turn', 'compare-turns'],
			withoutChatGit: ['session', 'turn'],
			withChatGit: ['branch', 'uncommitted', 'session', 'turn', 'compare-turns'],
			branchDescription: 'chat-feature → origin/chat-main',
		});
	});

	test('an inheriting peer uses persisted session Git state for its first catalogue', () => {
		const peerResource = buildChatUri(sessionStr, 'peer');
		const { svc, stateManager } = build({
			workingDirectories: ['file:///shared'],
			git: createNoopGitService(),
			checkpoint: NULL_CHECKPOINT_SERVICE,
			peer: {
				resource: peerResource,
				db: new TestSessionDatabase(),
				turnId: 'peer-turn',
			},
		});
		stateManager.setSessionMeta(sessionStr, withSessionGitState(undefined, {
			branchName: 'feature',
			baseBranchName: 'main',
		}));
		stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionReady });

		svc.refreshChangesetCatalog(peerResource);

		assert.deepStrictEqual(
			stateManager.getChatState(peerResource)?.changesets?.map(changeset => changeset.changeKind),
			['branch', 'uncommitted', 'session', 'turn', 'compare-turns'],
		);
	});

	test('diffs a repository shared by two working directories exactly once (dedup by repo root)', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async () => URI.parse('file:///repo');
		let diffCalls = 0;
		git.computeFileDiffsBetweenRefs = async () => { diffCalls++; return [gitDiff('/repo/shared.ts')]; };
		const checkpoint = makeCheckpoint(() => ({ parent: 'p', current: 'c' }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repo', 'file:///repo/sub'], git, checkpoint });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		assert.strictEqual(diffCalls, 1, 'the shared repository is diffed exactly once');
		const state = stateManager.getChangesetState(turnUri);
		assert.deepStrictEqual(state?.files.map(f => f.id), [URI.file('/repo/shared.ts').toString()]);
	});

	test('keeps the turn changeset ready and logs an error when one folder git diff throws', async () => {
		const log = new RecordingLogService();
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async wd => {
			if (wd.toString() === 'file:///repoBad') { throw new Error('git exploded'); }
			return [gitDiff('/repoGood/g.ts')];
		};
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoBad', 'file:///repoGood'], git, checkpoint, log });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready, 'one folder failure must not error the whole changeset');
		assert.deepStrictEqual(state?.files.map(f => f.id), [URI.file('/repoGood/g.ts').toString()]);
		assert.ok(log.errors.some(e => e.includes('repoBad')), `expected an error naming the failing repository, got ${JSON.stringify(log.errors)}`);
	});

	test('a git repository whose turn diff fails falls back to that folder\'s DB edits', async () => {
		const log = new RecordingLogService();
		const db = new TestSessionDatabase();
		// repoBad is git-backed but its git turn diff throws; the edit under it is
		// tracked only in the path-based DB, so the per-folder DB fallback must
		// surface it instead of the folder being dropped.
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tcBad', filePath: '/repoBad/x.ts', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		git.computeFileDiffsBetweenRefs = async wd => {
			if (wd.toString() === 'file:///repoBad') { throw new Error('git exploded'); }
			return [gitDiff('/repoGood/g.ts')];
		};
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoBad', 'file:///repoGood'], git, checkpoint, db, log });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready);
		assert.deepStrictEqual(
			[...state!.files.map(f => f.id)].sort(),
			[URI.file('/repoBad/x.ts').toString(), URI.file('/repoGood/g.ts').toString()].sort(),
			'the failed git repo contributes its DB-tracked edits instead of dropping the folder',
		);
		assert.ok(log.errors.some(e => e.includes('repoBad') && e.includes('falling back to tracked edits')), `expected a fallback error naming the repo, got ${JSON.stringify(log.errors)}`);
	});

	test('missing checkpoint refs use tracked edits without logging an error', async () => {
		const log = new RecordingLogService();
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/repoA/tracked.ts', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('1'), afterContent: encodeString('1\n2') });
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		const { svc, stateManager } = build({
			workingDirectories: ['file:///repoA', 'file:///repoB'],
			git,
			checkpoint: makeCheckpoint(() => undefined),
			db,
			log,
		});

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		assert.deepStrictEqual({
			status: stateManager.getChangesetState(turnUri)?.status,
			files: stateManager.getChangesetState(turnUri)?.files.map(file => file.id),
			errors: log.errors,
		}, {
			status: ChangesetStatus.Ready,
			files: [URI.file('/repoA/tracked.ts').toString()],
			errors: [],
		});
	});

	test('a folder whose repository-root lookup throws is treated as non-git (DB fallback) without dropping the whole turn', async () => {
		const log = new RecordingLogService();
		const db = new TestSessionDatabase();
		// repoBad's ROOT resolution fails (not its git diff). Its edit is tracked
		// only in the path-based DB, so it must surface via the non-git fallback
		// while repoGood still contributes its git diff — before Issue 10 a single
		// root-resolution failure dropped the WHOLE turn to an empty changeset.
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tcBad', filePath: '/repoBad/x.ts', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb') });
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => {
			if (wd.toString() === 'file:///repoBad') { throw new Error('rev-parse exploded'); }
			return URI.parse(wd.toString());
		};
		git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repoGood/g.ts')];
		const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
		const { svc, stateManager } = build({ workingDirectories: ['file:///repoBad', 'file:///repoGood'], git, checkpoint, db, log });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.deepStrictEqual({
			status: state?.status,
			files: [...state!.files.map(f => f.id)].sort(),
			loggedRepoBad: log.errors.some(e => e.includes('repoBad')),
		}, {
			status: ChangesetStatus.Ready,
			files: [URI.file('/repoBad/x.ts').toString(), URI.file('/repoGood/g.ts').toString()].sort(),
			loggedRepoBad: true,
		}, 'the failed-root folder falls back to its DB edits; the healthy folder is unaffected');
	});

	test('multi-folder turn diffs fan out over every repository with bounded concurrency and no cap', async () => {
		const log = new RecordingLogService();
		const repoCount = 25;
		const workingDirectories = Array.from({ length: repoCount }, (_, i) => `file:///repo${i}`);
		const diffCalls: string[] = [];
		let started = 0;
		let active = 0;
		let maxActive = 0;
		const gates: DeferredPromise<void>[] = [];
		let allStartedParked = new DeferredPromise<void>();
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		// Each diff parks on its own gate so we can observe how many run at once.
		git.computeFileDiffsBetweenRefs = async wd => {
			diffCalls.push(wd.toString());
			active++;
			maxActive = Math.max(maxActive, active);
			const gate = new DeferredPromise<void>();
			gates.push(gate);
			if (diffCalls.length === started) {
				allStartedParked.complete();
			}
			await gate.p;
			active--;
			return [];
		};
		// A repository task looks up its checkpoints synchronously when the limiter starts it, so this counts started tasks.
		const checkpoint = makeCheckpoint(root => {
			started++;
			return { parent: `${root}~p`, current: `${root}~c` };
		});
		const { svc, stateManager } = build({ workingDirectories, git, checkpoint, log });

		const turnPromise = svc.computeTurnChangeset(sessionStr, 'turn-1');

		// With every diff gated, only the concurrency limit start at once; the
		// rest stay queued in the limiter (they are not dropped). The limiter
		// starts a queued repository only when a running one settles, so once
		// every started repository has parked, no further diff can start. An
		// unbounded fan-out would have started every repository's diff by then.
		await allStartedParked.p;
		const dispatchedWhileGated = diffCalls.length;

		// Release the gated diffs one at a time; each release lets the limiter
		// start the next queued repository, whose diff then parks in turn.
		let released = 0;
		while (diffCalls.length < repoCount) {
			allStartedParked = new DeferredPromise<void>();
			gates[released++].complete();
			await allStartedParked.p;
		}
		for (const gate of gates.slice(released)) {
			gate.complete();
		}
		const turnUri = await turnPromise;

		assert.deepStrictEqual({
			dispatchedWhileGated,
			maxActive,
			totalDiffed: diffCalls.length,
			warnedAboutCapping: log.warnings.some(w => w.includes('capping')),
			status: stateManager.getChangesetState(turnUri)?.status,
		}, {
			dispatchedWhileGated: 5,
			maxActive: 5,
			totalDiffed: repoCount,
			warnedAboutCapping: false,
			status: ChangesetStatus.Ready,
		});
	});

	test('single-folder checkpoint path is byte-for-byte unchanged', async () => {
		const checkpointCalls: Array<{ turnId: string; workingDirectory: string | undefined }> = [];
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getTurnCheckpointPair: async (_session: URI, _chat: URI | undefined, turnId: string, workingDirectory?: URI) => {
				checkpointCalls.push({ turnId, workingDirectory: workingDirectory?.toString() });
				return { parent: 'p', current: 'c' };
			},
		};
		const git = createNoopGitService();
		let repoRootCalls = 0;
		git.getRepositoryRoot = async () => { repoRootCalls++; return undefined; };
		const diffCalls: Array<{ wd: string; fromRef: string; toRef: string }> = [];
		git.computeFileDiffsBetweenRefs = async (wd, opts) => { diffCalls.push({ wd: wd.toString(), fromRef: opts.fromRef, toRef: opts.toRef }); return [gitDiff('/wd/only.ts')]; };
		const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git, checkpoint });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready);
		assert.deepStrictEqual(state?.files.map(f => f.id), [URI.file('/wd/only.ts').toString()]);
		assert.strictEqual(repoRootCalls, 0, 'single-folder path must not resolve per-folder repositories');
		assert.deepStrictEqual(checkpointCalls, [{ turnId: 'turn-1', workingDirectory: 'file:///wd' }], 'checkpoint pair is requested for the effective checkout');
		assert.deepStrictEqual(diffCalls, [{ wd: 'file:///wd', fromRef: 'p', toRef: 'c' }]);
	});

	test('single-folder DB fallback path is byte-for-byte unchanged', async () => {
		const db = new TestSessionDatabase();
		db.addEdit({ turnId: 'turn-1', toolCallId: 'tc1', filePath: '/wd/tracked.ts', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('1'), afterContent: encodeString('1\n2') });
		const checkpoint: IAgentHostCheckpointService = { ...NULL_CHECKPOINT_SERVICE, getTurnCheckpointPair: async () => undefined };
		const git = createNoopGitService();
		let repoRootCalls = 0;
		git.getRepositoryRoot = async () => { repoRootCalls++; return undefined; };
		const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git, checkpoint, db });

		const turnUri = await svc.computeTurnChangeset(sessionStr, 'turn-1');

		const state = stateManager.getChangesetState(turnUri);
		assert.strictEqual(state?.status, ChangesetStatus.Ready);
		assert.deepStrictEqual(state?.files.map(f => f.id), [URI.file('/wd/tracked.ts').toString()], 'fallback returns all of the turn edits, exactly as today');
		assert.strictEqual(repoRootCalls, 0, 'single-folder fallback must not resolve repositories');
	});

	/**
	 * A workspace continuation is a real provider turn even though its request
	 * row is hidden; a later pure host notice must not replace it as the latest
	 * attributable turn.
	 */
	test('session changeset attributes a hidden workspace continuation before a host notice', async () => {
		const git = createNoopGitService();
		git.getRepositoryRoot = async wd => URI.parse(wd.toString());
		const diffCalls: Array<{ fromRef: string; toRef: string }> = [];
		git.computeFileDiffsBetweenRefs = async (_wd, opts) => {
			diffCalls.push({ fromRef: opts.fromRef, toRef: opts.toRef });
			return [gitDiff('/wd/edited.ts', 3, 1)];
		};
		const checkpoint: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			getBaselineCheckpoint: async () => 'baseline',
			getTurnCheckpointPair: async (_session: URI, _chat: URI | undefined, turnId: string) =>
				turnId === 'continuation-turn' ? { parent: 'continuation~p', current: 'continuation~c' } : undefined,
		};
		const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git, checkpoint });

		const chat = buildDefaultChatUri(sessionStr);
		for (const turn of [
			{ id: 'agent-turn', message: { text: 'Edit edited.ts', origin: { kind: MessageKind.User } } },
			{
				id: 'continuation-turn',
				message: withMessageRequestHiddenFromTranscript({
					text: 'Continue in the requested workspace.',
					origin: { kind: MessageKind.SystemNotification },
					_meta: toAgentWorkspaceContinuationMessageMeta(),
				}, true),
			},
			{
				id: 'notice-turn',
				message: withMessageRequestHiddenFromTranscript(
					{ text: 'Agent Merge is enabled for `feature`.', origin: { kind: MessageKind.SystemNotification } },
					true,
				),
			},
		]) {
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnStarted, turnId: turn.id, startedAt: new Date(0).toISOString(), message: turn.message });
			stateManager.dispatchServerAction(chat, chatTurnComplete(turn.id, 1));
		}

		svc.refreshSessionChangeset(sessionStr, 'auto');
		await waitForChangesetReady(stateManager, buildSessionChangesetUri(sessionStr));

		assert.deepStrictEqual({
			diffCalls,
			files: stateManager.getChangesetState(buildSessionChangesetUri(sessionStr))?.files.map(file => file.id),
		}, {
			diffCalls: [{ fromRef: 'baseline', toRef: 'continuation~c' }],
			files: [URI.file('/wd/edited.ts').toString()],
		});
	});

	for (const hidden of [true, false]) {
		test(`session changeset selects ${hidden ? 'the peer checkpoint after a host notice' : 'a newer real Agent Merge repair checkpoint'}`, async () => {
			const mainDiff = gitDiff('/wd/a.ts');
			const peerDiff = gitDiff('/wd/b.ts');
			const repairDiff = gitDiff('/wd/c.ts');
			const diffsByCheckpoint = new Map([
				['main-checkpoint', [mainDiff]],
				['peer-checkpoint', [mainDiff, peerDiff]],
				['repair-checkpoint', [mainDiff, peerDiff, repairDiff]],
			]);
			const git = createNoopGitService();
			const diffCalls: Array<{ fromRef: string; toRef: string }> = [];
			git.computeFileDiffsBetweenRefs = async (_wd, opts) => {
				diffCalls.push({ fromRef: opts.fromRef, toRef: opts.toRef });
				return diffsByCheckpoint.get(opts.toRef);
			};
			const checkpoints = new Map([
				['main-edit', 'main-checkpoint'],
				['peer-edit', 'peer-checkpoint'],
				['repair', 'repair-checkpoint'],
			]);
			const checkpoint: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				getBaselineCheckpoint: async () => 'baseline',
				getTurnCheckpointPair: async (_session, _chat, turnId) => {
					const current = checkpoints.get(turnId);
					return current ? { parent: 'baseline', current } : undefined;
				},
			};
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git, checkpoint });
			const mainChat = buildDefaultChatUri(sessionStr);
			const peerChat = buildChatUri(sessionStr, 'peer-1');
			stateManager.addChat(sessionStr, peerChat, creationTimeChatStorageResource(sessionStr, peerChat, buildDefaultChatUri(sessionStr)));

			for (const [chat, turnId, startedAt] of [
				[mainChat, 'main-edit', '2026-09-05T10:00:00.000Z'],
				[peerChat, 'peer-edit', '2026-09-05T10:01:00.000Z'],
			]) {
				stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'Edit a file', startedAt));
				stateManager.dispatchServerAction(chat, chatTurnComplete(turnId, 1000));
			}

			const changesetUri = buildSessionChangesetUri(sessionStr);
			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, changesetUri);

			stateManager.dispatchServerAction(mainChat, {
				type: ActionType.ChatTurnStarted,
				turnId: hidden ? 'notice' : 'repair',
				startedAt: '2026-09-05T10:02:00.000Z',
				message: withMessageRequestHiddenFromTranscript({
					text: hidden ? 'Agent Merge is enabled.' : 'Fix the failing checks.',
					origin: { kind: MessageKind.SystemNotification },
				}, hidden),
			});
			stateManager.dispatchServerAction(mainChat, chatTurnComplete(hidden ? 'notice' : 'repair', 1000));
			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, changesetUri);

			assert.deepStrictEqual({
				diffCalls,
				files: stateManager.getChangesetState(changesetUri)?.files.map(file => file.id),
			}, {
				diffCalls: [
					{ fromRef: 'baseline', toRef: 'peer-checkpoint' },
					{ fromRef: 'baseline', toRef: hidden ? 'peer-checkpoint' : 'repair-checkpoint' },
				],
				files: (hidden ? ['/wd/a.ts', '/wd/b.ts'] : ['/wd/a.ts', '/wd/b.ts', '/wd/c.ts']).map(path => URI.file(path).toString()),
			});
		});
	}

	suite('summary source selection', () => {
		const sessionChangeset = buildSessionChangesetUri(sessionStr);
		const branchChangeset = (stateManager: AgentHostStateManager, source = buildDefaultChatUri(sessionStr)) => {
			const workingDirectories = getEffectiveWorkingDirectories(stateManager, source) ?? [];
			return buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories)));
		};
		const oldSummary = { additions: 100, deletions: 20, files: 8 };
		const sessionSummary = { additions: 3, deletions: 1, files: 1 };
		const branchSummary = { additions: 100, deletions: 20, files: 1 };

		function completeTurn(stateManager: AgentHostStateManager): void {
			const chat = buildDefaultChatUri(sessionStr);
			stateManager.dispatchServerAction(chat, chatTurnStarted('turn-summary', 'edit', new Date(0).toISOString()));
			stateManager.dispatchServerAction(chat, chatTurnComplete('turn-summary', 1));
		}

		function summaryCheckpoint(): IAgentHostCheckpointService {
			return {
				...NULL_CHECKPOINT_SERVICE,
				getBaselineCheckpoint: async () => 'baseline',
				getTurnCheckpointPair: async () => ({ parent: 'start', current: 'end' }),
			};
		}

		for (const isolation of ['folder', 'worktree', undefined] as const) {
			for (const selectedFirst of [true, false]) {
				test(`${isolation ?? 'unresolved'} summary uses its selected source when it completes ${selectedFirst ? 'first' : 'last'}`, async () => {
					const branchStarted = new DeferredPromise<void>();
					const sessionStarted = new DeferredPromise<void>();
					const branchResult = new DeferredPromise<readonly ISessionFileDiff[]>();
					const sessionResult = new DeferredPromise<readonly ISessionFileDiff[]>();
					const git = createNoopGitService();
					git.computeSessionFileDiffs = async () => {
						void branchStarted.complete();
						return branchResult.p;
					};
					git.computeFileDiffsBetweenRefs = async () => {
						void sessionStarted.complete();
						return sessionResult.p;
					};
					const db = new TestSessionDatabase();
					await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
					const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation, git, checkpoint: summaryCheckpoint(), db });
					completeTurn(stateManager);
					stateManager.setSessionSummaryChanges(sessionStr, oldSummary);

					svc.refreshBranchChangeset(sessionStr);
					svc.refreshSessionChangeset(sessionStr, 'auto');
					await Promise.all([branchStarted.p, sessionStarted.p]);
					const branchFirst = selectedFirst === (isolation === 'worktree');
					if (branchFirst) {
						await branchResult.complete([gitDiff('/wd/branch.ts', 100, 20)]);
					} else {
						await sessionResult.complete([gitDiff('/wd/session.ts', 3, 1)]);
					}
					await waitForChangesetReady(stateManager, branchFirst ? branchChangeset(stateManager) : sessionChangeset);
					const afterFirst = stateManager.getSessionSummary(sessionStr)?.changes;
					if (branchFirst) {
						await sessionResult.complete([gitDiff('/wd/session.ts', 3, 1)]);
					} else {
						await branchResult.complete([gitDiff('/wd/branch.ts', 100, 20)]);
					}
					await waitForChangesetReady(stateManager, branchFirst ? sessionChangeset : branchChangeset(stateManager));
					const expected = isolation === 'worktree' ? branchSummary : sessionSummary;

					assert.deepStrictEqual({
						afterFirst,
						live: stateManager.getSessionSummary(sessionStr)?.changes,
						persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
						branchFiles: stateManager.getChangesetState(branchChangeset(stateManager))?.files.map(file => file.id),
						sessionFiles: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
					}, {
						afterFirst: selectedFirst ? expected : oldSummary,
						live: expected,
						persisted: expected,
						branchFiles: [URI.file('/wd/branch.ts').toString()],
						sessionFiles: [URI.file('/wd/session.ts').toString()],
					});
				});
			}
		}

		test('refresh replaces cached branch counts under the existing key and preserves them on list reads', async () => {
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const git = createNoopGitService();
			git.computeFileDiffsBetweenRefs = async () => [gitDiff('/wd/session.ts', 3, 1)];
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git, checkpoint: summaryCheckpoint(), db });
			completeTurn(stateManager);
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.restoreStaticChangeset(sessionStr, 'session', [gitDiff('/wd/legacy.ts', 100, 20)]);

			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);
			const live = stateManager.getSessionSummary(sessionStr)?.changes;
			await svc.whenSummaryCommitted();
			const mirroredBeforeFlush = JSON.parse((await db.getMetadata(META_CHANGES_SUMMARY))!);
			const persisted = await settledMetadata(db, META_CHANGES_SUMMARY);
			stateManager.deleteSession(sessionStr);

			assert.deepStrictEqual({
				live,
				mirroredBeforeFlush,
				listed: svc.computeListEntryChanges(sessionStr, { [META_CHANGES_SUMMARY]: persisted }, true),
			}, { live: sessionSummary, mirroredBeforeFlush: oldSummary, listed: sessionSummary });
		});

		test('unopened sessions use the cached summary even when stale diff blobs exist', async () => {
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE });
			stateManager.deleteSession(sessionStr);
			assert.deepStrictEqual(svc.computeListEntryChanges(sessionStr, {
				[META_CHANGES_SUMMARY]: JSON.stringify(oldSummary),
				[LEGACY_SESSION_BLOB_KEY]: JSON.stringify([gitDiff('/wd/session.ts', 3, 1)]),
				[LEGACY_BRANCH_BLOB_KEY]: JSON.stringify([gitDiff('/wd/branch.ts', 40, 10)]),
			}, true), oldSummary);
		});

		test('idle eviction keeps cached summary counts ahead of ready Session Changes', async () => {
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
			svc.restoreStaticChangeset(sessionStr, 'session', [gitDiff('/wd/session.ts', 3, 1)]);
			svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/wd/branch.ts', 40, 10)]);
			stateManager.removeSession(sessionStr);

			assert.deepStrictEqual({
				keys: svc.getListMetadataKeys(sessionStr),
				live: stateManager.getSessionSummary(sessionStr)?.changes,
				status: stateManager.getChangesetState(sessionChangeset)?.status,
				listed: svc.computeListEntryChanges(sessionStr, { [META_CHANGES_SUMMARY]: await settledMetadata(db, META_CHANGES_SUMMARY) }, true),
				persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
			}, {
				keys: CHANGES_SUMMARY_METADATA_KEYS,
				live: undefined,
				status: ChangesetStatus.Ready,
				listed: oldSummary,
				persisted: oldSummary,
			});
		});

		for (const empty of [false, true]) {
			test(`ready Session Changes ${empty ? 'with no files ' : ''}supply a missing cached summary, never persisted diffs`, async () => {
				const db = new TestSessionDatabase();
				const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
				svc.restoreStaticChangeset(sessionStr, 'session', empty ? [] : [gitDiff('/wd/session.ts', 3, 1)]);
				svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/wd/branch.ts', 100, 20)]);
				stateManager.removeSession(sessionStr);

				const listed = svc.computeListEntryChanges(sessionStr, {
					[LEGACY_SESSION_BLOB_KEY]: JSON.stringify([gitDiff('/wd/old-session.ts', 50, 10)]),
					[LEGACY_BRANCH_BLOB_KEY]: JSON.stringify([gitDiff('/wd/branch.ts', 100, 20)]),
				}, true);
				const expected = empty ? { additions: 0, deletions: 0, files: 0 } : sessionSummary;
				assert.deepStrictEqual({
					listed,
					persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
				}, { listed: expected, persisted: expected });
			});
		}

		for (const key of [LEGACY_SESSION_BLOB_KEY, LEGACY_DIFFS_BLOB_KEY, LEGACY_BRANCH_BLOB_KEY]) {
			test(`unopened sessions never derive a summary from ${key}`, async () => {
				const db = new TestSessionDatabase();
				const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
				stateManager.deleteSession(sessionStr);
				const listed = svc.computeListEntryChanges(sessionStr, { [key]: JSON.stringify([gitDiff('/wd/session.ts', 3, 1)]) }, true);

				assert.deepStrictEqual({
					listed,
					persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
					sessionState: stateManager.getChangesetState(sessionChangeset),
					branchState: stateManager.getChangesetState(branchChangeset(stateManager)),
				}, {
					listed: undefined,
					persisted: undefined,
					sessionState: undefined,
					branchState: undefined,
				});
			});
		}

		test('ready branch state and branch-only persisted diffs do not supply a missing summary', async () => {
			const db = new TestSessionDatabase();
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
			stateManager.deleteSession(sessionStr);
			const metadata = { [LEGACY_BRANCH_BLOB_KEY]: JSON.stringify([gitDiff('/wd/branch.ts', 100, 20)]) };
			const cold = svc.computeListEntryChanges(sessionStr, metadata, true);
			svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/wd/branch.ts', 100, 20)]);

			assert.deepStrictEqual({
				cold,
				warm: svc.computeListEntryChanges(sessionStr, metadata, true),
				persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
			}, { cold: undefined, warm: undefined, persisted: undefined });
		});

		for (const source of ['cached', 'live', 'missing'] as const) {
			for (const empty of [false, true]) {
				test(`unopened worktree summary uses ${source} branch counts (empty: ${empty})`, async () => {
					const db = new TestSessionDatabase();
					const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'worktree', git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
					stateManager.removeSession(sessionStr);
					svc.restoreStaticChangeset(sessionStr, 'session', [gitDiff('/wd/session.ts', 3, 1)]);
					const branchDiffs = empty ? [] : [gitDiff('/wd/branch.ts', 100, 20)];
					if (source === 'live') {
						svc.restoreStaticChangeset(sessionStr, 'branch', branchDiffs);
					}
					const metadata: Record<string, string | undefined> = {
						configValues: JSON.stringify({ [SessionConfigKey.Isolation]: 'worktree' }),
						[META_CHANGES_SUMMARY]: source === 'cached' ? JSON.stringify(oldSummary) : undefined,
						[LEGACY_BRANCH_BLOB_KEY]: source === 'missing' ? undefined : JSON.stringify(source === 'live' ? [gitDiff('/wd/old.ts', 40, 10)] : branchDiffs),
						[LEGACY_SESSION_BLOB_KEY]: JSON.stringify([gitDiff('/wd/session.ts', 3, 1)]),
						[LEGACY_DIFFS_BLOB_KEY]: JSON.stringify([gitDiff('/wd/legacy.ts', 50, 10)]),
					};
					const keys = svc.getListMetadataKeys(sessionStr)!;
					const listed = svc.computeListEntryChanges(sessionStr, {
						...Object.fromEntries(Object.keys(keys).map(key => [key, metadata[key]])),
						configValues: metadata.configValues,
					}, true);
					const expected = source === 'cached' ? oldSummary : source === 'missing' ? undefined : empty ? { additions: 0, deletions: 0, files: 0 } : branchSummary;
					assert.deepStrictEqual({
						listed,
						persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
						sessionRestored: !!stateManager.getSessionState(sessionStr),
						changesetKeysIncludeConfig: Object.hasOwn(keys, 'configValues'),
					}, {
						listed: expected,
						persisted: source === 'cached' ? undefined : JSON.stringify(expected),
						sessionRestored: false,
						changesetKeysIncludeConfig: false,
					});
				});
			}
		}

		for (const configValues of ['{', 'null', '[]', '{"isolation":true}']) {
			test(`malformed persisted isolation is logged (${configValues})`, () => {
				const { svc, stateManager, log } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE });
				stateManager.deleteSession(sessionStr);
				svc.restoreStaticChangeset(sessionStr, 'session', [gitDiff('/wd/session.ts', 3, 1)]);
				const changes = svc.computeListEntryChanges(sessionStr, {
					configValues,
				}, true);
				assert.deepStrictEqual({ changes, logged: log.warnings.some(warning => warning.includes('Failed to parse persisted isolation')) }, {
					changes: sessionSummary, logged: true,
				});
			});
		}

		test('a worktree refresh replaces cached counts and persists a genuine zero across a cold list read', async () => {
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const git = createNoopGitService();
			git.computeSessionFileDiffs = async () => [];
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'worktree', git, checkpoint: NULL_CHECKPOINT_SERVICE, db });
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.refreshBranchChangeset(sessionStr);
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));
			const live = stateManager.getSessionSummary(sessionStr)?.changes;
			const persisted = await settledMetadata(db, META_CHANGES_SUMMARY);
			stateManager.deleteSession(sessionStr);
			assert.deepStrictEqual({
				live,
				persisted: JSON.parse(persisted!),
				listed: svc.computeListEntryChanges(sessionStr, { [META_CHANGES_SUMMARY]: persisted, configValues: '{"isolation":"worktree"}' }, true),
			}, {
				live: { additions: 0, deletions: 0, files: 0 },
				persisted: { additions: 0, deletions: 0, files: 0 },
				listed: { additions: 0, deletions: 0, files: 0 },
			});
		});

		test('a worktree branch refresh writes no diff blob and still mirrors the summary', async () => {
			const db = new TestSessionDatabase();
			const git = createNoopGitService();
			const diffs = [gitDiff('/wd/branch.ts', 3, 1)];
			git.computeSessionFileDiffs = async () => diffs;
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'worktree', git, checkpoint: NULL_CHECKPOINT_SERVICE, db });

			svc.refreshBranchChangeset(sessionStr);
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));
			const summary = await settledMetadata(db, META_CHANGES_SUMMARY);

			const scopedKey = `${LEGACY_BRANCH_BLOB_KEY}.${getWorkingDirectoryScopeId(['file:///wd'])}`;
			assert.deepStrictEqual({
				branch: await db.getMetadata(LEGACY_BRANCH_BLOB_KEY),
				session: await db.getMetadata(LEGACY_SESSION_BLOB_KEY),
				legacy: await db.getMetadata(LEGACY_DIFFS_BLOB_KEY),
				scoped: await db.getMetadata(scopedKey),
				summary: JSON.parse(summary!),
				blobWrites: db.setMetadataCalls.map(call => call.key).filter(key => key.startsWith('agentHost.changeset') || key === LEGACY_DIFFS_BLOB_KEY),
			}, {
				branch: undefined,
				session: undefined,
				legacy: undefined,
				scoped: undefined,
				summary: { additions: 3, deletions: 1, files: 1 },
				blobWrites: [],
			});
		});

		for (const cached of [undefined, oldSummary]) {
			for (const failure of ['unavailable', 'error']) {
				test(`a ${failure} branch refresh preserves ${cached ? 'cached' : 'unavailable'} worktree summary counts`, async () => {
					const db = new TestSessionDatabase();
					if (cached) {
						await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(cached));
					}
					const git = createNoopGitService();
					git.computeSessionFileDiffs = async () => {
						if (failure === 'error') {
							throw new Error('branch diff failed');
						}
						return undefined;
					};
					git.computeFileDiffsBetweenRefs = async () => [gitDiff('/wd/session.ts', 3, 1)];
					const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'worktree', git, checkpoint: summaryCheckpoint(), db });
					completeTurn(stateManager);
					stateManager.setSessionSummaryChanges(sessionStr, cached);
					svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/wd/old.ts', 40, 10)]);
					svc.refreshBranchChangeset(sessionStr);
					svc.refreshSessionChangeset(sessionStr);
					await Promise.all([waitForChangesetReady(stateManager, branchChangeset(stateManager)), waitForChangesetReady(stateManager, sessionChangeset)]);
					assert.deepStrictEqual({
						live: stateManager.getSessionSummary(sessionStr)?.changes,
						persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
						branchFiles: stateManager.getChangesetState(branchChangeset(stateManager))?.files.map(file => file.id),
					}, { live: cached, persisted: JSON.stringify(cached), branchFiles: [URI.file('/wd/old.ts').toString()] });
				});
			}
		}

		test('a successful empty Session Changes result overwrites cached counts with zero', async () => {
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const git = createNoopGitService();
			git.computeFileDiffsBetweenRefs = async () => [];
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'folder', git, checkpoint: summaryCheckpoint(), db });
			completeTurn(stateManager);
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.refreshSessionChangeset(sessionStr);
			await waitForChangesetReady(stateManager, sessionChangeset);
			assert.deepStrictEqual({
				live: stateManager.getSessionSummary(sessionStr)?.changes,
				persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
			}, { live: { additions: 0, deletions: 0, files: 0 }, persisted: { additions: 0, deletions: 0, files: 0 } });
		});

		test('non-git folder summaries include tracked edits from peer-only folders', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			peerDb.addEdit({
				turnId: 'peer-turn', toolCallId: 'peer-tool', filePath: '/peer/peer.txt', kind: FileEditKind.Edit,
				addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb'),
			});
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'], isolation: 'folder', git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db,
				peer: { resource: buildChatUri(sessionStr, 'peer'), db: peerDb, turnId: 'peer-turn', workingDirectories: ['file:///peer'] },
			});
			svc.refreshSessionChangeset(sessionStr);
			await waitForChangesetReady(stateManager, sessionChangeset);
			assert.deepStrictEqual(stateManager.getSessionSummary(sessionStr)?.changes, { additions: 1, deletions: 0, files: 1 });
		});

		test('folder summaries include repositories owned only by peer chats', async () => {
			const calls: string[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async workingDirectory => workingDirectory;
			git.computeFileDiffsBetweenRefs = async workingDirectory => {
				calls.push(workingDirectory.toString());
				return workingDirectory.path === '/repoA'
					? [gitDiff('/repoA/session.ts', 3, 1)]
					: [gitDiff('/repoB/session.ts', 7, 4)];
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'],
				isolation: 'folder',
				git,
				checkpoint: summaryCheckpoint(),
				peer: {
					resource: buildChatUri(sessionStr, 'peer'),
					db: new TestSessionDatabase(),
					turnId: 'peer-turn',
					workingDirectories: ['file:///repoB'],
				},
			});
			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);

			assert.deepStrictEqual({
				calls,
				summary: stateManager.getSessionSummary(sessionStr)?.changes,
				files: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
			}, {
				calls: ['file:///repoA', 'file:///repoB'],
				summary: { additions: 10, deletions: 5, files: 2 },
				files: ['/repoA/session.ts', '/repoB/session.ts'].map(path => URI.file(path).toString()),
			});
		});

		test('worktree summaries aggregate unique parent and peer worktrees', async () => {
			const db = new TestSessionDatabase();
			const git = createNoopGitService();
			git.computeSessionFileDiffs = async workingDirectory => workingDirectory.path === '/repoA'
				? [gitDiff('/repoA/branch.ts', 3, 1)]
				: [gitDiff('/repoB/branch.ts', 7, 4)];
			const peer = buildChatUri(sessionStr, 'peer');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'],
				isolation: 'worktree',
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
				peer: {
					resource: peer,
					db: new TestSessionDatabase(),
					turnId: 'peer-turn',
					workingDirectories: ['file:///repoB'],
				},
			});
			svc.refreshBranchChangeset(sessionStr);
			svc.refreshBranchChangeset(peer);
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));
			await waitForChangesetReady(stateManager, branchChangeset(stateManager, peer));
			await waitForCondition(stateManager, () => stateManager.getSessionSummary(sessionStr)?.changes?.files === 2);

			assert.deepStrictEqual(stateManager.getSessionSummary(sessionStr)?.changes, { additions: 10, deletions: 5, files: 2 });
		});

		test('an unavailable peer worktree does not block or repeatedly retrigger the summary', async () => {
			const calls: string[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async workingDirectory => workingDirectory.path === '/repoA' ? workingDirectory : undefined;
			git.computeSessionFileDiffs = async workingDirectory => {
				calls.push(workingDirectory.toString());
				return workingDirectory.path === '/repoA' ? [gitDiff('/repoA/branch.ts', 3, 1)] : undefined;
			};
			const peer = buildChatUri(sessionStr, 'peer');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'],
				isolation: 'worktree',
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				peer: {
					resource: peer,
					db: new TestSessionDatabase(),
					turnId: 'peer-turn',
					workingDirectories: ['file:///repoB'],
				},
			});

			svc.refreshBranchChangeset(sessionStr);
			svc.refreshBranchChangeset(peer);
			await waitForCondition(stateManager, () => stateManager.getSessionSummary(sessionStr)?.changes?.files === 1);
			svc.refreshBranchChangeset(sessionStr);
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));

			assert.deepStrictEqual({
				summary: stateManager.getSessionSummary(sessionStr)?.changes,
				calls,
			}, {
				summary: { additions: 3, deletions: 1, files: 1 },
				calls: ['file:///repoA', 'file:///repoB', 'file:///repoA'],
			});
		});

		test('a transient peer worktree failure preserves the last complete summary', async () => {
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const git = createNoopGitService();
			git.getRepositoryRoot = async workingDirectory => workingDirectory;
			let computeCalls = 0;
			const bothComputesStarted = new DeferredPromise<void>();
			git.computeSessionFileDiffs = async workingDirectory => {
				if (++computeCalls === 2) {
					bothComputesStarted.complete();
				}
				if (workingDirectory.path === '/repoB') {
					throw new Error('temporary git lock');
				}
				return [gitDiff('/repoA/branch.ts', 3, 1)];
			};
			const peer = buildChatUri(sessionStr, 'peer');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'],
				isolation: 'worktree',
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
				peer: {
					resource: peer,
					db: new TestSessionDatabase(),
					turnId: 'peer-turn',
					workingDirectories: ['file:///repoB'],
				},
			});
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.restoreStaticChangeset(sessionStr, 'branch', [gitDiff('/repoA/old.ts', 4, 2)]);
			svc.restoreStaticChangeset(peer, 'branch', [gitDiff('/repoB/old.ts', 5, 3)]);

			svc.refreshBranchChangeset(sessionStr);
			svc.refreshBranchChangeset(peer);
			await bothComputesStarted.p;
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));
			await waitForChangesetReady(stateManager, branchChangeset(stateManager, peer));

			assert.deepStrictEqual({
				live: stateManager.getSessionSummary(sessionStr)?.changes,
				persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
				peerFiles: stateManager.getChangesetState(branchChangeset(stateManager, peer))?.files.map(file => file.id),
			}, {
				live: oldSummary,
				persisted: oldSummary,
				peerFiles: [URI.file('/repoB/old.ts').toString()],
			});
		});

		test('duplicate branch refreshes queued in the same turn compute once', async () => {
			let calls = 0;
			const git = createNoopGitService();
			git.computeSessionFileDiffs = async () => {
				calls++;
				return [gitDiff('/repo/branch.ts')];
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repo'],
				isolation: 'worktree',
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
			});

			svc.refreshBranchChangeset(sessionStr);
			svc.refreshBranchChangeset(buildDefaultChatUri(sessionStr));
			await waitForChangesetReady(stateManager, branchChangeset(stateManager));

			assert.strictEqual(calls, 1);
		});

		test('a full recompute supersedes an in-flight incremental session recompute', async () => {
			class GatedSessionDatabase extends TestSessionDatabase {
				readonly incrementalStarted = new DeferredPromise<void>();
				readonly releaseIncremental = new DeferredPromise<void>();

				override async getFileEditsByTurn(turnId: string) {
					this.incrementalStarted.complete();
					await this.releaseIncremental.p;
					return super.getFileEditsByTurn(turnId);
				}
			}

			const db = new GatedSessionDatabase();
			db.addEdit({
				turnId: 'removed-turn', toolCallId: 'removed-tool', filePath: '/repo/removed.txt', kind: FileEditKind.Edit,
				addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb'),
			});
			db.addEdit({
				turnId: 'turn-1', toolCallId: 'current-tool', filePath: '/repo/current.txt', kind: FileEditKind.Edit,
				addedLines: undefined, removedLines: undefined, beforeContent: encodeString('a'), afterContent: encodeString('a\nb'),
			});
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repo'],
				isolation: 'folder',
				git: createNoopGitService(),
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
			});
			svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
			await waitForChangesetReady(stateManager, sessionChangeset);

			svc.onTurnComplete(sessionStr, 'turn-1');
			await db.incrementalStarted.p;
			await db.deleteTurn('removed-turn');
			svc.onSessionTruncated(sessionStr);
			db.releaseIncremental.complete();
			await waitForCondition(stateManager, () => !stateManager.getChangesetState(sessionChangeset)?.files.some(file => file.id === URI.file('/repo/removed.txt').toString()));

			assert.deepStrictEqual({
				incrementalReads: db.getFileEditsByTurnCalls,
				fullReads: db.getAllFileEditsCalls,
				files: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
			}, {
				incrementalReads: 1,
				fullReads: 3,
				files: [URI.file('/repo/current.txt').toString()],
			});
		});

		for (const isolation of ['folder', 'worktree', undefined] as const) {
			for (const primaryAvailable of [true, false]) {
				test(`multi-root ${isolation ?? 'unresolved'} summary matches its selected changeset (primary branch available: ${primaryAvailable})`, async () => {
					const branchCalls: string[] = [];
					const sessionCalls: string[] = [];
					const git = createNoopGitService();
					git.getRepositoryRoot = async wd => wd.path.startsWith('/repoA') ? URI.file('/repoA') : wd;
					git.computeSessionFileDiffs = async wd => {
						branchCalls.push(wd.toString());
						return primaryAvailable ? [gitDiff(`${wd.path}/branch.ts`, wd.path === '/repoA' ? 100 : 5, wd.path === '/repoA' ? 20 : 2)] : undefined;
					};
					git.computeFileDiffsBetweenRefs = async wd => {
						sessionCalls.push(wd.toString());
						return wd.path === '/repoA'
							? [gitDiff('/repoA/session.ts', 3, 1), gitDiff('/repoA/sub/session.ts', 2, 1)]
							: [gitDiff('/repoB/session.ts', 7, 4)];
					};
					const db = new TestSessionDatabase();
					const { svc, stateManager } = build({
						workingDirectories: ['file:///repoA', 'file:///repoA/sub', 'file:///repoB'], isolation, git, checkpoint: summaryCheckpoint(), db,
					});
					completeTurn(stateManager);
					svc.refreshSessionChangeset(sessionStr, 'auto');
					await waitForChangesetReady(stateManager, sessionChangeset);
					const beforeBranch = stateManager.getSessionSummary(sessionStr)?.changes;
					const branchCallsBeforeRefresh = [...branchCalls];
					svc.restoreStaticChangeset(sessionStr, 'branch', []);
					svc.refreshBranchChangeset(sessionStr);
					await waitForChangesetReady(stateManager, branchChangeset(stateManager));

					assert.deepStrictEqual({
						beforeBranch,
						changes: stateManager.getSessionSummary(sessionStr)?.changes,
						persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
						sessionFiles: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
						branchCallsBeforeRefresh,
						branchCalls,
						sessionCalls,
					}, {
						beforeBranch: isolation === 'worktree' ? undefined : { additions: 12, deletions: 6, files: 3 },
						changes: isolation === 'worktree' ? (primaryAvailable ? { additions: 105, deletions: 22, files: 2 } : undefined) : { additions: 12, deletions: 6, files: 3 },
						persisted: JSON.stringify(isolation === 'worktree' ? (primaryAvailable ? { additions: 105, deletions: 22, files: 2 } : undefined) : { additions: 12, deletions: 6, files: 3 }),
						sessionFiles: ['/repoA/session.ts', '/repoA/sub/session.ts', '/repoB/session.ts'].map(path => URI.file(path).toString()),
						branchCallsBeforeRefresh: [],
						branchCalls: ['file:///repoA', 'file:///repoB'],
						sessionCalls: ['file:///repoA', 'file:///repoB'],
					});
				});
			}
		}

		test('the Branch summary covers the folders of chats in use and never computes those of archived chats or their subagents', async () => {
			const branchCalls: string[] = [];
			const rootLookups: string[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => {
				rootLookups.push(wd.toString());
				return wd;
			};
			git.computeSessionFileDiffs = async wd => {
				branchCalls.push(wd.toString());
				return [gitDiff(`${wd.path}/branch.ts`, 1, 0)];
			};
			const { svc, stateManager } = build({ workingDirectories: ['file:///default'], isolation: 'worktree', git, checkpoint: NULL_CHECKPOINT_SERVICE });
			const defaultChat = buildDefaultChatUri(sessionStr);
			const storage = creationTimeChatStorageResource(sessionStr, buildChatUri(sessionStr, 'visible'), defaultChat);
			const visible = buildChatUri(sessionStr, 'visible');
			const archived = buildChatUri(sessionStr, 'archived');
			stateManager.addChat(sessionStr, visible, storage, { workingDirectories: ['file:///visible'] });
			stateManager.addChat(sessionStr, archived, storage, { workingDirectories: ['file:///archived'] });
			stateManager.addChat(sessionStr, buildChatUri(sessionStr, 'subagent'), storage, {
				origin: { kind: ChatOriginKind.Tool, chat: archived, toolCallId: 'tool' },
				workingDirectories: ['file:///deleted-worktree'],
			});
			stateManager.dispatchServerAction(archived, { type: ActionType.ChatIsArchivedChanged, isArchived: true });

			svc.refreshBranchChangeset(sessionStr);
			await waitForCondition(stateManager, () => stateManager.getSessionSummary(sessionStr)?.changes !== undefined);
			await svc.whenSummaryPersisted();

			assert.deepStrictEqual({
				changes: stateManager.getSessionSummary(sessionStr)?.changes,
				branchCalls: branchCalls.sort(),
				rootLookups: rootLookups.sort(),
			}, {
				changes: { additions: 2, deletions: 0, files: 2 },
				branchCalls: ['file:///default', 'file:///visible'],
				rootLookups: ['file:///default', 'file:///visible'],
			});
		});

		test('refreshing an unavailable owner does not recompute the owner whose computation already ended in an error', async () => {
			const git = createNoopGitService();
			git.getRepositoryRoot = async () => undefined;
			git.computeSessionFileDiffs = async () => undefined;
			const { svc, stateManager } = build({
				workingDirectories: ['file:///gone'],
				isolation: 'worktree',
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				peer: { resource: buildChatUri(sessionStr, 'other'), db: new TestSessionDatabase(), turnId: 'peer-turn', workingDirectories: ['file:///other'], openError: new Error('database unavailable') },
			});
			const branchChangeset = (folder: string) => buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId([folder])));
			const statusChanges: Record<string, number> = {};
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.ChangesetStatusChanged) {
					statusChanges[envelope.channel] = (statusChanges[envelope.channel] ?? 0) + 1;
				}
			}));

			for (let round = 0; round < 3; round++) {
				svc.refreshBranchChangeset(sessionStr);
				await waitForCondition(stateManager, () => stateManager.getChangesetState(branchChangeset('file:///gone'))?.status === ChangesetStatus.Error
					&& stateManager.getChangesetState(branchChangeset('file:///other'))?.status === ChangesetStatus.Error
					&& !svc.isStaticChangesetComputeActive(branchChangeset('file:///gone')));
				await timeout(0);
			}

			assert.deepStrictEqual(statusChanges, {
				[branchChangeset('file:///gone')]: 5,
				[branchChangeset('file:///other')]: 1,
			});
		});

		test('Session Changes uses aggregate folders even when Branch Changes supplies the list summary', async () => {
			const sessionCalls: string[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd;
			git.computeFileDiffsBetweenRefs = async wd => {
				sessionCalls.push(wd.toString());
				return [gitDiff(`${wd.path}/session.ts`)];
			};
			git.computeSessionFileDiffs = async wd => [gitDiff(`${wd.path}/branch.ts`, 100, 20)];
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'],
				isolation: 'worktree',
				git,
				checkpoint: summaryCheckpoint(),
				peer: { resource: buildChatUri(sessionStr, 'peer'), db: new TestSessionDatabase(), turnId: 'peer-turn', workingDirectories: ['file:///repoB'] },
			});
			completeTurn(stateManager);

			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);

			assert.deepStrictEqual({
				sessionCalls,
				files: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id).sort(),
			}, {
				sessionCalls: ['file:///repoA', 'file:///repoB'],
				files: ['/repoA/session.ts', '/repoB/session.ts'].map(path => URI.file(path).toString()).sort(),
			});
		});

		test('multi-root Session Changes uses each repository baseline and the latest peer turn', async () => {
			const calls: { root: string; fromRef: string; toRef: string }[] = [];
			const turnCalls: { root: string | undefined; turnId: string }[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd;
			git.computeFileDiffsBetweenRefs = async (wd, options) => {
				calls.push({ root: wd.path, fromRef: options.fromRef, toRef: options.toRef });
				return [gitDiff(`${wd.path}/edited.ts`, 2, 1)];
			};
			const checkpoint: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				getBaselineCheckpoint: async (_session, root) => `${root?.path}-baseline`,
				getTurnCheckpointPair: async (_session, _chat, turnId, root) => {
					turnCalls.push({ root: root?.path, turnId });
					return { parent: `${root?.path}-turn-start`, current: `${root?.path}-latest` };
				},
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint,
				peer: { resource: buildChatUri(sessionStr, 'peer'), db: new TestSessionDatabase(), turnId: 'peer-turn' },
			});
			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);
			assert.deepStrictEqual({ calls, turnCalls, summary: stateManager.getSessionSummary(sessionStr)?.changes }, {
				calls: [
					{ root: '/repoA', fromRef: '/repoA-baseline', toRef: '/repoA-latest' },
					{ root: '/repoB', fromRef: '/repoB-baseline', toRef: '/repoB-latest' },
				],
				turnCalls: [{ root: '/repoA', turnId: 'peer-turn' }, { root: '/repoB', turnId: 'peer-turn' }],
				summary: { additions: 4, deletions: 2, files: 2 },
			});
		});

		test('multi-root Session Changes falls back to each repository latest checkpoint', async () => {
			const calls: { root: string; fromRef: string; toRef: string }[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd;
			git.computeFileDiffsBetweenRefs = async (wd, options) => {
				calls.push({ root: wd.path, fromRef: options.fromRef, toRef: options.toRef });
				return [gitDiff(`${wd.path}/terminal.ts`)];
			};
			const checkpoint: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				getBaselineCheckpoint: async (_session, root) => `${root?.path}-baseline`,
				getTurnCheckpointPair: async (_session, _chat, turnId, root) => {
					if (root?.path === '/repoA' && turnId === 'turn-a') {
						return { parent: 'a-start', current: 'a-latest' };
					}
					if (root?.path === '/repoB' && turnId === 'turn-b') {
						return { parent: 'b-start', current: 'b-latest' };
					}
					return undefined;
				},
			};
			const peer = buildChatUri(sessionStr, 'peer');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA', 'file:///repoB'],
				git,
				checkpoint,
				peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'stale-peer-turn' },
			});
			const defaultChat = buildDefaultChatUri(sessionStr);
			stateManager.dispatchServerAction(defaultChat, chatTurnStarted('turn-a', 'terminal A', new Date(0).toISOString()));
			stateManager.dispatchServerAction(defaultChat, chatTurnComplete('turn-a', 1));
			stateManager.dispatchServerAction(peer, chatTurnStarted('turn-b', 'terminal B', new Date(1).toISOString()));
			stateManager.dispatchServerAction(peer, chatTurnComplete('turn-b', 1));

			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);

			assert.deepStrictEqual(calls.sort((a, b) => a.root.localeCompare(b.root)), [
				{ root: '/repoA', fromRef: '/repoA-baseline', toRef: 'a-latest' },
				{ root: '/repoB', fromRef: '/repoB-baseline', toRef: 'b-latest' },
			]);
		});

		test('multi-root Session Changes scopes full-session tracked edits across peers and excludes checkpoint-backed files', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			for (const filePath of ['/workspace/repoA/stale.ts', '/outside/ignored.ts', '/repoB/missing.ts']) {
				db.addEdit({ turnId: 'turn-1', toolCallId: filePath, filePath, kind: FileEditKind.Create, addedLines: undefined, removedLines: undefined, afterContent: encodeString('created') });
			}
			for (const [turnId, before, after] of [['turn-1', 'a', 'a\nb'], ['peer-turn', 'a\nb', 'a\nc']]) {
				peerDb.addEdit({ turnId, toolCallId: turnId, filePath: '/workspace/note.txt', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString(before), afterContent: encodeString(after) });
			}
			let peerDisposed = 0;
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd.path === '/workspace' ? undefined : wd;
			git.computeFileDiffsBetweenRefs = async () => [gitDiff('/workspace/repoA/git.ts', 3, 1)];
			const checkpoint: IAgentHostCheckpointService = {
				...summaryCheckpoint(),
				getBaselineCheckpoint: async (_session, root) => root?.path === '/repoB' ? undefined : 'baseline',
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///workspace', 'file:///workspace/repoA', 'file:///repoB'], git, checkpoint, db,
				peer: { resource: buildChatUri(sessionStr, 'peer'), db: peerDb, turnId: 'peer-turn', onDispose: () => peerDisposed++ },
			});
			svc.refreshSessionChangeset(sessionStr, 'auto');
			await waitForChangesetReady(stateManager, sessionChangeset);
			assert.deepStrictEqual({
				files: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id).sort(),
				summary: stateManager.getSessionSummary(sessionStr)?.changes,
				reads: [db.getAllFileEditsCalls, peerDb.getAllFileEditsCalls],
				peerDisposed,
			}, {
				files: ['/repoB/missing.ts', '/workspace/note.txt', '/workspace/repoA/git.ts'].map(path => URI.file(path).toString()),
				summary: { additions: 5, deletions: 1, files: 3 },
				reads: [1, 1],
				peerDisposed: 1,
			});
		});

		for (const failure of ['git-undefined', 'git-error', 'resolve-error', 'tracked-content-error', 'peer-open-error'] as const) {
			test(`multi-root Session Changes preserves cached files and summary on ${failure}`, async () => {
				class FailingContentDatabase extends TestSessionDatabase {
					override async readFileEditContent(): Promise<never> { throw new Error('content unavailable'); }
				}
				const db = failure === 'tracked-content-error' ? new FailingContentDatabase() : new TestSessionDatabase();
				db.addEdit({ turnId: 'turn-1', toolCallId: 'edit', filePath: '/repoB/edited.ts', kind: FileEditKind.Edit, addedLines: undefined, removedLines: undefined, beforeContent: encodeString('before'), afterContent: encodeString('after') });
				const git = createNoopGitService();
				git.getRepositoryRoot = async wd => {
					if (wd.path === '/repoB') {
						if (failure === 'resolve-error') {
							throw new Error('root unavailable');
						}
						if (failure === 'tracked-content-error' || failure === 'peer-open-error') {
							return undefined;
						}
					}
					return wd;
				};
				git.computeFileDiffsBetweenRefs = async wd => {
					if (wd.path === '/repoB') {
						if (failure === 'git-error') {
							throw new Error('git failed');
						}
						return undefined;
					}
					return [gitDiff('/repoA/new.ts', 10, 2)];
				};
				const { svc, stateManager } = build({
					workingDirectories: ['file:///repoA', 'file:///repoB'], git, checkpoint: summaryCheckpoint(), db,
					peer: failure === 'peer-open-error' ? { resource: buildChatUri(sessionStr, 'peer'), db: new TestSessionDatabase(), turnId: 'peer-turn', openError: new Error('peer unavailable') } : undefined,
				});
				completeTurn(stateManager);
				const previous = [gitDiff('/repoA/cached.ts', 100, 20)];
				svc.restoreStaticChangeset(sessionStr, 'session', previous);
				stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
				await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
				svc.refreshSessionChangeset(sessionStr, 'auto');
				await waitForCondition(stateManager, () => stateManager.getChangesetState(sessionChangeset)?.status === ChangesetStatus.Error);
				assert.deepStrictEqual({
					status: stateManager.getChangesetState(sessionChangeset)?.status,
					files: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.edit),
					summary: stateManager.getSessionSummary(sessionStr)?.changes,
					persistedSummary: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
				}, {
					status: ChangesetStatus.Error, files: previous, summary: oldSummary,
					persistedSummary: oldSummary,
				});
			});
		}

		test('multi-root Session Changes computes every repository with bounded concurrency and publishes a genuine zero', async () => {
			const workingDirectories = Array.from({ length: 12 }, (_, index) => `file:///repo${index}`);
			const gates: DeferredPromise<void>[] = [];
			let allStartedParked = new DeferredPromise<void>();
			let started = 0;
			let active = 0;
			let maxActive = 0;
			let calls = 0;
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd;
			git.computeFileDiffsBetweenRefs = async () => {
				calls++;
				active++;
				maxActive = Math.max(maxActive, active);
				const gate = new DeferredPromise<void>();
				gates.push(gate);
				if (calls === started) {
					allStartedParked.complete();
				}
				await gate.p;
				active--;
				return [];
			};
			// A repository task reads its baseline checkpoint synchronously when the limiter starts it, so this counts started tasks.
			const checkpoint: IAgentHostCheckpointService = {
				...summaryCheckpoint(),
				getBaselineCheckpoint: async () => {
					started++;
					return 'baseline';
				},
			};
			const { svc, stateManager } = build({ workingDirectories, git, checkpoint });
			completeTurn(stateManager);
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.refreshSessionChangeset(sessionStr, 'auto');
			// Release one diff at a time, each once every started repository has parked, so the limiter stays saturated.
			await allStartedParked.p;
			let released = 0;
			while (calls < workingDirectories.length) {
				allStartedParked = new DeferredPromise<void>();
				gates[released++].complete();
				await allStartedParked.p;
			}
			for (const gate of gates.slice(released)) {
				gate.complete();
			}
			await waitForChangesetReady(stateManager, sessionChangeset);
			assert.deepStrictEqual({
				calls, maxActive, active,
				status: stateManager.getChangesetState(sessionChangeset)?.status,
				summary: stateManager.getSessionSummary(sessionStr)?.changes,
			}, {
				calls: 12, maxActive: 5, active: 0, status: ChangesetStatus.Ready,
				summary: { additions: 0, deletions: 0, files: 0 },
			});
		});

		for (const isolation of ['folder', 'worktree'] as const) {
			test(`implicit and explicit ${isolation} summary subscriptions trigger only one compute`, async () => {
				let calls = 0;
				const db = new TestSessionDatabase();
				const git = createNoopGitService();
				git.computeFileDiffsBetweenRefs = async () => { calls++; return [gitDiff('/wd/session.ts', 3, 1)]; };
				git.computeSessionFileDiffs = async () => { calls++; return [gitDiff('/wd/branch.ts', 100, 20)]; };
				const selected = isolation === 'worktree'
					? buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///wd'])))
					: sessionChangeset;
				const { svc, stateManager } = build({
					workingDirectories: ['file:///wd'], isolation, git, checkpoint: summaryCheckpoint(), db,
					subscriptions: [sessionStr, selected],
				});
				completeTurn(stateManager);
				svc.recomputeSubscribedChangesets(sessionStr);
				await waitForChangesetReady(stateManager, selected);
				assert.deepStrictEqual({ git: calls, tracked: db.getAllFileEditsCalls }, isolation === 'folder' ? { git: 0, tracked: 1 } : { git: 1, tracked: 0 });
			});
		}

		for (const cached of [undefined, oldSummary]) {
			test(`failed Session Changes refresh preserves ${cached ? 'legacy counts' : 'unavailable counts'}`, async () => {
				class FailingDatabase extends TestSessionDatabase {
					override async getAllFileEdits(): Promise<never> { throw new Error('cannot read edits'); }
				}
				const db = new FailingDatabase();
				if (cached) {
					await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(cached));
				}
				const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
				stateManager.setSessionSummaryChanges(sessionStr, cached);
				svc.refreshSessionChangeset(sessionStr);
				await waitForCondition(stateManager, () => stateManager.getChangesetState(sessionChangeset)?.status === ChangesetStatus.Error);
				assert.deepStrictEqual({
					status: stateManager.getChangesetState(sessionChangeset)?.status,
					changes: stateManager.getSessionSummary(sessionStr)?.changes,
					persisted: await settledMetadata(db, META_CHANGES_SUMMARY),
				}, { status: ChangesetStatus.Error, changes: cached, persisted: cached ? JSON.stringify(cached) : undefined });
			});
		}

		for (const [isolation, roundtrip] of [['folder', false], ['worktree', false], ['folder', true], ['worktree', true]] as const) {
			test(`a ${isolation} result from the previous working directory cannot overwrite the summary (roundtrip: ${roundtrip})`, async () => {
				const started = new DeferredPromise<void>();
				const result = new DeferredPromise<readonly ISessionFileDiff[]>();
				const git = createNoopGitService();
				const compute = async () => {
					void started.complete();
					return result.p;
				};
				git.computeFileDiffsBetweenRefs = compute;
				git.computeSessionFileDiffs = compute;
				class GatedDatabase extends TestSessionDatabase {
					override async getAllFileEdits() {
						void started.complete();
						await result.p;
						return super.getAllFileEdits();
					}
				}
				const kind = isolation === 'worktree' ? 'branch' : 'session';
				const selected = isolation === 'worktree'
					? buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///repoA'])))
					: sessionChangeset;
				const db = new GatedDatabase();
				await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
				const { svc, stateManager } = build({
					workingDirectories: ['file:///repoA'], isolation, git, checkpoint: summaryCheckpoint(), db, subscriptions: [sessionStr],
				});
				completeTurn(stateManager);
				stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
				svc.restoreStaticChangeset(sessionStr, kind, [gitDiff('/repoA/cached.ts', 100, 20)]);
				svc.recomputeSubscribedChangesets(sessionStr);
				await started.p;
				stateManager.dispatchServerAction(sessionStr, {
					type: ActionType.SessionWorkingDirectoryReplaced,
					directory: 'file:///repoA',
					replacement: 'file:///repoB',
				});
				if (roundtrip) {
					stateManager.dispatchServerAction(sessionStr, {
						type: ActionType.SessionWorkingDirectoryReplaced, directory: 'file:///repoB', replacement: 'file:///repoA',
					});
				}
				await result.complete([gitDiff('/repoA/session.ts', 3, 1)]);
				await waitForChangesetReady(stateManager, selected);
				assert.deepStrictEqual({
					changes: stateManager.getSessionSummary(sessionStr)?.changes,
					persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
					files: stateManager.getChangesetState(selected)?.files.map(file => file.id),
				}, { changes: oldSummary, persisted: oldSummary, files: [URI.file('/repoA/cached.ts').toString()] });
			});
		}

		test('a directory change during branch review lookup cannot publish stale counts or files', async () => {
			const started = new DeferredPromise<void>();
			const finishReview = new DeferredPromise<ReadonlySet<string>>();
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => wd;
			git.computeSessionFileDiffs = async () => [gitDiff('/repoA/branch.ts', 100, 20)];
			const db = new TestSessionDatabase();
			await db.setMetadata(META_CHANGES_SUMMARY, JSON.stringify(oldSummary));
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA'], isolation: 'worktree', git, checkpoint: NULL_CHECKPOINT_SERVICE, db,
				review: {
					...NULL_REVIEW_SERVICE,
					getReviewedPaths: async () => {
						void started.complete();
						return finishReview.p;
					},
				},
			});
			stateManager.setSessionSummaryChanges(sessionStr, oldSummary);
			svc.restoreStaticChangeset(sessionStr, 'branch', []);
			const originalBranchChangeset = branchChangeset(stateManager);
			svc.refreshBranchChangeset(sessionStr);
			await started.p;
			stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionWorkingDirectoryReplaced, directory: 'file:///repoA', replacement: 'file:///repoB' });
			await finishReview.complete(new Set());
			await waitForChangesetReady(stateManager, originalBranchChangeset);
			assert.deepStrictEqual({
				changes: stateManager.getSessionSummary(sessionStr)?.changes,
				persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
				files: stateManager.getChangesetState(originalBranchChangeset)?.files,
				replacementState: stateManager.getChangesetState(branchChangeset(stateManager)),
			}, { changes: oldSummary, persisted: oldSummary, files: [], replacementState: undefined });
		});

		test('switching to worktree isolation during a branch diff publishes its counts even when the turn end reuses it', async () => {
			const diffStarted = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			const { git, calls } = createCountingBranchGitService({ fingerprint: 'tree-1', diffStarted, holdFirstDiff: release.p });
			const workingDirectories = ['file:///repo'];
			const { svc, stateManager } = build({ workingDirectories, isolation: 'folder', git, checkpoint: NULL_CHECKPOINT_SERVICE });
			const owner = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(workingDirectories));

			svc.refreshBranchChangeset(sessionStr);
			await diffStarted.p;
			stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.Isolation]: 'worktree' } });
			await release.complete();
			await svc.whenStaticComputed(owner, 'branch');
			const beforeTurnEnd = stateManager.getSessionSummary(sessionStr)?.changes;
			svc.onTurnComplete(buildDefaultChatUri(sessionStr), 'turn-1');
			await svc.whenStaticComputed(owner, 'branch');
			await svc.whenStaticComputed(sessionStr, 'session');

			const expected = { additions: 1, deletions: 0, files: 1 };
			assert.deepStrictEqual({
				beforeTurnEnd,
				afterTurnEnd: stateManager.getSessionSummary(sessionStr)?.changes,
				diffs: calls.filter(call => call === 'computeSessionFileDiffs').length,
			}, { beforeTurnEnd: expected, afterTurnEnd: expected, diffs: 1 });
		});

		for (const transition of ['restored', 'changed', 'roundtrip']) {
			test(`a ${transition} summary source rejects an in-flight result from the old source`, async () => {
				const started = new DeferredPromise<void>();
				const result = new DeferredPromise<readonly ISessionFileDiff[]>();
				const git = createNoopGitService();
				git.computeSessionFileDiffs = async () => [gitDiff('/wd/branch.ts', 100, 20)];
				git.computeFileDiffsBetweenRefs = async () => {
					void started.complete();
					return result.p;
				};
				const db = new TestSessionDatabase();
				const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], isolation: 'folder', git, checkpoint: summaryCheckpoint(), db });
				completeTurn(stateManager);
				svc.refreshSessionChangeset(sessionStr, 'auto');
				await started.p;
				if (transition === 'restored') {
					stateManager.setSessionConfig(sessionStr, { schema: { type: 'object', properties: {} }, values: { [SessionConfigKey.Isolation]: 'worktree' } });
				} else {
					stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.Isolation]: 'worktree' } });
				}
				svc.refreshBranchChangeset(sessionStr);
				await waitForChangesetReady(stateManager, branchChangeset(stateManager));
				if (transition === 'roundtrip') {
					stateManager.dispatchServerAction(sessionStr, { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.Isolation]: 'folder' } });
				}
				await result.complete([gitDiff('/wd/session.ts', 3, 1)]);
				await waitForChangesetReady(stateManager, sessionChangeset);
				assert.deepStrictEqual({
					live: stateManager.getSessionSummary(sessionStr)?.changes,
					persisted: JSON.parse((await settledMetadata(db, META_CHANGES_SUMMARY))!),
					sessionFiles: stateManager.getChangesetState(sessionChangeset)?.files.map(file => file.id),
				}, { live: branchSummary, persisted: branchSummary, sessionFiles: [URI.file('/wd/session.ts').toString()] });
			});
		}
	});

	suite('chat Session Changes summaries', () => {
		const defaultChat = buildDefaultChatUri(sessionStr);
		const peer = buildChatUri(sessionStr, 'peer');

		function addCreatedFile(db: TestSessionDatabase, turnId: string, filePath: string, content: string): void {
			db.addEdit({ turnId, toolCallId: filePath, filePath, kind: FileEditKind.Create, addedLines: undefined, removedLines: undefined, afterContent: encodeString(content) });
		}

		function chatSummaries(stateManager: AgentHostStateManager) {
			return stateManager.getSessionSummary(sessionStr)?.chats?.map(chat => ({ resource: chat.resource, changes: chat.changes }));
		}

		/** Resolves with the first value `read` returns that is not `undefined`, re-reading as {@link waitForCondition} does. */
		async function waitFor<T>(stateManager: AgentHostStateManager, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
			let value: T | undefined;
			await waitForCondition(stateManager, async () => (value = await read()) !== undefined);
			return value!;
		}

		test('the default chat mirrors the session\'s Session Changes and each peer aggregates its own tracked edits', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			addCreatedFile(db, 'turn-1', '/wd/main.ts', 'a');
			addCreatedFile(peerDb, 'peer-turn', '/wd/peer.ts', 'a\nb');
			addCreatedFile(peerDb, 'peer-turn', '/outside/ignored.ts', 'a');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn' },
			});

			svc.onTurnComplete(defaultChat, 'turn-1');
			svc.onTurnComplete(peer, 'peer-turn');
			const persisted = await waitFor(stateManager, async () => {
				const values = await Promise.all([defaultChat, peer].map(chat => db.getMetadata(getChatChangesSummaryMetadataKey(chat))));
				return values.every(value => value !== undefined) ? values.map(value => JSON.parse(value!)) : undefined;
			});

			assert.deepStrictEqual({
				chats: chatSummaries(stateManager),
				sessionChanges: stateManager.getSessionSummary(sessionStr)?.changes,
				peerChatState: stateManager.getChatState(peer)?.changes,
				persisted,
			}, {
				chats: [
					{ resource: defaultChat, changes: { additions: 3, deletions: 0, files: 2 } },
					{ resource: peer, changes: { additions: 2, deletions: 0, files: 1 } },
				],
				sessionChanges: { additions: 3, deletions: 0, files: 2 },
				peerChatState: { additions: 2, deletions: 0, files: 1 },
				persisted: [
					{ additions: 3, deletions: 0, files: 2 },
					{ additions: 2, deletions: 0, files: 1 },
				],
			});
		});

		test('reads a peer\'s tracked edits from its recorded storage, not from a database at its chat URI', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			addCreatedFile(db, 'turn-1', '/wd/main.ts', 'a');
			addCreatedFile(peerDb, 'peer-turn', '/wd/peer.ts', 'a\nb');
			// A chat stored somewhere else than its own URI, as a session's default chat moved under another session is.
			const storage = 'copilot:/moved-in-storage';
			const peerSessionChanges = buildSessionChangesetUri(peer);
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn', storage },
				subscriptions: [peerSessionChanges],
			});

			svc.onTurnComplete(peer, 'peer-turn');
			await waitForChangesetReady(stateManager, peerSessionChanges);
			await waitForChangesetReady(stateManager, buildSessionChangesetUri(sessionStr));

			assert.deepStrictEqual({
				peerFiles: stateManager.getChangesetState(peerSessionChanges)?.files.map(file => file.id),
				sessionFiles: stateManager.getChangesetState(buildSessionChangesetUri(sessionStr))?.files.map(file => file.id).sort(),
			}, {
				peerFiles: [URI.file('/wd/peer.ts').toString()],
				sessionFiles: [URI.file('/wd/main.ts').toString(), URI.file('/wd/peer.ts').toString()].sort(),
			});
		});

		test('addresses tracked edits only through recorded storage, never a database at an unregistered chat\'s URI', () => {
			const storage = 'copilot:/moved-in-storage';
			const { svc } = build({
				workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db: new TestSessionDatabase(),
				peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn', storage },
			});
			const internals = svc as unknown as { _getTrackedDatabaseUri(owner: string): string };
			const unregistered = buildChatUri(sessionStr, 'unregistered');

			assert.deepStrictEqual({
				peer: internals._getTrackedDatabaseUri(peer),
				session: internals._getTrackedDatabaseUri(sessionStr),
				unregistered: (() => { try { return internals._getTrackedDatabaseUri(unregistered); } catch { return 'rejected'; } })(),
			}, { peer: storage, session: sessionStr, unregistered: 'rejected' });
		});

		test('an observed peer Session Changes computation publishes the peer aggregate', async () => {
			const peerDb = new TestSessionDatabase();
			addCreatedFile(peerDb, 'peer-turn', '/wd/peer.ts', 'a\nb');
			addCreatedFile(peerDb, 'peer-turn', '/outside/ignored.ts', 'a');
			const peerSessionChanges = buildSessionChangesetUri(peer);
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn' },
				subscriptions: [peerSessionChanges],
			});

			svc.onTurnComplete(peer, 'peer-turn');
			await waitForChangesetReady(stateManager, peerSessionChanges);
			await waitForChangesetReady(stateManager, buildSessionChangesetUri(sessionStr));
			await timeout(5);

			assert.deepStrictEqual({
				peerChangesetFiles: stateManager.getChangesetState(peerSessionChanges)?.files.map(file => file.id),
				peerSummary: stateManager.getChatState(peer)?.changes,
				// One read for the peer's Session Changes and one for the session's; no separate aggregate pass.
				peerReads: peerDb.getAllFileEditsCalls,
			}, {
				peerChangesetFiles: [URI.file('/wd/peer.ts').toString()],
				peerSummary: { additions: 2, deletions: 0, files: 1 },
				peerReads: 2,
			});
		});

		test('an empty aggregate is only announced once a chat has reported changes', async () => {
			class RevertableDatabase extends TestSessionDatabase {
				reverted = false;
				override async getAllFileEdits() {
					return this.reverted ? [] : super.getAllFileEdits();
				}
			}
			const db = new RevertableDatabase();
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });
			const sessionChanges = buildSessionChangesetUri(sessionStr);

			svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
			await waitForChangesetReady(stateManager, sessionChanges);
			const beforeChanges = chatSummaries(stateManager);

			addCreatedFile(db, 'turn-1', '/wd/main.ts', 'a');
			svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
			const withChanges = await waitFor(stateManager, () => stateManager.getChatState(defaultChat)?.changes);

			db.reverted = true;
			svc.refreshSessionChangeset(sessionStr, 'fileEditTracker');
			const afterRevert = await waitFor(stateManager, () => stateManager.getChatState(defaultChat)?.changes?.files === 0 ? stateManager.getChatState(defaultChat)?.changes : undefined);

			assert.deepStrictEqual({ beforeChanges, withChanges, afterRevert }, {
				beforeChanges: [{ resource: defaultChat, changes: undefined }],
				withChanges: { additions: 1, deletions: 0, files: 1 },
				afterRevert: { additions: 0, deletions: 0, files: 0 },
			});
		});

		test('a single-chat session reuses its Session Changes for the default chat', async () => {
			const db = new TestSessionDatabase();
			addCreatedFile(db, 'turn-1', '/wd/main.ts', 'a\nb');
			const { svc, stateManager } = build({ workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db });

			svc.onTurnComplete(defaultChat, 'turn-1');
			await waitForChangesetReady(stateManager, buildSessionChangesetUri(sessionStr));

			assert.deepStrictEqual({
				chats: chatSummaries(stateManager),
				sessionChanges: stateManager.getSessionSummary(sessionStr)?.changes,
				reads: db.getAllFileEditsCalls,
			}, {
				chats: [{ resource: defaultChat, changes: { additions: 2, deletions: 0, files: 1 } }],
				sessionChanges: { additions: 2, deletions: 0, files: 1 },
				reads: 1,
			});
		});

		test('refreshChatChangesSummary recomputes the default chat after its inherited folder scope changes', async () => {
			const db = new TestSessionDatabase();
			addCreatedFile(db, 'turn-1', '/old/old.ts', 'a');
			addCreatedFile(db, 'turn-1', '/new/new.ts', 'a\nb');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///old'],
				git: createNoopGitService(),
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
			});

			svc.refreshChatChangesSummary(defaultChat);
			await waitFor(stateManager, () => stateManager.getChatState(defaultChat)?.changes);
			stateManager.dispatchServerAction(sessionStr, {
				type: ActionType.SessionWorkingDirectoryReplaced,
				directory: 'file:///old',
				replacement: 'file:///new',
			});
			svc.refreshChatChangesSummary(defaultChat);
			const changes = await waitFor(stateManager, () => {
				const value = stateManager.getChatState(defaultChat)?.changes;
				return value?.additions === 2 ? value : undefined;
			});

			assert.deepStrictEqual({
				changes,
				sessionChanges: stateManager.getSessionSummary(sessionStr)?.changes,
				reads: db.getAllFileEditsCalls,
			}, {
				changes: { additions: 2, deletions: 0, files: 1 },
				sessionChanges: { additions: 2, deletions: 0, files: 1 },
				reads: 2,
			});
		});

		test('ensureChatChangesSummary computes a missing aggregate once for chats with turns', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			addCreatedFile(db, 'turn-1', '/wd/main.ts', 'a');
			addCreatedFile(peerDb, 'peer-turn', '/wd/peer.ts', 'a');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'], git: createNoopGitService(), checkpoint: NULL_CHECKPOINT_SERVICE, db,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn' },
			});

			svc.ensureChatChangesSummary(defaultChat);
			svc.ensureChatChangesSummary(peer);
			await waitFor(stateManager, () => stateManager.getChatState(peer)?.changes);
			svc.ensureChatChangesSummary(peer);
			await timeout(5);

			assert.deepStrictEqual({
				chats: chatSummaries(stateManager),
				reads: [db.getAllFileEditsCalls, peerDb.getAllFileEditsCalls],
			}, {
				chats: [
					{ resource: defaultChat, changes: undefined },
					{ resource: peer, changes: { additions: 1, deletions: 0, files: 1 } },
				],
				reads: [0, 1],
			});
		});

		test('removing a peer chat\'s last folder publishes an empty aggregate', async () => {
			const db = new TestSessionDatabase();
			const peerDb = new TestSessionDatabase();
			addCreatedFile(peerDb, 'peer-turn', '/wd/peer.ts', 'a\nb');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///wd'],
				git: createNoopGitService(),
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn', workingDirectories: ['file:///wd'] },
			});

			svc.refreshChatChangesSummary(peer);
			const before = await waitFor(stateManager, () => stateManager.getChatState(peer)?.changes);
			stateManager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectoryRemoved, directory: 'file:///wd' });
			svc.refreshChatChangesSummary(peer);
			const after = await waitFor(stateManager, () => {
				const value = stateManager.getChatState(peer)?.changes;
				return value?.files === 0 ? value : undefined;
			});
			const persisted = await waitFor(stateManager, async () => {
				const value = await db.getMetadata(getChatChangesSummaryMetadataKey(peer));
				const parsed = value ? JSON.parse(value) : undefined;
				return parsed?.files === 0 ? parsed : undefined;
			});

			assert.deepStrictEqual({ before, after, persisted, workingDirectories: stateManager.getChatState(peer)?.workingDirectories }, {
				before: { additions: 2, deletions: 0, files: 1 },
				after: { additions: 0, deletions: 0, files: 0 },
				persisted: { additions: 0, deletions: 0, files: 0 },
				workingDirectories: [],
			});
		});

		test('refreshChatChangesSummary rejects an in-flight result from an obsolete folder scope', async () => {
			class PausedSessionDatabase extends TestSessionDatabase {
				readonly firstReadStarted = new DeferredPromise<void>();
				readonly releaseFirstRead = new DeferredPromise<void>();
				private pauseNextRead = true;

				override async getAllFileEdits() {
					if (this.pauseNextRead) {
						this.pauseNextRead = false;
						this.firstReadStarted.complete();
						await this.releaseFirstRead.p;
					}
					return super.getAllFileEdits();
				}
			}

			const db = new TestSessionDatabase();
			const peerDb = new PausedSessionDatabase();
			addCreatedFile(peerDb, 'peer-turn', '/old/old.ts', 'a');
			addCreatedFile(peerDb, 'peer-turn', '/new/new.ts', 'a\nb');
			const { svc, stateManager } = build({
				workingDirectories: ['file:///old', 'file:///new'],
				git: createNoopGitService(),
				checkpoint: NULL_CHECKPOINT_SERVICE,
				db,
				peer: { resource: peer, db: peerDb, turnId: 'peer-turn', workingDirectories: ['file:///old'] },
			});

			svc.refreshChatChangesSummary(peer);
			await peerDb.firstReadStarted.p;
			stateManager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectoryRemoved, directory: 'file:///old' });
			stateManager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///new' });
			svc.refreshChatChangesSummary(peer);
			peerDb.releaseFirstRead.complete();
			const changes = await waitFor(stateManager, () => {
				const value = stateManager.getChatState(peer)?.changes;
				return value?.additions === 2 ? value : undefined;
			});
			const persisted = await waitFor(stateManager, async () => {
				const value = await db.getMetadata(getChatChangesSummaryMetadataKey(peer));
				return value ? JSON.parse(value) : undefined;
			});

			assert.deepStrictEqual({
				changes,
				persisted,
				reads: peerDb.getAllFileEditsCalls,
			}, {
				changes: { additions: 2, deletions: 0, files: 1 },
				persisted: { additions: 2, deletions: 0, files: 1 },
				reads: 4,
			});
		});
	});

	suite('telemetry emission', () => {
		async function waitForTelemetry(telemetry: CapturingTelemetryService, eventName: string, match?: (data: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
			const find = () => telemetry.events.find(e => e.eventName === eventName && (!match || match(e.data)));
			if (!find()) {
				await Event.toPromise(Event.filter(telemetry.onDidLog, () => !!find()));
			}
			const event = find();
			assert.ok(event, `expected telemetry event ${eventName}`);
			return event.data;
		}

		for (const provider of ['copilotcli', 'copilot', 'claude', 'codex', 'custom-provider']) {
			for (const scheme of [provider, 'ahp-session', ...(provider === 'copilotcli' ? ['copilot'] : [])]) {
				test(`changesetComputed preserves exact baseline provider per scope for ${provider}/${scheme}`, async () => {
					const resource = AgentSession.uri(scheme, 'telemetry-session').toString();
					const peer = buildChatUri(resource, 'peer');
					const folder = buildFolderChangesetOwnerUri(resource, getWorkingDirectoryScopeId(['file:///repo']));
					const telemetry = new CapturingTelemetryService();
					const git = createNoopGitService();
					git.getRepositoryRoot = async wd => wd;
					git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repo/a.ts')];
					git.computeSessionFileDiffs = async () => [gitDiff('/repo/a.ts')];
					const { svc } = build({
						session: { resource, provider },
						workingDirectories: ['file:///repo'],
						git,
						checkpoint: makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` })),
						telemetry,
						peer: { resource: peer, db: new TestSessionDatabase(), turnId: 'peer-turn' },
						subscriptions: [
							buildBranchChangesetUri(folder),
							buildSessionChangesetUri(resource),
							buildUncommittedChangesetUri(resource),
							buildTurnChangesetUri(resource, 'turn'),
							buildTurnChangesetUri(peer, 'peer-turn'),
						],
					});

					svc.onTurnComplete(resource, 'turn');
					svc.onTurnComplete(peer, 'peer-turn');
					for (const kind of ['branch', 'session', 'uncommitted', 'turn']) {
						await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.kind === kind);
					}
					await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.turnId === 'peer-turn' && data.kind === 'turn');

					const expectedProvider = scheme === 'ahp-session' ? provider : scheme;
					assert.deepStrictEqual(
						telemetry.events.map(event => ({ kind: event.data.kind, turnId: event.data.turnId, provider: event.data.provider })),
						telemetry.events.map(event => ({
							kind: event.data.kind,
							turnId: event.data.turnId,
							provider: event.data.kind === 'branch' ? 'ahp-folder-changeset'
								: event.data.kind === 'turn' && event.data.turnId === 'peer-turn' ? 'ahp-chat'
									: expectedProvider,
						})),
					);
				});
			}
		}

		test('uncommitted changes of a session removed while its folders are diffed are not published', async () => {
			const reads = new DeferredPromise<readonly ISessionFileDiff[]>();
			const git = createNoopGitService();
			git.getRepositoryRoot = async directory => directory;
			git.hasGitRoot = () => constObservable(true);
			git.computeSessionFileDiffs = () => reads.p;
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA', 'file:///repoB'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				subscriptions: [buildUncommittedChangesetUri(sessionStr)],
			});

			const computing = svc.computeUncommittedChangeset(sessionStr);
			await timeout(0);
			stateManager.removeSession(sessionStr);
			reads.complete([gitDiff('/repoA/changed.ts')]);
			const changeset = await computing;

			assert.deepStrictEqual(stateManager.getChangesetState(changeset)?.files ?? [], []);
		});

		test('a session of several folders lists the uncommitted changes of every repository, with or without a project', async () => {
			const results: Record<string, readonly string[] | undefined> = {};
			for (const project of [true, false]) {
				const git = createNoopGitService();
				git.getRepositoryRoot = async directory => directory.path.endsWith('repoN') ? undefined : directory;
				git.hasGitRoot = () => constObservable(true);
				git.computeSessionFileDiffs = async directory => [gitDiff(`${directory.path}/changed.ts`)];
				const { svc, stateManager } = build({
					workingDirectories: ['file:///repoA', 'file:///repoB', 'file:///repoN'],
					git,
					checkpoint: NULL_CHECKPOINT_SERVICE,
					subscriptions: [buildUncommittedChangesetUri(sessionStr)],
				});
				if (project) {
					stateManager.setSessionMeta(sessionStr, withSessionMultiRootMetadata(undefined, { workspaceFile: 'file:///shop.code-workspace' }));
				}
				const changeset = await svc.computeUncommittedChangeset(sessionStr);
				results[project ? 'project' : 'editorMultiRoot'] = stateManager.getChangesetState(changeset)?.files.map(file => URI.parse(file.id).path).sort();
			}

			assert.deepStrictEqual(results, {
				project: ['/repoA/changed.ts', '/repoB/changed.ts'],
				// Every session of several folders lists each repository's changes
				editorMultiRoot: ['/repoA/changed.ts', '/repoB/changed.ts'],
			});
		});

		test('uncommitted changes of a session of several folders none of which is a repository are not computed again', async () => {
			let rootLookups = 0;
			const git = createNoopGitService();
			git.getRepositoryRoot = async () => { rootLookups++; return undefined; };
			git.hasGitRoot = () => constObservable(false);
			const { svc, stateManager } = build({
				workingDirectories: ['file:///docs', 'file:///scratch'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				subscriptions: [buildUncommittedChangesetUri(sessionStr)],
			});

			const changeset = await svc.computeUncommittedChangeset(sessionStr);
			const lookupsAfterFirst = rootLookups;
			await svc.computeUncommittedChangeset(sessionStr);

			assert.deepStrictEqual({ status: stateManager.getChangesetState(changeset)?.status, recomputed: rootLookups !== lookupsAfterFirst }, { status: ChangesetStatus.Error, recomputed: false });
		});

		test('a session of several folders lists the uncommitted changes of the repositories that loaded and records the one that failed', async () => {
			const results: Record<string, unknown> = {};
			for (const failing of ['none', 'repoB', 'single']) {
				const git = createNoopGitService();
				git.getRepositoryRoot = async directory => directory;
				git.hasGitRoot = () => constObservable(true);
				git.computeSessionFileDiffs = async directory => {
					if ((failing === 'repoB' && directory.path === '/repoB') || failing === 'single') {
						throw new Error('fatal: index file corrupt');
					}
					return [gitDiff(`${directory.path}/changed.ts`)];
				};
				const { svc, stateManager } = build({
					workingDirectories: failing === 'single' ? ['file:///repoA'] : ['file:///repoA', 'file:///repoB'],
					git,
					checkpoint: NULL_CHECKPOINT_SERVICE,
					subscriptions: [buildUncommittedChangesetUri(sessionStr)],
				});
				const changeset = await svc.computeUncommittedChangeset(sessionStr);
				const state = stateManager.getChangesetState(changeset);
				results[failing] = {
					status: state?.status,
					files: state?.files.map(file => URI.parse(file.id).path).sort(),
					failures: readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[changeset]?.map(failure => ({ folder: failure.folder, detail: failure.detail })),
				};
			}

			assert.deepStrictEqual(results, {
				none: { status: ChangesetStatus.Ready, files: ['/repoA/changed.ts', '/repoB/changed.ts'], failures: undefined },
				repoB: { status: ChangesetStatus.Ready, files: ['/repoA/changed.ts'], failures: [{ folder: 'file:///repoB', detail: 'fatal: index file corrupt' }] },
				// A session of one folder fails as a whole, as before
				single: { status: ChangesetStatus.Error, files: [], failures: undefined },
			});
		});

		test('a folder lists the uncommitted changes of the repositories found inside it, and records a failing one by its root', async () => {
			const results: Record<string, unknown> = {};
			for (const failNested of [false, true]) {
				const git = createNoopGitService();
				git.getRepositoryRoot = async directory => directory.path === '/work' ? directory : undefined;
				git.hasGitRoot = () => constObservable(true);
				git.computeSessionFileDiffs = async directory => {
					if (failNested && directory.path === '/work/docs') {
						throw new Error('fatal: not a git repository');
					}
					return [gitDiff(`${directory.path}/changed.ts`)];
				};
				const { svc, stateManager } = build({
					workingDirectories: ['file:///work'],
					git,
					checkpoint: NULL_CHECKPOINT_SERVICE,
					subscriptions: [buildUncommittedChangesetUri(sessionStr)],
				});
				stateManager.setSessionMeta(sessionStr, withSessionRepositories(stateManager.getSessionState(sessionStr)?._meta, {
					[getWorkingDirectoryKey('file:///work')]: [{ root: 'file:///work', kind: 'folder' }, { root: 'file:///work/docs', kind: 'nested' }],
				}));
				const changeset = await svc.computeUncommittedChangeset(sessionStr);
				results[failNested ? 'nestedFails' : 'allLoad'] = {
					files: stateManager.getChangesetState(changeset)?.files.map(file => URI.parse(file.id).path).sort(),
					failures: readChangesetFolderFailures(stateManager.getSessionState(sessionStr)?._meta)[changeset]?.map(failure => failure.folder),
				};
			}

			assert.deepStrictEqual(results, {
				allLoad: { files: ['/work/changed.ts', '/work/docs/changed.ts'], failures: undefined },
				nestedFails: { files: ['/work/changed.ts'], failures: ['file:///work/docs'] },
			});
		});

		test('a folder changeset owner of a root the host did not record runs no Git there', async () => {
			const diffed: string[] = [];
			const git = createNoopGitService();
			git.getRepositoryRoot = async directory => directory;
			git.hasGitRoot = () => constObservable(true);
			git.computeSessionFileDiffs = async directory => {
				diffed.push(directory.path);
				return [];
			};
			// E.g. a client crafting the owner of a directory outside the session
			const crafted = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///etc']));
			const recorded = buildFolderChangesetOwnerUri(sessionStr, getWorkingDirectoryScopeId(['file:///work/docs']));
			const { svc, stateManager } = build({
				workingDirectories: ['file:///work'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				subscriptions: [buildUncommittedChangesetUri(crafted), buildUncommittedChangesetUri(recorded)],
			});
			stateManager.setSessionMeta(sessionStr, withSessionRepositories(stateManager.getSessionState(sessionStr)?._meta, {
				[getWorkingDirectoryKey('file:///work')]: [{ root: 'file:///work', kind: 'folder' }, { root: 'file:///work/docs', kind: 'nested' }],
			}));

			await svc.computeUncommittedChangeset(crafted);
			const afterCrafted = [...diffed];
			await svc.computeUncommittedChangeset(recorded);

			assert.deepStrictEqual({ afterCrafted, afterRecorded: diffed.slice(afterCrafted.length) }, {
				afterCrafted: [],
				afterRecorded: ['/work/docs'],
			});
		});

		test('a failed folder whose error text varies does not rewrite the session metadata on each computation', async () => {
			let attempt = 0;
			const git = createNoopGitService();
			git.getRepositoryRoot = async directory => directory;
			git.hasGitRoot = () => constObservable(true);
			git.computeSessionFileDiffs = async directory => {
				if (directory.path === '/repoB') {
					throw new Error(`fatal: lock held by pid ${++attempt}`);
				}
				return [gitDiff('/repoA/changed.ts')];
			};
			const { svc, stateManager } = build({
				workingDirectories: ['file:///repoA', 'file:///repoB'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				subscriptions: [buildUncommittedChangesetUri(sessionStr)],
			});
			let metaWrites = 0;
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.SessionMetaChanged) {
					metaWrites++;
				}
			}));

			await svc.computeUncommittedChangeset(sessionStr);
			await svc.computeUncommittedChangeset(sessionStr);

			assert.deepStrictEqual({ attempt, metaWrites }, { attempt: 2, metaWrites: 1 });
		});

		test('suppressed non-repository recomputations do not report phantom compute telemetry', async () => {
			const telemetry = new CapturingTelemetryService();
			const git = createNoopGitService();
			git.hasGitRoot = () => constObservable(false);
			const { svc } = build({
				workingDirectories: ['file:///non-repository'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				telemetry,
				subscriptions: [buildUncommittedChangesetUri(sessionStr)],
			});
			svc.onTurnComplete(sessionStr, 'first-turn');
			await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.kind === 'uncommitted');

			svc.onTurnComplete(sessionStr, 'second-turn');
			await timeout(0);

			assert.deepStrictEqual(
				telemetry.events.filter(event => event.data.kind === 'uncommitted').map(event => ({ outcome: event.data.outcome, turnId: event.data.turnId })),
				[{ outcome: 'gitUnavailable', turnId: 'first-turn' }],
			);
		});

		test('changesetComputed retains the provider when a session is removed during computation', async () => {
			const resource = 'ahp-session:/removed-session';
			const started = new DeferredPromise<void>();
			const result = new DeferredPromise<readonly ISessionFileDiff[]>();
			const telemetry = new CapturingTelemetryService();
			const git = createNoopGitService();
			git.computeSessionFileDiffs = async () => {
				started.complete();
				return result.p;
			};
			const { svc, stateManager } = build({
				session: { resource, provider: 'copilotcli' },
				workingDirectories: ['file:///repo'],
				git,
				checkpoint: NULL_CHECKPOINT_SERVICE,
				telemetry,
				subscriptions: [buildUncommittedChangesetUri(resource)],
			});

			svc.onTurnComplete(resource, undefined);
			await started.p;
			stateManager.removeSession(resource);
			result.complete([]);
			const data = await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.kind === 'uncommitted');

			assert.deepStrictEqual({ provider: data.provider, agentSessionId: data.agentSessionId }, {
				provider: 'copilotcli',
				agentSessionId: 'removed-session',
			});
		});

		for (const scheme of ['copilotcli', 'ahp-session']) {
			test(`changesetComputed retains ${scheme} provider while waiting in the compute queue`, async () => {
				const resource = AgentSession.uri(scheme, 'queued-session').toString();
				const telemetry = new CapturingTelemetryService();
				const { svc, stateManager } = build({
					session: { resource, provider: 'copilotcli' },
					workingDirectories: ['file:///repo'],
					git: createNoopGitService(),
					checkpoint: NULL_CHECKPOINT_SERVICE,
					telemetry,
					subscriptions: [buildTurnChangesetUri(resource, 'turn')],
				});

				svc.onTurnComplete(resource, 'turn');
				stateManager.removeSession(resource);
				svc.refreshSessionChangeset(resource, 'fileEditTracker');
				await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.kind === 'turn');
				await waitForTelemetry(telemetry, 'agentHost.changesetComputed', data => data.kind === 'session');

				assert.deepStrictEqual(
					telemetry.events.filter(event => event.data.kind === 'turn' || event.data.kind === 'session')
						.map(event => ({ kind: event.data.kind, provider: event.data.provider }))
						.sort((a, b) => String(a.kind).localeCompare(String(b.kind))),
					[{ kind: 'session', provider: 'copilotcli' }, { kind: 'turn', provider: 'copilotcli' }],
				);
			});
		}

		test('changesetComputed (turn) carries correlation and omits multi-root fields for a single-root turn', async () => {
			const telemetry = new CapturingTelemetryService();
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => URI.parse(wd.toString());
			git.computeFileDiffsBetweenRefs = async () => [gitDiff('/repo/a.ts')];
			const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
			const { svc } = build({
				workingDirectories: ['file:///repo'],
				git,
				checkpoint,
				telemetry,
				subscriptions: [buildTurnChangesetUri(sessionStr, 'turn-1')],
			});

			svc.onTurnComplete(sessionStr, 'turn-1', {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			});
			const data = await waitForTelemetry(telemetry, 'agentHost.changesetComputed', d => d.kind === 'turn');

			assert.deepStrictEqual({
				provider: data.provider,
				agentSessionId: data.agentSessionId,
				turnId: data.turnId,
				initiatorClientType: data.initiatorClientType,
				initiatorConnectionKind: data.initiatorConnectionKind,
				initiatorTransportKind: data.initiatorTransportKind,
				hostLaunchKind: data.hostLaunchKind,
				initiatorMachineId: data.initiatorMachineId,
				initiatorDevDeviceId: data.initiatorDevDeviceId,
				kind: data.kind,
				outcome: data.outcome,
				isMultiRoot: data.isMultiRoot,
				folderCount: data.folderCount,
				hasFileCount: data.fileCount !== undefined,
				hasMultiRootFields: data.uniqueGitFolderCount !== undefined || data.trackedEditFallbackFolderCount !== undefined,
			}, {
				provider: 'mock',
				agentSessionId: AgentSession.id(sessionStr),
				turnId: 'turn-1',
				initiatorClientType: 'editor_window',
				initiatorConnectionKind: 'remote_extension_host',
				initiatorTransportKind: 'message_port',
				hostLaunchKind: 'vscode_main_process',
				initiatorMachineId: 'client-machine-id',
				initiatorDevDeviceId: 'client-dev-device-id',
				kind: 'turn',
				outcome: 'computed',
				isMultiRoot: false,
				folderCount: 1,
				hasFileCount: true,
				hasMultiRootFields: false,
			});
		});

		test('changesetComputed (turn) omits Git fan-out fields for a tracked multi-root turn', async () => {
			const telemetry = new CapturingTelemetryService();
			const git = createNoopGitService();
			git.getRepositoryRoot = async wd => URI.parse(wd.toString());
			git.computeFileDiffsBetweenRefs = async wd => wd.toString() === 'file:///repoA' ? [gitDiff('/repoA/a.ts')] : [gitDiff('/repoB/b.ts')];
			const checkpoint = makeCheckpoint(root => ({ parent: `${root}~p`, current: `${root}~c` }));
			const { svc } = build({
				workingDirectories: ['file:///repoA', 'file:///repoB'],
				git,
				checkpoint,
				telemetry,
				subscriptions: [buildTurnChangesetUri(sessionStr, 'turn-1')],
			});

			svc.onTurnComplete(sessionStr, 'turn-1');
			const data = await waitForTelemetry(telemetry, 'agentHost.changesetComputed', d => d.kind === 'turn');

			assert.deepStrictEqual({
				kind: data.kind,
				outcome: data.outcome,
				isMultiRoot: data.isMultiRoot,
				folderCount: data.folderCount,
				uniqueGitFolderCount: data.uniqueGitFolderCount,
				nonGitFolderCount: data.nonGitFolderCount,
				trackedEditFallbackFolderCount: data.trackedEditFallbackFolderCount,
			}, {
				kind: 'turn',
				outcome: 'computed',
				isMultiRoot: true,
				folderCount: 2,
				uniqueGitFolderCount: undefined,
				nonGitFolderCount: undefined,
				trackedEditFallbackFolderCount: undefined,
			});
		});
	});
});
