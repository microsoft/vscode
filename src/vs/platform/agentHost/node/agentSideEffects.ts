/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getTelemetryChatSessionId } from '../common/agentTelemetryCorrelation.js';
import { readUsageInfoMeta } from '../common/meta/agentUsageMeta.js';
import { withAgentUtilityModelMeta } from '../common/meta/agentModelResponsesMeta.js';
import { getErrorCode, getErrorMessage } from '../../../base/common/errors.js';
import { isThenable, RunOnceScheduler } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { LRUCache, NKeyMap } from '../../../base/common/map.js';
import { equals } from '../../../base/common/objects.js';
import { autorun, IObservable, IReader } from '../../../base/common/observable.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { hasKey } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostChangesetService } from '../common/agentHostChangesetService.js';
import { IAgentHostCheckpointService } from '../common/agentHostCheckpointService.js';
import { IAgentHostChatContributions, type ISendTurnMessageOptions } from '../common/agentHostChatContributionsService.js';
import { captureCredentialSource, type IAgentHostCredentialSource } from '../common/agentHostCredentials.js';
import { AgentHostClientType } from '../common/agentHostClientInfo.js';
import { resolveAgentMessageProvenance } from '../common/agentMessageProvenance.js';
import { getPendingSteeringMessages } from '../common/agentSessionMessage.js';
import { isRenameChatTool } from '../common/serverToolNames.js';
import { type AgentHostPrewarmSkipReason, type CodexModelProvider, AgentHostLaunchKind, createUnknownAgentHostClientTelemetryContext, type IAgentHostClientTelemetryContext } from '../common/agentHostTelemetry.js';
import { AgentApprovalRequirement, AgentModelSourceUnavailableError, AgentPermissionKind, AgentSession, AgentSignal, CODEX_AGENT_PROVIDER_ID, IAgent, IAgentChatContext, IAgentToolPendingConfirmationSignal, resolveSubagentChatParent, type AgentSubagentKind, type IAgentTurnModelDecision, type AgentSubagentTaskModelSource, type IAgentModelCallCompletedSignal, type IAgentModelCallFinishedSignal, type IAgentPrewarmClaim, type IAgentSubagentStartedSignal } from '../common/agent.js';
import { readCodexSessionModel, withCodexSessionModel } from '../common/meta/codexSessionModel.js';
import { isPresentationOnlyToolCall, readToolCallMeta, toToolCallMeta } from '../common/meta/agentToolCallMeta.js';
import { isAgentMergeMessage } from '../common/meta/agentMergeMessageMeta.js';
import { AgentSystemNotificationKind, readAgentSystemNotificationMeta, toAgentSystemNotificationMeta } from '../common/meta/agentSystemNotificationMeta.js';
import { isModelRouterModelId, modelRouterNameFromModelId } from '../common/modelRouter.js';
import { modelRouterWorkspaceSituation, summarizeModelRouterAttachments, type IModelRouterSituation } from '../common/modelRouterSituation.js';
import { readAgentChatInputResponseMeta } from '../common/meta/agentChatInputResponseMeta.js';
import { readAgentPermissionResponseMeta } from '../common/meta/agentPermissionResponseMeta.js';
import { readMcpServerSource, type McpServerSource } from '../common/meta/mcpCustomizationMeta.js';

import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AgentHostOverlapProviderPreparationConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { AgentHostOverlapProviderPreparationSettingId } from '../common/agentService.js';
import { AgentHostSettingExperimentTrigger } from './agentHostSettingExperimentTrigger.js';
import { ISessionDataService } from '../common/sessionDataService.js';
import { getSessionPullRequestUrl, SessionConfigKey } from '../common/sessionConfigKeys.js';
import { getEffectiveChatConfig, withChatSchemaDefaults } from '../common/sessionConfigProperties.js';
import { ChatProvidersConfigKey, chatProvidersRootConfigSchema } from '../common/agentHostChatProviders.js';
import { resolveChatAttachment } from '../common/state/chatAttachmentContext.js';
import { buildOpenSessionLinkForChat } from '../common/openSessionLink.js';
import { McpServerStatus, ToolCallContributorKind, type AgentInfo, type AgentSelection, type ModelSelection, type SessionActiveClient } from '../common/state/protocol/state.js';
import { CustomizationEnablementKind, type CustomizationEnablement } from '../common/state/protocol/channels-session/state.js';
import { ActionType, isChatAction, StateAction, type ChatDeltaAction, type ChatReasoningAction, type ChatResponsePartAction, type ChatToolCallCompleteAction, type ChatToolCallResultConfirmedAction, type ChatToolCallStartAction, type ChatTurnStartedAction } from '../common/state/sessionActions.js';
import {
	createErrorResponsePart,
	getErrorResponsePart,
	getToolFileEdits,
	getInlineToolInput,
	isAhpChatChannel,
	mergeLogicalTurnUsage,
	MessageAttachmentKind,
	MessageKind,
	PendingMessageKind,
	ResponsePartKind,
	ROOT_STATE_URI,
	SessionLifecycle,
	CustomizationType,
	ToolCallStatus,
	ToolCallCancellationReason,
	ToolCallConfirmationReason,
	ToolResultContentType,
	type ErrorInfo,
	type ISessionWithDefaultChat,
	type Message,
	type MessageAttachment,
	type URI as ProtocolURI,
	type ResponsePart,
	type ToolCallResult,
	type ToolResultContent,
	type Turn,
	type UsageInfo,
	type Customization,
	type McpServerCustomization,
	type PluginCustomization,
	type SkillCustomization,
	type ToolCallContributor,
	type IModelRoutedInfo,
} from '../common/state/sessionState.js';
import { AhpErrorCodes } from '../common/state/sessionProtocol.js';
import { AgentHostInputRequestTracker } from './agentHostInputRequestTracker.js';
import { AgentHostLocalTurns } from './agentHostLocalTurns.js';
import { IAgentHostSessionTitleController } from './agentHostSessionTitleController.js';
import { AgentHostStateManager, resolveChatStateForUri } from './agentHostStateManager.js';
import { IAgentConfigurationService, isChatConfigCompletion } from './agentConfigurationService.js';
import { IAgentHostSessionStateStore } from '../common/agentHostSessionStateStore.js';
import { createAgentChatContext, getSessionChatsForFanOut } from './agentChatContext.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { IAgentHostManagedSettingsService } from './agentHostManagedSettingsService.js';
import { AgentHostTelemetryReporter, getMessageOriginTelemetryKind, type ModelRouterOutcome, IAgentHostTelemetryReporter, type AgentHostMessageOriginTelemetryKind, type AgentHostTurnFailureStage, type AgentHostTurnResult, type IAgentHostTurnFailure } from './agentHostTelemetryReporter.js';
import { AgentHostToolCallTracker, IAgentHostToolCallTracker } from './agentHostToolCallTracker.js';
import { updateAgentHostTelemetryLevelFromConfig } from './agentHostTelemetryService.js';
import { getApplicableTurnModel, getConfiguredSessionMode, getModelTelemetryContext, getTurnTelemetryContext } from './agentHostTurnTelemetryContext.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from './agentHostTurnTracker.js';
import { IAgentHostTurnService } from './agentHostTurnService.js';
import type { IAgentHostCustomizationEnablementService } from './agentHostCustomizationEnablementService.js';
import './localCommands/localChatCommands.contribution.js';
import { SessionPermissionManager, type IToolApprovalEvent } from './sessionPermissions.js';
import { stripProxyErrorMarker, toChatErrorMeta, tryParseForwardedChatError } from './shared/proxyChatError.js';
import { IAgentHostPeerChatPersistenceService } from './agentHostPeerChatStore.js';
import { publishedCustomizationEnablement, targetForMcpServer, targetForMcpSkill, targetForPlugin } from './shared/customizationEnablementGate.js';
import { sessionReducer } from '../common/state/sessionReducers.js';
import { IAgentHostWorktreeIsolation } from './shared/worktreeIsolation.js';
import { getAdmittedOriginatingTrigger } from './shared/delegatedMessageAttribution.js';
import { IAgentHostWorktreeCleanupService } from './agentHostWorktreeCleanupService.js';
import { IAgentHostChatOwnershipService, mintSubagentChatUri } from './agentHostChatOwnershipService.js';

/**
 * Options for constructing an {@link AgentSideEffects} instance.
 */
export interface IAgentSideEffectsOptions {
	/** Resolve the agent responsible for a given session URI. */
	/** Resolves the agent of `chat` of `session`, or the session's agent when no chat is given. */
	readonly getAgent: (session: ProtocolURI, chat?: ProtocolURI) => IAgent | undefined;
	/** Observable set of registered agents. Triggers `root/agentsChanged` when it changes. */
	readonly agents: IObservable<readonly IAgent[]>;
	/** Session data service for cleaning up per-session data on disposal. */
	readonly sessionDataService: ISessionDataService;
	/** Registry that persists host-injected `/rename` and `!command` turns. */
	readonly localTurns: AgentHostLocalTurns;
	/**
	 * Host-owned working-directory resolution hook, awaited before the agent's
	 * first send so the session's working directory (an isolated worktree created
	 * on the first send, or the picked folder) is resolved before the agent
	 * materializes and its cwd is locked. Resolves to the working directories to
	 * hand the agent (index 0 = process root), or `undefined` for workspace-less
	 * sessions. `onResolved` allows checkpoints to start before base-branch persistence.
	 * Provided by {@link AgentService}.
	 */
	readonly resolveWorkingDirectoryBeforeSend?: (params: { session: ProtocolURI; chat: ProtocolURI; turnId: string; prompt: string; credentials?: IAgentHostCredentialSource; agentMergeTurn?: boolean; onResolved?: (workingDirectories: readonly URI[]) => void }) => Promise<readonly URI[] | undefined>;
	/** Announces a provisional session whose turn was cancelled before reaching its agent, which never materialized it. */
	readonly announceUnsentProvisionalSession?: (params: { session: ProtocolURI; workingDirectories: readonly URI[] | undefined }) => void;
	/** Resolves a referenced chat's turns, hydrating its owning session when needed. */
	readonly resolveChatAttachmentTurns?: (resource: ProtocolURI) => Promise<readonly Turn[]>;
	/** Resolves the recorded owner of a chat that may not be loaded. */
	/** Process launcher used when client-origin metadata is unavailable. */
	readonly hostLaunchKind?: AgentHostLaunchKind;
}

/** A signal that was deferred because its subagent session does not exist yet. */
interface IPendingSubagentSignal {
	readonly signal: AgentSignal;
	readonly agent: IAgent;
}

const MAX_PENDING_SUBAGENT_SIGNALS = 1000;
const MAX_FAILED_SUBAGENT_ROUTES = 1000;
const SUBAGENT_START_TIMEOUT = 30_000;

class PendingSubagentSignals extends Disposable {
	readonly entries: IPendingSubagentSignal[] = [];
	failed = false;
	private readonly timeout: RunOnceScheduler;

	constructor(readonly parentChatUri: ProtocolURI, readonly parentSession: ProtocolURI | undefined, onTimeout: () => void) {
		super();
		this.timeout = this._register(new RunOnceScheduler(onTimeout, SUBAGENT_START_TIMEOUT));
		this.timeout.schedule();
	}

	take(): IPendingSubagentSignal[] {
		this.timeout.cancel();
		return this.entries.splice(0);
	}

	override dispose(): void {
		this.failed = true;
		const entries = this.take();
		super.dispose();
		for (const { signal, agent } of entries) {
			if (signal.kind === 'pending_confirmation') {
				agent.respondToPermissionRequest(signal.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
			}
		}
	}
}

interface ISubagentSessionRef {
	readonly parentChatUri: ProtocolURI;
	readonly immediateParentChatUri: ProtocolURI | undefined;
	readonly toolCallId: string;
	readonly sessionUri: ProtocolURI;
	readonly chatUri: ProtocolURI;
	readonly turnStopWatch: StopWatch;
	readonly taskModelSource: AgentSubagentTaskModelSource | undefined;
	readonly subagentKind: AgentSubagentKind | undefined;
	readonly model: string | undefined;
}

interface ISubagentParentTurnTelemetryContext {
	readonly parentTurnId: string | undefined;
	readonly parentClientContext: IAgentHostClientTelemetryContext | undefined;
	readonly messageOriginKind: AgentHostMessageOriginTelemetryKind;
	/** Hierarchy edge; set only when the immediate parent chat has an active turn, else omitted. */
	readonly correlatedParentTurnId: string | undefined;
	readonly initiatorClientId: string | undefined;
}

interface ICustomizationEnablementCandidate {
	readonly customization: PluginCustomization | McpServerCustomization | SkillCustomization;
	readonly owningPluginUri?: string;
}

const MAX_SUPERSEDED_CUSTOMIZATION_PUBLISH_RETRIES = 3;

function getCustomizationEnablementCandidates(customizations: readonly Customization[] | undefined, mcpServerOwners?: ReadonlyMap<string, string>): readonly ICustomizationEnablementCandidate[] {
	const candidates: ICustomizationEnablementCandidate[] = [];
	for (const customization of customizations ?? []) {
		if (customization.type === CustomizationType.Plugin) {
			candidates.push({ customization });
			for (const child of customization.children ?? []) {
				if (child.type === CustomizationType.McpServer) {
					candidates.push({ customization: child, owningPluginUri: customization.uri });
				}
			}
		} else if (customization.type === CustomizationType.McpServer) {
			candidates.push({ customization, owningPluginUri: mcpServerOwners?.get(customization.name) });
		} else if (customization.type === CustomizationType.Directory) {
			for (const child of customization.children ?? []) {
				if (child.type === CustomizationType.McpServer) {
					// Directory containers do not own durable plugin keys. Their
					// MCP children therefore use the unowned `mcpServers#<name>` key.
					candidates.push({ customization: child });
				}
			}
		}
	}
	for (const candidate of [...candidates]) {
		if (candidate.customization.type === CustomizationType.McpServer) {
			for (const skill of candidate.customization.children ?? []) {
				candidates.push({ customization: skill });
			}
		}
	}
	return candidates;
}

function getMcpSourceKind(customizations: readonly Customization[] | undefined, contributor: ToolCallContributor | undefined): McpServerSource | undefined {
	if (contributor?.kind !== ToolCallContributorKind.MCP) {
		return undefined;
	}
	const candidate = getCustomizationEnablementCandidates(customizations)
		.find(candidate => candidate.customization.id === contributor.customizationId);
	if (candidate?.customization.type !== CustomizationType.McpServer) {
		return undefined;
	}
	return readMcpServerSource(candidate.customization) ?? (candidate.owningPluginUri !== undefined ? 'plugin' : undefined);
}

type AgentSignalTurnIdRouting = 'preserve' | 'remap';

interface IResumedTurnExecution {
	readonly duration: number;
	readonly usage: UsageInfo | undefined;
	readonly stopWatch: StopWatch;
}

/** Routes a tool call's confirmation to its agent. */
interface IToolCallRoute {
	readonly agentId: string;
	/** Set while the user is being asked. Managed asks never seed grants or auto-approve. */
	readonly confirmation?: { readonly signal: IAgentToolPendingConfirmationSignal; readonly sessionKey: ProtocolURI; readonly turnId: string };
}

/** The host's verdict on a confirmation before the user is asked. */
interface IHostPermissionDecision {
	readonly denied?: 'snapshot' | 'permissions';
	readonly autoApproval?: ToolCallConfirmationReason;
}

/**
 * Shared implementation of agent side-effect handling.
 *
 * Routes client-dispatched actions to the correct agent backend,
 * restores sessions from previous lifetimes, handles filesystem
 * operations (browse/fetch/write), tracks pending permission requests,
 * and wires up agent progress events to the state manager.
 *
 * Session create/dispose/list and auth are handled by {@link AgentService}.
 */
export class AgentSideEffects extends Disposable {

	/** Maps chat-scoped tool calls to their owning agents and any confirmations awaiting the user. */
	private readonly _toolCallAgents = new Map<string, IToolCallRoute>();
	/** Cancels the in-flight reevaluation of pending confirmations when a newer one starts. */
	private readonly _pendingConfirmationReevaluation = this._register(new MutableDisposable());
	/** Tool entries created for a real permission request before the provider publishes its start. */
	private readonly _permissionToolStarts = new Map<string, string>();
	private readonly _resumedTurnExecutions = new Map<string, IResumedTurnExecution>();
	private _lastAgentInfos: readonly AgentInfo[] = [];

	private readonly _permissionManager: SessionPermissionManager;

	private readonly _subagentChats = new NKeyMap<ISubagentSessionRef, [ProtocolURI, string]>();
	private readonly _cancelledTurnIds = new Map<ProtocolURI, Set<string>>();
	/** Owning session of every chat side effects have seen while it was registered. */
	private readonly _recordedChatOwners = new Map<ProtocolURI, ProtocolURI>();
	/** Owning session of each chat in {@link _cancelledTurnIds}, recorded on cancellation. */
	private readonly _cancelledTurnOwners = new Map<ProtocolURI, ProtocolURI>();
	/** Serializes refreshes per session so state-based deduplication observes the preceding dispatch. */
	private readonly _pendingSessionCustomizationPublishes = new Map<ProtocolURI, Promise<void>>();
	private readonly _pendingMcpServerStarts = new NKeyMap<CancellationTokenSource, [ProtocolURI, string]>();
	private readonly _pendingCustomizationEnablementRefreshes = new Set<ProtocolURI>();
	/** Reports where overlapped and sequential provider preparation diverge. */
	private readonly _overlapExperimentTrigger: AgentHostSettingExperimentTrigger;

