/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { CapturingTelemetryService as PlatformCapturingTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { TelemetryTrustedValue } from '../../../telemetry/common/telemetryUtils.js';
import { AgentSession, IAgent } from '../../common/agent.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind, type IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { getTelemetryChatSessionId } from '../../common/agentTelemetryCorrelation.js';
import { withMcpServerSourceMeta } from '../../common/meta/mcpCustomizationMeta.js';
import { CustomizationType, McpServerStatus, SessionInputRequestKind, type McpServerCustomization } from '../../common/state/protocol/state.js';
import { ActionType, type ChatAction } from '../../common/state/sessionActions.js';
import { chatToolCallComplete, chatToolCallReady, chatToolCallStart, chatTurnComplete } from '../common/chatActionBuilders.js';
import { buildDefaultChatUri, buildSubagentChatUri, MessageKind, SessionStatus, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, type ToolCallContributor, type ToolCallResult } from '../../common/state/sessionState.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../common/agentHostCheckpointService.js';
import { IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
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
import { AgentHostClientConnectionService, IAgentHostClientConnectionService, type IAgentHostClientConnectionSource } from '../../node/agentHostClientConnectionService.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';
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
import { FakeChangesetService } from '../common/fakeChangesetService.js';

class CapturingTelemetryService extends PlatformCapturingTelemetryService {
	constructor() {
		super({ captureErrors: true, distinguishErrors: true });
	}
}

/**
 * Integration tests covering the {@link AgentHostToolCallTracker} as it is
 * driven through {@link AgentSideEffects}. These exercise the full wiring
 * (tool-call start stamping, completion emission, dedup and the in-flight
 * leak guard) so we cover both the tracker and its integration with the
 * side-effect dispatch in one place.
 */
suite('AgentSideEffects — tool call telemetry', () => {

	const disposables = new DisposableStore();
	let stateManager: AgentHostStateManager;
	let agent: MockAgent;
	let sideEffects: AgentSideEffects;
	let telemetry: CapturingTelemetryService;
	let clientConnectionService: AgentHostClientConnectionService;

	const sessionUri = AgentSession.uri('mock', 'session-1');
	const sessionKey = sessionUri.toString();
	const defaultChatUri = buildDefaultChatUri(sessionUri);

	function setupSession(): void {
		stateManager.createSession({
			resource: sessionKey,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.dispatchServerAction(sessionKey, { type: ActionType.SessionReady });
	}

	function startTurn(turnId: string, text = 'hello', modelId?: string, clientContext?: IAgentHostClientTelemetryContext): void {
		const action: ChatAction = {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: '2025-01-01T00:00:00.000Z',
			message: { text, origin: { kind: MessageKind.User }, model: modelId ? { id: modelId } : undefined },
		};
		stateManager.dispatchClientAction(defaultChatUri, action, { clientId: 'test', clientSeq: 1 });
		sideEffects.handleAction(defaultChatUri, action, 'test', clientContext);
	}

	function fire(action: ChatAction): void {
		agent.fireProgress({ kind: 'action', resource: URI.parse(defaultChatUri), action });
	}

	function toolStart(turnId: string, toolCallId: string, toolName: string, contributor?: ToolCallContributor): void {
		fire(chatToolCallStart(turnId, toolCallId, toolName, toolName, { contributor }));
	}

	function toolComplete(turnId: string, toolCallId: string, result: ToolCallResult): void {
		fire(chatToolCallComplete(turnId, toolCallId, result));
	}

	function completeTurn(turnId: string): void {
		fire(chatTurnComplete(turnId, 1000));
	}

	function registerClientConnection(clientId: string, initiallyConnected: boolean): (connected: boolean) => void {
		let connected = initiallyConnected;
		const source: IAgentHostClientConnectionSource = {
			hasSeenClient: candidate => candidate === clientId,
			isClientConnected: candidate => connected && candidate === clientId,
			isLocalClient: () => false,
			usesLegacyChatUris: () => false,
			getConnectedClientTransportCounts: () => connected ? new Map([[clientId, 1]]) : new Map(),
			requestWorkspaceTrust: async () => false,
			requestMcpAuthentication: async () => false,
		};
		disposables.add(clientConnectionService.registerSource(source));
		return value => connected = value;
	}

	function toolEvents(): { eventName: string; data: Record<string, unknown> }[] {
		return telemetry.events
			.filter(e => e.eventName === 'languageModelToolInvoked')
			.map(e => {
				const data = e.data as Record<string, unknown>;
				return {
					eventName: e.eventName,
					data: {
						...data,
						invocationTimeMs: data.invocationTimeMs === undefined
							? undefined
							: typeof data.invocationTimeMs === 'number' && data.invocationTimeMs >= 0,
						model: data.model instanceof TelemetryTrustedValue ? { trusted: true, value: data.model.value } : data.model,
					},
				};
			});
	}

	function agentHostToolEvents(): { eventName: string; data: Record<string, unknown> }[] {
		return telemetry.events
			.filter(e => e.eventName === 'agentHost.toolInvoked')
			.map(e => {
				const data = e.data as Record<string, unknown>;
				return {
					eventName: e.eventName,
					data: {
						...data,
						invocationTimeMs: data.invocationTimeMs === undefined
							? undefined
							: typeof data.invocationTimeMs === 'number' && data.invocationTimeMs >= 0,
						model: data.model instanceof TelemetryTrustedValue ? { trusted: true, value: data.model.value } : data.model,
					},
				};
			});
	}

	function stalledEvents(): { eventName: string; data: Record<string, unknown> }[] {
		return telemetry.events
			.filter(e => e.eventName === 'agentHost.toolCallStalled')
			.map(e => {
				const data = e.data as Record<string, unknown>;
				return {
					eventName: e.eventName,
					data: { ...data, stalledTimeMs: typeof data.stalledTimeMs === 'number' && data.stalledTimeMs >= 0 },
				};
			});
	}

	function stalledCompletionEvents(): { eventName: string; data: Record<string, unknown> }[] {
		return telemetry.events
			.filter(e => e.eventName === 'agentHost.stalledToolCallCompleted')
			.map(e => {
				const data = e.data as Record<string, unknown>;
				return {
					eventName: e.eventName,
					data: {
						...data,
						totalTimeMs: typeof data.totalTimeMs === 'number' && data.totalTimeMs >= 0,
						timeAfterStallMs: typeof data.timeAfterStallMs === 'number' && data.timeAfterStallMs >= 0,
					},
				};
			});
	}

	setup(() => {
		agent = new MockAgent();
		disposables.add(toDisposable(() => agent.dispose()));
		stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const agentList = observableValue<readonly IAgent[]>('agents', [agent]);
		telemetry = new CapturingTelemetryService();

		const logService = new NullLogService();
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
		const sharedLocalTurns = new AgentHostLocalTurns(createTestChatRows(sessionDataService, disposables), logService);
		clientConnectionService = disposables.add(new AgentHostClientConnectionService());
		const worktreeIsolation = createNoopWorktreeIsolation();
		const authenticationService = disposables.add(new AgentHostAuthenticationService(logService));
		const sessionStateStore = createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), sessionDataService);
		const worktreeCleanup = createTestWorktreeCleanupService(disposables, worktreeIsolation);
		const services = new ServiceCollection(
			[IAgentEditAttributionService, new NullAgentEditAttributionService()],
			[IAgentHostAuthenticationService, authenticationService],
			[IAgentHostLocalTurns, sharedLocalTurns],
			[ILogService, logService],
			[IFolderIsolationService, { _serviceBrand: undefined, request: () => { }, onTurnEnd: () => { }, isMoving: () => false, isRequested: () => false } satisfies IFolderIsolationService],
			[IAgentConfigurationService, configService],
			[IAgentHostChangesetService, new FakeChangesetService()],
			[IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE],
			[IAgentHostGitStateService, createNoopGitStateService()],
			[IAgentHostGitService, createNoopGitService()],
			[IDiffComputeService, new InProcessDiffComputeService()],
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
			[IAgentHostClientConnectionService, clientConnectionService],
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
		const chatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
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
		const turnTracker = disposables.add(instantiationService.createInstance(AgentHostTurnTracker));
		services.set(IAgentHostTurnTracker, turnTracker);
		services.set(IAgentHostToolCallTracker, disposables.add(instantiationService.createInstance(AgentHostToolCallTracker)));
		const localCommands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
		services.set(IAgentHostLocalCommands, localCommands);
		// Blocked/unblocked tool-call telemetry is reported by
		// `SessionInputNeededContribution`, so the built-in contributions must be
		// registered for this graph to mirror production wiring.
		services.set(IAgentServiceNextActionPrediction, nullNextActionPrediction);
		disposables.add(registerBuiltInChatContributions(chatContributions));
		sideEffects = disposables.add(instantiationService.createInstance(AgentSideEffects, stateManager, customizationEnablementService, {
			getAgent: () => agent,
			agents: agentList,
			sessionDataService,
			localTurns: sharedLocalTurns,
		}));
		disposables.add(sideEffects.registerProgressListener(agent));
	});

	teardown(() => {
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('emits a successful agent-host tool invocation', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-1', 'bash');
		fire(chatToolCallReady('turn-1', 'tc-1', 'run', { confirmed: ToolCallConfirmationReason.NotNeeded }));
		toolComplete('turn-1', 'tc-1', { success: true, pastTenseMessage: 'ran' });
		completeTurn('turn-1');

		assert.deepStrictEqual(toolEvents(), [{
			eventName: 'languageModelToolInvoked',
			data: {
				result: 'success',
				chatSessionId: sessionKey,
				toolId: 'bash',
				toolExtensionId: undefined,
				toolSourceKind: 'agentHost',
				toolCallId: 'tc-1',
				provider: 'mock',
				invocationTimeMs: true,
				resultSizeInCharacters: 41,
				turnId: 'turn-1',
				model: undefined,
			},
		}]);
		assert.deepStrictEqual(agentHostToolEvents(), [{
			eventName: 'agentHost.toolInvoked',
			data: {
				result: 'success',
				agentSessionId: 'session-1',
				chatSessionId: getTelemetryChatSessionId(defaultChatUri),
				isSubagentSession: false,
				toolId: 'bash',
				toolExtensionId: undefined,
				toolSourceKind: 'agentHost',
				toolCallId: 'tc-1',
				provider: 'mock',
				invocationTimeMs: true,
				resultSizeInCharacters: 41,
				turnId: 'turn-1',
				model: undefined,
				errorCode: undefined,
			},
		}]);
	});

	test('classifies tool calls in subagent chats by subagent kind and reports the phase model', () => {
		setupSession();
		agent.setModels([{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false }]);
		startTurn('turn-1');
		const runSubagentTool = (toolCallId: string, phase?: { subagentKind: 'fusionPhase'; model: string }) => {
			const chatUri = buildSubagentChatUri(sessionUri, toolCallId);
			stateManager.addChat(sessionKey, chatUri, creationTimeChatStorageResource(sessionKey, chatUri, buildDefaultChatUri(sessionKey)));
			agent.fireProgress({ kind: 'subagent_started', chat: URI.parse(defaultChatUri), toolCallId, agentName: 'agent', agentDisplayName: 'Agent', ...phase });
			const turnId = stateManager.getActiveTurnId(chatUri) ?? 'missing-subagent-turn';
			const fireOnChat = (action: ChatAction) => agent.fireProgress({ kind: 'action', resource: URI.parse(chatUri), action });
			fireOnChat(chatToolCallStart(turnId, `${toolCallId}-view`, 'view', 'view'));
			fireOnChat(chatToolCallComplete(turnId, `${toolCallId}-view`, { success: true, pastTenseMessage: 'viewed' }));
			agent.fireProgress({ kind: 'subagent_completed', chat: URI.parse(defaultChatUri), toolCallId });
		};
		runSubagentTool('call-task');
		runSubagentTool('fusion:fusion-1:phase-1', { subagentKind: 'fusionPhase', model: 'gpt-5.5' });
		completeTurn('turn-1');

		assert.deepStrictEqual(agentHostToolEvents().map(({ data }) => ({ toolCallId: data.toolCallId, isSubagentSession: data.isSubagentSession, subagentKind: data.subagentKind, model: data.model })), [
			{ toolCallId: 'call-task-view', isSubagentSession: true, subagentKind: 'task', model: undefined },
			{ toolCallId: 'fusion:fusion-1:phase-1-view', isSubagentSession: true, subagentKind: 'fusionPhase', model: { trusted: true, value: 'gpt-5.5' } },
		]);
	});

	test('attributes tool telemetry to the initiating turn client', () => {
		setupSession();
		const clientContext: IAgentHostClientTelemetryContext = {
			clientType: AgentHostClientType.EditorWindow,
			connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			transportKind: AgentHostTransportKind.MessagePort,
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			machineId: 'client-machine-id',
			devDeviceId: 'client-dev-device-id',
		};
		startTurn('turn-client', 'hello', 'model-a', clientContext);
		toolStart('turn-client', 'tool-client', 'grep');
		toolComplete('turn-client', 'tool-client', { success: true, pastTenseMessage: 'searched' });
		completeTurn('turn-client');

		const event = toolEvents()[0];
		assert.deepStrictEqual({
			initiatorClientType: event.data.initiatorClientType,
			initiatorConnectionKind: event.data.initiatorConnectionKind,
			initiatorTransportKind: event.data.initiatorTransportKind,
			hostLaunchKind: event.data.hostLaunchKind,
			initiatorMachineId: event.data.initiatorMachineId,
			initiatorDevDeviceId: event.data.initiatorDevDeviceId,
		}, {
			initiatorClientType: 'editor_window',
			initiatorConnectionKind: 'remote_extension_host',
			initiatorTransportKind: 'message_port',
			hostLaunchKind: 'vscode_main_process',
			initiatorMachineId: 'client-machine-id',
			initiatorDevDeviceId: 'client-dev-device-id',
		});
	});

	test('emits userCancelled with mcp source kind for a denied mcp tool', () => {
		setupSession();
		stateManager.setSessionCustomizations(sessionKey, [{
			type: CustomizationType.McpServer,
			id: 'c1',
			uri: 'mcp://managed/mail',
			name: 'mail',
			state: { kind: McpServerStatus.Ready },
			_meta: withMcpServerSourceMeta(undefined, 'managed'),
		}]);
		startTurn('turn-1');

		toolStart('turn-1', 'tc-mcp', 'lookup', { kind: ToolCallContributorKind.MCP, customizationId: 'c1' });
		toolComplete('turn-1', 'tc-mcp', { success: false, pastTenseMessage: 'denied', error: { message: 'denied', code: 'denied' } });
		completeTurn('turn-1');

		assert.deepStrictEqual(toolEvents(), [{
			eventName: 'languageModelToolInvoked',
			data: {
				result: 'userCancelled',
				chatSessionId: sessionKey,
				toolId: `sha256:${createHash('sha256').update('lookup').digest('hex')}`,
				toolExtensionId: undefined,
				toolSourceKind: 'mcp',
				mcpSourceKind: 'managed',
				toolCallId: 'tc-mcp',
				provider: 'mock',
				invocationTimeMs: undefined,
				resultSizeInCharacters: 90,
				turnId: 'turn-1',
				model: undefined,
			},
		}]);
		assert.deepStrictEqual(agentHostToolEvents()[0].data, {
			result: 'userCancelled',
			agentSessionId: 'session-1',
			chatSessionId: getTelemetryChatSessionId(defaultChatUri),
			isSubagentSession: false,
			toolId: `sha256:${createHash('sha256').update('lookup').digest('hex')}`,
			toolExtensionId: undefined,
			toolSourceKind: 'mcp',
			mcpSourceKind: 'managed',
			toolCallId: 'tc-mcp',
			provider: 'mock',
			invocationTimeMs: undefined,
			resultSizeInCharacters: 90,
			turnId: 'turn-1',
			model: undefined,
			errorCode: 'denied',
		});
	});

	test('attributes parser-created plugin MCP children to their owning plugin', () => {
		setupSession();
		stateManager.setSessionCustomizations(sessionKey, [{
			type: CustomizationType.Plugin,
			id: 'plugin',
			uri: 'file:///plugins/mail/plugin.json',
			name: 'mail',
			children: [{
				type: CustomizationType.McpServer,
				id: 'plugin-mcp',
				uri: 'file:///plugins/mail/.mcp.json',
				name: 'search',
				state: { kind: McpServerStatus.Ready },
			}],
		}]);
		startTurn('turn-1');

		toolStart('turn-1', 'tc-plugin-mcp', 'search', { kind: ToolCallContributorKind.MCP, customizationId: 'plugin-mcp' });
		toolComplete('turn-1', 'tc-plugin-mcp', { success: true, pastTenseMessage: 'searched' });
		completeTurn('turn-1');

		assert.deepStrictEqual({
			languageModelToolInvoked: toolEvents()[0].data.mcpSourceKind,
			agentHostToolInvoked: agentHostToolEvents()[0].data.mcpSourceKind,
		}, {
			languageModelToolInvoked: 'plugin',
			agentHostToolInvoked: 'plugin',
		});
	});

	test('emits every bounded MCP source kind and omits unknown provenance', () => {
		setupSession();
		const sources = ['user', 'workspace', 'builtin', 'managed', 'account'] as const;
		stateManager.setSessionCustomizations(sessionKey, [
			...sources.map(source => ({
				type: CustomizationType.McpServer,
				id: source,
				uri: `mcp://${source}/server`,
				name: source,
				state: { kind: McpServerStatus.Ready } as const,
				_meta: withMcpServerSourceMeta(undefined, source),
			} satisfies McpServerCustomization)),
			{
				type: CustomizationType.McpServer,
				id: 'unknown',
				uri: 'mcp://unknown/server',
				name: 'unknown',
				state: { kind: McpServerStatus.Ready },
			} satisfies McpServerCustomization,
		]);
		startTurn('turn-1');

		for (const source of [...sources, 'unknown'] as const) {
			toolStart('turn-1', `tc-${source}`, source, { kind: ToolCallContributorKind.MCP, customizationId: source });
			toolComplete('turn-1', `tc-${source}`, { success: true, pastTenseMessage: source });
		}
		completeTurn('turn-1');

		const summarize = (events: { data: Record<string, unknown> }[]) => events.map(event => ({
			toolId: event.data.toolId,
			mcpSourceKind: event.data.mcpSourceKind,
		}));
		const expected = [
			{ toolId: `sha256:${createHash('sha256').update('user').digest('hex')}`, mcpSourceKind: 'user' },
			{ toolId: `sha256:${createHash('sha256').update('workspace').digest('hex')}`, mcpSourceKind: 'workspace' },
			{ toolId: 'builtin', mcpSourceKind: 'builtin' },
			{ toolId: `sha256:${createHash('sha256').update('managed').digest('hex')}`, mcpSourceKind: 'managed' },
			{ toolId: `sha256:${createHash('sha256').update('account').digest('hex')}`, mcpSourceKind: 'account' },
			{ toolId: `sha256:${createHash('sha256').update('unknown').digest('hex')}`, mcpSourceKind: undefined },
		];
		assert.deepStrictEqual({
			languageModelToolInvoked: summarize(toolEvents()),
			agentHostToolInvoked: summarize(agentHostToolEvents()),
		}, {
			languageModelToolInvoked: expected,
			agentHostToolInvoked: expected,
		});
	});

	test('emits client source kind for a client-contributed tool', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-client', 'run_tests', { kind: ToolCallContributorKind.Client, clientId: 'client-1' });
		fire(chatToolCallReady('turn-1', 'tc-client', 'run tests', { confirmed: ToolCallConfirmationReason.NotNeeded }));
		toolComplete('turn-1', 'tc-client', { success: true, pastTenseMessage: 'ran tests' });
		completeTurn('turn-1');

		assert.deepStrictEqual(toolEvents(), [{
			eventName: 'languageModelToolInvoked',
			data: {
				result: 'success',
				chatSessionId: sessionKey,
				toolId: `sha256:${createHash('sha256').update('run_tests').digest('hex')}`,
				toolExtensionId: undefined,
				toolSourceKind: 'client',
				toolCallId: 'tc-client',
				provider: 'mock',
				invocationTimeMs: true,
				resultSizeInCharacters: 47,
				turnId: 'turn-1',
				model: undefined,
			},
		}]);
	});

	test('reports calls to tools the session does not offer apart from built-in failures', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-invented', 'view_range');
		toolComplete('turn-1', 'tc-invented', { success: false, pastTenseMessage: 'failed', error: { message: 'Tool \'view_range\' does not exist.', code: 'toolNotFound' } });
		toolStart('turn-1', 'tc-builtin', 'view');
		toolComplete('turn-1', 'tc-builtin', { success: false, pastTenseMessage: 'failed', error: { message: 'Tool \'view\' does not exist.', code: 'failure' } });
		completeTurn('turn-1');

		assert.deepStrictEqual({
			agentHost: agentHostToolEvents().map(({ data }) => ({ toolId: data.toolId, toolSourceKind: data.toolSourceKind, result: data.result, errorCode: data.errorCode })),
			legacy: toolEvents().map(({ data }) => ({ toolId: data.toolId, toolSourceKind: data.toolSourceKind })),
		}, {
			agentHost: [
				{ toolId: 'sha256:b1b0f926bc4dc5674c68deada71063cce11c72f399077f1252ae347f1939c1e0', toolSourceKind: 'unknown', result: 'error', errorCode: 'toolNotFound' },
				{ toolId: 'view', toolSourceKind: 'agentHost', result: 'error', errorCode: 'failure' },
			],
			legacy: [
				{ toolId: 'sha256:b1b0f926bc4dc5674c68deada71063cce11c72f399077f1252ae347f1939c1e0', toolSourceKind: 'unknown' },
				{ toolId: 'view', toolSourceKind: 'agentHost' },
			],
		});
	});

	test('uses the resolved usage model for an in-flight tool call', () => {
		setupSession();
		agent.setModels([
			{ provider: 'mock', id: 'auto', name: 'Auto', supportsVision: false },
			{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false },
		]);
		startTurn('turn-1', 'hello', 'auto');

		toolStart('turn-1', 'tc-model', 'read_file');
		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { model: 'gpt-5.5' } });
		toolComplete('turn-1', 'tc-model', { success: true, pastTenseMessage: 'read file' });

		assert.deepStrictEqual(toolEvents()[0].data, {
			result: 'success',
			chatSessionId: sessionKey,
			toolId: `sha256:${createHash('sha256').update('read_file').digest('hex')}`,
			toolExtensionId: undefined,
			toolSourceKind: 'agentHost',
			toolCallId: 'tc-model',
			invocationTimeMs: undefined,
			provider: 'mock',
			resultSizeInCharacters: 47,
			turnId: 'turn-1',
			model: { trusted: true, value: 'gpt-5.5' },
		});
	});

	test('uses a resolved usage model received before the tool call starts', () => {
		setupSession();
		agent.setModels([{ provider: 'mock', id: 'gpt-5.5', name: 'GPT 5.5', supportsVision: false }]);
		startTurn('turn-1');

		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { model: 'gpt-5.5' } });
		toolStart('turn-1', 'tc-model', 'read_file');
		toolComplete('turn-1', 'tc-model', { success: true, pastTenseMessage: 'read file' });

		assert.deepStrictEqual(toolEvents()[0].data.model, { trusted: true, value: 'gpt-5.5' });
	});

	test('waits for a resolved usage model received after tool completion', () => {
		setupSession();
		agent.setModels([{ provider: 'mock', id: 'claude-sonnet', name: 'Claude Sonnet', supportsVision: false }]);
		startTurn('turn-1');

		toolStart('turn-1', 'tc-model', 'read_file');
		toolComplete('turn-1', 'tc-model', { success: true, pastTenseMessage: 'read file' });
		assert.strictEqual(toolEvents().length, 0);
		fire({ type: ActionType.ChatUsage, turnId: 'turn-1', usage: { model: 'claude-sonnet' } });

		assert.deepStrictEqual(toolEvents()[0].data.model, { trusted: true, value: 'claude-sonnet' });
	});

	test('includes result content in the serialized result size', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-read', 'read_file');
		toolComplete('turn-1', 'tc-read', {
			success: true,
			pastTenseMessage: 'read files',
			content: [{ type: ToolResultContentType.Text, text: 'alpha\nbeta' }],
		});
		completeTurn('turn-1');

		assert.deepStrictEqual(toolEvents()[0].data.resultSizeInCharacters, 97);
	});

	test('only accepts contributor refinements that preserve execution ownership', async () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-mcp-ready', 'lookup');
		agent.fireProgress({
			kind: 'pending_confirmation',
			chat: URI.parse(defaultChatUri),
			state: {
				status: ToolCallStatus.PendingConfirmation,
				toolCallId: 'tc-mcp-ready',
				toolName: 'lookup',
				displayName: 'Lookup',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'mcp-1' },
				invocationMessage: 'Looking up metadata',
				toolInput: '{}',
			},
		});
		toolStart('turn-1', 'tc-late-client', 'run_tests');
		agent.fireProgress({
			kind: 'pending_confirmation',
			chat: URI.parse(defaultChatUri),
			state: {
				status: ToolCallStatus.PendingConfirmation,
				toolCallId: 'tc-late-client',
				toolName: 'run_tests',
				displayName: 'Run Tests',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-1' },
				invocationMessage: 'Running tests',
				toolInput: '{}',
			},
		});
		await timeout(0);
		toolComplete('turn-1', 'tc-mcp-ready', { success: true, pastTenseMessage: 'looked up metadata' });
		toolComplete('turn-1', 'tc-late-client', { success: true, pastTenseMessage: 'ran tests' });
		completeTurn('turn-1');

		assert.deepStrictEqual(toolEvents().map(event => event.data.toolSourceKind), ['mcp', 'agentHost']);
	});

	test('excludes pending confirmation time from invocation timing', () => runWithFakedTimers({}, async () => {
		setupSession();
		startTurn('turn-1');
		toolStart('turn-1', 'tc-confirm-timing', 'write');
		fire(chatToolCallReady('turn-1', 'tc-confirm-timing', 'Write file', { confirmationTitle: 'Write file' }));
		await timeout(10_000);

		const confirmed: ChatAction = {
			type: ActionType.ChatToolCallConfirmed,
			turnId: 'turn-1',
			toolCallId: 'tc-confirm-timing',
			approved: true,
			confirmed: ToolCallConfirmationReason.UserAction,
		};
		stateManager.dispatchClientAction(defaultChatUri, confirmed, { clientId: 'test', clientSeq: 2 });
		sideEffects.handleAction(defaultChatUri, confirmed);
		await timeout(25);
		toolComplete('turn-1', 'tc-confirm-timing', { success: true, pastTenseMessage: 'wrote file' });
		completeTurn('turn-1');

		const event = telemetry.events.find(event => event.eventName === 'languageModelToolInvoked');
		const invocationTimeMs = (event?.data as { invocationTimeMs?: number } | undefined)?.invocationTimeMs;
		assert.deepStrictEqual({
			isMeasured: typeof invocationTimeMs === 'number',
			excludesConfirmationDelay: typeof invocationTimeMs === 'number' && invocationTimeMs < 1000,
		}, {
			isMeasured: true,
			excludesConfirmationDelay: true,
		});
	}));

	test('emits error for a failure without a cancellation code', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-err', 'bash');
		toolComplete('turn-1', 'tc-err', { success: false, pastTenseMessage: 'boom', error: { message: 'bridge call \'session_effect\' failed to schedule: GenericFailure', code: 'failure' } });
		completeTurn('turn-1');

		assert.deepStrictEqual({
			legacy: toolEvents()[0].data,
			agentHost: agentHostToolEvents()[0].data,
			agentHostLevel: telemetry.events.find(event => event.eventName === 'agentHost.toolInvoked')?.level,
		}, {
			legacy: {
				result: 'error',
				chatSessionId: sessionKey,
				toolId: 'bash',
				toolExtensionId: undefined,
				toolSourceKind: 'agentHost',
				toolCallId: 'tc-err',
				provider: 'mock',
				invocationTimeMs: undefined,
				resultSizeInCharacters: 146,
				turnId: 'turn-1',
				model: undefined,
			},
			agentHost: {
				result: 'error',
				agentSessionId: 'session-1',
				chatSessionId: getTelemetryChatSessionId(defaultChatUri),
				isSubagentSession: false,
				toolId: 'bash',
				toolExtensionId: undefined,
				toolSourceKind: 'agentHost',
				toolCallId: 'tc-err',
				provider: 'mock',
				invocationTimeMs: undefined,
				resultSizeInCharacters: 146,
				turnId: 'turn-1',
				model: undefined,
				errorCode: 'failure',
			},
			agentHostLevel: 'usage',
		});
	});

	test('emits a single event when a tool completion is duplicated', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-dup', 'bash');
		toolComplete('turn-1', 'tc-dup', { success: true, pastTenseMessage: 'ran' });
		toolComplete('turn-1', 'tc-dup', { success: true, pastTenseMessage: 'ran' });
		completeTurn('turn-1');

		assert.deepStrictEqual({
			legacyEvents: toolEvents().length,
			agentHostEvents: agentHostToolEvents().length,
		}, {
			legacyEvents: 1,
			agentHostEvents: 1,
		});
	});

	test('drops an in-flight tool call when the turn is cancelled before completion', () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-inflight', 'bash');
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 });
		// A late completion after the turn ended must not emit: the start entry
		// was cleared, so there is no timing to report.
		toolComplete('turn-1', 'tc-inflight', { success: true, pastTenseMessage: 'ran' });

		assert.strictEqual(toolEvents().length, 0);
	});

	test('emits once when a tool confirmation remains blocked', () => runWithFakedTimers({}, async () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-confirm', 'write');
		fire(chatToolCallReady('turn-1', 'tc-confirm', 'Write file', { confirmationTitle: 'Write file' }));
		fire(chatToolCallReady('turn-1', 'tc-confirm', 'Write file', { confirmationTitle: 'Write file' }));

		await timeout(5 * 60 * 1000);

		assert.deepStrictEqual(stalledEvents(), [{
			eventName: 'agentHost.toolCallStalled',
			data: {
				provider: 'mock',
				agentSessionId: 'session-1',
				isSubagentSession: false,
				blockerKind: SessionInputRequestKind.ToolConfirmation,
				toolCallId: 'tc-confirm',
				toolId: `sha256:${createHash('sha256').update('write').digest('hex')}`,
				toolSourceKind: 'agentHost',
				executorClientConnectionState: undefined,
				stalledTimeMs: true,
			},
		}]);
	}));

	test('replaces confirmation tracking with client execution tracking', () => runWithFakedTimers({}, async () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-client-stall', 'run_tests', { kind: ToolCallContributorKind.Client, clientId: 'client-1' });
		fire(chatToolCallReady('turn-1', 'tc-client-stall', 'Run tests', { confirmationTitle: 'Run tests' }));
		fire({
			type: ActionType.ChatToolCallConfirmed,
			turnId: 'turn-1',
			toolCallId: 'tc-client-stall',
			approved: true,
			confirmed: ToolCallConfirmationReason.UserAction,
		});

		await timeout(5 * 60 * 1000);

		assert.deepStrictEqual(stalledEvents(), [{
			eventName: 'agentHost.toolCallStalled',
			data: {
				provider: 'mock',
				agentSessionId: 'session-1',
				isSubagentSession: false,
				blockerKind: SessionInputRequestKind.ToolClientExecution,
				toolCallId: 'tc-client-stall',
				toolId: `sha256:${createHash('sha256').update('run_tests').digest('hex')}`,
				toolSourceKind: 'client',
				executorClientConnectionState: 'unknown',
				stalledTimeMs: true,
			},
		}]);
	}));

	test('reports a disconnected client tool executor', () => runWithFakedTimers({}, async () => {
		registerClientConnection('client-1', false);

		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-disconnected', 'run_tests', { kind: ToolCallContributorKind.Client, clientId: 'client-1' });
		fire(chatToolCallReady('turn-1', 'tc-disconnected', 'Run tests', { confirmed: ToolCallConfirmationReason.NotNeeded }));

		await timeout(5 * 60 * 1000);

		assert.strictEqual(stalledEvents()[0].data.executorClientConnectionState, 'disconnected');
	}));

	test('does not emit after a client tool completes or its turn is cancelled', () => runWithFakedTimers({}, async () => {
		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-complete', 'run_tests', { kind: ToolCallContributorKind.Client, clientId: 'client-1' });
		fire(chatToolCallReady('turn-1', 'tc-complete', 'Run tests', { confirmed: ToolCallConfirmationReason.NotNeeded }));
		toolComplete('turn-1', 'tc-complete', { success: true, pastTenseMessage: 'ran tests' });

		toolStart('turn-1', 'tc-cancel', 'write');
		fire(chatToolCallReady('turn-1', 'tc-cancel', 'Write file', { confirmationTitle: 'Write file' }));
		fire({ type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 1000 });

		await timeout(5 * 60 * 1000);

		assert.deepStrictEqual(stalledEvents(), []);
		assert.deepStrictEqual(stalledCompletionEvents(), []);
	}));

	test('emits when a stalled client tool later completes', () => runWithFakedTimers({}, async () => {
		const setClientConnected = registerClientConnection('client-1', true);

		setupSession();
		startTurn('turn-1');

		toolStart('turn-1', 'tc-recovered', 'run_tests', { kind: ToolCallContributorKind.Client, clientId: 'client-1' });
		fire(chatToolCallReady('turn-1', 'tc-recovered', 'Run tests', { confirmed: ToolCallConfirmationReason.NotNeeded }));

		await timeout(5 * 60 * 1000);
		setClientConnected(false);
		toolComplete('turn-1', 'tc-recovered', { success: true, pastTenseMessage: 'ran tests' });

		assert.deepStrictEqual(stalledCompletionEvents(), [{
			eventName: 'agentHost.stalledToolCallCompleted',
			data: {
				provider: 'mock',
				agentSessionId: 'session-1',
				isSubagentSession: false,
				blockerKind: SessionInputRequestKind.ToolClientExecution,
				toolCallId: 'tc-recovered',
				toolId: `sha256:${createHash('sha256').update('run_tests').digest('hex')}`,
				toolSourceKind: 'client',
				executorClientConnectionState: 'connected',
				result: 'success',
				totalTimeMs: true,
				timeAfterStallMs: true,
			},
		}]);
	}));
});
