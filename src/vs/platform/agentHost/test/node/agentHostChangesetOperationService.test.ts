/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { captureCredentialSource, type IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { NullLogService } from '../../../log/common/log.js';
import { withSessionRepositories } from '../../common/meta/agentSessionRepositoriesMeta.js';
import { AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, type IChangesetOperationContribution, type IChangesetOperationContext, type IChangesetOperationHandler, type IChangesetOperationRegistry } from '../../common/agentHostChangesetOperationService.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../../common/agentHostWorkingDirectories.js';
import { buildBranchChangesetUri, buildCompareTurnsChangesetUri, buildFolderChangesetOwnerUri, buildSessionChangesetUri, buildTurnChangesetUri, buildUncommittedChangesetUri, buildWorkingSetChangesetUri } from '../../common/changesetUri.js';
import { LIST_BASE_BRANCHES_OPERATION_ID, SET_BASE_BRANCH_OPERATION_ID } from '../../common/meta/agentBaseBranchOperationMeta.js';
import { PREPARE_PULL_REQUEST_OPERATION_ID } from '../../common/meta/agentPullRequestOperationMeta.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../../common/state/protocol/channels-changeset/commands.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { AhpErrorCodes, JsonRpcErrorCodes } from '../../common/state/sessionProtocol.js';
import { ChangesetOperationScope, ChangesetOperationStatus, ISessionGitHubState, ISessionGitState, SessionStatus, buildChatUri, buildDefaultChatUri, withFolderGitHubState, withFolderScopeGitState, withSessionGitState, type ChangesetOperation, type SessionSummary } from '../../common/state/sessionState.js';
import { AgentHostChangesetOperationService } from '../../node/agentHostChangesetOperationService.js';
import { AgentHostFileEditCoordinator } from '../../node/agentHostFileEditCoordinator.js';
import { AgentHostAcceptChangesOperationContribution } from '../../node/agentHostAcceptChangesOperationProvider.js';
import { AgentHostAuthenticationScope } from '../../node/agentHostAuthenticationScope.js';
import { AgentHostDiscardChangesOperationContribution } from '../../node/agentHostDiscardChangesOperationProvider.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import type { IAgentHostGitStateService, IRefreshSessionGitStateOptions } from '../../common/agentHostGitStateService.js';
import type { IAgentChatConfigurationTarget, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostChangesetSubscriptionService } from '../../node/agentHostChangesetSubscriptionService.js';
import { URI } from '../../../../base/common/uri.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { isFolderOnlyScope, readSessionFolderScopeGitState, resolveBranchChangesetScopeForOwner, resolveBranchChangesetScopeForSource } from '../../node/agentHostBranchChangesetScope.js';

const testOperationId = 'test-operation';

class TestHandler implements IChangesetOperationHandler {
	readonly changesGitState = false;
	calls = 0;
	private _resolve: ((value: InvokeChangesetOperationResult) => void) | undefined;
	private _reject: ((reason?: unknown) => void) | undefined;
	readonly pending = new Promise<InvokeChangesetOperationResult>((resolve, reject) => {
		this._resolve = resolve;
		this._reject = reject;
	});

	invoke(_params: InvokeChangesetOperationParams, _token: CancellationToken): Promise<InvokeChangesetOperationResult> {
		this.calls++;
		return this.pending;
	}

	complete(result: InvokeChangesetOperationResult): void {
		this._resolve?.(result);
	}

	fail(error: unknown): void {
		this._reject?.(error);
	}
}

class TestContribution implements IChangesetOperationContribution {
	constructor(private readonly handler: IChangesetOperationHandler) { }

	registerHandlers(registry: IChangesetOperationRegistry): IDisposable {
		const store = new DisposableStore();
		store.add(registry.registerChangesetOperationHandler(testOperationId, this.handler));
		return store;
	}

	getOperations(_context: IChangesetOperationContext): readonly ChangesetOperation[] | undefined {
		return undefined;
	}

	dispose(): void { }
}

class FailingRegistrationContribution implements IChangesetOperationContribution {
	disposed = false;

	constructor(private readonly handler: IChangesetOperationHandler) { }

	registerHandlers(registry: IChangesetOperationRegistry): IDisposable {
		registry.registerChangesetOperationHandler(testOperationId, this.handler);
		throw new Error('Registration failed');
	}

	getOperations(): undefined {
		return undefined;
	}

	dispose(): void {
		this.disposed = true;
	}
}

class TestGitStateService implements IAgentHostGitStateService {
	declare readonly _serviceBrand: undefined;

	readonly onDidRefreshSessionGitState = Event.None;
	readonly onDidChangeSessionGitHubState = Event.None;
	readonly refreshes: string[] = [];

	constructor(private readonly _states = new Map<string, ISessionGitState>()) { }

	getSessionGitState(sessionKey: string): ISessionGitState | undefined {
		return this._states.get(sessionKey);
	}

	async refreshSessionGitState(sessionKey: string): Promise<void> {
		this.refreshes.push(sessionKey);
	}
	getMaterializedWorktreeMeta(_sessionKey: string, _branchName: string): undefined { return undefined; }
	async setFolderGitState(): Promise<void> { }
	async resolveSessionBaseBranchRef(): Promise<string | undefined> { return undefined; }

	async getSessionGitHubState(_sessionKey: string): Promise<ISessionGitHubState | undefined> {
		return undefined;
	}

	async setSessionGitHubState(_sessionKey: string, _state: ISessionGitHubState): Promise<void> { }

	async recordSessionMerge(_sessionKey: string, _commit?: string): Promise<void> { }

	async attachSessionGitHubPullRequest(_sessionKey: string): Promise<void> { }
}

/**
 * Minimal typed {@link IAgentConfigurationService} whose only meaningful
 * behavior is returning a fixed effective working-directory set, so tests can
 * drive the multi-folder gate in {@link AgentHostChangesetOperationService}.
 */
class TestConfigurationService implements IAgentConfigurationService {
	declare readonly _serviceBrand: undefined;
	readonly copilotM365EnabledAtStartup = false;

	readonly onDidRootConfigChange = Event.None;
	readonly onDidSessionConfigChange = Event.None;
	readonly onDidChatConfigChange = Event.None;
	readonly onDidChangeWorkingDirectoryPending = Event.None;
	getSessionSandboxEnabled(): undefined { return undefined; }
	getChatSandboxEnabled(): undefined { return undefined; }
	getChatAttachmentScopes(target: IAgentChatConfigurationTarget): readonly string[] { return [target.session]; }
	setChatSandboxEnabled(): void { }
	reportChatSandboxConflict(): void { }
	rejectChatSandboxChange(): void { }

	constructor(private _workingDirectories: string[] | undefined) { }

	setWorkingDirectories(workingDirectories: string[] | undefined): void {
		this._workingDirectories = workingDirectories;
	}

	getEffectiveWorkingDirectories(_session: string): string[] | undefined {
		return this._workingDirectories;
	}

	getEffectiveWorkingDirectory(_session: string): string | undefined {
		return this._workingDirectories?.[0];
	}

	getEffectiveValue(): undefined {
		return undefined;
	}

	getChatEffectiveValue(): undefined {
		return undefined;
	}

	getChatConfigValues(): undefined {
		return undefined;
	}

	getChatConfigState(): undefined {
		return undefined;
	}

	getChatOwnConfigValues(): Record<string, unknown> {
		return {};
	}

	updateChatConfig(): void { }

	seedChatConfig(): { readonly values: Record<string, unknown>; dispose(): void } {
		return { values: {}, dispose: () => { } };
	}
	completeChatConfigs(): void { }
	getChatPersistedConfigValues(): undefined {
		return undefined;
	}
	getCompleteChatConfigValues(_session: string, own: Readonly<Record<string, unknown>>): Record<string, unknown> {
		return { ...own };
	}

	isWorkingDirectoryPending(): boolean {
		return false;
	}

	async resolveWorkingDirectoryForResume(_session: string, workingDirectory: URI): Promise<URI> {
		return workingDirectory;
	}

	updateSessionConfig(): void { }
	resolveConfigurationOwner(session: string): string { return session; }
	getSessionSandboxPolicy(): undefined { return undefined; }
	getSessionSandboxPaths(): undefined { return undefined; }
	setSessionSandboxPaths(): void { }
	setSessionSandboxPolicy(): void { }

	getSessionConfigValues(): Record<string, unknown> | undefined {
		return undefined;
	}

	getRootValue(): undefined {
		return undefined;
	}

	updateRootConfig(): void { }

	persistRootConfig(): void { }

	async whenIdle(): Promise<void> { }
}

/** Contribution that advertises a fixed set of operations for every changeset. */
class OperationsContribution implements IChangesetOperationContribution {
	constructor(private readonly operations: readonly ChangesetOperation[]) { }

	registerHandlers(_registry: IChangesetOperationRegistry): IDisposable {
		return Disposable.None;
	}

	getOperations(_context: IChangesetOperationContext): readonly ChangesetOperation[] | undefined {
		return this.operations;
	}

	dispose(): void { }
}

class RecordingOperationsContribution extends OperationsContribution {
	readonly contexts: IChangesetOperationContext[] = [];

	override getOperations(context: IChangesetOperationContext): readonly ChangesetOperation[] | undefined {
		this.contexts.push(context);
		return super.getOperations(context);
	}
}

class RegistryCaptureContribution implements IChangesetOperationContribution {
	registry: IChangesetOperationRegistry | undefined;

	registerHandlers(registry: IChangesetOperationRegistry): IDisposable {
		this.registry = registry;
		return Disposable.None;
	}

	getOperations(): undefined {
		return undefined;
	}

	dispose(): void { }
}

const sampleGitState: ISessionGitState = { branchName: 'feature' };
const sampleOperations: readonly ChangesetOperation[] = [
	{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
];

suite('AgentHostChangesetOperationService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(stateManager: AgentHostStateManager, configurationService: IAgentConfigurationService = new TestConfigurationService(undefined), gitStateService: IAgentHostGitStateService = new TestGitStateService(), fileEditCoordinator = disposables.add(new AgentHostFileEditCoordinator())): AgentHostChangesetOperationService {
		return disposables.add(new AgentHostChangesetOperationService(
			stateManager,
			gitStateService,
			disposables.add(new AgentHostChangesetSubscriptionService()),
			configurationService,
			createTestChatOwnershipService(stateManager),
			fileEditCoordinator,
			new NullLogService(),
		));
	}

	test('disposes partial handler registrations when contribution registration fails', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const service = createService(stateManager);
		const handler = new TestHandler();
		const failingContribution = new FailingRegistrationContribution(handler);

		assert.throws(() => service.registerContribution(failingContribution), /Registration failed/);
		assert.strictEqual(failingContribution.disposed, true);

		disposables.add(service.registerContribution(new TestContribution(handler)));
	});

	test('refreshes chat-owned and aggregate Git state concurrently with the operation credentials before a Git-changing chat operation returns', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const operationSource: IAgentHostCredentialSource = { getCredential: () => undefined };
		const blockers = [new DeferredPromise<void>(), new DeferredPromise<void>()];
		const refreshesStarted = new DeferredPromise<void>();
		const gitStateService = new class extends TestGitStateService {
			readonly requests: { readonly sessionKey: string; readonly withOperationSource: boolean; readonly options: IRefreshSessionGitStateOptions | undefined }[] = [];
			override async refreshSessionGitState(sessionKey: string, source?: IAgentHostCredentialSource, options?: IRefreshSessionGitStateOptions): Promise<void> {
				const index = this.requests.length;
				this.requests.push({ sessionKey, withOperationSource: source === operationSource, options });
				if (this.requests.length === blockers.length) {
					refreshesStarted.complete();
				}
				await blockers[index].p;
			}
		}();
		const service = createService(stateManager, undefined, gitStateService);
		disposables.add(service.registerContribution(new TestContribution({ changesGitState: true, invoke: async () => ({ message: { markdown: 'Committed' } }) })));
		const sessionKey = 'agent:/session';
		const chatKey = buildChatUri('agent:/named-by-uri', 'peer');
		stateManager.createSession({ resource: sessionKey, provider: 'agent', title: 'Session', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(sessionKey) });
		stateManager.addChat(sessionKey, chatKey, creationTimeChatStorageResource(sessionKey, chatKey, buildDefaultChatUri(sessionKey)));
		const changeset = buildUncommittedChangesetUri(chatKey);
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });

		let settled = false;
		const invocation = service.invokeChangesetOperation({ channel: changeset, operationId: testOperationId }, operationSource).finally(() => { settled = true; });
		// Settles once both refreshes have started, or once an operation that does not wait for them returns.
		await Promise.race([refreshesStarted.p, invocation]);
		const requestsBeforeRelease = [...gitStateService.requests];
		blockers[0].complete();
		await timeout(0);
		const settledAfterFirstRelease = settled;
		blockers[1].complete();
		const result = await invocation;

		assert.deepStrictEqual({
			requestsBeforeRelease,
			settledAfterFirstRelease,
			result,
		}, {
			// The operation changed the checkout and waits for the result, so neither refresh waits out a cooldown.
			requestsBeforeRelease: [
				{ sessionKey: chatKey, withOperationSource: true, options: { force: true, immediate: true } },
				{ sessionKey, withOperationSource: true, options: { force: true, immediate: true } },
			],
			settledAfterFirstRelease: false,
			result: { message: { markdown: 'Committed' } },
		});
	});

	test('does not refresh the Git state after a successful operation that does not change it', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const gitStateService = new TestGitStateService();
		const service = createService(stateManager, undefined, gitStateService);
		disposables.add(service.registerContribution(new TestContribution({ changesGitState: false, invoke: async () => ({ message: { markdown: 'Accepted' } }) })));

		const result = await service.invokeChangesetOperation({ channel: changeset, operationId: testOperationId });

		assert.deepStrictEqual({ result, refreshes: gitStateService.refreshes }, { result: { message: { markdown: 'Accepted' } }, refreshes: [] });
	});

	test('returns the result of a Git-changing operation when the Git state refresh after it fails', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const gitStateService = new class extends TestGitStateService {
			override async refreshSessionGitState(sessionKey: string): Promise<void> {
				this.refreshes.push(sessionKey);
				throw new Error('Git state refresh failed');
			}
		}();
		const service = createService(stateManager, undefined, gitStateService);
		disposables.add(service.registerContribution(new TestContribution({ changesGitState: true, invoke: async () => ({ message: { markdown: 'Committed' } }) })));

		const result = await service.invokeChangesetOperation({ channel: changeset, operationId: testOperationId });

		assert.deepStrictEqual({
			result,
			refreshes: gitStateService.refreshes,
			status: stateManager.getChangesetState(changeset)?.operations?.[0].status,
		}, {
			result: { message: { markdown: 'Committed' } },
			refreshes: ['agent:/session'],
			status: ChangesetOperationStatus.Idle,
		});
	});

	test('a folder of the session on its own gets operations from its own Git and GitHub state', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/project';
		const app = 'file:///app';
		const api = 'file:///api';
		const apiGitState: ISessionGitState = { branchName: 'api-feature', baseBranchName: 'master', hasGitHubRemote: true };
		const apiGitHubState: ISessionGitHubState = { owner: 'contoso', repo: 'api' };
		stateManager.createSession({ resource: sessionKey, provider: 'agent', title: 'Project', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(sessionKey), workingDirectories: [app, api] });
		stateManager.setSessionMeta(sessionKey, withFolderScopeGitState(
			withFolderGitHubState(withSessionGitState(undefined, sampleGitState), getWorkingDirectoryKey(api), apiGitHubState, api),
			getWorkingDirectoryScopeId([api]), apiGitState, [api]));
		const service = createService(stateManager);
		const contribution = new RecordingOperationsContribution(sampleOperations);
		disposables.add(service.registerContribution(contribution));
		const apiOwner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([api]));

		// The caller passes the conversation folder's state, as the operation refresh does.
		service.getOperations(sessionKey, buildBranchChangesetUri(apiOwner), sampleGitState);

		const scope = resolveBranchChangesetScopeForOwner(stateManager, apiOwner);
		assert.deepStrictEqual({
			scope: scope && { workingDirectories: scope.workingDirectories, sourceUri: scope.sourceUri, folderOnly: isFolderOnlyScope(stateManager, scope) },
			context: contribution.contexts.map(context => ({ ownerKey: context.ownerKey, gitState: context.gitState, gitHubState: context.gitHubState })),
			unknownFolder: resolveBranchChangesetScopeForOwner(stateManager, buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId(['file:///elsewhere']))),
		}, {
			scope: { workingDirectories: [api], sourceUri: buildDefaultChatUri(sessionKey), folderOnly: true },
			context: [{ ownerKey: apiOwner, gitState: apiGitState, gitHubState: apiGitHubState }],
			unknownFolder: undefined,
		});
	});

	test('folder-only scopes are derived from their folders and read their own Git state; chat scopes are unchanged', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/project';
		const app = 'file:///app';
		const api = 'file:///api';
		const apiGitState: ISessionGitState = { branchName: 'api-feature', baseBranchName: 'master', hasGitHubRemote: true };
		const chatGitState: ISessionGitState = { branchName: 'chat-branch', baseBranchName: 'develop', hasGitHubRemote: true };
		stateManager.createSession({ resource: sessionKey, provider: 'agent', title: 'Project', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(sessionKey), workingDirectories: [app, api] });
		stateManager.setSessionMeta(sessionKey, withFolderScopeGitState(withSessionGitState(undefined, sampleGitState), getWorkingDirectoryScopeId([api]), apiGitState, [api]));
		const service = createService(stateManager);
		const contribution = new RecordingOperationsContribution(sampleOperations);
		disposables.add(service.registerContribution(contribution));
		const appOwner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([app]));
		const apiOwner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([api]));
		const chatScope = resolveBranchChangesetScopeForSource(stateManager, buildDefaultChatUri(sessionKey));

		// Each caller passes the chat's state; only the chat's own scope uses it.
		for (const owner of [appOwner, apiOwner, chatScope.ownerUri]) {
			service.getOperations(sessionKey, buildBranchChangesetUri(owner), chatGitState);
		}

		const describe = (owner: string) => {
			const scope = resolveBranchChangesetScopeForOwner(stateManager, owner)!;
			return { folderOnly: isFolderOnlyScope(stateManager, scope), gitState: readSessionFolderScopeGitState(stateManager, scope) };
		};
		assert.deepStrictEqual({
			firstFolder: describe(appOwner),
			otherFolder: describe(apiOwner),
			chat: { workingDirectories: chatScope.workingDirectories, folderOnly: isFolderOnlyScope(stateManager, chatScope) },
			contextGitStates: contribution.contexts.map(context => context.gitState),
		}, {
			firstFolder: { folderOnly: true, gitState: sampleGitState },
			otherFolder: { folderOnly: true, gitState: apiGitState },
			chat: { workingDirectories: [app, api], folderOnly: false },
			contextGitStates: [sampleGitState, apiGitState, chatGitState],
		});
	});

	test('multi-folder session advertises no operations for a turn changeset', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const operations = service.getOperations(sessionKey, buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1'), sampleGitState);

		assert.deepStrictEqual(operations, []);
	});

	test('preserves contribution order when pull-request and merge operations coexist', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new OperationsContribution([
			{ id: 'create-pr', label: 'Create PR', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: 'create-draft-pr', label: 'Create Draft PR', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		])));
		disposables.add(service.registerContribution(new OperationsContribution([
			{ id: 'merge', label: 'Merge Changes', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		])));

		const operations = service.getOperations(sessionKey, buildBranchChangesetUri(sessionKey), sampleGitState);

		assert.deepStrictEqual(operations.map(operation => operation.id), ['create-pr', 'create-draft-pr', 'merge']);
	});

	test('multi-folder session advertises no operations for a compare-turns changeset', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const operations = service.getOperations(sessionKey, buildCompareTurnsChangesetUri(sessionKey, 'turn-1', 'turn-2'), sampleGitState);

		assert.deepStrictEqual(operations, []);
	});

	test('multi-folder session dispatches empty operations for a turn changeset via updateOperations', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		service.updateOperations(sessionKey, changesetUri, sampleGitState);

		assert.deepStrictEqual(dispatched, [[]]);
	});

	test('multi-folder session dispatches empty operations for a compare-turns changeset via updateOperations', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildCompareTurnsChangesetUri(sessionKey, 'turn-1', 'turn-2');
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		service.updateOperations(sessionKey, changesetUri, sampleGitState);

		assert.deepStrictEqual(dispatched, [[]]);
	});

	test('single-folder session advertises turn operations via updateOperations', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		service.updateOperations(sessionKey, changesetUri, sampleGitState);

		// Single-root advertises the contributed operations; combined with the
		// multi-folder-empties tests above, this covers the enter/leave transition.
		assert.deepStrictEqual(dispatched, [sampleOperations]);
	});

	test('does not dispatch unchanged operations', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));
		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		service.updateOperations(sessionKey, changesetUri, sampleGitState);
		service.updateOperations(sessionKey, changesetUri, sampleGitState);

		assert.deepStrictEqual(dispatched, [sampleOperations]);
	});

	test('coalesces a large burst of event-driven operation refreshes by owner', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const chatKey = buildDefaultChatUri('agent:/session');
		const changesetUri = buildTurnChangesetUri(chatKey, 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
		subscriptions.addSubscription(chatKey, changesetUri);
		const service = disposables.add(new AgentHostChangesetOperationService(
			stateManager,
			new TestGitStateService(new Map([[chatKey, sampleGitState]])),
			subscriptions,
			new TestConfigurationService(['file:///a']),
			createTestChatOwnershipService(stateManager),
			disposables.add(new AgentHostFileEditCoordinator()),
			new NullLogService(),
		));
		const contribution = new RecordingOperationsContribution(sampleOperations);
		disposables.add(service.registerContribution(contribution));
		const channels: string[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChangesetOperationsChanged) {
				channels.push(envelope.channel);
			}
		}));

		for (let i = 0; i < 196_000; i++) {
			service.scheduleRelatedOperationsUpdate(chatKey);
			service.scheduleOwnerOperationsUpdate(chatKey);
		}
		await Promise.resolve();

		assert.deepStrictEqual({
			computations: contribution.contexts.length,
			channels,
		}, {
			computations: 1,
			channels: [changesetUri],
		});
	});

	test('chat-owned uncommitted changesets use chat Git state, offer pull request workflows, and exclude merge', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const chatKey = buildChatUri(sessionKey, 'peer');
		stateManager.createSession({
			resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.addChat(sessionKey, chatKey, creationTimeChatStorageResource(sessionKey, chatKey, buildDefaultChatUri(sessionKey)));
		const changesetUri = buildUncommittedChangesetUri(chatKey);
		stateManager.registerChangeset(changesetUri);
		const chatGitState: ISessionGitState = { branchName: 'chat-feature' };
		const gitStates = new Map<string, ISessionGitState>([
			[sessionKey, { branchName: 'session-feature' }],
		]);
		const service = createService(
			stateManager,
			new TestConfigurationService(['file:///chat']),
			new TestGitStateService(gitStates),
		);
		const contribution = new RecordingOperationsContribution([
			...sampleOperations,
			{ id: PREPARE_PULL_REQUEST_OPERATION_ID, label: 'Create Pull Request', group: 'pull-request', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, label: 'Merge', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		]);
		disposables.add(service.registerContribution(contribution));

		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [...sampleOperations],
		});
		const operationsWithoutChatGit = service.getOperations(chatKey, changesetUri);
		service.updateOperations(chatKey, changesetUri);
		const publishedWithoutChatGit = stateManager.getChangesetState(changesetUri)?.operations;

		gitStates.set(chatKey, chatGitState);
		service.updateOperations(chatKey, changesetUri);

		assert.deepStrictEqual({
			operationsWithoutChatGit,
			publishedWithoutChatGit,
			gitState: contribution.contexts[0]?.gitState,
			operationIds: stateManager.getChangesetState(changesetUri)?.operations?.map(operation => operation.id),
		}, {
			operationsWithoutChatGit: [],
			publishedWithoutChatGit: [],
			gitState: chatGitState,
			operationIds: [testOperationId, PREPARE_PULL_REQUEST_OPERATION_ID],
		});
	});

	for (const isolation of ['folder', 'worktree', undefined] as const) {
		test(`implicit ${isolation ?? 'unresolved'} summary interest refreshes selected changeset operations once`, () => {
			const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const sessionKey = 'agent:/session';
			stateManager.createSession({
				resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
				createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
				defaultChat: buildDefaultChatUri(sessionKey),
			});
			stateManager.setSessionConfig(sessionKey, {
				schema: { type: 'object', properties: {} }, values: { [SessionConfigKey.Isolation]: isolation },
			});
			const changesetUri = isolation === 'worktree' ? buildBranchChangesetUri(sessionKey) : buildSessionChangesetUri(sessionKey);
			stateManager.registerChangeset(changesetUri);
			const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
			subscriptions.addSubscription(sessionKey, sessionKey);
			subscriptions.addSubscription(sessionKey, changesetUri);
			const service = disposables.add(new AgentHostChangesetOperationService(stateManager, new TestGitStateService(), subscriptions, new TestConfigurationService(['file:///a']), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
			disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));
			const channels: string[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.ChangesetOperationsChanged) {
					channels.push(envelope.channel);
				}
			}));

			service.updateOperations(sessionKey, undefined, sampleGitState);

			assert.deepStrictEqual({ channels, operations: stateManager.getChangesetState(changesetUri)?.operations }, {
				channels: [changesetUri], operations: sampleOperations,
			});
		});
	}

	test('a session refresh updates operations for a subscribed folder owner', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const defaultChat = buildDefaultChatUri(sessionKey);
		const workingDirectories = ['file:///workspace'];
		stateManager.createSession({
			resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
			workingDirectories,
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.addChat(sessionKey, defaultChat, creationTimeChatStorageResource(sessionKey, defaultChat, buildDefaultChatUri(sessionKey)));
		const folderOwner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId(workingDirectories));
		const changesetUri = buildBranchChangesetUri(folderOwner);
		stateManager.registerChangeset(changesetUri);
		const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
		subscriptions.addSubscription(folderOwner, changesetUri);
		const service = disposables.add(new AgentHostChangesetOperationService(stateManager, new TestGitStateService(), subscriptions, new TestConfigurationService(workingDirectories), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		service.updateOperations(sessionKey, undefined, sampleGitState);

		assert.deepStrictEqual(stateManager.getChangesetState(changesetUri)?.operations, sampleOperations);
	});

	test('a session refresh updates operations for a nested repository in a non-Git container folder', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const defaultChat = buildDefaultChatUri(sessionKey);
		const container = 'file:///project';
		const nestedRepo = 'file:///project/repoA';
		stateManager.createSession({
			resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
			workingDirectories: [container],
			defaultChat,
		});
		stateManager.addChat(sessionKey, defaultChat, creationTimeChatStorageResource(sessionKey, defaultChat, defaultChat));
		const nestedScope = getWorkingDirectoryScopeId([nestedRepo]);
		let meta = withSessionRepositories(undefined, {
			[getWorkingDirectoryKey(container)]: [{ root: nestedRepo, kind: 'nested' }],
		});
		meta = withFolderScopeGitState(meta, nestedScope, sampleGitState, [nestedRepo]);
		stateManager.setSessionMeta(sessionKey, meta);
		const folderOwner = buildFolderChangesetOwnerUri(sessionKey, nestedScope);
		const changesetUri = buildUncommittedChangesetUri(folderOwner);
		stateManager.registerChangeset(changesetUri);
		const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
		subscriptions.addSubscription(folderOwner, changesetUri);
		// The container folder itself has no Git state; only the nested repo's folder scope does.
		const service = disposables.add(new AgentHostChangesetOperationService(stateManager, new TestGitStateService(), subscriptions, new TestConfigurationService([container]), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		service.updateOperations(sessionKey);

		assert.deepStrictEqual(stateManager.getChangesetState(changesetUri)?.operations, sampleOperations);
	});

	test('a contribution refresh for a session updates subscribed folder-owner operations', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const defaultChat = buildDefaultChatUri(sessionKey);
		const workingDirectories = ['file:///workspace'];
		stateManager.createSession({
			resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
			workingDirectories,
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.addChat(sessionKey, defaultChat, creationTimeChatStorageResource(sessionKey, defaultChat, buildDefaultChatUri(sessionKey)));
		const folderOwner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId(workingDirectories));
		const changesetUri = buildBranchChangesetUri(folderOwner);
		stateManager.registerChangeset(changesetUri);
		const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
		subscriptions.addSubscription(folderOwner, changesetUri);
		const gitStateService = new TestGitStateService(new Map([[defaultChat, sampleGitState]]));
		const service = disposables.add(new AgentHostChangesetOperationService(stateManager, gitStateService, subscriptions, new TestConfigurationService(workingDirectories), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));
		const registryCapture = new RegistryCaptureContribution();
		disposables.add(service.registerContribution(registryCapture));

		registryCapture.registry!.onDidChangeOperations(sessionKey);
		await Promise.resolve();

		assert.deepStrictEqual(stateManager.getChangesetState(changesetUri)?.operations, sampleOperations);
	});

	test('a contribution refresh republishes Session Changes workflow operations', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		stateManager.createSession({
			resource: sessionKey, provider: 'agent', title: 'Test', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
			workingDirectories: ['file:///workspace'],
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		const changesetUri = buildSessionChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
		subscriptions.addSubscription(sessionKey, changesetUri);
		const gitStateService = new TestGitStateService(new Map([[sessionKey, sampleGitState]]));
		const service = disposables.add(new AgentHostChangesetOperationService(stateManager, gitStateService, subscriptions, new TestConfigurationService(['file:///workspace']), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
		const operations: readonly ChangesetOperation[] = [
			{ id: PREPARE_PULL_REQUEST_OPERATION_ID, label: 'Create Pull Request', group: 'pull-request', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, label: 'Merge Changes', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		];
		disposables.add(service.registerContribution(new OperationsContribution(operations)));
		const registryCapture = new RegistryCaptureContribution();
		disposables.add(service.registerContribution(registryCapture));

		registryCapture.registry!.onDidChangeOperations(sessionKey);
		await Promise.resolve();

		assert.deepStrictEqual(stateManager.getChangesetState(changesetUri)?.operations, operations);
	});

	test('multi-folder session clears turn operations even when git state is absent', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		// No gitState argument and no git meta on the session — the root-transition
		// recompute path. Before Issue 16 the absent-git-state early return skipped
		// the suppressed turn changeset, leaving its stale operations advertised.
		service.updateOperations(sessionKey, changesetUri);

		assert.deepStrictEqual(dispatched, [[]]);
	});

	test('single-folder session with absent git state does not dispatch (no premature clear)', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		// Turn changesets don't wait for Git state, so use one whose operations do.
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		// No cached operations need clearing while initial Git state is unresolved.
		service.updateOperations(sessionKey, changesetUri);

		assert.deepStrictEqual(dispatched, []);
	});

	test('multi-folder session with absent git state defers a non-suppressed changeset (no over-clear)', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		// Uncommitted changes are not suppressed and have no cached operations to clear.
		service.updateOperations(sessionKey, changesetUri);

		assert.deepStrictEqual(dispatched, []);
	});

	test('turn changeset re-dispatches empty on entering multi-root and restores on returning to single-root', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		const configurationService = new TestConfigurationService(['file:///a']);
		const service = createService(stateManager, configurationService);
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const dispatched: (readonly ChangesetOperation[] | undefined)[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === changesetUri && envelope.action.type === ActionType.ChangesetOperationsChanged) {
				dispatched.push(envelope.action.operations);
			}
		}));

		// Single-root: advertises the contributed operations.
		service.updateOperations(sessionKey, changesetUri, sampleGitState);
		// A root is added at runtime -> multi-root: re-dispatches an empty list.
		configurationService.setWorkingDirectories(['file:///a', 'file:///b']);
		service.updateOperations(sessionKey, changesetUri, sampleGitState);
		// The extra root is removed -> single-root again: restores the operations.
		configurationService.setWorkingDirectories(['file:///a']);
		service.updateOperations(sessionKey, changesetUri, sampleGitState);

		assert.deepStrictEqual(dispatched, [sampleOperations, [], sampleOperations]);
	});

	test('single-folder session keeps operations for turn and compare-turns changesets', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const service = createService(stateManager, new TestConfigurationService(['file:///a']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const turnOperations = service.getOperations(sessionKey, buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1'), sampleGitState);
		const compareOperations = service.getOperations(sessionKey, buildCompareTurnsChangesetUri(sessionKey, 'turn-1', 'turn-2'), sampleGitState);

		assert.deepStrictEqual(turnOperations, sampleOperations);
		assert.deepStrictEqual(compareOperations, sampleOperations);
	});

	test('multi-folder session keeps operations for branch and uncommitted changesets', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));

		const branchOperations = service.getOperations(sessionKey, buildBranchChangesetUri(sessionKey), sampleGitState);
		const uncommittedOperations = service.getOperations(sessionKey, buildUncommittedChangesetUri(sessionKey), sampleGitState);

		assert.deepStrictEqual(branchOperations, sampleOperations);
		assert.deepStrictEqual(uncommittedOperations, sampleOperations);
	});

	test('keeps Branch Changes operations present but disabled while a turn is active, except the base branch operations', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		stateManager.createSession({
			resource: sessionKey,
			provider: 'copilot',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionKey), chatTurnStarted('turn-1', 'hi', '2025-01-01T00:00:00.000Z'));
		const service = createService(stateManager);
		const baseBranchOperations: ChangesetOperation[] = [LIST_BASE_BRANCHES_OPERATION_ID, SET_BASE_BRANCH_OPERATION_ID]
			.map(id => ({ id, label: id, scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }));
		disposables.add(service.registerContribution(new OperationsContribution([...sampleOperations, ...baseBranchOperations])));

		const branchOperations = service.getOperations(sessionKey, buildBranchChangesetUri(sessionKey), sampleGitState);

		assert.deepStrictEqual(branchOperations, [{
			...sampleOperations[0],
			status: ChangesetOperationStatus.Disabled,
		}, ...baseBranchOperations]);
	});

	test('advertises Discard Changes on Session Changes and only on the last turn changeset as turns start and complete, with or without Git state', () => {
		const run = (gitState: ISessionGitState | undefined) => {
			const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const sessionKey = 'agent:/session';
			const chat = buildDefaultChatUri(sessionKey);
			stateManager.createSession({
				resource: sessionKey,
				provider: 'copilot',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: chat,
			});
			const startTurn = (turnId: string) => stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'hi', '2025-01-01T00:00:00.000Z'));
			const completeTurn = (turnId: string) => stateManager.dispatchServerAction(chat, chatTurnComplete(turnId, 1));
			const subscriptions = disposables.add(new AgentHostChangesetSubscriptionService());
			const turnUris = ['turn-1', 'turn-2', 'turn-3'].map(turnId => buildTurnChangesetUri(chat, turnId));
			for (const turnUri of turnUris) {
				stateManager.registerChangeset(turnUri);
				subscriptions.addSubscription(chat, turnUri);
			}
			const sessionUri = buildSessionChangesetUri(sessionKey);
			stateManager.registerChangeset(sessionUri);
			subscriptions.addSubscription(sessionKey, sessionUri);
			const service = disposables.add(new AgentHostChangesetOperationService(stateManager, new TestGitStateService(), subscriptions, new TestConfigurationService(['file:///a']), createTestChatOwnershipService(stateManager), disposables.add(new AgentHostFileEditCoordinator()), new NullLogService()));
			// Only the advertising half of the contribution is under test; its handler needs file services.
			const discard = disposables.add(new AgentHostDiscardChangesOperationContribution(stateManager, new (mock<IInstantiationService>())()));
			disposables.add(service.registerContribution({ registerHandlers: () => Disposable.None, getOperations: context => discard.getOperations(context), dispose: () => { } }));
			// Operations of other contributions wait for Git state, even ones that would be offered without it.
			disposables.add(service.registerContribution({ registerHandlers: () => Disposable.None, getOperations: context => context.gitState ? undefined : sampleOperations, dispose: () => { } }));
			// The coordinator refreshes the operations of subscribed changesets whenever a turn starts or completes.
			const refresh = () => {
				service.updateOperations(sessionKey, undefined, gitState);
				const describe = (changesetUri: string) => stateManager.getChangesetState(changesetUri)?.operations?.map(operation => `${operation.id}:${operation.status}`) ?? [];
				return { ...Object.fromEntries(turnUris.map((turnUri, index) => [`turn-${index + 1}`, describe(turnUri)])), session: describe(sessionUri) };
			};

			startTurn('turn-1');
			completeTurn('turn-1');
			startTurn('turn-2');
			completeTurn('turn-2');
			const afterTurn2 = refresh();
			startTurn('turn-3');
			const whileTurn3Runs = refresh();
			completeTurn('turn-3');
			const afterTurn3 = refresh();
			const branch = service.getOperations(sessionKey, buildBranchChangesetUri(chat), gitState).map(operation => operation.id);
			return { afterTurn2, whileTurn3Runs, afterTurn3, branch };
		};

		const lastTurnOnly = {
			afterTurn2: { 'turn-1': [], 'turn-2': ['discard-changes:idle'], 'turn-3': [], session: ['discard-changes:idle'] },
			whileTurn3Runs: { 'turn-1': [], 'turn-2': [], 'turn-3': ['discard-changes:disabled'], session: ['discard-changes:disabled'] },
			afterTurn3: { 'turn-1': [], 'turn-2': [], 'turn-3': ['discard-changes:idle'], session: ['discard-changes:idle'] },
		};
		assert.deepStrictEqual({ withGit: run(sampleGitState), withoutGit: run(undefined) }, {
			withGit: { ...lastTurnOnly, branch: ['discard-changes'] },
			// Other operations still wait for the session's Git state.
			withoutGit: { ...lastTurnOnly, branch: [] },
		});
	});

	for (const workingDirectories of [['file:///a'], ['file:///a', 'file:///b']]) {
		test(`offers only Accept Changes and Discard Changes on the Working Set with ${workingDirectories.length} roots, with or without Git state, and keeps them while a turn runs as far as the provider allows`, () => {
			const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const sessionKey = 'agent:/session';
			const chat = buildDefaultChatUri(sessionKey);
			stateManager.createSession({ resource: sessionKey, provider: 'copilot', title: 'Test', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: chat, workingDirectories });
			const fileEditCoordinator = disposables.add(new AgentHostFileEditCoordinator());
			const service = createService(stateManager, new TestConfigurationService(workingDirectories), undefined, fileEditCoordinator);
			// Only the advertising halves of the contributions are under test; their handlers need more services.
			const accept = disposables.add(new AgentHostAcceptChangesOperationContribution(new (mock<IInstantiationService>())()));
			const discard = disposables.add(new AgentHostDiscardChangesOperationContribution(stateManager, new (mock<IInstantiationService>())()));
			for (const contribution of [accept, discard]) {
				disposables.add(service.registerContribution({ registerHandlers: () => Disposable.None, getOperations: context => contribution.getOperations(context), dispose: () => { } }));
			}
			// Stands in for repository workflows, like pull requests, that don't look at the changeset kind.
			disposables.add(service.registerContribution(new OperationsContribution(sampleOperations)));
			const workingSet = buildWorkingSetChangesetUri(sessionKey);
			const describe = (changeset: string, gitState: ISessionGitState | undefined) => service.getOperations(sessionKey, changeset, gitState).map(operation => `${operation.id}:${operation.status}`);

			const idle = { withGit: describe(workingSet, sampleGitState), withoutGit: describe(workingSet, undefined), session: describe(buildSessionChangesetUri(sessionKey), sampleGitState) };
			stateManager.dispatchServerAction(chat, chatTurnStarted('turn-1', 'hi', new Date(0).toISOString()));
			const whileTurnRuns = { workingSet: describe(workingSet, sampleGitState), session: describe(buildSessionChangesetUri(sessionKey), sampleGitState) };
			// The provider's edit tool calls wait for discards of their files, so its files' changes can be undone too.
			disposables.add(fileEditCoordinator.registerCoordinatedProvider('copilot'));

			assert.deepStrictEqual({ idle, whileTurnRuns, whileCoordinatedTurnRuns: describe(workingSet, sampleGitState) }, {
				idle: {
					withGit: ['accept-changes:idle', 'discard-changes:idle'],
					withoutGit: ['accept-changes:idle', 'discard-changes:idle'],
					session: ['discard-changes:idle', `${testOperationId}:idle`],
				},
				whileTurnRuns: {
					workingSet: ['accept-changes:idle', 'discard-changes:disabled'],
					session: ['discard-changes:disabled', `${testOperationId}:disabled`],
				},
				whileCoordinatedTurnRuns: ['accept-changes:idle', 'discard-changes:idle'],
			});
		});
	}

	test('offers pull request workflows on every folder scope Branch and Uncommitted changeset and keeps merge with the default chat', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const defaultFolder = 'file:///default';
		const peerFolder = 'file:///peer';
		stateManager.createSession({
			resource: sessionKey,
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: [defaultFolder],
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		const sameScopePeer = buildChatUri(sessionKey, 'same-scope-peer');
		const otherScopePeer = buildChatUri(sessionKey, 'other-scope-peer');
		stateManager.addChat(sessionKey, sameScopePeer, creationTimeChatStorageResource(sessionKey, sameScopePeer, buildDefaultChatUri(sessionKey)), { workingDirectories: [defaultFolder] });
		stateManager.addChat(sessionKey, otherScopePeer, creationTimeChatStorageResource(sessionKey, otherScopePeer, buildDefaultChatUri(sessionKey)), { workingDirectories: [peerFolder] });
		const operations: readonly ChangesetOperation[] = [
			{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: PREPARE_PULL_REQUEST_OPERATION_ID, label: 'Create Pull Request', group: 'pull-request', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, label: 'Merge Changes', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		];
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new OperationsContribution(operations)));
		const defaultBranch = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([defaultFolder])));
		const defaultUncommitted = buildUncommittedChangesetUri(buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([defaultFolder])));
		const sessionChanges = buildSessionChangesetUri(sessionKey);
		const defaultTurn = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		const defaultCompare = buildCompareTurnsChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1', 'turn-2');
		const otherScopeBranch = buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([peerFolder])));

		assert.deepStrictEqual({
			defaultBranch: service.getOperations(sessionKey, defaultBranch, sampleGitState).map(operation => operation.id),
			defaultUncommitted: service.getOperations(sessionKey, defaultUncommitted, sampleGitState).map(operation => operation.id),
			sessionChanges: service.getOperations(sessionKey, sessionChanges, sampleGitState).map(operation => operation.id),
			defaultTurn: service.getOperations(sessionKey, defaultTurn, sampleGitState).map(operation => operation.id),
			defaultCompare: service.getOperations(sessionKey, defaultCompare, sampleGitState).map(operation => operation.id),
			otherScopeBranch: service.getOperations(sessionKey, otherScopeBranch, sampleGitState).map(operation => operation.id),
		}, {
			defaultBranch: [testOperationId, PREPARE_PULL_REQUEST_OPERATION_ID, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID],
			defaultUncommitted: [testOperationId, PREPARE_PULL_REQUEST_OPERATION_ID],
			sessionChanges: [testOperationId, PREPARE_PULL_REQUEST_OPERATION_ID, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID],
			defaultTurn: [testOperationId],
			defaultCompare: [testOperationId],
			otherScopeBranch: [testOperationId, PREPARE_PULL_REQUEST_OPERATION_ID],
		});
	});

	test('a folder of the session on its own whose Git state is not read yet gets no operations that need Git state, not the first folder\'s', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/project';
		const api = 'file:///api';
		stateManager.createSession({ resource: sessionKey, provider: 'agent', title: 'Project', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(sessionKey), workingDirectories: ['file:///app', api] });
		stateManager.setSessionMeta(sessionKey, withSessionGitState(undefined, sampleGitState));
		const service = createService(stateManager);
		const contribution = new RecordingOperationsContribution(sampleOperations);
		disposables.add(service.registerContribution(contribution));

		const operations = service.getOperations(sessionKey, buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([api]))), sampleGitState);

		assert.deepStrictEqual({ operations, contexts: contribution.contexts.length }, { operations: [], contexts: 0 });
	});

	test('keeps merge with the default chat\'s own folders, not a single folder of a session of several folders', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const primaryFolder = 'file:///app';
		const otherFolder = 'file:///api';
		stateManager.createSession({
			resource: sessionKey,
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: [primaryFolder, otherFolder],
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		// The primary folder on its own reads the session's Git state; another folder, and a repository found inside one, its own
		const nestedRepository = 'file:///app/docs';
		let meta = withFolderScopeGitState(withSessionGitState(stateManager.getSessionState(sessionKey)?._meta, sampleGitState), getWorkingDirectoryScopeId([otherFolder]), sampleGitState, [otherFolder]);
		meta = withFolderScopeGitState(meta, getWorkingDirectoryScopeId([nestedRepository]), sampleGitState, [nestedRepository]);
		stateManager.setSessionMeta(sessionKey, withSessionRepositories(meta, { [getWorkingDirectoryKey(primaryFolder)]: [{ root: primaryFolder, kind: 'folder' }, { root: nestedRepository, kind: 'nested' }] }));
		const operations: readonly ChangesetOperation[] = [
			{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
			{ id: AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, label: 'Merge Changes', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle },
		];
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new OperationsContribution(operations)));
		const branchOf = (folders: readonly string[]) => service.getOperations(sessionKey, buildBranchChangesetUri(buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId(folders))), sampleGitState).map(operation => operation.id);

		assert.deepStrictEqual({
			defaultChat: branchOf([primaryFolder, otherFolder]),
			primaryFolder: branchOf([primaryFolder]),
			otherFolder: branchOf([otherFolder]),
			nestedRepository: branchOf([nestedRepository]),
		}, {
			defaultChat: [testOperationId, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID],
			primaryFolder: [testOperationId],
			otherFolder: [testOperationId],
			nestedRepository: [testOperationId],
		});
	});

	test('joins duplicate in-flight invocations for the same changeset operation', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		const service = createService(stateManager);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const params = { channel: changesetUri, operationId: testOperationId };
		const first = service.invokeChangesetOperation(params);
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Running);
		const second = service.invokeChangesetOperation(params);
		handler.complete({ message: { markdown: 'Committed' } });

		const [firstResult, secondResult] = await Promise.all([first, second]);

		assert.deepStrictEqual({ calls: handler.calls, firstResult, secondResult }, {
			calls: 1,
			firstResult: { message: { markdown: 'Committed' } },
			secondResult: { message: { markdown: 'Committed' } },
		});
	});

	test('refreshes the Git state of the owner after an operation fails', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});
		const gitStateService = new TestGitStateService();
		const service = createService(stateManager, undefined, gitStateService);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		const refreshesWhileRunning = gitStateService.refreshes.length;
		handler.fail(new Error('Failed to commit changes'));
		await assert.rejects(invocation, /Failed to commit changes/);

		assert.deepStrictEqual({ refreshesWhileRunning, refreshes: gitStateService.refreshes }, { refreshesWhileRunning: 0, refreshes: [sessionKey] });
	});

	test('a failing Git state refresh after an operation fails does not replace the operation error', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changesetUri = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const refreshed = new DeferredPromise<void>();
		const gitStateService = new class extends TestGitStateService {
			override async refreshSessionGitState(): Promise<void> {
				refreshed.complete();
				throw new Error('Git state refresh failed');
			}
		}();
		const service = createService(stateManager, undefined, gitStateService);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		handler.fail(new Error('Failed to commit changes'));

		await assert.rejects(invocation, /Failed to commit changes/);
		await refreshed.p;
	});

	test('serializes identical operations from different credential sources without sharing results', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const a: IAgentHostCredentialSource = { getCredential: () => undefined };
		const b: IAgentHostCredentialSource = { getCredential: () => undefined };
		const sources: (IAgentHostCredentialSource | undefined)[] = [];
		const pending: DeferredPromise<InvokeChangesetOperationResult>[] = [];
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new TestContribution({
			changesGitState: false,
			invoke: (_params, _token, source) => {
				sources.push(source);
				const result = new DeferredPromise<InvokeChangesetOperationResult>();
				pending.push(result);
				return result.p;
			},
		})));
		const params = { channel: changeset, operationId: testOperationId };
		const first = service.invokeChangesetOperation(params, a);
		const duplicate = service.invokeChangesetOperation(params, a);
		const second = service.invokeChangesetOperation(params, b);
		pending[0].complete({ message: { markdown: 'a' } });
		await first;
		pending[1].complete({ message: { markdown: 'b' } });
		assert.deepStrictEqual({ sources, results: await Promise.all([first, duplicate, second]) }, {
			sources: [a, b],
			results: [{ message: { markdown: 'a' } }, { message: { markdown: 'a' } }, { message: { markdown: 'b' } }],
		});
	});

	test('captures a queued operation credential before another operation completes', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		let token = 'admitted-token';
		const source: IAgentHostCredentialSource = { getCredential: request => ({ resource: request.resource, token, revision: 1, expiresAt: undefined }) };
		const pending: DeferredPromise<InvokeChangesetOperationResult>[] = [];
		const tokens: (string | undefined)[] = [];
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new TestContribution({
			changesGitState: false,
			captureCredentialSource: (_params, source) => source ? captureCredentialSource(source, [{ resource: 'repo', scopes_supported: ['repo'], required: false }]) : undefined,
			invoke: (_params, _token, source) => {
				tokens.push(source?.getCredential({ resource: 'repo', scopes: ['repo'] })?.token);
				const result = new DeferredPromise<InvokeChangesetOperationResult>();
				pending.push(result);
				return result.p;
			},
		})));
		const first = service.invokeChangesetOperation({ channel: changeset, operationId: testOperationId, _meta: { request: 1 } }, source);
		const second = service.invokeChangesetOperation({ channel: changeset, operationId: testOperationId, _meta: { request: 2 } }, source);
		token = 'rotated-token';
		pending[0].complete({});
		await first;
		pending[1].complete({});
		await second;
		assert.deepStrictEqual(tokens, ['admitted-token', 'admitted-token']);
	});

	test('credential rotation separates identical operations while retries still join their admitted revision', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const resource = 'https://api.github.com/repos';
		const scope = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }));
		await scope.authenticate({ resource, token: 'broad', scopes: ['repo', 'extra'] }, [resource]);
		const pending: DeferredPromise<InvokeChangesetOperationResult>[] = [];
		const tokens: (string | undefined)[] = [];
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new TestContribution({
			changesGitState: false,
			captureCredentialSource: (_params, source) => source ? captureCredentialSource(source, [{ resource, scopes_supported: ['repo'] }]) : undefined,
			invoke: (_params, _token, source) => {
				tokens.push(source?.getCredential({ resource })?.token);
				const result = new DeferredPromise<InvokeChangesetOperationResult>();
				pending.push(result);
				return result.p;
			},
		})));
		const params = { channel: changeset, operationId: testOperationId };
		const first = service.invokeChangesetOperation(params, scope);
		const firstRetry = service.invokeChangesetOperation(params, scope);
		await scope.authenticate({ resource, token: 'narrow', scopes: ['repo'] }, [resource]);
		const second = service.invokeChangesetOperation(params, scope);
		const secondRetry = service.invokeChangesetOperation(params, scope);
		const beforeCompletion = [...tokens];
		pending[0].complete({ message: { markdown: 'first revision' } });
		await first;
		if (pending[1]) {
			pending[1].complete({ message: { markdown: 'second revision' } });
		}
		assert.deepStrictEqual({
			beforeCompletion,
			tokens,
			results: await Promise.all([first, firstRetry, second, secondRetry]),
		}, {
			beforeCompletion: ['broad'], tokens: ['broad', 'narrow'],
			results: [
				{ message: { markdown: 'first revision' } }, { message: { markdown: 'first revision' } },
				{ message: { markdown: 'second revision' } }, { message: { markdown: 'second revision' } },
			],
		});
	});

	test('a disconnected sponsor cannot join an identical already-admitted operation', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const changeset = buildUncommittedChangesetUri('agent:/session');
		stateManager.registerChangeset(changeset);
		stateManager.dispatchServerAction(changeset, { type: ActionType.ChangesetOperationsChanged, operations: [...sampleOperations] });
		const resource = 'https://api.github.com/repos';
		const scope = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }));
		await scope.authenticate({ resource, token: 'admitted' }, [resource]);
		const pending = new DeferredPromise<InvokeChangesetOperationResult>();
		let calls = 0;
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new TestContribution({
			changesGitState: false,
			captureCredentialSource: (_params, source) => source ? captureCredentialSource(source, [{ resource }]) : undefined,
			invoke: () => { calls++; return pending.p; },
		})));
		const params = { channel: changeset, operationId: testOperationId };
		const first = service.invokeChangesetOperation(params, scope);
		scope.dispose();
		pending.complete({});
		await assert.rejects(service.invokeChangesetOperation(params, scope), { code: AhpErrorCodes.AuthRequired });
		await first;
		assert.strictEqual(calls, 1);
	});

	test('serializes in-flight invocations with different metadata', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Checkout', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		const pending: DeferredPromise<InvokeChangesetOperationResult>[] = [];
		const metadata: (Record<string, unknown> | undefined)[] = [];
		const handler: IChangesetOperationHandler = {
			changesGitState: false,
			invoke: params => {
				metadata.push(params._meta);
				const result = new DeferredPromise<InvokeChangesetOperationResult>();
				pending.push(result);
				return result.p;
			},
		};
		const service = createService(stateManager);
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const first = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId, _meta: { treeish: 'main' } });
		const second = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId, _meta: { treeish: 'featureA' } });
		const metadataWhileFirstRunning = [...metadata];
		pending[0].complete({});
		await first;
		const metadataAfterFirstCompleted = [...metadata];
		pending[1].complete({});
		await second;

		assert.deepStrictEqual({
			metadataWhileFirstRunning,
			metadataAfterFirstCompleted,
			metadata,
		}, {
			metadataWhileFirstRunning: [{ treeish: 'main' }],
			metadataAfterFirstCompleted: [{ treeish: 'main' }, { treeish: 'featureA' }],
			metadata: [{ treeish: 'main' }, { treeish: 'featureA' }],
		});
	});

	test('publishes running and idle state around a successful changeset operation', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		const service = createService(stateManager);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Running);
		handler.complete({ message: { markdown: 'Committed' } });
		await invocation;
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Idle);
	});

	test('rejects invocation of a disabled changeset operation without calling the handler', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Disabled }],
		});

		const service = createService(stateManager);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const error = await service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId }).then(undefined, error => error);

		assert.match(error.message, /is disabled/);
		assert.strictEqual(handler.calls, 0);
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Disabled);
	});

	test('rejects invocation while a turn is active even if the advertised status is idle', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		const summary: SessionSummary & { readonly defaultChat: string } = {
			resource: sessionKey,
			provider: 'copilot',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			defaultChat: buildDefaultChatUri(sessionKey),
		};
		stateManager.createSession(summary);
		stateManager.registerChangeset(changesetUri);
		// Advertise the operation as Idle (e.g. a previous operation finished and
		// a ChangesetOperationStatusChanged reset the status) ...
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});
		// ... while a chat turn is still streaming on the session.
		stateManager.dispatchServerAction(buildDefaultChatUri(sessionKey), chatTurnStarted('turn-1', 'hi', '2025-01-01T00:00:00.000Z'));

		const service = createService(stateManager);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const error = await service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId }).then(undefined, error => error);

		assert.match(error.message, /disabled while a turn is active/);
		assert.strictEqual(handler.calls, 0);
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Idle);
	});

	test('rejects invocation of a stale turn operation once the session is multi-root', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		// A stale operation advertised while the session was single-root.
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Sync', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		// The session is now multi-root, so the invocation must be re-suppressed
		// regardless of the stale advertised operation.
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const error = await service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId }).then(undefined, error => error);

		assert.match(error.message, /multi-root session/);
		assert.strictEqual(error.code, JsonRpcErrorCodes.InvalidParams);
		assert.strictEqual(handler.calls, 0);
	});

	test('allows invocation of a turn operation in a single-root session', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildTurnChangesetUri(buildDefaultChatUri(sessionKey), 'turn-1');
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Sync', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		const service = createService(stateManager, new TestConfigurationService(['file:///a']));
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		handler.complete({ message: { markdown: 'Synced' } });
		const result = await invocation;

		assert.deepStrictEqual({ calls: handler.calls, result }, { calls: 1, result: { message: { markdown: 'Synced' } } });
	});

	test('allows invocation of an uncommitted operation while multi-root (only turn/compare are suppressed)', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		// Multi-root: the invoke-time suppression targets only turn/compare, so an
		// uncommitted (or branch/session) operation must still be invocable.
		const service = createService(stateManager, new TestConfigurationService(['file:///a', 'file:///b']));
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		handler.complete({ message: { markdown: 'Committed' } });
		const result = await invocation;

		assert.deepStrictEqual({ calls: handler.calls, result }, { calls: 1, result: { message: { markdown: 'Committed' } } });
	});

	test('publishes running and error state when a changeset operation fails', async () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionKey = 'agent:/session';
		const changesetUri = buildUncommittedChangesetUri(sessionKey);
		stateManager.registerChangeset(changesetUri);
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetOperationsChanged,
			operations: [{ id: testOperationId, label: 'Commit', scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle }],
		});

		const service = createService(stateManager);
		const handler = new TestHandler();
		disposables.add(service.registerContribution(new TestContribution(handler)));

		const invocation = service.invokeChangesetOperation({ channel: changesetUri, operationId: testOperationId });
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Running);
		const failure = invocation.then(undefined, error => error);
		handler.fail(new Error('Boom'));
		const error = await failure;
		assert.match(error.message, /Boom/);
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].status, ChangesetOperationStatus.Error);
		assert.strictEqual(stateManager.getChangesetState(changesetUri)?.operations?.[0].error?.message, 'Boom');
	});
});