	/**
	 * Buffers signals whose `parentToolCallId` references a subagent
	 * whose `subagent_started` signal has not yet been processed. The SDK is
	 * not strict about ordering: an inner `tool_start` can arrive before the
	 * `subagent_started` that creates the child session. Without buffering,
	 * those signals would be dispatched against the parent session and the
	 * UI would render the inner tool calls flat at the top level rather than
	 * grouping them under the subagent. Drained by `_handleSubagentStarted`.
	 *
	 */
	private readonly _pendingSubagentSignals = this._register(new DisposableMap<string, PendingSubagentSignals>());
	private readonly _failedSubagentRoutes = new LRUCache<string, { readonly chat: ProtocolURI; readonly session: ProtocolURI | undefined }>(MAX_FAILED_SUBAGENT_ROUTES);
	private readonly _inputRequestTracker: AgentHostInputRequestTracker;
	/**
	 * Fires with the provider id whenever a turn starts. Surfaced so
	 * process-lifetime background jobs (notably {@link AgentModelRefreshScheduler})
	 * can gate work on real agent usage.
	 */
	readonly onDidStartTurn: Event<string>;
	/** What a model router chose for recent turns, merged into every usage report so the choice persists with the turn. */
	private readonly _routedTurns = new LRUCache<string, IModelRoutedInfo>(200);
	/** The router of recent turns that asked for one and got no pick, kept with the turn's usage the same way. */
	private readonly _unroutedTurns = new LRUCache<string, string>(200);
	constructor(
		private readonly _stateManager: AgentHostStateManager,
		private readonly _customizationEnablementService: IAgentHostCustomizationEnablementService,
		private readonly _options: IAgentSideEffectsOptions,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostChangesetService private readonly _changesets: IAgentHostChangesetService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostCheckpointService private readonly _checkpointService: IAgentHostCheckpointService,
		@IAgentConfigurationService private readonly _agentConfigService: IAgentConfigurationService,
		@IAgentHostChatContributions private readonly _chatContributions: IAgentHostChatContributions,
		@IAgentHostSessionTitleController private readonly _titleController: IAgentHostSessionTitleController,
		@IAgentHostTelemetryReporter private readonly _telemetryReporter: AgentHostTelemetryReporter,
		@IAgentHostTurnTracker private readonly _turnTracker: AgentHostTurnTracker,
		@IAgentHostToolCallTracker private readonly _toolCallTracker: AgentHostToolCallTracker,
		@IAgentHostWorktreeIsolation private readonly _worktree: IAgentHostWorktreeIsolation,
		@IAgentHostWorktreeCleanupService private readonly _worktreeCleanup: IAgentHostWorktreeCleanupService,
		@IAgentHostTurnService private readonly _turnService: IAgentHostTurnService,
		@IAgentHostPeerChatPersistenceService private readonly _chatPersistence: IAgentHostPeerChatPersistenceService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentHostManagedSettingsService private readonly _managedSettingsService: IAgentHostManagedSettingsService,
	) {
		super();
		this.onDidStartTurn = this._turnTracker.onDidStartTurn;
		this._inputRequestTracker = new AgentHostInputRequestTracker(
			this._telemetryReporter,
			undefined,
			(session, turnId) => this._turnTracker.getClientTelemetryContext(session, turnId),
			(session, turnId) => this._turnTracker.getTelemetryContext(session, turnId),
			(session, turnId) => this._turnTracker.getSubagentKind(session, turnId),
		);
		this._permissionManager = this._register(this._instantiationService.createInstance(SessionPermissionManager, this._stateManager, {}));
		this._register(Event.any(this._agentConfigService.onDidRootConfigChange, this._agentConfigService.onDidSessionConfigChange, this._agentConfigService.onDidChatConfigChange)(() => this._queuePendingConfirmationReevaluation()));
		this._register(this._stateManager.onDidSnapshotDefaultChatTitle(event => this._persistDefaultChatTitleSnapshot(event.session, event.chat, event.title)));
		this._register(this._chatContributions.registerHost({
			hostLaunchKind: this._options.hostLaunchKind ?? AgentHostLaunchKind.Unknown,
			sendTurnMessage: options => void this._sendTurnMessage(options),
		}));
		this._overlapExperimentTrigger = this._register(new AgentHostSettingExperimentTrigger(AgentHostOverlapProviderPreparationSettingId, this._agentConfigService, this._telemetryService));
		this._register(this._stateManager.onDidChangeSessionConfig(e => {
			const previousMode = getConfiguredSessionMode(e.previous);
			const currentMode = getConfiguredSessionMode(e.current);
			if (!previousMode || !currentMode || previousMode === currentMode) {
				return;
			}

			const agent = this._options.getAgent(e.session);
			const sessionState = this._stateManager.getSessionState(e.session);
			if (!agent || !sessionState) {
				return;
			}

			this._telemetryReporter.executionModeChanged(agent.id, e.session, previousMode, currentMode, sessionState.turns.length, e.clientContext);
		}));
		this._register(this._stateManager.onDidChangeChatConfig(e => {
			// A chat on another agent overlays that agent's config, never the session's.
			const ownSchema = this._stateManager.getChatOwnConfigSchema(e.chat);
			const sessionConfig = ownSchema ? { schema: ownSchema, values: withChatSchemaDefaults(ownSchema, undefined) } : this._stateManager.getSessionState(e.session)?.config;
			const completeValues = this._agentConfigService.getRootValue(chatProvidersRootConfigSchema, ChatProvidersConfigKey.Enabled) === true;
			const previousMode = getConfiguredSessionMode(sessionConfig && getEffectiveChatConfig(sessionConfig, e.previous, completeValues));
			const currentMode = getConfiguredSessionMode(sessionConfig && getEffectiveChatConfig(sessionConfig, e.current, completeValues));
			const agent = this._options.getAgent(e.session, e.chat);
			if (!previousMode || !currentMode || previousMode === currentMode || !agent) {
				return;
			}
			if (isChatConfigCompletion(e.action)) {
				// Completing a chat's values, or publishing what a default chat takes from its session (whose change is
				// reported for the session), changes no mode.
				return;
			}
			this._telemetryReporter.executionModeChanged(agent.id, e.session, previousMode, currentMode, this._stateManager.getChatState(e.chat)?.turns.length ?? 0, e.clientContext);
		}));
		this._register(this._customizationEnablementService.onDidChange(event => {
			for (const session of event.sessions) {
				const agent = this._options.getAgent(session);
				if (agent === undefined) {
					this._pendingCustomizationEnablementRefreshes.add(session);
				} else if (this._stateManager.getSessionState(session)?.customizations !== undefined) {
					this._publishSessionCustomizationsSoon(agent, session);
				}
			}
		}));

		// Whenever the agents observable changes, publish to root state.
		this._register(autorun(reader => {
			const agents = this._options.agents.read(reader);
			this._publishAgentInfos(agents, reader);
			this._publishPendingCustomizationEnablementRefreshes();
		}));

		// Owners recorded for teardown follow a chat whose owner changed, so cleaning up a session reaches the chats it owns now.
		this._register(this._chatOwnership.onDidChangeChatOwner(({ chat, current }) => {
			if (this._recordedChatOwners.has(chat)) {
				this._recordedChatOwners.set(chat, current);
			}
			if (this._cancelledTurnOwners.has(chat)) {
				this._cancelledTurnOwners.set(chat, current);
			}
		}));

		this._register(this._stateManager.onDidRemoveSession(session => {
			for (const [chat, owner] of [...this._recordedChatOwners]) {
				if (owner === session) {
					this._recordedChatOwners.delete(chat);
				}
			}
		}));

		// Observe envelopes for side effects that must include server-dispatched
		// actions, which bypass handleAction.
		this._register(this._stateManager.onDidEmitEnvelope(envelope => {
			const action = envelope.action;
			if (action.type === ActionType.SessionCustomizationToggled && !envelope.rejectionReason) {
				const sessionState = this._stateManager.getSessionState(envelope.channel);
				const mcpServerOwners = this._options.getAgent(envelope.channel)?.getMcpServerOwners?.(URI.parse(envelope.channel));
				const candidates = getCustomizationEnablementCandidates(sessionState?.customizations, mcpServerOwners);
				const customization = candidates.find(candidate => candidate.customization.id === action.id);
				if (customization === undefined) {
					// Toggle actions target entries from the immediately preceding
					// session snapshot. A removed entry cannot be re-enabled, so
					// this stale action is harmless but should remain diagnosable.
					this._logService.warn(`[AgentSideEffects] Ignoring customization toggle for missing ${action.id} in ${envelope.channel}`);
				} else {
					this._recordCustomizationEnablement(envelope.channel, customization, action.enablement);
				}
			}
			if (isAhpChatChannel(envelope.channel) && isChatAction(envelope.action)) {
				const chatState = this._stateManager.getChatState(envelope.channel);
				const action = envelope.action;
				switch (action.type) {
					case ActionType.ChatTurnStarted: {
						if (envelope.rejectionReason) {
							break;
						}
						const sessionChannel = this._chatOwnership.getChatOwner(envelope.channel);
						const previousTurn = chatState?.turns.at(-1);
						if (sessionChannel !== undefined
							&& !this._stateManager.isEphemeralSession(sessionChannel)
							&& previousTurn
							&& previousTurn.id !== action.turnId
							&& getErrorResponsePart(previousTurn)?.resumable === true) {
							void this._checkpointService.discardTurnStartCheckpoint(URI.parse(sessionChannel), URI.parse(envelope.channel), previousTurn.id).catch(error => {
								this._logService.warn(`[AgentSideEffects] Failed to discard checkpoint for superseded resumable turn ${previousTurn.id}`, error);
							});
						}
						break;
					}
					case ActionType.ChatInputRequested: {
						const turnId = chatState?.activeTurn?.id;
						const owner = this._chatOwnership.getChatOwner(envelope.channel);
						const provider = owner === undefined ? undefined : this._options.getAgent(owner, envelope.channel)?.id;
						if (turnId && provider && owner !== undefined) {
							this._inputRequestTracker.inputRequested(provider, envelope.channel, owner, turnId, action.request);
						}
						break;
					}
					case ActionType.ChatInputCompleted:
						this._inputRequestTracker.inputCompleted(envelope.channel, action, chatState);
						break;
					case ActionType.ChatTurnComplete:
					case ActionType.ChatTurnCancelled:
					case ActionType.ChatError:
						this._inputRequestTracker.clearTurn(envelope.channel, action.turnId);
						break;
					case ActionType.ChatTruncated:
						this._inputRequestTracker.clearChat(envelope.channel);
						break;
				}
				if (envelope.action.type === ActionType.ChatTurnCancelled) {
					// The cancelled turn is tracked under its owner, so it is cleared with that session.
					const sessionChannel = this._sessionOf(envelope.channel);
					if (sessionChannel === undefined) {
						this._logService.trace(`[AgentSideEffects] Ignoring cancellation of turn ${envelope.action.turnId} on ${envelope.channel}: unknown chat owner`);
					} else {
						let turnIds = this._cancelledTurnIds.get(envelope.channel);
						if (!turnIds) {
							turnIds = new Set();
							this._cancelledTurnIds.set(envelope.channel, turnIds);
						}
						turnIds.add(envelope.action.turnId);
						this._cancelledTurnOwners.set(envelope.channel, sessionChannel);
						void this._checkpointService.discardTurnStartCheckpoint(URI.parse(sessionChannel), URI.parse(envelope.channel), envelope.action.turnId).catch(() => undefined);
					}
				}
			}
			if (!envelope.origin && (envelope.action.type === ActionType.ChatToolCallComplete || envelope.action.type === ActionType.ChatToolCallResultConfirmed) && !isPresentationOnlyToolCall(envelope.action)) {
				const action = envelope.action;
				// Chat-action envelopes are emitted on the chat channel URI;
				// agents are keyed by session URI, so resolve back to the
				// owning session before notifying the agent. Pass the chat URI
				// alongside so agents that track peer chats can route correctly.
				const sessionChannel = isAhpChatChannel(envelope.channel) ? this._chatOwnership.getChatOwner(envelope.channel) : undefined;
				if (sessionChannel !== undefined) {
					this._notifyClientToolCallComplete(sessionChannel, envelope.channel, action, 'server-envelope');
				}
			}
			if (!envelope.origin && envelope.action.type === ActionType.SessionActiveClientRemoved) {
				this._removeActiveClient(envelope.channel, envelope.action.clientId);
			}
			// A chat joining the catalog changes the session's authoritative
			// membership, so every already-contributing client is re-fanned-out
			// over the new set. Handled here (not `handleAction`) because every
			// chat-membership path (createChat, spawned/restored subagent)
			// funnels through this server-dispatched action.
			if (envelope.action.type === ActionType.SessionChatAdded) {
				for (const activeClient of this._stateManager.getSessionState(envelope.channel)?.activeClients ?? []) {
					this._fanOutActiveClient(envelope.channel, activeClient);
				}
			}
			const envelopeSession = this._sessionOf(envelope.channel);
			if (envelopeSession === undefined) {
				this._logService.trace(`[AgentSideEffects] No owner recorded for ${envelope.channel}; skipping contributions for ${envelope.action.type}`);
				return;
			}
			this._chatContributions.didDispatchAction({
				channel: envelope.channel,
				session: envelopeSession,
				action: envelope.action,
				...(this._stateManager.getActionCredentialSource(envelope) ? { credentials: this._stateManager.getActionCredentialSource(envelope) } : {}),
				...(envelope.origin !== undefined ? { origin: envelope.origin } : {}),
				...(envelope.rejectionReason !== undefined ? { rejectionReason: envelope.rejectionReason } : {}),
			});
		}));
	}

	private _chatContext(session: ProtocolURI, chat: ProtocolURI): IAgentChatContext {
		return createAgentChatContext(this._stateManager, this._authenticationService, session, chat, this._chatOwnership.resolveChatStorageResource(session, chat), this._sessionStateStore.peek(URI.parse(session)));
	}

	/**
	 * The owning session's last host-published customization snapshot,
	 * including user enablement toggles. `undefined` means the host has not
	 * published a snapshot yet — distinct from an empty list, since the
	 * provider must reconcile against its own state rather than treat "no
	 * snapshot" as "no customizations".
	 */
	private _hostCustomizations(session: ProtocolURI): readonly Customization[] | undefined {
		return this._stateManager.getSessionState(session)?.customizations;
	}

	/** Hands a client's contribution to each exact chat Agent Host owns. */
	private _fanOutActiveClient(session: ProtocolURI, activeClient: SessionActiveClient): void {
		if (!this._options.getAgent(session)) {
			return;
		}
		const chats = getSessionChatsForFanOut(this._stateManager, session);
		if (!chats) {
			this._logService.warn(`[AgentSideEffects] Skipping active-client fan-out for session without host state: session=${session}, clientId=${activeClient.clientId}`);
			return;
		}
		const hostCustomizations = this._hostCustomizations(session);
		for (const chat of chats) {
			const agent = this._options.getAgent(session, chat.toString());
			if (!agent) {
				continue;
			}
			const handle = agent.getOrCreateActiveClient(chat, this._chatContext(session, chat.toString()), {
				clientId: activeClient.clientId,
				displayName: activeClient.displayName,
			}, hostCustomizations);
			handle.tools = activeClient.tools;
			handle.customizations = activeClient.customizations ?? [];
		}
	}

	private _removeActiveClient(session: ProtocolURI, clientId: string): void {
		for (const chat of getSessionChatsForFanOut(this._stateManager, session) ?? []) {
			this._options.getAgent(session, chat.toString())?.removeActiveClient(chat, this._chatContext(session, chat.toString()), clientId);
		}
	}

