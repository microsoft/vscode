/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { ILogService, LogLevel, NullLogService } from '../../../log/common/log.js';
import { ITelemetryData, ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { CapturingTelemetryService as PlatformCapturingTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { TelemetryTrustedValue } from '../../../telemetry/common/telemetryUtils.js';
import { createAgentModelByokMeta } from '../../common/agentModelByokMeta.js';
import { getTelemetryChatSessionId } from '../../common/agentTelemetryCorrelation.js';
import { AgentModelSourceUnavailableError, AgentPolicyError, AgentSession, COPILOT_CLI_AGENT_PROVIDER_ID, IAgent, type AgentModelCallFinishedOutcome, type IAgentTurnTokenUsage } from '../../common/agent.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind, type IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { COPILOT_HYDRA_FUSION_MAX_MODEL_ID, COPILOT_HYDRA_FUSION_MODEL_ID } from '../../common/copilotCliConfig.js';
import { getCodexAccountTelemetryContext } from '../../node/codex/codexAccountTelemetry.js';
import type { ICodexAccountState } from '../../node/codex/codexAccountState.js';
import { AgentHostOverlapProviderPreparationConfigKey, platformSessionSchema, type SessionMode } from '../../common/agentHostSchema.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType, type ChatAction, type ChatUsageAction } from '../../common/state/sessionActions.js';
import { chatToolCallComplete, chatToolCallReady, chatToolCallStart, chatTurnComplete } from '../common/chatActionBuilders.js';
import { withEphemeralSessionMeta } from '../../common/meta/agentEphemeralSessionMeta.js';
import { toAgentMergeMessageMeta } from '../../common/meta/agentMergeMessageMeta.js';
import { buildChatUri, buildDefaultChatUri, buildSubagentChatUri, buildSubagentSessionUri, ChatOriginKind, createErrorResponsePart, getErrorResponsePart, type Message, MessageKind, type ModelSelection, PendingMessageKind, ResponsePartKind, ROOT_STATE_URI, SessionStatus } from '../../common/state/sessionState.js';
import { AhpErrorCodes } from '../../common/state/sessionProtocol.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../common/agentHostCheckpointService.js';
import { IAgentHostChatContributions } from '../../common/agentHostChatContributionsService.js';
import { IAgentHostTerminalManager } from '../../node/agentHostTerminalManager.js';
import { AgentHostLocalTurns, IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { AgentHostLocalCommands, IAgentHostLocalCommands } from '../../node/localCommands/localChatCommand.js';
import { AgentHostChatContributions } from '../../node/agentHostChatContributionsService.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { registerBuiltInChatContributions } from '../../node/chatContributions/builtInChatContributions.js';
import { IAgentServiceNextActionPrediction } from '../../node/agentServiceNextActionPrediction.js';
import { nullNextActionPrediction } from './agentServiceTestUtils.js';
import { IAgentHostPullRequestAutopilotService } from '../../node/agentHostPullRequestAutopilot.js';
import { nullPullRequestAutopilotService } from './pullRequestAutopilotTestUtils.js';
import { AgentHostChatInputService, IAgentHostChatInputService } from '../../node/agentHostChatInputService.js';
import { AgentHostManagedSettingsService, IAgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { AgentHostSubscriptionService } from '../../node/agentHostSubscriptionService.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { AgentSessionRegistry, IAgentSessionRegistry } from '../../node/agentSessionRegistry.js';
import { AdditionalWorktreeLifecycleService, IAdditionalWorktreeLifecycleService } from '../../node/chatContributions/additionalWorktreeLifecycle/additionalWorktreeLifecycleService.js';
import { ISessionWorkspaceConversionService } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionService.js';
import { IAgentHostScheduledChatMoves } from '../../node/chatContributions/scheduledChatMoves/scheduledChatMovesService.js';
import { IAgentHostResumeAfterRestart } from '../../node/chatContributions/resumeAfterRestart/resumeAfterRestartService.js';
import { IAgentHostArchivedChatWorkspaceService } from '../../node/chatContributions/chatArchive/archivedChatWorkspaceService.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { createTestAgentHostProviderService } from './testAgentHostProviderService.js';
import { AgentHostSessionTitleController, IAgentHostSessionTitleController } from '../../node/agentHostSessionTitleController.js';
import { AgentHostTelemetryReporter, IAgentHostTelemetryReporter } from '../../node/agentHostTelemetryReporter.js';
import { IAgentHostSessionPromptService } from '../../node/agentHostSessionPromptService.js';
import { AgentHostTelemetryService } from '../../node/agentHostTelemetryService.js';
import { AgentHostToolCallTracker, IAgentHostToolCallTracker } from '../../node/agentHostToolCallTracker.js';
import { IFolderIsolationService } from '../../node/chatContributions/folderIsolation/folderIsolation.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from '../../node/agentHostTurnTracker.js';
import { AgentHostTurnService, IAgentHostTurnService } from '../../node/agentHostTurnService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { AgentSideEffects } from '../../node/agentSideEffects.js';
import type { IAgentHostCustomizationEnablementService } from '../../node/agentHostCustomizationEnablementService.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostArtifactEventService, IAgentHostArtifactEventService } from '../../node/artifactIntegrations/agentHostArtifactRuntime.js';
import { AgentHostArtifactIntegrationDirectory, IAgentHostArtifactIntegrationDirectory } from '../../node/artifactIntegrations/agentHostArtifactIntegrationDirectory.js';
import { ArtifactIntegrationRegistry } from '../../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { IAgentHostWorktreeIsolation } from '../../node/shared/worktreeIsolation.js';
import { createNoopGitService, createNoopGitStateService, createNullSessionDataService } from '../common/sessionTestHelpers.js';
import { createLegacyChatMetadataPersistence, createTestSessionStateStore, createTestChatRows, createTestWorktreeCleanupService } from './chatMetadataTestHelpers.js';
import { IAgentHostWorktreeCleanupService } from '../../node/agentHostWorktreeCleanupService.js';
import { createNoopWorktreeIsolation } from './worktreeTestHelpers.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { MockAgent } from './mockAgent.js';
import { TestAgentHostTerminalManager } from './testAgentHostTerminalManager.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';

class FakeChangesetService implements IAgentHostChangesetService {
	declare readonly _serviceBrand: undefined;
	registerStaticChangesets(): void { }
	restoreStaticChangeset(): void { }
	parsePersistedStaticChangesets(): { session?: undefined } { return {}; }
	applyPersistedStaticChangesets(): void { }
	restorePersistedStaticChangesets(): { session?: undefined } { return {}; }
	persistChangesSummary(): void { }
	isStaticChangesetComputeActive(): boolean { return false; }
	getListMetadataKeys() { return undefined; }
	computeListEntryChanges() { return undefined; }
	refreshChangesetCatalog(): void { }
	refreshBranchChangeset(): void { }
	refreshSessionChangeset(): void { }
	refreshWorkingSetChangeset(): void { }
	onWorkingDirectoryAvailable(): void { }
	recomputeSubscribedChangesets(): void { }
	async computeUncommittedChangeset(session: string): Promise<string> { return `${session}/changeset/uncommitted`; }
	async computeTurnChangeset(session: string): Promise<string> { return `${session}/x`; }
	async computeCompareTurnsChangeset(session: string): Promise<string> { return `${session}/y`; }
	onToolCallEditsApplied(): void { }
	onTurnComplete(): void { }
	onSessionTruncated(): void { }
	openTrackedTurnDatabase(): undefined { return undefined; }
	openTrackedSessionDatabases() { return { sources: [], otherChatDatabases: [], workingDirectories: undefined, folderScope: undefined, dispose: () => { } }; }
	onFileEditsDiscarded(): void { }
	onFileEditsAccepted(): void { }
	ensureChatChangesSummary(): void { }
	refreshChatChangesSummary(): void { }
}

class CapturingTelemetryService extends PlatformCapturingTelemetryService<ITelemetryData | undefined> {
	constructor() {
		super({ captureErrors: true });
	}
}

/**
 * Integration tests covering the {@link AgentHostTurnTracker} as it is
 * driven through {@link AgentSideEffects}. These tests intentionally
 * exercise the full wiring (turn-started routing, progress dispatch,
 * turn-complete/cancel/error paths) so that we cover both the tracker
 * and its integration with the side-effect dispatch in one place.
 */
suite('AgentSideEffects — turn tracker telemetry', () => {

	const disposables = new DisposableStore();
	let stateManager: AgentHostStateManager;
	let agent: MockAgent;
	let sideEffects: AgentSideEffects;
	let telemetry: CapturingTelemetryService;
	let logService: NullLogService;
	let turnTracker: AgentHostTurnTracker;
	let chatContributions: AgentHostChatContributions;

	const sessionUri = AgentSession.uri('mock', 'session-1');
	const sessionKey = sessionUri.toString();
	const defaultChatUri = buildDefaultChatUri(sessionUri);

	function setupSession(ready = true, workingDirectories?: string[], isEphemeral = false, resource = sessionKey): void {
		stateManager.createSession({
			resource,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			...(workingDirectories ? { workingDirectories } : {}),
			...(isEphemeral ? { _meta: withEphemeralSessionMeta(undefined, true) } : {}),
			defaultChat: buildDefaultChatUri(resource),
		});
		if (ready) {
			stateManager.dispatchServerAction(resource, { type: ActionType.SessionReady });
		}
	}

	function setSessionConfig(values: { autoApprove?: string; mode?: SessionMode }): void {
		// Establish config on the authoritative session state via the state
		// manager API. Mutating the object returned by `getSessionState` would
		// strand the change on a detached composite copy (session merged with
		// its default chat). `agentService` registers the schema at session
		// creation time; tests bypass that wiring with this direct set.
		stateManager.setSessionConfig(sessionKey, {
			schema: {
				type: 'object',
				properties: {
					[SessionConfigKey.AutoApprove]: { type: 'string', title: 'Approvals', enum: ['default', 'autoApprove', 'autopilot'], default: 'default' },
					[SessionConfigKey.Mode]: { type: 'string', title: 'Mode', enum: ['interactive', 'plan', 'autopilot'], default: 'interactive' },
				},
			},
			values: {
				...(values.autoApprove === undefined ? {} : { [SessionConfigKey.AutoApprove]: values.autoApprove }),
				...(values.mode === undefined ? {} : { [SessionConfigKey.Mode]: values.mode }),
			},
		});
	}

	function startTurn(turnId: string, text = 'hello', model?: string | ModelSelection, chatUri = defaultChatUri, clientContext?: IAgentHostClientTelemetryContext): void {
		const action: ChatAction = {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: '2025-01-01T00:00:00.000Z',
			message: { text, origin: { kind: MessageKind.User }, model: typeof model === 'string' ? { id: model } : model },
		};
		// Dispatch into the state manager so `getActiveTurnId` returns the
		// active turn (the progress-listener path relies on this) and then
		// invoke `handleAction` so the side-effect (which calls
		// `agent.sendMessage` and `turnTracker.turnStarted`) runs.
		stateManager.dispatchClientAction(chatUri, action, { clientId: 'test', clientSeq: 1 });
		sideEffects.handleAction(chatUri, action, 'test', clientContext);
	}

	function applyClientAction(action: ChatAction, chatUri = defaultChatUri, clientSeq = 2): void {
		stateManager.dispatchClientAction(chatUri, action, { clientId: 'test', clientSeq });
		sideEffects.handleAction(chatUri, action, 'test');
	}

	/**
	 * Starts a turn the way the host does for its own messages (Agent Merge
	 * prompts): a server action, with no initiating client.
	 */
	function startHostTurn(turnId: string, message: Message, chatUri = defaultChatUri): void {
		const action: ChatAction = { type: ActionType.ChatTurnStarted, turnId, startedAt: '2025-01-01T00:00:00.000Z', message };
		stateManager.dispatchServerAction(chatUri, action);
		sideEffects.handleAction(chatUri, action);
	}

	function fire(action: ChatAction, chatUri = defaultChatUri): void {
		agent.fireProgress({ kind: 'action', resource: URI.parse(chatUri), action });
	}

	function fireModelCallCompleted(turnId: string, modelCallId: string, chatUri = defaultChatUri): void {
		agent.fireProgress({ kind: 'model_call_completed', resource: URI.parse(chatUri), turnId, modelCallId });
	}

	function fireModelCallFinished(turnId: string, modelCallId: string, dispatchDurationMs: number, outcome: AgentModelCallFinishedOutcome, containsBuiltInFileEditRequest?: boolean, parentToolCallId?: string): void {
		agent.fireProgress({
			kind: 'model_call_finished',
			resource: URI.parse(defaultChatUri),
			turnId,
			modelCallId,
			dispatchDurationMs,
			outcome,
			containsBuiltInFileEditRequest,
			editClassifierVersion: 1,
			parentToolCallId,
		});
	}

	function completedEvents(): { eventName: string; data: unknown }[] {
		return telemetry.events.filter(e => e.eventName === 'agentHost.turnCompleted');
	}

	function sentEvents() {
		return telemetry.events.filter(event => event.eventName === 'agentHost.userMessageSent');
	}

	function capturedModel(data: Record<string, unknown>): { trusted: boolean; value: unknown } {
		const model = data.model;
		return model instanceof TelemetryTrustedValue ? { trusted: true, value: model.value } : { trusted: false, value: model };
	}

	function failedEvents(): { eventName: string; data: unknown }[] {
		return telemetry.events.filter(e => e.eventName === 'agentHost.turnFailed');
	}

	setup(() => {
		agent = new MockAgent();
		disposables.add(toDisposable(() => agent.dispose()));
		stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const agentList = observableValue<readonly IAgent[]>('agents', [agent]);
		telemetry = new CapturingTelemetryService();

		logService = new NullLogService();
		const configService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const telemetryService = disposables.add(new AgentHostTelemetryService(telemetry));
		const sessionDataService = createNullSessionDataService();
		const customizationEnablementService: IAgentHostCustomizationEnablementService = {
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
		const worktreeIsolation = createNoopWorktreeIsolation();
		const authenticationService = disposables.add(new AgentHostAuthenticationService(logService));
		const sessionStateStore = createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), sessionDataService);
		const worktreeCleanup = createTestWorktreeCleanupService(disposables, worktreeIsolation);
		const services = new ServiceCollection(
			[IAgentHostAuthenticationService, authenticationService],
			[ILogService, logService],
			[IFolderIsolationService, { _serviceBrand: undefined, request: () => { }, onTurnEnd: () => { }, isMoving: () => false, isRequested: () => false } satisfies IFolderIsolationService],
			[IAgentConfigurationService, configService],
			[IAgentHostChangesetService, new FakeChangesetService()],
			[IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE],
			[IAgentHostGitStateService, createNoopGitStateService()],
			[IAgentHostGitService, createNoopGitService()],
			[IAgentHostStateManager, stateManager],
			[IAgentSessionRegistry, disposables.add(new AgentSessionRegistry(disposables.add(new AgentHostDatabase(':memory:'))))],
			[IFileService, disposables.add(new FileService(logService))],
			[ITelemetryService, telemetryService],
			[IAgentHostTerminalManager, disposables.add(new TestAgentHostTerminalManager())],
			[ISessionDataService, sessionDataService],
			[IAgentHostSessionStateStore, sessionStateStore],
			[IAgentHostManagedSettingsService, disposables.add(new AgentHostManagedSettingsService())],
			[IAgentHostWorktreeIsolation, worktreeIsolation],
			[IAgentHostWorktreeCleanupService, worktreeCleanup],
			[IAdditionalWorktreeLifecycleService, new AdditionalWorktreeLifecycleService(sessionStateStore, worktreeCleanup)],
			[IAgentHostClientConnectionService, disposables.add(new AgentHostClientConnectionService())],
			[IAgentHostPeerChatPersistenceService, {
				...createLegacyChatMetadataPersistence(sessionDataService),
				_serviceBrand: undefined,
				setRead: async () => { },
				setArchived: async () => { },
			}],
			[ISessionWorkspaceConversionService, {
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
			} satisfies ISessionWorkspaceConversionService],
			[IAgentHostScheduledChatMoves, { _serviceBrand: undefined, schedule: () => { }, turnEnded: () => { } } satisfies IAgentHostScheduledChatMoves],
			[IAgentHostResumeAfterRestart, { _serviceBrand: undefined, recordWorkingChats: () => { }, willResumeWorkingChats: () => false } satisfies IAgentHostResumeAfterRestart],
			[IAgentHostArchivedChatWorkspaceService, { _serviceBrand: undefined, setChatWorkspaceAttached: async () => { } } satisfies IAgentHostArchivedChatWorkspaceService],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		chatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		services.set(IAgentHostChatContributions, chatContributions);
		services.set(IAgentHostArtifactEventService, disposables.add(new AgentHostArtifactEventService()));
		services.set(IAgentHostPullRequestAutopilotService, nullPullRequestAutopilotService);
		services.set(IAgentHostArtifactIntegrationDirectory, disposables.add(new AgentHostArtifactIntegrationDirectory(disposables.add(new ArtifactIntegrationRegistry()))));
		services.set(IAgentHostSessionPromptService, {
			_serviceBrand: undefined,
			startSessionPrompt: async () => URI.parse('agent-host-session://comparison-judge'),
		});
		services.set(IAgentHostTurnService, new AgentHostTurnService(stateManager, chatContributions, instantiationService, createTestChatOwnershipService(stateManager)));
		services.set(IAgentHostSessionTitleController, disposables.add(new AgentHostSessionTitleController(stateManager, { sessionDataService }, logService, createTestChatOwnershipService(stateManager))));
		const providerService = createTestAgentHostProviderService(() => agent);
		services.set(IAgentHostProviderService, providerService);
		const chatOwnership = createTestChatOwnershipService(stateManager);
		services.set(IAgentHostChatOwnershipService, chatOwnership);
		services.set(IAgentHostChatInputService, disposables.add(new AgentHostChatInputService(stateManager, providerService, disposables.add(new AgentHostSubscriptionService(chatOwnership)), chatOwnership, authenticationService, sessionStateStore)));
		const telemetryReporter = new AgentHostTelemetryReporter(telemetryService);
		services.set(IAgentHostTelemetryReporter, telemetryReporter);
		turnTracker = disposables.add(instantiationService.createInstance(AgentHostTurnTracker));
		services.set(IAgentHostTurnTracker, turnTracker);
		services.set(IAgentHostToolCallTracker, disposables.add(instantiationService.createInstance(AgentHostToolCallTracker)));
		const localTurns = new AgentHostLocalTurns(createTestChatRows(sessionDataService, disposables), logService);
		services.set(IAgentHostLocalTurns, localTurns);
		const localCommands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
		services.set(IAgentHostLocalCommands, localCommands);
		services.set(IAgentServiceNextActionPrediction, nullNextActionPrediction);
		disposables.add(registerBuiltInChatContributions(chatContributions));
		sideEffects = disposables.add(instantiationService.createInstance(AgentSideEffects, stateManager, customizationEnablementService, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService,
			localTurns,
		}));
		// Wire the agent's progress signals through side-effects (this is how
		// progress actions reach the state manager in production).
		disposables.add(sideEffects.registerProgressListener(agent));
	});

	teardown(() => {
		disposables.clear();
		sinon.restore();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const provider of ['copilotcli', 'copilot', 'claude', 'codex', 'custom-provider']) {
		for (const scheme of [provider, 'ahp-session']) {
			test(`turn and tool telemetry preserves ${provider} for ${scheme} sessions`, () => {
				sinon.stub(agent, 'id').value(provider);
				const resource = AgentSession.uri(scheme, 'provider-telemetry');
				const root = buildDefaultChatUri(resource);
				const peer = buildChatUri(resource, 'peer');
				const subagent = buildSubagentChatUri(resource, 'subagent');
				stateManager.createSession({
					resource: resource.toString(), provider, title: 'Test', status: SessionStatus.Idle,
					createdAt: '2025-01-01T00:00:00.000Z', modifiedAt: '2025-01-01T00:00:00.000Z',
					defaultChat: buildDefaultChatUri(resource.toString()),
				});
				stateManager.dispatchServerAction(resource.toString(), { type: ActionType.SessionReady });
				stateManager.addChat(resource.toString(), peer, creationTimeChatStorageResource(resource.toString(), peer, buildDefaultChatUri(resource.toString())));
				stateManager.addChat(resource.toString(), subagent, creationTimeChatStorageResource(resource.toString(), subagent, buildDefaultChatUri(resource.toString())));

				startTurn('success', 'hello', undefined, root);
				fire(chatToolCallStart('success', 'tool', 'bash', 'bash'), root);
				fire(chatToolCallReady('success', 'tool', 'run'), root);
				fire(chatToolCallComplete('success', 'tool', { success: true, pastTenseMessage: 'ran' }), root);
				fire(chatTurnComplete('success', 1), root);
				startTurn('failure', 'hello', undefined, peer);
				fire({ type: ActionType.ChatError, turnId: 'failure', duration: 1, part: createErrorResponsePart({ errorType: 'test', message: 'failed' }) }, peer);
				startTurn('cancelled', 'hello', undefined, subagent);
				fire({ type: ActionType.ChatTurnCancelled, turnId: 'cancelled', duration: 1 }, subagent);

				const providerEvents = telemetry.events.filter(event => event.data?.provider !== undefined);
				assert.deepStrictEqual({
					providers: [...new Set(providerEvents.map(event => event.data?.provider))],
					completions: completedEvents().map(event => {
						const data = event.data as Record<string, unknown>;
						return { provider: data.provider, result: data.result };
					}),
					failures: failedEvents().length,
					tools: providerEvents.filter(event => event.eventName === 'languageModelToolInvoked' || event.eventName === 'agentHost.toolInvoked').map(event => event.eventName).sort(),
				}, {
					providers: [provider],
					completions: [{ provider, result: 'success' }, { provider, result: 'error' }, { provider, result: 'cancelled' }],
					failures: 1,
					tools: ['agentHost.toolInvoked', 'languageModelToolInvoked'],
				});
			});
		}
	}

	test('keeps admission context independent across concurrent chats and sessions', async () => {
		sinon.stub(agent, 'id').value('codex');
		setupSession();
		const peerChat = buildChatUri(sessionUri, 'peer');
		stateManager.addChat(sessionKey, peerChat, creationTimeChatStorageResource(sessionKey, peerChat, buildDefaultChatUri(sessionKey)));
		const secondSession = AgentSession.uri('codex', 'session-2');
		const secondChat = buildDefaultChatUri(secondSession);
		stateManager.createSession({ resource: secondSession.toString(), provider: 'codex', title: 'Test', status: SessionStatus.Idle, createdAt: '2025-01-01T00:00:00.000Z', modifiedAt: '2025-01-01T00:00:00.000Z', defaultChat: buildDefaultChatUri(secondSession.toString()) });
		stateManager.dispatchServerAction(secondSession.toString(), { type: ActionType.SessionReady });
		const account: ICodexAccountState = { usageSource: 'openai', status: 'signedIn', authType: 'chatgpt', planType: 'plus' };
		const rateLimit = { usedPercent: 42.4, windowDurationMins: 10080 };
		let currentAccount = account;
		let captures = 0;
		agent.captureTurnTelemetryContext = () => {
			captures++;
			return { codex: getCodexAccountTelemetryContext(currentAccount, rateLimit, Date.now()) };
		};
		const sends = sinon.spy(agent.chats, 'sendMessage');
		const allSent = new DeferredPromise<void>();
		const chats = agent.chats;
		const spiedSend = chats.sendMessage;
		chats.sendMessage = (...args: Parameters<typeof spiedSend>) => {
			const result = spiedSend(...args);
			if (sends.callCount === 3) {
				allSent.complete();
			}
			return result;
		};
		startTurn('shared-turn');
		currentAccount = { ...account, planType: 'free' };
		rateLimit.usedPercent = 68;
		startTurn('shared-turn', 'hello', undefined, peerChat);
		currentAccount = { usageSource: 'openai', status: 'signedOut' };
		startTurn('shared-turn', 'hello', undefined, secondChat);
		currentAccount = { ...account, planType: 'pro' };
		rateLimit.usedPercent = 100;
		// Each send follows its chat's own asynchronous preparation.
		await allSent.p;
		turnTracker.updateModel(defaultChatUri, 'shared-turn', 'changed-model', 'trusted');
		for (const chat of [secondChat, defaultChatUri, peerChat]) {
			fire(chatTurnComplete('shared-turn', 1), chat);
		}
		const expected = [
			{ chatgptAccountState: 'signedIn', chatgptPlanTier: 'plus', chatgptWeeklyQuotaState: 'available', chatgptWeeklyUsedPercentBucket: 40, chatgptFiveHourQuotaState: 'missing' },
			{ chatgptAccountState: 'signedIn', chatgptPlanTier: 'free', chatgptWeeklyQuotaState: 'available', chatgptWeeklyUsedPercentBucket: 60, chatgptFiveHourQuotaState: 'missing' },
			{ chatgptAccountState: 'signedOut', chatgptWeeklyQuotaState: 'unavailable', chatgptFiveHourQuotaState: 'unavailable' },
		];
		const sent = [defaultChatUri, peerChat, secondChat].map(chat => {
			const context = sends.getCalls().find(call => call.args[0].toString() === chat)?.args[7];
			return context && !URI.isUri(context) ? context.turnTelemetryContext?.codex : undefined;
		});
		assert.deepStrictEqual({
			captures, sent,
			frozen: sent.map(context => Object.isFrozen(context)),
			completed: completedEvents().map(event => Object.fromEntries(Object.entries(event.data as object).filter(([key]) => key.startsWith('chatgpt')))),
			model: capturedModel(completedEvents()[1].data as Record<string, unknown>),
			remaining: turnTracker.getProviderTelemetryContext(defaultChatUri, 'shared-turn'),
		}, { captures: 3, sent: expected, frozen: [true, true, true], completed: [expected[2], expected[0], expected[1]], model: { trusted: true, value: 'changed-model' }, remaining: undefined });
	});

	test('snapshots provider values instead of retaining a mutable provider object', () => {
		sinon.stub(agent, 'id').value('codex');
		setupSession();
		const codex = { ...getCodexAccountTelemetryContext({ usageSource: 'openai', status: 'signedIn', authType: 'chatgpt', planType: 'plus' }, undefined, undefined) };
		agent.captureTurnTelemetryContext = () => ({ codex });
		startTurn('turn');
		codex.chatgptPlanTier = 'pro';
		codex.chatgptWeeklyQuotaState = 'available';
		codex.chatgptWeeklyUsedPercentBucket = 100;
		codex.chatgptFiveHourQuotaState = 'available';
		codex.chatgptFiveHourUsedPercentBucket = 100;
		fire(chatTurnComplete('turn', 1));
		assert.deepStrictEqual(completedEvents().map(event => Object.fromEntries(Object.entries(event.data as object).filter(([key]) => key.startsWith('chatgpt')))), [
			{ chatgptAccountState: 'signedIn', chatgptPlanTier: 'plus', chatgptWeeklyQuotaState: 'missing', chatgptFiveHourQuotaState: 'missing' },
		]);
	});

	test('keeps completion context off companion events', () => {
		sinon.stub(agent, 'id').value('codex');
		setupSession();
		const snapshot = getCodexAccountTelemetryContext({ usageSource: 'openai', status: 'signedOut' }, undefined, undefined);
		agent.captureTurnTelemetryContext = () => ({ codex: snapshot });
		Object.assign(agent, { getTurnTokenUsage: (): IAgentTurnTokenUsage => ({ summaries: [] }) });
		startTurn('turn');
		fire({ type: ActionType.ChatError, turnId: 'turn', duration: 1, part: createErrorResponsePart({ errorType: 'test', message: 'Test failure' }) });
		assert.deepStrictEqual(telemetry.events.map(event => ({
			name: event.eventName,
			context: Object.fromEntries(Object.entries(event.data as object).filter(([key]) => key.startsWith('chatgpt'))),
		})), [
			{ name: 'agentHost.userMessageSent', context: {} },
			{ name: 'agentHost.turnCompleted', context: snapshot },
			{ name: 'agentHost.turnFailed', context: {} },
			{ name: 'agentHost.requestTokenUsage', context: {} },
		]);
	});

	for (const provider of ['copilot', 'claude']) {
		test(`does not capture or emit Codex context for ${provider}`, () => {
			sinon.stub(agent, 'id').value(provider);
			setupSession();
			const capture = sinon.spy(() => ({ codex: getCodexAccountTelemetryContext(undefined, undefined, undefined) }));
			agent.captureTurnTelemetryContext = capture;
			startTurn('turn');
			fire(chatTurnComplete('turn', 1));
			assert.deepStrictEqual({
				captureCalls: capture.callCount,
				fields: telemetry.events.flatMap(event => Object.keys(event.data as object).filter(key => key.startsWith('chatgpt'))),
			}, { captureCalls: 0, fields: [] });
		});
	}

	test('records an admitted send before its outcome and does not recount terminal actions', () => {
		setupSession();
		startTurn('turn-1');
		const beforeCompletion = {
			sends: sentEvents().map(event => ({
				turnId: event.data?.turnId,
				chatSessionId: event.data?.chatSessionId,
				messageActorKind: event.data?.messageActorKind,
			})),
			completions: completedEvents().length,
		};

		fire(chatTurnComplete('turn-1', 1000));
		fire(chatTurnComplete('turn-1', 1000));

		assert.deepStrictEqual({ beforeCompletion, sendsAfterCompletion: sentEvents().length }, {
			beforeCompletion: {
				sends: [{ turnId: 'turn-1', chatSessionId: getTelemetryChatSessionId(defaultChatUri), messageActorKind: 'user' }],
				completions: 0,
			},
			sendsAfterCompletion: 1,
		});
	});

	test('does not record rejected or locally handled requests as admitted sends', () => {
		setupSession();
		startTurn('local-command', '/rename Renamed');
		stateManager.dispatchServerAction(sessionKey, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		startTurn('rejected');

		assert.deepStrictEqual({
			sends: sentEvents(),
			completions: completedEvents(),
			providerSends: agent.sendMessageCalls,
		}, { sends: [], completions: [], providerSends: [] });
	});

	test('records queued messages only on drain and excludes removed messages and steering', () => {
		setupSession();
		startTurn('active');
		for (const id of ['removed', 'drained']) {
			const action: ChatAction = {
				type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id,
				message: { text: id, origin: { kind: MessageKind.User } },
			};
			stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 2 });
			sideEffects.handleAction(defaultChatUri, action);
		}
		const remove: ChatAction = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Queued, id: 'removed' };
		stateManager.dispatchClientAction(defaultChatUri, remove, { clientId: 'test', clientSeq: 3 });
		sideEffects.handleAction(defaultChatUri, remove);
		const steering: ChatAction = {
			type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Steering, id: 'steering',
			message: { text: 'steer', origin: { kind: MessageKind.User } },
		};
		stateManager.dispatchClientAction(defaultChatUri, steering, { clientId: 'test', clientSeq: 4 });
		sideEffects.handleAction(defaultChatUri, steering);
		const sendsBeforeDrain = sentEvents().map(event => event.data?.turnId);
		const removeSteering: ChatAction = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: 'steering' };
		stateManager.dispatchClientAction(defaultChatUri, removeSteering, { clientId: 'test', clientSeq: 5 });
		sideEffects.handleAction(defaultChatUri, removeSteering);
		fire(chatTurnComplete('active', 1000));
		const drainedTurnId = stateManager.getActiveTurnId(defaultChatUri);
		assert.ok(drainedTurnId);

		assert.deepStrictEqual({
			sendsBeforeDrain,
			sendsAfterDrain: sentEvents().map(event => ({
				turnId: event.data?.turnId,
				source: event.data?.source,
				messageActorKind: event.data?.messageActorKind,
			})),
		}, {
			sendsBeforeDrain: ['active'],
			sendsAfterDrain: [
				{ turnId: 'active', source: 'direct', messageActorKind: 'user' },
				{ turnId: drainedTurnId, source: 'queued', messageActorKind: 'user' },
			],
		});
	});

	test('does not record resuming the same failed turn as a new send', () => {
		setupSession();
		startTurn('resumed');
		const previousRecorder = turnTracker.createProviderStageRecorder(defaultChatUri, 'resumed');
		fire({ type: ActionType.ChatError, turnId: 'resumed', duration: 100, part: createErrorResponsePart({ errorType: 'requestFailed', message: 'failed' }, true) });
		const turn = stateManager.getChatState(defaultChatUri)?.turns.at(-1);
		assert.ok(turn);
		const action: ChatAction = { type: ActionType.ChatTurnResume, turnId: turn.id };
		stateManager.dispatchServerAction(defaultChatUri, action);
		agent.chats.resumeTurn = async (_chat, _turnId, context) => {
			if (!URI.isUri(context)) {
				const operation = context.sendStageRecorder?.startOperation?.('permission');
				operation?.start();
				operation?.end(false);
				context.sendStageRecorder?.markMilestone?.('sdkSend');
			}
			previousRecorder.markMilestone?.('sdkText');
		};
		sideEffects.handleAction(defaultChatUri, action, 'test', AgentHostClientType.EditorWindow, turn);
		fire(chatTurnComplete(turn.id, 1000));

		assert.deepStrictEqual({
			sends: sentEvents().map(event => event.data?.turnId),
			completions: completedEvents().length,
			timings: telemetry.events.filter(event => event.eventName === 'agentHost.providerTiming').map(event => ({
				group: event.data?.group, result: event.data?.result,
				permissionCount: event.data?.['permission.count'], staleText: event.data?.['milestone.sdkText'],
			})),
		}, {
			sends: ['resumed'], completions: 2,
			timings: [
				{ group: 'permissions', result: 'success', permissionCount: 1, staleText: undefined },
				{ group: 'milestones', result: 'success', permissionCount: undefined, staleText: undefined },
			],
		});
	});

	test('does not record provider-promoted turns as admitted sends', () => {
		setupSession();
		fire({
			type: ActionType.ChatTurnStarted, turnId: 'provider-turn', startedAt: '2025-01-01T00:00:00.000Z',
			message: { text: 'provider continuation', origin: { kind: MessageKind.SystemNotification } },
		});
		fire(chatTurnComplete('provider-turn', 1000));

		assert.deepStrictEqual({ sends: sentEvents(), completions: completedEvents().length }, { sends: [], completions: 1 });
	});

	test('reports the chat\'s own approvals and mode', () => {
		setupSession(true, undefined, true);
		stateManager.setSessionConfig(sessionKey, { schema: platformSessionSchema.toProtocol(), values: { autoApprove: 'default', mode: 'interactive' } });
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatConfigChanged, config: { autoApprove: 'autoApprove', mode: 'plan' } });
		startTurn('turn-1', 'hello');
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({ permissionLevel: data.permissionLevel, interactionMode: data.interactionMode }, { permissionLevel: 'autoApprove', interactionMode: 'plan' });
	});

	test('emits turnCompleted with timing and turn-start context on success', () => {
		setupSession(true, undefined, true);
		agent.setModels([{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false }]);
		setSessionConfig({ autoApprove: 'autopilot', mode: 'interactive' });
		startTurn('turn-1', 'hello', 'gpt-5.5');

		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'p1', content: 'hi' } });
		fire(chatTurnComplete('turn-1', 1000));

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		const data = events[0].data as Record<string, unknown>;
		assert.strictEqual(data.provider, 'mock');
		assert.strictEqual(data.agentSessionId, 'session-1');
		assert.strictEqual(data.chatSessionId, getTelemetryChatSessionId(defaultChatUri));
		assert.strictEqual(data.turnId, 'turn-1');
		assert.strictEqual(data.parentTurnId, undefined);
		assert.strictEqual(data.result, 'success');
		assert.deepStrictEqual(capturedModel(data), { trusted: true, value: 'gpt-5.5' });
		assert.strictEqual(data.modelSelectionKind, 'explicit');
		assert.strictEqual(data.permissionLevel, 'autopilot');
		assert.strictEqual(data.isSubagentSession, false);
		assert.strictEqual(data.isBYOK, false);
		assert.strictEqual(data.interactionMode, 'interactive');
		assert.strictEqual(data.messageOriginKind, 'inline');
		assert.strictEqual(typeof data.totalTime, 'number');
		assert.strictEqual(typeof data.timeToFirstProgress, 'number');
		assert.strictEqual(data.isMultiRoot, false);
		assert.strictEqual(data.folderCount, 0);
		assert.strictEqual((telemetry.events.find(event => event.eventName === 'agentHost.userMessageSent')?.data as Record<string, unknown>).messageOriginKind, 'inline');
	});

	test('logs and reports root-turn ordinals and process age captured at start, not completion', async () => {
		const info = sinon.spy(logService, 'info');
		setupSession();
		startTurn('first');
		await timeout(20);
		const completionProcessAgeMs = Math.round(process.uptime() * 1000);
		fire(chatTurnComplete('first', 1));
		startTurn('later');
		fire(chatTurnComplete('later', 1));
		const records = info.getCalls()
			.map(call => call.args[0])
			.filter((message): message is string => typeof message === 'string' && message.startsWith('[AgentHostTurnTiming] '))
			.map(message => JSON.parse(message.substring('[AgentHostTurnTiming] '.length)) as { turnId: string; hostRootTurnOrdinal: number; hostProcessAgeMs: number; titleGenerationStrategy?: string })
			.filter(record => record.titleGenerationStrategy === undefined);
		assert.deepStrictEqual(records.map(record => ({
			turn: record.turnId, ordinal: record.hostRootTurnOrdinal,
			hasProcessAge: Number.isFinite(record.hostProcessAgeMs) && record.hostProcessAgeMs >= 0,
		})), [
			{ turn: 'first', ordinal: 1, hasProcessAge: true },
			{ turn: 'later', ordinal: 2, hasProcessAge: true },
		]);
		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as { turnId: string; hostRootTurnOrdinal?: number; hostProcessAgeMs?: number };
			return { turnId: data.turnId, hostRootTurnOrdinal: data.hostRootTurnOrdinal, hostProcessAgeMs: data.hostProcessAgeMs };
		}), records.map(({ turnId, hostRootTurnOrdinal, hostProcessAgeMs }) => ({ turnId, hostRootTurnOrdinal, hostProcessAgeMs })));
		assert.ok(records[0].hostProcessAgeMs < completionProcessAgeMs);
	});

	test('attributes turn telemetry to the owner recorded at turn start, not the session named by the chat URI', () => {
		const owner = AgentSession.uri('mock', 'recorded-owner').toString();
		const chat = buildChatUri(sessionKey, 'moved');
		turnTracker.turnStarted(agent, chat, owner, 'turn', undefined, undefined, 'default', undefined, undefined);
		turnTracker.turnCompleted(chat, 'turn', 'success');

		assert.deepStrictEqual(completedEvents().map(event => (event.data as { agentSessionId: string }).agentSessionId), ['recorded-owner']);
	});

	test('classifies a turn as root only when it has no parent ids and no subagent kind', () => {
		const session = sessionUri.toString();
		turnTracker.turnStarted(agent, defaultChatUri, session, 'plain', undefined, undefined, 'default', undefined, undefined);
		turnTracker.turnStarted(agent, buildChatUri(sessionKey, 'a'), session, 'kind-only', undefined, undefined, 'default', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'task');
		for (const turn of ['plain', 'kind-only']) {
			turnTracker.turnCompleted(turn === 'plain' ? defaultChatUri : buildChatUri(sessionKey, 'a'), turn, 'success');
		}
		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as { turnId: string; hostRootTurnOrdinal?: number };
			return { turnId: data.turnId, rooted: data.hostRootTurnOrdinal !== undefined };
		}), [{ turnId: 'plain', rooted: true }, { turnId: 'kind-only', rooted: false }]);
	});

	test('enriches the local root timing marker with the captured strategy without resampling start fields', () => {
		const info = sinon.spy(logService, 'info');
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'turn', undefined, undefined, 'default', undefined, undefined);
		turnTracker.setTitleGenerationStrategy(defaultChatUri, 'turn', 'deferred');
		turnTracker.setTitleGenerationStrategy(defaultChatUri, 'turn', 'utility');
		turnTracker.turnCompleted(defaultChatUri, 'turn', 'success');

		const records = info.getCalls()
			.map(call => call.args[0])
			.filter((message): message is string => typeof message === 'string' && message.startsWith('[AgentHostTurnTiming] '))
			.map(message => JSON.parse(message.substring('[AgentHostTurnTiming] '.length)) as Record<string, unknown>);
		assert.deepStrictEqual(records, [records[0], { ...records[0], titleGenerationStrategy: 'deferred' }]);
	});

	test('counts root starts across chats and clients without counting duplicate starts or child turns', () => {
		const childSession = buildSubagentSessionUri(sessionUri, 'legacy-child').toString();
		const turns = [
			{ chat: defaultChatUri, owner: sessionKey, turnId: 'first', client: 'window-one', ordinal: 1 },
			{ chat: defaultChatUri, owner: sessionKey, turnId: 'first', client: 'window-one', ordinal: 1 },
			{ chat: buildSubagentChatUri(sessionKey, 'tool'), owner: sessionKey, turnId: 'child-chat', client: 'window-one', ordinal: undefined, parentToolCallId: 'tool' },
			{ chat: childSession, owner: childSession, turnId: 'child-session', client: 'window-one', ordinal: undefined },
			{ chat: buildDefaultChatUri(childSession), owner: childSession, turnId: 'child-default', client: 'window-one', ordinal: undefined },
			{ chat: defaultChatUri, owner: sessionKey, turnId: 'parented', client: 'window-one', ordinal: undefined, parentTurnId: 'first' },
			{ chat: buildChatUri(sessionKey, 'peer'), owner: sessionKey, turnId: 'peer', client: 'window-two', ordinal: 2 },
			{ chat: buildDefaultChatUri(AgentSession.uri('mock', 'other')), owner: AgentSession.uri('mock', 'other').toString(), turnId: 'other-session', client: 'window-two', ordinal: 3 },
		];
		for (const turn of turns) {
			turnTracker.turnStarted(agent, turn.chat, turn.owner, turn.turnId, undefined, undefined, 'default', undefined, undefined, undefined, turn.client, turn.parentTurnId, turn.parentToolCallId);
			turnTracker.setTitleGenerationStrategy(turn.chat, turn.turnId, 'deferred');
		}
		for (const turn of turns) {
			turnTracker.turnCompleted(turn.chat, turn.turnId, 'success');
		}
		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as { turnId: string; hostRootTurnOrdinal?: number; hostProcessAgeMs?: number; titleGenerationStrategy?: string };
			return { turnId: data.turnId, ordinal: data.hostRootTurnOrdinal, hasProcessAge: data.hostProcessAgeMs !== undefined, strategy: data.titleGenerationStrategy };
		}), turns.slice(1).map(turn => ({
			turnId: turn.turnId, ordinal: turn.ordinal, hasProcessAge: turn.ordinal !== undefined, strategy: turn.ordinal !== undefined ? 'deferred' : undefined,
		})));
	});

	test('resumed root turns retain their first cohort and do not emit duplicate timing markers', async () => {
		const info = sinon.spy(logService, 'info');
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'resumed', undefined, undefined, 'default', undefined, undefined);
		turnTracker.setTitleGenerationStrategy(defaultChatUri, 'resumed', 'deferred');
		turnTracker.turnCompleted(defaultChatUri, 'resumed', 'error');
		await timeout(20);
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'resumed', undefined, undefined, 'default', undefined, undefined);
		turnTracker.setTitleGenerationStrategy(defaultChatUri, 'resumed', 'utility');
		turnTracker.turnCompleted(defaultChatUri, 'resumed', 'success');
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'later', undefined, undefined, 'default', undefined, undefined);
		turnTracker.turnCompleted(defaultChatUri, 'later', 'success');

		const markers = info.getCalls().map(call => call.args[0])
			.filter((message): message is string => typeof message === 'string' && message.startsWith('[AgentHostTurnTiming] '))
			.map(message => JSON.parse(message.substring('[AgentHostTurnTiming] '.length)) as { turnId: string; hostProcessAgeMs: number });
		assert.deepStrictEqual({
			markers: markers.map(marker => marker.turnId),
			completions: completedEvents().map(event => {
				const data = event.data as { turnId: string; hostRootTurnOrdinal: number; hostProcessAgeMs: number; titleGenerationStrategy?: string };
				return { turn: data.turnId, ordinal: data.hostRootTurnOrdinal, age: data.hostProcessAgeMs, strategy: data.titleGenerationStrategy };
			}),
		}, {
			markers: ['resumed', 'resumed', 'later'],
			completions: [
				{ turn: 'resumed', ordinal: 1, age: markers[0].hostProcessAgeMs, strategy: 'deferred' },
				{ turn: 'resumed', ordinal: 1, age: markers[0].hostProcessAgeMs, strategy: 'deferred' },
				{ turn: 'later', ordinal: 2, age: markers[2].hostProcessAgeMs, strategy: undefined },
			],
		});
	});

	for (const cleanup of ['session', 'truncation'] as const) {
		test(`clears completed root timing identities on ${cleanup}`, () => {
			for (const turn of ['removed', 'kept']) {
				turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), turn, undefined, undefined, 'default', undefined, undefined);
				turnTracker.turnCompleted(defaultChatUri, turn, 'error');
			}
			if (cleanup === 'session') {
				turnTracker.clearSession(defaultChatUri);
			} else {
				turnTracker.clearTurnsExcept(defaultChatUri, new Set(['kept']));
			}
			for (const turn of ['removed', 'kept']) {
				turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), turn, undefined, undefined, 'default', undefined, undefined);
				turnTracker.turnCompleted(defaultChatUri, turn, 'success');
			}
			assert.deepStrictEqual(completedEvents().map(event => (event.data as { hostRootTurnOrdinal: number }).hostRootTurnOrdinal),
				cleanup === 'session' ? [1, 2, 3, 4] : [1, 2, 3, 2]);
		});
	}

	test('attributes completed and failed turns to the initiating client identity', () => {
		setupSession();
		const clientContext: IAgentHostClientTelemetryContext = {
			clientType: AgentHostClientType.EditorWindow,
			connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			transportKind: AgentHostTransportKind.MessagePort,
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			machineId: 'client-machine-id',
			devDeviceId: 'client-dev-device-id',
		};
		startTurn('t-client', 'hello', undefined, defaultChatUri, clientContext);
		fire({ type: ActionType.ChatError, turnId: 't-client', duration: 100, part: createErrorResponsePart({ errorType: 'providerFailed', message: 'failed' }) });

		assert.deepStrictEqual([completedEvents()[0], failedEvents()[0]].map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				eventName: event.eventName,
				initiatorClientType: data.initiatorClientType,
				initiatorConnectionKind: data.initiatorConnectionKind,
				initiatorTransportKind: data.initiatorTransportKind,
				hostLaunchKind: data.hostLaunchKind,
				messageOriginKind: data.messageOriginKind,
				initiatorMachineId: data.initiatorMachineId,
				initiatorDevDeviceId: data.initiatorDevDeviceId,
			};
		}), [{
			eventName: 'agentHost.turnCompleted',
			initiatorClientType: 'editor_window',
			initiatorConnectionKind: 'remote_extension_host',
			initiatorTransportKind: 'message_port',
			hostLaunchKind: 'vscode_main_process',
			messageOriginKind: 'user',
			initiatorMachineId: 'client-machine-id',
			initiatorDevDeviceId: 'client-dev-device-id',
		}, {
			eventName: 'agentHost.turnFailed',
			initiatorClientType: 'editor_window',
			initiatorConnectionKind: 'remote_extension_host',
			initiatorTransportKind: 'message_port',
			hostLaunchKind: 'vscode_main_process',
			messageOriginKind: 'user',
			initiatorMachineId: 'client-machine-id',
			initiatorDevDeviceId: 'client-dev-device-id',
		}]);
	});

	test('reports the actor that started the turn, separating Agent Merge from user turns', () => {
		setupSession();
		startTurn('turn-user');
		fire(chatTurnComplete('turn-user', 1000));
		startHostTurn('turn-agent-merge', { text: 'fix the failed required checks', origin: { kind: MessageKind.SystemNotification }, _meta: toAgentMergeMessageMeta() });
		fire(chatTurnComplete('turn-agent-merge', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { turnId: data.turnId, messageOriginKind: data.messageOriginKind };
		}), [
			{ turnId: 'turn-user', messageOriginKind: 'user' },
			{ turnId: 'turn-agent-merge', messageOriginKind: 'agentMerge' },
		]);
	});

	test('counts unique completed model responses on the turn', () => {
		setupSession();
		startTurn('turn-model-calls');

		fireModelCallCompleted('turn-model-calls', 'call-1');
		fireModelCallCompleted('turn-model-calls', 'call-1');
		fireModelCallCompleted('turn-model-calls', 'call-2');
		fire(chatTurnComplete('turn-model-calls', 1000));

		assert.strictEqual((completedEvents()[0].data as Record<string, unknown>).modelCallCount, 2);
	});

	test('sums dispatched attempts through the first accepted edit request', () => {
		setupSession();
		startTurn('turn-first-edit');

		fireModelCallFinished('turn-first-edit', 'call-error', 120, 'error');
		fireModelCallFinished('turn-first-edit', 'call-rejected', 80, 'rejected');
		fireModelCallFinished('turn-first-edit', 'call-read', 200, 'success', false);
		fireModelCallFinished('turn-first-edit', 'call-edit', 300, 'success', true);
		fireModelCallFinished('turn-first-edit', 'call-after-edit', 500, 'success', false);
		fire(chatTurnComplete('turn-first-edit', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.timeToFirstEdit, 700);
		assert.strictEqual(data.modelCallCount, 0);
	});

	test('tracks provider-promoted steering turns without sending their messages again', async () => {
		setupSession();
		setSessionConfig({ autoApprove: 'autopilot', mode: 'interactive' });
		startTurn('turn-original');
		await new Promise(resolve => setTimeout(resolve, 0));
		fireModelCallFinished('turn-original', 'call-before-steering', 100, 'success', true);

		let previousTurnId = 'turn-original';
		for (const turnId of ['turn-steering-1', 'turn-steering-2']) {
			const id = `queued-${turnId}`;
			const message: Message = { text: 'edit the file', origin: { kind: MessageKind.User } };
			applyClientAction({
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering,
				id,
				message,
			});
			fire(chatTurnComplete(previousTurnId, 1000));
			fire({
				type: ActionType.ChatTurnStarted,
				turnId,
				startedAt: new Date().toISOString(),
				message,
				queuedMessageId: id,
			});
			fireModelCallFinished(turnId, `call-${turnId}`, 250, 'success', true);
			previousTurnId = turnId;
		}
		fire(chatTurnComplete(previousTurnId, 1000));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			sentPrompts: agent.sendMessageCalls.map(call => call.prompt),
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return {
					turnId: data.turnId,
					timeToFirstEdit: data.timeToFirstEdit,
					startedWithSteering: data.startedWithSteering,
					receivedSteering: data.receivedSteering,
					hostLaunchKind: data.hostLaunchKind,
					permissionLevel: data.permissionLevel,
					interactionMode: data.interactionMode,
					messageOriginKind: data.messageOriginKind,
				};
			}),
		}, {
			sentPrompts: ['hello'],
			completed: ['turn-original', 'turn-steering-1', 'turn-steering-2'].map(turnId => ({
				turnId,
				timeToFirstEdit: turnId === 'turn-original' ? 100 : 250,
				startedWithSteering: turnId !== 'turn-original',
				receivedSteering: turnId !== 'turn-steering-2',
				hostLaunchKind: undefined,
				permissionLevel: 'autopilot',
				interactionMode: 'interactive',
				messageOriginKind: 'user',
			})),
		});
	});

	for (const result of ['success', 'cancelled', 'error'] as const) {
		test(`preserves steering submission and first edit on ${result} even if steering is removed`, () => {
			setupSession();
			startTurn('turn-steered');
			fireModelCallFinished('turn-steered', 'edit', 150, 'success', true);
			applyClientAction({
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering,
				id: 'steer',
				message: { text: 'change direction', origin: { kind: MessageKind.User } },
			});
			stateManager.dispatchClientAction(defaultChatUri, {
				type: ActionType.ChatPendingMessageRemoved,
				kind: PendingMessageKind.Steering,
				id: 'steer',
			}, { clientId: 'test', clientSeq: 3 });
			if (result === 'error') {
				fire({ type: ActionType.ChatError, turnId: 'turn-steered', duration: 1000, part: createErrorResponsePart({ errorType: 'test', message: 'failed' }) });
			} else {
				fire({ type: result === 'success' ? ActionType.ChatTurnComplete : ActionType.ChatTurnCancelled, turnId: 'turn-steered', duration: 1000 });
			}
			startTurn('turn-next');
			fire(chatTurnComplete('turn-next', 1000));

			assert.deepStrictEqual(completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return {
					turnId: data.turnId,
					result: data.result,
					timeToFirstEdit: data.timeToFirstEdit,
					startedWithSteering: data.startedWithSteering,
					receivedSteering: data.receivedSteering,
				};
			}), [
				{ turnId: 'turn-steered', result, timeToFirstEdit: 150, startedWithSteering: false, receivedSteering: true },
				{ turnId: 'turn-next', result: 'success', timeToFirstEdit: undefined, startedWithSteering: false, receivedSteering: false },
			]);
		});
	}

	test('does not classify queued follow-ups as steering', () => {
		setupSession();
		startTurn('turn-original');
		const queued: ChatAction = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Queued,
			id: 'queued-follow-up',
			message: { text: 'follow up', origin: { kind: MessageKind.User } },
		};
		stateManager.dispatchClientAction(defaultChatUri, queued, { clientId: 'test', clientSeq: 2 });
		sideEffects.handleAction(defaultChatUri, queued);
		fire(chatTurnComplete('turn-original', 1000));
		const queuedTurnId = stateManager.getActiveTurnId(defaultChatUri);
		assert.ok(queuedTurnId);
		fireModelCallFinished(queuedTurnId, 'edit', 200, 'success', true);
		fire(chatTurnComplete(queuedTurnId, 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				timeToFirstEdit: data.timeToFirstEdit,
				startedWithSteering: data.startedWithSteering,
				receivedSteering: data.receivedSteering,
			};
		}), [
			{ timeToFirstEdit: undefined, startedWithSteering: false, receivedSteering: false },
			{ timeToFirstEdit: 200, startedWithSteering: false, receivedSteering: false },
		]);
	});

	test('ignores rejected steering actions and submissions made while idle', () => {
		setupSession();
		const action: ChatAction = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'steer-idle',
			message: { text: 'change direction', origin: { kind: MessageKind.User } },
		};
		applyClientAction(action, defaultChatUri, 1);
		startTurn('turn-after-idle');
		chatContributions.didDispatchAction({ channel: defaultChatUri, session: sessionKey, action, rejectionReason: 'rejected' });
		fire(chatTurnComplete('turn-after-idle', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			startedWithSteering: data.startedWithSteering,
			receivedSteering: data.receivedSteering,
		}, { startedWithSteering: false, receivedSteering: false });
	});

	test('attributes steering only to the targeted peer chat', () => {
		setupSession();
		const peerChatUri = buildChatUri(sessionUri, 'peer');
		stateManager.addChat(sessionKey, peerChatUri, creationTimeChatStorageResource(sessionKey, peerChatUri, buildDefaultChatUri(sessionKey)));
		startTurn('turn-default');
		startTurn('turn-peer', 'hello peer', undefined, peerChatUri);
		const action: ChatAction = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'steer-peer',
			message: { text: 'change direction', origin: { kind: MessageKind.User } },
		};
		applyClientAction(action, peerChatUri);
		fire(chatTurnComplete('turn-peer', 1000), peerChatUri);
		fire(chatTurnComplete('turn-default', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { turnId: data.turnId, startedWithSteering: data.startedWithSteering, receivedSteering: data.receivedSteering };
		}), [
			{ turnId: 'turn-peer', startedWithSteering: false, receivedSteering: true },
			{ turnId: 'turn-default', startedWithSteering: false, receivedSteering: false },
		]);
	});

	test('does not classify provider starts without a pending message as steering', () => {
		setupSession();
		fire({
			type: ActionType.ChatTurnStarted,
			turnId: 'turn-notification',
			startedAt: new Date().toISOString(),
			message: { text: 'background task done', origin: { kind: MessageKind.SystemNotification } },
		});
		fireModelCallFinished('turn-notification', 'edit', 300, 'success', true);
		fire(chatTurnComplete('turn-notification', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			timeToFirstEdit: data.timeToFirstEdit,
			startedWithSteering: data.startedWithSteering,
			receivedSteering: data.receivedSteering,
		}, { timeToFirstEdit: 300, startedWithSteering: false, receivedSteering: false });
	});

	test('deduplicates model-call attempts and leaves time to first edit absent when no edit is requested', () => {
		setupSession();
		startTurn('turn-no-edit');

		fireModelCallFinished('turn-no-edit', 'call-1', 100, 'cancelled');
		fireModelCallFinished('turn-no-edit', 'call-1', 100, 'cancelled');
		fireModelCallFinished('turn-no-edit', 'call-2', 200, 'success', false);
		fire(chatTurnComplete('turn-no-edit', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.timeToFirstEdit, undefined);
	});

	test('does not attribute a stale model-call attempt to the active turn', () => {
		setupSession();
		startTurn('turn-finished-old');
		fire(chatTurnComplete('turn-finished-old', 1000));
		startTurn('turn-finished-active');

		fireModelCallFinished('turn-finished-old', 'late-edit', 100, 'success', true);
		fire(chatTurnComplete('turn-finished-active', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { turnId: data.turnId, timeToFirstEdit: data.timeToFirstEdit };
		}), [
			{ turnId: 'turn-finished-old', timeToFirstEdit: undefined },
			{ turnId: 'turn-finished-active', timeToFirstEdit: undefined },
		]);
	});

	test('completion distinguishes actual steering delivery from submission intent', () => {
		setupSession();
		for (const delivery of ['steering', 'idle', 'queued', 'unknown'] as const) {
			startTurn(`original-${delivery}`);
			Object.assign(agent, {
				getTurnInteraction: (_chat: URI, turnId: string) => turnId === `turn-${delivery}` ? { sdkSessionId: 'sdk', interactionIds: [], interactionIdsTruncated: false, steeringDelivery: delivery } : undefined,
			});
			const message: Message = { text: 'follow-up', origin: { kind: MessageKind.User } };
			applyClientAction({
				type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Steering, id: `pending-${delivery}`,
				message,
			});
			fire(chatTurnComplete(`original-${delivery}`, 100));
			fire({
				type: ActionType.ChatTurnStarted, turnId: `turn-${delivery}`, startedAt: new Date().toISOString(),
				message, queuedMessageId: `pending-${delivery}`,
			});
			fire(chatTurnComplete(`turn-${delivery}`, 100));
		}
		assert.deepStrictEqual(completedEvents().filter(event => String((event.data as Record<string, unknown>).turnId).startsWith('turn-')).map(event => {
			const data = event.data as Record<string, unknown>;
			return [data.steeringDelivery, data.startedWithSteering, data.receivedSteering];
		}), [
			['steering', true, false], ['idle', false, false], ['queued', false, false], ['unknown', false, false],
		]);
	});

	test('a steering successor inherits a confirmed origin or starts a fresh occurrence on runtime delivery', () => {
		const session = AgentSession.uri('mock', generateUuid()).toString();
		const chat = buildDefaultChatUri(session);
		setupSession(true, undefined, false, session);
		for (const delivery of ['steering', 'idle', 'queued', 'unknown'] as const) {
			const first = generateUuid();
			const next = generateUuid();
			startHostTurn(first, { text: 'scheduled work', origin: { kind: MessageKind.Automation } }, chat);
			const message: Message = { text: 'follow-up', origin: { kind: MessageKind.User } };
			applyClientAction({ type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Steering, id: 'pending', message }, chat);
			fire(chatTurnComplete(first, 1), chat);
			Object.assign(agent, {
				getTurnInteraction: (_chat: URI, id: string) => id === next ? {
					sdkSessionId: 'sdk', interactionIds: [], interactionIdsTruncated: false, steeringDelivery: delivery,
					originalTurnId: delivery === 'steering' ? first : delivery === 'unknown' ? undefined : next,
				} : undefined
			});
			fire({ type: ActionType.ChatTurnStarted, turnId: next, startedAt: new Date().toISOString(), message, queuedMessageId: 'pending' }, chat);
			fire(chatTurnComplete(next, 1), chat);
			const row = telemetry.events.find(event => event.eventName === 'agentHost.turnCompleted' && event.data?.turnId === next)?.data;
			assert.ok(row);
			assert.deepStrictEqual([row.originatingTriggerId, row.originatingTriggerKind], delivery === 'steering'
				? [first, 'automation'] : delivery === 'unknown' ? [undefined, undefined] : [next, 'user']);
		}
	});

	test('request token availability is independent of success, failure, cancellation and missing snapshots', () => {
		setupSession();
		const observed: IAgentTurnTokenUsage = {
			summaries: [{
				model: 'gpt-5.5', usageScope: 'direct-model', usageStatus: 'partial',
				usageRecordCount: 1, inputKnownRecordCount: 1, outputKnownRecordCount: 0, cacheKnownRecordCount: 0,
				knownInputTokens: 0,
			}]
		};
		const reads: string[] = [];
		Object.assign(agent, {
			getTurnTokenUsage: (_chat: URI, turnId: string) => {
				reads.push(turnId);
				return turnId === 'missing' ? undefined : observed;
			}
		});

		for (const turnId of ['success', 'failure', 'cancel', 'missing']) {
			startTurn(turnId);
			if (turnId === 'failure') {
				fire({ type: ActionType.ChatError, turnId, duration: 1, part: createErrorResponsePart({ errorType: 'test', message: 'failed' }) });
			} else if (turnId === 'cancel') {
				fire({ type: ActionType.ChatTurnCancelled, turnId, duration: 1 });
			} else {
				fire(chatTurnComplete(turnId, 1));
			}
			fire(chatTurnComplete(turnId, 1));
		}
		assert.deepStrictEqual(reads, ['success', 'failure', 'cancel', 'missing']);
		assert.deepStrictEqual(telemetry.events.filter(e => e.eventName === 'agentHost.requestTokenUsage').map(e => {
			const data = e.data as Record<string, unknown>;
			assert.strictEqual(Object.hasOwn(data, 'knownOutputTokens'), false);
			assert.strictEqual(Object.hasOwn(data, 'completedModelCallCount'), false);
			return [data.requestId, data.result, data.usageStatus, data.usageRecordCount, data.knownInputTokens];
		}), [
			['success', 'success', 'partial', 1, 0],
			['failure', 'error', 'partial', 1, 0],
			['cancel', 'cancelled', 'partial', 1, 0],
			['missing', 'success', 'notReported', 0, undefined],
		]);
	});

	test('enriches completion with observed interactions and steering origin without changing execution identity', () => {
		setupSession();
		Object.assign(agent, {
			getTurnInteraction: () => ({
				sdkSessionId: 'sdk', originalTurnId: 'original', steeredFromTurn: 'previous',
				interactionIds: ['i1', 'i2'], interactionIdsTruncated: false,
			}),
		});
		startTurn('successor');
		fire(chatTurnComplete('successor', 100));
		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return [data.turnId, data.sdkSessionId, data.originalTurnId, data.steeredFromTurn, data.interactionIds, data.interactionIdsTruncated];
		}), [['successor', 'sdk', 'original', 'previous', '["i1","i2"]', false]]);
	});

	for (const result of ['success', 'error', 'cancelled'] as const) {
		test(`excludes token summary collection and reporting from ${result} completion timing`, () => {
			let elapsed = 100;
			sinon.stub(StopWatch.prototype, 'elapsed').callsFake(() => elapsed);
			const order: string[] = [];
			Object.assign(agent, {
				getTurnTokenUsage: (): IAgentTurnTokenUsage => {
					order.push('snapshot');
					elapsed += 5000;
					return {
						summaries: [{
							usageScope: 'direct-model', usageStatus: 'partial',
							usageRecordCount: 1, inputKnownRecordCount: 1, outputKnownRecordCount: 0, cacheKnownRecordCount: 0,
							knownInputTokens: 12,
						}]
					};
				}
			});
			telemetry.publicLog2 = (eventName, data) => {
				if (!eventName) {
					return;
				}
				if (eventName === 'agentHost.requestTokenUsage') {
					elapsed += 4000;
				}
				if (eventName === 'agentHost.turnCompleted' || eventName === 'agentHost.requestTokenUsage') {
					order.push(eventName);
				}
				telemetry.events.push({ eventName, data: data as ITelemetryData | undefined });
			};
			turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'slow-summary', undefined, undefined, 'default', undefined, undefined);
			const completed = turnTracker.turnCompleted(defaultChatUri, 'slow-summary', result);
			const summary = telemetry.events.find(event => event.eventName === 'agentHost.requestTokenUsage')?.data as Record<string, unknown>;
			assert.deepStrictEqual({
				completed,
				order,
				elapsed,
				completions: completedEvents().map(event => {
					const data = event.data as Record<string, unknown>;
					return { result: data.result, totalTime: data.totalTime };
				}),
				summary: { result: summary.result, knownInputTokens: summary.knownInputTokens },
			}, {
				completed: true,
				order: ['snapshot', 'agentHost.turnCompleted', 'agentHost.requestTokenUsage'],
				elapsed: 9100,
				completions: [{ result, totalTime: 100 }],
				summary: { result, knownInputTokens: 12 },
			});
		});

		test(`logs token summary reporting failures without interrupting ${result} completion`, () => {
			const errors: Array<string | Error> = [];
			Object.assign(logService, { error: (message: string | Error) => errors.push(message) });
			Object.assign(agent, { getTurnTokenUsage: (): IAgentTurnTokenUsage => ({ summaries: [] }) });
			telemetry.publicLog2 = (eventName, data) => {
				if (eventName === 'agentHost.requestTokenUsage') {
					throw new Error('summary reporting failed');
				}
				if (eventName) {
					telemetry.events.push({ eventName, data: data as ITelemetryData | undefined });
				}
			};
			turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'failed-summary', undefined, undefined, 'default', undefined, undefined);
			const completed = turnTracker.turnCompleted(defaultChatUri, 'failed-summary', result);
			const completedAgain = turnTracker.turnCompleted(defaultChatUri, 'failed-summary', result);
			assert.deepStrictEqual({
				completed,
				completedAgain,
				errors,
				results: completedEvents().map(event => (event.data as Record<string, unknown>).result),
			}, {
				completed: true,
				completedAgain: false,
				errors: ['[AgentHostTurnTracker] Failed to report provider token usage for provider=mock: summary reporting failed'],
				results: [result],
			});
		});
	}

	test('logs provider usage snapshot failures without changing terminal outcome or inventing counters', () => {
		setupSession();
		const errors: Array<string | Error> = [];
		Object.assign(logService, { error: (message: string | Error) => errors.push(message) });
		Object.assign(agent, { getTurnTokenUsage: () => { throw new Error('snapshot failed'); } });
		startTurn('failed-snapshot');
		fire(chatTurnComplete('failed-snapshot', 1));
		const event = telemetry.events.find(event => event.eventName === 'agentHost.requestTokenUsage')?.data as Record<string, unknown>;
		assert.deepStrictEqual({
			errors,
			result: event.result,
			usageStatus: event.usageStatus,
			hasInput: Object.hasOwn(event, 'knownInputTokens'),
			completedResult: (completedEvents()[0].data as Record<string, unknown>).result,
		}, {
			errors: ['[AgentHostTurnTracker] Failed to collect provider token usage for provider=mock: snapshot failed'],
			result: 'success',
			usageStatus: 'notReported',
			hasInput: false,
			completedResult: 'success',
		});
	});

	test('reads child usage from the exact provider chat while emitting canonical child identity', () => {
		const providerChat = URI.parse(defaultChatUri);
		const childChat = buildSubagentChatUri(sessionUri, 'child-tool');
		const reads: Array<[string, string, string | undefined]> = [];
		Object.assign(agent, {
			getTurnTokenUsage: (chat: URI, turnId: string, parentToolCallId?: string): IAgentTurnTokenUsage => {
				reads.push([chat.toString(), turnId, parentToolCallId]);
				return {
					summaries: [{
						model: 'gpt-5.5', usageScope: 'direct-model', usageStatus: 'partial',
						usageRecordCount: 1, inputKnownRecordCount: 1, outputKnownRecordCount: 0, cacheKnownRecordCount: 0,
						knownInputTokens: 12,
					}]
				};
			}
		});
		turnTracker.turnStarted(agent, childChat, sessionUri.toString(), 'child-turn', undefined, undefined, 'default', undefined, undefined,
			undefined, undefined, 'root-turn', 'child-tool', undefined, undefined, providerChat);
		turnTracker.turnCompleted(childChat, 'child-turn', 'success');
		const event = telemetry.events.find(event => event.eventName === 'agentHost.requestTokenUsage')?.data as Record<string, unknown>;
		assert.deepStrictEqual({
			reads,
			requestId: event.requestId,
			chatSessionId: event.chatSessionId,
			parentTurnId: event.parentTurnId,
			parentToolCallId: event.parentToolCallId,
			isSubagentSession: event.isSubagentSession,
			knownInputTokens: event.knownInputTokens,
		}, {
			reads: [[providerChat.toString(), 'child-turn', 'child-tool']],
			requestId: 'child-turn',
			chatSessionId: getTelemetryChatSessionId(childChat),
			parentTurnId: 'root-turn',
			parentToolCallId: 'child-tool',
			isSubagentSession: true,
			knownInputTokens: 12,
		});
	});

	test('does not attribute a stale model response to the active turn', () => {
		setupSession();
		startTurn('turn-old');
		fire(chatTurnComplete('turn-old', 1000));
		fireModelCallCompleted('turn-old', 'late-call-while-idle');
		startTurn('turn-active');

		fireModelCallCompleted('turn-old', 'late-call');
		fire(chatTurnComplete('turn-active', 1000));

		assert.deepStrictEqual({
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, modelCallCount: data.modelCallCount };
			}),
			correlations: agent.modelCallTurnCorrelationCalls.map(call => ({
				chat: call.chat.toString(), modelCallId: call.modelCallId, turnId: call.turnId,
			})),
		}, {
			completed: [
				{ turnId: 'turn-old', modelCallCount: 0 },
				{ turnId: 'turn-active', modelCallCount: 0 },
			],
			correlations: [
				{ chat: defaultChatUri, modelCallId: 'late-call-while-idle', turnId: 'turn-old' },
				{ chat: defaultChatUri, modelCallId: 'late-call', turnId: 'turn-old' },
			],
		});
	});

	test('attributes subagent model responses only to the subagent turn', () => {
		setupSession();
		setSessionConfig({ mode: 'plan' });
		startTurn('turn-parent');
		const subagentChatUri = buildSubagentChatUri(sessionUri, 'call-subagent');
		stateManager.addChat(sessionKey, subagentChatUri, creationTimeChatStorageResource(sessionKey, subagentChatUri, buildDefaultChatUri(sessionKey)));
		fire(chatToolCallStart('turn-parent', 'call-subagent', 'task', 'Task'));
		agent.fireProgress({
			kind: 'subagent_started',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-subagent',
			agentName: 'explore',
			agentDisplayName: 'Explore',
			taskModelSource: 'task_argument',
		});

		const subagentTurnId = stateManager.getActiveTurnId(subagentChatUri);
		assert.ok(subagentTurnId);
		agent.fireProgress({
			kind: 'model_call_completed',
			resource: URI.parse(defaultChatUri),
			turnId: 'turn-parent',
			modelCallId: 'subagent-model-call',
			parentToolCallId: 'call-subagent',
		});
		fire(chatTurnComplete(subagentTurnId, 1000), subagentChatUri);
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual({
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { isSubagentSession: data.isSubagentSession, subagentKind: data.subagentKind, interactionMode: data.interactionMode, modelCallCount: data.modelCallCount, subagentTaskModelSource: data.subagentTaskModelSource };
			}),
			correlations: agent.modelCallTurnCorrelationCalls.map(({ chat, executingChat, ...correlation }) => ({
				chat: chat.toString(),
				...(executingChat ? { executingChat: executingChat.toString() } : {}),
				...correlation,
			})),
		}, {
			completed: [
				{ isSubagentSession: true, subagentKind: 'task', interactionMode: 'plan', modelCallCount: 1, subagentTaskModelSource: 'task_argument' },
				{ isSubagentSession: false, subagentKind: undefined, interactionMode: 'plan', modelCallCount: 0, subagentTaskModelSource: undefined },
			],
			correlations: [{
				chat: defaultChatUri,
				executingChat: subagentChatUri,
				modelCallId: 'subagent-model-call',
				turnId: subagentTurnId,
			}],
		});
	});

	test('reports a HydraFusion cascade as one root turn while phase tool calls keep the phase model', () => {
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: 'gpt-6-sol', name: 'GPT 6 Sol', supportsVision: false },
			{ provider: 'mock', id: 'gpt-6-astra', name: 'GPT 6 Astra', supportsVision: false },
		]);
		startTurn('turn-parent');
		// Example cascade: the primary phase renders inline in the root chat; the judge and repair
		// phases each get a presentation-only child chat, and the repair phase runs tools in it.
		const runPhase = (phaseToolCallId: string, model: string, tools: readonly string[]) => {
			const phaseChatUri = buildSubagentChatUri(sessionUri, phaseToolCallId);
			stateManager.addChat(sessionKey, phaseChatUri, creationTimeChatStorageResource(sessionKey, phaseChatUri, buildDefaultChatUri(sessionKey)));
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId: phaseToolCallId, agentName: 'hydrafusion-phase', agentDisplayName: phaseToolCallId, subagentKind: 'fusionPhase', model });
			const turnId = stateManager.getActiveTurnId(phaseChatUri) ?? 'missing-phase-turn';
			for (const tool of tools) {
				const toolCallId = `${phaseToolCallId}-${tool}`;
				fire(chatToolCallStart(turnId, toolCallId, tool, tool), phaseChatUri);
				fire(chatToolCallComplete(turnId, toolCallId, { success: true, pastTenseMessage: `ran ${tool}` }), phaseChatUri);
			}
			return turnId;
		};
		const judgeTurnId = runPhase('fusion:fusion-1:judge', 'gpt-6-sol', []);
		const repairTurnId = runPhase('fusion:fusion-1:repair', 'gpt-6-astra', ['view', 'bash']);
		// The provider closes every phase chat when the root turn goes idle.
		agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'fusion:fusion-1:judge' });
		agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId: 'fusion:fusion-1:repair' });
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual({
			phaseChatsTracked: judgeTurnId !== 'missing-phase-turn' && repairTurnId !== 'missing-phase-turn',
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, isSubagentSession: data.isSubagentSession };
			}),
			phaseTools: telemetry.events.filter(event => event.eventName === 'agentHost.toolInvoked').map(event => {
				const data = event.data as Record<string, unknown>;
				return { toolCallId: data.toolCallId, subagentKind: data.subagentKind, model: capturedModel(data).value };
			}),
		}, {
			phaseChatsTracked: true,
			completed: [{ turnId: 'turn-parent', isSubagentSession: false }],
			phaseTools: [
				{ toolCallId: 'fusion:fusion-1:repair-view', subagentKind: 'fusionPhase', model: 'gpt-6-astra' },
				{ toolCallId: 'fusion:fusion-1:repair-bash', subagentKind: 'fusionPhase', model: 'gpt-6-astra' },
			],
		});
	});

	test('reports the root turn as the parent of a subagent launched inside a HydraFusion phase', () => {
		setupSession();
		startTurn('turn-parent');
		const phaseToolCallId = 'fusion:fusion-1:phase-1';
		stateManager.addChat(sessionKey, buildSubagentChatUri(sessionUri, phaseToolCallId), creationTimeChatStorageResource(sessionKey, buildSubagentChatUri(sessionUri, phaseToolCallId), buildDefaultChatUri(sessionKey)), { origin: { kind: ChatOriginKind.Tool, chat: defaultChatUri, toolCallId: phaseToolCallId } });
		stateManager.addChat(sessionKey, buildSubagentChatUri(sessionUri, 'call-task'), creationTimeChatStorageResource(sessionKey, buildSubagentChatUri(sessionUri, 'call-task'), buildDefaultChatUri(sessionKey)), { origin: { kind: ChatOriginKind.Tool, chat: defaultChatUri, toolCallId: 'call-task' } });
		const chat = URI.parse(defaultChatUri);
		agent.fireProgress({ kind: 'subagent_started', chat, toolCallId: phaseToolCallId, agentName: 'hydrafusion-phase', agentDisplayName: 'Main pass', subagentKind: 'fusionPhase' });
		agent.fireProgress({ kind: 'subagent_started', chat, toolCallId: 'call-task', agentName: 'explore', agentDisplayName: 'Explore', parentToolCallId: phaseToolCallId });
		agent.fireProgress({ kind: 'subagent_completed', chat, toolCallId: 'call-task' });
		agent.fireProgress({ kind: 'subagent_completed', chat, toolCallId: phaseToolCallId });
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { parentToolCallId: data.parentToolCallId, subagentKind: data.subagentKind, parentTurnId: data.parentTurnId };
		}), [
			{ parentToolCallId: 'call-task', subagentKind: 'task', parentTurnId: 'turn-parent' },
			{ parentToolCallId: undefined, subagentKind: undefined, parentTurnId: undefined },
		]);
	});

	test('attributes subagent model-call attempt durations only to the subagent turn', () => {
		setupSession();
		startTurn('turn-parent-finished');
		const subagentChatUri = buildSubagentChatUri(sessionUri, 'call-subagent-finished');
		stateManager.addChat(sessionKey, subagentChatUri, creationTimeChatStorageResource(sessionKey, subagentChatUri, buildDefaultChatUri(sessionKey)));
		fire(chatToolCallStart('turn-parent-finished', 'call-subagent-finished', 'task', 'Task'));
		agent.fireProgress({
			kind: 'subagent_started',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-subagent-finished',
			agentName: 'explore',
			agentDisplayName: 'Explore',
		});

		const subagentTurnId = stateManager.getActiveTurnId(subagentChatUri);
		assert.ok(subagentTurnId);
		fireModelCallFinished('turn-parent-finished', 'subagent-call-1', 150, 'error', undefined, 'call-subagent-finished');
		fireModelCallFinished('turn-parent-finished', 'subagent-call-2', 250, 'success', true, 'call-subagent-finished');
		fire(chatTurnComplete(subagentTurnId, 1000), subagentChatUri);
		fire(chatTurnComplete('turn-parent-finished', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { isSubagentSession: data.isSubagentSession, timeToFirstEdit: data.timeToFirstEdit };
		}), [
			{ isSubagentSession: true, timeToFirstEdit: 400 },
			{ isSubagentSession: false, timeToFirstEdit: undefined },
		]);
	});

	test('a background child keeps its spawning trigger after its parent ends; reuse needs fresh evidence', () => {
		const session = AgentSession.uri('mock', generateUuid()).toString();
		const chat = buildDefaultChatUri(session);
		setupSession(true, undefined, false, session);
		const first = generateUuid();
		const second = generateUuid();
		const child = buildSubagentChatUri(session, 'spawn');
		startTurn(first, 'Delegate', undefined, chat);
		stateManager.addChat(session, child, creationTimeChatStorageResource(session, child, chat));
		fire(chatToolCallStart(first, 'spawn', 'task', 'Task'), chat);
		agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(chat), toolCallId: 'spawn', agentName: 'explore', agentDisplayName: 'Explore' });
		const initial = stateManager.getActiveTurnId(child)!;
		fire(chatTurnComplete(first, 1), chat);
		startTurn(second, 'Unrelated', undefined, chat);
		fire(chatTurnComplete(initial, 1), child);
		agent.fireProgress({ kind: 'subagent_resumed', chat: URI.parse(chat), toolCallId: 'spawn' });
		const reused = stateManager.getActiveTurnId(child)!;
		fire(chatTurnComplete(reused, 1), child);
		assert.deepStrictEqual(telemetry.events.filter(e => e.eventName === 'agentHost.turnCompleted' && e.data?.isSubagentSession).map(e => [e.data?.turnId, e.data?.originatingTriggerId]), [
			[initial, first], [reused, undefined],
		]);
	});

	test('correlates first-level and nested subagent turns with their immediate parent', () => {
		setupSession();
		startTurn('turn-parent');

		const level1ChatUri = buildSubagentChatUri(sessionUri, 'call-level-1');
		stateManager.addChat(sessionKey, level1ChatUri, creationTimeChatStorageResource(sessionKey, level1ChatUri, buildDefaultChatUri(sessionKey)));
		agent.fireProgress({
			kind: 'subagent_started',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-level-1',
			agentName: 'explore',
			agentDisplayName: 'Explore',
			taskModelSource: 'subagent_configuration',
		});
		const level1TurnId = stateManager.getActiveTurnId(level1ChatUri);
		assert.ok(level1TurnId);

		const level2ChatUri = buildSubagentChatUri(sessionUri, 'call-level-2');
		stateManager.addChat(sessionKey, level2ChatUri, creationTimeChatStorageResource(sessionKey, level2ChatUri, buildDefaultChatUri(sessionKey)));
		agent.fireProgress({
			kind: 'subagent_started',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-level-2',
			parentToolCallId: 'call-level-1',
			agentName: 'explore',
			agentDisplayName: 'Explore',
			taskModelSource: 'custom_agent_definition',
		});
		const level2TurnId = stateManager.getActiveTurnId(level2ChatUri);
		assert.ok(level2TurnId);

		const directUsage = (turnId: string, inputTokens: number): ChatUsageAction => ({
			type: ActionType.ChatUsage,
			turnId,
			usage: {
				_meta: {
					directTurnTokenTotals: [{ model: 'gpt-5.5', inputTokens, cachedTokens: 0, outputTokens: 1 }],
				},
			},
		});
		fire(directUsage('turn-parent', 10));
		fire(directUsage(level1TurnId, 20), level1ChatUri);
		fire(directUsage(level2TurnId, 30), level2ChatUri);
		const observedByTurn = new Map<string, number>([['turn-parent', 10], [level1TurnId, 20], [level2TurnId, 30]]);
		const ownershipReads: Array<[string, string | undefined]> = [];
		Object.assign(agent, {
			getTurnTokenUsage: (_chat: URI, turnId: string, parentToolCallId?: string): IAgentTurnTokenUsage | undefined => {
				ownershipReads.push([turnId, parentToolCallId]);
				const input = observedByTurn.get(turnId);
				return input === undefined ? undefined : {
					summaries: [{
						model: 'gpt-5.5', usageScope: 'direct-model', usageStatus: 'partial',
						usageRecordCount: 1, inputKnownRecordCount: 1, outputKnownRecordCount: 0, cacheKnownRecordCount: 0,
						knownInputTokens: input,
					}]
				};
			}
		});

		fire(chatTurnComplete(level2TurnId, 1000), level2ChatUri);
		agent.fireProgress({
			kind: 'subagent_resumed',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-level-2',
		});
		const resumedLevel2TurnId = stateManager.getActiveTurnId(level2ChatUri);
		assert.ok(resumedLevel2TurnId);
		fire(chatTurnComplete(resumedLevel2TurnId, 1000), level2ChatUri);
		fire(chatTurnComplete(level1TurnId, 1000), level1ChatUri);
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				turnId: data.turnId,
				parentTurnId: data.parentTurnId,
				parentToolCallId: data.parentToolCallId,
				directPromptTokenCount: data.directPromptTokenCount,
				subagentTaskModelSource: data.subagentTaskModelSource,
			};
		}), [
			{ turnId: level2TurnId, parentTurnId: level1TurnId, parentToolCallId: 'call-level-2', directPromptTokenCount: 30, subagentTaskModelSource: 'custom_agent_definition' },
			{ turnId: resumedLevel2TurnId, parentTurnId: level1TurnId, parentToolCallId: 'call-level-2', directPromptTokenCount: undefined, subagentTaskModelSource: 'custom_agent_definition' },
			{ turnId: level1TurnId, parentTurnId: 'turn-parent', parentToolCallId: 'call-level-1', directPromptTokenCount: 20, subagentTaskModelSource: 'subagent_configuration' },
			{ turnId: 'turn-parent', parentTurnId: undefined, parentToolCallId: undefined, directPromptTokenCount: 10, subagentTaskModelSource: undefined },
		]);
		assert.deepStrictEqual(telemetry.events.filter(e => e.eventName === 'agentHost.requestTokenUsage').map(e => {
			const row = e.data as Record<string, unknown>;
			return [row.requestId, row.parentTurnId, row.parentToolCallId, row.knownInputTokens, row.usageStatus];
		}), [
			[level2TurnId, level1TurnId, 'call-level-2', 30, 'partial'],
			[resumedLevel2TurnId, level1TurnId, 'call-level-2', undefined, 'notReported'],
			[level1TurnId, 'turn-parent', 'call-level-1', 20, 'partial'],
			['turn-parent', undefined, undefined, 10, 'partial'],
		]);
		assert.deepStrictEqual(ownershipReads, [
			[level2TurnId, 'call-level-2'], [resumedLevel2TurnId, 'call-level-2'],
			[level1TurnId, 'call-level-1'], ['turn-parent', undefined],
		]);
	});

	test('omits subagent parent correlation when the immediate parent is unavailable', () => {
		setupSession();
		startTurn('turn-parent');

		const childChatUri = buildSubagentChatUri(sessionUri, 'call-orphaned-child');
		stateManager.addChat(sessionKey, childChatUri, creationTimeChatStorageResource(sessionKey, childChatUri, buildDefaultChatUri(sessionKey)));
		agent.fireProgress({
			kind: 'subagent_started',
			chat: URI.parse(defaultChatUri),
			toolCallId: 'call-orphaned-child',
			parentToolCallId: 'unknown-parent-call',
			agentName: 'explore',
			agentDisplayName: 'Explore',
		});
		const childTurnId = stateManager.getActiveTurnId(childChatUri);
		assert.ok(childTurnId);
		fire(chatTurnComplete(childTurnId, 1000), childChatUri);

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.parentTurnId, undefined);
		assert.strictEqual(data.parentToolCallId, 'call-orphaned-child');
	});

	test('emits turnCompleted with the multi-root working-directory shape', () => {
		setupSession(true, ['file:///work/app', 'file:///work/api']);
		startTurn('turn-mr', 'hello');

		fire(chatTurnComplete('turn-mr', 1000));

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		const data = events[0].data as Record<string, unknown>;
		assert.strictEqual(data.isMultiRoot, true);
		assert.strictEqual(data.folderCount, 2);
	});

	test('uses generic model values for BYOK and unknown selections', () => {
		setupSession();
		agent.setModels([{
			provider: 'mock',
			id: 'openrouter/private-model',
			name: 'Private Model',
			supportsVision: false,
			_meta: createAgentModelByokMeta('openrouter/private-model'),
		}]);

		startTurn('turn-byok', 'hello', 'openrouter/private-model');
		fire(chatTurnComplete('turn-byok', 1000));
		startTurn('turn-unknown', 'hello', 'unadvertised/private-model');
		fire(chatTurnComplete('turn-unknown', 1000));
		agent.chatModel = { id: 'openrouter/private-model' };
		startTurn('turn-default');
		fire(chatTurnComplete('turn-default', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { model: data.model, modelSelectionKind: data.modelSelectionKind, isBYOK: data.isBYOK };
		}), [
			{ model: 'byokModel', modelSelectionKind: 'explicit', isBYOK: true },
			{ model: 'unknown', modelSelectionKind: 'explicit', isBYOK: false },
			{ model: 'byokModel', modelSelectionKind: 'default', isBYOK: true },
		]);
	});

	test('uses the resolved usage model while preserving Auto selection', () => {
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: 'auto', name: 'Auto', supportsVision: false },
			{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false },
		]);
		startTurn('turn-auto', 'hello', 'auto');

		fire({ type: ActionType.ChatUsage, turnId: 'turn-auto', usage: { model: 'gpt-5.5' } });
		fire(chatTurnComplete('turn-auto', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			model: capturedModel(data),
			modelSelectionKind: data.modelSelectionKind,
		}, {
			model: { trusted: true, value: 'gpt-5.5' },
			modelSelectionKind: 'auto',
		});
	});

	test('uses the resolved usage model while preserving HydraFusion selection', () => {
		sinon.stub(agent, 'id').value(COPILOT_CLI_AGENT_PROVIDER_ID);
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: COPILOT_HYDRA_FUSION_MODEL_ID, name: 'HydraFusion', supportsVision: false },
			{ provider: 'mock', id: COPILOT_HYDRA_FUSION_MAX_MODEL_ID, name: 'HydraFusion Max', supportsVision: false },
			{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false },
		]);
		startTurn('turn-explicit', 'hello', COPILOT_HYDRA_FUSION_MODEL_ID);
		fire({ type: ActionType.ChatUsage, turnId: 'turn-explicit', usage: { model: 'gpt-5.5' } });
		fire(chatTurnComplete('turn-explicit', 1000));

		agent.chatModel = { id: COPILOT_HYDRA_FUSION_MODEL_ID };
		startTurn('turn-default');
		fire({ type: ActionType.ChatError, turnId: 'turn-default', duration: 1000, part: createErrorResponsePart({ errorType: 'query', message: 'failed before routing' }) });

		startTurn('turn-max', 'hello', COPILOT_HYDRA_FUSION_MAX_MODEL_ID);
		fire({ type: ActionType.ChatUsage, turnId: 'turn-max', usage: { model: 'gpt-5.5' } });
		fire(chatTurnComplete('turn-max', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				model: capturedModel(data),
				modelSelectionKind: data.modelSelectionKind,
				result: data.result,
			};
		}), [
			{ model: { trusted: true, value: 'gpt-5.5' }, modelSelectionKind: 'hydrafusion', result: 'success' },
			{ model: { trusted: true, value: COPILOT_HYDRA_FUSION_MODEL_ID }, modelSelectionKind: 'hydrafusion', result: 'error' },
			{ model: { trusted: true, value: 'gpt-5.5' }, modelSelectionKind: 'hydrafusionMax', result: 'success' },
		]);
	});

	test('classifies Copilot Fusion turns by their Auto tier and records the HydraFusion model that routed them', () => {
		sinon.stub(agent, 'id').value(COPILOT_CLI_AGENT_PROVIDER_ID);
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: 'auto', name: 'Copilot Fusion', supportsVision: false },
			{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false },
		]);
		const fusionMilestone = (turnId: string, fusionModel: string): ChatAction => ({
			type: ActionType.ChatResponsePart,
			turnId,
			part: {
				kind: ResponsePartKind.SystemNotification,
				content: { markdown: 'Selected Single workflow' },
				_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.FusionProgress, fusionStatus: 'selected', fusionModel }),
			},
		});

		startTurn('turn-high', 'hello', { id: 'auto', config: { tier: 'hydrafusion' } });
		fire(fusionMilestone('turn-high', COPILOT_HYDRA_FUSION_MODEL_ID));
		fire({ type: ActionType.ChatUsage, turnId: 'turn-high', usage: { model: 'gpt-5.5' } });
		fire(chatTurnComplete('turn-high', 1000));

		// Cancelled before routing finished: only the selected tier is known.
		startTurn('turn-max', 'hello', { id: 'auto', config: { tier: COPILOT_HYDRA_FUSION_MAX_MODEL_ID } });
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-max', duration: 1000 });

		startTurn('turn-standard', 'hello', { id: 'auto', config: { tier: 'balance' } });
		fire(chatTurnComplete('turn-standard', 1000));

		startTurn('turn-legacy', 'hello', { id: 'auto', config: { autoTier: 'max' } });
		fire(chatTurnComplete('turn-legacy', 1000));

		startTurn('turn-unknown', 'hello', { id: 'auto', config: { tier: 'experimental tier' } });
		fire(chatTurnComplete('turn-unknown', 1000));

		startTurn('turn-failed', 'hello', { id: 'auto', config: { tier: COPILOT_HYDRA_FUSION_MAX_MODEL_ID } });
		fire(fusionMilestone('turn-failed', COPILOT_HYDRA_FUSION_MAX_MODEL_ID));
		fire({ type: ActionType.ChatError, turnId: 'turn-failed', duration: 1000, part: createErrorResponsePart({ errorType: 'query', message: 'routing failed' }) });

		assert.deepStrictEqual({
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, modelSelectionKind: data.modelSelectionKind, autoTier: data.autoTier, fusionModel: data.fusionModel };
			}),
			failed: failedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, autoTier: data.autoTier, fusionModel: data.fusionModel };
			}),
		}, {
			completed: [
				{ turnId: 'turn-high', modelSelectionKind: 'hydrafusion', autoTier: 'hydrafusion', fusionModel: 'hydrafusion' },
				{ turnId: 'turn-max', modelSelectionKind: 'hydrafusionMax', autoTier: 'hydrafusion-max', fusionModel: undefined },
				{ turnId: 'turn-standard', modelSelectionKind: 'auto', autoTier: 'balance', fusionModel: undefined },
				{ turnId: 'turn-legacy', modelSelectionKind: 'auto', autoTier: 'intelligence', fusionModel: undefined },
				{ turnId: 'turn-unknown', modelSelectionKind: 'auto', autoTier: 'other', fusionModel: undefined },
				{ turnId: 'turn-failed', modelSelectionKind: 'hydrafusionMax', autoTier: 'hydrafusion-max', fusionModel: 'hydrafusion-max' },
			],
			failed: [
				{ turnId: 'turn-failed', autoTier: 'hydrafusion-max', fusionModel: 'hydrafusion-max' },
			],
		});
	});

	test('does not classify another provider model named HydraFusion as the routing mode', () => {
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: COPILOT_HYDRA_FUSION_MODEL_ID, name: 'HydraFusion', supportsVision: false },
		]);
		startTurn('turn-explicit', 'hello', COPILOT_HYDRA_FUSION_MODEL_ID);
		fire(chatTurnComplete('turn-explicit', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			model: capturedModel(data),
			modelSelectionKind: data.modelSelectionKind,
		}, {
			model: { trusted: true, value: COPILOT_HYDRA_FUSION_MODEL_ID },
			modelSelectionKind: 'explicit',
		});
	});

	test('uses the concrete provider default across turn outcomes while preserving Default selection', () => {
		setupSession();
		agent.setModels([{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false }]);
		agent.chatModel = { id: 'gpt-5.5' };

		startTurn('turn-success');
		fire(chatTurnComplete('turn-success', 1000));
		startTurn('turn-error');
		fire({ type: ActionType.ChatError, turnId: 'turn-error', duration: 1000, part: createErrorResponsePart({ errorType: 'oops', message: 'fail' }) });
		startTurn('turn-cancelled');
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-cancelled', duration: 1000 });

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				model: capturedModel(data),
				modelSelectionKind: data.modelSelectionKind,
				result: data.result,
			};
		}), [
			{ model: { trusted: true, value: 'gpt-5.5' }, modelSelectionKind: 'default', result: 'success' },
			{ model: { trusted: true, value: 'gpt-5.5' }, modelSelectionKind: 'default', result: 'error' },
			{ model: { trusted: true, value: 'gpt-5.5' }, modelSelectionKind: 'default', result: 'cancelled' },
		]);
	});

	test('preserves inherited Auto selection without reporting it as the observed model', () => {
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: 'auto', name: 'Auto', supportsVision: false },
			{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false },
		]);
		agent.chatModel = { id: 'auto' };
		startTurn('turn-default');

		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-default', duration: 1000 });

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			model: data.model,
			modelSelectionKind: data.modelSelectionKind,
		}, {
			model: undefined,
			modelSelectionKind: 'auto',
		});
	});

	test('timeToFirstProgress is undefined when no visible progress arrives before completion', () => {
		setupSession();
		startTurn('turn-1');

		// Usage is not a "visible progress" action — it should not mark first progress.
		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 1, outputTokens: 1 } });
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.timeToFirstProgress, undefined);
	});

	test('a leading rename_chat call counts as progress but not as substantive progress', async () => {
		setupSession();
		startTurn('turn-1');

		fire(chatToolCallStart('turn-1', 'call-rename', 'rename_chat', 'Rename Chat'));
		// Separate the two marks in time so a substantive value that wrongly
		// came from the rename call would be indistinguishable from zero delay.
		await timeout(5);
		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'p1', content: 'working on it' } });
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		const progress = data.timeToFirstProgress as number;
		const substantive = data.timeToFirstSubstantiveProgress as number;
		assert.deepStrictEqual({
			bothReported: typeof progress === 'number' && typeof substantive === 'number',
			substantiveIsLater: substantive > progress,
		}, {
			bothReported: true,
			substantiveIsLater: true,
		});
	});

	test('substantive progress matches first progress when the turn opens with real output', () => {
		setupSession();
		startTurn('turn-1');

		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'p1', content: 'hi' } });
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.timeToFirstSubstantiveProgress, data.timeToFirstProgress);
	});

	test('a turn that only ever renames the chat reports no substantive progress', () => {
		setupSession();
		startTurn('turn-1');

		fire(chatToolCallStart('turn-1', 'call-rename', 'rename_chat', 'Rename Chat'));
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			progress: typeof data.timeToFirstProgress,
			substantive: data.timeToFirstSubstantiveProgress,
		}, {
			progress: 'number',
			substantive: undefined,
		});
	});

	test('the namespaced rename tool Claude surfaces is also treated as bookkeeping', () => {
		setupSession();
		startTurn('turn-1');

		// Claude exposes host server tools through its MCP bridge, so the same
		// tool arrives as `mcp__host__rename_chat` rather than the bare name.
		fire(chatToolCallStart('turn-1', 'call-rename', 'mcp__host__rename_chat', 'Rename Chat'));
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			progress: typeof data.timeToFirstProgress,
			substantive: data.timeToFirstSubstantiveProgress,
		}, {
			progress: 'number',
			substantive: undefined,
		});
	});

	test('an empty part opened before content dates substantive progress to the content', async () => {
		setupSession();
		startTurn('turn-1');

		// The emission sequence Claude and Codex produce: a rename, then an
		// empty reasoning part opened by `content_block_start`, then the delta
		// that actually fills it.
		fire(chatToolCallStart('turn-1', 'call-rename', 'rename_chat', 'Rename Chat'));
		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Reasoning, id: 'r1', content: '' } });
		await timeout(5);
		fire({ type: ActionType.ChatReasoning, turnId: 'turn-1', partId: 'r1', content: 'thinking about it' });
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			bothReported: typeof data.timeToFirstProgress === 'number' && typeof data.timeToFirstSubstantiveProgress === 'number',
			substantiveIsLater: (data.timeToFirstSubstantiveProgress as number) > (data.timeToFirstProgress as number),
		}, {
			bothReported: true,
			substantiveIsLater: true,
		});
	});

	test('a turn that only ever opens empty parts reports no substantive progress', () => {
		setupSession();
		startTurn('turn-1');

		// Empty openers and a boundary notification, with no content ever
		// following: visible progress happened, but nothing answered the user.
		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Markdown, id: 'p1', content: '' } });
		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.Reasoning, id: 'r1', content: '' } });
		fire({ type: ActionType.ChatDelta, turnId: 'turn-1', partId: 'p1', content: '' });
		fire({ type: ActionType.ChatResponsePart, turnId: 'turn-1', part: { kind: ResponsePartKind.SystemNotification, content: '' } });
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			progress: typeof data.timeToFirstProgress,
			substantive: data.timeToFirstSubstantiveProgress,
		}, {
			progress: 'number',
			substantive: undefined,
		});
	});

	test('attributes host pre-send time to each bounded stage up to provider dispatch', async () => {
		setupSession();
		startTurn('turn-1');
		// Let the asynchronous send path run to the provider hand-off.
		await timeout(0);
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			workingDirectory: typeof data.sendStageWorkingDirectoryMs,
			modelSelection: typeof data.sendStageModelSelectionMs,
			attachments: typeof data.sendStageAttachmentsMs,
			contributions: typeof data.sendStageContributionsMs,
			checkpoint: typeof data.sendStageCheckpointMs,
			providerDispatch: typeof data.timeToProviderDispatch,
		}, {
			workingDirectory: 'number',
			modelSelection: 'number',
			attachments: 'number',
			contributions: 'number',
			checkpoint: 'number',
			providerDispatch: 'number',
		});
	});

	test('reports no duration for a pre-send stage that never ran', async () => {
		// An ephemeral session skips the turn-start checkpoint entirely, so that
		// stage must be absent rather than reported as zero — otherwise a skipped
		// stage is indistinguishable from an instantaneous one.
		setupSession(true, undefined, true);
		startTurn('turn-1');
		await timeout(0);
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			checkpoint: data.sendStageCheckpointMs,
			contributions: typeof data.sendStageContributionsMs,
			providerDispatch: typeof data.timeToProviderDispatch,
		}, {
			checkpoint: undefined,
			contributions: 'number',
			providerDispatch: 'number',
		});
	});

	test('reports no stage durations for a turn that never runs the host send path', () => {
		setupSession();
		// Completing synchronously leaves the send path mid-flight, so the turn
		// never reaches provider dispatch.
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'turn-direct', undefined, undefined, 'default', undefined, undefined);
		turnTracker.turnCompleted(defaultChatUri, 'turn-direct', 'success');

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			workingDirectory: data.sendStageWorkingDirectoryMs,
			checkpoint: data.sendStageCheckpointMs,
			providerDispatch: data.timeToProviderDispatch,
		}, {
			workingDirectory: undefined,
			checkpoint: undefined,
			providerDispatch: undefined,
		});
	});

	test('attributes provider time between dispatch and first progress to the stages the provider marked', () => {
		setupSession();
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'turn-provider', undefined, undefined, 'default', undefined, undefined);
		const recorder = turnTracker.createProviderStageRecorder(defaultChatUri, 'turn-provider');
		// Marks before dispatch belong to the host, not the provider.
		recorder.mark('queue');
		turnTracker.markSendDispatched(defaultChatUri, 'turn-provider');
		recorder.mark('create');
		recorder.mark('modelResponse');
		turnTracker.markFirstProgress(defaultChatUri, 'turn-provider');
		// Work after first progress is not part of time-to-first-progress.
		recorder.mark('persist');
		turnTracker.turnCompleted(defaultChatUri, 'turn-provider', 'success');

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			queue: data.providerStageQueueMs,
			create: typeof data.providerStageCreateMs,
			modelResponse: typeof data.providerStageModelResponseMs,
			persist: data.providerStagePersistMs,
		}, {
			queue: undefined,
			create: 'number',
			modelResponse: 'number',
			persist: undefined,
		});
	});

	test('reports the latest per-turn billed nano-AIU from usage updates when available', () => {
		setupSession();
		startTurn('turn-1');

		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { _meta: { copilotUsage: { totalNanoAiu: 1_500_000_000 } } } });
		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 10, outputTokens: 5, _meta: { copilotUsage: { totalNanoAiu: 2_000_000_000 } } } });
		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 20, outputTokens: 10 } });
		fire(chatTurnComplete('turn-1', 1000));

		assert.strictEqual((completedEvents()[0].data as Record<string, unknown>).billedNanoAiu, 2_000_000_000);
	});

	test('provider timing survives cancellation and late recorders cannot affect a reused turn ID', () => {
		setupSession();
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'turn-timing', undefined, undefined, 'default', undefined, undefined);
		const recorder = turnTracker.createProviderStageRecorder(defaultChatUri, 'turn-timing');
		const pending = recorder.startOperation!('permission')!;
		pending.start();
		recorder.markMilestone!('sdkSend');
		turnTracker.turnCompleted(defaultChatUri, 'turn-timing', 'cancelled');
		turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), 'turn-timing', undefined, undefined, 'default', undefined, undefined);
		recorder.markMilestone!('sdkText');
		pending.end(false);
		turnTracker.turnCompleted(defaultChatUri, 'turn-timing', 'success');
		assert.deepStrictEqual(telemetry.events.filter(event => event.eventName === 'agentHost.providerTiming').map(event => ({
			group: event.data?.group, result: event.data?.result, count: event.data?.['permission.count'], incompleteCount: event.data?.['permission.incompleteCount'],
		})), [
			{ group: 'permissions', result: 'cancelled', count: 1, incompleteCount: 1 },
			{ group: 'milestones', result: 'cancelled', count: undefined, incompleteCount: undefined },
		]);
	});

	test('detailed provider timing logs require Debug level', () => {
		setupSession();
		const level = sinon.stub(logService, 'getLevel');
		const debug = sinon.spy(logService, 'debug');
		const info = sinon.spy(logService, 'info');
		for (const verbosity of [LogLevel.Info, LogLevel.Debug]) {
			level.returns(verbosity);
			const turnId = `timing-log-${verbosity}`;
			turnTracker.turnStarted(agent, defaultChatUri, sessionUri.toString(), turnId, undefined, undefined, 'default', undefined, undefined);
			turnTracker.createProviderStageRecorder(defaultChatUri, turnId).markMilestone!('sdkSend');
			turnTracker.turnCompleted(defaultChatUri, turnId, 'success');
		}
		assert.deepStrictEqual({
			debug: debug.getCalls().filter(call => String(call.args[0]).startsWith('[AgentHostProviderTiming]')).length,
			info: info.getCalls().filter(call => String(call.args[0]).startsWith('[AgentHostProviderTiming]')).length,
		}, { debug: 1, info: 0 });
	});

	test('does not report billed nano-AIU when the provider does not supply it', () => {
		setupSession();
		startTurn('turn-1');

		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { inputTokens: 10, outputTokens: 5 } });
		fire(chatTurnComplete('turn-1', 1000));

		assert.strictEqual((completedEvents()[0].data as Record<string, unknown>).billedNanoAiu, undefined);
	});

	test('attributes billed nano-AIU only to the parent turn, which already includes subagent cost', () => {
		setupSession();
		const subagentChatUri = buildSubagentChatUri(sessionUri, 'tool-call-1');
		stateManager.addChat(sessionKey, subagentChatUri, creationTimeChatStorageResource(sessionKey, subagentChatUri, buildDefaultChatUri(sessionKey)), { origin: { kind: ChatOriginKind.Tool, chat: defaultChatUri, toolCallId: 'tool-call-1' } });

		startTurn('turn-parent');
		startTurn('turn-subagent', 'hello', undefined, subagentChatUri);

		// The parent aggregate already folds in the subagent's charge; the
		// subagent chat additionally reports its own component.
		fire({ type: ActionType.ChatUsage, turnId: 'turn-parent', usage: { _meta: { copilotUsage: { totalNanoAiu: 3_000_000_000 } } } });
		fire({ type: ActionType.ChatUsage, turnId: 'turn-subagent', usage: { _meta: { copilotUsage: { totalNanoAiu: 1_000_000_000 } } } }, subagentChatUri);

		fire(chatTurnComplete('turn-subagent', 1000), subagentChatUri);
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return { turnId: data.turnId, isSubagentSession: data.isSubagentSession, billedNanoAiu: data.billedNanoAiu };
		}), [
			{ turnId: 'turn-subagent', isSubagentSession: true, billedNanoAiu: undefined },
			{ turnId: 'turn-parent', isSubagentSession: false, billedNanoAiu: 3_000_000_000 },
		]);
	});

	test('reports non-overlapping direct usage snapshots for parent and subagent turns', () => {
		setupSession();
		const subagentChatUri = buildSubagentChatUri(sessionUri, 'tool-call-direct');
		stateManager.addChat(sessionKey, subagentChatUri, creationTimeChatStorageResource(sessionKey, subagentChatUri, buildDefaultChatUri(sessionKey)));

		startTurn('turn-parent');
		startTurn('turn-subagent', 'hello', undefined, subagentChatUri);

		fire({
			type: ActionType.ChatUsage,
			turnId: 'turn-parent',
			usage: {
				_meta: {
					copilotUsage: { totalNanoAiu: 1_000 },
					directCopilotUsage: { totalNanoAiu: 400 },
					directTurnTokenTotals: [
						{ model: 'gpt-5.5', inputTokens: 100, cachedTokens: 60, outputTokens: 20 },
						{ model: 'gpt-5.5-mini', inputTokens: 30, cachedTokens: 10, outputTokens: 5 },
					],
				},
			},
		});
		fire({
			type: ActionType.ChatUsage,
			turnId: 'turn-subagent',
			usage: {
				_meta: {
					directCopilotUsage: { totalNanoAiu: 300 },
					directTurnTokenTotals: [
						{ model: 'gpt-5.5-mini', inputTokens: 70, cachedTokens: 20, outputTokens: 10 },
					],
				},
			},
		}, subagentChatUri);
		fire({
			type: ActionType.ChatUsage,
			turnId: 'turn-subagent',
			usage: {
				_meta: {
					directCopilotUsage: { totalNanoAiu: 600 },
					directTurnTokenTotals: [
						{ model: 'gpt-5.5-mini', inputTokens: 150, cachedTokens: 50, outputTokens: 25 },
					],
				},
			},
		}, subagentChatUri);

		fire(chatTurnComplete('turn-subagent', 1000), subagentChatUri);
		fire(chatTurnComplete('turn-parent', 1000));

		assert.deepStrictEqual(completedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				turnId: data.turnId,
				billedNanoAiu: data.billedNanoAiu,
				directBilledNanoAiu: data.directBilledNanoAiu,
				directPromptTokenCount: data.directPromptTokenCount,
				directPromptCacheTokenCount: data.directPromptCacheTokenCount,
				directCompletionTokenCount: data.directCompletionTokenCount,
			};
		}), [
			{
				turnId: 'turn-subagent',
				billedNanoAiu: undefined,
				directBilledNanoAiu: 600,
				directPromptTokenCount: 150,
				directPromptCacheTokenCount: 50,
				directCompletionTokenCount: 25,
			},
			{
				turnId: 'turn-parent',
				billedNanoAiu: 1_000,
				directBilledNanoAiu: 400,
				directPromptTokenCount: 130,
				directPromptCacheTokenCount: 70,
				directCompletionTokenCount: 25,
			},
		]);
	});

	test('emits result=cancelled on ChatTurnCancelled', () => {
		setupSession();
		startTurn('turn-1', 'hello', 'auto');
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 });

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			model: capturedModel(data),
			result: data.result,
			modelSelectionKind: data.modelSelectionKind,
		}, { model: { trusted: true, value: 'auto' }, result: 'cancelled', modelSelectionKind: 'auto' });
	});

	test('emits result=error on ChatError', () => {
		setupSession();
		startTurn('turn-1');
		fire({ type: ActionType.ChatError, turnId: 'turn-1', duration: 1000, part: createErrorResponsePart({ errorType: 'oops', message: 'fail' }) });

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		assert.strictEqual((events[0].data as Record<string, unknown>).result, 'error');
		assert.strictEqual((events[0].data as Record<string, unknown>).errorType, 'oops');
	});

	test('correlates turn failure with chat and provider request identifiers', () => {
		setupSession();
		startTurn('turn-1');
		fire({
			type: ActionType.ChatError,
			turnId: 'turn-1',
			duration: 1000,
			part: createErrorResponsePart({
				errorType: 'quota',
				message: 'quota exceeded',
				_meta: {
					chatError: {
						fetchError: {
							requestId: 'provider-request-id',
							serverRequestId: 'service-request-id',
						},
					},
				},
			}),
		});

		assert.deepStrictEqual(failedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				agentSessionId: data.agentSessionId,
				chatSessionId: data.chatSessionId,
				isSubagentSession: data.isSubagentSession,
				turnId: data.turnId,
				providerCallId: data.providerCallId,
				serviceRequestId: data.serviceRequestId,
			};
		}), [{
			agentSessionId: 'session-1',
			chatSessionId: getTelemetryChatSessionId(defaultChatUri),
			isSubagentSession: false,
			turnId: 'turn-1',
			providerCallId: 'provider-request-id',
			serviceRequestId: 'service-request-id',
		}]);
	});

	test('reports subagent completion and failure without collapsing the chat identity', () => {
		setupSession();
		const subagentChatUri = buildSubagentChatUri(sessionUri, 'tool-call-1');
		stateManager.addChat(sessionKey, subagentChatUri, creationTimeChatStorageResource(sessionKey, subagentChatUri, buildDefaultChatUri(sessionKey)), { origin: { kind: ChatOriginKind.Tool, chat: defaultChatUri, toolCallId: 'tool-call-1' } });

		startTurn('subagent-complete', 'hello', undefined, subagentChatUri);
		fire(chatTurnComplete('subagent-complete', 1000), subagentChatUri);
		startTurn('subagent-failed', 'hello', undefined, subagentChatUri);
		fire({ type: ActionType.ChatError, turnId: 'subagent-failed', duration: 1000, part: createErrorResponsePart({ errorType: 'oops', message: 'fail' }) }, subagentChatUri);

		assert.deepStrictEqual({
			completed: completedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, agentSessionId: data.agentSessionId, chatSessionId: data.chatSessionId, isSubagentSession: data.isSubagentSession };
			}),
			failed: failedEvents().map(event => {
				const data = event.data as Record<string, unknown>;
				return { turnId: data.turnId, agentSessionId: data.agentSessionId, chatSessionId: data.chatSessionId, isSubagentSession: data.isSubagentSession };
			}),
		}, {
			completed: [
				{ turnId: 'subagent-complete', agentSessionId: 'session-1', chatSessionId: getTelemetryChatSessionId(subagentChatUri), isSubagentSession: true },
				{ turnId: 'subagent-failed', agentSessionId: 'session-1', chatSessionId: getTelemetryChatSessionId(subagentChatUri), isSubagentSession: true },
			],
			failed: [
				{ turnId: 'subagent-failed', agentSessionId: 'session-1', chatSessionId: getTelemetryChatSessionId(subagentChatUri), isSubagentSession: true },
			],
		});
	});

	test('emits a single turnCompleted per turn even when followed by duplicate completions', () => {
		setupSession();
		startTurn('turn-1');
		fire(chatTurnComplete('turn-1', 1000));
		// A duplicate turn-complete should not produce a second telemetry event because the tracker
		// drops its per-turn state on the first completion.
		fire(chatTurnComplete('turn-1', 1000));

		assert.strictEqual(completedEvents().length, 1);
	});

	test('captures permissionLevel at turnStarted, not later mid-turn changes', () => {
		setupSession();
		setSessionConfig({ autoApprove: 'default' });
		startTurn('turn-1');

		// Change config mid-turn — should not affect the recorded event.
		setSessionConfig({ autoApprove: 'autopilot' });

		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.permissionLevel, 'default');
	});

	test('reports all interaction modes', () => {
		setupSession();

		for (const mode of ['interactive', 'plan', 'autopilot'] as const) {
			setSessionConfig({ mode });
			startTurn(`turn-${mode}`);
			fire(chatTurnComplete(`turn-${mode}`, 1000));
		}

		assert.deepStrictEqual(completedEvents().map(event => (event.data as Record<string, unknown>).interactionMode), ['interactive', 'plan', 'autopilot']);
	});

	test('captures interactionMode at turnStarted, not later mid-turn changes', () => {
		setupSession();
		setSessionConfig({ mode: 'plan' });
		startTurn('turn-1');

		setSessionConfig({ mode: 'autopilot' });
		fire(chatTurnComplete('turn-1', 1000));

		assert.strictEqual((completedEvents()[0].data as Record<string, unknown>).interactionMode, 'plan');
	});

	test('model and permissionLevel are undefined when never set', () => {
		setupSession();
		startTurn('turn-1');
		fire(chatTurnComplete('turn-1', 1000));

		const data = completedEvents()[0].data as Record<string, unknown>;
		assert.strictEqual(data.model, undefined);
		assert.strictEqual(data.modelSelectionKind, 'default');
		assert.strictEqual(data.permissionLevel, undefined);
		assert.strictEqual(data.isBYOK, undefined);
		assert.strictEqual(data.interactionMode, undefined);
	});

	// The tests below cover completion paths that bypass the agent-progress
	// signal flow (`_dispatchActionForSession`) — client-initiated cancel
	// and `sendMessage` rejection both dispatch their terminal action
	// directly through the state manager.

	test('emits result=cancelled when the client cancels a turn (no agent progress signal)', async () => {
		setupSession();
		startTurn('turn-1');

		sideEffects.handleAction(defaultChatUri, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'turn-1',
			duration: 1000,
		});

		await new Promise(r => setTimeout(r, 10));

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		assert.strictEqual((events[0].data as Record<string, unknown>).result, 'cancelled');
	});

	test('emits result=error when a direct sendMessage rejects', async () => {
		setupSession();
		agent.sendMessage = async () => { throw new Error('boom'); };

		startTurn('turn-1');

		await new Promise(r => setTimeout(r, 10));

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		assert.strictEqual((events[0].data as Record<string, unknown>).result, 'error');
		assert.strictEqual((events[0].data as Record<string, unknown>).errorType, 'sendFailed');
		assert.deepStrictEqual(failedEvents().map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				failureStage: data.failureStage,
				errorType: data.errorType,
				errorName: data.errorName,
				msg: data.msg,
				hasStack: typeof data.callstack === 'string',
			};
		}), [{
			failureStage: 'sendMessage',
			errorType: 'sendFailed',
			errorName: 'Error',
			msg: 'boom',
			hasStack: true,
		}]);
		assert.deepStrictEqual(sentEvents().map(event => event.data?.turnId), ['turn-1']);
	});

	test('reports policy resolution errors separately and retains the unsent prompt for retry', async () => {
		setupSession(false);
		agent.changeModel = async () => { throw new AgentPolicyError('Policy unavailable. Try again.'); };
		startTurn('turn-1', 'keep this prompt', 'model-a');
		await timeout(10);

		const failure = failedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			errorType: failure.errorType,
			prompt: stateManager.getSessionState(defaultChatUri)?.turns[0]?.message.text,
			sendCount: agent.sendMessageCalls.length,
		}, { errorType: 'policyResolutionFailed', prompt: 'keep this prompt', sendCount: 0 });
		agent.changeModel = async () => { };
		startTurn('turn-2', 'keep this prompt', 'model-a');
		await timeout(10);
		assert.deepStrictEqual(agent.sendMessageCalls.map(call => call.prompt), ['keep this prompt']);
	});

	test('ends a turn whose model source is unavailable with a ModelSourceUnavailable error that can\'t be resumed, since the agent never received the prompt', async () => {
		setupSession(false);
		agent.changeModel = async () => { throw new AgentModelSourceUnavailableError('The model is unavailable.'); };
		startTurn('turn-1', 'keep this prompt', 'model-a');
		await timeout(10);

		const part = getErrorResponsePart(stateManager.getSessionState(defaultChatUri)?.turns[0]);
		assert.deepStrictEqual({ errorCode: part?.error.errorCode, resumable: part?.resumable }, { errorCode: AhpErrorCodes.ModelSourceUnavailable, resumable: undefined });
	});

	test('cancelling pending model selection does not report a policy or creation failure', async () => {
		setupSession(false);
		const started = new DeferredPromise<void>();
		const selection = new DeferredPromise<void>();
		agent.changeModel = () => { started.complete(); return selection.p; };
		startTurn('turn-1', 'cancel this prompt', 'model-a');
		await started.p;
		applyClientAction({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1 });
		selection.error(new CancellationError());
		await timeout(10);
		assert.deepStrictEqual({
			failures: failedEvents().length,
			creationError: stateManager.getSessionState(sessionKey)?.creationError,
			sends: agent.sendMessageCalls.length,
			outcomes: completedEvents().map(event => (event.data as Record<string, unknown>).result),
		}, { failures: 0, creationError: undefined, sends: 0, outcomes: ['cancelled'] });
	});

	test('Stop during agent selection without a model does not start turn preparation', async () => {
		setupSession();
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [AgentHostOverlapProviderPreparationConfigKey]: true } });
		const started = new DeferredPromise<void>();
		const selection = new DeferredPromise<void>();
		let preparations = 0;
		agent.changeAgent = () => { started.complete(); return selection.p; };
		agent.chats.prepareTurn = async () => { preparations++; };
		startTurn('turn-1', 'cancel this prompt');
		await started.p;
		applyClientAction({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1 });
		selection.error(new CancellationError());
		await timeout(10);
		assert.deepStrictEqual({ preparations, sends: agent.sendMessageCalls.length }, { preparations: 0, sends: 0 });
		agent.changeAgent = async () => { };
		startTurn('turn-2', 'send this prompt');
		await timeout(10);
		assert.deepStrictEqual({ preparations, sends: agent.sendMessageCalls.length }, { preparations: 1, sends: 1 });
	});

	test('fails the turn when model selection rejects instead of sending with a stale model', async () => {
		setupSession(false);
		agent.changeModel = async () => { throw new Error('unknown model'); };

		startTurn('turn-1', 'hello', 'missing-model');
		await new Promise(r => setTimeout(r, 10));

		const completed = completedEvents()[0].data as Record<string, unknown>;
		const failed = failedEvents()[0].data as Record<string, unknown>;
		assert.deepStrictEqual({
			completed: { result: completed.result, errorType: completed.errorType, failureStage: completed.failureStage },
			failed: { errorType: failed.errorType, failureStage: failed.failureStage, msg: failed.msg },
			creationErrorType: stateManager.getSessionState(sessionKey)?.creationError?.errorType,
			sendMessageCalls: agent.sendMessageCalls.length,
		}, {
			completed: { result: 'error', errorType: 'modelSelectionFailed', failureStage: 'modelSelection' },
			failed: { errorType: 'modelSelectionFailed', failureStage: 'modelSelection', msg: 'unknown model' },
			creationErrorType: 'modelSelectionFailed',
			sendMessageCalls: 0,
		});
	});

	test('emits result=error when a queued sendMessage rejects', async () => {
		setupSession(true, undefined, true);
		agent.sendMessage = async () => { throw new Error('boom'); };

		const setAction: ChatAction = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Queued,
			id: 'q-err',
			message: { text: 'queued message', origin: { kind: MessageKind.User } },
		};
		stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
		sideEffects.handleAction(defaultChatUri, setAction);

		await new Promise(r => setTimeout(r, 10));

		const events = completedEvents();
		assert.strictEqual(events.length, 1);
		assert.strictEqual((events[0].data as Record<string, unknown>).result, 'error');
		assert.strictEqual((events[0].data as Record<string, unknown>).messageOriginKind, 'inline');
		assert.strictEqual((telemetry.events.find(event => event.eventName === 'agentHost.userMessageSent')?.data as Record<string, unknown>).messageOriginKind, 'inline');
		assert.deepStrictEqual(sentEvents().map(event => ({
			turnId: event.data?.turnId,
			messageActorKind: event.data?.messageActorKind,
			source: event.data?.source,
		})), [{
			turnId: (events[0].data as Record<string, unknown>).turnId,
			messageActorKind: 'user',
			source: 'queued',
		}]);
	});

	test('captures interactionMode for queued turns', () => {
		setupSession();
		setSessionConfig({ mode: 'autopilot' });

		const setAction: ChatAction = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Queued,
			id: 'q-mode',
			message: { text: 'queued message', origin: { kind: MessageKind.User } },
		};
		stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 1 });
		sideEffects.handleAction(defaultChatUri, setAction);
		const turnId = stateManager.getActiveTurnId(defaultChatUri);
		assert.ok(turnId);

		setSessionConfig({ mode: 'interactive' });
		fire(chatTurnComplete(turnId, 1000));

		assert.strictEqual((completedEvents()[0].data as Record<string, unknown>).interactionMode, 'autopilot');
	});

	test('captures queued context when the queued turn is admitted', () => {
		sinon.stub(agent, 'id').value('codex');
		setupSession();
		let account: ICodexAccountState = { usageSource: 'openai', status: 'signedOut' };
		agent.captureTurnTelemetryContext = () => ({ codex: getCodexAccountTelemetryContext(account, undefined, undefined) });
		startTurn('first');
		const setAction: ChatAction = {
			type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id: 'queued',
			message: { text: 'queued message', origin: { kind: MessageKind.User } },
		};
		stateManager.dispatchClientAction(defaultChatUri, setAction, { clientId: 'test', clientSeq: 2 });
		sideEffects.handleAction(defaultChatUri, setAction);
		account = { usageSource: 'openai', status: 'signedIn', authType: 'chatgpt', planType: 'plus' };
		fire(chatTurnComplete('first', 1));
		const queuedTurnId = stateManager.getActiveTurnId(defaultChatUri);
		assert.ok(queuedTurnId);
		account = { usageSource: 'openai', status: 'error' };
		fire(chatTurnComplete(queuedTurnId, 1));
		assert.deepStrictEqual(completedEvents().map(event => Object.fromEntries(Object.entries(event.data as object).filter(([key]) => key.startsWith('chatgpt')))), [
			{ chatgptAccountState: 'signedOut', chatgptWeeklyQuotaState: 'unavailable', chatgptFiveHourQuotaState: 'unavailable' },
			{ chatgptAccountState: 'signedIn', chatgptPlanTier: 'plus', chatgptWeeklyQuotaState: 'missing', chatgptFiveHourQuotaState: 'missing' },
		]);
	});

	test('emits a single turnCompleted when both the client cancel and a follow-up agent signal arrive', () => {
		// Some agents emit a `ChatTurnCancelled` signal in response to
		// `abortSession`; the tracker must dedup across the client-cancel
		// path and the agent-progress signal path.
		setupSession();
		startTurn('turn-1');

		sideEffects.handleAction(defaultChatUri, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'turn-1',
			duration: 1000,
		});
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 });

		assert.strictEqual(completedEvents().length, 1);
	});
});
