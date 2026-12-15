/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { readChatUsage } from '../../common/meta/agentUsageMeta.js';
import { withModelResponsesCapabilityMeta } from '../../common/meta/agentModelResponsesMeta.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { DeferredPromise, SequencerByKey, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { observableValue, type IReader } from '../../../../base/common/observable.js';
import { resolve } from '../../../../base/common/path.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { AgentApprovalRequirement, AgentModelSourceUnavailableError, AgentPermissionKind, AgentSession, AgentSignal, IAgent, resolveAgentHostInstructions, resolveSubagentChatParent, SubagentChatSignal, type IAgentChatContext, type IAgentPermissionResponseContext, type IAgentToolPendingConfirmationSignal, type IAgentTurnModelRequest, type IAgentTurnModelResolution } from '../../common/agent.js';
import { getTelemetryChatSessionId } from '../../common/agentTelemetryCorrelation.js';
import { buildDefaultChangesetCatalog } from '../../common/changesetUri.js';
import { readToolCallMeta } from '../../common/meta/agentToolCallMeta.js';
import { readCodexSessionModel, withCodexSessionModel } from '../../common/meta/codexSessionModel.js';
import { toAgentMergeMessageMeta } from '../../common/meta/agentMergeMessageMeta.js';
import { toAgentMessageDelegationMeta } from '../../common/meta/agentMessageDelegationMeta.js';
import { withEphemeralSessionMeta } from '../../common/meta/agentEphemeralSessionMeta.js';
import { IAgentHostChatRowStore, IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../../common/agentHostSessionStateStore.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { pathRule, permissionGrantOptionId, PermissionGrantScope } from '../../common/permissionRules.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { RootConfigChangedAction } from '../../common/state/protocol/actions.js';
import { chatToolCallComplete, chatToolCallReady, chatToolCallStart, chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { ChatStateSubscription } from '../../common/state/agentSubscription.js';
import { ChangesSummary, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, ChatOriginKind, ConfirmationOptionKind, type CustomizationEnablement, CustomizationEnablementKind, CustomizationType, McpAuthRequiredReason, McpServerStatus, SessionInputRequestKind } from '../../common/state/protocol/state.js';
import { ActionType, ActionEnvelope, AuthRequiredReason, type ChatAction, type ChatInputCompletedAction, type ChatToolCallReadyAction, type INotification, type ProgressParams, type SessionAction, type StateAction } from '../../common/state/sessionActions.js';
import { subagentChatUri } from '../../common/agentHostChatMinting.js';
import { buildSubagentChatUri, buildChatUri, buildDefaultChatUri, AGENT_UTILITY_MODEL_META_KEY, ChatInteractivity, createErrorResponsePart, CustomizationLoadStatus, MessageAttachmentKind, MessageKind, withSessionGitState, type MessageAttachment, PendingMessageKind, readUsageInfoMeta, ResponsePartKind, ROOT_STATE_URI, SessionLifecycle, SessionStatus, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, TurnState, customizationId, type ChatInputRequest, type ClientPluginCustomization, type Customization, type ISessionGitHubState, type McpServerCustomization, type PluginCustomization, type ToolCallResult, type Turn } from '../../common/state/sessionState.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { TestExperimentTriggerTelemetryService } from '../../../telemetry/test/common/experimentTriggerTestUtils.js';
import { AgentHostOverlapProviderPreparationSettingId } from '../../common/agentService.js';
import { CopilotCliVSCodeAssignmentContextKey } from '../../common/copilotCliConfig.js';
import { AgentHostGlobalAutoApproveEnabledConfigKey, AgentHostMarkdownPlanRichLinksEnabledConfigKey, AgentHostOverlapProviderPreparationConfigKey, AgentHostTelemetryLevelConfigKey, AgentHostWorkspaceSnapshotEnabledConfigKey, platformSessionSchema, telemetryLevelToAgentHostConfigValue } from '../../common/agentHostSchema.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostTelemetryService } from '../../node/agentHostTelemetryService.js';
import { AgentHostManagedSettingsService, IAgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind } from '../../common/agentHostTelemetry.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../common/agentHostCheckpointService.js';
import { IAgentHostChatContributions } from '../../common/agentHostChatContributionsService.js';
import { IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
import { IAgentHostChangesetService, StaticChangesetKind } from '../../common/agentHostChangesetService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { AgentSideEffects, IAgentSideEffectsOptions } from '../../node/agentSideEffects.js';
import { AgentHostLocalTurns, IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { AgentHostChatContributions } from '../../node/agentHostChatContributionsService.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { createTestAgentHostProviderService } from './testAgentHostProviderService.js';
import { AgentHostSessionTitleController, IAgentHostSessionTitleController, type AutomaticTitleGenerationStrategy } from '../../node/agentHostSessionTitleController.js';
import { registerBuiltInChatContributions } from '../../node/chatContributions/builtInChatContributions.js';
import { IAgentServiceNextActionPrediction } from '../../node/agentServiceNextActionPrediction.js';
import { IAgentHostPullRequestAutopilotService } from '../../node/agentHostPullRequestAutopilot.js';
import { nullPullRequestAutopilotService } from './pullRequestAutopilotTestUtils.js';
import { AgentHostChatInputService, IAgentHostChatInputService } from '../../node/agentHostChatInputService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import type { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { AhpErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { AgentHostSubscriptionService } from '../../node/agentHostSubscriptionService.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { AgentSessionRegistry, IAgentSessionRegistry } from '../../node/agentSessionRegistry.js';
import { AdditionalWorktreeLifecycleService, IAdditionalWorktreeLifecycleService } from '../../node/chatContributions/additionalWorktreeLifecycle/additionalWorktreeLifecycleService.js';
import { ISessionWorkspaceConversionService } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionService.js';
import { IAgentHostScheduledChatMoves } from '../../node/chatContributions/scheduledChatMoves/scheduledChatMovesService.js';
import { IAgentHostResumeAfterRestart } from '../../node/chatContributions/resumeAfterRestart/resumeAfterRestartService.js';
import { IAgentHostArchivedChatWorkspaceService } from '../../node/chatContributions/chatArchive/archivedChatWorkspaceService.js';
import { AgentHostTelemetryReporter, IAgentHostTelemetryReporter, type IAgentHostAskQuestionsToolInvokedEvent, type IAgentHostTurnCompletedEvent } from '../../node/agentHostTelemetryReporter.js';
import { IAgentHostSessionPromptService } from '../../node/agentHostSessionPromptService.js';
import { AgentHostToolCallTracker, IAgentHostToolCallTracker } from '../../node/agentHostToolCallTracker.js';
import { FolderIsolationService, IFolderIsolationService, type IFolderIsolationHost } from '../../node/chatContributions/folderIsolation/folderIsolation.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from '../../node/agentHostTurnTracker.js';
import { AgentHostTurnService, IAgentHostTurnService } from '../../node/agentHostTurnService.js';
import { AgentHostLocalCommands, IAgentHostLocalCommands } from '../../node/localCommands/localChatCommand.js';
import { IAgentHostTerminalManager } from '../../node/agentHostTerminalManager.js';
import { SessionDatabase } from '../../node/sessionDatabase.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostArtifactEventService, IAgentHostArtifactEventService } from '../../node/artifactIntegrations/agentHostArtifactRuntime.js';
import { AgentHostArtifactIntegrationDirectory, IAgentHostArtifactIntegrationDirectory } from '../../node/artifactIntegrations/agentHostArtifactIntegrationDirectory.js';
import { ArtifactIntegrationRegistry } from '../../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { withChatSurfaceMeta } from '../../common/meta/agentChatSurfaceMeta.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import { withHumanChatInputResponse } from '../../common/meta/agentChatInputResponseMeta.js';
import { AgentHostCustomizationEnablementService, IAgentHostCustomizationEnablementService } from '../../node/agentHostCustomizationEnablementService.js';
import { AgentHostStorageService } from '../../node/agentHostStorageService.js';
import { applyMcpServerEnablement } from '../../node/shared/mcpCustomizationController.js';
import { getSdkMcpServerEnablement, resolveCustomizationEnablement, targetForMcpServer } from '../../node/shared/customizationEnablementGate.js';
import { customChatTitleMetadataKey, customChatTitleSourceMetadataKey, SESSION_CUSTOM_TITLE_KEY, SESSION_CUSTOM_TITLE_SOURCE_KEY } from '../../node/shared/persistSessionMetadata.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../node/shared/worktreeIsolation.js';
import { createNoopGitService, createNullSessionDataService, createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';
import { createLegacyChatMetadataPersistence, createTestSessionStateStore, createTestChatRows, createTestWorktreeCleanupService } from './chatMetadataTestHelpers.js';
import { IAgentHostWorktreeCleanupService } from '../../node/agentHostWorktreeCleanupService.js';
import { MockAgent } from './mockAgent.js';
import { TestAgentHostTerminalManager } from './testAgentHostTerminalManager.js';
import { createTestAgentService, getTestAgentStateManager, getTestSessionStateStore, registerTestAgentProvider, nullNextActionPrediction } from './agentServiceTestUtils.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { CapturingTelemetryService } from '../common/capturingTelemetryService.js';

// ---- Tests ------------------------------------------------------------------

/** Spy `IAgentHostChangesetService` used to assert AgentSideEffects forwarding. */
class FakeChangesetService implements IAgentHostChangesetService {
	declare readonly _serviceBrand: undefined;

	readonly toolCallEdits: { session: string; turnId: string }[] = [];
	readonly turnCompletes: { session: string; turnId: string | undefined }[] = [];
	readonly truncates: string[] = [];

	registerStaticChangesets(): void { /* no-op for routing tests */ }
	restoreStaticChangeset(_session: string, _kind: StaticChangesetKind, _diffs: readonly unknown[]): void { /* no-op */ }
	parsePersistedStaticChangesets(): { session?: undefined } { return {}; }
	applyPersistedStaticChangesets(): void { /* no-op */ }
	restorePersistedStaticChangesets(): { session?: undefined } { return {}; }
	persistChangesSummary(session: string, changesSummary: ChangesSummary): void { /* no-op */ }
	isStaticChangesetComputeActive(): boolean { return false; }
	getListMetadataKeys(_sessionUri: string): Record<string, true> | undefined { return undefined; }
	computeListEntryChanges(_sessionUri: string, _metadata: Record<string, string | undefined>): ChangesSummary | undefined { return undefined; }
	refreshChangesetCatalog(session: string): void { /* no-op */ }
	refreshBranchChangeset(): void { /* no-op */ }
	refreshSessionChangeset(): void { /* no-op */ }
	refreshWorkingSetChangeset(): void { }
	onWorkingDirectoryAvailable(): void { /* no-op */ }
	recomputeSubscribedChangesets(): void { /* no-op */ }
	async computeUncommittedChangeset(session: string): Promise<string> { return `${session}/changeset/uncommitted`; }
	async computeTurnChangeset(session: string): Promise<string> { return `${session}/changeset/turn/x`; }
	async computeCompareTurnsChangeset(session: string, originalTurnId: string, modifiedTurnId: string): Promise<string> {
		return `${session}/changeset/compare/${originalTurnId}/${modifiedTurnId}`;
	}

	onToolCallEditsApplied(session: string, turnId: string): void {
		this.toolCallEdits.push({ session, turnId });
	}
	onTurnComplete(session: string, turnId: string | undefined): void {
		this.turnCompletes.push({ session, turnId });
	}
	onSessionTruncated(session: string): void {
		this.truncates.push(session);
	}
	openTrackedTurnDatabase(): undefined { return undefined; }
	openTrackedSessionDatabases() { return { sources: [], otherChatDatabases: [], workingDirectories: undefined, folderScope: undefined, dispose: () => { } }; }
	onFileEditsDiscarded(): void { }
	onFileEditsAccepted(): void { }
	ensureChatChangesSummary(): void { }
	refreshChatChangesSummary(): void { }
}

class NoopGitStateService implements IAgentHostGitStateService {
	declare readonly _serviceBrand: undefined;
	readonly onDidRefreshSessionGitState = Event.None;
	readonly onDidChangeSessionGitHubState = Event.None;

	async refreshSessionGitState(_sessionKey: string): Promise<void> { }
	getMaterializedWorktreeMeta(_sessionKey: string, _branchName: string): undefined { return undefined; }
	async setFolderGitState(): Promise<void> { }
	async resolveSessionBaseBranchRef(_sessionKey: string): Promise<string | undefined> { return undefined; }
	async setSessionGitHubState(_sessionKey: string, _state: ISessionGitHubState): Promise<void> { }
	async recordSessionMerge(_sessionKey: string, _commit: string): Promise<void> { }
	async attachSessionGitHubPullRequest(_sessionKey: string): Promise<void> { }
}

class NoopWorktreeIsolation extends NullAgentHostWorktreeIsolation { }

/** Models a worktree session whose first send creates the worktree, as `resolveOnFirstSend` does. */
class FirstSendWorktreeIsolation extends NullAgentHostWorktreeIsolation {
	private readonly _onDidChangePending = new Emitter<string>();
	override readonly onDidChangeWorkingDirectoryPending = this._onDidChangePending.event;
	private _worktree: URI | undefined;

	override isWorkingDirectoryPending(): boolean {
		return this._worktree === undefined;
	}

	override getResolvedWorktree(): URI | undefined {
		return this._worktree;
	}

	create(sessionId: string, worktree: URI): URI {
		this._worktree = worktree;
		this._onDidChangePending.fire(sessionId);
		return worktree;
	}

	dispose(): void {
		this._onDidChangePending.dispose();
	}
}

function enableWorkspaceSnapshot(stateManager: AgentHostStateManager): void {
	stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [AgentHostWorkspaceSnapshotEnabledConfigKey]: true } });
}

function createNoopCustomizationEnablementService(): IAgentHostCustomizationEnablementService {
	return {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		initializeSession: async () => { },
		adoptMcpServerOwnership: () => { },
		getWorkingDirectoryState: () => ({ kind: 'workspaceless' }),
		resolve: () => ({ kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } }),
		applyClientGlobalEnablement: () => ({ kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } }),
		replaceEnablement: () => ({ kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } }),
		setEnablement: () => ({ kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } }),
		whenIdle: async () => { },
	};
}

let customizationEnablementService = createNoopCustomizationEnablementService();

/** The session state store {@link createTestSideEffects} created for each {@link AgentSideEffects}. */
const testSessionStateStores = new WeakMap<AgentSideEffects, IAgentHostSessionStateStore>();

/**
 * Resolves once the metadata writes `sideEffects` has started so far have landed. Session flags and config values
 * are queued on its session state store, which mirrors them to the session database before its `whenIdle` resolves;
 * titles are written to the session database directly, so `database`'s in-flight writes are awaited as well.
 */
async function whenTestSideEffectsPersisted(sideEffects: AgentSideEffects, database?: SessionDatabase): Promise<void> {
	const sessionStateStore = testSessionStateStores.get(sideEffects);
	if (!sessionStateStore) {
		throw new Error('AgentSideEffects was not created by createTestSideEffects');
	}
	await sessionStateStore.whenIdle(undefined);
	await database?.whenIdle();
}

/**
 * Constructs an {@link AgentSideEffects} with a minimal local instantiation
 * scope that satisfies its {@link IAgentConfigurationService} /
 * {@link ILogService} / {@link IAgentHostChangesetService} dependencies.
 * `gitService` is no longer required by `AgentSideEffects` itself (moved
 * to {@link IAgentHostChangesetService}); it is kept here as a leftover
 * for any future tests that need to override the no-op git service via
 * the changeset fake's underlying implementation.
 */
function createTestSideEffects(
	disposables: DisposableStore,
	stateManager: AgentHostStateManager,
	options: Omit<IAgentSideEffectsOptions, 'localTurns'> & {
		localTurns?: AgentHostLocalTurns;
		gitStateService?: IAgentHostGitStateService;
		initialTitleGenerationStrategy?: AutomaticTitleGenerationStrategy;
		worktreeIsolation?: IAgentHostWorktreeIsolation;
		fileService?: IFileService;
		onDidCreateTurnService?: (turnService: IAgentHostTurnService) => void;
		/** Moves folders for a real {@link FolderIsolationService}, instead of a service that moves none. */
		folderIsolationHost?: IFolderIsolationHost;
		onDidCreateFolderIsolation?: (service: IFolderIsolationService) => void;
		authenticationService?: IAgentHostAuthenticationService;
		logService?: ILogService;
	},
	gitService: IAgentHostGitService = createNoopGitService(),
	telemetryService: ITelemetryService = NullTelemetryService,
	changesets: IAgentHostChangesetService = new FakeChangesetService(),
	terminalManager: IAgentHostTerminalManager = disposables.add(new TestAgentHostTerminalManager()),
	checkpointService: IAgentHostCheckpointService = NULL_CHECKPOINT_SERVICE,
): AgentSideEffects {
	const logService = options.logService ?? new NullLogService();
	const authenticationService = options.authenticationService ?? disposables.add(new AgentHostAuthenticationService(logService));
	const contributionFileService = disposables.add(new FileService(logService));
	const configService = disposables.add(new AgentConfigurationService(stateManager, logService));
	const worktreeIsolation = options.worktreeIsolation ?? new NoopWorktreeIsolation();
	const sessionStateStore = createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), options.sessionDataService);
	const worktreeCleanup = createTestWorktreeCleanupService(disposables, worktreeIsolation);
	const services = new ServiceCollection(
		[IAgentEditAttributionService, new NullAgentEditAttributionService()],
		[IAgentHostAuthenticationService, authenticationService],
		[ILogService, logService],
		[IFolderIsolationService, { _serviceBrand: undefined, request: () => { }, onTurnEnd: () => { }, isMoving: () => false, isRequested: () => false } satisfies IFolderIsolationService],
		[IAgentConfigurationService, configService],
		[IAgentHostChangesetService, changesets],
		[IAgentHostCheckpointService, checkpointService],
		[IAgentHostGitStateService, options.gitStateService ?? new NoopGitStateService()],
		[IAgentHostGitService, gitService],
		[IDiffComputeService, new InProcessDiffComputeService()],
		[IAgentHostStateManager, stateManager],
		[IAgentSessionRegistry, disposables.add(new AgentSessionRegistry(disposables.add(new AgentHostDatabase(':memory:'))))],
		[IFileService, options.fileService ?? contributionFileService],
		[ITelemetryService, telemetryService],
		[IAgentHostTerminalManager, terminalManager],
		[ISessionDataService, options.sessionDataService],
		[IAgentHostWorktreeIsolation, worktreeIsolation],
		[IAgentHostWorktreeCleanupService, worktreeCleanup],
		[IAdditionalWorktreeLifecycleService, new AdditionalWorktreeLifecycleService(sessionStateStore, worktreeCleanup)],
		[IAgentHostClientConnectionService, disposables.add(new AgentHostClientConnectionService())],
		[IAgentHostPeerChatPersistenceService, {
			...createLegacyChatMetadataPersistence(options.sessionDataService),
			_serviceBrand: undefined,
			setRead: async () => { },
			setArchived: async () => { },
		}],
	);
	services.set(IAgentHostArchivedChatWorkspaceService, { _serviceBrand: undefined, setChatWorkspaceAttached: async () => { } } satisfies IAgentHostArchivedChatWorkspaceService);
	services.set(ISessionWorkspaceConversionService, {
		_serviceBrand: undefined,
		supportsChatIsolation: () => false,
		canIsolateChat: () => false,
		requestChatIsolation: () => { },
		restoreChatIsolation: async () => { },
		requestSessionWorkspaceUpdate: () => true,
		isPending: () => false,
		isConversionTurn: () => false,
		onDidChangePending: Event.None,
		cancel: () => { },
		updateSessionWorkspace: async () => { },
	});
	services.set(IAgentHostScheduledChatMoves, { _serviceBrand: undefined, schedule: () => { }, turnEnded: () => { } } satisfies IAgentHostScheduledChatMoves);
	services.set(IAgentHostResumeAfterRestart, { _serviceBrand: undefined, recordWorkingChats: () => { }, willResumeWorkingChats: () => false } satisfies IAgentHostResumeAfterRestart);
	const titleController = disposables.add(new AgentHostSessionTitleController(stateManager, {
		sessionDataService: options.sessionDataService,
		getInitialTitleGenerationStrategy: () => options.initialTitleGenerationStrategy ?? 'deferred',
	}, logService, createTestChatOwnershipService(stateManager)));
	services.set(IAgentHostSessionTitleController, titleController);
	const providerService = createTestAgentHostProviderService(session => options.getAgent(typeof session === 'string' ? session : session.toString()));
	services.set(IAgentHostProviderService, providerService);
	const chatOwnership = createTestChatOwnershipService(stateManager);
	services.set(IAgentHostChatOwnershipService, chatOwnership);
	services.set(IAgentHostPullRequestAutopilotService, nullPullRequestAutopilotService);
	services.set(IAgentHostSessionStateStore, sessionStateStore);
	services.set(IAgentHostManagedSettingsService, disposables.add(new AgentHostManagedSettingsService()));
	services.set(IAgentHostChatInputService, disposables.add(new AgentHostChatInputService(stateManager, providerService, disposables.add(new AgentHostSubscriptionService(chatOwnership)), chatOwnership, authenticationService, sessionStateStore)));
	const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
	const chatContributions: IAgentHostChatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	services.set(IAgentHostChatContributions, chatContributions);
	services.set(IAgentHostArtifactEventService, disposables.add(new AgentHostArtifactEventService()));
	services.set(IAgentHostArtifactIntegrationDirectory, disposables.add(new AgentHostArtifactIntegrationDirectory(disposables.add(new ArtifactIntegrationRegistry()))));
	services.set(IAgentHostSessionPromptService, {
		_serviceBrand: undefined,
		startSessionPrompt: async () => URI.parse('agent-host-session://comparison-judge'),
	});
	const turnService = new AgentHostTurnService(stateManager, chatContributions, instantiationService, createTestChatOwnershipService(stateManager));
	services.set(IAgentHostTurnService, turnService);
	options.onDidCreateTurnService?.(turnService);
	const telemetryReporter = new AgentHostTelemetryReporter(telemetryService);
	services.set(IAgentHostTelemetryReporter, telemetryReporter);
	const turnTracker = disposables.add(instantiationService.createInstance(AgentHostTurnTracker));
	services.set(IAgentHostTurnTracker, turnTracker);
	services.set(IAgentHostToolCallTracker, disposables.add(instantiationService.createInstance(AgentHostToolCallTracker)));
	if (options.folderIsolationHost) {
		const folderIsolation = disposables.add(instantiationService.createInstance(FolderIsolationService, options.folderIsolationHost));
		services.set(IFolderIsolationService, folderIsolation);
		options.onDidCreateFolderIsolation?.(folderIsolation);
	}
	const localTurns = options.localTurns ?? new AgentHostLocalTurns(createTestChatRows(options.sessionDataService, disposables), logService);
	services.set(IAgentHostLocalTurns, localTurns);
	const localCommands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
	services.set(IAgentHostLocalCommands, localCommands);
	services.set(IAgentServiceNextActionPrediction, nullNextActionPrediction);
	disposables.add(registerBuiltInChatContributions(chatContributions));
	const resolvedOptions: IAgentSideEffectsOptions = {
		...options,
		localTurns,
	};
	const sideEffects = disposables.add(instantiationService.createInstance(AgentSideEffects, stateManager, customizationEnablementService, resolvedOptions));
	testSessionStateStores.set(sideEffects, sessionStateStore);
	return sideEffects;
}

/**
 * Provision a session directly on an agent through the exact-chat seam
 * an initializing {@link IAgentChats.createChat} call, mirroring what
 * `AgentService.createSession` does. Used by tests that need a session to
 * exist on the agent backend without going through the orchestrator.
 */
async function createAgentSession(agent: IAgent): Promise<URI> {
	const session = AgentSession.uri(agent.id, generateUuid());
	const defaultChat = URI.parse(buildDefaultChatUri(session));
	await agent.chats.createChat(defaultChat, session);
	return session;
}

suite('AgentSideEffects', () => {

	const disposables = new DisposableStore();
	let fileService: FileService;
	let stateManager: AgentHostStateManager;
	let agent: MockAgent;
	let sideEffects: AgentSideEffects;
	let agentList: ReturnType<typeof observableValue<readonly IAgent[]>>;
	let telemetryService: CapturingTelemetryService;
	let authenticationService: AgentHostAuthenticationService;

	const sessionUri = AgentSession.uri('mock', 'session-1');
	const defaultChatUri = buildDefaultChatUri(sessionUri);

	function setupSession(workingDirectory?: string, meta?: Record<string, unknown>): void {
		stateManager.createSession({
			resource: sessionUri.toString(),
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///test-project', displayName: 'Test Project' },
			workingDirectories: workingDirectory ? [workingDirectory] : undefined,
			_meta: meta,
			defaultChat: buildDefaultChatUri(sessionUri.toString()),
		});
		stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
		stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady, });
	}

	function startTurn(turnId: string, channel = defaultChatUri): void {
		stateManager.dispatchClientAction(channel, chatTurnStarted(turnId, 'hello', '2025-01-01T00:00:00.000Z'),
			{ clientId: 'test', clientSeq: 1 },
		);
	}

	/**
	 * Resolves with the first non-`undefined` value returned by `match`,
	 * re-evaluating it immediately and after every envelope emitted by the
	 * state manager. Used to await the async tool-approval pipeline
	 * (`_handleToolReady` -> `getAutoApproval` -> `realpath`) deterministically
	 * instead of depending on a fixed settle delay.
	 */
	function waitForState<T>(manager: AgentHostStateManager, match: () => T | undefined): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const initial = match();
			if (initial !== undefined) {
				resolve(initial);
				return;
			}
			const store = new DisposableStore();
			const timer = setTimeout(() => {
				store.dispose();
				reject(new Error('waitForState: condition was not met'));
			}, 5000);
			store.add(toDisposable(() => clearTimeout(timer)));
			store.add(manager.onDidEmitEnvelope(() => {
				const value = match();
				if (value !== undefined) {
					store.dispose();
					resolve(value);
				}
			}));
		});
	}

	async function waitForSendMessageCalls(count: number): Promise<void> {
		if (agent.sendMessageCalls.length >= count) {
			return;
		}
		await Event.toPromise(Event.filter(agent.onDidSendMessage, () => agent.sendMessageCalls.length >= count));
	}

	setup(async () => {
		fileService = createInMemoryFileService(disposables, Schemas.inMemory);

		// Seed a file so the handleBrowseDirectory tests can distinguish files from dirs
		const testDir = URI.from({ scheme: Schemas.inMemory, path: '/testDir' });
		await fileService.createFolder(testDir);
		await fileService.writeFile(URI.from({ scheme: Schemas.inMemory, path: '/testDir/file.txt' }), VSBuffer.fromString('hello'));

		agent = new MockAgent();
		disposables.add(toDisposable(() => agent.dispose()));
		stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		agentList = observableValue<readonly IAgent[]>('agents', [agent]);
		telemetryService = new CapturingTelemetryService();
		authenticationService = disposables.add(new AgentHostAuthenticationService(new NullLogService()));
		customizationEnablementService = createNoopCustomizationEnablementService();
		sideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			authenticationService,
		}, undefined, disposables.add(new AgentHostTelemetryService(telemetryService)));

		// Mimic the orchestrator's spawn channel: in production AgentService adds
		// a subagent's chat to the catalog (via _onChatSpawned) before
		// AgentSideEffects starts its turn. Registered here (ahead of each test's
		// registerProgressListener) so the subagent chat exists first. addChat is
		// idempotent, matching the real spawn-channel/side-effects overlap.
		disposables.add(agent.onDidChatProgress(signal => {
			const spawn = SubagentChatSignal.toSpawnEvent(signal, chat => { const owner = stateManager.getChatOwner(chat); return owner === undefined ? undefined : { owner, format: 'shaped' }; });
			if (spawn) {
				stateManager.addChat(spawn.session.toString(), spawn.chat.toString(), creationTimeChatStorageResource(spawn.session.toString(), spawn.chat.toString(), buildDefaultChatUri(spawn.session.toString())), {
					title: spawn.title,
					origin: spawn.parent ? { kind: ChatOriginKind.Tool, chat: spawn.parent.chat.toString(), toolCallId: spawn.parent.toolCallId } : undefined,
				});
			}
		}));
	});

	teardown(() => {
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('publishes changing protected resources without requiring a model or authentication-notification change', () => {
		const resources = observableValue<{ resource: string }[]>('protectedResources', []);
		const reactiveAgent = disposables.add(new class extends MockAgent {
			override getProtectedResources(reader?: IReader) {
				return resources.read(reader);
			}
		}());
		agentList.set([reactiveAgent], undefined);
		const published = [];
		for (const value of [[{ resource: 'https://resource.example' }], []]) {
			resources.set(value, undefined);
			published.push(stateManager.rootState.agents[0].protectedResources);
		}
		assert.deepStrictEqual(published, [[{ resource: 'https://resource.example' }], undefined]);
	});

	// ---- handleAction: session/turnStarted ------------------------------

	test('forwards an unavailable sponsor to a cold principal-bound resumed turn', () => {
		setupSession();
		const principal = { apiOrigin: 'https://api.github.com', userId: '42' };
		authenticationService.restoreSessionCredentialPrincipal(sessionUri.toString(), principal);
		startTurn('turn-1');
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatError,
			turnId: 'turn-1',
			duration: 100,
			part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
		});
		const resumedTurn = stateManager.getChatState(defaultChatUri)?.turns.at(-1);
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnResume, turnId: 'turn-1' });
		let credentials: IAgentHostCredentialSource | undefined;
		agent.chats.resumeTurn = async (_chat, _turnId, context) => { credentials = URI.isUri(context) ? undefined : context.credentials; };
		sideEffects.handleAction(defaultChatUri, { type: ActionType.ChatTurnResume, turnId: 'turn-1' }, 'client-1', AgentHostClientType.EditorWindow, resumedTurn);
		assert.throws(() => credentials?.getCredential({ resource: principal.apiOrigin }), error => error instanceof ProtocolError && error.code === AhpErrorCodes.AuthRequired);
	});

	test('forwards unavailable credentials to cold principal-bound model and agent selection', async () => {
		setupSession();
		const principal = { apiOrigin: 'https://api.github.com', userId: '42' };
		authenticationService.restoreSessionCredentialPrincipal(sessionUri.toString(), principal);
		const forwarded: (IAgentHostCredentialSource | undefined)[] = [];
		agent.chats.changeModel = async (_chat, _model, context) => { forwarded.push(URI.isUri(context) ? undefined : context.credentials); };
		agent.chats.changeAgent = async (_chat, _agent, context) => { forwarded.push(URI.isUri(context) ? undefined : context.credentials); };
		disposables.add(sideEffects.registerProgressListener(agent));
		const action: ChatAction = {
			type: ActionType.ChatTurnStarted,
			turnId: 'turn-1',
			startedAt: '2025-01-01T00:00:00.000Z',
			message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'model-a' } },
		};
		stateManager.dispatchServerAction(defaultChatUri, action);
		sideEffects.handleAction(defaultChatUri, action);
		await waitForSendMessageCalls(1);
		assert.deepStrictEqual(forwarded.map(source => {
			try {
				source?.getCredential({ resource: principal.apiOrigin });
				return false;
			} catch (error) {
				return error instanceof ProtocolError && error.code === AhpErrorCodes.AuthRequired;
			}
		}), [true, true]);
	});

	test('tracks a resumed turn as a new provider execution', () => {
		setupSession();
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatError,
			turnId: 'turn-1',
			duration: 100,
			part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
		});
		const resumedTurn = stateManager.getChatState(defaultChatUri)?.turns.at(-1);
		assert.ok(resumedTurn);
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnResume, turnId: 'turn-1' });
		agent.chats.resumeTurn = async () => { };
		const startedProviders: string[] = [];
		disposables.add(sideEffects.onDidStartTurn(provider => startedProviders.push(provider)));

		sideEffects.handleAction(
			defaultChatUri,
			{ type: ActionType.ChatTurnResume, turnId: 'turn-1' },
			'client-1',
			AgentHostClientType.EditorWindow,
			resumedTurn,
		);

		assert.deepStrictEqual(startedProviders, ['mock']);
	});

	test('reports only the resumed attempt usage to turn telemetry', () => {
		setupSession();
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatUsage,
			turnId: 'turn-1',
			usage: {
				_meta: {
					copilotUsage: { totalNanoAiu: 2 },
					directCopilotUsage: { totalNanoAiu: 1 },
					directTurnTokenTotals: [{ model: 'model-1', inputTokens: 10, cachedTokens: 2, outputTokens: 3 }],
				},
			},
		});
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatError,
			turnId: 'turn-1',
			duration: 100,
			part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
		});
		const resumedTurn = stateManager.getChatState(defaultChatUri)?.turns.at(-1);
		assert.ok(resumedTurn);
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnResume, turnId: 'turn-1' });
		agent.chats.resumeTurn = async () => { };

		sideEffects.handleAction(
			defaultChatUri,
			{ type: ActionType.ChatTurnResume, turnId: 'turn-1' },
			'client-1',
			AgentHostClientType.EditorWindow,
			resumedTurn,
		);
		disposables.add(sideEffects.registerProgressListener(agent));
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: {
				type: ActionType.ChatUsage,
				turnId: 'turn-1',
				usage: {
					_meta: {
						copilotUsage: { totalNanoAiu: 4 },
						directCopilotUsage: { totalNanoAiu: 3 },
						directTurnTokenTotals: [{ model: 'model-1', inputTokens: 20, cachedTokens: 4, outputTokens: 6 }],
					},
				},
			},
		});
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: chatTurnComplete('turn-1', 50),
		});

		const completedEvent = telemetryService.events.find(event => event.eventName === 'agentHost.turnCompleted');
		const completedEventData = completedEvent?.data as Record<string, unknown> | undefined;
		const persistedUsage = readUsageInfoMeta(stateManager.getChatState(defaultChatUri)?.turns.at(-1)?.usage);
		assert.deepStrictEqual({
			billedNanoAiu: completedEventData?.billedNanoAiu,
			directBilledNanoAiu: completedEventData?.directBilledNanoAiu,
			directPromptTokenCount: completedEventData?.directPromptTokenCount,
			directPromptCacheTokenCount: completedEventData?.directPromptCacheTokenCount,
			directCompletionTokenCount: completedEventData?.directCompletionTokenCount,
			persistedNanoAiu: persistedUsage.copilotUsage?.totalNanoAiu,
			persistedDirectNanoAiu: persistedUsage.directCopilotUsage?.totalNanoAiu,
			persistedDirectTurnTokenTotals: persistedUsage.directTurnTokenTotals,
		}, {
			billedNanoAiu: 4,
			directBilledNanoAiu: 3,
			directPromptTokenCount: 20,
			directPromptCacheTokenCount: 4,
			directCompletionTokenCount: 6,
			persistedNanoAiu: 6,
			persistedDirectNanoAiu: 4,
			persistedDirectTurnTokenTotals: [{ model: 'model-1', inputTokens: 30, cachedTokens: 6, outputTokens: 9 }],
		});
	});

	test('runs the turn-start checkpoint alongside model selection and sends only once it settles', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		const capture = new DeferredPromise<void>();
		const order: string[] = [];
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async () => {
				order.push('checkpoint:start');
				await capture.p;
				order.push('checkpoint:end');
			},
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));
		agent.chats.changeAgent = async () => { order.push('changeAgent'); };

		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await timeout(0);

		// Model selection must have run while the capture was still outstanding,
		// and the message must not have been sent yet.
		const whileCapturing = { order: [...order], sends: agent.sendMessageCalls.length };
		capture.complete();
		await waitForSendMessageCalls(1);

		assert.deepStrictEqual({ whileCapturing, afterCapture: order }, {
			whileCapturing: { order: ['checkpoint:start', 'changeAgent'], sends: 0 },
			afterCapture: ['checkpoint:start', 'changeAgent', 'checkpoint:end'],
		});
	});

	for (const outcome of ['resolve', 'reject'] as const) {
		test(`hands the pending turn-start checkpoint to an opted-in provider (${outcome})`, async () => {
			const workingDirectory = URI.file('/wd');
			setupSession(workingDirectory.toString());
			Object.assign(agent.chats, { awaitsTurnStartCheckpoint: true });
			const capture = new DeferredPromise<void>();
			const captureError = new Error('checkpoint failed');
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: () => capture.p,
			});
			disposables.add(localSideEffects.registerProgressListener(agent));

			const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForSendMessageCalls(1);

			const context = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			const pending = context instanceof URI ? undefined : context?.turnStartCheckpoint;
			let settled = false;
			const result = pending?.then(() => {
				settled = true;
				return 'resolved';
			}, error => {
				settled = true;
				return error;
			});
			await timeout(0);
			const whileCapturing = { sends: agent.sendMessageCalls.length, sameCapture: pending === capture.p, settled };
			if (outcome === 'resolve') {
				capture.complete();
			} else {
				capture.error(captureError);
			}

			assert.deepStrictEqual({ whileCapturing, result: await result, settled }, {
				whileCapturing: { sends: 1, sameCapture: true, settled: false },
				result: outcome === 'resolve' ? 'resolved' : captureError,
				settled: true,
			});
		});
	}

	test('discards a pending turn-start checkpoint when an opted-in turn is cancelled after dispatch', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		Object.assign(agent.chats, { awaitsTurnStartCheckpoint: true });
		const capture = new DeferredPromise<void>();
		const discarded = new DeferredPromise<void>();
		const order: string[] = [];
		const discards: { session: string; chat: string; turnId: string }[] = [];
		const sequencer = new SequencerByKey<string>();
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: session => sequencer.queue(session.toString(), async () => {
				order.push('capture:start');
				await capture.p;
				order.push('capture:end');
			}),
			discardTurnStartCheckpoint: (session, chat, turnId) => sequencer.queue(session.toString(), async () => {
				order.push('discard');
				discards.push({ session: session.toString(), chat: chat.toString(), turnId });
				discarded.complete();
			}),
		});
		disposables.add(localSideEffects.registerProgressListener(agent));

		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await waitForSendMessageCalls(1);
		stateManager.dispatchClientAction(defaultChatUri, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'turn-1',
			duration: 0,
		}, { clientId: 'test', clientSeq: 1 });
		await timeout(0);
		const whileCapturing = { order: [...order], sends: agent.sendMessageCalls.length };
		capture.complete();
		await discarded.p;

		assert.deepStrictEqual({ whileCapturing, order, discards }, {
			whileCapturing: { order: ['capture:start'], sends: 1 },
			order: ['capture:start', 'capture:end', 'discard'],
			discards: [{ session: sessionUri.toString(), chat: defaultChatUri, turnId: 'turn-1' }],
		});
	});

	for (const first of ['checkpoint', 'workingDirectory'] as const) {
		test(`overlaps turn-start capture with folder preparation and waits for both (${first} first)`, async () => {
			const workingDirectory = URI.file('/wd');
			setupSession(workingDirectory.toString());
			const capture = new DeferredPromise<void>();
			const preparation = new DeferredPromise<void>();
			const captures: (readonly URI[] | undefined)[] = [];
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async ({ onResolved }) => {
					onResolved?.([workingDirectory]);
					await preparation.p;
					return [workingDirectory];
				},
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async (_session, _chat, _turnId, directories) => {
					captures.push(directories);
					await capture.p;
				},
			});
			disposables.add(localSideEffects.registerProgressListener(agent));
			const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await timeout(0);
			const whilePreparing = { captures: captures.length, sends: agent.sendMessageCalls.length };
			const [earlier, later] = first === 'checkpoint' ? [capture, preparation] : [preparation, capture];
			earlier.complete();
			await timeout(0);
			const whileOnePending = agent.sendMessageCalls.length;
			later.complete();
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({ whilePreparing, whileOnePending, captures }, {
				whilePreparing: { captures: 1, sends: 0 },
				whileOnePending: 0,
				captures: [[workingDirectory]],
			});
		});
	}

	test('preserves folder preparation failures and discards an early checkpoint', async () => {
		setupSession(URI.file('/wd').toString());
		let discarded = 0;
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async ({ onResolved }) => {
				onResolved?.([URI.file('/wd')]);
				throw new Error('base-branch persistence failed');
			},
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async () => { },
			discardTurnStartCheckpoint: async () => { discarded++; },
		});
		const envelopes: ActionEnvelope[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));
		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await waitForState(stateManager, () => envelopes.some(envelope => envelope.action.type === ActionType.ChatError) || undefined);

		const error = envelopes.find(envelope => envelope.action.type === ActionType.ChatError)?.action;
		assert.deepStrictEqual({ discarded, sends: agent.sendMessageCalls.length, error: error?.type === ActionType.ChatError ? error.part.error.message : undefined }, {
			discarded: 1,
			sends: 0,
			error: 'base-branch persistence failed',
		});
	});

	test('discards a concurrently started turn-start checkpoint when the turn is cancelled before dispatch', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		const capture = new DeferredPromise<void>();
		const order: string[] = [];
		// Model the production service, which sequences capture and discard on
		// the session key: a discard issued while a capture is in flight runs
		// only after that capture settles.
		const sequencer = new SequencerByKey<string>();
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: (session) => sequencer.queue(session.toString(), async () => {
				order.push('capture:start');
				await capture.p;
				order.push('capture:end');
			}),
			discardTurnStartCheckpoint: (session) => sequencer.queue(session.toString(), async () => { order.push('discard'); }),
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));

		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await timeout(0);

		stateManager.dispatchClientAction(defaultChatUri, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'turn-1',
			duration: 0,
		}, { clientId: 'test', clientSeq: 1 });
		capture.complete();
		await timeout(0);

		// The capture always completes before any discard, and the cancelled
		// turn ends with the checkpoint discarded and nothing sent.
		assert.deepStrictEqual({
			capturedBeforeAnyDiscard: order.indexOf('capture:end') < order.indexOf('discard'),
			discarded: order.filter(entry => entry === 'discard').length > 0,
			sends: agent.sendMessageCalls.length,
		}, {
			capturedBeforeAnyDiscard: true,
			discarded: true,
			sends: 0,
		});
	});

	test('discards the turn-start checkpoint when the turn fails before reaching the provider', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		let captured = 0;
		let discarded = 0;
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async () => { captured++; },
			discardTurnStartCheckpoint: async () => { discarded++; },
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));
		// Fail after the checkpoint has been started but before the prompt is
		// handed to the provider.
		agent.chats.changeModel = async () => { throw new Error('model selection failed'); };

		const turnStarted = {
			type: ActionType.ChatTurnStarted,
			turnId: 'turn-1',
			startedAt: '2025-01-01T00:00:00.000Z',
			message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'model-a' } },
		} as const;
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await timeout(0);

		assert.deepStrictEqual({ captured, discarded, sends: agent.sendMessageCalls.length }, {
			captured: 1,
			discarded: 1,
			sends: 0,
		});
	});

	suite('overlapped provider preparation', () => {

		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');

		function createOverlapSideEffects(checkpointService: IAgentHostCheckpointService, telemetry: ITelemetryService = NullTelemetryService): AgentSideEffects {
			const workingDirectory = URI.file('/wd');
			setupSession(workingDirectory.toString());
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
			}, undefined, telemetry, new FakeChangesetService(), undefined, checkpointService);
			disposables.add(localSideEffects.registerProgressListener(agent));
			return localSideEffects;
		}

		function setRootConfig(values: Record<string, unknown>): void {
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: values });
		}

		test('prepares the provider alongside the turn-start checkpoint and dispatches only once both settle', async () => {
			const capture = new DeferredPromise<void>();
			const preparation = new DeferredPromise<void>();
			const order: string[] = [];
			const localSideEffects = createOverlapSideEffects({
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async () => {
					order.push('checkpoint:start');
					await capture.p;
					order.push('checkpoint:end');
				},
			});
			setRootConfig({ [AgentHostOverlapProviderPreparationConfigKey]: true });
			const prepared: { turnId: string; directories: string[] | undefined }[] = [];
			agent.chats.prepareTurn = async (_chat, turnId, workingDirectories) => {
				prepared.push({ turnId, directories: workingDirectories?.map(directory => directory.toString()) });
				order.push('prepare:start');
				await preparation.p;
				order.push('prepare:end');
			};

			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await timeout(0);
			const whileBothPending = { order: [...order], sends: agent.sendMessageCalls.length };
			preparation.complete();
			await timeout(0);
			const whileCapturing = { order: [...order], sends: agent.sendMessageCalls.length };
			capture.complete();
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({ whileBothPending, whileCapturing, prepared }, {
				whileBothPending: { order: ['checkpoint:start', 'prepare:start'], sends: 0 },
				whileCapturing: { order: ['checkpoint:start', 'prepare:start', 'prepare:end'], sends: 0 },
				prepared: [{ turnId: 'turn-1', directories: [URI.file('/wd').toString()] }],
			});
		});

		test('prepares only when enabled and reports the experiment trigger in both arms', async () => {
			const results: Record<string, { prepared: number; sends: number; triggers: readonly string[] }> = {};
			for (const enabled of [true, false]) {
				const telemetry = new TestExperimentTriggerTelemetryService();
				const localSideEffects = createOverlapSideEffects(NULL_CHECKPOINT_SERVICE, telemetry);
				setRootConfig({ [AgentHostOverlapProviderPreparationConfigKey]: enabled, [CopilotCliVSCodeAssignmentContextKey]: 'assignment-context' });
				let prepared = 0;
				agent.chats.prepareTurn = async () => { prepared++; };
				const sendsBefore = agent.sendMessageCalls.length;

				stateManager.dispatchServerAction(defaultChatUri, turnStarted);
				localSideEffects.handleAction(defaultChatUri, turnStarted);
				await waitForSendMessageCalls(sendsBefore + 1);
				results[enabled ? 'enabled' : 'disabled'] = { prepared, sends: agent.sendMessageCalls.length - sendsBefore, triggers: telemetry.triggers };
				stateManager.removeSession(sessionUri.toString());
			}

			const trigger = [`config.${AgentHostOverlapProviderPreparationSettingId}`];
			assert.deepStrictEqual(results, {
				enabled: { prepared: 1, sends: 1, triggers: trigger },
				disabled: { prepared: 0, sends: 1, triggers: trigger },
			});
		});

		test('still sends when provider preparation fails', async () => {
			const localSideEffects = createOverlapSideEffects(NULL_CHECKPOINT_SERVICE);
			setRootConfig({ [AgentHostOverlapProviderPreparationConfigKey]: true });
			agent.chats.prepareTurn = async () => { throw new Error('preparation failed'); };

			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({
				sends: agent.sendMessageCalls.length,
				error: stateManager.getChatState(defaultChatUri)?.turns.at(-1)?.state === TurnState.Error,
			}, { sends: 1, error: false });
		});

		for (const [outcome, expectedUsed, expectedDiscardReason] of [
			['used', true, undefined],
			['discarded', undefined, 'modelChanged'],
			['none', undefined, undefined],
		] as const) {
			test(`reports on turn telemetry whether the send used or discarded a pre-warmed session: ${outcome}`, async () => {
				const recording = new CapturingTelemetryService();
				const localSideEffects = createOverlapSideEffects(NULL_CHECKPOINT_SERVICE, disposables.add(new AgentHostTelemetryService(recording)));
				const sendMessage = agent.chats.sendMessage;
				agent.chats.sendMessage = async (chat, prompt, workingDirectories, attachments, turnId, senderClientId, clientType, context) => {
					if (outcome !== 'none' && context && !URI.isUri(context)) {
						context.reportPrewarmedSession?.(outcome === 'discarded' ? 'modelChanged' : undefined, outcome === 'used' ? { readyAt: Date.now() - 60_000, launchCount: 2, warmUpComplete: true } : undefined);
					}
					return sendMessage(chat, prompt, workingDirectories, attachments, turnId, senderClientId, clientType, context);
				};
				try {
					stateManager.dispatchServerAction(defaultChatUri, turnStarted);
					localSideEffects.handleAction(defaultChatUri, turnStarted);
					await waitForSendMessageCalls(1);
					agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: chatTurnComplete('turn-1', 50) });
				} finally {
					agent.chats.sendMessage = sendMessage;
				}
				const data = recording.events.find(event => event.eventName === 'agentHost.turnCompleted')?.data as Record<string, unknown> | undefined;
				const readyBefore = data?.prewarmReadyBeforeTurnStartMs as number | undefined;

				assert.deepStrictEqual({
					completed: !!data, used: data?.usedPrewarmedSession, discardReason: data?.prewarmedSessionDiscardReason,
					// The launch was ready a minute before this turn started, so the send did not wait for it.
					readyAfter: data?.prewarmReadyAfterTurnStartMs, readyAboutAMinuteBefore: readyBefore === undefined ? undefined : readyBefore >= 59_000 && readyBefore <= 61_000,
					launchCount: data?.prewarmLaunchCount, warmUpComplete: data?.prewarmWarmUpComplete,
				}, {
					completed: true,
					used: expectedUsed,
					discardReason: expectedDiscardReason,
					...(outcome === 'used'
						? { readyAfter: 0, readyAboutAMinuteBefore: true, launchCount: 2, warmUpComplete: true }
						: { readyAfter: undefined, readyAboutAMinuteBefore: undefined, launchCount: undefined, warmUpComplete: undefined }),
				});
			});
		}

		test('holds the overlap experiment trigger until the assignment context arrives', async () => {
			const telemetry = new TestExperimentTriggerTelemetryService();
			const localSideEffects = createOverlapSideEffects(NULL_CHECKPOINT_SERVICE, telemetry);
			agent.chats.prepareTurn = async () => { };

			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForSendMessageCalls(1);
			const beforeContext = [...telemetry.triggers];
			setRootConfig({ [CopilotCliVSCodeAssignmentContextKey]: 'assignment-context' });
			await timeout(0);

			assert.deepStrictEqual({ beforeContext, afterContext: telemetry.triggers }, {
				beforeContext: [],
				afterContext: [`config.${AgentHostOverlapProviderPreparationSettingId}`],
			});
		});
	});

	test('preserves the original turn-start checkpoint identity across resume and completion', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		const checkpointCalls: Array<{ kind: 'start' | 'end' | 'discard'; session: string; chat: string; turnId: string; startKeys?: readonly string[] }> = [];
		const turnStartKeys = new Set<string>();
		const finalCapture = new DeferredPromise<void>();
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async (session, chat, turnId) => {
				const key = `${chat.toString()}\0${turnId}`;
				turnStartKeys.add(key);
				checkpointCalls.push({ kind: 'start', session: session.toString(), chat: chat.toString(), turnId });
			},
			captureTurnCheckpoint: async (session, chat, turnId) => {
				const key = `${chat.toString()}\0${turnId}`;
				checkpointCalls.push({
					kind: 'end',
					session: session.toString(),
					chat: chat.toString(),
					turnId,
					startKeys: [...turnStartKeys],
				});
				turnStartKeys.delete(key);
				finalCapture.complete();
			},
			discardTurnStartCheckpoint: async (session, chat, turnId) => {
				turnStartKeys.delete(`${chat.toString()}\0${turnId}`);
				checkpointCalls.push({ kind: 'discard', session: session.toString(), chat: chat.toString(), turnId });
			},
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));

		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await waitForSendMessageCalls(1);
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: {
				type: ActionType.ChatError,
				turnId: 'turn-1',
				duration: 100,
				part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
			},
		});
		await timeout(0);

		const resumedTurn = stateManager.getChatState(defaultChatUri)?.turns.at(-1);
		assert.ok(resumedTurn);
		const resumeCalls: Array<{ chat: string; turnId: string }> = [];
		agent.chats.resumeTurn = async (chat, turnId) => {
			resumeCalls.push({ chat: chat.toString(), turnId });
		};
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnResume, turnId: 'turn-1' });
		localSideEffects.handleAction(
			defaultChatUri,
			{ type: ActionType.ChatTurnResume, turnId: 'turn-1' },
			'client-1',
			AgentHostClientType.EditorWindow,
			resumedTurn,
		);
		await timeout(0);
		const callsAfterResume = checkpointCalls.map(call => ({ ...call }));
		const keysAfterResume = [...turnStartKeys];

		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: chatTurnComplete('turn-1', 50),
		});
		await finalCapture.p;
		const finalKeys = [...turnStartKeys];

		const checkpointKey = `${defaultChatUri}\0turn-1`;
		assert.deepStrictEqual({
			resumeCalls,
			callsAfterResume,
			keysAfterResume,
			finalCheckpointCall: checkpointCalls.at(-1),
			finalKeys,
			finalTurn: stateManager.getChatState(defaultChatUri)?.turns.at(-1)?.id,
		}, {
			resumeCalls: [{ chat: defaultChatUri, turnId: 'turn-1' }],
			callsAfterResume: [
				{ kind: 'start', session: sessionUri.toString(), chat: defaultChatUri, turnId: 'turn-1' },
			],
			keysAfterResume: [checkpointKey],
			finalCheckpointCall: { kind: 'end', session: sessionUri.toString(), chat: defaultChatUri, turnId: 'turn-1', startKeys: [checkpointKey] },
			finalKeys: [],
			finalTurn: 'turn-1',
		});
	});

	test('discarding an abandoned resumable checkpoint survives replacement cancellation', async () => {
		const workingDirectory = URI.file('/wd');
		setupSession(workingDirectory.toString());
		const turn2ResolutionStarted = new DeferredPromise<void>();
		const turn2Resolution = new DeferredPromise<void>();
		const turn1Discarded = new DeferredPromise<void>();
		const turn3Captured = new DeferredPromise<void>();
		const checkpointCalls: Array<{ kind: 'start' | 'discard'; turnId: string }> = [];
		const turnStartKeys = new Set<string>();
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async (_session, chat, turnId) => {
				turnStartKeys.add(`${chat.toString()}\0${turnId}`);
				checkpointCalls.push({ kind: 'start', turnId });
				if (turnId === 'turn-3') {
					turn3Captured.complete();
				}
			},
			discardTurnStartCheckpoint: async (_session, chat, turnId) => {
				turnStartKeys.delete(`${chat.toString()}\0${turnId}`);
				checkpointCalls.push({ kind: 'discard', turnId });
				if (turnId === 'turn-1') {
					turn1Discarded.complete();
				}
			},
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async ({ turnId }) => {
				if (turnId === 'turn-2') {
					turn2ResolutionStarted.complete();
					await turn2Resolution.p;
				}
				return [workingDirectory];
			},
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));
		const startTurn = (turnId: string) => {
			const action = chatTurnStarted(turnId, 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchServerAction(defaultChatUri, action);
			localSideEffects.handleAction(defaultChatUri, action);
		};

		startTurn('turn-1');
		await waitForSendMessageCalls(1);
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: {
				type: ActionType.ChatError,
				turnId: 'turn-1',
				duration: 100,
				part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
			},
		});
		await timeout(0);
		startTurn('turn-2');
		await turn2ResolutionStarted.p;
		const cancellation = { type: ActionType.ChatTurnCancelled, turnId: 'turn-2', duration: 0 } as const;
		stateManager.dispatchServerAction(defaultChatUri, cancellation);
		localSideEffects.handleAction(defaultChatUri, cancellation);
		await turn1Discarded.p;
		startTurn('turn-3');
		await turn3Captured.p;
		turn2Resolution.complete();
		await timeout(0);

		assert.deepStrictEqual({
			checkpointCalls,
			turnStartKeys: [...turnStartKeys],
		}, {
			checkpointCalls: [
				{ kind: 'start', turnId: 'turn-1' },
				{ kind: 'discard', turnId: 'turn-1' },
				{ kind: 'discard', turnId: 'turn-2' },
				{ kind: 'discard', turnId: 'turn-2' },
				{ kind: 'start', turnId: 'turn-3' },
			],
			turnStartKeys: [`${defaultChatUri}\0turn-3`],
		});
	});

	test('provider-created turns discard an abandoned resumable checkpoint', async () => {
		setupSession(URI.file('/wd').toString());
		const checkpointCalls: Array<{ kind: 'start' | 'discard'; turnId: string }> = [];
		const discarded = new DeferredPromise<void>();
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async (_session, _chat, turnId) => {
				checkpointCalls.push({ kind: 'start', turnId });
			},
			discardTurnStartCheckpoint: async (_session, _chat, turnId) => {
				checkpointCalls.push({ kind: 'discard', turnId });
				discarded.complete();
			},
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [URI.file('/wd')],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));
		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await waitForSendMessageCalls(1);
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: {
				type: ActionType.ChatError,
				turnId: 'turn-1',
				duration: 100,
				part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
			},
		});
		await timeout(0);

		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatTurnStarted,
			turnId: 'system-turn',
			startedAt: '2025-01-01T00:01:00.000Z',
			message: { text: 'Background work completed', origin: { kind: MessageKind.SystemNotification } },
		});
		await discarded.p;

		assert.deepStrictEqual(checkpointCalls, [
			{ kind: 'start', turnId: 'turn-1' },
			{ kind: 'discard', turnId: 'turn-1' },
		]);
	});

	test('a rejected replacement keeps the resumable turn checkpoint', async () => {
		setupSession(URI.file('/wd').toString());
		const checkpointCalls: Array<{ kind: 'start' | 'discard'; turnId: string }> = [];
		const checkpointService: IAgentHostCheckpointService = {
			...NULL_CHECKPOINT_SERVICE,
			captureTurnStartCheckpoint: async (_session, _chat, turnId) => {
				checkpointCalls.push({ kind: 'start', turnId });
			},
			discardTurnStartCheckpoint: async (_session, _chat, turnId) => {
				checkpointCalls.push({ kind: 'discard', turnId });
			},
		};
		const localSideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService: createNullSessionDataService(),
			resolveWorkingDirectoryBeforeSend: async () => [URI.file('/wd')],
		}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpointService);
		disposables.add(localSideEffects.registerProgressListener(agent));
		const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
		stateManager.dispatchServerAction(defaultChatUri, turnStarted);
		localSideEffects.handleAction(defaultChatUri, turnStarted);
		await waitForSendMessageCalls(1);
		agent.fireProgress({
			kind: 'action',
			resource: URI.parse(defaultChatUri),
			action: {
				type: ActionType.ChatError,
				turnId: 'turn-1',
				duration: 100,
				part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true),
			},
		});
		await timeout(0);

		stateManager.rejectClientAction(defaultChatUri, chatTurnStarted('rejected-turn', 'rejected', '2025-01-01T00:01:00.000Z'), { clientId: 'client-1', clientSeq: 2 }, 'Rejected for test');
		await timeout(0);

		assert.deepStrictEqual(checkpointCalls, [
			{ kind: 'start', turnId: 'turn-1' },
		]);
	});

	test('records customization toggles in the enablement service', () => {
		const calls: { session: string; target: string; enablement: unknown }[] = [];
		customizationEnablementService.replaceEnablement = (session, target, enablement) => {
			calls.push({ session, target: target.owningPluginSource ? `${target.owningPluginSource}#mcp=${target.name}` : target.source.toString(), enablement });
			return { kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } };
		};
		setupSession();
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin,
			id: 'plugin',
			uri: 'file:///plugin',
			name: 'Plugin',
			children: [{ type: CustomizationType.McpServer, id: 'server', uri: 'file:///plugin/.mcp.json', name: 'server', state: { kind: McpServerStatus.Starting } }],
		};
		stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionCustomizationsChanged, customizations: [plugin] });
		stateManager.dispatchServerAction(sessionUri.toString(), {
			type: ActionType.SessionCustomizationToggled,
			id: 'server',
			enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }],
		});

		assert.deepStrictEqual(calls, [{
			session: sessionUri.toString(),
			target: 'file:///plugin#mcp=server',
			enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }],
		}]);
	});

	test('records nested MCP skill toggles at session scope without warning', () => {
		const calls: { session: string; id: string; type: CustomizationType; enablement: readonly CustomizationEnablement[] }[] = [];
		const warnings: string[] = [];
		customizationEnablementService.replaceEnablement = (session, target, enablement) => {
			calls.push({ session, id: target.id, type: target.type, enablement });
			return { kind: 'resolved', enablement, enabled: false, workingDirectory: { kind: 'workspaceless' } };
		};
		sideEffects.dispose();
		sideEffects = createTestSideEffects(disposables, stateManager, {
			getAgent: () => agent, agents: agentList, sessionDataService: createNullSessionDataService(),
			logService: new class extends NullLogService {
				override warn(message: string): void { warnings.push(message); }
			}(),
		});
		setupSession();
		const uri = 'skill://review/SKILL.md';
		const skillId = `server#skill=${encodeURIComponent(uri)}`;
		const pluginSkillId = `plugin-server#skill=${encodeURIComponent(uri)}`;
		const server: McpServerCustomization = {
			type: CustomizationType.McpServer, id: 'server', uri: 'server', name: 'fs', state: { kind: McpServerStatus.Ready },
			children: [{ type: CustomizationType.Skill, id: skillId, uri, name: 'Review' }],
		};
		stateManager.dispatchServerAction(sessionUri.toString(), {
			type: ActionType.SessionCustomizationsChanged,
			customizations: [server, { type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin', children: [{ ...server, id: 'plugin-server', children: [{ ...server.children![0], id: pluginSkillId }] }] }],
		});
		for (const id of [skillId, pluginSkillId]) {
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionCustomizationToggled, id,
				enablement: [
					{ kind: CustomizationEnablementKind.Session, enabled: false },
					{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true },
					{ kind: CustomizationEnablementKind.Global, enabled: true },
				],
			});
		}
		stateManager.rejectClientAction(sessionUri.toString(), {
			type: ActionType.SessionCustomizationToggled, id: skillId,
			enablement: [{ kind: CustomizationEnablementKind.Session, enabled: true }],
		}, { clientId: 'client', clientSeq: 1 }, 'Rejected for test');
		assert.deepStrictEqual({ calls, warnings }, {
			calls: [skillId, pluginSkillId].map(id => ({
				session: sessionUri.toString(), id, type: CustomizationType.Skill,
				enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }],
			})),
			warnings: [],
		});
	});

	suite('MCP server start failures', () => {
		function requestStart(): void {
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [{
					type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin',
					children: [{ type: CustomizationType.McpServer, id: 'server', uri: 'file:///plugin/.mcp.json', name: 'server', state: { kind: McpServerStatus.Stopped } }],
				}],
			});
			const action = { type: ActionType.SessionMcpServerStartRequested, id: 'server' } as const;
			stateManager.dispatchClientAction(sessionUri.toString(), action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(sessionUri.toString(), action);
		}

		function serverState() {
			const plugin = stateManager.getSessionState(sessionUri.toString())?.customizations?.[0];
			const server = plugin?.type === CustomizationType.Plugin ? plugin.children?.[0] : undefined;
			return server?.type === CustomizationType.McpServer ? server.state : undefined;
		}

		for (const supported of [true, false]) {
			test(`reports a rejected Start as Error (${supported ? 'SDK rejection' : 'unsupported provider'})`, async () => {
				if (supported) {
					Object.assign(agent, { startMcpServer: async () => { throw new Error('no installed config'); } });
				}
				requestStart();
				await timeout(0);
				assert.deepStrictEqual(serverState(), {
					kind: McpServerStatus.Error,
					error: { errorType: 'mcp-server-start-failed', message: supported ? 'no installed config' : 'The session provider does not support starting MCP servers.' },
				});
			});
		}

		test('preserves a newer Stop when Start fails', async () => {
			const start = new DeferredPromise<void>();
			let token: CancellationToken = CancellationToken.None;
			Object.assign(agent, { startMcpServer: (_session: URI, _id: string, requestToken: CancellationToken) => { token = requestToken; return start.p; } });
			requestStart();
			const stop = { type: ActionType.SessionMcpServerStopRequested, id: 'server' } as const;
			stateManager.dispatchClientAction(sessionUri.toString(), stop, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(sessionUri.toString(), stop);
			start.error(new Error('start failed'));
			await timeout(0);
			assert.deepStrictEqual({ state: serverState(), cancelled: token.isCancellationRequested }, { state: { kind: McpServerStatus.Stopped }, cancelled: true });
		});

		test('reports failure after refresh resets optimistic state', async () => {
			const start = new DeferredPromise<void>();
			Object.assign(agent, { startMcpServer: () => start.p });
			requestStart();
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionMcpServerStateChanged, id: 'server', state: { kind: McpServerStatus.Stopped },
			});
			start.error(new Error('refresh failed'));
			await timeout(0);
			assert.deepStrictEqual(serverState(), {
				kind: McpServerStatus.Error, error: { errorType: 'mcp-server-start-failed', message: 'refresh failed' },
			});
		});

		test('preserves a newer Start when the superseded Start fails', async () => {
			const first = new DeferredPromise<void>();
			const second = new DeferredPromise<void>();
			const tokens: CancellationToken[] = [];
			Object.assign(agent, {
				startMcpServer: (_session: URI, _id: string, token: CancellationToken) => {
					tokens.push(token);
					return tokens.length === 1 ? first.p : second.p;
				},
			});
			requestStart();
			const action = { type: ActionType.SessionMcpServerStartRequested, id: 'server' } as const;
			stateManager.dispatchClientAction(sessionUri.toString(), action, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(sessionUri.toString(), action);
			first.error(new Error('first failed'));
			await timeout(0);
			assert.deepStrictEqual({
				state: serverState(), cancelled: tokens.map(token => token.isCancellationRequested),
			}, { state: { kind: McpServerStatus.Starting }, cancelled: [true, false] });
			sideEffects.handleAction(sessionUri.toString(), { type: ActionType.SessionMcpServerStopRequested, id: 'server' });
			assert.ok(tokens[1].isCancellationRequested, 'Finishing the old Start must not remove the new cancellation source');
			second.complete();
		});

		test('cancels pending Starts on dispatcher disposal', async () => {
			const start = new DeferredPromise<void>();
			let token: CancellationToken = CancellationToken.None;
			Object.assign(agent, { startMcpServer: (_session: URI, _id: string, requestToken: CancellationToken) => { token = requestToken; return start.p; } });
			requestStart();
			sideEffects.dispose();
			start.error(new Error('late failure'));
			await timeout(0);
			assert.deepStrictEqual({ cancelled: token.isCancellationRequested, state: serverState() }, { cancelled: true, state: { kind: McpServerStatus.Starting } });
		});
	});

	suite('MCP server startup backgrounding', () => {
		function requestBackground(state: { readonly kind: McpServerStatus.Starting; readonly blocking?: boolean } = { kind: McpServerStatus.Starting, blocking: true }): void {
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [{
					type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin',
					children: [{ type: CustomizationType.McpServer, id: 'server', uri: 'file:///plugin/.mcp.json', name: 'server', state }],
				}],
			});
			const action = { type: ActionType.SessionMcpServerBackgroundRequested, id: 'server' } as const;
			stateManager.dispatchClientAction(sessionUri.toString(), action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(sessionUri.toString(), action);
		}

		function serverState() {
			const plugin = stateManager.getSessionState(sessionUri.toString())?.customizations?.[0];
			const server = plugin?.type === CustomizationType.Plugin ? plugin.children?.[0] : undefined;
			return server?.type === CustomizationType.McpServer ? server.state : undefined;
		}

		test('forwards background requests and optimistically clears blocking state', async () => {
			const calls: Array<{ session: URI; id: string }> = [];
			Object.assign(agent, {
				backgroundMcpServerStartup: async (session: URI, id: string) => {
					calls.push({ session, id });
				},
			});

			requestBackground();
			await timeout(0);

			assert.deepStrictEqual({
				calls: calls.map(call => ({ session: call.session.toString(), id: call.id })),
				state: serverState(),
			}, {
				calls: [{ session: sessionUri.toString(), id: 'server' }],
				state: { kind: McpServerStatus.Starting, blocking: false },
			});
		});

		test('forwards repeated non-blocking startup requests', async () => {
			let calls = 0;
			Object.assign(agent, {
				backgroundMcpServerStartup: async () => { calls++; },
			});

			requestBackground({ kind: McpServerStatus.Starting });
			sideEffects.handleAction(sessionUri.toString(), { type: ActionType.SessionMcpServerBackgroundRequested, id: 'server' });
			await timeout(0);

			assert.strictEqual(calls, 2);
		});

		test('forwards requests even when the customization is absent', async () => {
			const ids: string[] = [];
			Object.assign(agent, {
				backgroundMcpServerStartup: async (_session: URI, id: string) => { ids.push(id); },
			});
			setupSession();
			sideEffects.handleAction(sessionUri.toString(), { type: ActionType.SessionMcpServerBackgroundRequested, id: 'missing' });
			await timeout(0);

			assert.deepStrictEqual(ids, ['missing']);
		});

		test('retains optimistic non-blocking state when the provider rejects', async () => {
			Object.assign(agent, {
				backgroundMcpServerStartup: async () => { throw new Error('SDK rejected'); },
			});

			requestBackground();
			await timeout(0);

			assert.deepStrictEqual(serverState(), { kind: McpServerStatus.Starting, blocking: false });
		});
	});

	suite('session-only MCP enablement', () => {
		for (const stage of ['session', 'workingDirectory', 'loaded', 'empty'] as const) {
			for (const enabled of [false, true]) {
				test(`preserves broader decisions and confirms ${enabled} while ${stage}, including after reopen`, async () => {
					sideEffects.dispose();
					setupSession('file:///workspace');
					const channel = sessionUri.toString();
					const server: McpServerCustomization = {
						type: CustomizationType.McpServer, id: 'opaque-server', name: 'server', uri: 'file:///server.json',
						state: { kind: McpServerStatus.Stopped },
					};
					const target = targetForMcpServer(server, undefined, false);
					const storage = disposables.add(new AgentHostStorageService(undefined, new NullLogService()));
					const database = new class extends TestSessionDatabase {
						loading: DeferredPromise<void> | undefined;
						override async getMetadataObject<T extends Record<string, unknown>>(keys: T): Promise<{ [K in keyof T]: string | undefined }> {
							await this.loading?.p;
							return super.getMetadataObject(keys);
						}
					}();
					const data = createSessionDataService(database);
					const pendingChanged = disposables.add(new Emitter<string>());
					const worktree = new class extends NullAgentHostWorktreeIsolation {
						pending = false;
						override readonly onDidChangeWorkingDirectoryPending = pendingChanged.event;
						override isWorkingDirectoryPending(): boolean { return this.pending; }
					}();
					const open = () => disposables.add(new AgentHostCustomizationEnablementService(
						storage, stateManager, new NullLogService(), worktree, createTestChatOwnershipService(stateManager),
						disposables.add(createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), data)),
					));
					const seed = open();
					await seed.initializeSession(channel);
					if (stage !== 'empty') {
						seed.setEnablement(channel, target, CustomizationEnablementKind.Global, false);
						seed.setEnablement(channel, target, CustomizationEnablementKind.Workspace, true);
					}
					await seed.whenIdle();
					const broaderBefore = JSON.stringify(storage.get('customizationEnablement'));
					seed.dispose();

					const loading = new DeferredPromise<void>();
					database.loading = stage === 'session' ? loading : undefined;
					worktree.pending = stage === 'workingDirectory';
					const service = open();
					customizationEnablementService = service;
					if (stage !== 'session') {
						await service.initializeSession(channel);
					}
					const published = resolveCustomizationEnablement(service, sessionUri, [server]);
					stateManager.dispatchServerAction(channel, { type: ActionType.SessionCustomizationsChanged, customizations: [...published.customizations] });
					agent.getSessionCustomizations = async () => [...resolveCustomizationEnablement(service, sessionUri, [server]).customizations];
					const scopedSideEffects = createTestSideEffects(disposables, stateManager, {
						getAgent: () => agent, agents: agentList, sessionDataService: data,
					});
					const envelopes: ActionEnvelope[] = [];
					disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));
					let confirmed = false;
					const write = scopedSideEffects.setSessionMcpServerEnabled(sessionUri, server.id, enabled).then(() => { confirmed = true; });
					await Promise.resolve();
					if (stage === 'session') {
						assert.strictEqual(confirmed, false);
					}
					await loading.complete();
					await write;
					await service.whenIdle();
					const row = stateManager.getSessionState(channel)?.customizations?.[0];
					assert.ok(row?.type === CustomizationType.McpServer);
					const during = resolveCustomizationEnablement(service, sessionUri, [server]);
					const duringSnapshot = {
						enabled: row.enablement?.[0]?.enabled ?? true,
						broader: JSON.stringify(storage.get('customizationEnablement')),
						sdkEnabled: getSdkMcpServerEnablement(during).get(server.id),
						toggleActions: envelopes.filter(envelope => envelope.action.type === ActionType.SessionCustomizationToggled).length,
					};
					scopedSideEffects.dispose();
					service.dispose();
					database.loading = undefined;

					const reopened = open();
					await reopened.initializeSession(channel);
					const restoredPending = reopened.resolve(channel, target);
					worktree.pending = false;
					pendingChanged.fire(AgentSession.id(channel));
					await reopened.whenIdle();
					const restored = reopened.resolve(channel, target);
					const inherited = stage === 'empty' ? [] : [
						{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true },
						{ kind: CustomizationEnablementKind.Global, enabled: false },
					];
					assert.deepStrictEqual({
						initialPending: published.pending,
						during: duringSnapshot,
						restoredPending: stage === 'workingDirectory' ? restoredPending : undefined,
						restored: restored.kind === 'resolved' ? { enabled: restored.enabled, enablement: restored.enablement } : restored,
					}, {
						initialPending: stage === 'session' || stage === 'workingDirectory',
						during: { enabled, broader: broaderBefore, sdkEnabled: stage === 'workingDirectory' ? false : enabled, toggleActions: 0 },
						restoredPending: stage === 'workingDirectory' ? { kind: 'pending', reason: 'workingDirectory', sessionEnabled: enabled } : undefined,
						restored: {
							enabled,
							enablement: stage === 'workingDirectory' || !enabled
								? [{ kind: CustomizationEnablementKind.Session, enabled }, ...inherited]
								: inherited,
						},
					});
				});
			}
		}

		test('uses the current nested row and rejects a removed or non-MCP target without writing', async () => {
			setupSession();
			const calls: { id: string; scope: CustomizationEnablementKind; enabled: boolean }[] = [];
			customizationEnablementService.setEnablement = (_session, target, scope, enabled) => {
				calls.push({ id: target.id, scope, enabled });
				return { kind: 'resolved', enablement: [{ kind: CustomizationEnablementKind.Session, enabled }], enabled, workingDirectory: { kind: 'workspaceless' } };
			};
			const server: McpServerCustomization = {
				type: CustomizationType.McpServer, id: 'server', uri: 'file:///server', name: 'fresh name', state: { kind: McpServerStatus.Stopped },
			};
			const plugin: PluginCustomization = { type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin', children: [server] };
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionCustomizationsChanged, customizations: [plugin] });
			await sideEffects.setSessionMcpServerEnabled(sessionUri, server.id, true);
			const updated = stateManager.getSessionState(sessionUri.toString())?.customizations;
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionCustomizationsChanged, customizations: [{ ...plugin, children: [] }] });
			await assert.rejects(sideEffects.setSessionMcpServerEnabled(sessionUri, server.id, false), /no longer available/);
			await assert.rejects(sideEffects.setSessionMcpServerEnabled(sessionUri, plugin.id, false), /no longer available/);
			assert.deepStrictEqual({ calls, updated }, {
				calls: [{ id: server.id, scope: CustomizationEnablementKind.Session, enabled: true }],
				updated: [{ ...plugin, children: [{ ...server, enablement: [{ kind: CustomizationEnablementKind.Session, enabled: true }] }] }],
			});
		});
	});

	suite('customization enablement refresh', () => {
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin,
			id: 'plugin',
			uri: 'file:///plugin',
			name: 'Plugin',
		};
		const target = {
			id: plugin.id,
			type: plugin.type,
			name: plugin.name,
			source: URI.parse(plugin.uri),
		};

		function setupAdditionalSession(session: URI, workingDirectory: string): void {
			stateManager.createSession({
				resource: session.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: workingDirectory, displayName: 'Test Project' },
				workingDirectories: [workingDirectory],
				defaultChat: buildDefaultChatUri(session.toString()),
			});
			stateManager.setSessionChangesets(session.toString(), buildDefaultChangesetCatalog(session.toString(), false, false));
			stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionReady });
		}

		async function createRefreshHarness(sessions: readonly URI[], sessionDataService = createSessionDataService(), initialize = true): Promise<AgentHostCustomizationEnablementService> {
			const enablementService = disposables.add(new AgentHostCustomizationEnablementService(
				disposables.add(new AgentHostStorageService(undefined, new NullLogService())),
				stateManager,
				new NullLogService(),
				new NoopWorktreeIsolation(),
				createTestChatOwnershipService(stateManager),
				createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), sessionDataService),
			));
			customizationEnablementService = enablementService;
			createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			});
			if (initialize) {
				await Promise.all(sessions.map(session => enablementService.initializeSession(session.toString())));
			}
			agent.getSessionCustomizations = async session => {
				const resolution = enablementService.resolve(session.toString(), target);
				return [{
					...plugin,
					...(resolution.kind === 'resolved' && resolution.enablement.length > 0 ? { enablement: [...resolution.enablement] } : {}),
				}];
			};
			return enablementService;
		}

		async function publishInitialCustomizations(sessions: readonly URI[]): Promise<void> {
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireCustomizationsChange();
			await waitForState(stateManager, () => sessions.every(session => stateManager.getSessionState(session.toString())?.customizations !== undefined) ? true : undefined);
		}

		function customizationEnvelopes(envelopes: readonly ActionEnvelope[]): ActionEnvelope[] {
			return envelopes.filter(envelope => envelope.action.type === ActionType.SessionCustomizationsChanged);
		}

		test('republishes customizations after a decision write and dedupes a redundant write', async () => {
			const otherSession = AgentSession.uri('mock', 'session-2');
			setupSession('file:///workspace');
			setupAdditionalSession(otherSession, 'file:///workspace');
			const enablementService = await createRefreshHarness([sessionUri, otherSession]);
			await publishInitialCustomizations([sessionUri, otherSession]);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Session, false);
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 1 ? true : undefined);
			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Session, false);
			await timeout(10);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => ({
				session: envelope.channel,
				customizations: envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations : undefined,
			})), [{
				session: sessionUri.toString(),
				customizations: [{ ...plugin, enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] }],
			}]);
		});

		test('republishes every open session for a global decision once', async () => {
			const otherSession = AgentSession.uri('mock', 'session-2');
			setupSession('file:///workspace-a');
			setupAdditionalSession(otherSession, 'file:///workspace-b');
			const enablementService = await createRefreshHarness([sessionUri, otherSession]);
			await publishInitialCustomizations([sessionUri, otherSession]);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Global, false);
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 2 ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => envelope.channel).sort(), [sessionUri.toString(), otherSession.toString()].sort());
		});

		test('republishes only sessions sharing a workspace decision working directory', async () => {
			const sameWorkspaceSession = AgentSession.uri('mock', 'session-2');
			const otherWorkspaceSession = AgentSession.uri('mock', 'session-3');
			setupSession('file:///workspace');
			setupAdditionalSession(sameWorkspaceSession, 'file:///workspace');
			setupAdditionalSession(otherWorkspaceSession, 'file:///other-workspace');
			const enablementService = await createRefreshHarness([sessionUri, sameWorkspaceSession, otherWorkspaceSession]);
			await publishInitialCustomizations([sessionUri, sameWorkspaceSession, otherWorkspaceSession]);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Workspace, false);
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 2 ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => envelope.channel).sort(), [sessionUri.toString(), sameWorkspaceSession.toString()].sort());
		});

		test('republishes when session enablement finishes loading', async () => {
			setupSession('file:///workspace');
			const database = new TestSessionDatabase();
			const metadata = new DeferredPromise<string | undefined>();
			database.getMetadataObject = async <T extends Record<string, unknown>>(keys: T) => {
				const value = await metadata.p;
				return Object.fromEntries(Object.keys(keys).map(key => [key, value])) as { [K in keyof T]: string | undefined };
			};
			const enablementService = await createRefreshHarness([sessionUri], createSessionDataService(database), false);
			await publishInitialCustomizations([sessionUri]);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			const load = enablementService.initializeSession(sessionUri.toString());
			metadata.complete('{"plugin":false}');
			await load;
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 1 ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => ({
				session: envelope.channel,
				customizations: envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations : undefined,
			})), [{
				session: sessionUri.toString(),
				customizations: [{ ...plugin, enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] }],
			}]);
		});

		test('republishes a settled MCP decision that an earlier pending publication omitted', async () => {
			setupSession('file:///workspace');
			const database = new TestSessionDatabase();
			const metadata = new DeferredPromise<string | undefined>();
			database.getMetadataObject = async <T extends Record<string, unknown>>(keys: T) => {
				const value = await metadata.p;
				return Object.fromEntries(Object.keys(keys).map(key => [key, value])) as { [K in keyof T]: string | undefined };
			};
			const enablementService = await createRefreshHarness([sessionUri], createSessionDataService(database), false);
			const server = {
				type: CustomizationType.McpServer,
				id: 'azure',
				uri: 'file:///plugin/mcp.json',
				name: 'azure',
				state: { kind: McpServerStatus.Stopped },
			} as const;
			const pluginWithServer: PluginCustomization = { ...plugin, children: [server] };
			const serverTarget = {
				id: server.id,
				type: server.type,
				name: server.name,
				source: URI.parse(server.uri),
				owningPluginSource: URI.parse(plugin.uri),
			};
			enablementService.setEnablement(sessionUri.toString(), serverTarget, CustomizationEnablementKind.Global, false);
			agent.getSessionCustomizations = async session => {
				const resolution = enablementService.resolve(session.toString(), serverTarget);
				const customizations = [{
					...pluginWithServer,
					children: [{
						...server,
						...(resolution.kind === 'resolved' && resolution.enablement.length > 0 ? { enablement: [...resolution.enablement] } : {}),
					}],
				}];
				return applyMcpServerEnablement(customizations, stateManager.getSessionState(session.toString())?.customizations ?? []);
			};
			await publishInitialCustomizations([sessionUri]);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			const load = enablementService.initializeSession(sessionUri.toString());
			metadata.complete(undefined);
			await load;
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 1 ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => ({
				session: envelope.channel,
				customizations: envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations : undefined,
			})), [{
				session: sessionUri.toString(),
				customizations: [{
					...plugin,
					children: [{
						...server,
						enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
					}],
				}],
			}]);
		});

		test('republishes when a pending working directory becomes known', async () => {
			setupSession();
			const enablementService = await createRefreshHarness([sessionUri]);
			await publishInitialCustomizations([sessionUri]);
			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Global, false);
			await timeout(10);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///workspace' });
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).length === 1 ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => ({
				session: envelope.channel,
				customizations: envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations : undefined,
			})), [{
				session: sessionUri.toString(),
				customizations: [{ ...plugin, enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }] }],
			}]);
		});

		test('retries an enablement refresh superseded by a direct customization update', async () => {
			setupSession('file:///workspace');
			const enablementService = await createRefreshHarness([sessionUri]);
			await publishInitialCustomizations([sessionUri]);
			let signalFetchStarted!: () => void;
			const fetchStarted = new Promise<void>(resolve => { signalFetchStarted = resolve; });
			let releaseFetch!: () => void;
			let blockFirstFetch = true;
			agent.getSessionCustomizations = async session => {
				const resolution = enablementService.resolve(session.toString(), target);
				if (blockFirstFetch) {
					blockFirstFetch = false;
					signalFetchStarted();
					await new Promise<void>(resolve => { releaseFetch = resolve; });
				}
				return [{
					...plugin,
					...(resolution.kind === 'resolved' && resolution.enablement.length > 0 ? { enablement: [...resolution.enablement] } : {}),
				}];
			};
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			enablementService.setEnablement(sessionUri.toString(), target, CustomizationEnablementKind.Global, false);
			await fetchStarted;
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionCustomizationsChanged, customizations: [plugin] });
			releaseFetch();
			await waitForState(stateManager, () => customizationEnvelopes(envelopes).some(envelope => {
				const customization = envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations[0] : undefined;
				return customization?.type === CustomizationType.Plugin
					&& customization.enablement?.some(entry => entry.kind === CustomizationEnablementKind.Global && entry.enabled === false);
			}) ? true : undefined);

			assert.deepStrictEqual(customizationEnvelopes(envelopes).map(envelope => ({
				session: envelope.channel,
				customizations: envelope.action.type === ActionType.SessionCustomizationsChanged ? envelope.action.customizations : undefined,
			})), [
				{ session: sessionUri.toString(), customizations: [plugin] },
				{ session: sessionUri.toString(), customizations: [{ ...plugin, enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }] }] },
			]);
		});
	});

	suite('handleAction — session/turnStarted', () => {

		test('calls sendMessage on the agent', async () => {
			setupSession();
			const action: ChatAction = chatTurnStarted('turn-1', 'hello world', '2025-01-01T00:00:00.000Z');
			sideEffects.handleAction(defaultChatUri, action);

			await waitForSendMessageCalls(1);

			assert.deepStrictEqual(agent.sendMessageCalls, [{ session: URI.parse(sessionUri.toString()), prompt: 'hello world', attachments: undefined, chat: URI.parse(defaultChatUri) }]);
			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual({
				hostInstructions: !URI.isUri(sendContext) ? sendContext?.hostInstructions : undefined,
				originalMessageText: !URI.isUri(sendContext) ? sendContext?.originalMessageText : undefined,
				messageProvenance: !URI.isUri(sendContext) ? sendContext?.messageProvenance : undefined,
			}, {
				hostInstructions: undefined,
				originalMessageText: 'hello world',
				messageProvenance: { kind: 'user' },
			});
		});

		test('marks Agent Merge turns on the provider send context', async () => {
			setupSession();
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-agent-merge',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'repair the pull request',
					origin: { kind: MessageKind.SystemNotification },
					_meta: toAgentMergeMessageMeta(),
				},
			});

			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual(!URI.isUri(sendContext) && { agentMergeTurn: sendContext?.agentMergeTurn, messageProvenance: sendContext?.messageProvenance }, {
				agentMergeTurn: true,
				messageProvenance: { kind: 'automation', id: 'vscode.agentMerge' },
			});
		});

		test('tells the provider which agent authored a delegated message', async () => {
			setupSession();
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-delegated',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'review the change',
					origin: { kind: MessageKind.Agent },
					_meta: toAgentMessageDelegationMeta({ sourceSession: 'copilot:/coordinator', sourceChat: 'copilot:/coordinator/chat', sourceTurnId: 'turn-1' }),
				},
			});

			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual(!URI.isUri(sendContext) && sendContext?.messageProvenance, { kind: 'agent', id: 'copilot:/coordinator/chat' });
		});

		test('stamps the exhaustive host chat context on the send boundary', async () => {
			setupSession();
			const hostCustomization: Customization = {
				type: CustomizationType.Plugin,
				id: customizationId('file:///send-plugin'),
				uri: 'file:///send-plugin',
				name: 'Send Plugin',
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
				load: { kind: CustomizationLoadStatus.Loaded },
			};
			stateManager.setSessionCustomizations(sessionUri.toString(), [hostCustomization]);
			const peerChatUri = buildChatUri(sessionUri, 'peer-send');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())), {
				origin: { kind: ChatOriginKind.Fork, chat: defaultChatUri, turnId: 'turn-0' },
			});

			sideEffects.handleAction(peerChatUri, chatTurnStarted('turn-1', 'hello world', '2025-01-01T00:00:00.000Z'));
			await waitForSendMessageCalls(1);

			const recorded = agent.chatContexts.filter(entry => entry.boundary === 'sendMessage');
			assert.deepStrictEqual(recorded.map(entry => {
				const context = entry.context as IAgentChatContext;
				return {
					chat: entry.chat.toString(),
					resource: context.resource.toString(),
					origin: context.origin,
					customizations: context.customizations?.map(c => c.id),
				};
			}), [{
				chat: peerChatUri,
				resource: peerChatUri,
				origin: { kind: ChatOriginKind.Fork, chat: defaultChatUri, turnId: 'turn-0' },
				customizations: [hostCustomization.id],
			}]);
		});

		test('adds rich Markdown plan guidance with the exact current chat link when enabled', async () => {
			setupSession();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostMarkdownPlanRichLinksEnabledConfigKey]: true },
			});

			const peerChatUri = buildChatUri(sessionUri, 'peer-plan');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())), { title: 'Plan chat' });

			sideEffects.handleAction(peerChatUri, chatTurnStarted('turn-1', 'Create a plan', '2025-01-01T00:00:00.000Z'));
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual(!URI.isUri(sendContext) ? sendContext?.hostInstructions : undefined, [[
				'<rich_plan_markdown>',
				'When creating or editing a Markdown plan document, use these formats when the exact target is known:',
				'- Use canonical HTTPS links for GitHub issues and pull requests.',
				'- Use `commit://<sha>` for commits in the current Git repository.',
				'- Preserve exact `agent-host-session://...` links returned by session and chat tools when referring to sessions, chats, or subagents. Do not construct these links yourself.',
				'- Link to the current chat as [Current chat](agent-host-session://mock/session-1?chat=peer-plan).',
				'- Use `- [ ] :running: Description` for a task that is actively running, `- [ ]` for a pending task, and `- [x]` for a completed task.',
				'- Keep link labels meaningful so the document remains readable without rich rendering.',
				'</rich_plan_markdown>',
			].join('\n')]);
			assert.strictEqual(agent.sendMessageCalls[0].prompt, 'Create a plan');
		});

		test('links the current chat in Markdown plan guidance for a peer whose chat id is `default`', async () => {
			setupSession();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostMarkdownPlanRichLinksEnabledConfigKey]: true },
			});
			// A peer whose shaped chat id is `default` is addressed by its full URI, never by the default chat's bare link.
			const recreatedDefaultIdPeer = URI.parse(defaultChatUri).with({ query: 'peer=1' }).toString();
			stateManager.addChat(sessionUri.toString(), recreatedDefaultIdPeer, creationTimeChatStorageResource(sessionUri.toString(), recreatedDefaultIdPeer, defaultChatUri), { title: 'Plan chat' });

			sideEffects.handleAction(recreatedDefaultIdPeer, chatTurnStarted('turn-1', 'Create a plan', '2025-01-01T00:00:00.000Z'));
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			const instructions = !URI.isUri(sendContext) ? sendContext?.hostInstructions?.join('\n') : undefined;
			assert.deepStrictEqual({ hasGuidance: instructions?.includes('<rich_plan_markdown>'), hasCurrentChat: instructions?.includes('Current chat') }, { hasGuidance: true, hasCurrentChat: true });
		});

		test('adds terminal command guidance for a terminal surface', async () => {
			setupSession(undefined, withChatSurfaceMeta(undefined, { surface: 'terminal', shellType: 'pwsh', osName: 'Windows' }));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'Stop a process', '2025-01-01T00:00:00.000Z'));
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual(!URI.isUri(sendContext) ? sendContext?.hostInstructions : undefined, [[
				'<terminal_chat>',
				'You specialize in the command line. Help the user craft a command to run.',
				'- You\'re targeting Windows.',
				'- The active shell is pwsh.',
				'- Prefer single-line commands. Omit explanations unless the command is complex; then be concise.',
				'- Always put each command in its own fenced Markdown code block using triple backticks, never in plain text or inline code. Use the shell type as the code block language when known.',
				'- Use `{placeholder_text}` for required replacement text that the user did not provide.',
				'- Prefer idiomatic PowerShell: use `Stop-Process` or `Get-NetTCPConnection` instead of `kill` or `lsof`.',
				'- Prefer cross-platform PowerShell and use Unix utilities only when PowerShell has no equivalent.',
				'- Do not try to accomplish the task yourself, instead provide a pwsh command to run.',
				'- Avoid extraneous steps or context-gathering prior to providing the command, unless context is required to resolve ambiguity.',
				'</terminal_chat>',
			].join('\n')]);
		});

		test('prepares the workspace snapshot for a host-started first turn before the send path', async () => {
			enableWorkspaceSnapshot(stateManager);
			const repository = URI.file('/repo');
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'copilotcli',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: [repository.toString()],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const diskFileService = createInMemoryFileService(disposables, Schemas.file);
			await diskFileService.writeFile(URI.joinPath(repository, 'meta.json'), VSBuffer.fromString(''));
			const telemetry = new CapturingTelemetryService();
			let turnService: IAgentHostTurnService | undefined;
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [repository],
				fileService: diskFileService,
				onDidCreateTurnService: service => turnService = service,
			}, undefined, telemetry);
			disposables.add(localSideEffects.registerProgressListener(agent));

			// The path `send_message`, `create_session`, and automations use: a server-dispatched ChatTurnStarted.
			// `preparation: 'prepared'` means preparation had started before the outgoing-turn contribution ran.
			turnService!.startTurnMessage(URI.parse(defaultChatUri), { text: 'Bump the version to 2', origin: { kind: MessageKind.Agent } });
			await waitForSendMessageCalls(1);

			const snapshotEvent = telemetry.events.find(event => event.eventName === 'agentHost.workspaceSnapshot')?.data as { preparation?: string; includedRootCount?: number } | undefined;
			assert.deepStrictEqual({ preparation: snapshotEvent?.preparation, included: snapshotEvent?.includedRootCount }, { preparation: 'prepared', included: 1 });
		});

		test('offers the workspace snapshot again when the first turn is cancelled before reaching the provider', async () => {
			enableWorkspaceSnapshot(stateManager);
			const repository = URI.file('/repo');
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'copilotcli',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: [repository.toString()],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const diskFileService = createInMemoryFileService(disposables, Schemas.file);
			await diskFileService.writeFile(URI.joinPath(repository, 'meta.json'), VSBuffer.fromString(''));
			// Hold the first turn at its turn-start checkpoint, after the outgoing-turn contributions and before the final cancellation check.
			const firstCapture = new DeferredPromise<void>();
			let captures = 0;
			const checkpointService: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async () => { if (captures++ === 0) { await firstCapture.p; } },
			};
			const telemetry = new CapturingTelemetryService();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [repository],
				fileService: diskFileService,
			}, undefined, telemetry, new FakeChangesetService(), undefined, checkpointService);
			disposables.add(localSideEffects.registerProgressListener(agent));
			const startTurn = (turnId: string) => {
				const action = chatTurnStarted(turnId, 'Bump the version to 2', '2025-01-01T00:00:00.000Z');
				stateManager.dispatchServerAction(defaultChatUri, action);
				localSideEffects.handleAction(defaultChatUri, action);
			};
			const reportedSnapshots = () => telemetry.events.filter(event => event.eventName === 'agentHost.workspaceSnapshot').length;

			startTurn('turn-1');
			await timeout(10);
			// As AgentService does for a client action: apply it, then run its side effects.
			const cancel = { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 } as const;
			stateManager.dispatchClientAction(defaultChatUri, cancel, { clientId: 'test', clientSeq: 1 });
			localSideEffects.handleAction(defaultChatUri, cancel);
			firstCapture.complete();
			await timeout(0);
			const afterCancel = { sends: agent.sendMessageCalls.length, reported: reportedSnapshots() };

			startTurn('turn-2');
			await waitForSendMessageCalls(1);
			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			const snapshot = resolveAgentHostInstructions(sendContext)?.find(instruction => instruction.startsWith('<workspace_info>'));
			assert.deepStrictEqual({ afterCancel, snapshotSent: snapshot !== undefined, reported: reportedSnapshots() }, {
				afterCancel: { sends: 0, reported: 0 },
				snapshotSent: true,
				reported: 1,
			});
		});

		test('prepares the workspace snapshot for a provider turn queued behind a local command before the send path', async () => {
			enableWorkspaceSnapshot(stateManager);
			const repository = URI.file('/repo');
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'copilotcli',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: [repository.toString()],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const diskFileService = createInMemoryFileService(disposables, Schemas.file);
			await diskFileService.writeFile(URI.joinPath(repository, 'meta.json'), VSBuffer.fromString(''));
			const telemetry = new CapturingTelemetryService();
			// `/rename` persists the new title, so it needs a real session database.
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [repository],
				fileService: diskFileService,
			}, undefined, telemetry);
			disposables.add(localSideEffects.registerProgressListener(agent));
			// As AgentService does for a client action: apply it, then run its side effects.
			const dispatchClient = (action: ChatAction, clientSeq: number) => {
				stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq });
				localSideEffects.handleAction(defaultChatUri, action);
			};

			dispatchClient(chatTurnStarted('rename', '/rename Version bump', '2025-01-01T00:00:00.000Z'), 1);
			// Queued while the local command runs, so the queue drains it from the command's turn end.
			dispatchClient({ type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id: 'queued', message: { text: 'Bump the version to 2', origin: { kind: MessageKind.User } } }, 2);
			await waitForSendMessageCalls(1);

			const snapshotEvent = telemetry.events.find(event => event.eventName === 'agentHost.workspaceSnapshot')?.data as { preparation?: string; includedRootCount?: number } | undefined;
			assert.deepStrictEqual({
				prompt: agent.sendMessageCalls[0].prompt,
				preparation: snapshotEvent?.preparation,
				included: snapshotEvent?.includedRootCount,
			}, { prompt: 'Bump the version to 2', preparation: 'prepared', included: 1 });
		});

		test('snapshots the worktree created for the first send, not the folder in session state', async () => {
			enableWorkspaceSnapshot(stateManager);
			const repository = URI.file('/repo');
			const worktree = URI.file('/worktrees/repo-agent');
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'copilotcli',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: [repository.toString()],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const diskFileService = createInMemoryFileService(disposables, Schemas.file);
			await diskFileService.writeFile(URI.joinPath(repository, 'repo-only.ts'), VSBuffer.fromString(''));
			await diskFileService.writeFile(URI.joinPath(worktree, 'meta.json'), VSBuffer.fromString(''));
			const worktreeIsolation = disposables.add(new FirstSendWorktreeIsolation());
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [worktreeIsolation.create(AgentSession.id(sessionUri), worktree)],
				worktreeIsolation,
				fileService: diskFileService,
			});
			disposables.add(localSideEffects.registerProgressListener(agent));
			// Model selection is a provider round-trip; the snapshot is prepared alongside it.
			agent.chats.changeAgent = () => timeout(0);

			const turnStarted = chatTurnStarted('turn-1', 'Bump the version to 2', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchServerAction(defaultChatUri, turnStarted);
			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			const snapshot = resolveAgentHostInstructions(sendContext)?.find(instruction => instruction.startsWith('<workspace_info>'));
			assert.strictEqual(snapshot?.split('```text\n')[1].split('\n```')[0], `${JSON.stringify(worktree.fsPath).slice(1, -1)}\nmeta.json`);
		});

		test('adds focused edit guidance for an editor inline-chat surface', async () => {
			setupSession(undefined, withChatSurfaceMeta(undefined, { surface: 'editorInline', languageId: 'typescript' }));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'Rename the function', '2025-01-01T00:00:00.000Z'));
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.deepStrictEqual(!URI.isUri(sendContext) ? sendContext?.hostInstructions : undefined, [[
				'<editor_inline_chat>',
				'You specialize in focused inline edits. Make the requested change directly.',
				'- Edit only the file attached as the current editor context. Do not create, delete, or modify other files.',
				'- Make the smallest edit that satisfies the request; preserve surrounding style and indentation.',
				'- Focus on the user\'s selected range when one is provided.',
				'- The <editor_inline_context> block is current, authoritative source. When it contains enough context for the requested edit, edit directly without reading or viewing the file first.',
				'- Avoid broad repository exploration or context-gathering unless required to resolve ambiguity.',
				'- After making the edit, stop; do not run tests, builds, linters, or other verification, and never summarize the change.',
				'- Produce the edit directly rather than explaining it or writing a tutorial.',
				'- The file\'s language is typescript.',
				'</editor_inline_chat>',
			].join('\n')]);
		});

		test('passes the dispatching client id and type to sendMessage', async () => {
			setupSession();
			const action: ChatAction = chatTurnStarted('turn-1', 'hello world', '2025-01-01T00:00:00.000Z');
			sideEffects.handleAction(defaultChatUri, action, 'client-B', AgentHostClientType.EditorWindow);

			await waitForSendMessageCalls(1);

			assert.deepStrictEqual(agent.sendMessageCalls, [{
				session: URI.parse(sessionUri.toString()),
				prompt: 'hello world',
				attachments: undefined,
				chat: URI.parse(defaultChatUri),
				senderClientId: 'client-B',
				clientType: 'editor_window',
			}]);
		});

		test('logs telemetry when sending a direct user message', () => {
			setupSession();
			const activeClientAction: SessionAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'test-client',
					tools: [{ name: 'testTool', inputSchema: { type: 'object' } }],
					customizations: [{ type: CustomizationType.Plugin, id: customizationId('file:///customizations/SKILL.md'), uri: 'file:///customizations/SKILL.md', name: 'Test Skill', }]
				},
			};
			stateManager.dispatchClientAction(sessionUri.toString(), activeClientAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(sessionUri.toString(), activeClientAction);
			const fileUri = URI.file('/workspace/direct.ts');
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello world', origin: { kind: MessageKind.User }, attachments: [{ type: MessageAttachmentKind.Resource, uri: fileUri.toString(), label: 'direct.ts', displayKind: 'document' }] },
			}, 'client-agents', {
				clientType: AgentHostClientType.AgentsWindow,
				connectionKind: AgentHostClientConnectionKind.DevTunnel,
				transportKind: AgentHostTransportKind.WebSocket,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			});

			assert.deepStrictEqual(telemetryService.events, [{
				eventName: 'agentHost.userMessageSent',
				data: {
					provider: 'mock',
					isOtelEnabled: false,
					hostLaunchKind: 'vscode_main_process',
					initiatorClientId: 'client-agents',
					initiatorClientType: 'agents_window',
					initiatorConnectionKind: 'dev_tunnel',
					initiatorTransportKind: 'websocket',
					agentSessionId: 'session-1',
					chatSessionId: getTelemetryChatSessionId(defaultChatUri),
					turnId: 'turn-1',
					source: 'direct',
					messageOriginKind: 'user',
					messageActorKind: 'user',
					isSubagentSession: false,
					turnCount: 0,
					activeClientId: 'test-client',
					activeClientToolCount: 1,
					activeClientCustomizationCount: 1,
					attachmentCount: 1,
				},
			}]);
		});

		test('parses protocol attachment URI strings before passing them to the agent', async () => {
			setupSession();
			const fileUri = URI.file('/workspace/test.ts');
			const action: ChatAction = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello world', origin: { kind: MessageKind.User }, attachments: [{ type: MessageAttachmentKind.Resource, uri: fileUri.toString(), label: 'test.ts', displayKind: 'document' }] },
			};

			sideEffects.handleAction(defaultChatUri, action);
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual(agent.sendMessageCalls, [{
				session: URI.parse(sessionUri.toString()),
				prompt: 'hello world',
				attachments: [{ type: MessageAttachmentKind.Resource, uri: fileUri.toString(), label: 'test.ts', displayKind: 'document' }],
				chat: URI.parse(defaultChatUri),
			}]);
		});

		test('passes protocol selection attachment range straight through to the agent', async () => {
			setupSession();
			const fileUri = URI.file('/workspace/selection.ts');
			const action: ChatAction = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'hello world',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Resource,
						uri: fileUri.toString(),
						label: 'selection.ts',
						displayKind: 'selection',
						selection: {
							range: {
								start: { line: 2, character: 3 },
								end: { line: 4, character: 5 }
							}
						}
					}]
				},
			};

			sideEffects.handleAction(defaultChatUri, action);
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual(agent.sendMessageCalls, [{
				session: URI.parse(sessionUri.toString()),
				prompt: 'hello world',
				attachments: [{
					type: MessageAttachmentKind.Resource,
					uri: fileUri.toString(),
					label: 'selection.ts',
					displayKind: 'selection',
					selection: {
						range: {
							start: { line: 2, character: 3 },
							end: { line: 4, character: 5 },
						},
					},
				}],
				chat: URI.parse(defaultChatUri),
			}]);
		});

		test('resolves chat attachments that reference another session', async () => {
			setupSession();
			const otherSessionUri = AgentSession.uri('mock', 'session-2');
			stateManager.createSession({
				resource: otherSessionUri.toString(),
				provider: 'mock',
				title: 'Other',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(otherSessionUri.toString()),
			});
			stateManager.dispatchServerAction(otherSessionUri.toString(), { type: ActionType.SessionReady });
			stateManager.seedDefaultChatTurns(otherSessionUri.toString(), [{
				id: 'other-turn',
				state: TurnState.Complete,
				message: { text: 'Cross session memory', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'response', content: 'Recalled across sessions' }],
				usage: undefined,
			}]);

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'read another session',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: otherSessionUri.toString(),
						endTurn: 'other-turn',
						label: 'Other session',
					}],
				},
			});

			await waitForSendMessageCalls(1);
			const attachment = agent.sendMessageCalls[0].attachments?.[0];
			assert.deepStrictEqual({
				type: attachment?.type,
				hasUser: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('User: Cross session memory'),
				hasAssistant: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('Assistant: Recalled across sessions'),
			}, {
				type: MessageAttachmentKind.Simple,
				hasUser: true,
				hasAssistant: true,
			});
		});

		test('links a chat attachment by its owner\'s recorded default chat, not by the URI shape', async () => {
			setupSession();
			const otherSessionUri = AgentSession.uri('mock', 'session-2');
			const recordedDefault = buildChatUri(otherSessionUri.toString(), 'main');
			const defaultIdPeer = buildDefaultChatUri(otherSessionUri.toString());
			const peer = buildChatUri(otherSessionUri.toString(), 'peer');
			stateManager.createSession({
				resource: otherSessionUri.toString(),
				provider: 'mock',
				title: 'Other',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: recordedDefault,
			});
			stateManager.dispatchServerAction(otherSessionUri.toString(), { type: ActionType.SessionReady });
			for (const chat of [defaultIdPeer, peer]) {
				stateManager.addChat(otherSessionUri.toString(), chat, creationTimeChatStorageResource(otherSessionUri.toString(), chat, recordedDefault), { title: 'Peer' });
			}

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'read other chats',
					origin: { kind: MessageKind.User },
					attachments: [recordedDefault, defaultIdPeer, peer].map(resource => ({ type: MessageAttachmentKind.Chat, resource, label: 'Other chat' })),
				},
			});

			await waitForSendMessageCalls(1);
			const links = agent.sendMessageCalls[0].attachments?.map(attachment => attachment.type === MessageAttachmentKind.Simple ? /agent-host-session:\/\/[\w./?=%-]*[\w/=%-]/.exec(attachment.modelRepresentation ?? '')?.[0] : undefined);
			assert.deepStrictEqual(links, [
				'agent-host-session://mock/session-2',
				`agent-host-session://mock/session-2?chat=${encodeURIComponent(defaultIdPeer)}`,
				'agent-host-session://mock/session-2?chat=peer',
			]);
		});

		test('degrades to a no-excerpt pointer when the referenced chat is unresolvable', async () => {
			setupSession();
			const missingSessionUri = AgentSession.uri('mock', 'missing');
			const resolvingSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				// Mirrors agentService._resolveChatAttachmentTurns throwing
				// ProtocolError(AHP_SESSION_NOT_FOUND) for a cross-session
				// reference this host cannot restore.
				resolveChatAttachmentTurns: async () => { throw new Error('AHP_SESSION_NOT_FOUND'); },
			});
			resolvingSideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'read a stale reference',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: missingSessionUri.toString(),
						endTurn: 'gone-turn',
						label: 'Stale chat',
					}],
				},
			});

			await waitForSendMessageCalls(1);
			const attachment = agent.sendMessageCalls[0].attachments?.[0];
			// A stale/unreachable reference must not fail the turn: it resolves to
			// a pointer with no excerpt and the endTurn pin is dropped.
			assert.deepStrictEqual({
				type: attachment?.type,
				label: attachment?.label,
				noExcerpt: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('has no transcript content up to the selected turn'),
			}, {
				type: MessageAttachmentKind.Simple,
				label: 'Stale chat',
				noExcerpt: true,
			});
		});

		test('awaits hydrated turns when resolving a chat attachment', async () => {
			setupSession();
			const sourceTurn: Turn = {
				id: 'source-turn',
				state: TurnState.Complete,
				message: { text: 'Remember X', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'response', content: 'Remembered' }],
				usage: undefined,
			};
			const resolvingSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveChatAttachmentTurns: async () => [sourceTurn],
			});
			resolvingSideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'What was remembered?',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: sessionUri.toString(),
						endTurn: sourceTurn.id,
						label: 'Earlier chat',
					}],
				},
			});

			await waitForSendMessageCalls(1);
			const attachment = agent.sendMessageCalls[0].attachments?.[0];
			assert.deepStrictEqual({
				type: attachment?.type,
				hasUser: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('User: Remember X'),
				hasAssistant: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('Assistant: Remembered'),
			}, {
				type: MessageAttachmentKind.Simple,
				hasUser: true,
				hasAssistant: true,
			});
		});

		test('pins the latest completed turn when a chat attachment omits endTurn', async () => {
			setupSession();
			const olderTurn: Turn = {
				id: 'older-turn',
				state: TurnState.Complete,
				message: { text: 'Remember X', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'r1', content: 'Remembered X' }],
				usage: undefined,
			};
			const latestTurn: Turn = {
				id: 'latest-turn',
				state: TurnState.Complete,
				message: { text: 'Remember Z', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'r2', content: 'Remembered Z' }],
				usage: undefined,
			};
			const resolvingSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveChatAttachmentTurns: async () => [olderTurn, latestTurn],
			});
			resolvingSideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'What was remembered?',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: sessionUri.toString(),
						label: 'Earlier chat',
					}],
				},
			});

			await waitForSendMessageCalls(1);
			const attachment = agent.sendMessageCalls[0].attachments?.[0];
			// No endTurn pin, so the whole retained transcript resolves — including
			// the latest completed turn.
			assert.deepStrictEqual({
				type: attachment?.type,
				hasOlder: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('Assistant: Remembered X'),
				hasLatest: attachment?.type === MessageAttachmentKind.Simple && attachment.modelRepresentation?.includes('Assistant: Remembered Z'),
			}, {
				type: MessageAttachmentKind.Simple,
				hasOlder: true,
				hasLatest: true,
			});
		});

		test('rejects chat attachments whose endTurn is missing from the retained transcript', async () => {
			setupSession();
			stateManager.seedDefaultChatTurns(sessionUri.toString(), [{
				id: 'source-turn',
				state: TurnState.Complete,
				message: { text: 'Remember X', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'response', content: 'Remembered' }],
				usage: undefined,
			}]);

			const error = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, envelope =>
				envelope.action.type === ActionType.ChatError && envelope.channel === defaultChatUri));
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'What was remembered?',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: sessionUri.toString(),
						endTurn: 'missing-turn',
						label: 'Earlier chat',
					}],
				},
			});

			const envelope = await error;
			assert.deepStrictEqual({
				sendMessageCalls: agent.sendMessageCalls.length,
				errorType: envelope.action.type === ActionType.ChatError ? envelope.action.part.error.errorType : undefined,
				resumable: envelope.action.type === ActionType.ChatError ? envelope.action.part.resumable : undefined,
			}, {
				sendMessageCalls: 0,
				errorType: 'sendFailed',
				resumable: undefined,
			});
		});

		test('rejects chat attachments whose endTurn is still active', async () => {
			setupSession();
			const peerChatUri = buildChatUri(sessionUri.toString(), 'peer-1');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });
			stateManager.dispatchClientAction(peerChatUri, chatTurnStarted('active-turn', 'Remember X', '2025-01-01T00:00:00.000Z'), { clientId: 'test', clientSeq: 1 });

			const error = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, envelope =>
				envelope.action.type === ActionType.ChatError && envelope.channel === defaultChatUri));
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: 'What was remembered?',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Chat,
						resource: peerChatUri,
						endTurn: 'active-turn',
						label: 'Earlier chat',
					}],
				},
			});

			const envelope = await error;
			assert.deepStrictEqual({
				sendMessageCalls: agent.sendMessageCalls.length,
				errorType: envelope.action.type === ActionType.ChatError ? envelope.action.part.error.errorType : undefined,
			}, {
				sendMessageCalls: 0,
				errorType: 'sendFailed',
			});
		});

		test('dispatches session/error when no agent is found', async () => {
			setupSession();
			const emptyAgents = observableValue<readonly IAgent[]>('agents', []);
			const noAgentSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => undefined,
				agents: emptyAgents,
				sessionDataService: {} as ISessionDataService,
			});

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			noAgentSideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

			const errorAction = envelopes.find(e => e.action.type === ActionType.ChatError);
			assert.ok(errorAction, 'should dispatch session/error');
		});

		test('rejects a turn on an archived session without calling the agent', () => {
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			});

			const errorAction = envelopes.find(e => e.action.type === ActionType.ChatError);
			assert.ok(errorAction, 'should dispatch a chat error for an archived session');
			assert.deepStrictEqual(agent.sendMessageCalls, []);
		});

		test('rejects a turn on a read-only chat without calling the agent', () => {
			setupSession();
			// A read-only peer chat (e.g. a subagent worker) on a non-archived
			// session — enforcement keys off the chat's interactivity, not archived.
			const readOnlyChat = buildChatUri(sessionUri, 'peer-ro');
			stateManager.addChat(sessionUri.toString(), readOnlyChat, creationTimeChatStorageResource(sessionUri.toString(), readOnlyChat, buildDefaultChatUri(sessionUri.toString())), { interactivity: ChatInteractivity.ReadOnly });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(readOnlyChat, {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			});

			const errorAction = envelopes.find(e => e.action.type === ActionType.ChatError);
			assert.ok(errorAction, 'should dispatch a chat error for a read-only chat');
			assert.deepStrictEqual(agent.sendMessageCalls, []);
		});
	});

	// ---- handleAction: first-turn materialization failure ---------------

	suite('handleAction — first-turn materialization failure', () => {
		/**
		 * Create a provisional (not-yet-materialized) session: no `SessionReady`
		 * (so lifecycle stays `Creating`) and a deferred `SessionAdded` — mirroring
		 * how the agent host creates a session whose worktree/SDK setup happens on
		 * the first `sendMessage`.
		 */
		function setupProvisionalSession(isEphemeral = false): void {
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				...(isEphemeral ? { _meta: withEphemeralSessionMeta(undefined, true) } : {}),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			}, { emitNotification: false });
		}

		test('surfaces a failed provisional first turn as a terminal creation failure', async () => {
			setupProvisionalSession();
			agent.sendMessageError = new Error('git -c exited with code 128: fatal: invalid reference: main');

			// Reduce the turn start (as the client would) so the chat has an
			// active turn for the subsequent ChatError to terminate, then invoke
			// the side effects that drive `sendMessage`.
			const turnStarted = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			const notifications: INotification[] = [];
			disposables.add(stateManager.onDidEmitNotification(n => notifications.push(n)));

			sideEffects.handleAction(defaultChatUri, turnStarted);

			// Wait for the async send rejection + catch handling to run.
			await waitForState(stateManager, () => envelopes.some(e => e.action.type === ActionType.SessionCreationFailed) || undefined);

			const sessionAdded = notifications.find(n => n.type === 'root/sessionAdded');
			assert.deepStrictEqual({
				chatError: envelopes.some(e => e.action.type === ActionType.ChatError),
				creationFailed: envelopes.some(e => e.action.type === ActionType.SessionCreationFailed),
				lifecycle: stateManager.getSessionState(sessionUri.toString())?.lifecycle,
				sessionAddedWithError: !!sessionAdded && (sessionAdded.summary.status & SessionStatus.Error) === SessionStatus.Error,
			}, {
				chatError: true,
				creationFailed: true,
				lifecycle: SessionLifecycle.Failed,
				sessionAddedWithError: true,
			});
		});

		test('surfaces a working directory resolution failure without calling the agent', async () => {
			setupProvisionalSession();
			const resolutionError = new Error('The isolated worktree could not be restored');
			const resolvingSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: {} as ISessionDataService,
				resolveWorkingDirectoryBeforeSend: async () => { throw resolutionError; },
			});
			const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			resolvingSideEffects.handleAction(defaultChatUri, turnStarted);

			await waitForState(stateManager, () => envelopes.some(e => e.action.type === ActionType.SessionCreationFailed) || undefined);

			assert.deepStrictEqual({
				chatError: envelopes.some(e => e.action.type === ActionType.ChatError),
				creationFailed: envelopes.some(e => e.action.type === ActionType.SessionCreationFailed),
				lifecycle: stateManager.getSessionState(sessionUri.toString())?.lifecycle,
				sendMessageCalls: agent.sendMessageCalls,
			}, {
				chatError: true,
				creationFailed: true,
				lifecycle: SessionLifecycle.Failed,
				sendMessageCalls: [],
			});
		});

		test('captures the turn start before sending the message', async () => {
			setupProvisionalSession();
			const workingDirectory = URI.file('/wd');
			const captureStarted = new DeferredPromise<void>();
			const releaseCapture = new DeferredPromise<void>();
			const captures: Array<{ session: string; turnId: string; workingDirectories: readonly string[] | undefined }> = [];
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async (session, _chat, turnId, workingDirectories) => {
					captures.push({ session: session.toString(), turnId, workingDirectories: workingDirectories?.map(uri => uri.toString()) });
					captureStarted.complete();
					await releaseCapture.p;
				},
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [workingDirectory],
			}, undefined, NullTelemetryService, undefined, undefined, checkpoints);
			const turnStarted = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });

			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await captureStarted.p;
			assert.deepStrictEqual(agent.sendMessageCalls, []);

			const didSendMessage = Event.toPromise(agent.onDidSendMessage);
			releaseCapture.complete();
			await didSendMessage;

			assert.deepStrictEqual(captures, [{
				session: sessionUri.toString(),
				turnId: 'turn-1',
				workingDirectories: [workingDirectory.toString()],
			}]);
		});

		test('skips turn-start checkpoint capture for an ephemeral session', async () => {
			setupProvisionalSession(true);
			let captureCount = 0;
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async () => { captureCount++; },
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [URI.file('/wd')],
			}, undefined, NullTelemetryService, undefined, undefined, checkpoints);
			const turnStarted = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });

			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForSendMessageCalls(1);

			assert.strictEqual(captureCount, 0);
		});

		test('client cancellation discards the pending turn start', async () => {
			setupProvisionalSession();
			const discarded = new DeferredPromise<void>();
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				discardTurnStartCheckpoint: async (session, chat, turnId) => {
					assert.deepStrictEqual({ session: session.toString(), chat: chat.toString(), turnId }, {
						session: sessionUri.toString(),
						chat: defaultChatUri,
						turnId: 'turn-1',
					});
					discarded.complete();
				},
			};
			createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, undefined, undefined, checkpoints);

			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 0,
			}, { clientId: 'test', clientSeq: 1 });
			await discarded.p;
		});

		test('discards a turn-start checkpoint for an ephemeral session', async () => {
			setupProvisionalSession(true);
			let discardCount = 0;
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				discardTurnStartCheckpoint: async () => { discardCount++; },
			};
			createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, undefined, undefined, checkpoints);

			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 0,
			}, { clientId: 'test', clientSeq: 1 });
			await new Promise(resolve => setTimeout(resolve));

			assert.strictEqual(discardCount, 1);
		});

		test('a cancellation that arrives after its chat left the registry discards the checkpoint of the recorded owner', async () => {
			const hiddenOwners = new Set<string>();
			const localStateManager = disposables.add(new class extends AgentHostStateManager {
				override getChatOwner(chat: string): string | undefined {
					return hiddenOwners.has(chat) ? undefined : super.getChatOwner(chat);
				}
			}(new NullLogService()));
			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			}, { emitNotification: false });
			const discarded: { session: string; turnId: string }[] = [];
			createTestSideEffects(disposables, localStateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, undefined, undefined, {
				...NULL_CHECKPOINT_SERVICE,
				discardTurnStartCheckpoint: async (session, _chat, turnId) => { discarded.push({ session: session.toString(), turnId }); },
			});

			localStateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 }, { clientId: 'test', clientSeq: 1 });
			hiddenOwners.add(defaultChatUri);
			localStateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'turn-2', duration: 0 }, { clientId: 'test', clientSeq: 2 });
			await timeout(0);

			assert.deepStrictEqual(discarded, [
				{ session: sessionUri.toString(), turnId: 'turn-1' },
				{ session: sessionUri.toString(), turnId: 'turn-2' },
			]);
		});

		test('cancellation before send skips turn-start capture', async () => {
			setupProvisionalSession();
			let captureCount = 0;
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnStartCheckpoint: async () => { captureCount++; },
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [URI.file('/wd')],
			}, undefined, NullTelemetryService, undefined, undefined, checkpoints);
			const cancelled = {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 0,
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, cancelled, { clientId: 'test', clientSeq: 1 });
			const started = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;

			localSideEffects.handleAction(defaultChatUri, started);
			await timeout(0);

			assert.deepStrictEqual({ captureCount, sendMessageCalls: agent.sendMessageCalls }, {
				captureCount: 0,
				sendMessageCalls: [],
			});
		});

		test('a first turn cancelled during working-directory resolution announces the provisional session without sending', async () => {
			setupProvisionalSession();
			const resolving = new DeferredPromise<void>();
			const resolved = new DeferredPromise<readonly URI[]>();
			const announced = new DeferredPromise<{ session: string; workingDirectories: string[] | undefined }>();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: () => {
					resolving.complete();
					return resolved.p;
				},
				announceUnsentProvisionalSession: ({ session, workingDirectories }) => announced.complete({ session, workingDirectories: workingDirectories?.map(uri => uri.toString()) }),
			});
			const started = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, started, { clientId: 'test', clientSeq: 1 });

			localSideEffects.handleAction(defaultChatUri, started);
			await resolving.p;
			stateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 }, { clientId: 'test', clientSeq: 2 });
			resolved.complete([URI.file('/repo.worktrees/feature')]);

			assert.deepStrictEqual({
				announced: await announced.p,
				sendMessageCalls: agent.sendMessageCalls,
				lifecycle: stateManager.getSessionState(sessionUri.toString())?.lifecycle,
			}, {
				announced: { session: sessionUri.toString(), workingDirectories: [URI.file('/repo.worktrees/feature').toString()] },
				sendMessageCalls: [],
				lifecycle: SessionLifecycle.Creating,
			});
		});

		test('AgentSideEffects owns exactly one ChatError when an already-ready session send rejects', async () => {
			setupSession(); // dispatches SessionReady -> lifecycle Ready
			agent.sendMessageError = new Error('transient send failure');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			});

			await waitForState(stateManager, () => envelopes.some(e => e.action.type === ActionType.ChatError) || undefined);

			const chatError = envelopes.find(e => e.action.type === ActionType.ChatError)?.action;
			assert.deepStrictEqual({
				chatErrors: envelopes.filter(e => e.action.type === ActionType.ChatError).length,
				errorMessage: chatError?.type === ActionType.ChatError ? chatError.part.error.message : undefined,
				creationFailed: envelopes.some(e => e.action.type === ActionType.SessionCreationFailed),
				lifecycle: stateManager.getSessionState(sessionUri.toString())?.lifecycle,
			}, {
				chatErrors: 1,
				errorMessage: 'transient send failure',
				creationFailed: false,
				lifecycle: SessionLifecycle.Ready,
			});
		});

		test('does not duplicate a Codex provider-owned failure when sendMessage resolves', async () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			const originalSendMessage = agent.sendMessage.bind(agent);
			agent.sendMessage = async (...args) => {
				await originalSendMessage(...args);
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: { type: ActionType.ChatError, turnId: 'turn-1', duration: 1, part: createErrorResponsePart({ errorType: 'CodexMaterializeFailed', message: 'workspace root rejected' }) },
				});
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: chatTurnComplete('turn-1', 1),
				});
			};

			const turnStarted = {
				type: ActionType.ChatTurnStarted,
				startedAt: '2025-01-01T00:00:00.000Z',
				turnId: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			} as const;
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, turnStarted);
			await waitForState(stateManager, () => envelopes.some(e => e.action.type === ActionType.ChatTurnComplete) || undefined);

			assert.deepStrictEqual(
				envelopes
					.filter(e => e.action.type === ActionType.ChatError || e.action.type === ActionType.ChatTurnComplete)
					.map(e => e.action.type),
				[ActionType.ChatError, ActionType.ChatTurnComplete],
			);
		});
	});

	// ---- handleAction: generic /rename slash command ---------------------

	suite('handleAction — /rename slash command', () => {

		// `/rename` persists the new title, so these tests need a session data
		// service whose `openDatabase` actually returns a database (the default
		// null service throws).
		function createRenameSideEffects(initialTitleGenerationStrategy: AutomaticTitleGenerationStrategy = 'deferred'): AgentSideEffects {
			return createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(),
				initialTitleGenerationStrategy,
			});
		}

		test('redirects /rename to a title change and completes the turn without calling the agent', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects();
			const action: ChatAction = chatTurnStarted('turn-1', '/rename Renamed Session', '2025-01-01T00:00:00.000Z');
			// Mirror production: the reducer applies the turn, then side effects run.
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(defaultChatUri, action);
			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.sendMessageCalls, []);
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.title, 'Renamed Session');
			assert.strictEqual(stateManager.getActiveTurnId(sessionUri.toString()), undefined);
			const part = state?.turns.at(-1)?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.Markdown);
			assert.strictEqual(part?.kind === ResponsePartKind.Markdown ? part.content : undefined, 'Renamed: Renamed Session');
		});

		test('/rename without a title completes the turn and leaves the title unchanged', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects();
			const action: ChatAction = chatTurnStarted('turn-1', '/rename', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(defaultChatUri, action);
			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.sendMessageCalls, []);
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.title, 'Test');
		});

		test('/rename updates both the session and default chat title once multi-chat', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects();
			stateManager.addChat(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), creationTimeChatStorageResource(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });
			const action: ChatAction = chatTurnStarted('turn-rename', '/rename Renamed Default', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(defaultChatUri, action);
			await timeout(10);

			const state = stateManager.getSessionState(sessionUri.toString());
			assert.deepStrictEqual({
				sessionTitle: state?.title,
				defaultChatTitle: state?.chats.find(chat => chat.resource === defaultChatUri)?.title,
			}, {
				sessionTitle: 'Renamed Default',
				defaultChatTitle: 'Renamed Default',
			});
			assert.strictEqual(stateManager.getActiveTurnId(sessionUri.toString()), undefined);
		});

		test('peer /rename synchronously suppresses the automatic rename reminder', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects('activeAgent');
			const peerChat = buildChatUri(sessionUri.toString(), 'peer-rename');
			stateManager.addChat(sessionUri.toString(), peerChat, creationTimeChatStorageResource(sessionUri.toString(), peerChat, buildDefaultChatUri(sessionUri.toString())), { title: 'Automatic peer title' });
			renameSideEffects.markTitleAuto(sessionUri.toString(), peerChat, 'Automatic peer title');
			const renameAction: ChatAction = chatTurnStarted('turn-rename', '/rename User Peer Title', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(peerChat, renameAction, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(peerChat, renameAction);
			await waitForState(stateManager, () => (
				stateManager.getChatState(peerChat)?.title === 'User Peer Title'
				&& stateManager.getActiveTurnId(peerChat) === undefined
			) || undefined);

			const followUpAction: ChatAction = chatTurnStarted('turn-follow-up', 'Continue', '2025-01-01T00:00:01.000Z');
			stateManager.dispatchClientAction(peerChat, followUpAction, { clientId: 'test', clientSeq: 2 });
			renameSideEffects.handleAction(peerChat, followUpAction);
			await waitForSendMessageCalls(1);

			assert.strictEqual(agent.sendMessageCalls[0].prompt, 'Continue');
		});

		test('automatic rename guidance is transient context and never changes the user prompt', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects('activeAgent');
			renameSideEffects.markTitleAuto(sessionUri.toString(), undefined, 'Automatic title');
			const action: ChatAction = chatTurnStarted('turn-guidance', 'Keep GitHub casing', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(defaultChatUri, action);
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			assert.strictEqual(agent.sendMessageCalls[0].prompt, 'Keep GitHub casing');
			assert.ok(!URI.isUri(sendContext) && sendContext?.hostInstructions?.[0].includes('`rename_chat`'));
		});

		test('a message that merely starts with /rename text (no separator) is sent to the agent', async () => {
			setupSession();
			const renameSideEffects = createRenameSideEffects();
			const action: ChatAction = chatTurnStarted('turn-1', '/renamed thing', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			renameSideEffects.handleAction(defaultChatUri, action);
			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.sendMessageCalls, [{ session: URI.parse(sessionUri.toString()), chat: URI.parse(defaultChatUri), prompt: '/renamed thing', attachments: undefined }]);
		});
	});

	// ---- handleAction: generic ! terminal command ------------------------

	suite('handleAction — ! terminal command', () => {

		function createBangSideEffects(terminalManager: TestAgentHostTerminalManager): AgentSideEffects {
			return createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, undefined, undefined, terminalManager);
		}

		test('runs a ! message as a terminal command and completes the turn without calling the agent', async () => {
			setupSession('file:///work');
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const bangSideEffects = createBangSideEffects(terminalManager);
			const action: ChatAction = chatTurnStarted('turn-1', '!echo hi', '2025-01-01T00:00:00.000Z');
			// Mirror production: the reducer opens the turn, then side effects run.
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			bangSideEffects.handleAction(defaultChatUri, action);

			// Wait until the command is running (its completion listener is
			// registered), then signal that the command finished.
			await terminalManager.commandFinishedListenerRegistered.p;
			const terminalUri = terminalManager.created[0].channel;
			terminalManager.fireCommandFinished({ commandId: '1', command: 'echo hi', exitCode: 0, output: 'hi\n' });

			// Wait for the turn to be closed out.
			await waitForState(stateManager, () => stateManager.getActiveTurnId(sessionUri.toString()) === undefined ? true : undefined);

			assert.deepStrictEqual(agent.sendMessageCalls, []);
			const state = stateManager.getSessionState(sessionUri.toString());
			const part = state?.turns.at(-1)?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			const toolCall = part?.kind === ResponsePartKind.ToolCall ? part.toolCall : undefined;
			assert.strictEqual(toolCall?.status, ToolCallStatus.Completed);
			assert.strictEqual(toolCall?.status === ToolCallStatus.Completed ? toolCall.success : undefined, true);
			assert.ok(toolCall?.status === ToolCallStatus.Completed
				&& toolCall.content?.some(c => c.type === ToolResultContentType.Terminal && c.resource === terminalUri));
			assert.strictEqual(terminalManager.created.length, 1);
			assert.ok(terminalManager.sentTexts.some(s => s.data.includes('echo hi')));
		});

		test('forwards an agent-originated ! message to the agent without creating a terminal', async () => {
			setupSession();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			let turnService: IAgentHostTurnService | undefined;
			const bangSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				onDidCreateTurnService: service => turnService = service,
			}, undefined, undefined, undefined, terminalManager);
			disposables.add(bangSideEffects.registerProgressListener(agent));

			turnService!.startTurnMessage(URI.parse(defaultChatUri), {
				text: '!echo hi',
				origin: { kind: MessageKind.Agent },
			});
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({
				prompts: agent.sendMessageCalls.map(call => call.prompt),
				terminalCount: terminalManager.created.length,
			}, {
				prompts: ['!echo hi'],
				terminalCount: 0,
			});
		});

		test('a cancelled ! command that finishes late does not release the next turn\'s workspace snapshot', async () => {
			enableWorkspaceSnapshot(stateManager);
			const repository = URI.file('/repo');
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'copilotcli',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				workingDirectories: [repository.toString()],
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.setSessionChangesets(sessionUri.toString(), buildDefaultChangesetCatalog(sessionUri.toString(), false, false));
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const diskFileService = createInMemoryFileService(disposables, Schemas.file);
			await diskFileService.writeFile(URI.joinPath(repository, 'meta.json'), VSBuffer.fromString(''));
			// Hold the provider turn at its turn-start checkpoint: after the outgoing-turn contributions, before dispatch.
			const capture = new DeferredPromise<void>();
			const checkpointService: IAgentHostCheckpointService = { ...NULL_CHECKPOINT_SERVICE, captureTurnStartCheckpoint: () => capture.p };
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const telemetry = new CapturingTelemetryService();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				resolveWorkingDirectoryBeforeSend: async () => [repository],
				fileService: diskFileService,
			}, undefined, telemetry, new FakeChangesetService(), terminalManager, checkpointService);
			disposables.add(localSideEffects.registerProgressListener(agent));
			// As AgentService does for a client action: apply it, then run its side effects.
			const dispatchClient = (action: ChatAction, clientSeq: number) => {
				stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq });
				localSideEffects.handleAction(defaultChatUri, action);
			};

			dispatchClient(chatTurnStarted('bang', '!sleep 10', '2025-01-01T00:00:00.000Z'), 1);
			await terminalManager.commandFinishedListenerRegistered.p;
			dispatchClient({ type: ActionType.ChatTurnCancelled, turnId: 'bang', duration: 0 }, 2);
			dispatchClient(chatTurnStarted('turn-2', 'Bump the version to 2', '2025-01-01T00:00:01.000Z'), 3);
			await timeout(10);
			// The cancelled command finishes while the provider turn waits to be dispatched.
			terminalManager.fireCommandFinished({ commandId: '1', command: 'sleep 10', exitCode: 0, output: '' });
			await timeout(0);
			capture.complete();
			await waitForSendMessageCalls(1);

			const sendContext = agent.chatContexts.find(call => call.boundary === 'sendMessage')?.context;
			const snapshot = resolveAgentHostInstructions(sendContext)?.find(instruction => instruction.startsWith('<workspace_info>'));
			const reported = telemetry.events.filter(event => event.eventName === 'agentHost.workspaceSnapshot').map(event => (event.data as { preparation?: string }).preparation);
			assert.deepStrictEqual({ prompt: agent.sendMessageCalls[0].prompt, snapshotSent: snapshot !== undefined, reported }, {
				prompt: 'Bump the version to 2', snapshotSent: true, reported: ['prepared'],
			});
		});

		test('a lone ! is forwarded to the agent instead of running a command', async () => {
			setupSession();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const bangSideEffects = createBangSideEffects(terminalManager);
			const action: ChatAction = chatTurnStarted('turn-1', '!', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			bangSideEffects.handleAction(defaultChatUri, action);

			await waitForSendMessageCalls(1);

			assert.strictEqual(agent.sendMessageCalls[0].prompt, '!');
			assert.strictEqual(terminalManager.created.length, 0);
		});

		test('reports an error part instead of running a ! command in a virtual workspace', async () => {
			setupSession('vscode-vfs://github/microsoft/vscode');
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const bangSideEffects = createBangSideEffects(terminalManager);
			const action: ChatAction = chatTurnStarted('turn-1', '!echo hi', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			bangSideEffects.handleAction(defaultChatUri, action);

			await waitForState(stateManager, () => stateManager.getActiveTurnId(sessionUri.toString()) === undefined ? true : undefined);

			const turn = stateManager.getSessionState(sessionUri.toString())?.turns.at(-1);
			assert.deepStrictEqual({
				state: turn?.state,
				parts: turn?.responseParts.map(part => part.kind === ResponsePartKind.Error ? part.error.errorType : part.kind),
				terminals: terminalManager.created.length,
				agentCalls: agent.sendMessageCalls.length,
			}, { state: TurnState.Error, parts: ['terminalUnavailable'], terminals: 0, agentCalls: 0 });
		});

		test('records the completed bang turn as a local turn, stripped of the live terminal reference', async () => {
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			const chatRows = createTestChatRows(createSessionDataService(db), disposables);
			const localTurns = new AgentHostLocalTurns(chatRows, new NullLogService());
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const bangSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(db),
				localTurns,
			}, undefined, undefined, undefined, terminalManager);

			const action: ChatAction = chatTurnStarted('turn-1', '!echo hi', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			bangSideEffects.handleAction(defaultChatUri, action);

			await terminalManager.commandFinishedListenerRegistered.p;
			terminalManager.fireCommandFinished({ commandId: '1', command: 'echo hi', exitCode: 0, output: 'hi\n' });
			await waitForState(stateManager, () => stateManager.getActiveTurnId(sessionUri.toString()) === undefined ? true : undefined);

			// The turn with no preceding real turn has no anchor.
			assert.strictEqual(localTurns.resolveConcreteTurnId(defaultChatUri, 'turn-1'), undefined);
			await chatRows.getPersistedTurns(sessionUri, URI.parse(defaultChatUri));
			const persisted = (await db.getPersistedTurns()).filter(record => record.kind === 'local');
			assert.strictEqual(persisted.length, 1);
			const payload = JSON.parse(persisted[0].payload) as { responseParts: { kind: string; toolCall?: { content?: { type: string }[] } }[] };
			const toolCallPart = payload.responseParts.find(p => p.kind === ResponsePartKind.ToolCall);
			// Live terminal reference is stripped; text output is retained.
			assert.ok(toolCallPart?.toolCall?.content?.every(c => c.type !== ToolResultContentType.Terminal));
			assert.ok(toolCallPart?.toolCall?.content?.some(c => c.type === ToolResultContentType.Text));
		});

		test('seeds the session title from the ! command when the session is untitled', async () => {
			// A brand-new, untitled session: the bang command is the only thing
			// we can title it with until a real request arrives.
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: '',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const db = new TestSessionDatabase();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const bangSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(db),
			}, undefined, undefined, undefined, terminalManager);
			const action: ChatAction = chatTurnStarted('turn-1', '!echo hi', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			bangSideEffects.handleAction(defaultChatUri, action);

			// The provisional title is applied synchronously, before the command runs.
			assert.strictEqual(stateManager.getSessionState(sessionUri.toString())?.title, 'echo hi');

			// Let the command finish so the turn closes cleanly.
			await terminalManager.commandFinishedListenerRegistered.p;
			terminalManager.fireCommandFinished({ commandId: '1', command: 'echo hi', exitCode: 0, output: 'hi\n' });
			await waitForState(stateManager, () => stateManager.getActiveTurnId(sessionUri.toString()) === undefined ? true : undefined);

			// The provisional title is persisted so it survives reload.
			assert.strictEqual(await db.getMetadata('customTitle'), 'echo hi');
		});
	});

	// ---- local turn persistence: anchoring + truncate resolution ---------

	suite('local turn persistence', () => {

		let clientSeq: number;

		setup(() => {
			clientSeq = 0;
		});

		/** Drives a normal (SDK-backed) turn into `turns[]` via the reducer. */
		function seedRealTurn(turnId: string, text: string): void {
			stateManager.dispatchClientAction(defaultChatUri, chatTurnStarted(turnId, text, '2025-01-01T00:00:00.000Z'), { clientId: 'test', clientSeq: ++clientSeq });
			stateManager.dispatchServerAction(defaultChatUri, chatTurnComplete(turnId, 1000));
		}

		async function runBang(se: AgentSideEffects, terminalManager: TestAgentHostTerminalManager, turnId: string): Promise<void> {
			const action: ChatAction = chatTurnStarted(turnId, '!echo hi', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: ++clientSeq });
			se.handleAction(defaultChatUri, action);
			await terminalManager.commandFinishedListenerRegistered.p;
			terminalManager.fireCommandFinished({ commandId: turnId, command: 'echo hi', exitCode: 0, output: 'hi\n' });
			await waitForState(stateManager, () => stateManager.getActiveTurnId(sessionUri.toString()) === undefined ? true : undefined);
		}

		let localTurns: AgentHostLocalTurns;
		let chatRows: IAgentHostChatRowStore;

		function createLocalTurnSideEffects(db: TestSessionDatabase, terminalManager: TestAgentHostTerminalManager): AgentSideEffects {
			const sessionDataService = createSessionDataService(db);
			chatRows = createTestChatRows(sessionDataService, disposables);
			localTurns = new AgentHostLocalTurns(chatRows, new NullLogService());
			return createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService,
				localTurns,
			}, undefined, undefined, undefined, terminalManager);
		}

		test('anchors a bang turn to the preceding concrete turn', async () => {
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const se = createLocalTurnSideEffects(db, terminalManager);

			seedRealTurn('real-1', 'hello');
			await runBang(se, terminalManager, 'local-1');

			assert.strictEqual(localTurns.resolveConcreteTurnId(defaultChatUri, 'local-1'), 'real-1');
			await chatRows.getPersistedTurns(sessionUri, URI.parse(defaultChatUri));
			const persisted = (await db.getPersistedTurns()).filter(record => record.kind === 'local');
			assert.deepStrictEqual(persisted.map(r => ({ turnId: r.turnId, chatUri: r.chatUri, anchorTurnId: r.anchorTurnId })), [
				{ turnId: 'local-1', chatUri: defaultChatUri, anchorTurnId: 'real-1' },
			]);
		});

		test('truncating at a local turn redirects the SDK truncation to the concrete anchor', async () => {
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const se = createLocalTurnSideEffects(db, terminalManager);

			seedRealTurn('real-1', 'hello');
			await runBang(se, terminalManager, 'local-1');

			// Truncate at the local turn (keep it). Reducer keeps [real-1, local-1].
			stateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatTruncated, turnId: 'local-1' }, { clientId: 'test', clientSeq: ++clientSeq });
			se.handleAction(defaultChatUri, { type: ActionType.ChatTruncated, turnId: 'local-1' });

			// The SDK is told to keep up to the concrete turn before the local one.
			const truncateCall = agent.truncateChatCalls.at(-1);
			assert.strictEqual(truncateCall?.chat.toString(), defaultChatUri);
			assert.strictEqual(truncateCall?.turnId, 'real-1');
		});

		test('truncating at a real turn drops the trailing local turn', async () => {
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const se = createLocalTurnSideEffects(db, terminalManager);

			seedRealTurn('real-1', 'hello');
			await runBang(se, terminalManager, 'local-1');

			// Truncate at the real turn (drop the local turn after it).
			stateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatTruncated, turnId: 'real-1' }, { clientId: 'test', clientSeq: ++clientSeq });
			se.handleAction(defaultChatUri, { type: ActionType.ChatTruncated, turnId: 'real-1' });

			assert.strictEqual(agent.truncateChatCalls.at(-1)?.turnId, 'real-1');
			// The local turn is dropped from memory synchronously and from the DB async.
			assert.strictEqual(localTurns.isLocal(defaultChatUri, 'local-1'), false);
			await new Promise(r => setTimeout(r, 10));
			assert.deepStrictEqual(await db.getPersistedTurns(), []);
		});
	});

	// ---- turn usage persistence -------------------------------------------

	suite('turn usage persistence', () => {

		const usage = { inputTokens: 100, outputTokens: 20, model: 'gpt-5', _meta: { copilotUsage: { totalNanoAiu: 5_000_000_000 } } };

		function createUsageSideEffects(db: TestSessionDatabase): void {
			const sessionDataService = createSessionDataService(db);
			createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService,
				localTurns: new AgentHostLocalTurns(createTestChatRows(sessionDataService, disposables), new NullLogService()),
			});
		}

		test('persists the latest usage of a turn, without waiting for the turn to end', async () => {
			// Written eagerly rather than buffered until a terminal action: a turn
			// cut short by a crash or disconnect must keep the usage it accrued,
			// which is the class of loss this persistence exists to prevent.
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			createUsageSideEffects(db);

			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 1, outputTokens: 1 } });
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatUsage, turnId: 'turn-1', usage });

			// No ChatTurnComplete/Cancelled/Error — the rows are already durable.
			await new Promise(r => setTimeout(r, 10));
			assert.deepStrictEqual([...(await db.getTurnUsages()).entries()], [['turn-1', JSON.stringify(usage)]]);
		});

		test('does not persist usage reported on a subagent chat', async () => {
			setupSession('file:///work');
			const db = new TestSessionDatabase();
			createUsageSideEffects(db);

			const subagentChatUri = buildSubagentChatUri(sessionUri.toString(), 'tool-call-1');
			stateManager.dispatchServerAction(subagentChatUri, { type: ActionType.ChatUsage, turnId: 'turn-1', usage });
			stateManager.dispatchServerAction(subagentChatUri, chatTurnComplete('turn-1', 10));

			await new Promise(r => setTimeout(r, 10));
			assert.deepStrictEqual([...(await db.getTurnUsages()).entries()], []);
		});
	});

	// ---- immediate title on first turn -----------------------------------

	suite('immediate title on first turn', () => {

		function setupDefaultSession(): void {
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: '',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady, });
		}

		test('dispatches titleChanged with user message on first turn', () => {
			setupDefaultSession();

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'Fix the login bug', '2025-01-01T00:00:00.000Z'));

			const titleAction = envelopes.find(e => e.action.type === ActionType.SessionTitleChanged);
			assert.ok(titleAction, 'should dispatch session/titleChanged');
			if (titleAction?.action.type === ActionType.SessionTitleChanged) {
				assert.strictEqual(titleAction.action.title, 'Fix the login bug');
			}
		});

		test('does not dispatch titleChanged when message is whitespace', () => {
			setupDefaultSession();

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', '   ', '2025-01-01T00:00:00.000Z'));

			const titleAction = envelopes.find(e => e.action.type === ActionType.SessionTitleChanged);
			assert.strictEqual(titleAction, undefined, 'should not dispatch titleChanged for empty message');
		});

		test('normalizes whitespace and truncates long messages', () => {
			setupDefaultSession();

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const longMessage = 'Fix the bug\nin the login\tpage  please ' + 'a'.repeat(250);
			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', longMessage, '2025-01-01T00:00:00.000Z'));

			const titleAction = envelopes.find(e => e.action.type === ActionType.SessionTitleChanged);
			assert.ok(titleAction, 'should dispatch session/titleChanged');
			if (titleAction?.action.type === ActionType.SessionTitleChanged) {
				assert.ok(!titleAction.action.title.includes('\n'), 'should not contain newlines');
				assert.ok(!titleAction.action.title.includes('\t'), 'should not contain tabs');
				assert.ok(!titleAction.action.title.includes('  '), 'should not contain double spaces');
				assert.ok(titleAction.action.title.length <= 200, 'should be truncated to 200 chars');
			}
		});

		test('does not dispatch titleChanged on second turn', () => {
			setupDefaultSession();
			startTurn('turn-1');

			// Complete the first turn so turns.length becomes 1.
			stateManager.dispatchServerAction(defaultChatUri, chatTurnComplete('turn-1', 1000));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-2', 'second message', '2025-01-01T00:00:00.000Z'));

			const titleAction = envelopes.find(e => e.action.type === ActionType.SessionTitleChanged);
			assert.strictEqual(titleAction, undefined, 'should not dispatch titleChanged on second turn');
		});

		test('does not dispatch titleChanged when title is already set', () => {
			// Session has a non-empty title (e.g. user renamed before first message)
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'User Renamed',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady, });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

			const titleAction = envelopes.find(e => e.action.type === ActionType.SessionTitleChanged);
			assert.strictEqual(titleAction, undefined, 'should not clobber existing title');
		});
	});

	suite('turn completion — read/unread', () => {

		function readChangesFrom(envelopes: readonly ActionEnvelope[]): boolean[] {
			return envelopes
				.filter(e => e.action.type === ActionType.SessionIsReadChanged)
				.map(e => (e.action as { isRead: boolean }).isRead);
		}

		/**
		 * Turn completion persists the (un)read flag, so these tests need a real
		 * session database rather than the suite's null data service.
		 */
		function setupPersisting(): { sideEffects: AgentSideEffects; db: TestSessionDatabase } {
			const db = new TestSessionDatabase();
			const persisting = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(db),
			}, undefined, disposables.add(new AgentHostTelemetryService(telemetryService)));
			return { sideEffects: persisting, db };
		}

		test('marks a read session unread when a turn completes', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			// The session has been read (e.g. a client viewed it).
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [false],
				isReadBitSet: false,
			});
		});

		test('does not re-mark an already-unread session on turn completion', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			// No SessionIsReadChanged dispatched: the session starts unread.
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			assert.deepStrictEqual(readChangesFrom(envelopes), []);
		});

		test('persists the unread flag so it survives a host restart', async () => {
			const { sideEffects: persisting, db } = setupPersisting();
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			await whenTestSideEffectsPersisted(persisting);
			assert.strictEqual(await db.getMetadata('isRead'), '');
		});

		test('persists read state exactly once for client- and server-dispatched changes', async () => {
			const { sideEffects: persisting, db } = setupPersisting();
			setupSession();

			// A client marking the session read (e.g. the user opened it in the
			// editor window or the agent window).
			stateManager.dispatchClientAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true }, { clientId: 'client-1', clientSeq: 1 });
			// The host marking it unread after background output.
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: false });
			// A rejected client action never reached state and must not persist.
			stateManager.rejectClientAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true }, { clientId: 'client-1', clientSeq: 2 }, 'nope');

			await whenTestSideEffectsPersisted(persisting);
			assert.deepStrictEqual(db.setMetadataCalls.filter(c => c.key === 'isRead'), [
				{ key: 'isRead', value: 'true' },
				{ key: 'isRead', value: '' },
			]);
		});

		test('does not mark the parent session unread when a subagent turn completes', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			// The session has been read (e.g. a client viewed it after the parent
			// turn already produced output). A background subagent then completes.
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			// Spawn a subagent chat off a parent tool call.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-1', 'runSubagent', 'Run Subagent', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'subagent_started', chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-1', agentName: 'code-reviewer', agentDisplayName: 'Code Reviewer',
			});

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const subagentTurnId = stateManager.getSessionState(subagentUri)!.activeTurn!.id;

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(subagentUri),
				action: chatTurnComplete(subagentTurnId, 1000),
			});

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [],
				isReadBitSet: true,
			});
		});
		test('marks a read session unread when a turn is cancelled', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 },
			});

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [false],
				isReadBitSet: false,
			});
		});

		test('reports one cancelled turn end for a client cancellation even if the agent repeats it', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			// Start through `handleAction` as `_dispatchActionNow` does, so the turn is tracked
			// and a cancellation actually ends something.
			const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });
			persisting.handleAction(defaultChatUri, turnStarted);

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			const cancellation = { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 } as const;
			stateManager.dispatchClientAction(defaultChatUri, cancellation, { clientId: 'test', clientSeq: 2 });
			persisting.handleAction(defaultChatUri, cancellation);
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), action: cancellation,
			});

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [false],
				isReadBitSet: false,
			});
		});

		test('ignores a stale client cancellation that ends no turn', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			// No turn ever started, so the reducer no-ops this and no turn end may be reported.
			const cancellation = { type: ActionType.ChatTurnCancelled, turnId: 'never-started', duration: 0 } as const;
			stateManager.dispatchClientAction(defaultChatUri, cancellation, { clientId: 'test', clientSeq: 2 });
			persisting.handleAction(defaultChatUri, cancellation);

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [],
				isReadBitSet: true,
			});
		});

		test('marks a read session unread when a turn errors', () => {
			const { sideEffects: persisting } = setupPersisting();
			setupSession();
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionIsReadChanged, isRead: true });
			disposables.add(persisting.registerProgressListener(agent));
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatError, turnId: 'turn-1', duration: 1000, part: createErrorResponsePart({ errorType: 'Error', message: 'boom' }) },
			});

			assert.deepStrictEqual({
				readChanges: readChangesFrom(envelopes),
				isReadBitSet: (stateManager.getSessionSummary(sessionUri.toString())!.status & SessionStatus.IsRead) !== 0,
			}, {
				readChanges: [false],
				isReadBitSet: false,
			});
		});
	});

	suite('handleAction — session/turnCancelled', () => {

		for (const status of [ToolCallStatus.Streaming, ToolCallStatus.Running]) {
			test(`client Stop records ${status} Fusion phase duration before abort without tool accounting`, () => {
				setupSession();
				disposables.add(sideEffects.registerProgressListener(agent));
				const startedAt = Date.now() + (status === ToolCallStatus.Streaming ? 10_000 : -10_000);
				const metadata = {
					toolKind: 'fusionPhase',
					fusionPhase: { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status: 'running', startedAt },
				};
				const emit = (action: ChatAction) => agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action });
				emit(chatTurnStarted('fusion-turn', 'Run Fusion', new Date(startedAt).toISOString()));
				emit(chatToolCallStart('fusion-turn', 'fusion-phase', 'hydrafusion_phase', 'Main pass', { _meta: metadata }));
				if (status === ToolCallStatus.Running) {
					emit(chatToolCallReady('fusion-turn', 'fusion-phase', 'Main pass', { confirmed: ToolCallConfirmationReason.NotNeeded, _meta: metadata }));
				}
				const activeTurn = stateManager.getChatState(defaultChatUri)?.activeTurn;
				stateManager.dispatchClientAction(defaultChatUri, {
					type: ActionType.ChatTurnCancelled, turnId: 'stale-turn', duration: 1000,
				}, { clientId: 'test', clientSeq: 0 });
				assert.strictEqual(stateManager.getChatState(defaultChatUri)?.activeTurn, activeTurn);
				const live = disposables.add(new ChatStateSubscription(defaultChatUri, 'test', () => 1, () => { }));
				live.handleSnapshot(stateManager.getChatState(defaultChatUri)!, stateManager.serverSeq);
				const actions: ActionType[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(envelope => {
					live.receiveEnvelope(envelope);
					if (envelope.channel === defaultChatUri) {
						actions.push(envelope.action.type);
					}
				}));
				let turnAtAbort: Turn | undefined;
				agent.abortSession = async session => {
					agent.abortSessionCalls.push(session);
					turnAtAbort = stateManager.getChatState(defaultChatUri)?.turns[0];
					emit({
						type: ActionType.ChatToolCallComplete, turnId: 'fusion-turn', toolCallId: 'fusion-phase',
						result: { success: false, pastTenseMessage: 'Main pass ended' },
						_meta: { ...metadata, fusionPhase: { ...metadata.fusionPhase, status: 'cancelled', duration: 999_999 } },
					});
				};
				const cancellation = { type: ActionType.ChatTurnCancelled, turnId: 'fusion-turn', duration: 1000 } as const;
				const clientSeq = live.applyOptimistic(cancellation);
				const beforeStop = Date.now();
				stateManager.dispatchClientAction(defaultChatUri, cancellation, { clientId: 'test', clientSeq });
				sideEffects.handleAction(defaultChatUri, cancellation, 'test');
				const afterStop = Date.now();

				const state = stateManager.getChatState(defaultChatUri)!;
				const turn = state.turns[0];
				const part = turn.responseParts[0];
				assert.ok(part.kind === ResponsePartKind.ToolCall);
				const phase = readToolCallMeta(part.toolCall).fusionPhase;
				assert.ok(phase?.duration !== undefined && Number.isFinite(phase.duration)
					&& phase.duration >= Math.max(0, beforeStop - startedAt)
					&& phase.duration <= Math.max(0, afterStop - startedAt));
				const restored = disposables.add(new ChatStateSubscription(defaultChatUri, 'restored', () => 1, () => { }));
				restored.handleSnapshot(structuredClone(state), stateManager.serverSeq);
				assert.deepStrictEqual({
					turnState: turn.state,
					toolState: part.toolCall.status,
					phase,
					finalizedBeforeAbort: turnAtAbort === turn,
					abortCalls: agent.abortSessionCalls.length,
					actions,
					liveTurns: live.verifiedValue?.turns,
					liveActiveTurn: live.verifiedValue?.activeTurn,
					restoredTurns: restored.verifiedValue?.turns,
					restoredActiveTurn: restored.verifiedValue?.activeTurn,
					pending: live.getPendingActions(),
					toolEvents: telemetryService.events.filter(event => event.eventName === 'languageModelToolInvoked' || event.eventName === 'agentHost.toolInvoked'),
					providerCompletions: agent.clientToolCallCompleteCalls,
				}, {
					turnState: TurnState.Cancelled,
					toolState: ToolCallStatus.Cancelled,
					phase: { ...metadata.fusionPhase, status: 'cancelled', duration: phase.duration },
					finalizedBeforeAbort: true,
					abortCalls: 1,
					actions: [status === ToolCallStatus.Streaming ? ActionType.ChatToolCallDelta : ActionType.ChatToolCallReady, ActionType.ChatTurnCancelled, ActionType.ChatIsReadChanged, ActionType.ChatToolCallComplete],
					liveTurns: [structuredClone(turn)],
					liveActiveTurn: undefined,
					restoredTurns: [structuredClone(turn)],
					restoredActiveTurn: undefined,
					pending: [],
					toolEvents: [],
					providerCompletions: [],
				});
			});
		}

		test('client Stop preserves completed Fusion durations and ordinary or invalid tool metadata', () => {
			setupSession();
			startTurn('fusion-turn');
			const phase = { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status: 'running', startedAt: Date.now() - 1000 };
			const cases = [
				{ id: 'completed', metadata: { toolKind: 'fusionPhase', fusionPhase: { ...phase, status: 'succeeded', duration: 123 } } },
				{ id: 'ordinary', metadata: { toolKind: 'terminal', fusionPhase: phase } },
				{ id: 'invalid', metadata: { toolKind: 'fusionPhase', fusionPhase: { ...phase, startedAt: NaN } } },
			];
			for (const { id, metadata } of cases) {
				stateManager.dispatchServerAction(defaultChatUri, chatToolCallStart('fusion-turn', id, id, id, { _meta: metadata }));
				stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('fusion-turn', id, id, { confirmed: ToolCallConfirmationReason.NotNeeded, _meta: metadata }));
			}
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallComplete('fusion-turn', 'completed', { success: true, pastTenseMessage: 'Phase completed' }, { _meta: cases[0].metadata }));
			const actions: ActionType[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.channel === defaultChatUri) {
					actions.push(envelope.action.type);
				}
			}));
			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled, turnId: 'fusion-turn', duration: 1000,
			}, { clientId: 'test', clientSeq: 3 });
			assert.deepStrictEqual({
				actions,
				parts: stateManager.getChatState(defaultChatUri)?.turns[0].responseParts.map(part => part.kind === ResponsePartKind.ToolCall ? {
					id: part.toolCall.toolCallId, status: part.toolCall.status, metadata: part.toolCall._meta,
				} : undefined),
			}, {
				actions: [ActionType.ChatTurnCancelled],
				parts: cases.map(({ id, metadata }) => ({
					id, status: id === 'completed' ? ToolCallStatus.Completed : ToolCallStatus.Cancelled, metadata,
				})),
			});
		});

		test('calls abortSession on the agent', async () => {
			setupSession();
			const clientContext = {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			};
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 1000,
			}, 'client-1', clientContext);

			await new Promise(r => setTimeout(r, 10));

			const abortContext = agent.chatContexts.find(call => call.boundary === 'abort')?.context;
			assert.deepStrictEqual({
				abortSessionCalls: agent.abortSessionCalls,
				clientTelemetryContext: !URI.isUri(abortContext) ? abortContext?.clientTelemetryContext : undefined,
			}, {
				abortSessionCalls: [URI.parse(sessionUri.toString())],
				clientTelemetryContext: clientContext,
			});
		});
	});

	// ---- handleAction: chat/turnStarted model selection --------------------

	suite('handleAction — chat/turnStarted model selection', () => {
		for (const scenario of [
			{ name: 'inherited', explicit: undefined, inherited: 'kimi-k3', expected: 'kimi-k3' },
			{ name: 'explicit', explicit: 'gpt-5', inherited: 'kimi-k3', expected: 'gpt-5' },
			{ name: 'unknown', explicit: undefined, inherited: undefined, expected: undefined },
			{ name: 'Auto', explicit: undefined, inherited: 'auto', expected: 'auto' },
			{ name: 'Fusion', explicit: undefined, inherited: 'hydrafusion', expected: 'hydrafusion' },
		]) {
			test(`forwards the effective model selection to contributions: ${scenario.name}`, async () => {
				setupSession();
				agent.chatModel = scenario.inherited === undefined ? undefined : { id: scenario.inherited };
				const outgoing = sinon.spy(AgentHostChatContributions.prototype, 'outgoingTurn');
				try {
					const sent = new DeferredPromise<void>();
					agent.sendMessage = async () => { sent.complete(); };
					sideEffects.handleAction(defaultChatUri, {
						type: ActionType.ChatTurnStarted, turnId: 'selection', startedAt: '2026-01-01T00:00:00.000Z',
						message: {
							text: 'hello', origin: { kind: MessageKind.User },
							model: scenario.explicit === undefined ? undefined : { id: scenario.explicit },
						},
					});
					await sent.p;
					const turn = outgoing.lastCall.args[0];
					assert.deepStrictEqual({
						effective: turn.effectiveModel?.id, explicit: turn.message.model?.id, chat: turn.chat,
					}, { effective: scenario.expected, explicit: scenario.explicit, chat: defaultChatUri });
				} finally {
					outgoing.restore();
				}
			});
		}

		function createCodexTurnHarness(meta?: Record<string, unknown>) {
			const codexAgent = new MockAgent('codex');
			disposables.add(toDisposable(() => codexAgent.dispose()));
			const session = AgentSession.uri('codex', 'model-session');
			const defaultChat = buildDefaultChatUri(session);
			stateManager.createSession({
				resource: session.toString(),
				provider: 'codex',
				title: 'Codex model session',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				_meta: meta,
				defaultChat: buildDefaultChatUri(session.toString()),
			});
			stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionReady });
			const agents = observableValue<readonly IAgent[]>('codexAgents', [codexAgent]);
			const effects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => codexAgent,
				agents,
				sessionDataService: createNullSessionDataService(),
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			}, undefined, disposables.add(new AgentHostTelemetryService(telemetryService)));
			return { codexAgent, defaultChat, effects, session };
		}

		suite('model routers', () => {
			function startRoutedTurn(attachments?: MessageAttachment[]): void {
				const action: ChatAction = {
					type: ActionType.ChatTurnStarted,
					turnId: 'turn-1',
					startedAt: '2025-01-01T00:00:00.000Z',
					message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'model-router:daily' }, ...(attachments ? { attachments } : {}) },
				};
				// As on the server: the client's action reaches state before its side effects run.
				stateManager.dispatchServerAction(defaultChatUri, action);
				sideEffects.handleAction(defaultChatUri, action, 'client-1');
			}

			function routeWith(resolve: (request: IAgentTurnModelRequest) => Promise<IAgentTurnModelResolution>): string[] {
				const requests: string[] = [];
				Object.assign(agent, {
					resolveTurnModel: (_chat: URI, request: IAgentTurnModelRequest) => {
						requests.push(request.selection.id);
						return resolve(request);
					},
				});
				return requests;
			}

			test('tells the agent what is attached, the mode and where the work happens, and none of the content', async () => {
				setupSession(URI.file('/work/shop-checkout').toString(), withSessionGitState(undefined, { uncommittedChanges: 12 }));
				stateManager.setSessionConfig(sessionUri.toString(), {
					schema: { type: 'object', properties: { mode: { type: 'string', title: 'Agent Mode', enum: ['interactive', 'plan', 'autopilot'], default: 'interactive', sessionMutable: true } } },
					values: { mode: 'plan' },
				});
				const situations: IAgentTurnModelRequest['situation'][] = [];
				routeWith(async request => {
					situations.push(request.situation);
					return { selection: undefined, notices: [] };
				});
				disposables.add(sideEffects.registerProgressListener(agent));

				startRoutedTurn([
					{ type: MessageAttachmentKind.Resource, uri: URI.file('/work/shop-checkout/src/cart.js').toString(), label: 'cart.js', displayKind: 'document' },
					{ type: MessageAttachmentKind.EmbeddedResource, label: 'failure.png', data: 'c2VjcmV0', contentType: 'image/png' },
				]);
				await new Promise(r => setTimeout(r, 10));

				assert.deepStrictEqual(situations, [{
					workspace: 'shop-checkout',
					uncommittedFiles: 12,
					attachments: [{ kind: 'document', count: 1 }, { kind: 'image', count: 1 }],
					mode: 'plan',
				}]);
			});

			test('uses the model the agent resolves, and keeps the choice on every usage report', async () => {
				setupSession();
				const actions: StateAction[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(envelope => actions.push(envelope.action)));
				const requests = routeWith(async () => ({ selection: { id: 'model-b' }, routed: { router: 'daily', chosenModel: 'model-b' }, notices: ['A notice.'] }));
				disposables.add(sideEffects.registerProgressListener(agent));

				startRoutedTurn();
				await new Promise(r => setTimeout(r, 10));
				agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 5, outputTokens: 1, model: 'model-b' } } });

				assert.deepStrictEqual({
					requests,
					models: agent.changeModelCalls.map(call => call.model),
					routedOnUsage: actions.flatMap(action => action.type === ActionType.ChatUsage ? [readUsageInfoMeta(action.usage).modelRouted?.chosenModel] : []),
					notices: actions.flatMap(action => action.type === ActionType.ChatResponsePart && action.part.kind === ResponsePartKind.SystemNotification ? [action.part.content] : []),
					turnUsage: readUsageInfoMeta(stateManager.getChatState(defaultChatUri)?.activeTurn?.usage).modelRouted,
				}, {
					requests: ['model-router:daily'],
					models: [{ id: 'model-b' }],
					routedOnUsage: ['model-b', 'model-b'],
					notices: ['A notice.'],
					turnUsage: { router: 'daily', chosenModel: 'model-b' },
				});
			});

			test('shows a chat\'s model decisions as the turns of one read-only chat that each routed turn names with the turn of its decision, and does not tell the agent', async () => {
				setupSession();
				const decision = (id: string) => ({ decider: 'daily', label: 'Daily', outcome: 'Picked quick', turn: { id, message: { text: 'hello', origin: { kind: MessageKind.Tool } }, responseParts: [], usage: undefined, state: TurnState.Complete } satisfies Turn });
				let asked = 0;
				routeWith(async () => ({ selection: { id: 'model-b' }, routed: { router: 'daily', chosenModel: 'model-b' }, notices: [], decisions: [decision(`decision-${++asked}`)] }));
				disposables.add(sideEffects.registerProgressListener(agent));

				startRoutedTurn();
				await new Promise(r => setTimeout(r, 10));
				const complete = { type: ActionType.ChatTurnComplete, turnId: 'turn-1', duration: 1 } as ChatAction;
				const next: ChatAction = { type: ActionType.ChatTurnStarted, turnId: 'turn-2', startedAt: '2025-01-01T00:00:01.000Z', message: { text: 'again', origin: { kind: MessageKind.User }, model: { id: 'model-router:daily' } } };
				for (const action of [complete, next]) {
					stateManager.dispatchServerAction(defaultChatUri, action);
					sideEffects.handleAction(defaultChatUri, action, 'client-1');
				}
				await new Promise(r => setTimeout(r, 10));

				const chatState = stateManager.getChatState(defaultChatUri);
				const named = [...chatState?.turns ?? [], ...(chatState?.activeTurn ? [chatState.activeTurn] : [])]
					.flatMap(turn => turn.responseParts.flatMap(part => part.kind === ResponsePartKind.ToolCall ? [readToolCallMeta(part.toolCall)] : []));
				const chats = stateManager.getSessionState(sessionUri.toString())?.chats.filter(chat => chat.origin?.kind === ChatOriginKind.Tool) ?? [];
				assert.deepStrictEqual({
					chats: chats.map(chat => ({ title: chat.title, parent: chat.origin?.kind === ChatOriginKind.Tool ? chat.origin.chat : undefined, interactivity: chat.interactivity, status: chat.status, turns: stateManager.getChatState(chat.resource)?.turns.map(turn => turn.id) })),
					named: named.map(meta => [meta.subagentChatUri === chats[0]?.resource, meta['vscode.subagentChatTurnId']]),
					toldAgent: agent.clientToolCallCompleteCalls,
				}, {
					chats: [{ title: 'Daily routing decisions', parent: defaultChatUri, interactivity: ChatInteractivity.ReadOnly, status: SessionStatus.Idle | SessionStatus.IsRead, turns: ['modelRouterDecision:turn-1:0', 'modelRouterDecision:turn-2:0'] }],
					named: [[true, 'modelRouterDecision:turn-1:0'], [true, 'modelRouterDecision:turn-2:0']],
					toldAgent: [],
				});
			});

			test('never passes a router id to changeModel', async () => {
				setupSession();
				startRoutedTurn();
				await new Promise(r => setTimeout(r, 10));
				assert.deepStrictEqual(agent.changeModelCalls, [], 'an agent that cannot route keeps its model');

				routeWith(async request => ({ selection: request.selection, notices: [] }));
				const complete = { type: ActionType.ChatTurnComplete, turnId: 'turn-1', duration: 1 } as ChatAction;
				const next: ChatAction = {
					type: ActionType.ChatTurnStarted,
					turnId: 'turn-2',
					startedAt: '2025-01-01T00:00:01.000Z',
					message: { text: 'again', origin: { kind: MessageKind.User }, model: { id: 'model-router:daily' } },
				};
				for (const action of [complete, next]) {
					stateManager.dispatchServerAction(defaultChatUri, action);
					sideEffects.handleAction(defaultChatUri, action, 'client-1');
				}
				await new Promise(r => setTimeout(r, 10));
				assert.deepStrictEqual(agent.changeModelCalls, [], 'a resolution that returns the router id is ignored');
			});

			test('does not route a turn that is no longer the chat\'s active turn', async () => {
				setupSession();
				const requests = routeWith(async () => ({ selection: { id: 'model-b' }, notices: [] }));
				// The turn's preparation finished after another turn took its place: state never made it the active turn.
				sideEffects.handleAction(defaultChatUri, {
					type: ActionType.ChatTurnStarted,
					turnId: 'turn-stale',
					startedAt: '2025-01-01T00:00:00.000Z',
					message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'model-router:daily' } },
				}, 'client-1');
				await new Promise(r => setTimeout(r, 10));
				assert.deepStrictEqual({ requests, models: agent.changeModelCalls }, { requests: [], models: [] });
			});

			test('a failed resolution keeps the chat\'s model and still sends the turn', async () => {
				setupSession();
				routeWith(() => Promise.reject(new Error('boom')));
				startRoutedTurn();
				await new Promise(r => setTimeout(r, 10));
				assert.deepStrictEqual({ models: agent.changeModelCalls, sent: agent.sendMessageCalls.length }, { models: [], sent: 1 });
			});

			test('a router whose model source is unavailable fails the turn without sending it', async () => {
				setupSession();
				const errors: { errorType: string; errorCode?: number; message: string; resumable?: boolean }[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(({ action }) => {
					if (action.type === ActionType.ChatError && action.part.kind === ResponsePartKind.Error) {
						const { errorType, errorCode, message } = action.part.error;
						errors.push({ errorType, errorCode, message, resumable: action.part.resumable });
					}
				}));
				routeWith(() => Promise.reject(new AgentModelSourceUnavailableError('The router is gone.')));
				startRoutedTurn();
				await new Promise(r => setTimeout(r, 10));
				assert.deepStrictEqual({ models: agent.changeModelCalls, sent: agent.sendMessageCalls.length, errors }, {
					models: [], sent: 0,
					// As for any model of an unavailable source: the agent never received the prompt, so there is nothing to resume.
					errors: [{ errorType: 'modelSourceUnavailable', errorCode: AhpErrorCodes.ModelSourceUnavailable, message: 'The router is gone.', resumable: undefined }],
				});
			});

			for (const [name, resolve] of [
				['made no pick', async (): Promise<IAgentTurnModelResolution> => ({ selection: undefined, notices: [] })],
				['failed', (): Promise<IAgentTurnModelResolution> => Promise.reject(new Error('boom'))],
			] as const) {
				test(`says on every usage report that the turn asked for a router that ${name}`, async () => {
					setupSession();
					const actions: StateAction[] = [];
					disposables.add(stateManager.onDidEmitEnvelope(envelope => actions.push(envelope.action)));
					routeWith(resolve);
					disposables.add(sideEffects.registerProgressListener(agent));

					startRoutedTurn();
					await new Promise(r => setTimeout(r, 10));
					agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 5, outputTokens: 1, model: 'model-a' } } });

					// A restored turn's selection is the model it ran on, so this is what tells it apart from a model picked by hand.
					assert.deepStrictEqual({
						onUsage: actions.flatMap(action => action.type === ActionType.ChatUsage ? [readUsageInfoMeta(action.usage).modelRouterUnrouted] : []),
						turnUsage: stateManager.getChatState(defaultChatUri)?.activeTurn?.usage,
					}, {
						onUsage: ['daily', 'daily'],
						turnUsage: { inputTokens: 5, outputTokens: 1, model: 'model-a', _meta: { modelRouterUnrouted: 'daily' } },
					});
				});
			}
		});

		test('calls changeModel on the agent before sending the message', async () => {
			setupSession();
			const clientContext = {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			};
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'gpt-5' } },
			}, 'client-1', clientContext);

			await new Promise(r => setTimeout(r, 10));

			const contexts = Object.fromEntries(agent.chatContexts
				.filter(call => call.boundary === 'changeModel' || call.boundary === 'changeAgent' || call.boundary === 'sendMessage')
				.map(call => [call.boundary, !URI.isUri(call.context) ? call.context?.clientTelemetryContext : undefined]));
			assert.deepStrictEqual({
				changeModelCalls: agent.changeModelCalls,
				contexts,
			}, {
				changeModelCalls: [{ session: URI.parse(sessionUri.toString()), model: { id: 'gpt-5' }, chat: URI.parse(defaultChatUri) }],
				contexts: {
					changeModel: clientContext,
					changeAgent: clientContext,
					sendMessage: clientContext,
				},
			});
		});

		test('waits for model selection before sending the message', async () => {
			setupSession();
			let resolveChangeModel!: () => void;
			const changeModelSettled = new Promise<void>(resolve => { resolveChangeModel = resolve; });
			let resolveSend!: () => void;
			const sendStarted = new Promise<void>(resolve => { resolveSend = resolve; });
			agent.changeModel = async (session, model, chat) => {
				agent.changeModelCalls.push({ session, model, chat });
				await changeModelSettled;
			};
			agent.sendMessage = async (session, chat, prompt, attachments) => {
				agent.sendMessageCalls.push({ session, prompt, attachments, chat });
				resolveSend();
			};

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'gpt-5' } },
			});
			await Promise.resolve();

			assert.deepStrictEqual({
				changeModelCalls: agent.changeModelCalls,
				sendMessageCalls: agent.sendMessageCalls,
			}, {
				changeModelCalls: [{ session: URI.parse(sessionUri.toString()), model: { id: 'gpt-5' }, chat: URI.parse(defaultChatUri) }],
				sendMessageCalls: [],
			});

			resolveChangeModel();
			await sendStarted;

			assert.deepStrictEqual(agent.sendMessageCalls, [{ session: URI.parse(sessionUri.toString()), prompt: 'hello', attachments: undefined, chat: URI.parse(defaultChatUri) }]);
		});

		test('forwards the chat channel for an additional (peer) chat', async () => {
			setupSession();
			const chatChannel = buildChatUri(sessionUri.toString(), 'peer-1');
			stateManager.addChat(sessionUri.toString(), chatChannel, creationTimeChatStorageResource(sessionUri.toString(), chatChannel, buildDefaultChatUri(sessionUri.toString())));
			sideEffects.handleAction(chatChannel, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'gpt-5' } },
			});

			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.changeModelCalls.map(call => ({
				session: call.session.toString(),
				model: call.model,
				chat: call.chat?.toString(),
			})), [{ session: sessionUri.toString(), model: { id: 'gpt-5' }, chat: chatChannel }]);
		});

		test('stamps a successful default-chat Codex model selection before provider send', async () => {
			const { codexAgent, defaultChat, effects, session } = createCodexTurnHarness();
			const model = { id: '@provider=openai:gpt-5.6-sol' };
			codexAgent.chatModel = model;
			let modelAtSend: string | undefined;
			const sent = new DeferredPromise<void>();
			codexAgent.sendMessage = async () => {
				modelAtSend = readCodexSessionModel(stateManager.getSessionState(session.toString()))?.id;
				sent.complete();
			};
			const action = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model },
			} as const;
			stateManager.dispatchServerAction(defaultChat, action);
			effects.handleAction(defaultChat, action);
			await sent.p;

			assert.deepStrictEqual({
				modelAtSend,
				modelInState: readCodexSessionModel(stateManager.getSessionState(session.toString()))?.id,
			}, {
				modelAtSend: model.id,
				modelInState: model.id,
			});
		});

		test('does not stamp a rejected Codex model selection', async () => {
			const original = { id: '@provider=openai:gpt-5.6-sol' };
			const { codexAgent, defaultChat, effects, session } = createCodexTurnHarness(withCodexSessionModel(undefined, original));
			codexAgent.chatModel = { id: '@provider=vscode-proxy:gpt-5.6-sol' };
			codexAgent.chats.changeModel = async () => { throw new Error('model selection failed'); };
			const failed = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, envelope => envelope.action.type === ActionType.ChatError));
			const action = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: codexAgent.chatModel },
			} as const;
			stateManager.dispatchServerAction(defaultChat, action);
			effects.handleAction(defaultChat, action);
			await failed;

			assert.strictEqual(readCodexSessionModel(stateManager.getSessionState(session.toString()))?.id, original.id);
		});

		test('does not overwrite the session model from a Codex peer chat', async () => {
			const original = { id: '@provider=openai:gpt-5.6-sol' };
			const { codexAgent, effects, session } = createCodexTurnHarness(withCodexSessionModel(undefined, original));
			const peer = buildChatUri(session.toString(), 'peer-1');
			stateManager.addChat(session.toString(), peer, creationTimeChatStorageResource(session.toString(), peer, buildDefaultChatUri(session.toString())), { title: 'Peer', origin: { kind: ChatOriginKind.User } });
			codexAgent.chatModel = { id: '@provider=vscode-proxy:gpt-5.6-sol' };
			const sent = new DeferredPromise<void>();
			codexAgent.sendMessage = async () => { sent.complete(); };
			const action = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: codexAgent.chatModel },
			} as const;
			stateManager.dispatchServerAction(peer, action);
			effects.handleAction(peer, action);
			await sent.p;

			assert.strictEqual(readCodexSessionModel(stateManager.getSessionState(session.toString()))?.id, original.id);
		});
	});

	// ---- handleAction: chat/turnStarted agent selection --------------------

	suite('handleAction — chat/turnStarted agent selection', () => {

		test('calls changeAgent on the agent for the session default chat before sending the message', async () => {
			setupSession();
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, agent: { uri: 'file:///agents/reviewer.md' } },
			});

			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.changeAgentCalls, [{ session: URI.parse(sessionUri.toString()), agent: { uri: 'file:///agents/reviewer.md' }, chat: URI.parse(defaultChatUri) }]);
		});

		test('forwards the chat channel for an additional (peer) chat', async () => {
			setupSession();
			const chatChannel = buildChatUri(sessionUri.toString(), 'peer-1');
			stateManager.addChat(sessionUri.toString(), chatChannel, creationTimeChatStorageResource(sessionUri.toString(), chatChannel, buildDefaultChatUri(sessionUri.toString())));
			sideEffects.handleAction(chatChannel, {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, agent: { uri: 'file:///agents/reviewer.md' } },
			});

			await new Promise(r => setTimeout(r, 10));

			assert.deepStrictEqual(agent.changeAgentCalls.map(call => ({
				session: call.session.toString(),
				agent: call.agent,
				chat: call.chat?.toString(),
			})), [{ session: sessionUri.toString(), agent: { uri: 'file:///agents/reviewer.md' }, chat: chatChannel }]);
		});
	});

	// ---- registerProgressListener ---------------------------------------

	suite('registerProgressListener', () => {

		test('rehydrates an aggregate reported before the resumed chat catalog exists', () => {
			const sequences: number[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => sequences.push(envelope.serverSeq)));
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({
				kind: 'chat_usage', chat: URI.parse(defaultChatUri),
				usage: { totalNanoAiu: 600_000_000, aiCreditsStatus: 'complete' },
			});
			setupSession();
			assert.deepStrictEqual(readChatUsage(stateManager.getSessionState(sessionUri.toString()), defaultChatUri), { totalNanoAiu: 600_000_000, aiCreditsStatus: 'complete' });
			assert.deepStrictEqual(sequences, [...sequences].sort((a, b) => a - b));
		});

		test('publishes late billing on the exact chat without changing canceled turns or peer metadata', () => {
			setupSession(undefined, { unrelatedSession: 'preserved' });
			const peer = buildChatUri(sessionUri, 'independent-peer');
			stateManager.addChat(sessionUri.toString(), peer, peer, { title: 'Peer' });
			startTurn('cancelled-image');
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'cancelled-image', duration: 100 });
			const canceled = stateManager.getChatState(defaultChatUri)?.turns;
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));
			disposables.add(sideEffects.registerProgressListener(agent));
			const usage = { totalNanoAiu: 600_000_000, aiCreditsStatus: 'complete' as const };
			agent.fireProgress({ kind: 'chat_usage', chat: URI.parse(defaultChatUri), usage });
			agent.fireProgress({ kind: 'chat_usage', chat: URI.parse(defaultChatUri), usage });
			agent.fireProgress({ kind: 'chat_usage', chat: URI.parse(peer), usage: { totalNanoAiu: 250_000_000, aiCreditsStatus: 'partial' } });

			assert.deepStrictEqual({
				canceled: stateManager.getChatState(defaultChatUri)?.turns,
				active: stateManager.getChatState(defaultChatUri)?.activeTurn,
				billing: readChatUsage(stateManager.getSessionState(sessionUri.toString()), defaultChatUri),
				peerBilling: readChatUsage(stateManager.getSessionState(sessionUri.toString()), peer),
				sessionMeta: stateManager.getSessionState(sessionUri.toString())?._meta,
				actions: envelopes.map(envelope => envelope.action.type),
			}, {
				canceled, active: undefined, billing: usage,
				peerBilling: { totalNanoAiu: 250_000_000, aiCreditsStatus: 'partial' },
				sessionMeta: {
					unrelatedSession: 'preserved',
					'vscode.chatUsage': {
						[defaultChatUri]: usage,
						[peer]: { totalNanoAiu: 250_000_000, aiCreditsStatus: 'partial' },
					},
				},
				actions: [ActionType.SessionMetaChanged, ActionType.SessionMetaChanged],
			});
		});

		test('publishes a resumed peer aggregate only after that exact chat enters the catalog', () => {
			setupSession(undefined, { unrelatedSession: 'preserved' });
			disposables.add(sideEffects.registerProgressListener(agent));
			const peer = buildChatUri(sessionUri, 'resumed-peer');
			const usage = { totalNanoAiu: 600_000_000, aiCreditsStatus: 'complete' as const };
			agent.fireProgress({ kind: 'chat_usage', chat: URI.parse(peer), usage });
			assert.strictEqual(readChatUsage(stateManager.getSessionState(sessionUri.toString()), peer), undefined);
			stateManager.addChat(sessionUri.toString(), peer, peer, { title: 'Resumed peer' });
			assert.deepStrictEqual(stateManager.getSessionState(sessionUri.toString())?._meta, {
				unrelatedSession: 'preserved',
				'vscode.chatUsage': { [peer]: usage },
			});
		});

		test('removing a chat removes only its aggregate billing metadata', () => {
			const peer = buildChatUri(sessionUri, 'removed-peer');
			setupSession(undefined, {
				unrelatedSession: 'preserved',
				'vscode.chatUsage': { [defaultChatUri]: { totalNanoAiu: 600_000_000 }, [peer]: { totalNanoAiu: 250_000_000 } },
			});
			stateManager.addChat(sessionUri.toString(), peer, peer, { title: 'Peer' });
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionChatRemoved, chat: peer });
			assert.deepStrictEqual(stateManager.getSessionState(sessionUri.toString())?._meta, {
				unrelatedSession: 'preserved',
				'vscode.chatUsage': { [defaultChatUri]: { totalNanoAiu: 600_000_000 } },
			});
		});

		test('emits auth-required notifications when observable state becomes required', () => {
			const notifications: INotification[] = [];
			disposables.add(stateManager.onDidEmitNotification(notification => notifications.push(notification)));
			disposables.add(sideEffects.registerProgressListener(agent));
			const requirement = {
				resource: {
					resource: 'https://api.github.com',
					authorization_servers: ['https://github.com/login/oauth'],
				},
				reason: AuthRequiredReason.Expired,
			};

			agent.setAuthenticationRequired(requirement);
			agent.setAuthenticationRequired(undefined);
			agent.setAuthenticationRequired(requirement);

			assert.deepStrictEqual(notifications.filter(notification => notification.type === 'auth/required'), [
				{ type: 'auth/required', channel: ROOT_STATE_URI, ...requirement },
				{ type: 'auth/required', channel: ROOT_STATE_URI, ...requirement },
			]);
		});

		test('forwards provider setup progress on the root channel without requiring a session', () => {
			const progress = disposables.add(new Emitter<Omit<ProgressParams, 'channel'>>());
			const notifications: INotification[] = [];
			disposables.add(stateManager.onDidEmitNotification(notification => notifications.push(notification)));
			const registration = disposables.add(sideEffects.registerProgressListener(Object.assign(agent, { onDidReportProgress: progress.event })));
			progress.fire({ progressToken: 'policy', progress: 0, total: 1, message: 'Waiting for policy' });
			progress.fire({ progressToken: 'policy', progress: 1, total: 1 });
			registration.dispose();
			progress.fire({ progressToken: 'ignored', progress: 0 });
			assert.deepStrictEqual(notifications, [
				{ type: 'root/progress', channel: ROOT_STATE_URI, progressToken: 'policy', progress: 0, total: 1, message: 'Waiting for policy' },
				{ type: 'root/progress', channel: ROOT_STATE_URI, progressToken: 'policy', progress: 1, total: 1 },
			]);
		});

		test('maps agent progress events to state actions', () => {
			setupSession();
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'msg-1', content: 'hi' } },
			});

			// First delta creates a response part (not a delta action)
			assert.ok(envelopes.some(e => e.action.type === ActionType.ChatResponsePart));
		});

		test('does not route stale actions into a force-started turn', () => {
			setupSession();
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 1000,
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-2', 'continue', '2025-01-01T00:01:00.000Z'));
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'stale-part', content: 'stale response' } },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 100, outputTokens: 50, model: 'stale-model' } },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 199029),
			});

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-2', part: { kind: ResponsePartKind.Markdown, id: 'fresh-part', content: 'fresh' } },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatDelta, turnId: 'turn-2', partId: 'fresh-part', content: ' response' },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatUsage, turnId: 'turn-2', usage: { inputTokens: 20, outputTokens: 10, model: 'fresh-model' } },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-2', 2000),
			});

			const state = stateManager.getSessionState(defaultChatUri);
			assert.deepStrictEqual(state?.turns.map(turn => ({
				id: turn.id,
				state: turn.state,
				duration: turn.duration,
				message: turn.message.text,
				markdown: turn.responseParts
					.filter(part => part.kind === ResponsePartKind.Markdown)
					.map(part => part.content)
					.join(''),
				usage: turn.usage,
			})), [{
				id: 'turn-1',
				state: TurnState.Cancelled,
				duration: 1000,
				message: 'hello',
				markdown: '',
				usage: undefined,
			}, {
				id: 'turn-2',
				state: TurnState.Complete,
				duration: 2000,
				message: 'continue',
				markdown: 'fresh response',
				usage: { inputTokens: 20, outputTokens: 10, model: 'fresh-model' },
			}]);
		});

		test('preserves the turn id of a provider-initiated turn when idle', () => {
			setupSession();
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, chatTurnComplete('turn-1', 1000));
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatTurnStarted,
					turnId: 'provider-turn',
					startedAt: '2025-01-01T00:01:00.000Z',
					message: { text: 'provider notification', origin: { kind: MessageKind.SystemNotification } },
				},
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'provider-turn', part: { kind: ResponsePartKind.Markdown, id: 'provider-part', content: 'provider response' } },
			});

			const state = stateManager.getSessionState(defaultChatUri);
			assert.deepStrictEqual({
				turnId: state?.activeTurn?.id,
				message: state?.activeTurn?.message.text,
				responseParts: state?.activeTurn?.responseParts,
			}, {
				turnId: 'provider-turn',
				message: 'provider notification',
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'provider-part', content: 'provider response' }],
			});
		});

		test('does not replace an active turn with a stale turn start', () => {
			setupSession();
			startTurn('turn-2');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnStarted('turn-1', 'stale request', '2025-01-01T00:00:00.000Z'),
			});

			assert.deepStrictEqual({
				turnId: stateManager.getSessionState(defaultChatUri)?.activeTurn?.id,
				message: stateManager.getSessionState(defaultChatUri)?.activeTurn?.message.text,
			}, {
				turnId: 'turn-2',
				message: 'hello',
			});
		});

		for (const phaseStatus of ['succeeded', 'failed', 'cancelled'] as const) {
			test(`Fusion ${phaseStatus} phase is visible progress without tool execution accounting`, () => {
				setupSession();
				disposables.add(sideEffects.registerProgressListener(agent));
				const metadata = {
					toolKind: 'fusionPhase',
					fusionPhase: { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status: 'running', startedAt: 0 },
				};
				const actions: ChatAction[] = [
					chatTurnStarted('fusion-turn', 'Run Fusion', '2025-01-01T00:00:00.000Z'),
					chatToolCallStart('fusion-turn', 'fusion:fusion-1:phase-1', 'hydrafusion_phase', 'Main pass', { _meta: metadata }),
					chatToolCallReady('fusion-turn', 'fusion:fusion-1:phase-1', 'Main pass', { confirmed: ToolCallConfirmationReason.NotNeeded, _meta: metadata }),
					{
						type: ActionType.ChatToolCallComplete, turnId: 'fusion-turn', toolCallId: 'fusion:fusion-1:phase-1',
						result: { success: phaseStatus === 'succeeded', pastTenseMessage: 'Main pass ended' },
						_meta: { ...metadata, fusionPhase: { ...metadata.fusionPhase, status: phaseStatus } },
					},
					chatTurnComplete('fusion-turn', 1000),
				];
				for (const action of actions) {
					agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action });
				}

				const completed = telemetryService.events.find(event => event.eventName === 'agentHost.turnCompleted')?.data as IAgentHostTurnCompletedEvent | undefined;
				const phase = stateManager.getChatState(defaultChatUri)?.turns[0].responseParts[0];
				assert.deepStrictEqual({
					visibleProgress: typeof completed?.timeToFirstProgress === 'number',
					substantiveProgress: completed?.timeToFirstSubstantiveProgress,
					toolEvents: telemetryService.events.filter(event => event.eventName === 'languageModelToolInvoked' || event.eventName === 'agentHost.toolInvoked'),
					providerCompletions: agent.clientToolCallCompleteCalls,
					status: phase?.kind === ResponsePartKind.ToolCall ? readToolCallMeta(phase.toolCall).fusionPhase?.status : undefined,
				}, {
					visibleProgress: true, substantiveProgress: undefined, toolEvents: [], providerCompletions: [], status: phaseStatus,
				});
			});
		}

		test('stale completion does not clear active turn tool tracking', () => {
			setupSession();
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 1000,
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-2', 'continue', '2025-01-01T00:01:00.000Z'));
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-2', 'active-tool', 'read', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 199029),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallComplete('turn-2', 'active-tool', { success: true, pastTenseMessage: 'Read file' }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-2', 1000),
			});

			assert.deepStrictEqual(
				telemetryService.events.filter(event => event.eventName === 'languageModelToolInvoked').map(event => event.eventName),
				['languageModelToolInvoked'],
			);
		});

		test('returns a disposable that stops listening', () => {
			setupSession();
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			const listener = sideEffects.registerProgressListener(agent);

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'msg-1', content: 'before' } },
			});
			assert.strictEqual(envelopes.filter(e => e.action.type === ActionType.ChatResponsePart).length, 1);

			listener.dispose();
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'msg-2', content: 'after' } },
			});
			assert.strictEqual(envelopes.filter(e => e.action.type === ActionType.ChatResponsePart).length, 1);
		});

		test('customizations change publishes once, then dedupes identical re-fetches', async () => {
			setupSession();

			// Return a freshly-built array of freshly-built objects on every
			// fetch (matching real providers, which re-scan disk each time) so
			// the dedup is proven to rely on structural equality, not reference
			// identity.
			const makeCustomizations = (): Customization[] => [
				{ type: CustomizationType.Plugin, id: customizationId('file:///plugin-a'), uri: 'file:///plugin-a', name: 'Plugin A', load: { kind: CustomizationLoadStatus.Loaded } },
			];
			let fetchCalls = 0;
			const thirdFetch = new DeferredPromise<void>();
			agent.getSessionCustomizations = async () => {
				if (++fetchCalls === 3) {
					thirdFetch.complete();
				}
				return makeCustomizations();
			};

			const changed: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => {
				if (e.action.type === ActionType.SessionCustomizationsChanged) {
					changed.push(e);
				}
			}));
			disposables.add(sideEffects.registerProgressListener(agent));

			// First change: fetch + publish.
			agent.fireCustomizationsChange();
			await waitForState(stateManager, () => changed.length >= 1 || undefined);
			assert.strictEqual(changed.length, 1);

			// Subsequent changes that resolve to structurally-equal customizations
			// (e.g. the O(N^2) fan-out from a shared `~/.claude` edit) must not
			// re-publish, even though each fetch returns a brand-new array.
			agent.fireCustomizationsChange();
			agent.fireCustomizationsChange();
			// Publishes are serialized per session, so the second re-fetch was compared before the third started.
			await thirdFetch.p;
			assert.strictEqual(changed.length, 1, 'identical customizations must not re-publish');
			assert.ok(fetchCalls >= 3, 'each change still re-fetches to compare');
		});

		test('re-publishes after session eviction + restore even when customizations are unchanged', async () => {
			setupSession();

			const makeCustomizations = (): Customization[] => [
				{ type: CustomizationType.Plugin, id: customizationId('file:///plugin-a'), uri: 'file:///plugin-a', name: 'Plugin A', load: { kind: CustomizationLoadStatus.Loaded } },
			];
			agent.getSessionCustomizations = async () => makeCustomizations();

			const changed: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => {
				if (e.action.type === ActionType.SessionCustomizationsChanged) {
					changed.push(e);
				}
			}));
			disposables.add(sideEffects.registerProgressListener(agent));

			// Initial publish populates the session state's customizations.
			agent.fireCustomizationsChange();
			await waitForState(stateManager, () => changed.length >= 1 || undefined);
			assert.strictEqual(changed.length, 1);

			// Idle-evict then restore the same session URI: the restored state
			// starts without customizations. Because dedup compares against the
			// authoritative session state (not a stale side cache), the next
			// refresh must publish again even though the resolved set is
			// structurally identical to the prior incarnation's.
			stateManager.removeSession(sessionUri.toString());
			setupSession();

			agent.fireCustomizationsChange();
			await waitForState(stateManager, () => changed.length >= 2 || undefined);
			assert.strictEqual(changed.length, 2, 'restored session must receive its customizations');
		});
	});

	// ---- agents observable --------------------------------------------------

	suite('agents observable', () => {

		test('dispatches root/agentsChanged without fetching models when observable changes', async () => {
			agentList.set([], undefined);
			const envelope = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, e => {
				if (e.action.type !== ActionType.RootAgentsChanged) {
					return false;
				}
				return e.action.agents.length === 1;
			}));
			agentList.set([agent], undefined);
			const { action } = await envelope;
			assert.strictEqual(action.type, ActionType.RootAgentsChanged);

			assert.deepStrictEqual(action.agents[0].models, []);
		});

		test('model observable update publishes models', async () => {
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const envelope = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, e => {
				if (e.action.type !== ActionType.RootAgentsChanged) {
					return false;
				}
				return e.action.agents[0]?.models.length === 1;
			}));
			agent.setModels([{ provider: 'mock', id: 'mock-model', name: 'mock Model', maxContextWindow: 128000, maxOutputTokens: 16000, maxPromptTokens: 112000, supportsVision: false }]);
			await envelope;

			const actions = envelopes.map(e => e.action).filter(action => action.type === ActionType.RootAgentsChanged);
			const action = actions[actions.length - 1];
			assert.ok(action, 'should dispatch root/agentsChanged');
			assert.deepStrictEqual(action.agents[0].models, [{
				id: 'mock-model',
				provider: 'mock',
				name: 'mock Model',
				maxContextWindow: 128000,
				maxOutputTokens: 16000,
				maxPromptTokens: 112000,
				supportsVision: false,
				policyState: undefined,
				configSchema: undefined,
				_meta: undefined,
			}]);
		});

		test('model observable update publishes model metadata', async () => {
			const envelope = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, e => {
				if (e.action.type !== ActionType.RootAgentsChanged) {
					return false;
				}
				return e.action.agents[0]?.models.length === 1;
			}));
			agent.setModels([{ provider: 'mock', id: 'mock-model', name: 'mock Model', maxContextWindow: 128000, supportsVision: false, _meta: { multiplierNumeric: 2 } }]);

			const { action } = await envelope;

			assert.strictEqual(action.type, ActionType.RootAgentsChanged);
			assert.deepStrictEqual(action.agents[0].models[0]._meta, { multiplierNumeric: 2 });
		});

		test('publishes the agent\'s utility model recommendation in its metadata, and withdraws it', async () => {
			const published: unknown[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => {
				if (e.action.type === ActionType.RootAgentsChanged) {
					published.push(e.action.agents[0]?._meta);
				}
			}));
			agent.setModels([{ provider: 'mock', id: 'small', name: 'Small', supportsVision: false, _meta: withModelResponsesCapabilityMeta(undefined) }]);
			agent.setUtilityModel({ id: 'small', config: { thinkingLevel: 'off' } });
			agent.setUtilityModel(undefined);

			assert.deepStrictEqual(published, [undefined, { [AGENT_UTILITY_MODEL_META_KEY]: { id: 'small', config: { thinkingLevel: 'off' } } }, undefined]);
		});

		test('unchanged model observable update does not dispatch unchanged agent infos', async () => {
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
			const models = [{ provider: 'mock' as const, id: 'mock-model', name: 'mock Model', maxContextWindow: 128000, supportsVision: false }];

			const envelope = Event.toPromise(Event.filter(stateManager.onDidEmitEnvelope, e => {
				if (e.action.type !== ActionType.RootAgentsChanged) {
					return false;
				}
				return e.action.agents[0]?.models.length === 1;
			}));
			agent.setModels(models);
			await envelope;
			envelopes.length = 0;
			agent.setModels([...models]);
			await Promise.resolve();
			await Promise.resolve();

			assert.strictEqual(envelopes.filter(e => e.action.type === ActionType.RootAgentsChanged).length, 0);
		});
	});

	// ---- Pending message sync -----------------------------------------------

	suite('pending message sync', () => {

		test('rejects pending messages on a non-chat channel', () => {
			setupSession();

			assert.throws(() => sideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Queued,
				id: 'malformed',
				message: { text: 'malformed', origin: { kind: MessageKind.User } },
			}), /chat\/pendingMessageSet must be handled on an AHP chat channel/);
		});

		test('syncs steering message to agent on ChatPendingMessageSet', () => {
			setupSession();
			startTurn('active');

			const action = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Steering,
				id: 'steer-1',
				message: { text: 'focus on tests', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action, 'client-editor', AgentHostClientType.EditorWindow);

			assert.strictEqual(agent.setPendingMessagesCalls.length, 1);
			assert.deepStrictEqual({
				chat: agent.setPendingMessagesCalls[0].chat.toString(),
				steeringMessage: agent.setPendingMessagesCalls[0].steeringMessage,
				queuedMessages: agent.setPendingMessagesCalls[0].queuedMessages,
				senderClientId: agent.setPendingMessagesCalls[0].steeringSender?.clientId,
				senderClientType: agent.setPendingMessagesCalls[0].steeringSender?.clientContext.clientType,
			}, {
				chat: defaultChatUri,
				steeringMessage: { id: 'steer-1', kind: PendingMessageKind.Steering, message: { text: 'focus on tests', origin: { kind: MessageKind.User } } },
				queuedMessages: [],
				senderClientId: 'client-editor',
				senderClientType: AgentHostClientType.EditorWindow,
			});
		});

		test('syncs server-dispatched steering message to agent', () => {
			setupSession();
			startTurn('active');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering,
				id: 'server-steer',
				message: { text: 'focus on tests', origin: { kind: MessageKind.Agent } },
			});

			assert.deepStrictEqual(agent.setPendingMessagesCalls.map(call => ({
				chat: call.chat.toString(),
				steeringMessage: call.steeringMessage,
				queuedMessages: call.queuedMessages,
				steeringSender: call.steeringSender,
			})), [{
				chat: defaultChatUri,
				steeringMessage: { id: 'server-steer', kind: PendingMessageKind.Steering, message: { text: 'focus on tests', origin: { kind: MessageKind.Agent } } },
				queuedMessages: [],
				steeringSender: undefined,
			}]);
		});

		test('syncs a peer chat steering message addressed by the peer chat URI', () => {
			setupSession();
			const peerChatUri = URI.parse(buildChatUri(sessionUri.toString(), 'peer-steer'));
			stateManager.addChat(sessionUri.toString(), peerChatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), peerChatUri.toString(), buildDefaultChatUri(sessionUri.toString())));
			startTurn('active-peer', peerChatUri.toString());

			const action = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Steering,
				id: 'steer-peer',
				message: { text: 'steer the peer', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(peerChatUri.toString(), action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(peerChatUri.toString(), action);

			assert.strictEqual(agent.setPendingMessagesCalls.length, 1);
			assert.deepStrictEqual({
				chat: agent.setPendingMessagesCalls[0].chat.toString(),
				steeringId: agent.setPendingMessagesCalls[0].steeringMessage?.id,
			}, {
				chat: peerChatUri.toString(),
				steeringId: 'steer-peer',
			});
		});

		test('syncs queued message and preserves the enqueuing client attribution', async () => {
			setupSession();

			const action = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-1',
				message: { text: 'queued message', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action, 'client-editor', AgentHostClientType.EditorWindow);

			// Queued messages are not forwarded to the agent; the server controls consumption
			assert.deepStrictEqual(agent.setPendingMessagesCalls, []);

			// Session was idle, so the queued message is consumed immediately
			await waitForSendMessageCalls(1);
			assert.deepStrictEqual(agent.sendMessageCalls[0], {
				session: URI.parse(sessionUri.toString()),
				chat: URI.parse(defaultChatUri),
				prompt: 'queued message',
				attachments: undefined,
				senderClientId: 'client-editor',
				clientType: 'editor_window',
			});
		});

		test('parses queued protocol attachment URI strings before passing them to the agent', async () => {
			setupSession();
			const fileUri = URI.file('/workspace/queued.ts');
			const action: ChatAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-uri',
				message: { text: 'queued message', origin: { kind: MessageKind.User }, attachments: [{ type: MessageAttachmentKind.Resource, uri: fileUri.toString(), label: 'queued.ts', displayKind: 'document' }] },
			};

			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action);
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual(agent.sendMessageCalls, [{
				session: URI.parse(sessionUri.toString()),
				chat: URI.parse(defaultChatUri),
				prompt: 'queued message',
				attachments: [{ type: MessageAttachmentKind.Resource, uri: fileUri.toString(), label: 'queued.ts', displayKind: 'document' }],
			}]);
		});

		test('logs telemetry when sending a queued user message', () => {
			setupSession();

			const action = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-telemetry',
				message: { text: 'queued message', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action);

			assert.deepStrictEqual(telemetryService.events, [{
				eventName: 'agentHost.userMessageSent',
				data: {
					provider: 'mock',
					isOtelEnabled: false,
					hostLaunchKind: 'vscode_main_process',
					initiatorClientId: undefined,
					initiatorClientType: 'unknown',
					initiatorConnectionKind: 'unknown',
					initiatorTransportKind: 'unknown',
					agentSessionId: 'session-1',
					chatSessionId: getTelemetryChatSessionId(defaultChatUri),
					turnId: stateManager.getActiveTurnId(defaultChatUri),
					source: 'queued',
					messageOriginKind: 'user',
					messageActorKind: 'user',
					isSubagentSession: false,
					turnCount: 0,
					attachmentCount: 0,
				},
			}]);
		});

		test('does not forward queued-message removal to the provider', () => {
			setupSession();

			// Add a queued message
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-rm',
				message: { text: 'will be removed', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);

			agent.setPendingMessagesCalls.length = 0;

			// Remove
			const removeAction = {
				type: ActionType.ChatPendingMessageRemoved as const,
				kind: PendingMessageKind.Queued,
				id: 'q-rm',
			};
			stateManager.dispatchClientAction(defaultChatUri, removeAction, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, removeAction);

			assert.deepStrictEqual(agent.setPendingMessagesCalls, []);
		});

		test('does not forward queue reordering to the provider', () => {
			setupSession();

			// Add two queued messages
			const setA = { type: ActionType.ChatPendingMessageSet as const, kind: PendingMessageKind.Queued, id: 'q-a', message: { text: 'A', origin: { kind: MessageKind.User } } };
			stateManager.dispatchClientAction(defaultChatUri, setA, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setA);

			const setB = { type: ActionType.ChatPendingMessageSet as const, kind: PendingMessageKind.Queued, id: 'q-b', message: { text: 'B', origin: { kind: MessageKind.User } } };
			stateManager.dispatchClientAction(defaultChatUri, setB, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, setB);

			agent.setPendingMessagesCalls.length = 0;

			// Reorder
			const reorderAction = { type: ActionType.ChatQueuedMessagesReordered as const, order: ['q-b', 'q-a'] };
			stateManager.dispatchClientAction(defaultChatUri, reorderAction, { clientId: 'test', clientSeq: 3 });
			sideEffects.handleAction(defaultChatUri, reorderAction);

			assert.deepStrictEqual(agent.setPendingMessagesCalls, []);
		});
	});

	// ---- Queued message consumption -----------------------------------------

	suite('queued message consumption', () => {

		test('auto-starts turn from queued message on idle', async () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));

			// Queue a message while a turn is active
			startTurn('turn-1');
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-auto',
				message: { text: 'auto queued', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);

			// Message should NOT be consumed yet (turn is active)
			assert.strictEqual(agent.sendMessageCalls.length, 0);

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			// Fire idle → turn completes → queued message should be consumed
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			const turnComplete = envelopes.find(e => e.action.type === ActionType.ChatTurnComplete);
			assert.ok(turnComplete, 'should dispatch session/turnComplete');

			const turnStarted = envelopes.find(e => e.action.type === ActionType.ChatTurnStarted);
			assert.ok(turnStarted, 'should dispatch session/turnStarted for queued message');
			assert.strictEqual((turnStarted!.action as { queuedMessageId?: string }).queuedMessageId, 'q-auto');

			await waitForSendMessageCalls(1);
			assert.strictEqual(agent.sendMessageCalls.length, 1);
			assert.strictEqual(agent.sendMessageCalls[0].prompt, 'auto queued');

			// Queued message should be removed from state
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.queuedMessages, undefined);
		});

		test('a queued message of a chat being moved waits for the move to end', async () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			startTurn('turn-1');
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-held',
				message: { text: 'after the move', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);
			const admission = stateManager.holdChatAdmission([defaultChatUri]);

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});
			const heldQueue = stateManager.getChatState(defaultChatUri)?.queuedMessages?.map(message => message.id);
			admission.dispose();
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({ heldQueue, sent: agent.sendMessageCalls.map(call => call.prompt), queueAfter: stateManager.getChatState(defaultChatUri)?.queuedMessages }, {
				heldQueue: ['q-held'],
				sent: ['after the move'],
				queueAfter: undefined,
			});
		});

		test('a queued message of a chat whose folder isolate_session moves waits until the folder moved, and then launches instead of the continuation', async () => {
			const moved = new DeferredPromise<URI>();
			let folderIsolation: IFolderIsolationService | undefined;
			sideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				authenticationService,
				folderIsolationHost: { validateFolderIsolation: () => { }, isolateChatFolder: () => moved.p },
				onDidCreateFolderIsolation: service => folderIsolation = service,
			}, undefined, disposables.add(new AgentHostTelemetryService(telemetryService)));
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			startTurn('turn-1');
			folderIsolation!.request(sessionUri, URI.parse(defaultChatUri), 'turn-1', [URI.file('/work/lib')], undefined);
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-moving',
				message: { text: 'after the move', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});
			await timeout(0);
			const whileMoving = {
				sent: agent.sendMessageCalls.length,
				queue: stateManager.getChatState(defaultChatUri)?.queuedMessages?.map(message => message.id),
				moving: folderIsolation!.isMoving(defaultChatUri),
			};
			moved.complete(URI.file('/work/lib.worktrees/task'));
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({ whileMoving, sent: agent.sendMessageCalls.map(call => call.prompt), moving: folderIsolation!.isMoving(defaultChatUri) }, {
				whileMoving: { sent: 0, queue: ['q-moving'], moving: true },
				// The queued message launches once the folder moved, in place of the continuation
				sent: ['after the move'],
				moving: false,
			});
		});

		test('waits for pending steering before consuming a queued message', async () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			startTurn('turn-original');

			const queuedAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'queued-1',
				message: { text: 'queued', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, queuedAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, queuedAction);

			const steeringAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Steering,
				id: 'steering-1',
				message: { text: 'steering', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, steeringAction, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, steeringAction);

			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-original', 1000),
			});
			assert.strictEqual(agent.sendMessageCalls.length, 0, 'queued message must wait for steering to start');

			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatTurnStarted,
					turnId: 'turn-steering',
					startedAt: new Date().toISOString(),
					message: steeringAction.message,
					queuedMessageId: steeringAction.id,
				},
			});
			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-steering', 1000),
			});

			await waitForSendMessageCalls(1);
			assert.deepStrictEqual(agent.sendMessageCalls.map(call => call.prompt), ['queued']);
		});

		test('does not drain queued messages when the cancelled turn completes late', () => {
			// Cancelling a turn means "stop": messages queued behind it must stay
			// queued for the user to dequeue/run manually, not auto-start. (A
			// message the user sends *after* the abort is consumed separately via
			// the ChatPendingMessageSet path once cancellation clears the turn.)
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));

			// Queue a message while a turn is active.
			startTurn('turn-1');
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-after-abort',
				message: { text: 'queued behind abort', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);

			// Not consumed yet — the turn is still active.
			assert.strictEqual(agent.sendMessageCalls.length, 0);

			// Cancel the active turn (client abort).
			const cancelAction = { type: ActionType.ChatTurnCancelled as const, turnId: 'turn-1', duration: 1000 };
			stateManager.dispatchClientAction(defaultChatUri, cancelAction, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, cancelAction);

			const truncateAction = { type: ActionType.ChatTruncated as const };
			stateManager.dispatchClientAction(defaultChatUri, truncateAction, { clientId: 'test', clientSeq: 3 });
			sideEffects.handleAction(defaultChatUri, truncateAction);

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 2000),
			});

			// The queued message must NOT auto-start, and must remain queued.
			assert.strictEqual(agent.sendMessageCalls.length, 0, 'cancelling must not drain queued messages');
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.turns.length, 0, 'the cancelled turn should no longer be retained in history');
			assert.strictEqual(state?.queuedMessages?.length, 1, 'queued message should remain for manual dequeue');
			assert.strictEqual(state?.queuedMessages?.[0].id, 'q-after-abort');
		});

		test('intercepts queued /rename and drains the message queued behind it', async () => {
			setupSession();
			// `/rename` persists the new title, so use a side effects instance
			// whose `openDatabase` returns a real database (the suite default
			// throws).
			const renameSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(),
			});
			disposables.add(renameSideEffects.registerProgressListener(agent));

			// Queue a `/rename` followed by a normal message while a turn is active
			startTurn('turn-1');
			for (const msg of [
				{ id: 'q-rename', text: '/rename Queued Title' },
				{ id: 'q-after', text: 'after rename' },
			]) {
				const setAction = {
					type: ActionType.ChatPendingMessageSet as const,
					kind: PendingMessageKind.Queued,
					id: msg.id,
					message: { text: msg.text, origin: { kind: MessageKind.User } },
				};
				stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
				renameSideEffects.handleAction(defaultChatUri, setAction);
			}

			// Fire idle → turn completes → `/rename` is consumed and intercepted,
			// then the message queued behind it must be drained to the agent.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			// The `/rename` must not reach the agent; only the message behind it does
			await waitForSendMessageCalls(1);
			assert.strictEqual(agent.sendMessageCalls.length, 1);
			assert.strictEqual(agent.sendMessageCalls[0].prompt, 'after rename');

			// Both queued messages should be drained from state
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.queuedMessages, undefined);
			assert.strictEqual(state?.title, 'Queued Title');
		});

		test('replaces a queued bang command title with the following real message', async () => {
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: '',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady });
			const db = new TestSessionDatabase();
			const terminalManager = disposables.add(new TestAgentHostTerminalManager());
			const queuedSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createSessionDataService(db),
			}, undefined, undefined, undefined, terminalManager);
			disposables.add(queuedSideEffects.registerProgressListener(agent));

			startTurn('turn-1');
			for (const [id, text] of [['q-command', '!echo hi'], ['q-request', 'Explain the build']] as const) {
				const setAction = {
					type: ActionType.ChatPendingMessageSet as const,
					kind: PendingMessageKind.Queued,
					id,
					message: { text, origin: { kind: MessageKind.User } },
				};
				stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
				queuedSideEffects.handleAction(defaultChatUri, setAction);
			}

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});
			await terminalManager.commandFinishedListenerRegistered.p;
			terminalManager.fireCommandFinished({ commandId: '1', command: 'echo hi', exitCode: 0, output: 'hi\n' });
			await waitForSendMessageCalls(1);

			assert.deepStrictEqual({
				prompt: agent.sendMessageCalls[0].prompt,
				title: stateManager.getSessionState(sessionUri.toString())?.title,
				persistedTitle: await db.getMetadata('customTitle'),
			}, {
				prompt: 'Explain the build',
				title: 'Explain the build',
				persistedTitle: 'Explain the build',
			});
		});

		test('drains a peer chat queued message to the owning session with the chat arg', async () => {
			setupSession();
			const chatUri = URI.parse(buildChatUri(sessionUri, 'peer-q'));
			stateManager.addChat(sessionUri.toString(), chatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), chatUri.toString(), buildDefaultChatUri(sessionUri.toString())));
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start a turn on the peer chat, then queue a message behind it.
			stateManager.dispatchClientAction(chatUri.toString(),
				chatTurnStarted('pturn-1', 'hi', '2025-01-01T00:00:00.000Z'),
				{ clientId: 'test', clientSeq: 1 });
			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'pq-1',
				message: { text: 'peer queued', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(chatUri.toString(), setAction, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(chatUri.toString(), setAction);

			assert.strictEqual(agent.sendMessageCalls.length, 0);

			// Idle on the peer chat → the queued message drains to the parent
			// session URI with the chat channel passed as the `chat` argument
			// so the harness routes it to the right peer SDK chat.
			agent.fireProgress({
				kind: 'action', resource: chatUri,
				action: chatTurnComplete('pturn-1', 1000),
			});

			await waitForSendMessageCalls(1);
			assert.deepStrictEqual(agent.sendMessageCalls.map(call => ({
				...call,
				session: call.session.toString(),
				chat: call.chat?.toString(),
			})), [{
				session: sessionUri.toString(),
				prompt: 'peer queued',
				attachments: undefined,
				chat: chatUri.toString(),
			}]);
		});

		test('does not consume queued message while a turn is active', () => {
			setupSession();
			startTurn('turn-1');

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const setAction = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Queued,
				id: 'q-wait',
				message: { text: 'should wait', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, setAction);

			// No turn started for the queued message
			const turnStarted = envelopes.find(e => e.action.type === ActionType.ChatTurnStarted);
			assert.strictEqual(turnStarted, undefined, 'should not start a turn while one is active');
			assert.strictEqual(agent.sendMessageCalls.length, 0);

			// Queued message still in state
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.queuedMessages?.length, 1);
			assert.strictEqual(state?.queuedMessages?.[0].id, 'q-wait');
		});

		test('steering_consumed removes only the matching independent steering message', () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			const removals: string[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.ChatPendingMessageRemoved && envelope.action.kind === PendingMessageKind.Steering) {
					removals.push(envelope.action.id);
				}
			}));
			for (const id of ['a', 'b']) {
				stateManager.dispatchServerAction(defaultChatUri, {
					type: ActionType.ChatPendingMessageSet,
					kind: PendingMessageKind.Steering, id, message: { text: id, origin: { kind: MessageKind.User } },
				});
			}
			agent.fireProgress({ kind: 'steering_consumed', chat: URI.parse(defaultChatUri), id: 'a' });
			assert.deepStrictEqual({
				removals,
				pending: stateManager.getChatState(defaultChatUri)?.queuedMessages?.map(message => message.id),
			}, { removals: ['a'], pending: ['b'] });
		});

		test('dispatches ChatPendingMessageRemoved for steering messages on steering_consumed', () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const action = {
				type: ActionType.ChatPendingMessageSet as const,
				kind: PendingMessageKind.Steering,
				id: 'steer-rm',
				message: { text: 'steer me', origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action);

			// Removal is not dispatched synchronously; it waits for the agent
			let removal = envelopes.find(e =>
				e.action.type === ActionType.ChatPendingMessageRemoved &&
				(e.action as { kind: PendingMessageKind }).kind === PendingMessageKind.Steering
			);
			assert.strictEqual(removal, undefined, 'should not dispatch removal until steering_consumed');

			// Simulate the agent consuming the steering message
			agent.fireProgress({
				kind: 'steering_consumed',
				chat: URI.parse(defaultChatUri),
				id: 'steer-rm',
			});

			removal = envelopes.find(e =>
				e.action.type === ActionType.ChatPendingMessageRemoved &&
				(e.action as { kind: PendingMessageKind }).kind === PendingMessageKind.Steering
			);
			assert.ok(removal, 'should dispatch ChatPendingMessageRemoved for steering');
			assert.strictEqual((removal!.action as { id: string }).id, 'steer-rm');

			// Steering message should be removed from state
			const state = stateManager.getSessionState(sessionUri.toString());
			assert.strictEqual(state?.steeringMessage, undefined);
		});
	});

	// ---- handleAction: session/activeClientSet ----------------------

	suite('handleAction — session/activeClientSet', () => {

		test('fans out exact credentials without inheriting a sponsor for an unbound peer chat', () => {
			setupSession();
			const peer = buildChatUri(sessionUri, 'unsponsored-peer');
			stateManager.addChat(sessionUri.toString(), peer, creationTimeChatStorageResource(sessionUri.toString(), peer, defaultChatUri));
			const source: IAgentHostCredentialSource = {
				principal: { apiOrigin: 'https://api.github.com', userId: '42' },
				getCredential: () => undefined,
			};
			authenticationService.bindSessionCredentials(sessionUri.toString(), source, defaultChatUri);
			sideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'client-1', tools: [] },
			});
			assert.deepStrictEqual(agent.activeClientCalls.map(call => {
				const credentials = URI.isUri(call.context) ? undefined : call.context.credentials;
				return { chat: call.chat.toString(), exact: credentials === source, isolated: credentials?.principal?.userId };
			}), [
				{ chat: defaultChatUri, exact: true, isolated: '42' },
				{ chat: peer, exact: false, isolated: '42' },
			]);
		});

		setup(() => {
			disposables.add(sideEffects.registerProgressListener(agent));
		});

		test('calls setClientCustomizations and dispatches customizationsChanged once', async () => {
			setupSession();
			const pluginA: Customization = { type: CustomizationType.Plugin, id: customizationId('file:///plugin-a'), uri: 'file:///plugin-a', name: 'Plugin A', load: { kind: CustomizationLoadStatus.Loaded } };
			const pluginB: Customization = { type: CustomizationType.Plugin, id: customizationId('file:///plugin-b'), uri: 'file:///plugin-b', name: 'Plugin B', load: { kind: CustomizationLoadStatus.Loaded } };
			const pluginAClient: ClientPluginCustomization = { type: CustomizationType.Plugin, id: pluginA.id, uri: pluginA.uri, name: pluginA.name, };
			const pluginBClient: ClientPluginCustomization = { type: CustomizationType.Plugin, id: pluginB.id, uri: pluginB.uri, name: pluginB.name, };
			agent.getSessionCustomizations = async () => [pluginA, pluginB];

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const action: SessionAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'test-client',
					tools: [],
					customizations: [pluginAClient, pluginBClient]
				},
			};
			sideEffects.handleAction(sessionUri.toString(), action);

			// Wait for async setClientCustomizations
			await new Promise(r => setTimeout(r, 50));

			assert.deepStrictEqual(agent.setClientCustomizationsCalls, [{
				clientId: 'test-client',
				customizations: [pluginAClient, pluginBClient],
			}]);

			const customizationActions = envelopes
				.filter(e => e.action.type === ActionType.SessionCustomizationsChanged);
			assert.strictEqual(customizationActions.length, 1, 'should dispatch one full customizationsChanged replacement');
			assert.strictEqual(
				envelopes.filter(e => e.action.type === ActionType.SessionCustomizationUpdated).length,
				0,
				'should not dispatch customizationUpdated when progress matches the final state',
			);
		});

		test('dispatches customizationUpdated for sync progress after initial replacement', async () => {
			setupSession();
			const pluginAClient: ClientPluginCustomization = { type: CustomizationType.Plugin, id: customizationId('file:///plugin-a'), uri: 'file:///plugin-a', name: 'Plugin A', };
			let currentCustomizations: readonly Customization[] = [];
			agent.getSessionCustomizations = async () => currentCustomizations;
			agent.syncClientCustomizations = (session, clientId, customizations) => {
				agent.setClientCustomizationsCalls.push({ clientId, customizations });
				const loading: PluginCustomization = { ...pluginAClient, load: { kind: CustomizationLoadStatus.Loading } };
				currentCustomizations = [loading];
				agent.fireProgress({
					kind: 'action',
					resource: session,
					action: {
						type: ActionType.SessionCustomizationsChanged,
						customizations: [...currentCustomizations],
					},
				});
				void (async () => {
					await new Promise(resolve => setTimeout(resolve, 0));
					const loaded: PluginCustomization = { ...pluginAClient, load: { kind: CustomizationLoadStatus.Loaded } };
					currentCustomizations = [loaded];
					agent.fireProgress({
						kind: 'action',
						resource: session,
						action: {
							type: ActionType.SessionCustomizationUpdated,
							customization: loaded,
						},
					});
				})();
				return currentCustomizations.map(customization => ({ customization: customization as PluginCustomization }));
			};

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			sideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'test-client',
					tools: [],
					customizations: [pluginAClient],
				},
			});
			await new Promise(resolve => setTimeout(resolve, 50));

			const customizationsChanged = envelopes.filter(e => e.action.type === ActionType.SessionCustomizationsChanged);
			assert.strictEqual(customizationsChanged.length, 1);
			const firstCustomizationsChanged = customizationsChanged[0].action;
			assert.strictEqual(firstCustomizationsChanged.type, ActionType.SessionCustomizationsChanged);
			assert.deepStrictEqual(firstCustomizationsChanged.customizations, [{
				...pluginAClient,
				load: { kind: CustomizationLoadStatus.Loading },
			}]);

			const customizationUpdated = envelopes.filter(e => e.action.type === ActionType.SessionCustomizationUpdated);
			assert.deepStrictEqual(customizationUpdated.map(e => e.action), [{
				type: ActionType.SessionCustomizationUpdated,
				customization: { ...pluginAClient, load: { kind: CustomizationLoadStatus.Loaded } },
			}]);
		});

		test('rejects session actions emitted on a peer chat channel', () => {
			setupSession();
			const peerChatUri = URI.parse(buildChatUri(sessionUri, 'peer-customization'));
			stateManager.addChat(sessionUri.toString(), peerChatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), peerChatUri.toString(), buildDefaultChatUri(sessionUri.toString())));
			const customization: PluginCustomization = {
				type: CustomizationType.Plugin,
				id: customizationId('file:///peer-plugin'),
				uri: 'file:///peer-plugin',
				name: 'Peer Plugin',
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
				load: { kind: CustomizationLoadStatus.Loaded },
			};
			const handleAgentSignal: (agent: IAgent, signal: AgentSignal) => void = Reflect.get(Object.getPrototypeOf(sideEffects), '_handleAgentSignal');
			assert.throws(() => handleAgentSignal.call(sideEffects, agent, {
				kind: 'action',
				resource: peerChatUri,
				action: { type: ActionType.SessionCustomizationUpdated, customization },
			}), /must not be dispatched on chat channel/);
			assert.strictEqual(stateManager.getSessionState(sessionUri.toString())?.customizations, undefined);
		});

		test('clears client customizations when activeClient has no customizations', () => {
			setupSession();

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const action: SessionAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'test-client',
					tools: []
				},
			};
			sideEffects.handleAction(sessionUri.toString(), action);

			assert.deepStrictEqual(agent.setClientCustomizationsCalls, [{
				clientId: 'test-client',
				customizations: [],
			}]);
			const customizationActions = envelopes
				.filter(e => e.action.type === ActionType.SessionCustomizationsChanged);
			assert.strictEqual(customizationActions.length, 1);
			assert.deepStrictEqual(customizationActions[0].action, {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [],
			});
		});

		test('removes the active client from the provider after server disconnect cleanup', () => {
			setupSession();
			const peerChatUri = URI.parse(buildChatUri(sessionUri, 'peer-removal'));
			stateManager.addChat(sessionUri.toString(), peerChatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), peerChatUri.toString(), buildDefaultChatUri(sessionUri.toString())));
			const activeClientSet: SessionAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'test-client', tools: [] },
			};
			stateManager.dispatchClientAction(sessionUri.toString(), activeClientSet, { clientId: 'test-client', clientSeq: 1 });
			sideEffects.handleAction(sessionUri.toString(), activeClientSet);

			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionActiveClientRemoved,
				clientId: 'test-client',
			});

			assert.deepStrictEqual(agent.removeActiveClientCalls.map(call => ({
				chat: call.chat.toString(),
				clientId: call.clientId,
			})), [
				{ chat: defaultChatUri, clientId: 'test-client' },
				{ chat: peerChatUri.toString(), clientId: 'test-client' },
			]);
		});

		test('removes the active client from the provider after a client-dispatched removal', () => {
			setupSession();
			const peerChatUri = URI.parse(buildChatUri(sessionUri, 'peer-removal'));
			stateManager.addChat(sessionUri.toString(), peerChatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), peerChatUri.toString(), buildDefaultChatUri(sessionUri.toString())));

			sideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionActiveClientRemoved,
				clientId: 'test-client',
			});

			assert.deepStrictEqual(agent.removeActiveClientCalls.map(call => ({
				chat: call.chat.toString(),
				clientId: call.clientId,
			})), [
				{ chat: defaultChatUri, clientId: 'test-client' },
				{ chat: peerChatUri.toString(), clientId: 'test-client' },
			]);
		});

		test('Agent Host owns the exact chat fan-out and supplies host customizations', () => {
			setupSession();
			const hostCustomization: Customization = {
				type: CustomizationType.Plugin,
				id: customizationId('file:///host-plugin'),
				uri: 'file:///host-plugin',
				name: 'Host Plugin',
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
				load: { kind: CustomizationLoadStatus.Loaded },
			};
			stateManager.setSessionCustomizations(sessionUri.toString(), [hostCustomization]);
			const peerChatUri = URI.parse(buildChatUri(sessionUri, 'peer-fanout'));
			stateManager.addChat(sessionUri.toString(), peerChatUri.toString(), creationTimeChatStorageResource(sessionUri.toString(), peerChatUri.toString(), buildDefaultChatUri(sessionUri.toString())));

			sideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'test-client', tools: [] },
			});

			assert.deepStrictEqual(agent.activeClientCalls.map(call => ({
				chat: call.chat.toString(),
				clientId: call.clientId,
				hostCustomizations: call.hostCustomizations?.map(c => c.id),
			})), [
				{
					chat: defaultChatUri,
					clientId: 'test-client',
					hostCustomizations: [hostCustomization.id],
				},
				{
					chat: peerChatUri.toString(),
					clientId: 'test-client',
					hostCustomizations: [hostCustomization.id],
				},
			]);
		});

		test('skips the fan-out when the host has no state for the session', () => {
			const unknownSession = URI.parse('mock:/never-created');
			sideEffects.handleAction(unknownSession.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'test-client', tools: [] },
			});

			// An absent session has no authoritative membership, so the provider
			// is not handed an invented default-chat-only list.
			assert.deepStrictEqual(agent.activeClientCalls, []);
		});

		test('re-fans-out every active client when a chat joins the catalog', () => {
			setupSession();
			const activeClientAction: SessionAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'test-client', tools: [] },
			};
			// Record the contribution in session state (as the real dispatch
			// pipeline does) and run its side effect.
			stateManager.dispatchClientAction(sessionUri.toString(), activeClientAction, { clientId: 'test-client', clientSeq: 1 });
			sideEffects.handleAction(sessionUri.toString(), activeClientAction);

			const peerChatUri = buildChatUri(sessionUri, 'peer-added');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())));

			assert.deepStrictEqual(agent.activeClientCalls.map(call => ({
				clientId: call.clientId,
				chat: call.chat.toString(),
			})), [
				{ clientId: 'test-client', chat: defaultChatUri },
				{ clientId: 'test-client', chat: defaultChatUri },
				{ clientId: 'test-client', chat: peerChatUri },
			]);
		});
	});

	// ---- handleAction: root/configChanged --------------------------------

	suite('handleAction - root/configChanged', () => {

		test('republishes agent and session customizations for existing sessions', async () => {
			setupSession('file:///workspace');
			const customization: Customization = { type: CustomizationType.Plugin, id: customizationId('file:///plugin-a'), uri: 'file:///plugin-a', name: 'Plugin A', load: { kind: CustomizationLoadStatus.Loaded } };
			agent.customizations = [customization];
			agent.getSessionCustomizations = async () => [customization];

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			const action: RootConfigChangedAction = {
				type: ActionType.RootConfigChanged,
				config: { customizations: [customization] },
			};

			stateManager.dispatchServerAction(sessionUri.toString(), action);
			sideEffects.handleAction(sessionUri.toString(), action);
			await new Promise(resolve => setTimeout(resolve, 10));

			const agentInfoAction = envelopes.filter(e => e.action.type === ActionType.RootAgentsChanged).at(-1);
			assert.ok(agentInfoAction && hasKey(agentInfoAction.action, { agents: true }));
			assert.deepStrictEqual(agentInfoAction.action.agents[0]?.customizations, [customization]);

			const sessionCustomizationAction = envelopes.filter(e => e.action.type === ActionType.SessionCustomizationsChanged).at(-1);
			assert.ok(sessionCustomizationAction && hasKey(sessionCustomizationAction.action, { customizations: true }));
			assert.deepStrictEqual(sessionCustomizationAction.action.customizations, [customization]);
		});

		test('updates telemetry level from root config', () => {
			setupSession();
			const action: RootConfigChangedAction = {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostTelemetryLevelConfigKey]: telemetryLevelToAgentHostConfigValue(TelemetryLevel.NONE) },
			};

			sideEffects.handleAction(sessionUri.toString(), action);
			sideEffects.handleAction(defaultChatUri, chatTurnStarted('turn-1', 'hello world', '2025-01-01T00:00:00.000Z'));

			assert.deepStrictEqual(telemetryService.events, []);
		});
	});

	// ---- onDidCustomizationsChange integration --------------------------

	suite('onDidCustomizationsChange', () => {

		test('republishes agent info and session customizations when agent fires onDidCustomizationsChange', async () => {
			disposables.add(sideEffects.registerProgressListener(agent));
			setupSession('file:///workspace');

			const customization: Customization = { type: CustomizationType.Plugin, id: customizationId('file:///plugin-b'), uri: 'file:///plugin-b', name: 'Plugin B', load: { kind: CustomizationLoadStatus.Loaded } };
			agent.customizations = [customization];
			agent.getSessionCustomizations = async () => [customization];

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireCustomizationsChange();
			await new Promise(resolve => setTimeout(resolve, 10));

			const agentInfoAction = envelopes.find(e => e.action.type === ActionType.RootAgentsChanged);
			assert.ok(agentInfoAction && hasKey(agentInfoAction.action, { agents: true }));
			assert.deepStrictEqual(agentInfoAction.action.agents[0]?.customizations, [customization]);

			const sessionCustomizationAction = envelopes.find(e => e.action.type === ActionType.SessionCustomizationsChanged);
			assert.ok(sessionCustomizationAction && hasKey(sessionCustomizationAction.action, { customizations: true }));
			assert.deepStrictEqual(sessionCustomizationAction.action.customizations, [customization]);
		});

		test('does not republish when registerProgressListener is disposed', async () => {
			const listener = sideEffects.registerProgressListener(agent);
			setupSession('file:///workspace');

			agent.customizations = [{ type: CustomizationType.Plugin, id: customizationId('file:///plugin-c'), uri: 'file:///plugin-c', name: 'Plugin C', }];

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			listener.dispose();
			agent.fireCustomizationsChange();
			await new Promise(resolve => setTimeout(resolve, 10));

			assert.strictEqual(
				envelopes.filter(e => e.action.type === ActionType.SessionCustomizationsChanged).length,
				0,
				'should not republish session customizations after listener disposed',
			);
		});
	});

	// ---- handleAction: session/toolCallConfirmed ------------------------

	suite('handleAction — session/toolCallConfirmed', () => {

		test('routes confirmation to correct agent via _toolCallAgents', () => {
			setupSession();
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			// Fire tool_start to register the tool call
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-conf-1', 'read', 'Read File', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-conf-1', 'Reading file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			// Fire tool_ready asking for permission (non-write, so not auto-approved)
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-conf-1', toolName: '', displayName: '',
					invocationMessage: 'Read file.txt', toolInput: undefined,
					confirmationTitle: 'Read file.txt', edits: undefined,
				},
				permissionKind: undefined, permissionPath: undefined,
			});

			// Now confirm the tool call
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-conf-1',
				approved: true,
				confirmed: 'user-action' as const,
			} as ChatAction);

			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-conf-1', approved: true },
			]);
		});

		test('handles denial of tool call', () => {
			setupSession();
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-deny-1', 'shell', 'Shell', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-deny-1', 'Running command', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-deny-1',
				approved: false,
				reason: 'denied' as const,
			} as ChatAction);

			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-deny-1', approved: false },
			]);
		});
	});

	// ---- tool_ready progress dispatch -----------------------------------

	suite('tool_ready dispatches progress actions to advance tool call state', () => {

		for (const toolName of ['shell', 'runTests']) {
			for (const approved of [false, true]) {
				test(`missing tool start still exposes ${toolName} approval and routes decision (${approved})`, async () => {
					setupSession();
					startTurn('turn-1');
					disposables.add(sideEffects.registerProgressListener(agent));
					const envelopes: ActionEnvelope[] = [];
					disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
					const contributor = toolName === 'runTests' ? { kind: ToolCallContributorKind.Client, clientId: 'test-client' } as const : undefined;
					const pending: IAgentToolPendingConfirmationSignal = {
						kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
						state: {
							status: ToolCallStatus.PendingConfirmation, toolCallId: 'held-tool', toolName, displayName: 'Run tests',
							contributor, invocationMessage: 'Run tests', toolInput: 'npm test', confirmationTitle: 'Allow tests?',
						},
						permissionKind: toolName === 'shell' ? AgentPermissionKind.Shell : AgentPermissionKind.CustomTool, permissionPath: undefined,
					};
					agent.fireProgress(pending);
					const state = await waitForState(stateManager, () => {
						const s = stateManager.getSessionState(defaultChatUri);
						return s?.activeTurn?.responseParts.some(p => p.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation) ? s : undefined;
					});
					const part = state.activeTurn?.responseParts[0];
					assert.ok(part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation);
					assert.deepStrictEqual({
						contributor: part.toolCall.contributor, title: part.toolCall.confirmationTitle,
						hasOptions: !!part.toolCall.options?.length, permissionResponses: agent.respondToPermissionCalls,
					}, { contributor, title: 'Allow tests?', hasOptions: true, permissionResponses: [] });

					const lateActions: ChatAction[] = [
						chatToolCallStart('turn-1', 'held-tool', toolName, 'Run tests', { contributor }),
						chatToolCallReady('turn-1', 'held-tool', 'Run tests', { toolInput: 'npm test', confirmed: ToolCallConfirmationReason.NotNeeded }),
					];
					for (const action of lateActions) {
						agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action });
					}
					const afterStart = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts;
					assert.deepStrictEqual({
						rows: afterStart?.length,
						status: afterStart?.[0].kind === ResponsePartKind.ToolCall ? afterStart[0].toolCall.status : undefined,
						starts: envelopes.filter(e => e.action.type === ActionType.ChatToolCallStart).length,
					}, { rows: 1, status: ToolCallStatus.PendingConfirmation, starts: 1 });
					const selectedOption = part.toolCall.options?.[0];
					const confirmation: ChatAction = approved
						? { type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'held-tool', approved: true, confirmed: ToolCallConfirmationReason.UserAction, selectedOptionId: selectedOption?.id, editedToolInput: 'npm run test:unit' }
						: { type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'held-tool', approved: false, reason: ToolCallCancellationReason.Denied };
					stateManager.dispatchClientAction(defaultChatUri, confirmation, { clientId: 'test', clientSeq: 2 });
					sideEffects.handleAction(defaultChatUri, confirmation);
					for (const action of lateActions) {
						agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action });
					}
					const finalPart = stateManager.getChatState(defaultChatUri)?.activeTurn?.responseParts[0];
					const finalTool = finalPart?.kind === ResponsePartKind.ToolCall ? finalPart.toolCall : undefined;
					assert.deepStrictEqual({
						permissionResponses: agent.respondToPermissionCalls,
						status: finalTool?.status,
						confirmed: finalTool?.status === ToolCallStatus.Running ? finalTool.confirmed : undefined,
						selectedOption: finalTool?.status === ToolCallStatus.Running ? finalTool.selectedOption : undefined,
						toolInput: finalTool && finalTool.status !== ToolCallStatus.Streaming ? finalTool.toolInput : undefined,
					}, {
						permissionResponses: [{ requestId: 'held-tool', approved }],
						status: approved ? ToolCallStatus.Running : ToolCallStatus.Cancelled,
						confirmed: approved ? ToolCallConfirmationReason.UserAction : undefined,
						selectedOption: approved ? selectedOption : undefined,
						toolInput: approved ? 'npm run test:unit' : 'npm test',
					});
				});
			}
		}

		for (const nextTurn of [false, true]) {
			test(`does not create or approve an orphan request after its turn ends (next turn: ${nextTurn})`, async () => {
				setupSession();
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				const response = new DeferredPromise<boolean>();
				agent.respondToPermissionRequest = (requestId, approved) => {
					agent.respondToPermissionCalls.push({ requestId, approved });
					void response.complete(approved);
				};
				const envelopes: ActionEnvelope[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'stale-tool', toolName: 'runTests', displayName: 'Run tests', invocationMessage: 'Run tests', confirmationTitle: 'Allow tests?' },
					permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
				});
				stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 100 });
				if (nextTurn) {
					startTurn('turn-2');
				}
				await response.p;
				assert.deepStrictEqual({
					responses: agent.respondToPermissionCalls,
					starts: envelopes.filter(e => e.action.type === ActionType.ChatToolCallStart).length,
					newTurnParts: stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts.length,
				}, { responses: [{ requestId: 'stale-tool', approved: false }], starts: 0, newTurnParts: nextTurn ? 0 : undefined });
			});
		}

		for (const kind of ['manual', 'managed', 'client-auto'] as const) {
			test(`rejects ${kind} approval without an active turn instead of leaving the provider waiting`, async () => {
				setupSession();
				if (kind !== 'manual') {
					stateManager.setSessionConfig(sessionUri.toString(), {
						schema: { type: 'object', properties: {} }, values: { autoApprove: 'autoApprove' },
					});
				}
				// The chat publishes its config once registered with its session's; that is not the approval's.
				await timeout(0);
				disposables.add(sideEffects.registerProgressListener(agent));
				const response = new DeferredPromise<boolean>();
				agent.respondToPermissionRequest = (_requestId, approved) => { void response.complete(approved); };
				const envelopes: ActionEnvelope[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), approvalRequirement: kind === 'managed' ? AgentApprovalRequirement.Managed : undefined,
					state: {
						status: ToolCallStatus.PendingConfirmation, toolCallId: 'orphan-tool', toolName: 'shell', displayName: 'Shell',
						invocationMessage: 'Run command', confirmationTitle: 'Allow command?',
						contributor: kind === 'client-auto' ? { kind: ToolCallContributorKind.Client, clientId: 'test-client' } : undefined,
					},
					permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
				});
				assert.deepStrictEqual({ approved: await response.p, actions: envelopes.map(envelope => envelope.action.type) }, {
					approved: false, actions: [],
				});
			});
		}

		test('managed orphan approvals stay manual even when the session allows all', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} }, values: { autoApprove: 'autoApprove' },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), approvalRequirement: AgentApprovalRequirement.Managed,
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'managed-tool', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command', confirmationTitle: 'Managed approval required' },
				permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
			});
			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(defaultChatUri);
				return s?.activeTurn?.responseParts.length ? s : undefined;
			});
			const part = state.activeTurn?.responseParts[0];
			assert.deepStrictEqual({
				status: part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined,
				permissions: agent.respondToPermissionCalls,
			}, { status: ToolCallStatus.PendingConfirmation, permissions: [] });
		});

		for (const approved of [false, true]) {
			test(`Assisted confirmation requirements override workspace edit auto-approval (${approved})`, async () => {
				const workingDirectory = URI.file(resolve('/workspace'));
				setupSession(workingDirectory.toString());
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: chatToolCallStart('turn-1', 'tc-assisted-edit', 'write', 'Write'),
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), approvalRequirement: AgentApprovalRequirement.AssistedReview,
					state: {
						status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-assisted-edit', toolName: 'write', displayName: 'Write',
						invocationMessage: 'Delete README.md', confirmationTitle: 'Delete file?',
					},
					permissionKind: AgentPermissionKind.Write, permissionPath: URI.joinPath(workingDirectory, 'README.md').fsPath,
				});
				const toolCall = await waitForState(stateManager, () => {
					const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
					return part?.kind === ResponsePartKind.ToolCall && part.toolCall.status !== ToolCallStatus.Streaming ? part.toolCall : undefined;
				});
				assert.deepStrictEqual({ status: toolCall.status, responses: agent.respondToPermissionCalls }, {
					status: ToolCallStatus.PendingConfirmation, responses: [],
				});

				const confirmation: ChatAction = approved
					? { type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'tc-assisted-edit', approved: true, confirmed: ToolCallConfirmationReason.UserAction }
					: { type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'tc-assisted-edit', approved: false, reason: ToolCallCancellationReason.Denied };
				stateManager.dispatchClientAction(defaultChatUri, confirmation, { clientId: 'test', clientSeq: 2 });
				sideEffects.handleAction(defaultChatUri, confirmation);
				assert.deepStrictEqual(agent.respondToPermissionCalls, [{ requestId: 'tc-assisted-edit', approved }]);
			});
		}

		test('Assisted confirmation requirements prevent unattended workspace edit auto-approval', async () => {
			const workingDirectory = URI.file(resolve('/workspace'));
			setupSession(workingDirectory.toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			const response = new DeferredPromise<{ approved: boolean; context: IAgentPermissionResponseContext | undefined }>();
			agent.respondToPermissionRequest = (_requestId, approved, context) => { void response.complete({ approved, context }); };
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), approvalRequirement: AgentApprovalRequirement.AssistedReview, unattended: true,
				state: {
					status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-assisted-unattended', toolName: 'write', displayName: 'Write',
					invocationMessage: 'Delete README.md', confirmationTitle: 'Delete file?',
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: URI.joinPath(workingDirectory, 'README.md').fsPath,
			});
			assert.deepStrictEqual({
				response: await response.p,
				pendingConfirmations: stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts.filter(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation).length,
			}, {
				response: { approved: false, context: { decisionSource: 'unattended_fallback', userNotAvailable: true } },
				pendingConfirmations: 0,
			});
		});

		for (const scope of [PermissionGrantScope.Session, PermissionGrantScope.Host]) {
			test(`a saved ${scope} grant satisfies later Assisted confirmation requirements for the same read`, async () => {
				setupSession(URI.file(resolve('/workspace')).toString());
				stateManager.setSessionConfig(sessionUri.toString(), { schema: { type: 'object', properties: {} }, values: {} });
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				const responses: { requestId: string; approved: boolean; source: string | undefined }[] = [];
				agent.respondToPermissionRequest = (requestId, approved, context) => { responses.push({ requestId, approved, source: context?.decisionSource }); };
				const granted = URI.file(resolve('/outside/notes.md')).fsPath;
				const requestRead = (toolCallId: string, permissionPath: string, unattended = false) => {
					agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: chatToolCallStart('turn-1', toolCallId, 'read', 'Read') });
					agent.fireProgress({
						kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), approvalRequirement: AgentApprovalRequirement.AssistedReview, ...(unattended ? { unattended } : {}),
						state: { status: ToolCallStatus.PendingConfirmation, toolCallId, toolName: 'read', displayName: 'Read', invocationMessage: 'Read file', confirmationTitle: 'Read file?' },
						permissionKind: AgentPermissionKind.Read, permissionPath,
					});
				};
				const toolCalls = () => stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts
					.flatMap(part => part.kind === ResponsePartKind.ToolCall ? [part.toolCall] : []) ?? [];
				const waitForStatuses = (count: number) => waitForState(stateManager, () => {
					const settled = toolCalls().filter(toolCall => toolCall.status !== ToolCallStatus.Streaming);
					return settled.length === count ? settled.map(toolCall => toolCall.status) : undefined;
				});

				requestRead('tc-first', granted);
				requestRead('tc-concurrent', granted);
				const beforeGrant = await waitForStatuses(2);
				const optionId = permissionGrantOptionId(scope, [pathRule('Read', granted, false)!]);
				const first = toolCalls()[0];
				const offered = first.status === ToolCallStatus.PendingConfirmation && first.options?.some(option => option.id === optionId);
				const confirmation: ChatAction = {
					type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'tc-first',
					approved: true, confirmed: ToolCallConfirmationReason.UserAction, selectedOptionId: optionId,
				};
				stateManager.dispatchClientAction(defaultChatUri, confirmation, { clientId: 'test', clientSeq: 2 });
				sideEffects.handleAction(defaultChatUri, confirmation);
				await waitForState(stateManager, () => toolCalls()[1].status === ToolCallStatus.Running || undefined);

				// One at a time: each evaluation resolves paths asynchronously, so concurrent requests answer in no fixed order.
				requestRead('tc-repeat', granted);
				await waitForStatuses(3);
				requestRead('tc-unattended', granted, true);
				await waitForStatuses(4);
				requestRead('tc-other', URI.file(resolve('/outside/other.md')).fsPath);
				await waitForStatuses(5);
				assert.deepStrictEqual({
					beforeGrant, offered,
					toolCalls: toolCalls().map(toolCall => ({ id: toolCall.toolCallId, status: toolCall.status, confirmed: toolCall.status === ToolCallStatus.Running ? toolCall.confirmed : undefined })),
					responses,
				}, {
					beforeGrant: [ToolCallStatus.PendingConfirmation, ToolCallStatus.PendingConfirmation], offered: true,
					toolCalls: [
						{ id: 'tc-first', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.UserAction },
						{ id: 'tc-concurrent', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.Setting },
						{ id: 'tc-repeat', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.NotNeeded },
						{ id: 'tc-unattended', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.NotNeeded },
						{ id: 'tc-other', status: ToolCallStatus.PendingConfirmation, confirmed: undefined },
					],
					responses: [
						{ requestId: 'tc-first', approved: true, source: undefined },
						{ requestId: 'tc-concurrent', approved: true, source: 'host_policy' },
						{ requestId: 'tc-repeat', approved: true, source: 'host_policy' },
						{ requestId: 'tc-unattended', approved: true, source: 'host_policy' },
					],
				});
			});
		}

		for (const autoApproved of [false, true]) {
			test(`unattended permission requests are never shown as confirmations (autoApproved=${autoApproved})`, async () => {
				setupSession();
				if (autoApproved) {
					stateManager.setSessionConfig(sessionUri.toString(), {
						schema: { type: 'object', properties: {} }, values: { autoApprove: 'autoApprove' },
					});
				}
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				const response = new DeferredPromise<{ approved: boolean; context: IAgentPermissionResponseContext | undefined }>();
				agent.respondToPermissionRequest = (_requestId: string, approved: boolean, context?: IAgentPermissionResponseContext) => { void response.complete({ approved, context }); };
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), unattended: true,
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'unattended-tool', toolName: 'host_tool', displayName: 'Host Tool', invocationMessage: 'Run the host tool', confirmationTitle: 'Run the host tool?' },
				});
				assert.deepStrictEqual({
					response: await response.p,
					pendingConfirmations: stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts.filter(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation).length,
				}, {
					response: autoApproved
						? { approved: true, context: { decisionSource: 'host_policy' } }
						: { approved: false, context: { decisionSource: 'unattended_fallback', userNotAvailable: true } },
					pendingConfirmations: 0,
				});
			});
		}

		for (const client of [false, true]) {
			test(`an unattended permission request ${client ? 'leaves a started client tool for its client' : 'settles a started tool so its failure lands'}`, async () => {
				setupSession();
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				const response = new DeferredPromise<boolean>();
				agent.respondToPermissionRequest = (_requestId: string, approved: boolean) => { void response.complete(approved); };
				const envelopes: ActionEnvelope[] = [];
				disposables.add(stateManager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));
				const contributor = client ? { kind: ToolCallContributorKind.Client, clientId: 'test-client' } as const : undefined;
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-unattended', toolName: 'shell', displayName: 'Shell', contributor },
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), unattended: true,
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-unattended', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command', confirmationTitle: 'Allow command?', contributor },
					permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
				});
				const approved = await response.p;
				const toolCallStatus = () => {
					const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall);
					return part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined;
				};
				const afterResponse = toolCallStatus();
				if (!client) {
					agent.fireProgress({
						kind: 'action', resource: URI.parse(defaultChatUri),
						action: { type: ActionType.ChatToolCallComplete, turnId: 'turn-1', toolCallId: 'tc-unattended', result: { success: false, pastTenseMessage: 'Denied command', error: { message: 'The user is not available to approve this command.' } } },
					});
				}
				assert.deepStrictEqual({
					approved,
					afterResponse,
					final: toolCallStatus(),
					readyActions: envelopes.flatMap(envelope => envelope.action.type === ActionType.ChatToolCallReady ? [envelope.action.confirmed] : []),
				}, client ? {
					approved: false,
					afterResponse: ToolCallStatus.Streaming,
					final: ToolCallStatus.Streaming,
					readyActions: [],
				} : {
					approved: false,
					afterResponse: ToolCallStatus.Running,
					final: ToolCallStatus.Completed,
					readyActions: [ToolCallConfirmationReason.NotNeeded],
				});
			});
		}

		test('tool_ready for a non-permission tool dispatches ChatToolCallReady and advances state from Streaming to Running', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// tool_start puts the tool call into Streaming state
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-1',
					toolCallId: 'tc-ready-1', toolName: 'runTask', displayName: 'Run Task', contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' },
					_meta: { toolKind: undefined, language: undefined },
				},
			});

			const stateAfterStart = stateManager.getSessionState(sessionUri.toString());
			const partAfterStart = stateAfterStart?.activeTurn?.responseParts[0];
			assert.strictEqual(partAfterStart?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(partAfterStart?.kind === ResponsePartKind.ToolCall ? partAfterStart.toolCall.status : undefined, ToolCallStatus.Streaming);

			// tool_ready without confirmationTitle should dispatch the ready
			// action and advance the tool call to Running
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-ready-1', toolName: '', displayName: '',
					invocationMessage: 'Run Task', toolInput: '{"task":"build"}',
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: undefined, permissionPath: undefined,
			});

			const stateAfterReady = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const p = s?.activeTurn?.responseParts[0];
				return p?.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.Running ? s : undefined;
			});
			const partAfterReady = stateAfterReady?.activeTurn?.responseParts[0];
			assert.strictEqual(partAfterReady?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(partAfterReady?.kind === ResponsePartKind.ToolCall ? partAfterReady.toolCall.status : undefined, ToolCallStatus.Running,
				'tool call should advance from Streaming to Running after tool_ready');
		});

		test('tool_ready for a permission-gated tool dispatches ChatToolCallReady and advances state to PendingConfirmation', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-1',
					toolCallId: 'tc-perm-1', toolName: 'write', displayName: 'Write File', contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' },
					_meta: { toolKind: undefined, language: undefined },
				},
			});

			// tool_ready with confirmationTitle should dispatch the ready
			// action and advance the tool call to PendingConfirmation
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-perm-1', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: '{"path":".env"}',
					confirmationTitle: 'Write .env', edits: undefined,
				},
				permissionKind: undefined, permissionPath: undefined,
			});

			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const p = s?.activeTurn?.responseParts[0];
				return p?.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation ? s : undefined;
			});
			const part = state?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.PendingConfirmation,
				'tool call should advance to PendingConfirmation for permission-gated tool_ready');
		});

		test('tool_ready leaves shell approval choices to host confirmation options', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			// Scoped shell options require a successful tree-sitter parse.
			await sideEffects.initialize();

			const cases = [
				['tc-shell-rules-1', { requestSandboxBypass: false, shellLanguage: 'bash' as const }],
				['tc-shell-rules-2', { requestSandboxBypass: true, shellLanguage: 'bash' as const }],
				['tc-shell-rules-3', { approvalRequirement: AgentApprovalRequirement.Managed, shellLanguage: 'bash' as const }],
			] as const;
			for (const [toolCallId, signalOverrides] of cases) {
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: chatToolCallStart('turn-1', toolCallId, 'shell', 'Shell', { contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' } }),
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
					state: {
						status: ToolCallStatus.PendingConfirmation,
						toolCallId, toolName: '', displayName: '',
						invocationMessage: 'Run command', toolInput: 'foo --bar',
						confirmationTitle: 'Run in terminal?', edits: undefined,
					},
					permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
					...signalOverrides,
				});
			}

			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const parts = s?.activeTurn?.responseParts;
				return parts?.length === cases.length && parts.every(p => p.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation) ? s : undefined;
			});
			assert.deepStrictEqual(
				state.activeTurn?.responseParts.map(p => p.kind === ResponsePartKind.ToolCall ? { meta: p.toolCall._meta, options: p.toolCall.status === ToolCallStatus.PendingConfirmation ? p.toolCall.options?.map(option => option.id) : undefined } : undefined),
				[
					{ meta: undefined, options: ['allow-once', 'allow-session-rules:["Shell(foo *)"]', 'allow-session-rules:["Shell(foo --bar)"]', 'allow-always-rules:["Shell(foo *)"]', 'allow-always-rules:["Shell(foo --bar)"]', 'allow-session-rules:["Shell"]', 'skip'] },
					{ meta: { 'agentHost.sandboxBypass': true }, options: ['allow-once', 'skip'] },
					{ meta: undefined, options: ['allow-once', 'skip'] },
				]);
		});

		test('runtime read-only shell approval preserves host denies and one-time confirmation boundaries', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: { [SessionConfigKey.Permissions]: { allow: [], ask: ['Shell(inspect-test asked)'], deny: ['Shell(inspect-test denied)'] } },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			await sideEffects.initialize();

			const cases = [
				['read-only', 'inspect-test status', { shellReadOnly: true }],
				['unclassified', 'inspect-test status', {}],
				['asked', 'inspect-test asked', { shellReadOnly: true }],
				['denied', 'inspect-test denied', { shellReadOnly: true }],
				['managed', 'inspect-test status', { shellReadOnly: true, approvalRequirement: AgentApprovalRequirement.Managed }],
				['sandbox-bypass', 'inspect-test status', { shellReadOnly: true, requestSandboxBypass: true }],
				['reviewed', 'inspect-test status', { shellReadOnly: true, approvalRequirement: AgentApprovalRequirement.AssistedReview }],
			] as const;
			const ready: ChatToolCallReadyAction[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(({ action }) => {
				if (action.type === ActionType.ChatToolCallReady) {
					ready.push(action);
				}
			}));
			for (const [toolCallId, shellCommand, overrides] of cases) {
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: chatToolCallStart('turn-1', toolCallId, 'bash', 'Shell'),
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
					state: {
						status: ToolCallStatus.PendingConfirmation, toolCallId, toolName: 'bash', displayName: 'Shell',
						invocationMessage: 'Run command', confirmationTitle: 'Run in terminal?',
					},
					permissionKind: AgentPermissionKind.Shell, shellLanguage: 'bash', shellCommand, ...overrides,
				});
			}

			await waitForState(stateManager, () => ready.length >= cases.length - 1 || undefined);
			assert.deepStrictEqual({
				decisions: agent.respondToPermissionCalls.map(({ requestId, approved }) => [requestId, approved]).sort(),
				prompts: ready.filter(action => action.confirmationTitle).map(action => action.toolCallId).sort(),
				askedOptions: ready.find(action => action.toolCallId === 'asked')?.options?.map(option => option.id),
			}, {
				decisions: [['denied', false], ['read-only', true]],
				prompts: ['asked', 'managed', 'reviewed', 'sandbox-bypass', 'unclassified'],
				askedOptions: ['allow-once', 'skip'],
			});
		});

		test('tool_ready forwards the signal shell language into shell approval', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			await sideEffects.initialize();

			// `get-childitem` only matches the default `Get-ChildItem` allow rule
			// under PowerShell's case-insensitive matching. Missing language fails
			// closed before rule analysis.
			const cases = [
				['tc-shell-lang-1', 'powershell', false],
				['tc-shell-lang-2', 'bash', false],
				['tc-shell-lang-3', undefined, false],
				['tc-shell-json-1', 'powershell', true],
				['tc-shell-json-2', 'bash', true],
				['tc-shell-json-3', undefined, true],
			] as const;
			for (const [toolCallId, shellLanguage, structured] of cases) {
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri),
					action: {
						type: ActionType.ChatToolCallStart, turnId: 'turn-1',
						toolCallId, toolName: 'shell', displayName: 'Shell', contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' },
						_meta: { toolKind: undefined, language: undefined },
					},
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
					state: {
						status: ToolCallStatus.PendingConfirmation,
						toolCallId, toolName: '', displayName: '',
						invocationMessage: 'Run command',
						toolInput: structured ? JSON.stringify({ command: 'get-childitem', description: 'Inspect the directory' }) : 'get-childitem',
						confirmationTitle: 'Run in terminal?', edits: undefined,
					},
					permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
					shellLanguage,
					shellCommand: structured ? 'get-childitem' : undefined,
				});
			}

			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const parts = s?.activeTurn?.responseParts;
				return parts?.length === cases.length && parts.every(p => p.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation) ? s : undefined;
			});
			assert.deepStrictEqual(
				state.activeTurn?.responseParts.map(p => p.kind === ResponsePartKind.ToolCall
					? p.toolCall._meta?.['autoApproveBySetting']
					: undefined),
				[true, undefined, undefined, true, undefined, undefined],
				'only PowerShell auto-approves; Bash and missing language require confirmation');
		});

		test('tool_ready is dropped when the tool completes while permission lookup is pending', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-1',
					toolCallId: 'tc-stale-ready', toolName: 'vscodeAPI', displayName: 'Get VS Code API References',
					contributor: { kind: ToolCallContributorKind.Client, clientId: 'disconnected-client' },
					_meta: { toolKind: undefined, language: undefined },
				},
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-stale-ready', toolName: 'vscodeAPI', displayName: 'Get VS Code API References',
					invocationMessage: 'Get VS Code API References', toolInput: '{"query":"test"}',
					confirmationTitle: 'Allow tool call?', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-stale-ready', 'Get VS Code API References', { confirmed: ToolCallConfirmationReason.NotNeeded }));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallComplete,
				turnId: 'turn-1',
				toolCallId: 'tc-stale-ready',
				result: {
					success: false,
					pastTenseMessage: 'Get VS Code API References failed',
					error: { message: 'Client disconnected' },
				},
			});

			await Promise.resolve();

			const toolCall = stateManager.getSessionState(sessionUri.toString())?.activeTurn?.responseParts
				.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-stale-ready');
			assert.deepStrictEqual({
				status: toolCall?.kind === ResponsePartKind.ToolCall ? toolCall.toolCall.status : undefined,
				readyActions: envelopes.filter(e => e.action.type === ActionType.ChatToolCallReady).length,
			}, {
				status: ToolCallStatus.Completed,
				readyActions: 1,
			});
		});

		test('tool_ready for an additional chat is emitted on that chat channel', async () => {
			setupSession();
			const responses: Parameters<IAgent['respondToPermissionRequest']>[] = [];
			const provider: IAgent = agent;
			provider.respondToPermissionRequest = (...args) => { responses.push(args); };
			const chatUri = buildChatUri(sessionUri.toString(), 'peer');
			stateManager.addChat(sessionUri.toString(), chatUri, creationTimeChatStorageResource(sessionUri.toString(), chatUri, buildDefaultChatUri(sessionUri.toString())));
			stateManager.setSessionConfig(sessionUri.toString(), { schema: { type: 'object', properties: {} }, values: { [SessionConfigKey.Permissions]: { allow: [], deny: [] } } });
			startTurn('turn-peer', chatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(chatUri),
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-peer',
					toolCallId: 'tc-peer-perm', toolName: 'write', displayName: 'Write File', contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' },
					_meta: { toolKind: undefined, language: undefined },
				},
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(chatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-peer-perm', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: '{"path":".env"}',
					confirmationTitle: 'Write .env', edits: undefined,
				},
				permissionKind: undefined, permissionPath: undefined,
			});

			const chatState = await waitForState(stateManager, () => {
				const s = stateManager.getChatState(chatUri);
				const p = s?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-peer-perm');
				return p?.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation ? s : undefined;
			});
			const defaultState = stateManager.getSessionState(sessionUri.toString());
			const defaultPart = defaultState?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-peer-perm');
			const peerPart = chatState.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-peer-perm');
			const readyEnvelope = envelopes.find(e => e.action.type === ActionType.ChatToolCallReady && hasKey(e.action, { toolCallId: true }) && e.action.toolCallId === 'tc-peer-perm');

			assert.deepStrictEqual({
				peerToolStatus: peerPart?.kind === ResponsePartKind.ToolCall
					? peerPart.toolCall.status
					: undefined,
				defaultHasTool: defaultPart !== undefined,
				readyEnvelopeChannel: readyEnvelope?.channel,
			}, {
				peerToolStatus: ToolCallStatus.PendingConfirmation,
				defaultHasTool: false,
				readyEnvelopeChannel: chatUri,
			});

			const confirmation: ChatAction = {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-peer',
				toolCallId: 'tc-peer-perm',
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
				selectedOptionId: 'allow-session',
				_meta: { 'agentHost.permissionDecisionSource': 'human_response' },
			};
			stateManager.dispatchClientAction(chatUri, confirmation, { clientId: 'test-client', clientSeq: 7 });
			sideEffects.handleAction(chatUri, confirmation, 'test-client', undefined, undefined, false, 7);

			assert.deepStrictEqual(responses, [
				['tc-peer-perm', true, { decisionSource: 'human_response', selectedOptionId: 'allow-session', origin: { clientId: 'test-client', clientSeq: 7 } }],
			]);
			assert.deepStrictEqual(stateManager.getSessionState(sessionUri.toString())?.config?.values[SessionConfigKey.Permissions], { allow: ['write'], deny: [] });
		});

		test('forwards only a client\'s explicit report that a person answered an input request', () => {
			setupSession();
			const responses: Parameters<IAgent['respondToUserInputRequest']>[] = [];
			const provider: IAgent = agent;
			provider.respondToUserInputRequest = (...args) => { responses.push(args); };
			const completed: ChatInputCompletedAction = { type: ActionType.ChatInputCompleted, requestId: 'req', response: ChatInputResponseKind.Decline };

			for (const action of [
				withHumanChatInputResponse(completed),
				completed,
				{ ...completed, _meta: { 'agentHost.inputResponseSource': 'host_policy' } },
			]) {
				// The marker has to survive the wire, where the action is plain JSON.
				sideEffects.handleAction(defaultChatUri, JSON.parse(JSON.stringify(action)), 'test-client', undefined, undefined, false, 1);
			}

			assert.deepStrictEqual(responses, [
				['req', ChatInputResponseKind.Decline, undefined, { responseSource: 'human_response' }],
				['req', ChatInputResponseKind.Decline, undefined, {}],
				['req', ChatInputResponseKind.Decline, undefined, {}],
			]);
		});

		test('pending_confirmation for a tool inside a subagent routes to the subagent session', async () => {
			// Regression: a `pending_confirmation` signal for a client tool
			// inside a subagent must dispatch ChatToolCallReady against
			// the subagent session, not the parent. Otherwise the parent
			// session sees a stray `session/toolCallReady` with no
			// preceding `session/toolCallStart`, which is illegal.
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Parent tool that delegates to a subagent.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-parent', 'runSubagent', 'Run Subagent', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-parent', 'Delegating...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper' });

			// Inner client tool starts inside the subagent.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-1',
					toolCallId: 'tc-inner', toolName: 'problems', displayName: 'Problems', contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
					_meta: { toolKind: undefined, language: undefined },
				},
			});

			// Permission flow fires `pending_confirmation` for the inner
			// client tool. The signal must be routed to the subagent
			// chat — not to the parent — when the signal carries the parent
			// chat URI and parentToolCallId.
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-inner', toolName: 'problems', displayName: 'Problems',
					invocationMessage: 'Get problems', toolInput: '{}',
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			// The subagent chat must contain the ChatToolCallReady.
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-parent');
			const subState = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(subagentUri);
				const inner = s?.activeTurn?.responseParts.find(
					rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-inner'
				);
				return inner?.kind === ResponsePartKind.ToolCall && inner.toolCall.status === ToolCallStatus.Running ? s : undefined;
			});
			const innerPart = subState?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-inner'
			);
			assert.ok(innerPart, 'inner client tool call should exist on subagent session');
			assert.strictEqual(
				innerPart!.kind === ResponsePartKind.ToolCall ? innerPart.toolCall.status : undefined,
				ToolCallStatus.Running,
				'inner client tool call should advance to Running after pending_confirmation'
			);

			// The parent session must NOT have a stray tool call for the
			// inner toolCallId — that would be a ChatToolCallReady
			// without a matching ChatToolCallStart.
			const parentState = stateManager.getSessionState(sessionUri.toString());
			const parentInner = parentState?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-inner'
			);
			assert.strictEqual(parentInner, undefined, 'parent session must not contain the inner tool call');
		});

		test('auto-approves eligible host permission without an active turn (does not hang)', async () => {
			// Regression: when a hook-triggered continuation runs after
			// the protocol turn has completed, the state manager has no
			// active turn. Action signals go through a fallback path, but
			// pending_confirmation was silently dropped — causing the
			// permission deferred to never resolve and the session to hang.
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start a tool in the active turn
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-noop', 'view', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});

			// Complete the turn — state manager no longer has an active turn
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallComplete('turn-1', 'tc-noop', { success: true, pastTenseMessage: 'Read file' }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			// Verify no active turn
			assert.strictEqual(stateManager.getActiveTurnId(sessionUri.toString()), undefined);

			// Simulate the hook-triggered continuation: tool actions
			// arrive without a new protocol turn being started
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('', 'tc-orphan', 'view', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});

			const response = new DeferredPromise<boolean>();
			agent.respondToPermissionRequest = (requestId, approved) => {
				agent.respondToPermissionCalls.push({ requestId, approved });
				void response.complete(approved);
			};
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-orphan', toolName: 'view', displayName: 'Read',
					invocationMessage: 'Reading file.ts', toolInput: '{"path":"file.ts"}',
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Read, permissionPath: '/workspace/file.ts',
			});

			await response.p;
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-orphan', approved: true },
			], 'pending_confirmation without active turn should still be processed and auto-approved');
		});
	});

	// ---- ChatToolCallComplete routing -----------------------------------

	suite('handleAction — chat/toolCallComplete routing', () => {

		for (const source of ['client', 'server'] as const) {
			for (const peer of [false, true]) {
				for (const approved of [false, true]) {
					test(`${source} ${peer ? 'peer' : 'default'} chat result waits for ${approved ? 'approval' : 'denial'} before reaching the provider`, () => {
						setupSession();
						const chat = peer ? buildChatUri(sessionUri.toString(), 'result-confirmation-peer') : defaultChatUri;
						if (peer) {
							stateManager.addChat(sessionUri.toString(), chat, creationTimeChatStorageResource(sessionUri.toString(), chat, defaultChatUri));
						}
						startTurn('turn-1', chat);
						stateManager.dispatchServerAction(chat, {
							type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-result',
							toolName: 'get_magic_word', displayName: 'Get Magic Word',
							contributor: { kind: ToolCallContributorKind.Client, clientId: 'test' },
						});
						stateManager.dispatchServerAction(chat, chatToolCallReady('turn-1', 'tc-result', 'Getting magic word', { confirmed: ToolCallConfirmationReason.NotNeeded }));
						let clientSeq = 1;
						const dispatch = (action: ChatAction) => {
							if (source === 'client') {
								stateManager.dispatchClientAction(chat, action, { clientId: 'test', clientSeq: clientSeq++ });
								sideEffects.handleAction(chat, action);
							} else {
								stateManager.dispatchServerAction(chat, action);
							}
						};
						const result: ToolCallResult = {
							success: true,
							pastTenseMessage: 'Got the magic word',
							content: [{ type: ToolResultContentType.Text, text: 'XYLOPHONE' }],
							structuredContent: { word: 'XYLOPHONE' },
							resultMetadata: { ui: { private: [null, false, 0] } },
						};
						dispatch(chatToolCallComplete('turn-1', 'tc-result', result, { requiresResultConfirmation: true }));
						dispatch(chatToolCallComplete('turn-1', 'tc-result', { ...result, content: [] }));
						const forwardedBeforeDecision = agent.clientToolCallCompleteCalls.length;
						dispatch({
							type: ActionType.ChatToolCallResultConfirmed, turnId: 'turn-1', toolCallId: 'tc-result', approved,
						});

						assert.deepStrictEqual({
							forwardedBeforeDecision,
							completions: agent.clientToolCallCompleteCalls.map(call => ({
								chat: call.chat.toString(),
								toolCallId: call.toolCallId,
								result: call.result,
							})),
						}, {
							forwardedBeforeDecision: 0,
							completions: [{
								chat,
								toolCallId: 'tc-result',
								result: approved ? { ...result, error: undefined } : {
									success: false,
									pastTenseMessage: 'Tool result denied',
									error: { message: 'The user denied the tool result.', code: 'tool-result-denied' },
								},
							}],
						});
					});
				}
			}
		}

		test('forwards session + default chat URI for a default-chat completion', () => {
			// Regression: agents key their sessions by session id, but the
			// The exact default chat URI must be forwarded unchanged.
			setupSession();

			sideEffects.handleAction(defaultChatUri, chatToolCallComplete('turn-1', 'tc-default', { success: true, pastTenseMessage: 'done' }));

			assert.deepStrictEqual(
				agent.clientToolCallCompleteCalls.map(c => ({ chat: c.chat.toString(), toolCallId: c.toolCallId })),
				[{ chat: defaultChatUri, toolCallId: 'tc-default' }],
			);
		});

		test('forwards the exact additional chat URI for a completion', () => {
			setupSession();
			const peerChatUri = buildChatUri(sessionUri.toString(), 'peer-1');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())));

			sideEffects.handleAction(peerChatUri, chatToolCallComplete('turn-1', 'tc-peer', { success: true, pastTenseMessage: 'done' }));

			assert.deepStrictEqual(
				agent.clientToolCallCompleteCalls.map(c => ({ chat: c.chat.toString(), toolCallId: c.toolCallId })),
				[{ chat: peerChatUri, toolCallId: 'tc-peer' }],
			);
		});

		test('forwards parent peer chat URI for a subagent-chat completion', () => {
			setupSession();
			const peerChatUri = buildChatUri(sessionUri.toString(), 'peer-subagent-parent');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())));
			startTurn('turn-peer', peerChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'subagent_started',
				chat: URI.parse(peerChatUri),
				toolCallId: 'tc-parent',
				agentName: 'explore',
				agentDisplayName: 'Explore',
			});

			const subagentChatUri = buildSubagentChatUri(sessionUri.toString(), 'tc-parent');
			sideEffects.handleAction(subagentChatUri, chatToolCallComplete('turn-subagent', 'tc-inner', { success: true, pastTenseMessage: 'done' }));

			assert.deepStrictEqual(
				agent.clientToolCallCompleteCalls.map(c => ({
					chat: c.chat.toString(),
					toolCallId: c.toolCallId,
					// `context` describes the *addressed* chat, so a provider can
					// recover the spawning chat + tool call from it. Stamping the
					// routing target here instead would make that unresolvable.
					contextResource: c.context?.resource.toString(),
					parent: resolveSubagentChatParent(c.context)?.chat.toString(),
					parentToolCallId: resolveSubagentChatParent(c.context)?.toolCallId,
				})),
				[{
					chat: peerChatUri,
					toolCallId: 'tc-inner',
					contextResource: subagentChatUri,
					parent: peerChatUri,
					parentToolCallId: 'tc-parent',
				}],
			);
		});
	});

	// ---- Session-level auto-approve (config) ----------------------------

	suite('session config auto-approve', () => {

		function setupSessionWithConfig(autoApproveLevel: string): void {
			setupSession(URI.file('/workspace').toString());
			// Set config on the session state directly (as agentService.ts does)
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: {
					type: 'object',
					properties: {
						autoApprove: {
							type: 'string',
							title: 'Approvals',
							enum: ['default', 'autoApprove', 'autopilot'],
							default: 'default',
							sessionMutable: true,
						},
					},
				},
				values: { autoApprove: autoApproveLevel },
			});
		}

		test('auto-approves all writes when autoApprove is set to bypass', async () => {
			setupSessionWithConfig('autoApprove');
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-bypass-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-bypass-1', 'Write .env', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-bypass-1', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/.env',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			// .env would normally be blocked, but session-level auto-approve overrides
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-bypass-1', approved: true },
			]);
		});

		test('auto-approves shell commands when autoApprove is set to bypass', async () => {
			setupSessionWithConfig('autoApprove');
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-bypass-shell-1', 'shell', 'Shell', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-bypass-shell-1', 'Run rm -rf /', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-bypass-shell-1', toolName: '', displayName: '',
					invocationMessage: 'Run rm -rf /', toolInput: 'rm -rf /',
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			// Dangerous command would normally be blocked, but session-level
			// bypass auto-approve overrides.
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-bypass-shell-1', approved: true },
			]);
		});

		test('does NOT auto-approve a shell command that opted out of the sandbox, even in bypass mode', () => {
			setupSessionWithConfig('autoApprove');
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-sandboxbypass-1', 'shell', 'Shell', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-sandboxbypass-1', toolName: '', displayName: '',
					invocationMessage: 'Run cat ~/something.txt', toolInput: 'cat ~/something.txt',
					confirmationTitle: 'Run command', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Shell, permissionPath: undefined,
				requestSandboxBypass: true,
			});

			// A read-only command like `cat` (or even session-level bypass)
			// would normally auto-approve, but opting out of the sandbox is an
			// elevation of privilege the user must confirm, so no auto-approval
			// response is sent.
			assert.deepStrictEqual(agent.respondToPermissionCalls, []);
		});

		test('marks pending client tool approval for client-side auto-approval in bypass mode', async () => {
			setupSessionWithConfig('autoApprove');
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'turn-1',
					toolCallId: 'tc-client-approve-1', toolName: 'runTask', displayName: 'Run Task', contributor: { kind: ToolCallContributorKind.Client, clientId: 'test-client' },
					_meta: { toolKind: 'terminal' },
				},
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-client-approve-1', toolName: 'runTask', displayName: 'Run Task',
					invocationMessage: 'Run task', toolInput: '{"task":"build"}',
					confirmationTitle: 'Run task', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const p = s?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-client-approve-1');
				return p?.kind === ResponsePartKind.ToolCall && p.toolCall.status === ToolCallStatus.PendingConfirmation ? s : undefined;
			});
			const part = state?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-client-approve-1');
			assert.ok(part?.kind === ResponsePartKind.ToolCall);
			assert.deepStrictEqual({
				status: part.toolCall.status,
				meta: part.toolCall._meta,
				permissionCalls: agent.respondToPermissionCalls,
			}, {
				status: ToolCallStatus.PendingConfirmation,
				meta: { toolKind: 'terminal', autoApproveBySetting: true },
				permissionCalls: [],
			});

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-client-approve-1',
				approved: true,
				confirmed: ToolCallConfirmationReason.Setting,
			});

			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-client-approve-1', approved: true },
			]);
		});

		test('does NOT auto-approve when autoApprove is default', () => {
			setupSessionWithConfig('default');
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-default-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-default-1', 'Write .env', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-default-1', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/.env',
			});

			// .env should still be blocked with default config
			assert.strictEqual(agent.respondToPermissionCalls.length, 0);
		});

		test('respects mid-session config change via SessionConfigChanged', async () => {
			setupSessionWithConfig('default');
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Change to bypass mid-session
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { autoApprove: 'autoApprove' },
			});

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-mid-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-mid-1', 'Write .env', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-mid-1', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/.env',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			// Should now be auto-approved after config change
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-mid-1', approved: true },
			]);
		});

	});

	// ---- Edit auto-approve ----------------------------------------------

	suite('edit auto-approve', () => {

		test('auto-approves writes to regular source files', async () => {
			const workingDirectory = URI.file(resolve('/workspace'));
			setupSession(workingDirectory.toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-auto-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-auto-1', 'Write file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-auto-1', toolName: '', displayName: '',
					invocationMessage: 'Write src/app.ts', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: URI.joinPath(workingDirectory, 'src', 'app.ts').fsPath,
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			// Auto-approved writes call respondToPermissionRequest directly
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-auto-1', approved: true },
			]);
		});

		test('blocks writes to .env files', () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-env-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-env-1', 'Write .env', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-env-1', toolName: '', displayName: '',
					invocationMessage: 'Write .env', toolInput: undefined,
					confirmationTitle: 'Write .env', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/.env',
			});

			// Should NOT auto-approve — .env is excluded
			assert.strictEqual(agent.respondToPermissionCalls.length, 0);

			// Should dispatch a tool_ready action for the client to confirm
			const readyAction = envelopes.find(e => e.action.type === ActionType.ChatToolCallReady);
			assert.ok(readyAction, 'should dispatch tool_ready for blocked write');
		});

		test('blocks writes to package.json', () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-pkg-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-pkg-1', 'Write package.json', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-pkg-1', toolName: '', displayName: '',
					invocationMessage: 'Write package.json', toolInput: undefined,
					confirmationTitle: 'Write package.json', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/package.json',
			});

			assert.strictEqual(agent.respondToPermissionCalls.length, 0);
		});

		test('blocks writes to .lock files', () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-lock-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-lock-1', 'Write yarn.lock', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-lock-1', toolName: '', displayName: '',
					invocationMessage: 'Write yarn.lock', toolInput: undefined,
					confirmationTitle: 'Write yarn.lock', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/yarn.lock',
			});

			assert.strictEqual(agent.respondToPermissionCalls.length, 0);
		});

		test('blocks writes to .git directory', () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-git-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-git-1', 'Write .git/config', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-git-1', toolName: '', displayName: '',
					invocationMessage: 'Write .git/config', toolInput: undefined,
					confirmationTitle: 'Write .git/config', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/workspace/.git/config',
			});

			assert.strictEqual(agent.respondToPermissionCalls.length, 0);
		});
	});

	// ---- Read auto-approve -------------------------------------------------

	suite('read auto-approve', () => {

		test('auto-approves reads inside working directory', async () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-read-1', 'read', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-read-1', 'Read file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-read-1', toolName: '', displayName: '',
					invocationMessage: 'Read src/app.ts', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Read, permissionPath: '/workspace/src/app.ts',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-read-1', approved: true },
			]);
		});

		test('does not auto-approve reads outside working directory', () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(e => envelopes.push(e)));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-read-2', 'read', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-read-2', 'Read file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-read-2', toolName: '', displayName: '',
					invocationMessage: 'Read /etc/passwd', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Read, permissionPath: '/etc/passwd',
			});

			assert.strictEqual(agent.respondToPermissionCalls.length, 0);

			const readyAction = envelopes.find(e => e.action.type === ActionType.ChatToolCallReady);
			assert.ok(readyAction, 'should dispatch tool_ready for read outside working directory');
		});
	});

	// ---- Title persistence --------------------------------------------------

	suite('title persistence', () => {

		let sessionDb: SessionDatabase;

		setup(async () => {
			sessionDb = disposables.add(await SessionDatabase.open(':memory:'));
		});

		/** Reads `key` from the session database once every metadata write `sideEffects` started has landed. */
		async function readPersistedMetadata(sideEffects: AgentSideEffects, key: string): Promise<string> {
			await whenTestSideEffectsPersisted(sideEffects, sessionDb);
			const value = await sessionDb.getMetadata(key);
			if (value === undefined) {
				throw new Error(`Session metadata '${key}' was not persisted`);
			}
			return value;
		}

		teardown(async () => {
			await sessionDb.close();
		});

		test('SessionTitleChanged persists to the database', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService,
			});

			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			localSideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionTitleChanged,
				title: 'Custom Title',
			});

			assert.strictEqual(await readPersistedMetadata(localSideEffects, 'customTitle'), 'Custom Title');
		});

		test('default chat title change updates and persists the session title', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService,
			});
			const defaultChat = buildDefaultChatUri(sessionUri);
			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			localStateManager.addChat(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), creationTimeChatStorageResource(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });

			localSideEffects.handleAction(defaultChat, {
				type: ActionType.SessionTitleChanged,
				title: 'Renamed Default',
			});

			// Adding the peer persists the inherited default chat title first, so the renamed values must win once all writes landed.
			assert.deepStrictEqual({
				sessionTitle: localStateManager.getSessionState(sessionUri.toString())?.title,
				defaultChatTitle: localStateManager.getChatState(defaultChat)?.title,
				persistedSessionTitle: await readPersistedMetadata(localSideEffects, SESSION_CUSTOM_TITLE_KEY),
				persistedSessionSource: await readPersistedMetadata(localSideEffects, SESSION_CUSTOM_TITLE_SOURCE_KEY),
				persistedChatTitle: await readPersistedMetadata(localSideEffects, customChatTitleMetadataKey(defaultChat)),
				persistedChatSource: await readPersistedMetadata(localSideEffects, customChatTitleSourceMetadataKey(defaultChat)),
			}, {
				sessionTitle: 'Renamed Default',
				defaultChatTitle: 'Renamed Default',
				persistedSessionTitle: 'Renamed Default',
				persistedSessionSource: 'user',
				persistedChatTitle: 'Renamed Default',
				persistedChatSource: 'user',
			});
		});

		test('first peer persists the inherited default chat title and provenance', async () => {
			await sessionDb.setMetadata(SESSION_CUSTOM_TITLE_KEY, 'Initial');
			await sessionDb.setMetadata(SESSION_CUSTOM_TITLE_SOURCE_KEY, 'auto');
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService,
			});
			const defaultChat = buildDefaultChatUri(sessionUri);
			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			localStateManager.addChat(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), creationTimeChatStorageResource(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });

			assert.deepStrictEqual({
				title: await readPersistedMetadata(localSideEffects, customChatTitleMetadataKey(defaultChat)),
				source: await readPersistedMetadata(localSideEffects, customChatTitleSourceMetadataKey(defaultChat)),
			}, {
				title: 'Initial',
				source: 'auto',
			});
		});

		test('default chat title snapshot does not overwrite an existing persisted title', async () => {
			const defaultChat = buildDefaultChatUri(sessionUri);
			await sessionDb.setMetadata(customChatTitleMetadataKey(defaultChat), 'Existing');
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService: createSessionDataService(sessionDb),
			});
			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			localStateManager.addChat(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), creationTimeChatStorageResource(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });
			await whenTestSideEffectsPersisted(localSideEffects, sessionDb);

			assert.strictEqual(await sessionDb.getMetadata(customChatTitleMetadataKey(defaultChat)), 'Existing');
		});

		test('a same-turn default chat rename wins after the inherited title snapshot', async () => {
			const defaultChat = buildDefaultChatUri(sessionUri);
			await sessionDb.setMetadata(SESSION_CUSTOM_TITLE_SOURCE_KEY, 'auto');
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService: createSessionDataService(sessionDb),
			});
			localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});

			localStateManager.addChat(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), creationTimeChatStorageResource(sessionUri.toString(), buildChatUri(sessionUri.toString(), 'peer'), buildDefaultChatUri(sessionUri.toString())), { title: 'Peer' });
			localSideEffects.handleAction(defaultChat, {
				type: ActionType.SessionTitleChanged,
				title: 'Newer',
			});

			assert.deepStrictEqual({
				chatTitle: await readPersistedMetadata(localSideEffects, customChatTitleMetadataKey(defaultChat)),
				chatSource: await readPersistedMetadata(localSideEffects, customChatTitleSourceMetadataKey(defaultChat)),
				sessionTitle: await readPersistedMetadata(localSideEffects, SESSION_CUSTOM_TITLE_KEY),
				sessionSource: await readPersistedMetadata(localSideEffects, SESSION_CUSTOM_TITLE_SOURCE_KEY),
			}, {
				chatTitle: 'Newer',
				chatSource: 'user',
				sessionTitle: 'Newer',
				sessionSource: 'user',
			});
		});

		test('handleListSessions returns persisted custom title', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localService = disposables.add(createTestAgentService(new NullLogService(), fileService, sessionDataService, { _serviceBrand: undefined } as IProductService, createNoopGitService()));
			registerTestAgentProvider(localService, localAgent);

			const created = await localService.createSession({ legacyChatUris: true, provider: localAgent.id });

			// Persist a custom title through the session state store, which owns the key
			await getTestSessionStateStore(localService).writeMetadata(created, created, { customTitle: 'My Custom Title' }, SessionStateMirrorFlush.Immediate);
			await localService.listSessions();
			localService.markStartupComplete();
			await localService.whenDeferredWorkSettled();
			await localService.whenCatalogReconciliationIdle();

			const sessions = await localService.listSessions();
			assert.strictEqual(sessions.length, 1);
			assert.strictEqual(sessions[0].summary, 'My Custom Title');
		});

		test('handleRestoreSession uses persisted custom title', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localService = disposables.add(createTestAgentService(new NullLogService(), fileService, sessionDataService, { _serviceBrand: undefined } as IProductService, createNoopGitService()));
			registerTestAgentProvider(localService, localAgent);

			const session = await createAgentSession(localAgent);
			const sessions = await localAgent.listSessions();
			const sessionResource = sessions[0].session;

			// Persist a custom title in the DB
			await sessionDb.setMetadata('customTitle', 'Restored Title');

			// Set up minimal messages for restore
			localAgent.sessionMessages = [
				{ type: 'message', session, role: 'user', messageId: 'msg-1', content: 'Hello', toolRequests: [] },
				{ type: 'message', session, role: 'assistant', messageId: 'msg-2', content: 'Hi', toolRequests: [] },
			];

			await localService.restoreSession(sessionResource);

			const state = getTestAgentStateManager(localService).getSessionState(sessionResource.toString());
			assert.ok(state);
			assert.strictEqual(state!.title, 'Restored Title');
		});

		test('restore interleaves a persisted local turn after its anchor', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localService = disposables.add(createTestAgentService(new NullLogService(), fileService, sessionDataService, { _serviceBrand: undefined } as IProductService, createNoopGitService()));
			registerTestAgentProvider(localService, localAgent);

			const session = await createAgentSession(localAgent);
			const sessions = await localAgent.listSessions();
			const sessionResource = sessions[0].session;

			// The SDK transcript yields a single real turn keyed by the first
			// user message id (`buildTurnsFromHistory`).
			localAgent.sessionMessages = [
				{ type: 'message', session, role: 'user', messageId: 'real-1', content: 'Hello', toolRequests: [] },
				{ type: 'message', session, role: 'assistant', messageId: 'a-1', content: 'Hi', toolRequests: [] },
			];

			// A host-injected local turn recorded against that real turn.
			const localTurn = {
				id: 'local-1',
				message: { text: '!echo hi', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'ran' }],
				usage: undefined,
				state: TurnState.Complete,
			};
			await sessionDb.insertPersistedTurn({ kind: 'local', turnId: 'local-1', chatUri: buildDefaultChatUri(sessionResource.toString()), anchorTurnId: 'real-1', seq: 1, payload: JSON.stringify(localTurn) });

			await localService.restoreSession(sessionResource);

			const state = getTestAgentStateManager(localService).getSessionState(sessionResource.toString());
			assert.deepStrictEqual(state?.turns.map(t => t.id), ['real-1', 'local-1']);
		});

		test('SessionConfigChanged persists merged config values to the database', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService,
			});

			const session = localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			session.config = { schema: { type: 'object', properties: {} }, values: { autoApprove: 'default' } };

			// Mid-session change merges new values into existing.
			localStateManager.dispatchClientAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { autoApprove: 'autoApprove' },
			}, { clientId: 'test-client', clientSeq: 1 });
			localSideEffects.handleAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { autoApprove: 'autoApprove' },
			});

			const persisted = await readPersistedMetadata(localSideEffects, 'configValues');
			assert.deepStrictEqual(JSON.parse(persisted), { autoApprove: 'autoApprove' });
		});

		test('server-dispatched SessionConfigChanged persists merged config values to the database', async () => {
			const sessionDataService = createSessionDataService(sessionDb);
			const localStateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const localAgent = new MockAgent();
			disposables.add(toDisposable(() => localAgent.dispose()));
			const localSideEffects = createTestSideEffects(disposables, localStateManager, {
				getAgent: () => localAgent,
				agents: observableValue<readonly IAgent[]>('agents', [localAgent]),
				sessionDataService,
			});

			const session = localStateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Initial',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: buildDefaultChatUri(sessionUri.toString()),
			});
			session.config = { schema: { type: 'object', properties: {} }, values: { mode: 'plan', autoApprove: 'default' } };

			localStateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { mode: 'interactive' },
			});

			const persisted = await readPersistedMetadata(localSideEffects, 'configValues');
			assert.deepStrictEqual(JSON.parse(persisted), { mode: 'interactive', autoApprove: 'default' });
		});

		test('SessionConfigChanged emits agentHost.executionModeChanged for effective mode transitions without duplicate echoes', () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: platformSessionSchema.toProtocol(),
				values: { mode: 'interactive' },
			});
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, chatTurnComplete('turn-1', 1000));

			stateManager.dispatchClientAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { mode: 'plan' },
			}, { clientId: 'test-client', clientSeq: 1 }, {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			});
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { mode: 'plan' },
			});
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { mode: 'autopilot' },
			});
			stateManager.dispatchServerAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: {},
				replace: true,
			});

			assert.deepStrictEqual(telemetryService.events.filter(event => event.eventName === 'agentHost.executionModeChanged'), [{
				eventName: 'agentHost.executionModeChanged',
				data: {
					provider: 'mock',
					initiatorClientType: 'editor_window',
					initiatorConnectionKind: 'remote_extension_host',
					initiatorTransportKind: 'message_port',
					hostLaunchKind: 'vscode_main_process',
					initiatorMachineId: 'client-machine-id',
					initiatorDevDeviceId: 'client-dev-device-id',
					agentSessionId: 'session-1',
					isSubagentSession: false,
					previousMode: 'interactive',
					newMode: 'plan',
					turnCount: 1,
				},
			}, {
				eventName: 'agentHost.executionModeChanged',
				data: {
					provider: 'mock',
					agentSessionId: 'session-1',
					isSubagentSession: false,
					previousMode: 'plan',
					newMode: 'autopilot',
					turnCount: 1,
				},
			}, {
				eventName: 'agentHost.executionModeChanged',
				data: {
					provider: 'mock',
					agentSessionId: 'session-1',
					isSubagentSession: false,
					previousMode: 'autopilot',
					newMode: 'interactive',
					turnCount: 1,
				},
			}]);
		});

		test('ChatConfigChanged emits agentHost.executionModeChanged when the chat\'s effective mode changes', () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: platformSessionSchema.toProtocol(),
				values: { mode: 'interactive' },
			});
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, chatTurnComplete('turn-1', 1000));

			stateManager.dispatchClientAction(defaultChatUri, { type: ActionType.ChatConfigChanged, config: { mode: 'plan' } }, { clientId: 'test-client', clientSeq: 1 }, {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			});
			// Another key, or the session's mode under the chat's own, does not change the chat's mode.
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatConfigChanged, config: { autoApprove: 'autoApprove' } });
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatConfigChanged, config: {}, replace: true });

			assert.deepStrictEqual(telemetryService.events.filter(event => event.eventName === 'agentHost.executionModeChanged').map(event => event.data), [{
				provider: 'mock',
				initiatorClientType: 'editor_window',
				initiatorConnectionKind: 'remote_extension_host',
				initiatorTransportKind: 'message_port',
				hostLaunchKind: 'vscode_main_process',
				initiatorMachineId: 'client-machine-id',
				initiatorDevDeviceId: 'client-dev-device-id',
				agentSessionId: 'session-1',
				isSubagentSession: false,
				previousMode: 'interactive',
				newMode: 'plan',
				turnCount: 1,
			}, {
				provider: 'mock',
				agentSessionId: 'session-1',
				isSubagentSession: false,
				previousMode: 'plan',
				newMode: 'interactive',
				turnCount: 1,
			}]);
		});

	});

	// ---- Subagent sessions ----------------------------------------------

	suite('subagent sessions', () => {

		test('spawn events place a subagent under the spawning chat\'s recorded owner, not the session its URI encodes', () => {
			const spawningChat = URI.parse(buildChatUri('copilot:/encoded', 'moved'));
			const signal: AgentSignal = { kind: 'subagent_started', chat: spawningChat, toolCallId: 'tool-1', agentName: 'worker', agentDisplayName: 'Worker' };
			const spawn = SubagentChatSignal.toSpawnEvent(signal, chat => chat === spawningChat.toString() ? { owner: 'copilot:/owner', format: 'shaped' } : undefined);
			assert.deepStrictEqual({
				session: spawn?.session.toString(),
				chat: spawn?.chat.toString(),
				parent: spawn?.parent && { chat: spawn.parent.chat.toString(), toolCallId: spawn.parent.toolCallId },
				unknownOwner: SubagentChatSignal.toSpawnEvent(signal, () => undefined),
			}, {
				session: 'copilot:/owner',
				chat: buildSubagentChatUri('copilot:/owner', 'tool-1'),
				parent: { chat: spawningChat.toString(), toolCallId: 'tool-1' },
				unknownOwner: undefined,
			});
		});

		test('inherits the parent turn client identity for subagent telemetry', () => {
			setupSession();
			const action: ChatAction = chatTurnStarted('turn-client', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, action, 'test', {
				clientType: AgentHostClientType.EditorWindow,
				connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
				transportKind: AgentHostTransportKind.MessagePort,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			});
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({
				kind: 'subagent_started',
				chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-client',
				agentName: 'reviewer',
				agentDisplayName: 'Reviewer',
			});
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-client');
			const subagentTurnId = stateManager.getActiveTurnId(subagentUri);
			assert.ok(subagentTurnId);
			agent.fireProgress({ kind: 'action', resource: URI.parse(subagentUri), action: chatTurnComplete(subagentTurnId, 1) });

			const event = telemetryService.events.find(event => event.eventName === 'agentHost.turnCompleted' && (event.data as Record<string, unknown>).isSubagentSession === true);
			assert.deepStrictEqual({
				initiatorClientType: (event?.data as Record<string, unknown> | undefined)?.initiatorClientType,
				initiatorConnectionKind: (event?.data as Record<string, unknown> | undefined)?.initiatorConnectionKind,
				initiatorTransportKind: (event?.data as Record<string, unknown> | undefined)?.initiatorTransportKind,
				hostLaunchKind: (event?.data as Record<string, unknown> | undefined)?.hostLaunchKind,
				initiatorMachineId: (event?.data as Record<string, unknown> | undefined)?.initiatorMachineId,
				initiatorDevDeviceId: (event?.data as Record<string, unknown> | undefined)?.initiatorDevDeviceId,
			}, {
				initiatorClientType: 'editor_window',
				initiatorConnectionKind: 'remote_extension_host',
				initiatorTransportKind: 'message_port',
				hostLaunchKind: 'vscode_main_process',
				initiatorMachineId: 'client-machine-id',
				initiatorDevDeviceId: 'client-dev-device-id',
			});
		});

		test('subagent_started creates a subagent chat and dispatches content on parent tool call', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start a parent tool call
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-1', 'runSubagent', 'Run Subagent', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-1', 'Delegating task...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			// Fire subagent_started
			agent.fireProgress({
				kind: 'subagent_started', chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-1',
				agentName: 'code-reviewer',
				agentDisplayName: 'Code Reviewer',
				agentDescription: 'Reviews code',
				taskPrompt: 'Review the auth module for security issues',
			});

			// Verify the subagent chat was created
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState, 'subagent chat should exist');
			const subagentSummary = subState!.chats.find(c => c.resource === subagentUri);
			assert.strictEqual(subagentSummary?.title, 'Code Reviewer');
			assert.deepStrictEqual(subagentSummary?.origin, { kind: 'tool', chat: defaultChatUri, toolCallId: 'tc-1' });
			assert.ok(subState!.activeTurn, 'subagent chat should have an active turn');
			assert.deepStrictEqual(subState!.activeTurn!.message, {
				text: 'Review the auth module for security issues',
				origin: { kind: MessageKind.Tool },
			});

			// Verify content was dispatched on the parent tool call
			const parentState = stateManager.getSessionState(sessionUri.toString());
			assert.ok(parentState?.activeTurn);
			const parentToolCall = parentState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-1'
			);
			assert.ok(parentToolCall);
			if (parentToolCall?.kind === ResponsePartKind.ToolCall && parentToolCall.toolCall.status === ToolCallStatus.Running) {
				assert.ok(parentToolCall.toolCall.content);
				assert.strictEqual(parentToolCall.toolCall.content![0].type, ToolResultContentType.Subagent);
			}
		});

		test('stamps _meta.subagentChatUri onto a subagent-spawning tool call as soon as toolKind is known', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-1', 'task', 'Task', { contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } }),
			});

			const expectedUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const parentState = stateManager.getSessionState(sessionUri.toString());
			const toolCall = parentState?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-1'
			);
			assert.ok(toolCall?.kind === ResponsePartKind.ToolCall);
			assert.strictEqual(readToolCallMeta(toolCall.toolCall).subagentChatUri, expectedUri);
			assert.strictEqual(stateManager.getSnapshot(expectedUri), undefined);
		});

		test('stamps an opaque-session subagent id derived from the root conversation chat, also for nested calls', () => {
			const rootChat = 'ahp-chat:/11111111-1111-4111-8111-111111111111';
			stateManager.createSession({
				resource: sessionUri.toString(),
				provider: 'mock',
				title: 'Test',
				status: SessionStatus.Idle,
				createdAt: new Date().toISOString(),
				modifiedAt: new Date().toISOString(),
				project: { uri: 'file:///test-project', displayName: 'Test Project' },
				defaultChat: rootChat,
			});
			stateManager.dispatchServerAction(sessionUri.toString(), { type: ActionType.SessionReady, });
			const firstSubagent = subagentChatUri('opaque', sessionUri.toString(), rootChat, 'tc-1');
			stateManager.addChat(sessionUri.toString(), firstSubagent, creationTimeChatStorageResource(sessionUri.toString(), firstSubagent, rootChat), {
				title: 'Sub',
				origin: { kind: ChatOriginKind.Tool, chat: rootChat, toolCallId: 'tc-1' },
			});
			startTurn('turn-1', firstSubagent);
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(firstSubagent),
				action: chatToolCallStart('turn-1', 'tc-2', 'task', 'Task', { contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } }),
			});

			const state = stateManager.getChatState(firstSubagent);
			const toolCall = state?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-2'
			);
			assert.ok(toolCall?.kind === ResponsePartKind.ToolCall);
			assert.strictEqual(readToolCallMeta(toolCall.toolCall).subagentChatUri, subagentChatUri('opaque', sessionUri.toString(), rootChat, 'tc-2'));
		});

		test('nested subagent_started routes discovery block and seeds each request prompt via the immediate parent chat (arbitrary depth)', () => {
			// Regression: for a subagent spawned by another subagent, the
			// `subagent_started` signal's `chat` is the top-level chat, but
			// its spawning tool call lives in the immediate parent's subagent
			// chat. The discovery `ChatToolCallContentChanged` must land there
			// (resolved via `parentToolCallId`) — dispatching it on the
			// top-level chat is a no-op, leaving the nested subagent
			// undiscoverable and hanging any client tool it runs. Driven three
			// levels deep to prove the resolution is not capped at two: each
			// level's block lands on its immediate parent chat via a single
			// flat-map lookup, independent of depth.
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Level-1 subagent spawned from the default chat.
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-l1', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-l1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-l1', agentName: 'l1', agentDisplayName: 'L1', agentDescription: 'first', taskPrompt: 'l1 prompt' });

			// Level-2 subagent's spawning tool runs INSIDE the level-1
			// subagent (parentToolCallId = tc-l1), so it lands on the level-1
			// subagent chat rather than the default chat.
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-l1', action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-l2', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-l1', action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-l2', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });

			// Level-2 subagent starts. Its spawning tool (tc-l2) lives in the
			// level-1 subagent chat, so the signal carries parentToolCallId = tc-l1.
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-l2', agentName: 'l2', agentDisplayName: 'L2', agentDescription: 'second', taskPrompt: 'l2 prompt', parentToolCallId: 'tc-l1' });

			// Level-3 subagent's spawning tool runs INSIDE the level-2
			// subagent (parentToolCallId = tc-l2), landing on the level-2 chat.
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-l2', action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-l3', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-l2', action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-l3', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });

			// Level-3 subagent starts. Its spawning tool (tc-l3) lives in the
			// level-2 subagent chat, so the signal carries parentToolCallId = tc-l2.
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-l3', agentName: 'l3', agentDisplayName: 'L3', agentDescription: 'third', taskPrompt: 'l3 prompt', parentToolCallId: 'tc-l2' });

			const l1ChatUri = buildSubagentChatUri(sessionUri.toString(), 'tc-l1');
			const l2ChatUri = buildSubagentChatUri(sessionUri.toString(), 'tc-l2');
			const l3ChatUri = buildSubagentChatUri(sessionUri.toString(), 'tc-l3');

			assert.ok(stateManager.getSessionState(l2ChatUri), 'level-2 subagent chat should exist');
			assert.ok(stateManager.getSessionState(l3ChatUri), 'level-3 subagent chat should exist');

			// Asserts a subagent's discovery block landed on `parentChatUri`'s
			// `spawningToolId` tool call, pointing at `childChatUri`.
			const assertDiscoveryBlock = (parentChatUri: string, spawningToolId: string, childChatUri: string, label: string) => {
				const parentState = stateManager.getSessionState(parentChatUri);
				const spawningTool = parentState?.activeTurn?.responseParts.find(rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === spawningToolId);
				assert.ok(spawningTool && spawningTool.kind === ResponsePartKind.ToolCall, `${spawningToolId} should live in ${label}`);
				const tc = spawningTool.toolCall;
				// `content` only exists on the running/completed variants of the
				// ToolCallState union; the spawning tool is running here.
				assert.strictEqual(tc.status, ToolCallStatus.Running, `${spawningToolId} should be running in ${label}`);
				if (tc.status !== ToolCallStatus.Running) {
					return;
				}
				const block = tc.content?.find(c => hasKey(c, { type: true }) && c.type === ToolResultContentType.Subagent);
				assert.ok(block, `the discovery block for ${spawningToolId} must land on ${label}`);
				assert.strictEqual((block as { resource: string }).resource, childChatUri);
			};

			// Each level's discovery block lands on its immediate parent chat.
			assertDiscoveryBlock(l1ChatUri, 'tc-l2', l2ChatUri, 'the level-1 chat');
			assertDiscoveryBlock(l2ChatUri, 'tc-l3', l3ChatUri, 'the level-2 chat');

			// Each child chat's opening request is seeded from its own
			// `subagent_started` signal's `taskPrompt`.
			assert.deepStrictEqual(
				[l1ChatUri, l2ChatUri, l3ChatUri].map(uri => stateManager.getSessionState(uri)?.activeTurn?.message.text),
				['l1 prompt', 'l2 prompt', 'l3 prompt'],
			);

			// Nested spawning tools must NOT be misrouted to the top-level
			// default chat, where they do not exist.
			const defaultState = stateManager.getSessionState(sessionUri.toString());
			const l2ToolInDefault = defaultState?.activeTurn?.responseParts.find(rp => rp.kind === ResponsePartKind.ToolCall && (rp.toolCall.toolCallId === 'tc-l2' || rp.toolCall.toolCallId === 'tc-l3'));
			assert.strictEqual(l2ToolInDefault, undefined, 'nested spawning tools must not appear in the top-level chat');
		});

		test('events with parentToolCallId route to subagent session', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start parent tool + subagent
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Run Subagent', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			// Fire an inner tool start with parentToolCallId
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-1',
				action: chatToolCallStart('turn-1', 'inner-tc-1', 'readFile', 'Read File', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-1',
				action: chatToolCallReady('turn-1', 'inner-tc-1', 'Reading file...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			// Verify the inner tool call is on the subagent chat's turn, not the parent
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState?.activeTurn);
			const innerTool = subState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'inner-tc-1'
			);
			assert.ok(innerTool, 'inner tool call should be in subagent chat');

			// Verify the parent session does NOT have the inner tool call
			const parentState = stateManager.getSessionState(sessionUri.toString());
			const parentInnerTool = parentState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'inner-tc-1'
			);
			assert.strictEqual(parentInnerTool, undefined, 'inner tool call should NOT be in parent session');
		});

		test('completeSubagentSession clears pending buffered events when subagent never started', () => {
			// Regression: if the parent tool completes (or fails) before any
			// `subagent_started` arrives, buffered inner events would
			// otherwise leak in `_pendingSubagentEvents` until session
			// disposal. After completion, a late `subagent_started` for the
			// same toolCallId must not replay stale events.
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Run Subagent', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });

			// Inner event arrives but `subagent_started` never does.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-1',
				action: chatToolCallStart('turn-1', 'inner-1', 'read', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-1',
				action: chatToolCallReady('turn-1', 'inner-1', 'Reading...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			// Parent tool completes (e.g. it errored before delegating).
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallComplete('turn-1', 'tc-1', { success: false, pastTenseMessage: 'Failed' }),
			});

			// Now a late `subagent_started` for the same toolCallId arrives.
			// This is unusual but possible after a reconnect/replay. The
			// drain must NOT replay the (cleared) buffered inner tool call.
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState, 'subagent session should still be created');
			const innerTool = subState!.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'inner-1'
			);
			assert.strictEqual(innerTool, undefined, 'stale buffered inner tool call must not be replayed');
		});

		test('subagent_completed signal completes the subagent turn', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start parent tool + subagent
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Run Subagent', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			// Completing the parent tool call must NOT tear down the
			// subagent session — background subagents keep running after
			// their parent tool call returns.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallComplete('turn-1', 'tc-1', { success: true, pastTenseMessage: 'Started in background' }),
			});

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			let subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState);
			assert.ok(subState!.activeTurn, 'subagent turn should still be active after parent tool completes');

			// The SDK's `subagent.completed`/`subagent.failed` event is what
			// actually closes the subagent session.
			agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1' });

			subState = stateManager.getSessionState(subagentUri);
			assert.strictEqual(subState!.activeTurn, undefined, 'subagent turn should be completed');
			assert.strictEqual(subState!.turns.length, 1);

			agent.fireProgress({
				kind: 'subagent_resumed',
				chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-1',
				message: { text: 'Follow up', origin: { kind: MessageKind.User } },
			});
			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-1',
				action: {
					type: ActionType.ChatResponsePart,
					turnId: 'parent-turn',
					part: { kind: ResponsePartKind.Markdown, id: 'follow-up-part', content: 'Follow-up response' },
				},
			});

			subState = stateManager.getSessionState(subagentUri);
			assert.deepStrictEqual({
				message: subState?.activeTurn?.message.text,
				origin: subState?.activeTurn?.message.origin,
				response: subState?.activeTurn?.responseParts[0],
				completedTurns: subState?.turns.length,
			}, {
				message: 'Follow up',
				origin: { kind: MessageKind.User },
				response: { kind: ResponsePartKind.Markdown, id: 'follow-up-part', content: 'Follow-up response' },
				completedTurns: 1,
			});
		});

		test('a child-scoped error ends the subagent turn as failed before its completion signal', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-search', agentName: 'search_code_subagent', agentDisplayName: 'Search code', agentDescription: 'Searches' });
			const error = { errorType: 'subagentFailed', message: 'Search failed' };
			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-search',
				action: { type: ActionType.ChatError, turnId: 'turn-1', duration: 42, part: { kind: ResponsePartKind.Error, error } },
			});
			agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'tc-search' });

			const subState = stateManager.getSessionState(buildSubagentChatUri(sessionUri.toString(), 'tc-search'));
			assert.deepStrictEqual({
				activeTurn: subState?.activeTurn,
				turnStates: subState?.turns.map(turn => turn.state),
				error: subState?.turns[0]?.responseParts.find(part => part.kind === ResponsePartKind.Error),
			}, {
				activeTurn: undefined,
				turnStates: [TurnState.Error],
				error: { kind: ResponsePartKind.Error, error },
			});
		});

		test('a child-scoped cancellation ends the subagent turn as cancelled before its completion signal', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-task', agentName: 'explore', agentDisplayName: 'Explore', agentDescription: 'Explores' });
			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-task',
				action: { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 42 },
			});
			agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'tc-task' });

			const subState = stateManager.getSessionState(buildSubagentChatUri(sessionUri.toString(), 'tc-task'));
			assert.deepStrictEqual({
				activeTurn: subState?.activeTurn,
				turnStates: subState?.turns.map(turn => turn.state),
			}, {
				activeTurn: undefined,
				turnStates: [TurnState.Cancelled],
			});
		});

		test('permission requests for inactive and unroutable subagents are denied', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-inactive', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });
			agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'tc-inactive' });

			agent.fireProgress({
				kind: 'action',
				resource: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-starting',
				action: chatToolCallStart('turn-1', 'tc-starting-permission', 'shell', 'Shell'),
			});
			agent.fireProgress({
				kind: 'pending_confirmation',
				chat: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-starting',
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-starting-permission', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
			});
			agent.fireProgress({
				kind: 'pending_confirmation',
				chat: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-inactive',
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-inactive-permission', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
			});
			agent.fireProgress({
				kind: 'pending_confirmation',
				chat: URI.parse(defaultChatUri),
				parentToolCallId: 'tc-missing',
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-missing-permission', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
			});

			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-inactive-permission', approved: false },
				{ requestId: 'tc-missing-permission', approved: false },
			]);
		});

		test('cancelSubagentSessions cancels all subagent chats', () => {
			setupSession();
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			// Start two parent tool calls with subagents
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Sub 1', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating 1...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'sub1', agentDisplayName: 'Sub 1', agentDescription: 'First' });

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-2', toolName: 'runSubagent', displayName: 'Sub 2', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-2', invocationMessage: 'Delegating 2...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-2', agentName: 'sub2', agentDisplayName: 'Sub 2', agentDescription: 'Second' });

			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 1000,
			});

			// Both subagent chats should have their turns completed (cancelled)
			const sub1 = stateManager.getSessionState(buildSubagentChatUri(sessionUri.toString(), 'tc-1'));
			const sub2 = stateManager.getSessionState(buildSubagentChatUri(sessionUri.toString(), 'tc-2'));
			assert.strictEqual(sub1?.activeTurn, undefined, 'sub1 turn should be cancelled');
			assert.strictEqual(sub2?.activeTurn, undefined, 'sub2 turn should be cancelled');
		});

		for (const completedBeforeCancel of [false, true]) {
			for (const approved of [false, true]) {
				test(`reused subagent routes approvals after parent cancellation (completed=${completedBeforeCancel}, approved=${approved})`, async () => {
					setupSession();
					startTurn('turn-1');
					disposables.add(sideEffects.registerProgressListener(agent));
					const chat = URI.parse(defaultChatUri);
					const childChat = buildSubagentChatUri(sessionUri.toString(), 'launch');
					agent.fireProgress({ kind: 'subagent_started', chat, toolCallId: 'launch', agentName: 'helper', agentDisplayName: 'Helper' });
					if (completedBeforeCancel) {
						agent.fireProgress({ kind: 'subagent_completed', chat, toolCallId: 'launch' });
					}
					const cancellation = { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1 } as const;
					stateManager.dispatchClientAction(defaultChatUri, cancellation, { clientId: 'test', clientSeq: 2 });
					sideEffects.handleAction(defaultChatUri, cancellation);
					startTurn('turn-2');
					agent.fireProgress({ kind: 'subagent_resumed', chat, toolCallId: 'launch', message: { text: 'Follow up', origin: { kind: MessageKind.User } } });

					const childTurn = stateManager.getChatState(childChat)?.activeTurn;
					assert.ok(childTurn, 'a retained child must get a new turn after its parent is cancelled');
					const permission = new DeferredPromise<boolean>();
					agent.respondToPermissionRequest = (requestId, approved) => {
						agent.respondToPermissionCalls.push({ requestId, approved });
						void permission.complete(approved);
					};
					agent.fireProgress({
						kind: 'action', resource: chat, parentToolCallId: 'launch',
						action: chatToolCallStart('turn-2', 'child-command', 'shell', 'Shell'),
					});
					agent.fireProgress({
						kind: 'pending_confirmation', chat, parentToolCallId: 'launch', approvalRequirement: AgentApprovalRequirement.Managed,
						state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'child-command', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command', confirmationTitle: 'Run Command' },
					});
					const childTool = stateManager.getChatState(childChat)?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall);
					const confirmation = approved
						? { type: ActionType.ChatToolCallConfirmed, turnId: childTurn.id, toolCallId: 'child-command', approved: true, confirmed: ToolCallConfirmationReason.UserAction } as const
						: { type: ActionType.ChatToolCallConfirmed, turnId: childTurn.id, toolCallId: 'child-command', approved: false, reason: ToolCallCancellationReason.Denied } as const;
					stateManager.dispatchClientAction(childChat, confirmation, { clientId: 'test', clientSeq: 3 });
					sideEffects.handleAction(childChat, confirmation);

					assert.deepStrictEqual({
						childMessage: childTurn.message.text,
						previousTurnState: stateManager.getChatState(childChat)?.turns[0].state,
						approvalStatus: childTool?.kind === ResponsePartKind.ToolCall ? childTool.toolCall.status : undefined,
						parentParts: stateManager.getChatState(defaultChatUri)?.activeTurn?.responseParts,
						providerResult: await permission.p,
						responses: agent.respondToPermissionCalls,
						aborted: agent.abortSessionCalls.length,
					}, {
						childMessage: 'Follow up',
						previousTurnState: completedBeforeCancel ? TurnState.Complete : TurnState.Cancelled,
						approvalStatus: ToolCallStatus.PendingConfirmation,
						parentParts: [],
						providerResult: approved,
						responses: [{ requestId: 'child-command', approved }],
						aborted: 1,
					});
				});
			}
		}

		test('failed subagent resume denies buffered and subsequent approvals visibly', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			const chat = URI.parse(defaultChatUri);
			const requestPermission = (toolCallId: string) => {
				agent.fireProgress({
					kind: 'action', resource: chat, parentToolCallId: 'missing',
					action: chatToolCallStart('turn-1', toolCallId, 'shell', 'Shell'),
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat, parentToolCallId: 'missing',
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId, toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
				});
			};
			requestPermission('before-resume');
			agent.respondToPermissionRequest = (requestId, approved) => {
				agent.respondToPermissionCalls.push({ requestId, approved });
				if (requestId === 'before-resume') {
					requestPermission('during-denial');
				}
			};
			agent.fireProgress({ kind: 'subagent_resumed', chat, toolCallId: 'missing' });
			requestPermission('after-resume');

			assert.deepStrictEqual({
				responses: agent.respondToPermissionCalls,
				notifications: stateManager.getChatState(defaultChatUri)?.activeTurn?.responseParts.filter(part => part.kind === ResponsePartKind.SystemNotification).map(part => part.content),
			}, {
				responses: [{ requestId: 'before-resume', approved: false }, { requestId: 'during-denial', approved: false }, { requestId: 'after-resume', approved: false }],
				notifications: ['A subagent could not be started or resumed. Its pending approval requests were cancelled. Start a new subagent to continue.'],
			});
		});

		test('bounds retained failed routes while suppressing recent orphan signals', () => {
			setupSession();
			disposables.add(sideEffects.registerProgressListener(agent));
			const chat = URI.parse(defaultChatUri);
			for (let index = 0; index <= 1000; index++) {
				agent.fireProgress({
					kind: 'pending_confirmation', chat, parentToolCallId: `orphan-${index}`,
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: `permission-${index}`, toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
				});
			}
			startTurn('turn-1');
			for (const parentToolCallId of ['orphan-0', 'orphan-1', 'orphan-1000']) {
				agent.fireProgress({
					kind: 'action', resource: chat, parentToolCallId,
					action: chatToolCallStart('turn-1', `${parentToolCallId}-tool`, 'read_file', 'Read File'),
				});
				agent.fireProgress({ kind: 'subagent_started', chat, toolCallId: parentToolCallId, agentName: 'helper', agentDisplayName: 'Helper' });
			}
			assert.deepStrictEqual({
				denied: agent.respondToPermissionCalls.length,
				approvals: agent.respondToPermissionCalls.filter(call => call.approved),
				children: ['orphan-0', 'orphan-1', 'orphan-1000'].map(toolCallId =>
					stateManager.getChatState(buildSubagentChatUri(sessionUri.toString(), toolCallId))?.activeTurn?.responseParts
						.flatMap(part => part.kind === ResponsePartKind.ToolCall ? [part.toolCall.toolCallId] : [])),
			}, {
				denied: 1001,
				approvals: [],
				children: [['orphan-0-tool'], [], []],
			});
		});

		for (const cleanup of ['completion', 'cancellation', 'disposal'] as const) {
			test(`clears failed routing suppression on ${cleanup} without affecting another parent`, () => {
				setupSession();
				const peerChat = buildChatUri(sessionUri.toString(), 'peer');
				stateManager.addChat(sessionUri.toString(), peerChat, creationTimeChatStorageResource(sessionUri.toString(), peerChat, buildDefaultChatUri(sessionUri.toString())));
				disposables.add(sideEffects.registerProgressListener(agent));
				for (const parentChat of [defaultChatUri, peerChat]) {
					startTurn('turn-1', parentChat);
					agent.fireProgress({ kind: 'subagent_resumed', chat: URI.parse(parentChat), toolCallId: 'missing' });
				}
				if (cleanup === 'completion') {
					sideEffects.completeSubagentSession(defaultChatUri, 'missing');
				} else if (cleanup === 'cancellation') {
					sideEffects.cancelSubagentSessions(defaultChatUri);
				} else {
					sideEffects.removeSubagentSessions(sessionUri.toString());
				}
				for (const parentChat of [defaultChatUri, peerChat]) {
					agent.fireProgress({ kind: 'subagent_resumed', chat: URI.parse(parentChat), toolCallId: 'missing' });
				}
				assert.deepStrictEqual([defaultChatUri, peerChat].map(parentChat =>
					stateManager.getChatState(parentChat)?.activeTurn?.responseParts.filter(part => part.kind === ResponsePartKind.SystemNotification).length),
					[2, cleanup === 'disposal' ? 2 : 1]);
			});
		}

		for (const limit of ['timeout', 'count'] as const) {
			test(`bounds pending subagent signals by ${limit} and settles approvals`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				setupSession();
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				const chat = URI.parse(defaultChatUri);
				const emitProgress = () => agent.fireProgress({
					kind: 'action', resource: chat, parentToolCallId: 'pending',
					action: { type: ActionType.ChatDelta, turnId: 'turn-1', partId: 'response', content: 'progress' },
				});
				emitProgress();
				agent.fireProgress({
					kind: 'pending_confirmation', chat, parentToolCallId: 'pending',
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'command', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
				});
				if (limit === 'timeout') {
					await timeout(29_999);
				} else {
					for (let i = 0; i < 998; i++) {
						emitProgress();
					}
				}
				const beforeLimit = agent.respondToPermissionCalls.length;
				if (limit === 'timeout') {
					await timeout(1);
				} else {
					emitProgress();
				}
				emitProgress();
				assert.deepStrictEqual({
					beforeLimit,
					responses: agent.respondToPermissionCalls,
					notifications: stateManager.getChatState(defaultChatUri)?.activeTurn?.responseParts.map(part => part.kind),
				}, {
					beforeLimit: 0,
					responses: [{ requestId: 'command', approved: false }],
					notifications: [ResponsePartKind.SystemNotification],
				});
			}));
		}

		test('successful background launch preserves reordered child signals and approvals', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			const chat = URI.parse(defaultChatUri);
			agent.fireProgress({
				kind: 'action', resource: chat,
				action: chatToolCallStart('turn-1', 'launch', 'task', 'Task'),
			});
			agent.fireProgress({
				kind: 'action', resource: chat,
				action: chatToolCallReady('turn-1', 'launch', 'Delegating', { confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'action', resource: chat, parentToolCallId: 'launch',
				action: chatToolCallStart('turn-1', 'command', 'shell', 'Shell'),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat, parentToolCallId: 'launch', approvalRequirement: AgentApprovalRequirement.Managed,
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'command', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command', confirmationTitle: 'Run Command' },
			});
			agent.fireProgress({
				kind: 'action', resource: chat,
				action: chatToolCallComplete('turn-1', 'launch', { success: true, pastTenseMessage: 'Started in background' }),
			});
			agent.fireProgress({ kind: 'subagent_started', chat, toolCallId: 'launch', agentName: 'helper', agentDisplayName: 'Helper' });
			const childChat = buildSubagentChatUri(sessionUri.toString(), 'launch');
			const childTurn = stateManager.getChatState(childChat)?.activeTurn;
			assert.ok(childTurn);
			const tool = childTurn.responseParts.find(part => part.kind === ResponsePartKind.ToolCall);
			await timeout(30_001);
			const responsesWhileWaiting = [...agent.respondToPermissionCalls];
			const confirmation = { type: ActionType.ChatToolCallConfirmed, turnId: childTurn.id, toolCallId: 'command', approved: true, confirmed: ToolCallConfirmationReason.UserAction } as const;
			stateManager.dispatchClientAction(childChat, confirmation, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(childChat, confirmation);
			assert.deepStrictEqual({
				status: tool?.toolCall.status,
				responsesWhileWaiting,
				responses: agent.respondToPermissionCalls,
			}, {
				status: ToolCallStatus.PendingConfirmation,
				responsesWhileWaiting: [],
				responses: [{ requestId: 'command', approved: true }],
			});
		}));

		test('final parent-chat cleanup removes retained routes without affecting sibling chats', () => {
			setupSession();
			const peerChat = buildChatUri(sessionUri.toString(), 'peer');
			stateManager.addChat(sessionUri.toString(), peerChat, creationTimeChatStorageResource(sessionUri.toString(), peerChat, buildDefaultChatUri(sessionUri.toString())));
			disposables.add(sideEffects.registerProgressListener(agent));
			for (const [parentChat, toolCallId] of [[defaultChatUri, 'launch'], [peerChat, 'peer-launch']]) {
				startTurn('turn-1', parentChat);
				agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(parentChat), toolCallId, agentName: 'helper', agentDisplayName: 'Helper' });
				sideEffects.cancelSubagentSessions(parentChat, { retainRegistrations: true });
			}
			sideEffects.cancelSubagentSessions(defaultChatUri);
			agent.fireProgress({ kind: 'subagent_resumed', chat: URI.parse(defaultChatUri), toolCallId: 'launch' });
			agent.fireProgress({ kind: 'subagent_resumed', chat: URI.parse(peerChat), toolCallId: 'peer-launch' });

			assert.deepStrictEqual({
				disposedChildActive: !!stateManager.getChatState(buildSubagentChatUri(sessionUri.toString(), 'launch'))?.activeTurn,
				peerChildActive: !!stateManager.getChatState(buildSubagentChatUri(sessionUri.toString(), 'peer-launch'))?.activeTurn,
			}, { disposedChildActive: false, peerChildActive: true });
		});

		for (const cleanup of ['completion', 'cancellation', 'disposal'] as const) {
			test(`settles buffered subagent approvals on ${cleanup}`, () => {
				setupSession();
				startTurn('turn-1');
				disposables.add(sideEffects.registerProgressListener(agent));
				agent.fireProgress({
					kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'pending',
					action: chatToolCallStart('turn-1', 'command', 'shell', 'Shell'),
				});
				agent.fireProgress({
					kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), parentToolCallId: 'pending',
					state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'command', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run command' },
				});
				if (cleanup === 'completion') {
					sideEffects.completeSubagentSession(defaultChatUri, 'pending');
				} else if (cleanup === 'cancellation') {
					sideEffects.cancelSubagentSessions(defaultChatUri);
				} else {
					sideEffects.removeSubagentSessions(sessionUri.toString());
				}
				assert.deepStrictEqual(agent.respondToPermissionCalls, [{ requestId: 'command', approved: false }]);
			});
		}

		test('owners recorded for teardown follow a chat to its new owner', () => {
			setupSession();
			const otherSession = 'copilot:/other-owner';
			stateManager.createSession({ resource: otherSession, provider: 'mock', title: 'Other', status: SessionStatus.Idle, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(), defaultChat: buildDefaultChatUri(otherSession) });
			const peerChat = buildChatUri(sessionUri.toString(), 'peer');
			stateManager.addChat(sessionUri.toString(), peerChat, creationTimeChatStorageResource(sessionUri.toString(), peerChat, buildDefaultChatUri(sessionUri.toString())));
			const recorded = sideEffects['_recordedChatOwners'];
			const cancelled = sideEffects['_cancelledTurnOwners'];
			recorded.set(peerChat, sessionUri.toString());
			cancelled.set(peerChat, sessionUri.toString());

			stateManager.reassignChatOwner(peerChat, otherSession);

			assert.deepStrictEqual({ recorded: recorded.get(peerChat), cancelled: cancelled.get(peerChat) }, { recorded: otherSession, cancelled: otherSession });
		});

		test('removeSubagentSessions removes all subagent chats from state', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Sub 1', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'sub', agentDisplayName: 'Sub', agentDescription: 'Has subagent' });

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			assert.ok(stateManager.getChatState(subagentUri));

			sideEffects.removeSubagentSessions(sessionUri.toString());

			assert.strictEqual(stateManager.getChatState(subagentUri), undefined, 'subagent chat should be removed');
		});

		test('deltas with parentToolCallId route to subagent session', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'runSubagent', displayName: 'Run Subagent', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			// Fire a delta with parentToolCallId
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-1',
				action: { type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'msg-sub', content: 'thinking...' } },
			});

			// Verify the delta went to the subagent session
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-1');
			const subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState?.activeTurn);
			const markdownPart = subState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.Markdown
			);
			assert.ok(markdownPart, 'delta should create a markdown part in subagent session');
		});

		test('tool_complete preserves subagent content in completed tool call', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-1', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-1', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-1', agentName: 'explore', agentDisplayName: 'Explore', agentDescription: 'Explores' });

			// Verify subagent content is on the running tool
			const runningState = stateManager.getSessionState(sessionUri.toString());
			const runningTool = runningState?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-1'
			);
			assert.ok(runningTool?.kind === ResponsePartKind.ToolCall);
			assert.strictEqual(runningTool.toolCall.status, ToolCallStatus.Running);

			// Complete the tool — the SDK result has its own content
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallComplete('turn-1', 'tc-1', { success: true, pastTenseMessage: 'Delegated', content: [{ type: ToolResultContentType.Text, text: 'Done' }] }),
			});

			// Verify the completed tool still has the subagent content entry
			const completedState = stateManager.getSessionState(sessionUri.toString());
			const completedTool = completedState?.activeTurn?.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-1'
			);
			assert.ok(completedTool?.kind === ResponsePartKind.ToolCall);
			assert.strictEqual(completedTool.toolCall.status, ToolCallStatus.Completed);
			const content = completedTool.toolCall.content ?? [];
			const subagentEntry = content.find(c => hasKey(c, { type: true }) && c.type === ToolResultContentType.Subagent);
			assert.ok(subagentEntry, 'Completed tool should preserve subagent content entry');
			const textEntry = content.find(c => hasKey(c, { type: true }) && c.type === ToolResultContentType.Text);
			assert.ok(textEntry, 'Completed tool should also have the SDK result content');
		});

		test('inner tool_start arriving BEFORE subagent_started routes to subagent (not parent)', () => {
			// Reproduces the regression where inner subagent tool calls show up
			// flat at the top level of the parent session because the SDK can
			// emit `tool_start` (with parentToolCallId) before `subagent_started`.
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// 1. Parent tool starts (the `task` invocation).
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-parent', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-parent', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });

			// 2. Inner tool fires BEFORE subagent_started (race condition).
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'inner-tc-1', 'readFile', 'Read File', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'inner-tc-1', 'Reading file...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			// 3. subagent_started arrives later.
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-parent');
			const subState = stateManager.getSessionState(subagentUri);
			assert.ok(subState?.activeTurn, 'subagent session should exist');

			const innerTool = subState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'inner-tc-1'
			);
			assert.ok(innerTool, 'inner tool fired before subagent_started should still end up in the subagent session');

			// Parent must NOT have the inner tool.
			const parentState = stateManager.getSessionState(sessionUri.toString());
			const parentInnerTool = parentState!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'inner-tc-1'
			);
			assert.strictEqual(parentInnerTool, undefined, 'inner tool must not leak into parent session');
		});

		test('reads inside parent working directory are auto-approved for tools in subagent sessions', async () => {
			// Subagent sessions don't carry their own workingDirectory or
			// autoApprove config. Without inheritance from the parent, every
			// tool call inside a subagent (even a read in the workspace) would
			// surface a confirmation dialog.
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Parent task tool spawns a subagent.
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-parent', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-parent', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			// Inner tool inside the subagent requests permission to read a file
			// inside the parent workspace.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'inner-read-1', 'read', 'Read', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'inner-read-1', 'Read file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'inner-read-1', toolName: '', displayName: '',
					invocationMessage: 'Read src/app.ts', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Read, permissionPath: '/workspace/src/app.ts',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'inner-read-1', approved: true },
			]);
		});

		test('session-level autoApprove on the parent is inherited by tools in subagent sessions', async () => {
			setupSession(URI.file('/workspace').toString());
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			// Set the parent session to "Bypass Approvals" via session config.
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: {
					type: 'object',
					properties: {
						autoApprove: {
							type: 'string',
							title: 'Approvals',
							enum: ['default', 'autoApprove', 'autopilot'],
							default: 'default',
							sessionMutable: true,
						},
					},
				},
				values: { autoApprove: 'autoApprove' },
			});

			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tc-parent', toolName: 'task', displayName: 'Task', contributor: undefined, _meta: { toolKind: undefined, language: undefined } } });
			agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action: { type: ActionType.ChatToolCallReady, turnId: 'turn-1', toolCallId: 'tc-parent', invocationMessage: 'Delegating...', toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded } });
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps' });

			// Inner write outside the workspace would normally NOT auto-approve,
			// but session-level autoApprove on the parent must apply.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'inner-write-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'inner-write-1', 'Write file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'inner-write-1', toolName: '', displayName: '',
					invocationMessage: 'Write /tmp/foo', toolInput: undefined,
					confirmationTitle: undefined, edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write, permissionPath: '/tmp/foo',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'inner-write-1', approved: true },
			]);
		});
	});

	// ---- Session inputNeeded production -------------------------------------

	suite('session inputNeeded production', () => {

		function sessionInputNeeded() {
			return stateManager.getSessionState(sessionUri.toString())?.inputNeeded ?? [];
		}

		function sessionStatus() {
			return stateManager.getSessionState(sessionUri.toString())?.status;
		}

		test('chat input request mirrors its unresolved response part and is removed on completion', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request: {
					id: 'req-1',
					questions: [{ kind: ChatInputQuestionKind.Text, id: 'question-1', message: 'Which value?' }],
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputAnswerChanged,
				requestId: 'req-1',
				questionId: 'question-1',
				answer: {
					state: ChatInputAnswerState.Draft,
					value: { kind: ChatInputAnswerValueKind.Text, value: 'draft value' },
				},
			});

			const produced = sessionInputNeeded();
			assert.deepStrictEqual(produced.map(r => ({
				kind: r.kind,
				chat: r.chat,
				request: r.kind === SessionInputRequestKind.ChatInput ? r.request : undefined,
			})), [
				{
					kind: SessionInputRequestKind.ChatInput,
					chat: defaultChatUri,
					request: {
						id: 'req-1',
						questions: [{ kind: ChatInputQuestionKind.Text, id: 'question-1', message: 'Which value?' }],
						answers: {
							'question-1': {
								state: ChatInputAnswerState.Draft,
								value: { kind: ChatInputAnswerValueKind.Text, value: 'draft value' },
							},
						},
					},
				},
			]);

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputCompleted,
				requestId: 'req-1',
				response: ChatInputResponseKind.Accept,
			});

			assert.deepStrictEqual(sessionInputNeeded(), []);
		});

		test('accepted ask-user input emits telemetry from synchronized answer state', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request: withChatInputRequestPurpose({
					id: 'req-1',
					questions: [{ kind: ChatInputQuestionKind.Text, id: 'question-1', message: 'Which value?' }],
				}, ChatInputRequestPurpose.AskUser),
			});
			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatInputAnswerChanged,
				requestId: 'req-1',
				questionId: 'question-1',
				answer: {
					state: ChatInputAnswerState.Submitted,
					value: { kind: ChatInputAnswerValueKind.Text, value: 'answer' },
				},
			}, { clientId: 'test', clientSeq: 2 });
			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatInputCompleted,
				requestId: 'req-1',
				response: ChatInputResponseKind.Accept,
			}, { clientId: 'test', clientSeq: 3 });

			const event = telemetryService.events.find(event => event.eventName === 'askQuestionsToolInvoked');
			const data = event?.data as IAgentHostAskQuestionsToolInvokedEvent | undefined;
			assert.deepStrictEqual(event && {
				eventName: event.eventName,
				data: {
					...data,
					duration: typeof data?.duration,
				},
			}, {
				eventName: 'askQuestionsToolInvoked',
				data: {
					requestId: 'turn-1',
					questionCount: 1,
					answeredCount: 1,
					skippedCount: 0,
					freeTextCount: 1,
					recommendedAvailableCount: 0,
					recommendedSelectedCount: 0,
					duration: 'number',
					provider: agent.id,
					agentSessionId: AgentSession.id(sessionUri),
					isSubagentSession: false,
				},
			});
		});

		test('chat truncation clears pending ask-user telemetry', () => {
			setupSession();
			startTurn('turn-1');

			const request: ChatInputRequest = withChatInputRequestPurpose({
				id: 'req-1',
				questions: [{ kind: ChatInputQuestionKind.Text, id: 'question-1', message: 'Which value?' }],
			}, ChatInputRequestPurpose.AskUser);
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request,
			});
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatTruncated,
			});

			startTurn('turn-2');
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request,
			});
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputCompleted,
				requestId: request.id,
				response: ChatInputResponseKind.Accept,
			});

			const events = telemetryService.events.filter(event => event.eventName === 'askQuestionsToolInvoked');
			assert.deepStrictEqual(events.map(event => (event.data as IAgentHostAskQuestionsToolInvokedEvent).requestId), ['turn-2']);
		});

		test('chat input request without an active turn is not mirrored', () => {
			setupSession();

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request: { id: 'req-1', questions: [] },
			});

			assert.deepStrictEqual(sessionInputNeeded(), []);
		});

		test('tool confirmation is produced while pending and removed once confirmed', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, chatToolCallStart('turn-1', 'tc-1', 'write', 'Write'));
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-1', 'Write file', { confirmationTitle: 'Write file' }));

			const pending = sessionInputNeeded();
			assert.deepStrictEqual(
				pending.map(r => ({ kind: r.kind, chat: r.chat, toolCallId: r.kind === SessionInputRequestKind.ToolConfirmation ? r.toolCall.toolCallId : undefined })),
				[{ kind: SessionInputRequestKind.ToolConfirmation, chat: defaultChatUri, toolCallId: 'tc-1' }],
			);

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1',
				toolCallId: 'tc-1', approved: true, confirmed: ToolCallConfirmationReason.UserAction,
			});

			assert.deepStrictEqual(sessionInputNeeded(), []);
		});

		test('client tool execution is produced while running and removed once complete', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart, turnId: 'turn-1',
				toolCallId: 'tc-client', toolName: 'toolSearch', displayName: 'Search for Tools',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-1' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-client', 'Searching', { confirmed: ToolCallConfirmationReason.NotNeeded }));

			const running = sessionInputNeeded();
			assert.deepStrictEqual(
				running.map(r => ({ kind: r.kind, chat: r.chat, clientId: r.kind === SessionInputRequestKind.ToolClientExecution ? r.clientId : undefined })),
				[{ kind: SessionInputRequestKind.ToolClientExecution, chat: defaultChatUri, clientId: 'client-1' }],
			);

			stateManager.dispatchServerAction(defaultChatUri, chatToolCallComplete('turn-1', 'tc-client', { success: true, pastTenseMessage: 'Searched' }));

			assert.deepStrictEqual(sessionInputNeeded(), []);
		});

		test('auto-approved tool call still surfaces its client execution without flagging input needed', () => {
			setupSession();
			startTurn('turn-1');

			// Auto-approved calls flow through PendingConfirmation then Running but never block the user.
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart, turnId: 'turn-1',
				toolCallId: 'tc-auto', toolName: 'browser_navigate', displayName: 'Navigate Browser',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-1' },
				_meta: { autoApproveBySetting: true },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-auto', 'Navigate', { confirmationTitle: 'Navigate', _meta: { autoApproveBySetting: true } }));
			assert.deepStrictEqual(sessionInputNeeded(), [], 'no confirmation entry while PendingConfirmation');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1',
				toolCallId: 'tc-auto', approved: true, confirmed: ToolCallConfirmationReason.Setting,
			});

			// The client still has to run the call, so it must be discoverable
			// from the session channel — but it is not a user prompt, so the
			// session must not present as "input needed".
			assert.deepStrictEqual(
				sessionInputNeeded().map(r => ({ kind: r.kind, clientId: r.kind === SessionInputRequestKind.ToolClientExecution ? r.clientId : undefined })),
				[{ kind: SessionInputRequestKind.ToolClientExecution, clientId: 'client-1' }],
			);
			assert.strictEqual(sessionStatus(), SessionStatus.InProgress, 'auto-approved client execution must not present as input needed');
		});

		test('auto-approved tool still surfaces a genuine result confirmation', () => {
			setupSession();
			startTurn('turn-1');

			// The auto-approved parameter gate is suppressed, but a post-execution result gate is a genuine prompt.
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart, turnId: 'turn-1',
				toolCallId: 'tc-auto-result', toolName: 'browser_navigate', displayName: 'Navigate Browser',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-1' },
				_meta: { autoApproveBySetting: true },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-auto-result', 'Navigate', { confirmed: ToolCallConfirmationReason.NotNeeded }));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallComplete, turnId: 'turn-1',
				toolCallId: 'tc-auto-result', requiresResultConfirmation: true,
				result: { success: true, pastTenseMessage: 'Navigated' },
			});

			assert.deepStrictEqual(
				sessionInputNeeded().map(r => ({ kind: r.kind, toolCallId: r.kind === SessionInputRequestKind.ToolConfirmation ? r.toolCall.toolCallId : undefined })),
				[{ kind: SessionInputRequestKind.ToolConfirmation, toolCallId: 'tc-auto-result' }],
			);
		});

		test('MCP tool authentication is produced while auth is required and removed once resolved', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tc-mcp',
				toolName: 'get_file',
				displayName: 'Get File',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'mcp-1' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tc-mcp', 'Getting file', { confirmed: ToolCallConfirmationReason.NotNeeded }));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallAuthRequired,
				turnId: 'turn-1',
				toolCallId: 'tc-mcp',
				auth: {
					reason: McpAuthRequiredReason.InsufficientScope,
					resource: {
						resource: 'https://mcp.example.com',
						authorization_servers: ['https://auth.example.com'],
					},
					requiredScopes: ['repo'],
				},
			});

			const pending = sessionInputNeeded();
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallComplete,
				turnId: 'turn-1',
				toolCallId: 'tc-mcp',
				result: {
					success: false,
					pastTenseMessage: 'Cancelled tool call',
					error: { message: 'MCP authentication was cancelled', code: 'cancelled' },
				},
			});

			assert.deepStrictEqual({
				pending: pending.map(request => ({
					kind: request.kind,
					chat: request.chat,
					toolCallId: request.kind === SessionInputRequestKind.ToolAuthentication ? request.toolCall.toolCallId : undefined,
				})),
				resolved: sessionInputNeeded(),
			}, {
				pending: [{
					kind: SessionInputRequestKind.ToolAuthentication,
					chat: defaultChatUri,
					toolCallId: 'tc-mcp',
				}],
				resolved: [],
			});
		});

		test('ending the turn clears the chat\'s outstanding requests', () => {
			setupSession();
			startTurn('turn-1');

			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatInputRequested,
				request: { id: 'req-1', questions: [] },
			});
			assert.strictEqual(sessionInputNeeded().length, 1);

			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 });

			assert.deepStrictEqual(sessionInputNeeded(), []);
		});

		test('a blocker inside a subagent is produced against the subagent chat', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-parent', 'task', 'Delegate Task'),
			});
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper' });
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'tc-inner', 'write', 'Write'),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'tc-inner', 'Write file', { confirmationTitle: 'Write file' }),
			});

			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-parent');
			const produced = await waitForState(stateManager, () => {
				const entry = sessionInputNeeded().find(r => r.kind === SessionInputRequestKind.ToolConfirmation);
				return entry?.kind === SessionInputRequestKind.ToolConfirmation ? entry : undefined;
			});

			assert.deepStrictEqual({ chat: produced.chat, toolCallId: produced.toolCall.toolCallId }, { chat: subagentUri, toolCallId: 'tc-inner' });
		});
	});

	// ---- Session permissions ------------------------------------------------

	suite('session permissions', () => {

		function getToolCall(toolCallId: string) {
			const part = stateManager.getChatState(defaultChatUri)?.activeTurn?.responseParts.find(part =>
				part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId
			);
			return part?.kind === ResponsePartKind.ToolCall ? part.toolCall : undefined;
		}

		async function startPendingCustomTool(toolCallId: string, options: { readonly managedApprovalRequired?: boolean; readonly clientTool?: boolean } = {}): Promise<void> {
			const chat = URI.parse(defaultChatUri);
			const contributor = options.clientTool ? { kind: ToolCallContributorKind.Client, clientId: 'test-client' } as const : undefined;
			agent.fireProgress({
				kind: 'action', resource: chat,
				action: chatToolCallStart('turn-1', toolCallId, 'CustomTool', 'Custom Tool', contributor ? { contributor } : undefined),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat,
				state: {
					status: ToolCallStatus.PendingConfirmation, toolCallId,
					toolName: 'CustomTool', displayName: 'Custom Tool',
					invocationMessage: 'Run custom tool', confirmationTitle: 'Run custom tool?',
				},
				permissionKind: AgentPermissionKind.CustomTool, approvalRequirement: options.managedApprovalRequired ? AgentApprovalRequirement.Managed : undefined,
			});
			await waitForState(stateManager, () => getToolCall(toolCallId)?.status === ToolCallStatus.PendingConfirmation || undefined);
		}

		test('live sampling tool parts route their custom approval without granting ordinary tool permissions', () => {
			setupSession();
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));
			const responses: Parameters<IAgent['respondToPermissionRequest']>[] = [];
			agent.respondToPermissionRequest = (...args) => { responses.push(args); };
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'sampling-1', 'mcp_sampling', 'MCP Sampling'),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallReady, turnId: 'turn-1',
					toolCallId: 'sampling-1', invocationMessage: 'MCP sampling from test-server',
					confirmationTitle: 'Allow Sampling from test-server?',
					options: [{ id: 'allow-sampling-always', label: 'Always Allow for This Server', kind: ConfirmationOptionKind.Approve }],
				},
			});
			const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
			assert.ok(part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation);
			assert.deepStrictEqual({
				status: part.toolCall.status,
				options: part.toolCall.options,
				responses,
			}, {
				status: ToolCallStatus.PendingConfirmation,
				options: [{ id: 'allow-sampling-always', label: 'Always Allow for This Server', kind: 'approve' }],
				responses: [],
			});
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'sampling-1',
				approved: true, confirmed: ToolCallConfirmationReason.UserAction, selectedOptionId: 'allow-sampling-always',
			});
			assert.deepStrictEqual({
				responses,
				permissions: stateManager.getSessionState(sessionUri.toString())?.config?.values.permissions,
			}, {
				responses: [['sampling-1', true, { selectedOptionId: 'allow-sampling-always', origin: undefined }]],
				permissions: undefined,
			});
		});

		test('tool_ready action includes confirmation options when confirmation is needed', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-perm-1', 'CustomTool', 'Custom Tool', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-perm-1', 'Running custom tool', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-perm-1', toolName: '', displayName: '',
					invocationMessage: 'Run custom tool', toolInput: undefined,
					confirmationTitle: 'Run custom tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			const state = await waitForState(stateManager, () => {
				const s = stateManager.getSessionState(sessionUri.toString());
				const found = s?.activeTurn?.responseParts.find(
					rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-perm-1'
				);
				return found?.kind === ResponsePartKind.ToolCall && found.toolCall.status === ToolCallStatus.PendingConfirmation ? s : undefined;
			});
			const tc = state!.activeTurn!.responseParts.find(
				rp => rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === 'tc-perm-1'
			);
			assert.ok(tc && tc.kind === ResponsePartKind.ToolCall, 'tool call should exist');
			assert.strictEqual(tc.toolCall.status, ToolCallStatus.PendingConfirmation);
			assert.ok(Array.isArray(tc.toolCall.options), 'options should be an array');
			assert.deepStrictEqual(tc.toolCall.options!.map(o => o.id), ['allow-once', 'allow-session', 'skip']);
		});

		test('ChatToolCallConfirmed with allow-session adds tool to session permissions', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: {},
			});
			startTurn('turn-1', defaultChatUri);
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-perm-2', 'CustomTool', 'Custom Tool', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-perm-2', 'Running custom tool', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-perm-2', toolName: '', displayName: '',
					invocationMessage: 'Run custom tool', toolInput: undefined,
					confirmationTitle: 'Run custom tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			await waitForState(stateManager, () => {
				const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'tc-perm-2');
				return part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation || undefined;
			});

			const confirmation: ChatAction = {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-perm-2',
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
				selectedOptionId: 'allow-session',
			};
			stateManager.dispatchClientAction(defaultChatUri, confirmation, { clientId: 'test-client', clientSeq: 1 });
			sideEffects.handleAction(defaultChatUri, confirmation);

			const updatedState = stateManager.getSessionState(sessionUri.toString());
			assert.deepStrictEqual(
				updatedState!.config!.values.permissions,
				{ allow: ['CustomTool'], deny: [] },
			);
		});

		test('subsequent tool_ready for same tool is auto-approved after allow-session permission', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: { permissions: { allow: ['CustomTool'], deny: [] } },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-perm-3', 'CustomTool', 'Custom Tool', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-perm-3', 'Running custom tool', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-perm-3', toolName: '', displayName: '',
					invocationMessage: 'Run custom tool', toolInput: undefined,
					confirmationTitle: 'Run custom tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-perm-3', approved: true },
			]);
		});

		test('allow-session auto-approves other pending calls for the same tool', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: {},
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			await startPendingCustomTool('tc-a');
			await startPendingCustomTool('tc-b');

			const confirmation: ChatAction = {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-a',
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
				selectedOptionId: 'allow-session',
			};
			stateManager.dispatchClientAction(defaultChatUri, confirmation, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, confirmation);

			const toolCall = await waitForState(stateManager, () => {
				const pending = getToolCall('tc-b');
				return pending?.status === ToolCallStatus.Running ? pending : undefined;
			});
			assert.deepStrictEqual({
				status: toolCall.status,
				confirmed: toolCall.confirmed,
				responses: agent.respondToPermissionCalls,
			}, {
				status: ToolCallStatus.Running,
				confirmed: ToolCallConfirmationReason.Setting,
				responses: [
					{ requestId: 'tc-a', approved: true },
					{ requestId: 'tc-b', approved: true },
				],
			});
		});

		test('switching to Allow All auto-approves pending calls except managed approvals and client tools', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: {
					type: 'object',
					properties: {
						[SessionConfigKey.AutoApprove]: {
							type: 'string',
							title: 'Approvals',
							enum: ['default', 'autoApprove', 'autopilot'],
							default: 'default',
							sessionMutable: true,
						},
					},
				},
				values: { [SessionConfigKey.AutoApprove]: 'default' },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			await startPendingCustomTool('tc-ordinary');
			await startPendingCustomTool('tc-managed', { managedApprovalRequired: true });
			await startPendingCustomTool('tc-client', { clientTool: true });

			stateManager.dispatchClientAction(sessionUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { [SessionConfigKey.AutoApprove]: 'autoApprove' },
			}, { clientId: 'test', clientSeq: 2 });

			const toolCall = await waitForState(stateManager, () => {
				const pending = getToolCall('tc-ordinary');
				return pending?.status === ToolCallStatus.Running ? pending : undefined;
			});
			await timeout(0);
			assert.deepStrictEqual({
				status: toolCall.status,
				confirmed: toolCall.confirmed,
				managedStatus: getToolCall('tc-managed')?.status,
				clientStatus: getToolCall('tc-client')?.status,
				responses: agent.respondToPermissionCalls,
			}, {
				status: ToolCallStatus.Running,
				confirmed: ToolCallConfirmationReason.Setting,
				managedStatus: ToolCallStatus.PendingConfirmation,
				clientStatus: ToolCallStatus.PendingConfirmation,
				responses: [{ requestId: 'tc-ordinary', approved: true }],
			});
		});

		test('managed approval bypasses global, session, and per-tool auto-approval', async () => {
			setupSession();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostGlobalAutoApproveEnabledConfigKey]: true },
			});
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: {
					[SessionConfigKey.AutoApprove]: 'autoApprove',
					[SessionConfigKey.Permissions]: { allow: ['CustomTool'], deny: [] },
				},
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-managed', 'CustomTool', 'Custom Tool', { contributor: undefined }),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-managed', toolName: 'CustomTool', displayName: 'Custom Tool',
					invocationMessage: 'Run managed custom tool', toolInput: undefined,
					confirmationTitle: 'Run managed custom tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool,
				approvalRequirement: AgentApprovalRequirement.Managed,
			});

			const toolCall = await waitForState(stateManager, () => {
				const part = stateManager.getSessionState(sessionUri.toString())?.activeTurn?.responseParts.find(
					responsePart => responsePart.kind === ResponsePartKind.ToolCall && responsePart.toolCall.toolCallId === 'tc-managed'
				);
				return part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation
					? part.toolCall
					: undefined;
			});

			assert.deepStrictEqual({
				status: toolCall.status,
				options: toolCall.options?.map(option => option.id),
				responses: agent.respondToPermissionCalls,
			}, {
				status: ToolCallStatus.PendingConfirmation,
				options: ['allow-once', 'skip'],
				responses: [],
			});
		});

		test('managed approval does not persist allow-session from the client', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: { permissions: { allow: ['ExistingTool'], deny: [] } },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-managed', 'ManagedTool', 'Managed Tool', { contributor: undefined }),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-managed', toolName: 'ManagedTool', displayName: 'Managed Tool',
					invocationMessage: 'Run managed tool', toolInput: undefined,
					confirmationTitle: 'Run managed tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool,
				approvalRequirement: AgentApprovalRequirement.Managed,
			});

			await waitForState(stateManager, () => {
				const part = stateManager.getSessionState(sessionUri.toString())?.activeTurn?.responseParts.find(
					responsePart => responsePart.kind === ResponsePartKind.ToolCall && responsePart.toolCall.toolCallId === 'tc-managed'
				);
				return part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.PendingConfirmation;
			});
			sideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatToolCallConfirmed,
				turnId: 'turn-1',
				toolCallId: 'tc-managed',
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
				selectedOptionId: 'allow-session',
			} as ChatAction);

			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'tc-managed', approved: true },
			]);
			assert.deepStrictEqual(
				stateManager.getSessionState(sessionUri.toString())?.config?.values[SessionConfigKey.Permissions],
				{ allow: ['ExistingTool'], deny: [] },
			);
		});

		test('subagent tool calls inherit parent session permissions', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: { permissions: { allow: ['CustomTool'], deny: [] } },
			});
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-parent', 'task', 'Task', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-parent', 'Delegating...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'subagent_started', chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-parent',
				agentName: 'helper',
				agentDisplayName: 'Helper',
				agentDescription: 'Helps',
			});

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'inner-perm-1', 'CustomTool', 'Custom Tool', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'inner-perm-1', 'Running custom tool', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'inner-perm-1', toolName: '', displayName: '',
					invocationMessage: 'Run custom tool', toolInput: undefined,
					confirmationTitle: 'Run custom tool', edits: undefined,
				},
				permissionKind: AgentPermissionKind.CustomTool, permissionPath: undefined,
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual(agent.respondToPermissionCalls, [
				{ requestId: 'inner-perm-1', approved: true },
			]);
		});

		test('subagent permission before tool start stays pending when late tool actions arrive', async () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));
			const envelopes: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (hasKey(envelope.action, { toolCallId: true }) && envelope.action.toolCallId === 'inner') {
					envelopes.push(envelope);
				}
			}));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-parent', 'task', 'Task', { contributor: undefined, _meta: { toolKind: 'subagent', language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-parent', 'Delegating...', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'subagent_started', chat: URI.parse(defaultChatUri),
				toolCallId: 'tc-parent', agentName: 'helper', agentDisplayName: 'Helper', agentDescription: 'Helps',
			});
			const subagentUri = buildSubagentChatUri(sessionUri.toString(), 'tc-parent');
			await waitForState(stateManager, () => stateManager.getChatState(subagentUri)?.activeTurn);

			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'inner', toolName: 'shell', displayName: 'Shell',
					invocationMessage: 'Run shell command', toolInput: undefined,
					confirmationTitle: 'Run shell command?', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Shell,
			});
			await waitForState(stateManager, () => envelopes.some(envelope => envelope.action.type === ActionType.ChatToolCallReady) || undefined);

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallStart('turn-1', 'inner', 'shell', 'Shell', { contributor: undefined }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri), parentToolCallId: 'tc-parent',
				action: chatToolCallReady('turn-1', 'inner', 'Running shell command', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});

			const inner = stateManager.getChatState(subagentUri)?.activeTurn?.responseParts.find(
				part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === 'inner'
			);
			assert.deepStrictEqual({
				actions: envelopes.map(({ channel, action }) => ({
					channel: channel === defaultChatUri ? 'parent' : 'subagent',
					type: action.type,
					...(action.type === ActionType.ChatToolCallReady && action.confirmationTitle !== undefined ? { confirmationTitle: action.confirmationTitle } : {}),
					...(action.type === ActionType.ChatToolCallReady && action.confirmed !== undefined ? { confirmed: action.confirmed } : {}),
				})),
				status: inner?.kind === ResponsePartKind.ToolCall ? inner.toolCall.status : undefined,
				responses: agent.respondToPermissionCalls,
			}, {
				actions: [
					{ channel: 'subagent', type: ActionType.ChatToolCallStart },
					{ channel: 'subagent', type: ActionType.ChatToolCallReady, confirmationTitle: 'Run shell command?' },
				],
				status: ToolCallStatus.PendingConfirmation,
				responses: [],
			});
		});

		test('permission denies reject with host_policy despite Allow All and dispatch no ready action', async () => {
			setupSession();
			stateManager.setSessionConfig(sessionUri.toString(), {
				schema: { type: 'object', properties: {} },
				values: { [SessionConfigKey.AutoApprove]: 'autoApprove', [SessionConfigKey.Permissions]: { allow: ['CustomTool'], deny: ['CustomTool'] } },
			});
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [AgentHostGlobalAutoApproveEnabledConfigKey]: true } });
			startTurn('turn-denied');
			disposables.add(sideEffects.registerProgressListener(agent));
			const responses: Parameters<IAgent['respondToPermissionRequest']>[] = [];
			agent.respondToPermissionRequest = (...args) => { responses.push(args); };
			const readyActions: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.ChatToolCallReady) {
					readyActions.push(envelope);
				}
			}));
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-denied', 'tc-denied', 'CustomTool', 'Custom Tool'),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-denied', toolName: 'CustomTool', displayName: 'Custom Tool', invocationMessage: 'Run tool', confirmationTitle: 'Run tool?' },
				permissionKind: AgentPermissionKind.CustomTool,
			});
			await waitForState(stateManager, () => responses.length > 0 || undefined);
			assert.deepStrictEqual({ responses, readyActions }, { responses: [['tc-denied', false, { decisionSource: 'host_policy' }]], readyActions: [] });
		});

		test('hard-denies a write to a snapshot under the session attachments dir, even with global auto-approve, and dispatches no confirmation-ready action (#331154)', async () => {
			// `isSessionAttachmentPath` compares the write path (a `file:` URI) against the session
			// attachments dir, so the session-data dir must resolve to a `file:` URI here.
			const attachmentsSessionDataService: ISessionDataService = {
				...createNullSessionDataService(),
				getSessionDataDir: () => URI.file('/session-data/session-1'),
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: attachmentsSessionDataService,
				hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			});

			setupSession();
			// Global auto-approve would otherwise approve the write; the snapshot deny must win because it
			// is evaluated before `getAutoApproval`.
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostGlobalAutoApproveEnabledConfigKey]: true },
			});
			startTurn('turn-1');
			disposables.add(localSideEffects.registerProgressListener(agent));

			// A confirmation-ready action would only be dispatched by the auto-approval path; the deny path
			// returns before dispatching one, so capturing them proves nothing was surfaced to the client.
			const readyActions: ActionEnvelope[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.ChatToolCallReady) {
					readyActions.push(envelope);
				}
			}));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-snapshot-write', 'edit', 'Edit', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'pending_confirmation', chat: URI.parse(defaultChatUri),
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId: 'tc-snapshot-write', toolName: 'edit', displayName: 'Edit',
					invocationMessage: 'Edit file', toolInput: undefined,
					confirmationTitle: 'Edit file', edits: undefined,
				},
				permissionKind: AgentPermissionKind.Write,
				permissionPath: '/session-data/session-1/attachments/abc/Pasted text #1.txt',
			});

			await waitForState(stateManager, () => agent.respondToPermissionCalls.length > 0 || undefined);
			assert.deepStrictEqual({
				responses: agent.respondToPermissionCalls,
				readyActionCount: readyActions.length,
			}, {
				responses: [{ requestId: 'tc-snapshot-write', approved: false }],
				readyActionCount: 0,
			});
		});
	});

	// ---- Forwarding into IAgentHostChangesetService ------------------------

	suite('changeset forwarders', () => {

		test('stale tool completion does not attribute edits to the active turn', () => {
			setupSession();
			startTurn('turn-1');
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatTurnCancelled,
				turnId: 'turn-1',
				duration: 1000,
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-2', 'continue', '2025-01-01T00:01:00.000Z'));

			const changesets = new FakeChangesetService();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, changesets);
			disposables.add(localSideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallComplete, turnId: 'turn-1',
					toolCallId: 'stale-tool',
					result: {
						success: true,
						pastTenseMessage: 'Wrote file',
						content: [{
							type: ToolResultContentType.FileEdit,
							after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
							diff: { added: 1, removed: 0 }
						}]
					},
				},
			});

			assert.deepStrictEqual({
				toolCallEdits: changesets.toolCallEdits,
				activeTurnId: stateManager.getSessionState(defaultChatUri)?.activeTurn?.id,
			}, {
				toolCallEdits: [],
				activeTurnId: 'turn-2',
			});
		});

		test('post-toolCallComplete edits fire onToolCallEditsApplied once', () => {
			setupSession();
			startTurn('turn-1');
			disposables.add(sideEffects.registerProgressListener(agent));

			const changesets = new FakeChangesetService();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, changesets);
			disposables.add(localSideEffects.registerProgressListener(agent));

			// tool_start + tool_ready + tool_complete with a recorded file edit.
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallStart('turn-1', 'tc-edit-1', 'write', 'Write', { contributor: undefined, _meta: { toolKind: undefined, language: undefined } }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatToolCallReady('turn-1', 'tc-edit-1', 'Write file', { toolInput: undefined, confirmed: ToolCallConfirmationReason.NotNeeded }),
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: {
					type: ActionType.ChatToolCallComplete, turnId: 'turn-1',
					toolCallId: 'tc-edit-1',
					result: {
						success: true,
						pastTenseMessage: 'wrote',
						content: [{
							type: ToolResultContentType.FileEdit,
							after: { uri: 'file:///wd/a.ts', content: { uri: 'file:///wd/a.ts' } },
							diff: { added: 1, removed: 0 }
						}]
					},
				},
			});

			assert.deepStrictEqual(changesets.toolCallEdits, [
				{ session: defaultChatUri, turnId: 'turn-1' },
				{ session: sessionUri.toString(), turnId: 'turn-1' },
			]);
		});

		test('turn complete immediately fires onTurnComplete once per owner with the right turn id', () => {
			setupSession();
			startTurn('turn-1');

			const changesets = new FakeChangesetService();
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, changesets);
			disposables.add(localSideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});

			assert.deepStrictEqual(changesets.turnCompletes, [
				{ session: defaultChatUri, turnId: 'turn-1' },
				{ session: sessionUri.toString(), turnId: 'turn-1' },
			]);
		});

		test('turn complete passes the resolved working directories to the checkpoint capture', async () => {
			const workingDirectory = URI.file('/wd').toString();
			setupSession(workingDirectory);
			startTurn('turn-1');

			const captures: { turnId: string; workingDirectories: readonly string[] | undefined }[] = [];
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnCheckpoint: async (_session, _chat, turnId, workingDirectories) => {
					captures.push({ turnId, workingDirectories: workingDirectories?.map(w => w.toString()) });
				},
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpoints);
			disposables.add(localSideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 1000),
			});
			await Promise.resolve();

			assert.deepStrictEqual(captures, [{ turnId: 'turn-1', workingDirectories: [workingDirectory] }]);
		});

		test('provider error keeps the turn start until completion capture', async () => {
			setupSession();
			startTurn('turn-1');
			const captured = new DeferredPromise<void>();
			let discardCount = 0;
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnCheckpoint: async () => { captured.complete(); },
				discardTurnStartCheckpoint: async () => { discardCount++; },
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpoints);
			disposables.add(localSideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatError, turnId: 'turn-1', duration: 100, part: createErrorResponsePart({ errorType: 'test', message: 'failed' }) },
			});
			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: chatTurnComplete('turn-1', 100),
			});
			await captured.p;

			assert.strictEqual(discardCount, 0);
		});

		test('terminal provider error captures the end checkpoint without completion', async () => {
			setupSession();
			startTurn('turn-1');
			const captured = new DeferredPromise<void>();
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnCheckpoint: async () => { captured.complete(); },
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpoints);
			disposables.add(localSideEffects.registerProgressListener(agent));

			agent.fireProgress({
				kind: 'action', resource: URI.parse(defaultChatUri),
				action: { type: ActionType.ChatError, turnId: 'turn-1', duration: 100, part: createErrorResponsePart({ errorType: 'terminal', message: 'failed' }) },
			});

			await captured.p;
		});

		test('send rejection reports an error turn end through end checkpoint capture', async () => {
			setupSession();
			agent.sendMessageError = new Error('send failed');
			const captured = new DeferredPromise<void>();
			const captures: { session: string; chat: string; turnId: string }[] = [];
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				captureTurnCheckpoint: async (session, chat, turnId) => {
					captures.push({ session: session.toString(), chat: chat.toString(), turnId });
					captured.complete();
				},
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpoints);
			const turnStarted = chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z');
			stateManager.dispatchClientAction(defaultChatUri, turnStarted, { clientId: 'test', clientSeq: 1 });

			localSideEffects.handleAction(defaultChatUri, turnStarted);
			await captured.p;

			assert.deepStrictEqual(captures, [{
				session: sessionUri.toString(),
				chat: defaultChatUri,
				turnId: 'turn-1',
			}]);
		});

		test('chat truncation discards pending turn starts for that chat', async () => {
			setupSession();
			const discarded = new DeferredPromise<void>();
			const checkpoints: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				discardChatTurnStartCheckpoints: async (session, chat) => {
					assert.deepStrictEqual({ session: session.toString(), chat: chat.toString() }, {
						session: sessionUri.toString(),
						chat: defaultChatUri,
					});
					discarded.complete();
				},
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, new FakeChangesetService(), undefined, checkpoints);

			localSideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTruncated,
				turnId: undefined,
			});
			await discarded.p;
		});

		test('ChatTruncated refreshes changesets once after provider data is truncated', async () => {
			setupSession();

			const truncation = new DeferredPromise<void>();
			const refreshed = new DeferredPromise<void>();
			agent.truncateChat = () => truncation.p;
			const changesets = new class extends FakeChangesetService {
				override onSessionTruncated(session: string): void {
					super.onSessionTruncated(session);
					refreshed.complete();
				}
			};
			const localSideEffects = createTestSideEffects(disposables, stateManager, {
				getAgent: () => agent,
				agents: agentList,
				sessionDataService: createNullSessionDataService(),
			}, undefined, NullTelemetryService, changesets);

			localSideEffects.handleAction(defaultChatUri, {
				type: ActionType.ChatTruncated,
				turnId: 'turn-1',
			});

			assert.deepStrictEqual(changesets.truncates, []);
			truncation.complete();
			await refreshed.p;
			assert.deepStrictEqual(changesets.truncates, [sessionUri.toString()]);
		});

		test('truncating a chat forwards that chat to the agent (default and peer)', () => {
			setupSession();
			const peerChatUri = buildChatUri(sessionUri.toString(), 'peer-1');
			stateManager.addChat(sessionUri.toString(), peerChatUri, creationTimeChatStorageResource(sessionUri.toString(), peerChatUri, buildDefaultChatUri(sessionUri.toString())));

			// Peer chat: the chat URI is forwarded so the agent targets that
			// chat's own backing rather than the session's default chat.
			sideEffects.handleAction(peerChatUri, { type: ActionType.ChatTruncated, turnId: 'turn-peer' });
			const peerCall = agent.truncateChatCalls.at(-1);

			// Default chat: forwarded as the session's default chat URI.
			sideEffects.handleAction(defaultChatUri, { type: ActionType.ChatTruncated, turnId: 'turn-default' });
			const defaultCall = agent.truncateChatCalls.at(-1);

			assert.deepStrictEqual({
				peerTurnId: peerCall?.turnId,
				peerChat: peerCall?.chat.toString(),
				defaultTurnId: defaultCall?.turnId,
				defaultChat: defaultCall?.chat.toString(),
			}, {
				peerTurnId: 'turn-peer',
				peerChat: peerChatUri,
				defaultTurnId: 'turn-default',
				defaultChat: defaultChatUri,
			});
		});
	});

});