	/**
	 * Publishes agent descriptors using the last known model lists.
	 */
	private _publishAgentInfos(agents: readonly IAgent[], reader?: IReader): void {
		// Managed-policy denials affect advertising, not routing to existing chats.
		const deniedHarnesses = this._managedSettingsService.policy.read(reader).deniedHarnesses;
		const infos: AgentInfo[] = agents.filter(a => !deniedHarnesses.has(a.id)).map(a => {
			const d = a.getDescriptor();
			const protectedResources = a.getProtectedResources(reader);
			const models = reader ? a.models.read(reader) : a.models.get();
			const utilityModel = reader ? a.utilityModel?.read(reader) : a.utilityModel?.get();
			const customizations = a.getCustomizations?.();
			const agentMeta = withAgentUtilityModelMeta(undefined, utilityModel);
			return {
				provider: d.provider, displayName: d.displayName, description: d.description, models: models.map(m => ({
					id: m.id,
					provider: m.provider,
					name: m.name,
					maxContextWindow: m.maxContextWindow,
					maxOutputTokens: m.maxOutputTokens,
					maxPromptTokens: m.maxPromptTokens,
					supportsVision: m.supportsVision,
					policyState: m.policyState,
					configSchema: m.configSchema,
					...(m.modelSourceId !== undefined ? { modelSourceId: m.modelSourceId } : {}),
					_meta: m._meta,
				})),
				customizations: customizations?.length ? [...customizations] : undefined,
				protectedResources: protectedResources.length > 0 ? protectedResources : undefined,
				capabilities: d.capabilities ? { ...d.capabilities } : undefined,
				...(agentMeta ? { _meta: agentMeta } : {}),
			};
		});
		if (equals(this._lastAgentInfos, infos)) {
			return;
		}
		this._lastAgentInfos = infos;
		this._stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: infos });
	}

	private async _publishSessionCustomizations(agent: IAgent, session: ProtocolURI, supersededRetries: number): Promise<void> {
		const currentBeforeFetch = this._stateManager.getSessionState(session)?.customizations;
		const defaultChat = this._stateManager.getSessionState(session)?.defaultChat ?? this._chatOwnership.getDefaultChat(session);
		if (defaultChat === undefined) {
			return;
		}
		const chat = URI.parse(defaultChat);
		const customizations = await agent.getChatCustomizations(chat, this._chatContext(session, chat.toString()), currentBeforeFetch);

		// Skip the dispatch when the resolved customizations match what the
		// session state already holds. A single edit under a shared `~/.claude`
		// tree fans out to every open session (and, via the agent-level
		// `onDidCustomizationsChange`, is republished once per session), so
		// without this guard a single change emitted O(N^2) identical
		// `SessionCustomizationsChanged` envelopes. Comparing against the
		// authoritative session state (rather than a side cache) keeps this
		// correct across idle-eviction + restore: a restored session's state
		// starts without customizations, so the first successful refresh always
		// dispatches even if the resolved set matches the prior incarnation.
		// It also needs no cleanup on session teardown. `undefined` (never
		// published) never equals a resolved array, so the initial publish
		// always goes through.
		const current = this._stateManager.getSessionState(session)?.customizations;
		// Agent progress received during the fetch is newer than this snapshot.
		if (current !== currentBeforeFetch) {
			if (supersededRetries < MAX_SUPERSEDED_CUSTOMIZATION_PUBLISH_RETRIES) {
				this._publishSessionCustomizationsSoon(agent, session, supersededRetries + 1);
			}
			return;
		}
		if (current && equals(current, customizations)) {
			return;
		}

		this._stateManager.dispatchServerAction(session, {
			type: ActionType.SessionCustomizationsChanged,
			customizations: [...customizations],
		});
	}

	/** Republishes a session's customizations from its current chats, as after a chat moved into or out of it (Block 4). */
	republishSessionCustomizations(session: ProtocolURI): void {
		const agent = this._options.getAgent(session);
		if (agent && this._stateManager.getSessionState(session)) {
			this._publishSessionCustomizationsSoon(agent, session);
		}
	}

	private _publishSessionCustomizationsSoon(agent: IAgent, session: ProtocolURI, supersededRetries = 0): void {
		const previous = this._pendingSessionCustomizationPublishes.get(session) ?? Promise.resolve();
		const publish = previous.then(() => this._publishSessionCustomizations(agent, session, supersededRetries)).catch(err => {
			this._logService.error('[AgentSideEffects] getChatCustomizations failed', err);
		});
		this._pendingSessionCustomizationPublishes.set(session, publish);
		void publish.finally(() => {
			if (this._pendingSessionCustomizationPublishes.get(session) === publish) {
				this._pendingSessionCustomizationPublishes.delete(session);
			}
		});
	}

	private _publishPendingCustomizationEnablementRefreshes(): void {
		for (const session of this._pendingCustomizationEnablementRefreshes) {
			const agent = this._options.getAgent(session);
			if (agent === undefined) {
				continue;
			}
			this._pendingCustomizationEnablementRefreshes.delete(session);
			this._publishSessionCustomizationsSoon(agent, session);
		}
	}

	private _publishSessionCustomizationsForAgent(agent: IAgent): void {
		for (const session of this._stateManager.getSessionUris()) {
			if (this._options.getAgent(session) === agent) {
				this._publishSessionCustomizationsSoon(agent, session);
			}
		}
	}

	private _publishAllSessionCustomizations(): void {
		for (const session of this._stateManager.getSessionUris()) {
			const agent = this._options.getAgent(session);
			if (agent) {
				this._publishSessionCustomizationsSoon(agent, session);
			}
		}
	}

	// ---- Initialization ----------------------------------------------------

	/**
	 * Initializes async resources (tree-sitter WASM) used for command
	 * auto-approval. Await this before any session events can arrive to
	 * guarantee that auto-approval checks are fully synchronous.
	 */
	initialize(): Promise<void> {
		return this._permissionManager.initialize();
	}

	// ---- Agent registration -------------------------------------------------

	/**
	 * Registers a progress-signal listener on the given agent so that
	 * {@link AgentSignal}s are routed/dispatched through the state manager.
	 * Returns a disposable that removes the listener.
	 */
	registerProgressListener(agent: IAgent): IDisposable {
		const disposables = new DisposableStore();
		disposables.add(agent.onDidChatProgress(signal => {
			this._handleAgentSignal(agent, signal);
		}));
		if (agent.onDidReportProgress) {
			disposables.add(agent.onDidReportProgress(progress => this._stateManager.emitProgress(progress)));
		}
		if (agent.onDidCustomizationsChange) {
			disposables.add(agent.onDidCustomizationsChange(() => {
				this._publishAgentInfos(this._options.agents.get());
				this._publishSessionCustomizationsForAgent(agent);
			}));
		}
		if (agent.authenticationRequired) {
			disposables.add(autorun(reader => {
				const requirement = agent.authenticationRequired?.read(reader);
				if (requirement) {
					this._stateManager.emitAuthRequired(requirement);
				}
			}));
		}
		return disposables;
	}

	/**
	 * Routes a single signal from `agent` to the correct session.
	 *
	 * Action signals with a `parentToolCallId` are routed to the matching
	 * subagent session. If the subagent session does not exist yet (the SDK
	 * can emit an inner `tool_start` before its `subagent_started`), the
	 * signal is buffered in {@link _pendingSubagentSignals} and replayed
	 * once the `subagent_started` arrives.
	 */
	private _handleAgentSignal(agent: IAgent, signal: AgentSignal): void {
		if (signal.kind === 'chat_usage') {
			this._chatContributions.chatUsage(signal);
			return;
		}
		if (signal.kind === 'canvas') {
			this._stateManager.setCanvasState(signal.chat.toString(), signal.resource.toString(), signal.state);
			return;
		}
		if (signal.kind === 'subagent_started') {
			this._handleSubagentStarted(signal);
			this._drainPendingSubagentSignals(signal.chat.toString(), signal.toolCallId);
			return;
		}

		if (signal.kind === 'subagent_resumed') {
			this._resumeSubagentSession(signal.chat.toString(), signal.toolCallId, signal.message);
			return;
		}

		if (signal.kind === 'subagent_completed') {
			this.completeSubagentSession(signal.chat.toString(), signal.toolCallId);
			return;
		}

		if (signal.kind === 'steering_consumed') {
			const channel = signal.chat.toString();
			this._stateManager.dispatchServerAction(channel, {
				type: ActionType.ChatPendingMessageRemoved,
				kind: PendingMessageKind.Steering,
				id: signal.id,
			});
			return;
		}
		const signalResource = signal.kind === 'action' || signal.kind === 'model_call_completed' || signal.kind === 'model_call_finished' ? signal.resource.toString() : signal.chat.toString();
		if (signal.kind === 'action' && !isChatAction(signal.action) && isAhpChatChannel(signalResource)) {
			throw new Error(`Session action ${signal.action.type} must not be dispatched on chat channel ${signalResource}`);
		}
		const sessionKey = signalResource;

		// Route signals with parentToolCallId to the subagent session.
		// Both action signals and pending_confirmation signals can carry
		// a parentToolCallId — for client tools inside a subagent the
		// permission flow fires `pending_confirmation` for an inner tool
		// call, and that signal must be routed to the subagent session
		// (otherwise the resulting ChatToolCallReady would land on the
		// parent session, which has no matching ChatToolCallStart).
		const parentToolCallId = signal.parentToolCallId;
		if (parentToolCallId) {
			if (!this._stateManager.getChatState(sessionKey)) {
				this._logService.warn(`[AgentSideEffects] Dropping ${this._describeSignal(signal)} for disposed parent chat ${sessionKey}`);
				if (signal.kind === 'pending_confirmation') {
					agent.respondToPermissionRequest(signal.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
				}
				return;
			}
			const subagentSession = this._subagentChats.get(sessionKey, parentToolCallId);
			if (subagentSession) {
				const subTurnId = this._stateManager.getActiveTurnId(subagentSession.chatUri);
				if (subTurnId) {
					if (signal.kind === 'model_call_completed') {
						this._recordModelCallCompleted(agent, signal, subagentSession.chatUri, subTurnId, 'remap');
					} else if (signal.kind === 'model_call_finished') {
						this._recordModelCallFinished(signal, subagentSession.chatUri, subTurnId, 'remap');
					} else {
						this._dispatchActionForSession(signal, subagentSession.chatUri, subTurnId, 'remap', agent);
					}
				} else {
					this._logService.error(`[AgentSideEffects] Dropping ${this._describeSignal(signal)} for inactive subagent ${sessionKey}/${parentToolCallId}`);
					if (signal.kind === 'pending_confirmation') {
						agent.respondToPermissionRequest(signal.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
					}
				}
				return;
			}

			const key = `${sessionKey}\0${parentToolCallId}`;
			if (this._failedSubagentRoutes.get(key) !== undefined) {
				if (signal.kind === 'pending_confirmation') {
					agent.respondToPermissionRequest(signal.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
				}
				return;
			}
			const hadPendingSignals = this._pendingSubagentSignals.has(key);
			const buffer = this._getPendingSubagentSignals(sessionKey, parentToolCallId);
			if (buffer.failed) {
				if (signal.kind === 'pending_confirmation') {
					agent.respondToPermissionRequest(signal.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
				}
				return;
			}

			this._logService.trace(`[AgentSideEffects] Buffering ${this._describeSignal(signal)} for pending subagent ${sessionKey}/${parentToolCallId}`);
			buffer.entries.push({ signal, agent });
			if (signal.kind === 'pending_confirmation' && !hadPendingSignals) {
				this._failPendingSubagentSignals(sessionKey, parentToolCallId, 'Permission requested before subagent startup');
			} else if (buffer.entries.length > MAX_PENDING_SUBAGENT_SIGNALS) {
				this._failPendingSubagentSignals(sessionKey, parentToolCallId, 'Too many signals before subagent startup');
			}
			return;
		}

		// Route pending_confirmation signals for tools inside subagent sessions
		// (legacy path for signals without an explicit parentToolCallId — the
		// tool was previously registered under its subagent session key in
		// _toolCallAgents).
		if (signal.kind === 'pending_confirmation') {
			const subagentChatUri = this._findSubagentChatForToolCall(sessionKey, signal.state.toolCallId);
			if (subagentChatUri) {
				const subTurnId = this._stateManager.getActiveTurnId(subagentChatUri) ?? '';
				void this._handleToolReady(signal, subagentChatUri, subTurnId, agent).catch(err => {
					this._logService.error('[AgentSideEffects] _handleToolReady failed', err);
				});
				return;
			}
		}

		if (signal.kind === 'model_call_completed') {
			// Root signals already carry their owning turn, even after that turn ended.
			agent.recordModelCallTurnCorrelation?.(signal.resource, signal.modelCallId, signal.turnId);
		}
		const turnId = this._stateManager.getActiveTurnId(sessionKey);
		if (turnId) {
			if (signal.kind === 'model_call_completed') {
				this._recordModelCallCompleted(agent, signal, sessionKey, turnId, 'preserve');
			} else if (signal.kind === 'model_call_finished') {
				this._recordModelCallFinished(signal, sessionKey, turnId, 'preserve');
			} else {
				this._dispatchActionForSession(signal, sessionKey, turnId, 'preserve', agent);
			}
			return;
		}

		// No active turn on the session. Non-action signals are silently
		// dropped, but action signals can still target session-level state
		// such as customizations, title, or configuration. A turnComplete
		// action also drives post-turn side effects even when the matching
		// turnStarted was not observed by this side-effects instance.
		//
		// pending_confirmation signals must also be handled here: when a
		// hook-triggered continuation runs after the protocol turn has
		// already completed, tool actions are dispatched (below) with an
		// empty turnId. Without this, the pending_confirmation is silently
		// dropped, the permission deferred never resolves, and the session
		// hangs indefinitely.
		if (signal.kind === 'pending_confirmation') {
			void this._handleToolReady(signal, sessionKey, '', agent).catch(err => {
				this._logService.error('[AgentSideEffects] _handleToolReady failed', err);
			});
			return;
		}
		if (signal.kind === 'action') {
			const action = this._withModelRouted(sessionKey, signal.action);
			if (action.type === ActionType.ChatTurnComplete && this._cancelledTurnIds.get(sessionKey)?.has(action.turnId)) {
				this._logService.trace(`[AgentSideEffects] Dropping completion for cancelled turn ${action.turnId} on ${sessionKey}`);
				return;
			}
			const state = this._stateManager.getChatState(sessionKey);
			const steeringMessage = action.type === ActionType.ChatTurnStarted && action.queuedMessageId !== undefined && state
				? getPendingSteeringMessages(state).find(message => message.id === action.queuedMessageId)?.message
				: undefined;
			this._stateManager.dispatchServerAction(sessionKey, action);
			if (action.type === ActionType.ChatTurnStarted && this._stateManager.getActiveTurnId(sessionKey) === action.turnId) {
				// Provider-promoted turns are already running and must not enter the admission/send path again.
				this._trackProviderStartedTurn(agent, sessionKey, action, steeringMessage);
			} else if (action.type === ActionType.ChatTurnComplete) {
				this._runTurnCompleteSideEffects(sessionKey, undefined);
			}
		}
	}

	private _trackProviderStartedTurn(agent: IAgent, channel: ProtocolURI, action: ChatTurnStartedAction, steeringMessage: Message | undefined): void {
		const session = this._chatOwnership.getChatOwner(channel);
		if (session === undefined) {
			return;
		}
		const { model, modelTelemetryKind, modelSelectionKind, autoTier, permissionLevel, interactionMode } = getTurnTelemetryContext(agent, channel, this._chatContext(session, channel), this._agentConfigService.getChatConfigState({ session, chat: channel }), getApplicableTurnModel(agent, this._stateManager.getSessionState(session)?.provider, action.message.model));
		const clientContext = {
			...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown),
			hostLaunchKind: this._options.hostLaunchKind ?? AgentHostLaunchKind.Unknown,
		};
		const freshRequestTrigger = steeringMessage && getAdmittedOriginatingTrigger(steeringMessage, session, channel, action.turnId);
		this._turnTracker.turnStarted(agent, channel, session, action.turnId, model, modelTelemetryKind, modelSelectionKind, permissionLevel, interactionMode, clientContext, undefined, undefined, undefined, getMessageOriginTelemetryKind(action.message, this._stateManager.isEphemeralSession(session)), undefined, URI.parse(channel), this._chatOwnership.getChatParent(channel) !== undefined ? 'task' : undefined, freshRequestTrigger);
		if (autoTier !== undefined) {
			this._turnTracker.updateFusionTelemetry(channel, action.turnId, { autoTier });
		}
		if (steeringMessage) {
			this._turnTracker.markSteering(channel, action.turnId, 'started');
		}
		this._turnTracker.setCurrentStage(channel, action.turnId, 'provider');
	}

	/**
	 * Dispatches a signal to a resolved chat, preserving top-level turn identity or remapping cross-channel subagent actions.
	 */
	private _dispatchActionForSession(signal: AgentSignal, sessionKey: ProtocolURI, turnId: string, turnIdRouting: AgentSignalTurnIdRouting, agent?: IAgent): void {
		if (signal.kind === 'pending_confirmation') {
			if (agent) {
				void this._handleToolReady(signal, sessionKey, turnId, agent).catch(err => {
					this._logService.error('[AgentSideEffects] _handleToolReady failed', err);
				});
			}
			return;
		}
		if (signal.kind !== 'action') {
			return;
		}
		let action = signal.action;
		if (action.type !== ActionType.ChatTruncated && hasKey(action, { turnId: true }) && action.turnId !== turnId) {
			if (turnIdRouting === 'remap') {
				action = { ...action, turnId };
			} else {
				this._logService.trace(`[AgentSideEffects] Dropping stale ${action.type} for ${sessionKey}: producerTurnId=${action.turnId}, activeTurnId=${turnId}`);
				return;
			}
		}
		const attemptUsage = action.type === ActionType.ChatUsage ? action.usage : undefined;
		const resumedExecution = this._resumedTurnExecutions.get(this._resumedTurnExecutionKey(sessionKey, turnId));
		if (resumedExecution) {
			if (action.type === ActionType.ChatUsage) {
				action = { ...action, usage: mergeLogicalTurnUsage(resumedExecution.usage, action.usage) ?? action.usage };
			} else if (action.type === ActionType.ChatTurnComplete || action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatError) {
				action = { ...action, duration: resumedExecution.duration + action.duration };
			}
		}
		action = this._withModelRouted(sessionKey, action);

		if ((action.type === ActionType.ChatToolCallStart || (action.type === ActionType.ChatToolCallReady && action.confirmed === ToolCallConfirmationReason.NotNeeded))
			&& this._permissionToolStarts.get(`${sessionKey}\0${action.toolCallId}`) === action.turnId) {
			this._logService.trace(`[AgentSideEffects] Tool lifecycle already represented by its permission request: ${action.type}, ${action.toolCallId}`);
			return;
		}
		if ((action.type === ActionType.ChatToolCallStart || action.type === ActionType.ChatToolCallReady || action.type === ActionType.ChatToolCallComplete)
			&& isPresentationOnlyToolCall(action)) {
			this._stateManager.dispatchServerAction(sessionKey, action);
			this._turnTracker.markActivity(sessionKey, turnId, action.type);
			if (action.type === ActionType.ChatToolCallStart) {
				this._turnTracker.markFirstProgress(sessionKey, turnId);
			}
			return;
		}
		const toolCallOwner = action.type === ActionType.ChatToolCallStart ? this._sessionOf(sessionKey) : undefined;
		if (action.type === ActionType.ChatToolCallStart && agent && toolCallOwner !== undefined) {
			this._toolCallAgents.set(`${sessionKey}:${action.toolCallId}`, { agentId: agent.id });
			const modelContext = this._turnTracker.getModelTelemetryContext(sessionKey, action.turnId);
			const mcpSourceKind = getMcpSourceKind(this._stateManager.getSessionState(sessionKey)?.customizations, action.contributor);
			// Stamp the tool call start for `languageModelToolInvoked` telemetry.
			// Ready may refine the contributor once the complete tool metadata is
			// available, so the tracker updates the source kind below when needed.
			this._toolCallTracker.toolCallStarted(agent.id, sessionKey, toolCallOwner, action.turnId, action.toolCallId, action.toolName, action.contributor, modelContext?.model, modelContext?.modelTelemetryKind, mcpSourceKind, signal.resource.toString());
		} else if (action.type === ActionType.ChatToolCallReady) {
			const mcpSourceKind = getMcpSourceKind(this._stateManager.getSessionState(sessionKey)?.customizations, action.contributor);
			this._toolCallTracker.toolCallMetadataUpdated(sessionKey, action.toolCallId, action.contributor, mcpSourceKind);
			if (action.confirmed) {
				this._toolCallTracker.toolCallExecutionStarted(sessionKey, action.toolCallId);
			}
		}
		if (action.type === ActionType.ChatUsage) {
			const usageMeta = readUsageInfoMeta(attemptUsage ?? action.usage);
			this._turnTracker.updateDirectUsage(
				sessionKey,
				action.turnId,
				usageMeta.directTurnTokenTotals,
				usageMeta.directCopilotUsage?.totalNanoAiu,
			);
			// Subagent charges are already folded into the parent turn's aggregate.
			if (this._chatOwnership.getChatParent(sessionKey) === undefined) {
				this._turnTracker.updateBilledNanoAiu(sessionKey, action.turnId, usageMeta.copilotUsage?.totalNanoAiu);
			}
			if (agent) {
				this._updateTurnModel(agent, sessionKey, action.turnId, action.usage.model);
			}
		}
		if (action.type === ActionType.ChatResponsePart && action.part.kind === ResponsePartKind.SystemNotification) {
			// Fusion progress milestones name the HydraFusion model the runtime routed the turn with.
			const { kind, fusionModel } = readAgentSystemNotificationMeta(action.part);
			if (kind === AgentSystemNotificationKind.FusionProgress && fusionModel) {
				this._turnTracker.updateFusionTelemetry(sessionKey, action.turnId, { fusionModel });
			}
		}

		const sessionUri = this._sessionOf(sessionKey);
		if (sessionUri === undefined) {
			this._logService.trace(`[AgentSideEffects] No owner recorded for ${sessionKey}; dropping ${action.type}`);
			return;
		}

		// Stamp the subagent chat URI onto the tool call as soon as toolKind
		// is known, so clients get it from the wire instead of deriving it.
		if (
			(action.type === ActionType.ChatToolCallStart || action.type === ActionType.ChatToolCallDelta || action.type === ActionType.ChatToolCallReady)
			&& readToolCallMeta(action).toolKind === 'subagent'
			&& readToolCallMeta(action).subagentChatUri === undefined
		) {
			action = { ...action, _meta: { ...action._meta, subagentChatUri: mintSubagentChatUri(this._chatOwnership, sessionUri, sessionKey, action.toolCallId) } };
		}

		// When a parent tool call has an associated subagent session,
		// preserve the subagent content metadata in the completion result.
		// The SDK's tool_complete provides its own content which would
		// overwrite the ToolResultSubagentContent that was set via
		// ChatToolCallContentChanged while running.
		if (action.type === ActionType.ChatToolCallComplete) {
			const subagent = this._subagentChats.get(sessionKey, action.toolCallId);
			if (subagent) {
				const parentState = this._stateManager.getSessionState(sessionKey);
				const runningContent = this._getRunningToolCallContent(parentState, turnId, action.toolCallId);
				const subagentEntry = runningContent.find(c => hasKey(c, { type: true }) && c.type === ToolResultContentType.Subagent);
				if (subagentEntry) {
					const mergedContent = [...(action.result.content ?? []), subagentEntry];
					const merged: ChatToolCallCompleteAction = { ...action, result: { ...action.result, content: mergedContent } };
					action = merged;
				}

			}
		}

		this._stateManager.dispatchServerAction(sessionKey, action);

		// Any turn-scoped action counts as activity for the hang watchdog: it is
		// proof the agent loop is still alive, even when the action produces
		// nothing visible. Session-scoped actions (title, customizations, MCP
		// state, …) are deliberately excluded — they can arrive while a turn is
		// genuinely stuck and would otherwise mask the hang.
		if (hasKey(action, { turnId: true })) {
			this._turnTracker.markActivity(sessionKey, turnId, action.type);
		}

		// Mark first visible progress for TTFT telemetry. Any of these actions
		// counts as *visible* progress; only some of them advance the user's
		// request. See `isSubstantiveProgress`.
		if (action.type === ActionType.ChatDelta
			|| action.type === ActionType.ChatResponsePart
			|| action.type === ActionType.ChatToolCallStart
			|| action.type === ActionType.ChatReasoning) {
			if (isSubstantiveProgress(action)) {
				this._turnTracker.markFirstSubstantiveProgress(sessionKey, turnId);
			} else {
				this._turnTracker.markFirstProgress(sessionKey, turnId);
			}
		}

		if (action.type === ActionType.ChatToolCallStart) {
			this._turnTracker.toolCallStarted(sessionKey, turnId, action.toolCallId, action.toolName, action.contributor, getMcpSourceKind(this._stateManager.getSessionState(sessionKey)?.customizations, action.contributor));
		} else if (action.type === ActionType.ChatToolCallReady) {
			this._turnTracker.toolCallMetadataUpdated(sessionKey, turnId, action.toolCallId, action.contributor, getMcpSourceKind(this._stateManager.getSessionState(sessionKey)?.customizations, action.contributor));
		}

		// A denied confirmation is a terminal transition to `cancelled`: the
		// reducer ignores any later completion for the call, so drop it from
		// the turn's in-flight set here or a subsequent hang would be reported
		// as `runningTool` for a tool that will never run. Denials reach the
		// host on this path as well as via `handleAction`.
		if (action.type === ActionType.ChatToolCallConfirmed && !action.approved) {
			this._turnTracker.toolCallEnded(sessionKey, turnId, action.toolCallId);
		}

		if (action.type === ActionType.ChatToolCallComplete) {
			this._turnTracker.toolCallEnded(sessionKey, turnId, action.toolCallId);

			// Emit `languageModelToolInvoked` telemetry for the completed tool
			// call. `action.result` carries `success`/`error.code` even after the
			// subagent-content merge above (which only touches `result.content`).
			this._toolCallTracker.toolCallCompleted(sessionKey, action.toolCallId, action.result);

			// A successful background launch can return before its child starts.
			if (!action.result.success) {
				this._pendingSubagentSignals.deleteAndDispose(`${sessionKey}\0${action.toolCallId}`);
			}
			if (getToolFileEdits(action.result).length > 0) {
				const clientContext = this._turnTracker.getClientTelemetryContext(sessionKey, turnId);
				this._changesets.onToolCallEditsApplied(sessionKey, turnId, clientContext);
				if (sessionKey !== sessionUri) {
					this._changesets.onToolCallEditsApplied(sessionUri, turnId, clientContext);
				}
			}
		}

		if (action.type === ActionType.ChatTurnComplete) {
			const clientContext = this._turnTracker.getClientTelemetryContext(sessionKey, turnId);
			this._completeTurn(sessionKey, turnId, 'success');
			this._toolCallTracker.clearSession(sessionKey);
			this._runTurnCompleteSideEffects(sessionKey, turnId, clientContext);
		}

		if (action.type === ActionType.ChatTurnCancelled) {
			const clientContext = this._turnTracker.getClientTelemetryContext(sessionKey, turnId);
			this._completeTurn(sessionKey, turnId, 'cancelled');
			this._toolCallTracker.clearSession(sessionKey);
			this._chatContributions.turnEnd({ session: sessionUri, channel: sessionKey, turnId, reason: { kind: 'cancelled' }, clientContext });
		}

		if (action.type === ActionType.ChatError) {
			const clientContext = this._turnTracker.getClientTelemetryContext(sessionKey, turnId);
			this._completeTurn(sessionKey, turnId, 'error', { stage: 'provider', error: action.part.error });
			this._toolCallTracker.clearSession(sessionKey);
			this._chatContributions.turnEnd({
				session: sessionUri,
				channel: sessionKey,
				turnId,
				reason: { kind: 'error', error: action.part.error, resumable: action.part.resumable === true },
				clientContext
			});
		}
		if (action.type === ActionType.ChatTurnComplete || action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatError) {
			this._resumedTurnExecutions.delete(this._resumedTurnExecutionKey(sessionKey, turnId));
		}
	}

	private _resumedTurnExecutionKey(chat: ProtocolURI, turnId: string): string {
		return `${chat}\0${turnId}`;
	}

	private _recordModelCallCompleted(agent: IAgent, signal: IAgentModelCallCompletedSignal, sessionKey: ProtocolURI, turnId: string, turnIdRouting: AgentSignalTurnIdRouting): void {
		if (signal.turnId !== turnId && turnIdRouting === 'preserve') {
			this._logService.trace(`[AgentSideEffects] Dropping stale model_call_completed for ${sessionKey}: producerTurnId=${signal.turnId}, activeTurnId=${turnId}`);
			return;
		}
		if (turnIdRouting === 'remap') {
			agent.recordModelCallTurnCorrelation?.(signal.resource, signal.modelCallId, turnId, URI.parse(sessionKey));
		}
		this._turnTracker.modelCallCompleted(sessionKey, turnId, signal.modelCallId);
	}

	private _recordModelCallFinished(signal: IAgentModelCallFinishedSignal, sessionKey: ProtocolURI, turnId: string, turnIdRouting: AgentSignalTurnIdRouting): void {
		if (signal.turnId !== turnId && turnIdRouting === 'preserve') {
			this._logService.trace(`[AgentSideEffects] Dropping stale model_call_finished for ${sessionKey}: producerTurnId=${signal.turnId}, activeTurnId=${turnId}`);
			return;
		}
		this._turnTracker.modelCallFinished(sessionKey, turnId, signal.modelCallId, signal.dispatchDurationMs, signal.outcome, signal.containsBuiltInFileEditRequest);
	}

	/**
	 * Records the turn's completion with the tracker. Returns whether a tracked turn
	 * actually ended, so callers can skip end-of-turn side effects for a stale or
	 * duplicate terminal action that ended nothing.
	 */
	private _completeTurn(channel: string, turnId: string, result: AgentHostTurnResult, failure?: IAgentHostTurnFailure): boolean {
		for (const [key, ownerTurnId] of this._permissionToolStarts) {
			if (key.startsWith(`${channel}\0`) && ownerTurnId === turnId) {
				this._permissionToolStarts.delete(key);
			}
		}
		const sessionUri = this._sessionOf(channel);
		const folderCount = (sessionUri === undefined ? undefined : this._agentConfigService.getEffectiveWorkingDirectories(sessionUri))?.length ?? 0;
		return this._turnTracker.turnCompleted(channel, turnId, result, failure, { isMultiRoot: folderCount > 1, folderCount });
	}

	private _runTurnCompleteSideEffects(sessionKey: ProtocolURI, turnId: string | undefined, clientContext?: IAgentHostClientTelemetryContext): void {
		const sessionUri = this._sessionOf(sessionKey);
		if (sessionUri === undefined) {
			this._logService.trace(`[AgentSideEffects] No owner recorded for ${sessionKey}; skipping turn-end contributions`);
			return;
		}
		this._chatContributions.turnEnd({ session: sessionUri, channel: sessionKey, turnId, reason: { kind: 'success' }, clientContext });
	}

	/**
	 * The owning session of a chat channel, or the session channel itself. The
	 * owner is recorded while the chat is registered so late signals for a
	 * removed chat still reach its session.
	 */
	private _sessionOf(channel: ProtocolURI): ProtocolURI | undefined {
		if (!isAhpChatChannel(channel)) {
			return channel;
		}
		const owner = this._chatOwnership.getChatOwner(channel);
		if (owner !== undefined) {
			this._recordedChatOwners.set(channel, owner);
			return owner;
		}
		return this._recordedChatOwners.get(channel);
	}

	private _describeSignal(signal: AgentSignal): string {
		return signal.kind === 'action' ? `action(${signal.action.type})` : signal.kind;
	}

	private _getPendingSubagentSignals(parentChatURI: ProtocolURI, toolCallId: string): PendingSubagentSignals {
		const key = `${parentChatURI}\0${toolCallId}`;
		let buffer = this._pendingSubagentSignals.get(key);
		if (!buffer) {
			buffer = new PendingSubagentSignals(parentChatURI, this._chatOwnership.getChatOwner(parentChatURI), () =>
				this._failPendingSubagentSignals(parentChatURI, toolCallId, 'Timed out waiting for subagent startup'));
			this._pendingSubagentSignals.set(key, buffer);
		}
		return buffer;
	}

	private _failPendingSubagentSignals(parentChatURI: ProtocolURI, toolCallId: string, reason: string): void {
		const key = `${parentChatURI}\0${toolCallId}`;
		if (!this._stateManager.getChatState(parentChatURI)) {
			this._logService.warn(`[AgentSideEffects] ${reason} for disposed parent chat ${parentChatURI}/${toolCallId}`);
			this._failedSubagentRoutes.delete(key);
			this._pendingSubagentSignals.deleteAndDispose(key);
			return;
		}
		if (this._failedSubagentRoutes.get(key) !== undefined || this._pendingSubagentSignals.get(key)?.failed) {
			return;
		}
		this._logService.error(`[AgentSideEffects] ${reason}: ${parentChatURI}/${toolCallId}`);
		// Suppress recent failed routes before denying their permissions, which can emit more signals.
		this._failedSubagentRoutes.set(key, { chat: parentChatURI, session: this._chatOwnership.getChatOwner(parentChatURI) });
		this._pendingSubagentSignals.deleteAndDispose(key);
		const turnId = this._stateManager.getActiveTurnId(parentChatURI);
		if (turnId) {
			this._stateManager.dispatchServerAction(parentChatURI, {
				type: ActionType.ChatResponsePart,
				turnId,
				part: {
					kind: ResponsePartKind.SystemNotification,
					content: localize('agentHost.subagentUnavailable', "A subagent could not be started or resumed. Its pending approval requests were cancelled. Start a new subagent to continue."),
				},
			});
		}
	}

	/**
	 * Replays any signals that were buffered while waiting for
	 * `subagent_started` to create the subagent session. Called immediately
	 * after `_handleSubagentStarted`.
	 */
	private _drainPendingSubagentSignals(parentChatURI: ProtocolURI, parentToolCallId: string): void {
		const key = `${parentChatURI}\0${parentToolCallId}`;
		this._failedSubagentRoutes.delete(key);
		const buffer = this._pendingSubagentSignals.get(key);
		if (!buffer) {
			return;
		}
		const entries = buffer.take();
		this._pendingSubagentSignals.deleteAndDispose(key);
		this._logService.trace(`[AgentSideEffects] Draining ${entries.length} buffered signal(s) for subagent ${parentChatURI}/${parentToolCallId}`);
		for (const { signal, agent } of entries) {
			this._handleAgentSignal(agent, signal);
		}
	}

	// ---- Subagent session management ----------------------------------------

	/**
	 * Starts the subagent turn in response to a `subagent_started` event and
	 * wires the parent tool call to the subagent chat. The subagent chat's
	 * catalog membership is owned by the spawn channel
	 * ({@link AgentService._onChatSpawned}), which the orchestrator applies
	 * before this runs, so this only drives the turn/tracking/parent content
	 * — it does not add the chat.
	 *
	 * `signal.chat` is always the agent's top-level chat: the subagent is
	 * registered (and inner events routed) under it because inner-tool
	 * signals carry the top-level chat as their resource. `signal.parentToolCallId`,
	 * when set, is the tool call one level up from the spawning `toolCallId`
	 * — the tool call in whose (subagent) chat the spawning tool lives — and
	 * is used to route the discovery content block to that immediate parent
	 * chat. Since subagent chats are flat (keyed off the root session), this
	 * one-hop reference resolves the parent chat at any nesting depth.
	 */
	private _handleSubagentStarted(signal: IAgentSubagentStartedSignal): void {
		const chatURI = signal.chat.toString();
		const { toolCallId, agentName, agentDisplayName, agentDescription, taskPrompt, parentToolCallId: spawningToolParentId, taskModelSource, subagentKind, model } = signal;
		const parentSessionUri = this._chatOwnership.getChatOwner(chatURI);
		if (parentSessionUri === undefined) {
			this._logService.warn(`[AgentSideEffects] Ignoring subagent start for unregistered chat ${chatURI}/${toolCallId}`);
			return;
		}
		const subagentChatUri = mintSubagentChatUri(this._chatOwnership, parentSessionUri, chatURI, toolCallId);
		const immediateParentChatUri = spawningToolParentId
			? this._subagentChats.get(chatURI, spawningToolParentId)?.chatUri
			: chatURI;
		const contentChatUri = immediateParentChatUri ?? chatURI;

		const existing = this._subagentChats.get(chatURI, toolCallId);
		if (existing) {
			if (model && model !== existing.model) {
				this._subagentChats.set({ ...existing, model }, chatURI, toolCallId);
			}
			this._resumeSubagentSession(chatURI, toolCallId, taskPrompt ? { text: taskPrompt, origin: { kind: MessageKind.Tool } } : undefined, immediateParentChatUri);
			return;
		}

		this._logService.info(`[AgentSideEffects] Starting subagent turn: ${subagentChatUri} (parent=${chatURI}, toolCallId=${toolCallId})`);

		// Seed the subagent's opening request with the delegated task prompt,
		// supplied by the provider on the `subagent_started` signal.
		const turnId = generateUuid();
		const parentTurnId = this._stateManager.getActiveTurnId(contentChatUri);
		const { parentClientContext, correlatedParentTurnId, initiatorClientId, messageOriginKind } = this._getSubagentParentTurnTelemetryContext(immediateParentChatUri, contentChatUri);
		this._stateManager.dispatchServerAction(subagentChatUri, {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: new Date().toISOString(),
			message: { text: taskPrompt ?? '', origin: { kind: MessageKind.Tool } },
		});
		const agent = this._options.getAgent(parentSessionUri, chatURI.toString());
		if (agent) {
			const interactionMode = getConfiguredSessionMode(this._agentConfigService.getChatConfigState({ session: parentSessionUri, chat: subagentChatUri }));
			const originatingTrigger = immediateParentChatUri ? this._toolCallTracker.getSpawningTrigger(immediateParentChatUri, toolCallId) : undefined;
			this._turnTracker.turnStarted(agent, subagentChatUri, parentSessionUri, turnId, undefined, undefined, 'default', undefined, interactionMode, parentClientContext, initiatorClientId, correlatedParentTurnId, toolCallId, messageOriginKind, taskModelSource, URI.parse(chatURI), subagentKind, originatingTrigger);
			this._turnTracker.setCurrentStage(subagentChatUri, turnId, 'provider');
			this._updateTurnModel(agent, subagentChatUri, turnId, model);
		}

		this._subagentChats.set({ parentChatUri: chatURI, immediateParentChatUri, toolCallId, sessionUri: parentSessionUri, chatUri: subagentChatUri, turnStopWatch: StopWatch.create(false), taskModelSource, subagentKind, model }, chatURI, toolCallId);

		// Dispatch the discovery content on the spawning tool call's own chat; the top-level chat is a no-op when nested.
		if (parentTurnId) {
			const parentState = this._stateManager.getSessionState(contentChatUri);
			const existingContent = this._getRunningToolCallContent(parentState, parentTurnId, toolCallId);
			this._stateManager.dispatchServerAction(contentChatUri, {
				type: ActionType.ChatToolCallContentChanged,
				turnId: parentTurnId,
				toolCallId,
				content: [
					...existingContent,
					{
						type: ToolResultContentType.Subagent,
						resource: subagentChatUri,
						title: agentDisplayName,
						agentName,
						description: agentDescription,
					},
				],
			});
		}
	}

	/**
	 * Gets the current content array from a running tool call, if any.
	 */
	private _getRunningToolCallContent(
		state: ISessionWithDefaultChat | undefined,
		turnId: string,
		toolCallId: string,
	): ToolResultContent[] {
		if (!state?.activeTurn || state.activeTurn.id !== turnId) {
			return [];
		}
		for (const rp of state.activeTurn.responseParts) {
			if (rp.kind === ResponsePartKind.ToolCall && rp.toolCall.toolCallId === toolCallId && rp.toolCall.status === ToolCallStatus.Running) {
				return rp.toolCall.content ? [...rp.toolCall.content] : [];
			}
		}
		return [];
	}

	private _turnDuration(stopWatch: StopWatch | undefined): number {
		const elapsed = stopWatch?.elapsed();
		return typeof elapsed === 'number' && Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
	}

	private _resumeSubagentSession(parentChatURI: ProtocolURI, toolCallId: string, message: Message | undefined, immediateParentChatURI?: ProtocolURI): void {
		const subagent = this._subagentChats.get(parentChatURI, toolCallId);
		if (!subagent) {
			this._failPendingSubagentSignals(parentChatURI, toolCallId, 'Cannot resume unknown subagent');
			return;
		}
		if (this._stateManager.getActiveTurnId(subagent.chatUri)) {
			return;
		}

		const turnId = generateUuid();
		const correlatedParentChatUri = immediateParentChatURI ?? subagent.immediateParentChatUri;
		const parentChatUri = correlatedParentChatUri ?? parentChatURI;
		const { parentClientContext, correlatedParentTurnId, initiatorClientId, messageOriginKind } = this._getSubagentParentTurnTelemetryContext(correlatedParentChatUri, parentChatUri);
		this._logService.info(`[AgentSideEffects] Resuming subagent turn: ${subagent.chatUri} (parent=${parentChatURI}, toolCallId=${toolCallId})`);
		this._stateManager.dispatchServerAction(subagent.chatUri, {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: new Date().toISOString(),
			message: message ?? { text: '', origin: { kind: MessageKind.Tool } },
		});
		const agent = this._options.getAgent(subagent.sessionUri, subagent.chatUri.toString());
		if (agent) {
			const interactionMode = getConfiguredSessionMode(this._agentConfigService.getChatConfigState({ session: subagent.sessionUri, chat: subagent.chatUri }));
			this._turnTracker.turnStarted(agent, subagent.chatUri, subagent.sessionUri, turnId, undefined, undefined, 'default', undefined, interactionMode, parentClientContext, initiatorClientId, correlatedParentTurnId, toolCallId, messageOriginKind, subagent.taskModelSource, URI.parse(parentChatURI), subagent.subagentKind);
			this._turnTracker.setCurrentStage(subagent.chatUri, turnId, 'provider');
			this._updateTurnModel(agent, subagent.chatUri, turnId, subagent.model);
		}
		this._subagentChats.set({ ...subagent, immediateParentChatUri: correlatedParentChatUri, turnStopWatch: StopWatch.create(false) }, parentChatURI, toolCallId);
	}

	private _updateTurnModel(agent: IAgent, chat: ProtocolURI, turnId: string, model: string | undefined): void {
		if (!model) {
			return;
		}
		const modelContext = getModelTelemetryContext(agent, model);
		this._turnTracker.updateModel(chat, turnId, modelContext.model, modelContext.modelTelemetryKind);
		this._toolCallTracker.updateTurnModel(chat, turnId, modelContext.model, modelContext.modelTelemetryKind);
	}

	private _getSubagentParentTurnTelemetryContext(immediateParentChatUri: ProtocolURI | undefined, fallbackParentChatUri: ProtocolURI): ISubagentParentTurnTelemetryContext {
		immediateParentChatUri = immediateParentChatUri && this._turnOwningChat(immediateParentChatUri);
		const parentChatUri = immediateParentChatUri ?? this._turnOwningChat(fallbackParentChatUri);
		const parentTurnId = this._stateManager.getActiveTurnId(parentChatUri);
		const parentSessionUri = this._chatOwnership.getChatOwner(parentChatUri);
		const parentMessageOriginKind = parentTurnId ? this._turnTracker.getMessageOriginKind(parentChatUri, parentTurnId) : undefined;
		return {
			parentTurnId,
			parentClientContext: parentTurnId ? this._turnTracker.getClientTelemetryContext(parentChatUri, parentTurnId) : undefined,
			messageOriginKind: parentMessageOriginKind === 'inline' || (!parentMessageOriginKind && parentSessionUri !== undefined && this._stateManager.isEphemeralSession(parentSessionUri))
				? 'inline'
				: MessageKind.Tool,
			correlatedParentTurnId: immediateParentChatUri ? parentTurnId : undefined,
			initiatorClientId: parentTurnId ? this._turnTracker.getInitiatorClientId(parentChatUri, parentTurnId) : undefined,
		};
	}

	/** A Fusion phase chat only presents part of its parent's turn, so that parent owns the work done in it. */
	private _turnOwningChat(chatUri: ProtocolURI): ProtocolURI {
		if (this._chatOwnership.getChatParent(chatUri) === undefined) {
			return chatUri;
		}
		for (const subagent of this._subagentChats.values()) {
			if (subagent.chatUri === chatUri && subagent.subagentKind === 'fusionPhase') {
				return this._turnOwningChat(subagent.immediateParentChatUri ?? subagent.parentChatUri);
			}
		}
		return chatUri;
	}

	/**
	 * Cancels child executions, retaining reusable routing only when requested by a parent turn cancellation.
	 */
	cancelSubagentSessions(parentChatURI: ProtocolURI, options?: { retainRegistrations: boolean }): void {
		for (const subagent of this._subagentChats.getAll(parentChatURI)) {
			const turnId = this._stateManager.getActiveTurnId(subagent.chatUri);
			if (turnId) {
				this._stateManager.dispatchServerAction(subagent.chatUri, {
					type: ActionType.ChatTurnCancelled,
					turnId,
					duration: this._turnDuration(subagent.turnStopWatch),
				});
				this._completeTurn(subagent.chatUri, turnId, 'cancelled');
			}
			this._toolCallTracker.clearSession(subagent.chatUri);
			this._turnTracker.clearSession(subagent.chatUri);
		}
		if (!options?.retainRegistrations) {
			this._subagentChats.deleteAll(parentChatURI);
		}
		for (const [key, buffer] of this._pendingSubagentSignals) {
			if (buffer.parentChatUri === parentChatURI) {
				this._pendingSubagentSignals.deleteAndDispose(key);
			}
		}
		for (const [key, parent] of [...this._failedSubagentRoutes]) {
			if (parent.chat === parentChatURI) {
				this._failedSubagentRoutes.delete(key);
			}
		}
	}

	/**
	 * Completes the active turn for the subagent associated with a parent tool
	 * call. The chat remains registered so a later steered turn can resume it.
	 */
	completeSubagentSession(parentChatURI: ProtocolURI, toolCallId: string): void {
		const key = `${parentChatURI}\0${toolCallId}`;
		this._failedSubagentRoutes.delete(key);
		this._pendingSubagentSignals.deleteAndDispose(key);

		const subagent = this._subagentChats.get(parentChatURI, toolCallId);
		if (!subagent) {
			return;
		}

		const turnId = this._stateManager.getActiveTurnId(subagent.chatUri);
		if (turnId) {
			this._stateManager.dispatchServerAction(subagent.chatUri, {
				type: ActionType.ChatTurnComplete,
				turnId,
				duration: this._turnDuration(subagent.turnStopWatch),
			});
			this._completeTurn(subagent.chatUri, turnId, 'success');
			this._toolCallTracker.clearSession(subagent.chatUri);
		}
	}

	/**
	 * Removes all subagent chats for a given parent session from the state manager.
	 */
	removeSubagentSessions(parentSession: ProtocolURI): void {
		for (const [chatUri, owner] of [...this._cancelledTurnOwners]) {
			if (owner === parentSession) {
				this._cancelledTurnIds.delete(chatUri);
				this._cancelledTurnOwners.delete(chatUri);
			}
		}

		const parentChatURIs = new Set<ProtocolURI>();
		for (const subagent of this._subagentChats.values()) {
			if (subagent.sessionUri === parentSession) {
				this._stateManager.removeChat(subagent.sessionUri, subagent.chatUri);
				this._toolCallTracker.clearSession(subagent.chatUri);
				this._turnTracker.clearSession(subagent.chatUri);
				parentChatURIs.add(subagent.parentChatUri);
			}
		}
		for (const parentChatURI of parentChatURIs) {
			this._subagentChats.deleteAll(parentChatURI);
		}
		for (const [key, buffer] of this._pendingSubagentSignals) {
			if (buffer.parentSession === parentSession) {
				this._pendingSubagentSignals.deleteAndDispose(key);
			}
		}
		for (const [key, parent] of [...this._failedSubagentRoutes]) {
			if (parent.session === parentSession) {
				this._failedSubagentRoutes.delete(key);
			}
		}
	}

	/**
	 * Drops per-channel telemetry tracking on teardown. In-flight tool calls
	 * and never-completed turns are discarded without reporting, so neither
	 * their tracking maps nor the turn hang watchdog timers outlive the
	 * channel they describe.
	 */
	clearChannelTelemetry(channel: ProtocolURI): void {
		this._toolCallTracker.clearSession(channel);
		this._turnTracker.clearSession(channel);
		for (const key of this._permissionToolStarts.keys()) {
			if (key.startsWith(`${channel}\0`)) {
				this._permissionToolStarts.delete(key);
			}
		}
		const prefix = `${channel}\0`;
		for (const key of this._resumedTurnExecutions.keys()) {
			if (key.startsWith(prefix)) {
				this._resumedTurnExecutions.delete(key);
			}
		}
	}

	clearInputRequestsForSession(session: ProtocolURI): void {
		this._inputRequestTracker.clearAgentSession(session);
	}

	getResumedTurnDuration(channel: ProtocolURI, turnId: string): number | undefined {
		const execution = this._resumedTurnExecutions.get(this._resumedTurnExecutionKey(channel, turnId));
		return execution ? execution.duration + execution.stopWatch.elapsed() : undefined;
	}

	/**
	 * Finds the subagent session that owns a given tool call by checking
	 * whether the tool call was previously registered under a subagent
	 * session key in `_toolCallAgents`. Scoped to subagent sessions owned
	 * by the given parent to avoid cross-session collisions.
	 */
	private _findSubagentChatForToolCall(parentChatURI: ProtocolURI, toolCallId: string): ProtocolURI | undefined {
		for (const subagent of this._subagentChats.getAll(parentChatURI)) {
			if (this._toolCallAgents.has(`${subagent.chatUri}:${toolCallId}`)) {
				return subagent.chatUri;
			}
		}
		return undefined;
	}

	private _toolCallCompletionChat(chatChannel: ProtocolURI): ProtocolURI {
		if (this._chatOwnership.getChatParent(chatChannel) === undefined) {
			return chatChannel;
		}

		for (const subagent of this._subagentChats.values()) {
			if (subagent.chatUri === chatChannel) {
				return this._toolCallCompletionChat(subagent.parentChatUri);
			}
		}

		this._logService.warn(`[AgentSideEffects] Missing parent chat for subagent tool completion: chat=${chatChannel}`);
		return chatChannel;
	}

	/**
	 * Forwards a completed client tool call to the provider.
	 *
	 * `chat` is the host-resolved *routing* target: for a subagent chat, the
	 * ancestor chat whose provider runtime owns the tool call (see
	 * {@link _toolCallCompletionChat}). The context carries the chat the tool
	 * call was actually addressed to, so a provider can recover the spawn edge
	 * via `resolveSubagentChatParent(context)` instead of walking host state.
	 * The two differ only when the addressed chat is a subagent.
	 */
	private _notifyClientToolCallComplete(sessionChannel: ProtocolURI, chatChannel: ProtocolURI, action: ChatToolCallCompleteAction | ChatToolCallResultConfirmedAction, source: 'client-dispatch' | 'server-envelope'): void {
		const { toolCallId } = action;
		const turn = this._stateManager.getChatState(chatChannel)?.activeTurn;
		const part = turn?.id === action.turnId
			? turn.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId)
			: undefined;
		const toolCall = part?.kind === ResponsePartKind.ToolCall ? part.toolCall : undefined;
		if (toolCall?.status === ToolCallStatus.PendingResultConfirmation) {
			this._logService.trace(`[AgentSideEffects] Waiting for tool result confirmation: chat=${chatChannel}, toolCallId=${toolCallId}`);
			return;
		}
		let result: ToolCallResult;
		if (action.type === ActionType.ChatToolCallComplete && !action.requiresResultConfirmation) {
			result = action.result;
		} else {
			if (toolCall?.status === ToolCallStatus.Completed && (action.type === ActionType.ChatToolCallComplete || action.approved)) {
				result = {
					success: toolCall.success,
					pastTenseMessage: toolCall.pastTenseMessage,
					content: toolCall.content,
					structuredContent: toolCall.structuredContent,
					resultMetadata: toolCall.resultMetadata,
					error: toolCall.error,
				};
			} else if (action.type === ActionType.ChatToolCallResultConfirmed && !action.approved && toolCall?.status === ToolCallStatus.Cancelled && toolCall.reason === ToolCallCancellationReason.ResultDenied) {
				result = {
					success: false,
					pastTenseMessage: localize('agentHost.toolResultDenied', "Tool result denied"),
					error: { message: localize('agentHost.toolResultDeniedMessage', "The user denied the tool result."), code: 'tool-result-denied' },
				};
			} else {
				this._logService.trace(`[AgentSideEffects] Not forwarding unconfirmed tool result: chat=${chatChannel}, toolCallId=${toolCallId}, status=${toolCall?.status}`);
				return;
			}
		}
		const completionChat = this._toolCallCompletionChat(chatChannel);
		const agent = this._options.getAgent(sessionChannel, completionChat.toString());
		if (!agent) {
			this._logService.warn(`[AgentSideEffects] No agent for client tool completion: source=${source}, session=${sessionChannel}, chat=${chatChannel}, completionChat=${completionChat}, toolCallId=${toolCallId}`);
			return;
		}
		this._logService.info(`[AgentSideEffects] Forwarding client tool completion: source=${source}, session=${sessionChannel}, chat=${chatChannel}, completionChat=${completionChat}, toolCallId=${toolCallId}, success=${result.success}`);
		agent.onClientToolCallComplete(URI.parse(completionChat), toolCallId, result, this._chatContext(sessionChannel, chatChannel));
	}

	// ---- Side-effect handlers --------------------------------------------------

	/**
	 * Applies host deny rules, then auto-approval as restricted by the signal's {@link AgentApprovalRequirement}.
	 * An undefined `autoApproval` leaves the decision to the user unless denied.
	 * Decides synchronously when neither check needs to await, so those confirmations are not delayed by an extra tick.
	 */
	private _evaluateHostPermission(e: IAgentToolPendingConfirmationSignal, sessionKey: ProtocolURI): IHostPermissionDecision | Promise<IHostPermissionDecision> {
		const approvalEvent: IToolApprovalEvent = {
			toolCallId: e.state.toolCallId,
			toolName: e.state.toolName,
			session: e.chat,
			permissionKind: e.permissionKind,
			permissionPath: e.permissionPath,
			permissionResource: e.permissionResource,
			permissionUrl: e.permissionUrl,
			mcpServerName: e.mcpServerName,
			mcpToolName: e.mcpToolName,
			toolInput: e.shellCommand ?? getInlineToolInput(e.state.toolInput),
			requestSandboxBypass: e.requestSandboxBypass,
			shellLanguage: e.shellLanguage,
			shellReadOnly: e.shellReadOnly,
			approvalRequirement: e.approvalRequirement,
		};
		// A write to a read-only host snapshot under the session attachments dir must be refused when
		// we get an interactive confirmation for it (#331154), so decide this before (and instead of)
		// auto-approval. Providers that auto-approve upstream never raise this signal, so this is not a
		// universal guarantee — the read-only attachment presentation is the primary defense there.
		if (this._permissionManager.isForbiddenSnapshotWrite(approvalEvent, sessionKey)) {
			return { denied: 'snapshot' };
		}
		const decide = (denied: boolean): IHostPermissionDecision | Promise<IHostPermissionDecision> => {
			if (denied) {
				return { denied: 'permissions' };
			}
			// getAutoApproval never approves a managed ask either; deciding here keeps it synchronous.
			if (e.approvalRequirement === AgentApprovalRequirement.Managed) {
				return {};
			}
			return this._permissionManager.getAutoApproval(approvalEvent, sessionKey).then(autoApproval => ({ autoApproval }));
		};
		const denied = this._permissionManager.isDeniedByPermissions(approvalEvent, sessionKey);
		return isThenable(denied) ? denied.then(decide) : decide(denied);
	}

	/**
	 * Handles a `pending_confirmation` signal end-to-end: checks for
	 * auto-approval via the permission manager, and if not auto-approved,
	 * dispatches the `ChatToolCallReady` action with confirmation options
	 * for the client.
	 */
	private async _handleToolReady(e: IAgentToolPendingConfirmationSignal, sessionKey: ProtocolURI, turnId: string, agent: IAgent): Promise<void> {
		const evaluation = this._evaluateHostPermission(e, sessionKey);
		const { denied, autoApproval } = isThenable(evaluation) ? await evaluation : evaluation;
		const activeTurn = this._stateManager.getSessionState(sessionKey)?.activeTurn;
		if (turnId && activeTurn?.id !== turnId) {
			this._logService.warn(`[AgentSideEffects] Rejecting permission after its turn ended: turnId=${turnId}, toolCallId=${e.state.toolCallId}`);
			agent.respondToPermissionRequest(e.state.toolCallId, false, { decisionSource: 'unattended_fallback' });
			return;
		}
		const part = activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === e.state.toolCallId);
		const toolCall = part?.kind === ResponsePartKind.ToolCall ? part.toolCall : undefined;
		if (toolCall
			&& toolCall.status !== ToolCallStatus.Streaming
			&& toolCall.status !== ToolCallStatus.Running
			&& toolCall.status !== ToolCallStatus.PendingConfirmation) {
			const toolCallKey = `${sessionKey}:${e.state.toolCallId}`;
			this._toolCallAgents.delete(toolCallKey);
			this._logService.trace(`[AgentSideEffects] Dropping stale tool ready for ${e.state.toolCallId}: status=${toolCall.status}`);
			return;
		}
		const contributor = e.state.contributor ?? toolCall?.contributor;
		let effective = e;
		const toolCallKey = `${sessionKey}:${e.state.toolCallId}`;
		if (denied) {
			this._logService.warn(denied === 'snapshot'
				? `[AgentSideEffects] Denying write to read-only attachment snapshot: toolCallId=${e.state.toolCallId}`
				: `[AgentSideEffects] Denying tool call by permissions: toolCallId=${e.state.toolCallId}`);
			this._toolCallAgents.delete(toolCallKey);
			agent.respondToPermissionRequest(e.state.toolCallId, false, { decisionSource: 'host_policy' });
			return;
		}
		const clientShouldAutoApprove = autoApproval !== undefined
			&& contributor?.kind === ToolCallContributorKind.Client
			&& !!e.state.confirmationTitle;
		if (!turnId) {
			const approved = autoApproval !== undefined && !clientShouldAutoApprove;
			if (!approved) {
				this._logService.warn(`[AgentSideEffects] Rejecting permission without an active turn: toolCallId=${e.state.toolCallId}`);
			}
			this._toolCallAgents.delete(toolCallKey);
			agent.respondToPermissionRequest(e.state.toolCallId, approved, { decisionSource: approved ? 'host_policy' : 'unattended_fallback' });
			return;
		}
		if (clientShouldAutoApprove) {
			this._toolCallAgents.set(toolCallKey, { agentId: agent.id });
			effective = { ...e, state: { ...e.state, _meta: { ...toolCall?._meta, ...e.state._meta, ...toToolCallMeta({ autoApproveBySetting: true }) } } };
		} else if (autoApproval !== undefined) {
			this._toolCallAgents.delete(toolCallKey);
			agent.respondToPermissionRequest(e.state.toolCallId, true, { decisionSource: 'host_policy' });
			// Strip confirmationTitle so createToolReadyAction emits the
			// auto-approved (no-options) action.
			effective = { ...e, state: { ...e.state, confirmationTitle: undefined } };
		} else if (e.unattended) {
			// Nobody can answer, so hand the request back to the agent instead of showing a confirmation.
			this._toolCallAgents.delete(toolCallKey);
			agent.respondToPermissionRequest(e.state.toolCallId, false, { decisionSource: 'unattended_fallback', userNotAvailable: true });
			// A started call stays `Streaming` until it is ready, and only a ready call takes the failed
			// result the agent reports. A running client tool is one its client executes, so a client tool
			// is left as it is rather than run.
			if (toolCall?.status === ToolCallStatus.Streaming && contributor?.kind !== ToolCallContributorKind.Client) {
				const settled = this._permissionManager.createToolReadyAction({ ...e, state: { ...e.state, confirmationTitle: undefined } }, sessionKey, turnId);
				this._stateManager.dispatchServerAction(sessionKey, settled);
				this._turnTracker.markActivity(sessionKey, turnId, settled.type);
			}
			return;
		} else if (effective.state.confirmationTitle) {
			// Make sure the agent is registered for the eventual `ChatToolCallConfirmed` response.
			this._toolCallAgents.set(toolCallKey, { agentId: agent.id });
		}

		const pathOptions = effective.permissionKind === AgentPermissionKind.Read || effective.permissionKind === AgentPermissionKind.Write
			? await this._permissionManager.getPathConfirmationOptions(effective) : [];
		const readyAction = this._permissionManager.createToolReadyAction(effective, sessionKey, turnId, pathOptions);
		if (!toolCall && effective.state.confirmationTitle && activeTurn?.id === turnId) {
			// Fusion can stage tool-start events, but an approval must be visible
			// immediately. Use the real request identity and the normal lifecycle.
			this._dispatchActionForSession({
				kind: 'action', resource: URI.parse(sessionKey),
				action: {
					type: ActionType.ChatToolCallStart, turnId,
					toolCallId: e.state.toolCallId, toolName: e.state.toolName, displayName: e.state.displayName,
					contributor: effective.state.contributor, intention: effective.state.intention, _meta: effective.state._meta,
				},
			}, sessionKey, turnId, 'preserve', agent);
			this._permissionToolStarts.set(`${sessionKey}\0${e.state.toolCallId}`, turnId);
		}
		const mcpSourceKind = getMcpSourceKind(this._stateManager.getSessionState(sessionKey)?.customizations, readyAction.contributor);
		this._toolCallTracker.toolCallMetadataUpdated(sessionKey, readyAction.toolCallId, readyAction.contributor, mcpSourceKind);
		this._turnTracker.toolCallMetadataUpdated(sessionKey, turnId, readyAction.toolCallId, readyAction.contributor, mcpSourceKind);
		if (readyAction.confirmed) {
			this._toolCallTracker.toolCallExecutionStarted(sessionKey, readyAction.toolCallId);
		}
		// Register the prompt just before publishing it, after the path-option lookup. A client tool's own
		// confirmation gate decides its approval, so a later permission change must not approve it on the host.
		const trackPendingConfirmation = contributor?.kind !== ToolCallContributorKind.Client && !!effective.state.confirmationTitle
			&& this._stateManager.getChatState(sessionKey)?.activeTurn?.id === turnId;
		if (trackPendingConfirmation) {
			this._toolCallAgents.set(toolCallKey, { agentId: agent.id, confirmation: { signal: e, sessionKey, turnId } });
		} else {
			const existing = this._toolCallAgents.get(toolCallKey);
			if (existing?.confirmation) {
				this._toolCallAgents.set(toolCallKey, { agentId: existing.agentId });
			}
		}
		this._stateManager.dispatchServerAction(sessionKey, readyAction);
		// This action is synthesized here rather than routed through
		// `_dispatchActionForSession`, so feed the hang watchdog explicitly.
		this._turnTracker.markActivity(sessionKey, turnId, readyAction.type);
		if (trackPendingConfirmation) {
			this._queuePendingConfirmationReevaluation();
		}
	}

	/** Starts a reevaluation after a configuration change or a new prompt, cancelling one in flight so it never acts on outdated rules. */
	private _queuePendingConfirmationReevaluation(): void {
		const cts = new CancellationTokenSource();
		this._pendingConfirmationReevaluation.value = toDisposable(() => cts.dispose(true));
		void this._reevaluatePendingConfirmations(cts.token).catch(error => {
			this._logService.error('[AgentSideEffects] _reevaluatePendingConfirmations failed', error);
		});
	}

	/** Rechecks outstanding confirmations and only acts on prompts that are still active. */
	private async _reevaluatePendingConfirmations(token: CancellationToken): Promise<void> {
		for (const [key, route] of [...this._toolCallAgents]) {
			if (!route.confirmation) {
				continue;
			}
			const { signal, sessionKey, turnId } = route.confirmation;
			const { toolCallId } = signal.state;
			const { autoApproval } = await this._evaluateHostPermission(signal, sessionKey);
			if (token.isCancellationRequested) {
				return;
			}
			if (this._toolCallAgents.get(key) !== route) {
				continue;
			}
			const activeTurn = this._stateManager.getChatState(sessionKey)?.activeTurn;
			if (activeTurn?.id !== turnId || !activeTurn.responseParts.some(part => part.kind === ResponsePartKind.ToolCall
				&& part.toolCall.toolCallId === toolCallId && part.toolCall.status === ToolCallStatus.PendingConfirmation)) {
				this._toolCallAgents.set(key, { agentId: route.agentId });
				continue;
			}
			if (autoApproval === undefined) {
				continue;
			}
			this._toolCallAgents.delete(key);
			this._logService.trace(`[AgentSideEffects] Auto-approving pending tool call after permission change: toolCallId=${toolCallId}`);
			this._toolCallTracker.toolCallExecutionStarted(sessionKey, toolCallId);
			this._stateManager.dispatchServerAction(sessionKey, { type: ActionType.ChatToolCallConfirmed, turnId, toolCallId, approved: true, confirmed: autoApproval });
			this._turnTracker.markActivity(sessionKey, turnId, ActionType.ChatToolCallConfirmed);
			const agent = this._options.agents.get().find(a => a.id === route.agentId);
			agent?.respondToPermissionRequest(toolCallId, true, { decisionSource: 'host_policy' });
		}
	}

	handleAction(channel: ProtocolURI, action: StateAction, clientId?: string, clientContextOrType: IAgentHostClientTelemetryContext | AgentHostClientType = AgentHostClientType.Unknown, resumedTurn?: Turn, automaticArchive = false, clientSeq?: number, credentials?: IAgentHostCredentialSource, permissionFeedback?: string): void {
		let clientContext = typeof clientContextOrType === 'string'
			? createUnknownAgentHostClientTelemetryContext(clientContextOrType)
			: clientContextOrType;
		if (this._options.hostLaunchKind !== undefined) {
			clientContext = { ...clientContext, hostLaunchKind: this._options.hostLaunchKind };
		}
		const chatChannel = isAhpChatChannel(channel) ? channel : undefined;
		const sessionChannel = this._sessionOf(channel);
		if (sessionChannel === undefined) {
			this._logService.trace(`[AgentSideEffects] No owner recorded for ${channel}; ignoring ${action.type}`);
			return;
		}
		switch (action.type) {
			case ActionType.ChatTurnStarted: {
				if (!chatChannel) {
					throw new Error(`ChatTurnStarted must be handled on an AHP chat channel: ${channel}`);
				}
				this._turnService.handleTurnStarted(channel, action, clientId, clientContext, credentials);
				break;
			}
			case ActionType.ChatTurnResume: {
				if (!chatChannel || !resumedTurn) {
					throw new Error(`ChatTurnResume must be accepted with its previous turn on an AHP chat channel: ${channel}`);
				}
				const agent = this._options.getAgent(sessionChannel, chatChannel);
				if (!agent?.chats.resumeTurn) {
					throw new Error(`ChatTurnResume reached side effects without provider support: ${sessionChannel}`);
				}
				const { model, modelTelemetryKind, modelSelectionKind, autoTier, permissionLevel, interactionMode } = getTurnTelemetryContext(agent, channel, this._chatContext(sessionChannel, channel), this._agentConfigService.getChatConfigState({ session: sessionChannel, chat: channel }), getApplicableTurnModel(agent, this._stateManager.getSessionState(sessionChannel)?.provider, resumedTurn.message.model));
				this._turnTracker.turnStarted(agent, channel, sessionChannel, action.turnId, model, modelTelemetryKind, modelSelectionKind, permissionLevel, interactionMode, clientContext, clientId, undefined, undefined, getMessageOriginTelemetryKind(resumedTurn.message, this._stateManager.isEphemeralSession(sessionChannel)), undefined, URI.parse(channel), this._chatOwnership.getChatParent(channel) !== undefined ? 'task' : undefined);
				if (autoTier !== undefined) {
					this._turnTracker.updateFusionTelemetry(channel, action.turnId, { autoTier });
				}
				this._turnTracker.setCurrentStage(channel, action.turnId, 'provider');
				const key = this._resumedTurnExecutionKey(channel, action.turnId);
				const execution: IResumedTurnExecution = {
					duration: resumedTurn.duration ?? 0,
					usage: resumedTurn.usage,
					stopWatch: StopWatch.create(false),
				};
				this._resumedTurnExecutions.set(key, execution);
				void agent.chats.resumeTurn(
					URI.parse(channel),
					action.turnId,
					{
						...this._chatContext(sessionChannel, channel),
						...(credentials ? { credentials } : {}),
						clientTelemetryContext: clientContext,
						agentMergeTurn: resumedTurn.message.origin.kind === MessageKind.SystemNotification && isAgentMergeMessage(resumedTurn.message),
						sendStageRecorder: this._turnTracker.createProviderStageRecorder(channel, action.turnId),
					},
					clientId,
					clientContext.clientType,
				).catch(error => {
					if (this._resumedTurnExecutions.get(key) !== execution) {
						return;
					}
					const failure = buildTurnFailure('sendMessage', error);
					this._stateManager.dispatchServerAction(channel, {
						type: ActionType.ChatError,
						turnId: action.turnId,
						duration: execution.duration + execution.stopWatch.elapsed(),
						part: createErrorResponsePart(failure.error, true),
					});
					const endedTurn = this._completeTurn(channel, action.turnId, 'error', failure);
					this._toolCallTracker.clearSession(channel);
					// A rejected resume is a terminal outcome like any other failed send, so it
					// reports through the same contract rather than staying invisible.
					if (endedTurn) {
						this._chatContributions.turnEnd({
							session: sessionChannel,
							channel,
							turnId: action.turnId,
							reason: { kind: 'error', error: failure.error, resumable: true },
							clientContext,
						});
					}
					this._resumedTurnExecutions.delete(key);
				});
				break;
			}
			case ActionType.ChatToolCallConfirmed: {
				if (!chatChannel) {
					throw new Error(`ChatToolCallConfirmed must be handled on an AHP chat channel: ${channel}`);
				}
				const toolCallKey = `${channel}:${action.toolCallId}`;
				if (action.approved) {
					this._toolCallTracker.toolCallExecutionStarted(channel, action.toolCallId);
				} else {
					// A denial is terminal: the reducer moves the call to
					// `cancelled` and ignores any later completion for it, so
					// this is the last chance to drop it from the turn's
					// in-flight set. Leaving it would make a subsequent hang
					// report `runningTool` for a tool that will never run.
					this._turnTracker.toolCallEnded(channel, action.turnId, action.toolCallId);
				}
				const route = this._toolCallAgents.get(toolCallKey);
				const managedApprovalRequired = route?.confirmation?.signal.approvalRequirement === AgentApprovalRequirement.Managed;
				if (route) {
					this._toolCallAgents.delete(toolCallKey);
					const agent = this._options.agents.get().find(a => a.id === route.agentId);
					agent?.respondToPermissionRequest(action.toolCallId, action.approved, {
						...readAgentPermissionResponseMeta(action),
						...(permissionFeedback !== undefined ? { userFeedback: permissionFeedback } : {}),
						selectedOptionId: action.selectedOptionId,
						origin: clientId !== undefined && clientSeq !== undefined ? { clientId, clientSeq } : undefined,
					});
				} else {
					this._logService.warn(`[AgentSideEffects] No agent for tool call confirmation: ${action.toolCallId}`);
				}

				// Persist the host-issued session grant selected by the user.
				if (action.approved && !managedApprovalRequired) {
					this._permissionManager.handleToolCallConfirmed(channel, action.toolCallId, action.selectedOptionId);
				}
				break;
			}
			case ActionType.ChatInputCompleted: {
				if (!chatChannel) {
					throw new Error(`ChatInputCompleted must be handled on an AHP chat channel: ${channel}`);
				}
				const agent = this._options.getAgent(sessionChannel, chatChannel);
				agent?.respondToUserInputRequest(action.requestId, action.response, action.answers, readAgentChatInputResponseMeta(action));
				break;
			}
			case ActionType.ChatTurnCancelled: {
				if (!chatChannel) {
					throw new Error(`ChatTurnCancelled must be handled on an AHP chat channel: ${channel}`);
				}
				const endedTurn = this._completeTurn(channel, action.turnId, 'cancelled');
				this._resumedTurnExecutions.delete(this._resumedTurnExecutionKey(channel, action.turnId));
				this._toolCallTracker.clearSession(channel);
				// Keep client cancellations aligned with the agent-signal cancellation path,
				// but only when a turn actually ended: the reducer no-ops a stale or duplicate
				// cancellation, and reporting one would mark a read session unread for a turn
				// that never stopped.
				if (endedTurn) {
					this._chatContributions.turnEnd({
						session: sessionChannel,
						channel,
						turnId: action.turnId,
						reason: { kind: 'cancelled' },
						clientContext,
					});
				}
				void this._checkpointService.discardTurnStartCheckpoint(URI.parse(sessionChannel), URI.parse(channel), action.turnId).catch(() => undefined);
				this.cancelSubagentSessions(channel, { retainRegistrations: true });
				const agent = this._options.getAgent(sessionChannel, channel);
				if (agent) {
					const chat = URI.parse(channel);
					agent.chats.abort(chat, { ...this._chatContext(sessionChannel, channel), clientTelemetryContext: clientContext }).catch(err => {
						this._logService.error('[AgentSideEffects] abort failed', err);
					});
				}
				// Intentionally do NOT drain queued messages here: cancelling means
				// "stop", so messages queued behind the turn stay queued for the
				// user to dequeue/run manually. (A message the user sends *after*
				// the abort is still consumed via the ChatPendingMessageSet path
				// once cancellation has cleared the active turn.)
				break;
			}
			case ActionType.SessionTitleChanged: {
				break; // Session title updates live in SessionTitleContribution via onDidApplyClientAction.
			}
			case ActionType.ChatPendingMessageSet:
			case ActionType.ChatPendingMessageRemoved:
			case ActionType.ChatQueuedMessagesReordered: {
				if (!chatChannel) {
					throw new Error(`${action.type} must be handled on an AHP chat channel: ${channel}`);
				}
				break; // Queue policy lives in QueueDrainContribution.
			}
			case ActionType.ChatTruncated: {
				if (!chatChannel) {
					throw new Error(`ChatTruncated must be handled on an AHP chat channel: ${channel}`);
				}
				void this._checkpointService.discardChatTurnStartCheckpoints(URI.parse(sessionChannel), URI.parse(chatChannel)).catch(() => undefined);
				const agent = this._options.getAgent(sessionChannel, chatChannel);
				// When the truncation boundary is a host-injected local turn
				// (`/rename` / `!command`), redirect the SDK truncation to the
				// preceding concrete turn so the agent keeps everything up to
				// the real message before it.
				const sdkTurnId = action.turnId !== undefined
					? this._options.localTurns.resolveConcreteTurnId(chatChannel, action.turnId)
					: action.turnId;
				// Route to the chat being truncated: the default chat (addressed
				// by the session) or a peer chat with its own backing.
				const truncation = agent?.truncateChat?.(URI.parse(chatChannel), sdkTurnId, this._chatContext(sessionChannel, chatChannel));
				if (truncation) {
					void truncation.catch(err => {
						this._logService.error('[AgentSideEffects] truncateChat failed', err);
					}).finally(() => this._changesets.onSessionTruncated(sessionChannel));
				} else {
					this._changesets.onSessionTruncated(sessionChannel);
				}
				// Drop persisted local turns that no longer survive in the
				// (already-truncated) chat state.
				const survivingIds = new Set((this._stateManager.getChatState(chatChannel)?.turns ?? []).map(t => t.id));
				const removed = this._options.localTurns.getLocalTurnIds(chatChannel).filter(id => !survivingIds.has(id));
				this._options.localTurns.deleteLocals(sessionChannel, chatChannel, removed);
				// Turns removed by the truncation will never complete, so their
				// hang watchdogs must not survive to report a turn that no
				// longer exists. The active turn is tracked separately from
				// `turns` in chat state, so keep it explicitly.
				const trackedTurnIds = new Set(survivingIds);
				const activeTurnId = this._stateManager.getActiveTurnId(chatChannel);
				if (activeTurnId) {
					trackedTurnIds.add(activeTurnId);
				}
				this._turnTracker.clearTurnsExcept(chatChannel, trackedTurnIds);
				break;
			}
			case ActionType.SessionActiveClientSet: {
				this._fanOutActiveClient(channel, action.activeClient);
				break;
			}
			case ActionType.SessionActiveClientRemoved: {
				this._removeActiveClient(channel, action.clientId);
				break;
			}
			case ActionType.RootConfigChanged: {
				updateAgentHostTelemetryLevelFromConfig(this._telemetryService, action.config);
				// Host customizations are self-managed by each agent's
				// PluginController via IAgentConfigurationService.onDidRootConfigChange.
				// Republish agent infos for non-customization schema changes
				// (e.g. permissions) and session customizations as a catchall.
				this._publishAgentInfos(this._options.agents.get());
				this._publishAllSessionCustomizations();
				break;
			}
			case ActionType.SessionMcpServerStartRequested: {
				this._pendingMcpServerStarts.get(sessionChannel, action.id)?.dispose(true);
				const source = new CancellationTokenSource();
				this._pendingMcpServerStarts.set(source, sessionChannel, action.id);
				const token = source.token;
				const agent = this._options.getAgent(sessionChannel);
				const start = agent?.startMcpServer
					? agent.startMcpServer(URI.parse(sessionChannel), action.id, token)
					: Promise.reject(new Error('The session provider does not support starting MCP servers.'));
				start.catch(err => {
					if (token.isCancellationRequested) {
						return;
					}
					this._logService.warn(`[AgentSideEffects] startMcpServer failed for ${sessionChannel}`, err);
					const server = getCustomizationEnablementCandidates(this._stateManager.getSessionState(sessionChannel)?.customizations)
						.find(candidate => candidate.customization.id === action.id)?.customization;
					if (server?.type === CustomizationType.McpServer && server.state.kind !== McpServerStatus.Ready && server.state.kind !== McpServerStatus.Error && server.state.kind !== McpServerStatus.AuthRequired) {
						this._stateManager.dispatchServerAction(sessionChannel, {
							type: ActionType.SessionMcpServerStateChanged,
							id: action.id,
							state: { kind: McpServerStatus.Error, error: { errorType: 'mcp-server-start-failed', message: getErrorMessage(err) } },
						});
					}
				}).finally(() => {
					if (this._pendingMcpServerStarts.get(sessionChannel, action.id) === source) {
						this._pendingMcpServerStarts.delete(sessionChannel, action.id);
					}
					source.dispose();
				});
				break;
			}
			case ActionType.SessionMcpServerStopRequested: {
				this._pendingMcpServerStarts.get(sessionChannel, action.id)?.dispose(true);
				this._pendingMcpServerStarts.delete(sessionChannel, action.id);
				const agent = this._options.getAgent(sessionChannel);
				agent?.stopMcpServer?.(URI.parse(sessionChannel), action.id).catch(err => {
					this._logService.warn(`[AgentSideEffects] stopMcpServer failed for ${sessionChannel}`, err);
				});
				break;
			}
			case ActionType.SessionMcpServerBackgroundRequested: {
				const agent = this._options.getAgent(sessionChannel);
				agent?.backgroundMcpServerStartup?.(URI.parse(sessionChannel), action.id).catch(err => {
					this._logService.warn(`[AgentSideEffects] backgroundMcpServerStartup failed for ${sessionChannel}`, err);
				});
				break;
			}
			case ActionType.SessionIsArchivedChanged: {
				// Persistence rides the envelope observer set up in the constructor.
				// Host-owned worktree lifecycle (agents stay unaware): archive only
				// records that the worktree is to be removed, which the clean-up
				// service does in the background; unarchive drops that request and
				// recreates the worktree when it is gone.
				const sessionUri = URI.parse(channel);
				const worktreeOp = action.isArchived
					? this._worktreeCleanup.requestSessionWorktreeRemoval(sessionUri, automaticArchive ? 'synced' : 'commit')
					: this._worktreeCleanup.restoreSessionWorktree(sessionUri);
				worktreeOp.catch(err => this._logService.warn(`[AgentSideEffects] worktree ${action.isArchived ? 'cleanup' : 'recreate'} failed for ${channel}`, err));
				// The session's agent and the agents of its chats that use their own.
				const agents = new Set([this._options.getAgent(channel), ...(this._stateManager.getSessionState(channel)?.chats ?? []).map(chat => this._options.getAgent(channel, chat.resource))]);
				for (const agent of agents) {
					agent?.onArchivedChanged?.(URI.parse(channel), action.isArchived).catch(err => {
						this._logService.warn(`[AgentSideEffects] onArchivedChanged failed for ${channel} in agent ${agent.id}`, err);
					});
				}
				break;
			}
			case ActionType.SessionConfigChanged: {
				const sessionState = this._stateManager.getSessionState(channel);
				const values = sessionState?.config?.values;
				if (sessionState?.lifecycle === SessionLifecycle.Creating) {
					const sessionId = AgentSession.id(channel);
					const isolation = values?.[SessionConfigKey.Isolation];
					// A pull request session always defers to its first-send worktree checkout.
					if (isolation === 'worktree' || getSessionPullRequestUrl(values) !== undefined) {
						this._worktree.notePending(sessionId);
					} else if (isolation === 'folder') {
						this._worktree.clearPending(sessionId);
					}
				}
				break;
			}
			case ActionType.ChatToolCallComplete:
			case ActionType.ChatToolCallResultConfirmed: {
				if (!chatChannel) {
					break; // Not a chat channel; ignore.
				}
				this._notifyClientToolCallComplete(sessionChannel, chatChannel, action, 'client-dispatch');
				break;
			}
		}
		this._chatContributions.didApplyClientAction({ channel, session: sessionChannel, action, clientId, clientContext, ...(credentials ? { credentials } : {}) });
	}

	async setSessionMcpServerEnabled(session: URI, id: string, enabled: boolean): Promise<void> {
		const channel = session.toString();
		await this._customizationEnablementService.initializeSession(channel);
		const state = this._stateManager.getSessionState(channel);
		const owners = this._options.getAgent(channel)?.getMcpServerOwners?.(session);
		const candidate = getCustomizationEnablementCandidates(state?.customizations, owners).find(entry => entry.customization.id === id);
		if (!state || candidate?.customization.type !== CustomizationType.McpServer) {
			throw new Error(localize('agentHost.mcpServerNoLongerAvailable', "This MCP server is no longer available in the session."));
		}
		const server = candidate.customization;
		const target = targetForMcpServer(server, candidate.owningPluginUri, false);
		const resolution = this._customizationEnablementService.setEnablement(channel, target, CustomizationEnablementKind.Session, enabled);
		const enablement = publishedCustomizationEnablement(resolution, server.enablement);
		if (!equals(enablement ?? [], server.enablement ?? [])) {
			// Publish the containing row, not another toggle: the latter persists a full replacement.
			const updated = sessionReducer(state, { type: ActionType.SessionCustomizationToggled, id, enablement: [...(enablement ?? [])] });
			const container = updated.customizations?.find((item, index) => item !== state.customizations?.[index]);
			if (container) {
				this._stateManager.dispatchServerAction(channel, { type: ActionType.SessionCustomizationUpdated, customization: container });
			}
		}
	}

	private _recordCustomizationEnablement(session: ProtocolURI, candidate: ICustomizationEnablementCandidate, enablement: readonly CustomizationEnablement[]): void {
		const customization = candidate.customization;
		const target = customization.type === CustomizationType.Skill
			? targetForMcpSkill(customization)
			: customization.type === CustomizationType.Plugin
				? targetForPlugin(customization)
				: targetForMcpServer(customization, candidate.owningPluginUri, false);
		this._customizationEnablementService.replaceEnablement(session, target, customization.type === CustomizationType.Skill
			? enablement.filter(entry => entry.kind === CustomizationEnablementKind.Session)
			: enablement);
	}

	cancelSessionTitleGeneration(session: ProtocolURI): void {
		this._titleController.cancelTitleGeneration(session);
	}

	clearSessionTitleState(session: ProtocolURI, chats: readonly ProtocolURI[]): void {
		this._titleController.clearSession(session, chats);
	}

	/**
	 * Generates a content-derived title for a freshly forked session
	 * (`chatChannel` undefined) or peer chat from its inherited chat
	 * turns, replacing the placeholder `Forked: …` title once ready.
	 */
	generateForkedTitle(channel: ProtocolURI, chatChannel: ProtocolURI | undefined, turns: readonly Turn[], fallbackTitle: string, sourceTitle?: string, initialPrompt?: string): void {
		this._titleController.generateForkedTitle(channel, chatChannel, turns, fallbackTitle, sourceTitle, initialPrompt);
	}

	markTitleAuto(channel: ProtocolURI, chatChannel: ProtocolURI | undefined, title: string): void {
		this._titleController.markTitleAuto(channel, chatChannel, title);
	}

	/** Generates a title for an external session the provider surfaced without one. */
	generateExternalSessionTitle(session: ProtocolURI, userPrompt: string): Promise<void> {
		return this._titleController.generateExternalSessionTitle(session, userPrompt);
	}

	markTitleRenamed(channel: ProtocolURI, chatChannel?: ProtocolURI): void {
		this._titleController.markTitleRenamed(channel, chatChannel);
	}

	isTitleRenamed(channel: ProtocolURI, chatChannel?: ProtocolURI): boolean {
		return this._titleController.isTitleRenamed(channel, chatChannel);
	}

	private _persistDefaultChatTitleSnapshot(session: ProtocolURI, chat: ProtocolURI, title: string): void {
		const persist = async () => {
			if (this._stateManager.getChatState(chat)?.title !== title) {
				return;
			}
			await this._chatPersistence.persistDefaultChatTitleSnapshot(URI.parse(session), URI.parse(chat), title);
		};
		void persist().catch(error => {
			this._logService.warn('[AgentSideEffects] Failed to persist default chat title snapshot', error);
		});
	}

	/**
	 * Applies a turn message's model/agent selection (see
	 * {@link _applyMessageSelection}) and forwards it to the agent's
	 * `sendMessage`. A rejected send is wired to fail the turn: it logs,
	 * dispatches {@link ActionType.ChatError} on the turn channel, and marks the
	 * turn errored.
	 */
	private async _sendTurnMessage(options: ISendTurnMessageOptions): Promise<void> {
		const { agent, sessionChannel, turnChannel, chat, message, turnId, senderClientId, clientContext, turnStopWatch } = options;

		const chatUri = URI.parse(chat);
		const turnTelemetryContext = this._turnTracker.getProviderTelemetryContext(turnChannel, turnId);

		let failureStage: AgentHostTurnFailureStage = 'workingDirectory';
		// Declared outside the `try` so a turn that fails before the provider is
		// handed the prompt can discard the checkpoint it already started.
		let checkpointCapture: Promise<void> | undefined;
		let dispatchedToProvider = false;
		let resolvedWorkingDirectories: readonly URI[] | undefined;
		try {
			const credentials = options.credentials ? captureCredentialSource(options.credentials, agent.getProtectedResources()) : undefined;
			this._turnTracker.setCurrentStage(turnChannel, turnId, failureStage);
			this._turnTracker.markSendStage(turnChannel, turnId, 'workingDirectory');
			// Host-owned working-directory resolution: resolve the session's working
			// directory before the agent materializes, so the agent runs in it
			// without ever knowing how it was derived. Returns the created worktree
			// for worktree sessions (created here on the first send) or the picked
			// folder for folder sessions; undefined for workspace-less sessions.
			const agentMergeTurn = message.origin.kind === MessageKind.SystemNotification && isAgentMergeMessage(message);
			// Directory-dependent snapshots can overlap base-branch persistence.
			const captureCheckpoint = (workingDirectories: readonly URI[] | undefined) => {
				if (!checkpointCapture && !this._stateManager.isEphemeralSession(sessionChannel) && !this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
					checkpointCapture = this._checkpointService.captureTurnStartCheckpoint(URI.parse(sessionChannel), chatUri, turnId, workingDirectories);
					checkpointCapture.catch(() => { /* surfaced by the await below or by the provider */ });
				}
			};
			resolvedWorkingDirectories = await this._options.resolveWorkingDirectoryBeforeSend?.({ session: options.sessionChannel, chat, turnId, prompt: message.text, ...(credentials ? { credentials } : {}), ...(agentMergeTurn ? { agentMergeTurn } : {}), onResolved: captureCheckpoint });
			captureCheckpoint(resolvedWorkingDirectories);
			const chatContext = this._chatContext(options.sessionChannel, chat);
			const clientOperationContext = {
				...chatContext,
				...(credentials ? { credentials } : {}),
				clientTelemetryContext: clientContext,
				agentMergeTurn,
			};

			const selectionUpdates: Promise<void>[] = [];
			this._turnTracker.setCurrentStage(turnChannel, turnId, 'modelSelection');
			this._turnTracker.markSendStage(turnChannel, turnId, 'modelSelection');
			let model: ModelSelection | undefined;
			let routed: IRoutedTurnModel | undefined;
			if (message.model && isModelRouterModelId(message.model.id)) {
				// A router that a client registered and that is gone fails the turn here.
				failureStage = 'modelSelection';
				routed = await this._resolveRoutedTurnModel(agent, chatUri, turnChannel, turnId, message.model, message.text, message.agent, this._modelRouterSituation(sessionChannel, turnChannel, message.attachments, resolvedWorkingDirectories), clientOperationContext);
				if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
					await this._discardPendingTurnStartCheckpoint(checkpointCapture, sessionChannel, chatUri, turnId);
					return;
				}
				model = routed?.selection;
			} else {
				model = getApplicableTurnModel(agent, this._stateManager.getSessionState(sessionChannel)?.provider, message.model);
				if (message.model && !model) {
					this._logService.info(`[AgentSideEffects] Chat ${chat} keeps its model: its agent ${agent.id} does not offer the turn's model ${message.model.id}`);
				}
			}
			if (model) {
				failureStage = 'modelSelection';
				selectionUpdates.push(agent.chats.changeModel(chatUri, model, clientOperationContext));
			}
			selectionUpdates.push(agent.chats.changeAgent(chatUri, message.agent, clientOperationContext).catch(err => {
				this._logService.error('[AgentSideEffects] changeAgent failed', err);
			}));

			await Promise.all(selectionUpdates);
			if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
				await this._discardPendingTurnStartCheckpoint(checkpointCapture, sessionChannel, chatUri, turnId);
				return;
			}
			routed?.publish?.();
			if (agent.id === CODEX_AGENT_PROVIDER_ID) {
				const state = this._stateManager.getSessionState(sessionChannel);
				if (state?.defaultChat === chat) {
					const codexModel = agent.chats.getModel?.(chatUri, clientOperationContext) ?? model;
					if (codexModel && readCodexSessionModel(state)?.id !== codexModel.id) {
						this._stateManager.setSessionMeta(sessionChannel, withCodexSessionModel(state._meta, codexModel));
					}
				}
			}

			// A provider can prepare the turn — e.g. materialize a deferred session
			// with the selection applied above — while attachments, contributions
			// and the checkpoint capture run. Dispatch waits for preparation; opted-in
			// providers await the checkpoint before their first tool call. A failed
			// preparation is only logged: `sendMessage` then prepares as usual and
			// surfaces any error exactly as it would without the overlap.
			let providerPreparation: Promise<void> | undefined;
			// Preparation can materialize the deferred session, so it reports how the send found its warm launch.
			const prewarmReporters = {
				reportPrewarmedSession: (discardReason?: string, claim?: IAgentPrewarmClaim) => this._turnTracker.markPrewarmedSession(turnChannel, turnId, discardReason, claim),
				reportPrewarmSkipped: (reason: AgentHostPrewarmSkipReason) => this._turnTracker.markPrewarmSkipped(turnChannel, turnId, reason),
			};
			if (agent.chats.prepareTurn) {
				this._overlapExperimentTrigger.report();
				if (this._agentConfigService.getRootValue(platformRootSchema, AgentHostOverlapProviderPreparationConfigKey) === true) {
					providerPreparation = agent.chats.prepareTurn(chatUri, turnId, resolvedWorkingDirectories, { ...clientOperationContext, ...prewarmReporters }).catch(err => {
						this._logService.warn(`[AgentSideEffects] Turn preparation failed for ${chat}; sending will prepare again`, err);
					});
				}
			}

			failureStage = 'sendMessage';
			this._turnTracker.setCurrentStage(turnChannel, turnId, failureStage);
			this._turnTracker.markSendStage(turnChannel, turnId, 'attachments');
			const resolvedAttachments = await this._resolveChatAttachments(message.attachments);
			this._turnTracker.markSendStage(turnChannel, turnId, 'contributions');
			const contribution = await this._chatContributions.outgoingTurn({ session: sessionChannel, chat, message, turnId, workingDirectories: resolvedWorkingDirectories, ...(routed?.decisions ? { modelDecisions: routed.decisions } : {}) });
			const sendContext = {
				...clientOperationContext,
				originalMessageText: message.text,
				messageProvenance: resolveAgentMessageProvenance(message, this._stateManager.getSessionState(sessionChannel)?.origin),
				turnTelemetryCorrelation: { agentSessionId: AgentSession.id(sessionChannel), chatSessionId: getTelemetryChatSessionId(turnChannel), turnId },
				reportCodexModelProvider: (provider: CodexModelProvider) => this._turnTracker.setCodexModelProvider(turnChannel, turnId, provider),
				...prewarmReporters,
				// Pre-tool runtime command hooks (e.g. SessionStart/UserPromptSubmit) may race the snapshot when opting in.
				...(agent.chats.awaitsTurnStartCheckpoint && checkpointCapture ? { turnStartCheckpoint: checkpointCapture } : {}),
				...(turnTelemetryContext ? { turnTelemetryContext } : {}),
				...(contribution.instructions?.length ? { hostInstructions: contribution.instructions } : {}),
				sendStageRecorder: this._turnTracker.createProviderStageRecorder(turnChannel, turnId),
			};
			if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
				await this._discardPendingTurnStartCheckpoint(checkpointCapture, sessionChannel, chatUri, turnId);
				return;
			}
			if (providerPreparation) {
				// Measures only what preparation still costs the critical path
				// after overlapping the work above, not its total cost.
				this._turnTracker.markSendStage(turnChannel, turnId, 'providerPreparation');
				await providerPreparation;
			}
			if (checkpointCapture && !agent.chats.awaitsTurnStartCheckpoint) {
				// Measures only what the checkpoint still costs the critical path
				// after overlapping the work above, not the capture's total cost.
				this._turnTracker.markSendStage(turnChannel, turnId, 'checkpoint');
				await checkpointCapture;
			}
			if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
				await this._discardPendingTurnStartCheckpoint(checkpointCapture, sessionChannel, chatUri, turnId);
				return;
			}
			this._turnTracker.setCurrentStage(turnChannel, turnId, 'provider');
			this._turnTracker.markSendDispatched(turnChannel, turnId);
			// From here the provider owns the turn: a rejected `sendMessage` may
			// still have started work, so the checkpoint must survive it.
			dispatchedToProvider = true;
			await agent.chats.sendMessage(chatUri, contribution.message.text, resolvedWorkingDirectories, resolvedAttachments, turnId, senderClientId, clientContext.clientType, sendContext);
		} catch (err) {
			// The provider never saw the prompt, so the turn-start checkpoint
			// describes work that will never happen. Drop it — otherwise the
			// non-resumable error below runs the end-of-turn capture and the
			// failed turn retains a checkpoint pair it never earned.
			if (!dispatchedToProvider) {
				await this._discardPendingTurnStartCheckpoint(checkpointCapture, sessionChannel, chatUri, turnId);
			}
			if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
				return;
			}
			const failure = buildTurnFailure(failureStage, err);
			const error = failure.error;
			this._logService.error(`[AgentSideEffects] ${failureStage} failed for session=${turnChannel}: code=${failure.errorCode}, message=${error.message}, type=${failure.errorName}`, err);
			this._stateManager.dispatchServerAction(turnChannel, {
				type: ActionType.ChatError,
				turnId,
				duration: this._turnDuration(turnStopWatch),
				// Not resumable, even when the model source was unavailable: resuming continues the agent's conversation, which
				// never received this prompt. Sending it again selects the model again.
				part: createErrorResponsePart(error),
			});
			const endedTurn = this._completeTurn(turnChannel, turnId, 'error', failure);
			this._toolCallTracker.clearSession(turnChannel);
			// Notify contributions so failed sends recompute changesets and mark the session
			// unread. Skipped when the turn already ended — a send can reject after the turn
			// was cancelled, and reporting again would double-report the same turn.
			if (endedTurn) {
				this._chatContributions.turnEnd({
					session: sessionChannel,
					channel: turnChannel,
					turnId,
					reason: { kind: 'error', error, resumable: false },
					clientContext,
				});
			}
			this._failSessionCreationIfStillCreating(sessionChannel, error);
		} finally {
			// A turn can be cancelled at any stage before dispatch, and each one leaves its provisional session unannounced.
			if (!dispatchedToProvider && this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
				this._announceUnsentProvisionalSession(sessionChannel, resolvedWorkingDirectories);
			}
		}
	}

	/**
	 * Lets the agent choose the model for a turn that selected a model router. The router id
	 * itself never reaches `changeModel`: agents that can't route, subagents, a failed or
	 * superseded resolution, and a resolution without a model all keep the chat's current model.
	 * Only a router whose model source can't serve the turn fails it.
	 * A chosen model's routing is published only once the model change succeeds, so a failed
	 * change leaves no pick for the next turn to keep.
	 */
	private async _resolveRoutedTurnModel(agent: IAgent, chatUri: URI, turnChannel: ProtocolURI, turnId: string, selection: ModelSelection, text: string, customAgent: AgentSelection | undefined, situation: IModelRouterSituation, context: IAgentChatContext): Promise<IRoutedTurnModel | undefined> {
		if (!agent.resolveTurnModel || resolveSubagentChatParent(context) !== undefined) {
			this._logService.info(`[AgentSideEffects] Chat ${turnChannel} keeps its model: ${agent.id} does not route ${selection.id} here`);
			return undefined;
		}
		// A turn that was cancelled or replaced while it was being prepared has nothing to route.
		if (this._cancelledTurnIds.get(turnChannel)?.has(turnId) || this._stateManager.getChatState(turnChannel)?.activeTurn?.id !== turnId) {
			return undefined;
		}
		let resolution;
		try {
			resolution = await agent.resolveTurnModel(chatUri, { turnId, selection, text, previousTurns: this._stateManager.getChatState(turnChannel)?.turns ?? [], situation, ...(customAgent ? { agent: customAgent } : {}) }, context, CancellationToken.None);
		} catch (err) {
			this._turnTracker.updateFusionTelemetry(turnChannel, turnId, { modelRouterOutcome: 'failed' satisfies ModelRouterOutcome });
			// The router's model source can't serve the turn: it fails, as it does for any model of an unavailable source.
			if (err instanceof AgentModelSourceUnavailableError) {
				throw err;
			}
			this._logService.error(`[AgentSideEffects] Routing ${selection.id} failed for ${turnChannel}; keeping the chat's model`, err);
			this._markUnrouted(turnChannel, turnId, selection);
			return undefined;
		}
		if (this._cancelledTurnIds.get(turnChannel)?.has(turnId)) {
			return undefined;
		}
		const chosen = resolution.selection && !isModelRouterModelId(resolution.selection.id) ? resolution.selection : undefined;
		const publish = () => {
			this._turnTracker.updateFusionTelemetry(turnChannel, turnId, { modelRouterOutcome: modelRouterOutcomeOf(resolution.routed) });
			if (resolution.routed) {
				this._routedTurns.set(this._routedTurnKey(turnChannel, turnId), resolution.routed);
				// Name the pick now; the model's own usage report can arrive much later.
				this._stateManager.dispatchServerAction(turnChannel, { type: ActionType.ChatUsage, turnId, usage: { _meta: { modelRouted: resolution.routed } } });
			} else {
				this._markUnrouted(turnChannel, turnId, selection);
			}
			for (const notice of resolution.notices) {
				this._stateManager.dispatchServerAction(turnChannel, {
					type: ActionType.ChatResponsePart,
					turnId,
					part: { kind: ResponsePartKind.SystemNotification, content: notice, _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterSuggestion }) },
				});
			}
			if (chosen) {
				this._updateTurnModel(agent, turnChannel, turnId, chosen.id);
			}
		};
		if (!chosen) {
			publish();
			return { decisions: resolution.decisions };
		}
		return { selection: chosen, publish, decisions: resolution.decisions };
	}

	private _routedTurnKey(channel: ProtocolURI, turnId: string): string {
		return `${channel}\0${turnId}`;
	}

	/** Read from state the host already has. None of it is content. */
	private _modelRouterSituation(sessionChannel: ProtocolURI, turnChannel: ProtocolURI, attachments: readonly MessageAttachment[] | undefined, resolvedWorkingDirectories: readonly URI[] | undefined): IModelRouterSituation {
		const summary = summarizeModelRouterAttachments(attachments);
		const mode = getConfiguredSessionMode(this._agentConfigService.getChatConfigState({ session: sessionChannel, chat: turnChannel }));
		// The chat's own folders: a peer chat can work somewhere else than its session.
		const workingDirectories = resolvedWorkingDirectories?.map(directory => directory.toString()) ?? this._agentConfigService.getEffectiveWorkingDirectories(turnChannel);
		return {
			...modelRouterWorkspaceSituation(this._stateManager.getSessionState(sessionChannel), workingDirectories, this._stateManager.isDefaultChat(sessionChannel, turnChannel)),
			...(summary.length ? { attachments: summary } : {}),
			...(mode && mode !== 'interactive' ? { mode } : {}),
		};
	}

	/**
	 * Records that a turn asked for a model router and ran on the chat's model instead. A restored
	 * turn's own selection is the model it ran on, which would otherwise read as picked by hand.
	 */
	private _markUnrouted(turnChannel: ProtocolURI, turnId: string, selection: ModelSelection): void {
		const router = modelRouterNameFromModelId(selection.id);
		if (!router) {
			return;
		}
		this._unroutedTurns.set(this._routedTurnKey(turnChannel, turnId), router);
		this._stateManager.dispatchServerAction(turnChannel, { type: ActionType.ChatUsage, turnId, usage: { _meta: { modelRouterUnrouted: router } } });
	}

	/** Adds the router's choice, or that it made none, to a turn's usage, since each usage report replaces the last. */
	private _withModelRouted<T extends StateAction>(channel: ProtocolURI, action: T): T {
		if (action.type !== ActionType.ChatUsage) {
			return action;
		}
		const activeTurn = this._stateManager.getChatState(channel)?.activeTurn;
		const key = this._routedTurnKey(channel, action.turnId);
		// The caches are bounded, so a long-paused turn falls back to what its usage already carries.
		const carried = activeTurn?.id === action.turnId ? readUsageInfoMeta(activeTurn.usage) : undefined;
		const modelRouted = this._routedTurns.get(key) ?? carried?.modelRouted;
		if (modelRouted) {
			return { ...action, usage: { ...action.usage, _meta: { ...action.usage._meta, modelRouted } } };
		}
		const modelRouterUnrouted = this._unroutedTurns.get(key) ?? carried?.modelRouterUnrouted;
		return modelRouterUnrouted ? { ...action, usage: { ...action.usage, _meta: { ...action.usage._meta, modelRouterUnrouted } } } : action;
	}

	/**
	 * Discards a turn-start checkpoint that was started concurrently with the
	 * rest of the send path, for a turn that will never reach the provider.
	 *
	 * The capture is settled first so the discard observes a finished
	 * checkpoint; a capture that failed left nothing to discard. The checkpoint
	 * service sequences both operations on the session key, so a discard issued
	 * elsewhere (the cancellation observer) already runs after this capture —
	 * discarding here as well is idempotent, and keeps the send path
	 * self-contained rather than relying on an invariant established by another
	 * caller. It is the only cleanup on the failure path, where no such
	 * cancellation discard exists.
	 */
	private async _discardPendingTurnStartCheckpoint(capture: Promise<void> | undefined, sessionChannel: ProtocolURI, chatUri: URI, turnId: string): Promise<void> {
		if (!capture) {
			return;
		}
		try {
			await capture;
		} catch {
			return;
		}
		await this._checkpointService.discardTurnStartCheckpoint(URI.parse(sessionChannel), chatUri, turnId);
	}

	private async _resolveChatAttachments(attachments: readonly MessageAttachment[] | undefined): Promise<readonly MessageAttachment[] | undefined> {
		if (!attachments?.some(attachment => attachment.type === MessageAttachmentKind.Chat)) {
			return attachments;
		}
		return Promise.all(attachments.map(async attachment => {
			if (attachment.type !== MessageAttachmentKind.Chat) {
				return attachment;
			}
			// An `agent-host-session://` link that identifies the referenced chat.
			// The default chat is addressed by its session (no chat id); peer chats
			// carry their chat id so the link opens that specific chat. A resource
			// that cannot be mapped to a link yields a pointer that names the chat
			// by its raw resource instead — a bad reference must never fail the
			// user's turn.
			// A cross-session reference may point at a chat this host never
			// subscribed to; restoring it can throw when no provider owns it or
			// the backend no longer has it. A stale reference must not fail the
			// user's whole turn, so an unresolvable source (`undefined`) degrades
			// to a pointer without an excerpt and drops the `endTurn` pin — the
			// empty transcript would otherwise trip endTurn validation.
			const sourceTurns = await this._resolveChatAttachmentSourceTurns(attachment.resource);
			const openLink = await this._chatAttachmentLink(attachment.resource);
			if (sourceTurns === undefined) {
				return resolveChatAttachment({ ...attachment, endTurn: undefined }, [], openLink);
			}
			const sourceState = resolveChatStateForUri(this._stateManager, attachment.resource);
			if (attachment.endTurn !== undefined && sourceState?.activeTurn?.id === attachment.endTurn) {
				throw new Error(`Chat attachment endTurn must reference a completed turn: ${attachment.resource}#${attachment.endTurn}`);
			}
			return resolveChatAttachment(attachment, sourceTurns, openLink);
		}));
	}

	/**
	 * Resolves the referenced chat's turns, returning `undefined` when the source
	 * is unresolvable — e.g. a cross-session reference to a chat this host never
	 * subscribed to and cannot restore (the resolver throws
	 * `ProtocolError(AHP_SESSION_NOT_FOUND)` when no provider owns it or the
	 * backend no longer has it). Such failures are logged rather than rethrown so
	 * a stale reference degrades gracefully instead of failing the user's turn.
	 */
	private async _chatAttachmentLink(resource: ProtocolURI): Promise<string | undefined> {
		if (!isAhpChatChannel(resource)) {
			return buildOpenSessionLinkForChat(resource, resource, this._chatOwnership.getDefaultChat(resource), undefined);
		}
		try {
			const owner = this._chatOwnership.getChatOwner(resource) ?? (await this._chatOwnership.resolveChatOwner(resource))?.owner;
			return owner === undefined ? undefined : buildOpenSessionLinkForChat(owner, resource, this._chatOwnership.getDefaultChat(owner), undefined);
		} catch (err) {
			this._logService.warn(`[AgentSideEffects] Unable to resolve the owner of chat attachment ${resource}`, err);
			return undefined;
		}
	}

	private async _resolveChatAttachmentSourceTurns(resource: ProtocolURI): Promise<readonly Turn[] | undefined> {
		try {
			if (this._options.resolveChatAttachmentTurns) {
				return await this._options.resolveChatAttachmentTurns(resource);
			}
			return resolveChatStateForUri(this._stateManager, resource)?.turns ?? [];
		} catch (err) {
			this._logService.warn(`[AgentSideEffects] Unable to resolve chat attachment source ${resource}; degrading to a pointer without an excerpt`, err);
			return undefined;
		}
	}

	/**
	 * Surfaces a failed first turn on a not-yet-materialized session as a
	 * terminal creation failure.
	 *
	 * Provisional sessions defer both their root-catalog `SessionAdded`
	 * notification and their `Creating -> Ready` lifecycle transition until the
	 * agent materializes them (worktree setup, SDK session init, …) on the
	 * first `sendMessage`. When that first send rejects — e.g. worktree/branch
	 * creation throws — the session never entered the catalog and its lifecycle
	 * is stuck at `Creating`, so clients that optimistically rendered it as
	 * in-progress keep spinning forever.
	 *
	 * When the failing session is still `Creating`, dispatch
	 * {@link ActionType.SessionCreationFailed} to move it to a terminal
	 * `CreationFailed` lifecycle, then announce its catalog entry via
	 * {@link AgentHostStateManager.markSessionPersisted}. The summary's status
	 * was already aggregated to `Error` by the preceding `ChatError` dispatch,
	 * so subscribers render the session as failed immediately rather than
	 * waiting on a client-side timeout. The provisional session survives on the
	 * agent, so resending re-attempts materialization.
	 */
	private _failSessionCreationIfStillCreating(sessionChannel: ProtocolURI, error: ErrorInfo): void {
		const state = this._stateManager.getSessionState(sessionChannel);
		if (state?.lifecycle !== SessionLifecycle.Creating) {
			return;
		}
		this._stateManager.dispatchServerAction(sessionChannel, {
			type: ActionType.SessionCreationFailed,
			error,
		});
		const summary = this._stateManager.getSessionSummary(sessionChannel);
		if (summary) {
			this._stateManager.markSessionPersisted(sessionChannel, summary);
		}
	}

	private _announceUnsentProvisionalSession(sessionChannel: ProtocolURI, workingDirectories: readonly URI[] | undefined): void {
		if (this._stateManager.getSessionState(sessionChannel)?.lifecycle === SessionLifecycle.Creating) {
			this._options.announceUnsentProvisionalSession?.({ session: sessionChannel, workingDirectories });
		}
	}


	override dispose(): void {
		for (const source of this._pendingMcpServerStarts.values()) {
			source.dispose(true);
		}
		this._pendingMcpServerStarts.clear();
		this._toolCallAgents.clear();
		this._toolCallTracker.clear();
		this._inputRequestTracker.clear();
		super.dispose();
	}
}

/**
 * Whether a visible-progress action advances the user's request, as opposed to
 * merely establishing structure around output that has not arrived yet.
 *
 * Providers open a response part and then stream into it, so the opener carries
 * no content: Claude emits empty `text`/`thinking` parts on `content_block_start`
 * and Codex emits an empty reasoning part before its deltas. Counting those
 * would date the metric to the moment the agent *began* thinking rather than
 * the moment it produced something, and would populate it even for a turn that
 * ends without ever emitting content.
 *
 * Callers still report plain first progress for everything rejected here, so
 * `timeToFirstProgress` keeps its original meaning.
 */
function isSubstantiveProgress(action: ChatDeltaAction | ChatResponsePartAction | ChatToolCallStartAction | ChatReasoningAction): boolean {
	switch (action.type) {
		case ActionType.ChatDelta:
		case ActionType.ChatReasoning:
			return action.content.length > 0;
		case ActionType.ChatToolCallStart:
			// Renaming the chat is host bookkeeping, not work on the user's
			// request — and the host itself asks for it first via an injected
			// instruction. Matched by predicate because providers surface host
			// server tools under different names (Claude prefixes `mcp__host__`).
			return !isRenameChatTool(action.toolName);
		case ActionType.ChatResponsePart:
			return isSubstantiveResponsePart(action.part);
	}
}

/** Whether a response part carries content, rather than opening a place for it. */
function isSubstantiveResponsePart(part: ResponsePart): boolean {
	switch (part.kind) {
		case ResponsePartKind.Markdown:
		case ResponsePartKind.Reasoning:
			return part.content.length > 0;
		case ResponsePartKind.ToolCall:
			return !isRenameChatTool(part.toolCall.toolName);
		case ResponsePartKind.ContentRef:
		case ResponsePartKind.InputRequest:
			return true;
		// Host-authored notices (and the empty final-answer boundary Copilot
		// emits) frame the response rather than answer the request. Errors
		// arrive through `ChatErrorAction`, which is not visible progress.
		case ResponsePartKind.SystemNotification:
		case ResponsePartKind.Error:
			return false;
	}
}

/**
 * Builds the {@link ErrorInfo} for a failed `sendMessage` rejection. When the
 * rejection text carries a `VSCODE_PROXY_ERROR` marker (embedded by a model
 * proxy and echoed back through the agent SDK), the decoded structured chat
 * error is attached to `_meta.chatError` so core can render a rich, localized
 * message. Otherwise the raw error message is used as-is.
 */
function buildTurnFailure(stage: AgentHostTurnFailureStage, err: unknown): IAgentHostTurnFailure {
	const error = buildTurnFailureError(stage, err);
	return {
		stage,
		error,
		errorName: err instanceof Error ? err.name : typeof err,
		errorCode: getErrorCode(err),
		errorStack: err instanceof Error ? err.stack : undefined,
	};
}

function buildTurnFailureError(stage: AgentHostTurnFailureStage, err: unknown): ErrorInfo {
	const message = getErrorMessage(err);
	const forwarded = tryParseForwardedChatError(err instanceof Error ? err.message : message);
	const code = getErrorCode(err);
	const errorType = code === 'policyResolutionFailed' || code === 'modelSourceUnavailable' ? code
		: stage === 'modelSelection' ? 'modelSelectionFailed'
			: stage === 'workingDirectory' ? 'workingDirectoryFailed' : 'sendFailed';
	const errorCode = code === 'modelSourceUnavailable' ? { errorCode: AhpErrorCodes.ModelSourceUnavailable } : {};
	if (forwarded) {
		return { errorType, ...errorCode, message: stripProxyErrorMarker(message), _meta: toChatErrorMeta(forwarded) };
	}
	return { errorType, ...errorCode, message };
}

/** A routed turn's model, and the routing to publish once the chat is on it. A turn that keeps the chat's model has neither: its routing is published already. */
interface IRoutedTurnModel {
	readonly selection?: ModelSelection;
	publish?(): void;
	readonly decisions?: readonly IAgentTurnModelDecision[];
}

function modelRouterOutcomeOf(routed: IModelRoutedInfo | undefined): ModelRouterOutcome {
	if (!routed) {
		return 'failed';
	}
	return routed.switchedFrom ? 'switched' : routed.kept ? 'kept' : routed.defaulted ? 'defaulted' : 'picked';
}
