/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Protocol client for communicating with an agent host process.

import { AddPluginMarketplaceExtensionMethod, BrowsePluginMarketplaceExtensionMethod, InstallPluginExtensionMethod, ListPluginInstallationsExtensionMethod, ListPluginMarketplacesExtensionMethod, RefreshPluginMarketplacesExtensionMethod, RemovePluginMarketplaceExtensionMethod, SetPluginEnabledExtensionMethod, SetSessionMcpServerEnabledMethod, UninstallPluginExtensionMethod, pluginInstallationsResultValidator, pluginMarketplaceItemsResultValidator, pluginMarketplaceResultValidator, pluginMarketplacesResultValidator, refreshPluginMarketplacesResultValidator, removePluginMarketplaceResultValidator, type IAgentHostCustomizationManagementCommandMap, type IAgentHostCustomizationManagementService } from '../common/agentHostCustomizationManagement.js';
import { supportsAgentHostPluginManagement, supportsAgentHostCatalogManagement, supportsSessionMcpEnablement } from '../common/meta/agentHostCustomizationManagementMeta.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../common/agentHostCustomizationUri.js';
import { AddMcpServerConfigurationMethod, ApplyCustomizationInstallationMethod, ListCustomizationInstallationsMethod, PrepareCustomizationInstallationMethod, RecoverCustomizationInstallationsMethod, SearchCustomizationMarketplaceMethod, applyCatalogResultValidator, catalogInstallationsResultValidator, prepareCatalogResultValidator, searchCatalogResultValidator, type IAgentHostCatalogManagementCommandMap, type IAgentHostCatalogManagementService } from '../common/agentHostCatalogManagement.js';
import { supportsSandboxCertificateInstallation, supportsSandboxCertificateRefresh, supportsSandboxCertificateRemoval, supportsSandboxCertificateRotation } from '../common/meta/agentSandboxCertificate.js';
import { InstallSandboxCertificateExtensionMethod, RefreshSandboxCertificateExtensionMethod, RemoveSandboxCertificateExtensionMethod, RotateSandboxCertificateExtensionMethod } from '../common/sandboxCertificateProtocol.js';
import { CheckSandboxRequirementsExtensionMethod, RestartAgentHostExtensionMethod, supportsAgentHostRestart, supportsSandboxRequirements, VerifySandboxRequirementsExtensionMethod } from '../common/sandboxRequirementsProtocol.js';
import { DeferredPromise, disposableTimeout, IntervalTimer, raceCancellationError, TimeoutTimer } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { AgentDecisionsUnavailableError, type IAgentDecisionsRequest, type IAgentDecisionsResult } from '../common/agentDecisions.js';
import { CancellationError, getErrorMessage, onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, IReference, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ArtifactIntegrationRequest, ArtifactIntegrationResponse, ArtifactIntegrationUpdate, IArtifactIntegrationTransport, isArtifactIntegrationRequest, isArtifactIntegrationResponse, isArtifactIntegrationUpdate } from '../../artifactIntegrations/common/artifactIntegrationProtocol.js';
import { type ArtifactIntegrationDescriptor } from '../../artifactIntegrations/common/artifactIntegration.js';
import { ArtifactChatAction } from '../common/artifactIntegrationChat.js';
import { Schemas } from '../../../base/common/network.js';
import { hasKey } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { newAgentHostSessionUri } from '../common/agentHostSessionIdentity.js';
import { AgentHostChatUrisCapabilityMetaKey, AgentHostSessionUrisCapabilityMetaKey } from '../common/meta/agentHostSessionUrisMeta.js';
import { readRelayKeepAliveTimeout } from '../common/meta/relayConnectionMeta.js';
import { supportsAgentHostWorktreeDiskUsage } from '../common/meta/agentHostWorktreeDiskUsageMeta.js';
import { servesAgentHostConnectionChannel, supportsWindowedChatHistory } from '../common/meta/agentHostConnectionChannelsMeta.js';
import { supportsAgentHostManagedWorktrees, supportsAgentHostWorktreeCleanup, supportsForceWorktreeCleanup, supportsPrepareSessionWorktreeCleanup } from '../common/meta/agentHostWorktreeCleanupMeta.js';
import { CleanupManagedWorktreeExtensionMethod, ListManagedWorktreesExtensionMethod, managedWorktreesValidator, PrepareSessionWorktreeCleanupExtensionMethod, SessionWorktreeCleanupExtensionMethod, sessionWorktreeCleanupStatusValidator, type IAgentHostManagedWorktree, type IAgentHostWorktreeCleanupStatus } from '../common/agentHostWorktreeCleanup.js';
import { serializeChatWorkspace, withCreateChatWorkspaceMeta } from '../common/meta/agentHostCreateChatWorkspaceMeta.js';
import { supportsAgentHostSideChatWithoutContext, withSideChatWithoutContext } from '../common/meta/agentHostSideChatMeta.js';
import { withoutAgentPermissionFeedback } from '../common/meta/agentPermissionResponseMeta.js';
import { AGENT_HOST_CREATE_SESSION_IMPORT_CHUNK_CHARS, serializeCreateSessionImport, splitCreateSessionImportChunks, StageCreateSessionImportChunkExtensionMethod, supportsAgentHostCreateSessionImport, withCreateSessionImportMeta, withStagedCreateSessionImportMeta } from '../common/meta/agentHostCreateSessionImportMeta.js';
import { vArray, vEnum, vObj, vOptionalProp, vString, vUnknown, type IValidator } from '../../../base/common/validation.js';
import { AgentHostChannelScheduler } from '../common/agentHostChannelDelivery.js';
import { AgentHostChannelSubscription, agentHostStateChannelPolicy, agentHostStateReceiveLimits, readAcceptedChannelFlowControl } from '../common/agentHostChannel.js';
import { countsAgainstWindow } from '../common/state/protocol/window-exempt.generated.js';
import { AgentHostChannelError, AgentHostChannelErrorCode, reportAgentHostChannelFailure } from '../common/agentHostChannelTelemetry.js';
import { AgentHostTcpBudget, AgentHostTcpConnection, getAgentHostTcpReceiveLimits, type IAgentHostTcpConnection } from '../common/agentHostTcpConnection.js';
import { LoadClientCertificatesExtensionMethod, type IAgentHostClientCertificatesProvider } from '../common/clientCertificatesProtocol.js';
import { AgentHostClientCertificatesCapabilityMetaKey } from '../common/meta/agentHostClientCertificatesMeta.js';
import { ClientProxyChangedExtensionMethod, LookupClientProxyBasicAuthorizationExtensionMethod, lookupClientProxyBasicAuthorizationParamsValidator, LookupClientProxyKerberosAuthorizationExtensionMethod, lookupClientProxyKerberosAuthorizationParamsValidator, ResolveClientProxyExtensionMethod, resolveClientProxyParamsValidator, type IAgentHostClientProxyProvider } from '../common/clientProxyProtocol.js';
import { AgentHostClientProxyCapabilityMetaKey, servesAgentHostClientProxy } from '../common/meta/agentHostClientProxyMeta.js';
import { AgentHostClientForwardingCapabilityMetaKey } from '../common/meta/agentHostClientForwardingMeta.js';
import { AgentHostClientRecentFoldersCapabilityMetaKey } from '../common/meta/agentHostClientRecentFoldersMeta.js';
import { ClientAssignmentContextChangedNotification, servesAgentHostClientAssignmentContext, type IClientAssignmentContextChangedParams } from '../common/meta/agentHostClientAssignmentContextMeta.js';
import { readAgentHostSecondaryAssignmentContext, readSecondaryAssignmentContextChangedParams, SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, SecondaryAssignmentContextChangedNotification } from '../common/meta/agentHostSecondaryAssignmentContextMeta.js';
import { ClientForwardingCloseNotification, clientForwardingCloseParamsValidator, ClientForwardingDataNotification, clientForwardingDataParamsValidator, ClientGitConfigExtensionMethod, ClientGitCredentialExtensionMethod, clientGitCredentialParamsValidator, ClientGpgKeysExtensionMethod, DescribeClientForwardingExtensionMethod, OpenClientForwardingExtensionMethod, openClientForwardingParamsValidator, type IAgentHostClientForwardingProvider, type IClientForwardingConnection } from '../common/clientForwardingProtocol.js';
import { AgentHostMultipleChatProvidersMetaKey } from '../common/meta/agentHostMultipleChatProvidersMeta.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import type { Credentials } from '../../request/common/request.js';
import { FileSystemProviderErrorCode, toFileSystemProviderErrorCode } from '../../files/common/files.js';
import { ConfigurationTarget, ConfigurationTargetToString, IConfigurationService } from '../../configuration/common/configuration.js';
import { AgentPolicyError, type AgentProvider, type IAgentSandboxRequirementsReport, type IAgentSandboxRequirementsVerification, type AgentExtensionMode, type AgentExtensionSource, type AgentExtensionStatus, IAgentCreateChatRequestOptions, IAgentCreateChatWorkspace, IAgentCreateSessionConfig, type IAgentExtensionInventory, IAgentResolveSessionConfigParams, IAgentSessionConfigCompletionsParams, IAgentSessionMetadata, AuthenticateParams, AuthenticateResult, IMcpNotification } from '../common/agent.js';
import { isPolicyResolutionErrorData } from '../common/meta/errorMeta.js';
import { AGENT_HOST_DEBUG_LOGS_CHUNK_BYTES, AGENT_HOST_DEBUG_LOGS_MAX_ENTRIES, IAgentConnection, type IGitHubEnvironmentServer, IAgentHostManagedSettingsDiagnostics, IAgentHostNetworkDiagnosticsInfo, IAgentHostNetworkFetchResult, type AgentHostDebugLogsArtifactKind, type IAgentHostDebugLogsArtifact, type IAgentHostDebugLogsChunk, type IAgentHostModelSourceRegistration, type IMissionControlCredentialSealingRequest, type IAgentImportSessionOptions, type IAgentModelResponseParams } from '../common/agentService.js';
import { readAgentHostAuthenticationEncryption, type IAgentHostAuthenticationEncryption } from '../common/meta/agentHostAuthenticationEncryption.js';
import { sealAgentHostCredential } from './agentHostCredentialSealing.js';
import { getModelSourceRegistrationDigest } from '../common/agentHostCredentialSealing.js';
import { supportsAgentHostDebugLogsCancellation } from '../common/meta/agentHostDebugLogsMeta.js';
import { AcknowledgeAutomationDeletionExtensionMethod, AnswerShellAuthenticationExtensionMethod, CancelWorktreeDiskUsageExtensionMethod, MeasureWorktreeDiskUsageExtensionMethod, AgentHostSessionMoveUnsupportedError, MoveAgentHostSessionExtensionMethod, supportsAgentHostSessionMove, CompleteSavedChatContinuationExtensionMethod, CancelAgentHostDebugLogsExtensionMethod, ClaimAgentHostDetachedWorktreeExtensionMethod, CollectAgentHostDebugLogsExtensionMethod, CreateAgentHostDetachedWorktreeExtensionMethod, DeleteAgentHostDetachedWorktreeExtensionMethod, GetAgentHostSessionStateFileExtensionMethod, ImportSessionExtensionMethod, ListAgentExtensionsExtensionMethod, ReadAgentHostDebugLogsChunkExtensionMethod, ReconcileAgentHostDetachedWorktreesExtensionMethod, RemoveSessionArtifactExtensionMethod, DetachSessionsFromWorkspaceExtensionMethod, ReportAgentHostFirstResponseExtensionMethod, ReportChatUserInteractionExtensionMethod, RequestAgentHostMcpAuthenticationExtensionMethod, RequestAgentHostWorkspaceTrustExtensionMethod, ListClientRecentFoldersExtensionMethod, SetAgentExtensionEnabledExtensionMethod, SetAgentHostDetachedWorktreeArchivedExtensionMethod, SetChatWorkspaceExtensionMethod, StopBackgroundWorkExtensionMethod, DeleteAutomationExtensionMethod, supportsAgentHostChatStateFile, supportsAgentHostCreateChatWorkspace, supportsAgentHostDevContainerEngines, supportsAgentHostDevContainers, type IAgentHostExtensionCommandMap, type IAgentHostExtensionInitializeResult, type IAgentHostExtensionServerCommandMap, type IAgentHostMcpAuthenticationRequest, ReadSavedChatExtensionMethod, ArtifactIntegrationExtensionMethod, ArtifactIntegrationUpdateNotification, ClientArtifactIntegrationExtensionMethod, ClientArtifactIntegrationUpdateExtensionMethod, RegisterClientArtifactIntegrationsExtensionMethod, RegisterGitHubEnvironmentExtensionMethod, UnregisterGitHubEnvironmentExtensionMethod, GitHubEnvironmentChangedNotification, ShareDevTunnelExtensionMethod, StopDevTunnelExtensionMethod, RequestDevTunnelSignInExtensionMethod, RequestGitHubEnvironmentServerExtensionMethod, DevTunnelChangedNotification, type IAgentHostGitHubEnvironmentRegistration, AskDecisionsExtensionMethod, supportsAgentHostDecisions } from '../common/agentHostExtensionProtocol.js';
import { agentHostGitHubEnvironmentStatusValidator, getAgentHostGitHubEnvironmentStatus, type IAgentHostGitHubEnvironmentStatus } from '../common/meta/agentHostGitHubEnvironmentMeta.js';
import type { IAgentHostConnectionChannelAction, IAgentHostConnectionChannelSubscription } from '../common/agentHostConnectionChannel.js';
import { agentHostDevTunnelStatusValidator, agentHostDevTunnelValidator, getAgentHostDevTunnelStatus, type IAgentHostDevTunnel, type IAgentHostDevTunnelStatus } from '../common/meta/agentHostDevTunnelMeta.js';
import { supportsAgentHostAutomationHistory } from '../common/meta/agentHostAutomationsMeta.js';
import { supportsAgentHostCopilotExtensions } from '../common/meta/agentHostCopilotExtensionsMeta.js';
import { supportsAgentHostSavedChat, supportsAgentHostSavedChatContinuation } from '../common/meta/agentHostSavedChatMeta.js';
import { reviveSavedChat, type IAgentHostSavedChat, type IAgentHostSavedChatContinuation, type IAgentHostSavedChatContinuationResult } from '../common/agentHostSavedChat.js';
import { McpAuthRequiredReason } from '../common/state/protocol/channels-session/state.js';
import { supportsAgentHostTiming, supportsChatUserInteractionTiming } from '../common/meta/agentHostTimingMeta.js';
import { readCodexSessionModel } from '../common/meta/codexSessionModel.js';
import type { IAgentHostFirstResponseDiagnostic } from '../common/otel/agentHostTiming.js';
import type { IChatUserInteractionTiming } from '../../otel/common/chatUserInteraction.js';
import { AMBIENT_AGENT_HOST_AUTHORITY } from '../common/agentHostConnectionsService.js';
import { createRemoteWatchHandle, type IRemoteWatchHandle } from '../common/agentHostFileSystemProvider.js';
import { AgentSubscriptionManager, ChatStateSubscription, type IActiveSubscriptionInfo, type IAgentSubscription } from '../common/state/agentSubscription.js';
import { agentHostAuthority, createAgentHostResourceUriMapper, fromAgentHostUri, type IAgentHostResourceUriMapper, toAgentHostUri } from '../common/agentHostUri.js';
import { AgentHostWorkspaceTrustForwarder, type IAgentHostWorkspaceTrustCandidates } from './agentHostWorkspaceTrustForwarder.js';
import { AgentHostResourceIdentity, AgentHostResourcePermissionError, IAgentHostResourceService, LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../common/agentHostResourceService.js';
import type { ClientNotificationMap, JsonRpcErrorResponse, JsonRpcRequest, JsonRpcResponse } from '../common/state/protocol/messages.js';
import { ActionType, AuthRequiredReason, type ActionEnvelope, type ChatAction, type ClientAnnotationsAction, type ClientAutomationAction, type ClientAutomationRunAction, type ClientChangesetAction, type ClientModelSourceAction, type INotification, type IRootConfigChangedAction, type SessionAction, type TerminalAction } from '../common/state/sessionActions.js';
import { getOlderHostDefaultChat, getOlderHostSkillCompletion } from './agentHostOlderHostCompatibility.js';
import { MessageAttachmentKind, SessionSummary, ROOT_STATE_URI, StateComponents, isAhpRootChannel, isAhpChatChannel, isSessionChatArchived, isSessionStatusRead, AHP_MODEL_RESPONSE_SCHEME, isAhpModelResponseChannel, ModelResponseLifecycleStatus, type AgentInfo, type ClientPluginCustomization, type ModelResponseState, type SessionState, type Message, type RootState } from '../common/state/sessionState.js';
import type { AgentChatMoveDestination } from '../common/agentHostChatMove.js';
import { ChatMoveDestinationKind } from '../common/state/protocol/channels-chat/commands.js';
import { normalizeLegacyActionEnvelope } from '../common/state/legacyProtocolCompatibility.js';
import { getAgentHostClientProtocolVersions } from '../common/agentHostProtocolCompatibility.js';
import { ChatProvidersConfigKey, ChatProvidersSettingId } from '../common/agentHostChatProviders.js';
import { compareProtocolVersions } from '../common/state/protocol/version/registry.js';
import { ClientProtocolError, CREATE_MODEL_RESPONSE_METHOD, isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse, ProtocolError, ReconnectResultType, JSON_RPC_INTERNAL_ERROR, type CommandMap, type ProtocolMessage, type IStateSnapshot, type SubscribeResult, type JsonRpcNotification, type AhpNotification, getAuthenticateTargetIdentity, isModelSourceAuthenticateTarget } from '../common/state/sessionProtocol.js';
import { type IVscodeUpgradeResult } from '../common/state/protocolUpgrade.js';
import { isClientTransport, NonReconnectableTransportError, AgentHostTransportFailureReason, type IProtocolTransport } from '../common/state/sessionTransport.js';
import { AhpErrorCodes, JsonRpcErrorCodes } from '../common/state/protocol/errors.js';
import { ChannelRecoveryKind, type ChannelFlowControl, type ChannelReceiveLimits } from '../common/state/protocol/common/state.js';
import { ChatSourceKind, ContentEncoding, ResourceRequestParams, type CompletionsParams, type CompletionsResult, type CreateTerminalParams, type ResolveSessionConfigResult, type SessionConfigCompletionsResult } from '../common/state/protocol/commands.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../common/state/protocol/channels-changeset/commands.js';
import { decodeBase64, encodeBase64 } from '../../../base/common/buffer.js';
import { getExpirationTime, getRemainingTimeInSeconds, isExpired } from '../../../base/common/date.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from '../common/state/protocol/channels-automation/commands.js';
import { ILoadEstimator } from '../../../base/parts/ipc/common/ipc.net.js';
import { ProtocolLivenessMonitor } from '../common/protocolLivenessMonitor.js';
import { ITelemetryService, TelemetryLevel, TELEMETRY_CRASH_REPORTER_SETTING_ID, TELEMETRY_OLD_SETTING_ID, TELEMETRY_SETTING_ID } from '../../telemetry/common/telemetry.js';
import { getTelemetryLevel } from '../../telemetry/common/telemetryUtils.js';
import { IAssignmentService } from '../../assignment/common/assignment.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostTelemetryLevelConfigKey, AgentHostTerminalAutoApproveEnabledConfigKey, AgentHostDisableRepoInfoTelemetryConfigKey, AgentHostWorkspaceTrustConfigKey, GLOBAL_AUTO_APPROVE_SETTING_ID, TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID, DISABLE_REPO_INFO_TELEMETRY_SETTING_ID, telemetryLevelToAgentHostConfigValue } from '../common/agentHostSchema.js';
import { addAgentHostConfigurationSyncValue, affectsAgentHostConfigurationSyncValue, formatAgentHostConfigurationSyncValueForLog, getAgentHostConfigurationSyncEntries, getAgentHostConfigurationSyncTarget, resolveAgentHostConfigurationSyncPatch, resolveAgentHostConfigurationSyncValue } from '../common/agentHostConfigurationSync.js';
import { LegacyDynamicAutoTiersConfigKey } from '../common/copilotCliConfig.js';
import { managedPermissionsConfigurationIds, resolveManagedSettingsPermissions, type IAgentHostManagedSettingsPermissions } from '../common/agentHostManagedSettings.js';
import { AgentHostClientConnectionKind, toAgentHostClientMeta } from '../common/agentHostTelemetry.js';
import type { OtlpExportLogsParams } from '../common/state/protocol/channels-otlp/notifications.js';
import type { TelemetryCapabilities } from '../common/state/protocol/channels-otlp/state.js';
import type { Implementation, InitializeResult } from '../common/state/protocol/common/commands.js';
import { derived, observableValue, observableValueOpts, transaction, type IObservable, autorun } from '../../../base/common/observable.js';
import { structuralEquals } from '../../../base/common/equals.js';
import { isFileResourceRead } from '../common/resourceReadLogging.js';
import { ResourceSet } from '../../../base/common/map.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { computeReconnectDelay, DEFAULT_RECONNECT_POLICY, hasExhaustedReconnectAttempts, type IRemoteAgentHostReconnectPolicy } from '../common/reconnectPolicy.js';
import type { IRemoteAgentHostProtocolClient } from '../common/remoteAgentHostService.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../workspace/common/workspaceTrust.js';
import { isWorktreeUnderRepository } from '../common/worktreePaths.js';
import { getConnectionDiagnosticError, sanitizeConnectionDiagnosticText, traceConnectionOperation, type ConnectionCloseReason, type IConnectionDiagnosticEvent, type IConnectionDiagnosticState } from '../common/connectionDiagnostics.js';
import { DevContainerAgentHostProtocolClient } from '../common/devContainerAgentHostProtocolClient.js';
import type { IDevContainerAgentHostMainService } from '../common/devContainerAgentHost.js';

const AHP_CLIENT_CONNECTION_CLOSED = -32000;

/** The first protocol version whose hosts may advertise `multipleChatProviders`. */
const MULTIPLE_CHAT_PROVIDERS_PROTOCOL_VERSION = '1.1.0';

function toAgentExtensionMode(value: unknown): AgentExtensionMode | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	return value === 'disabled' || value === 'load_only' || value === 'load_and_augment' || value === 'unknown'
		? value
		: 'unknown';
}

function isAgentExtensionSource(value: unknown): value is AgentExtensionSource {
	return value === 'user' || value === 'project' || value === 'plugin';
}

function toAgentExtensionStatus(value: unknown): AgentExtensionStatus | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	return value === 'running' || value === 'dormant' || value === 'disabled' || value === 'failed' || value === 'starting' || value === 'unknown'
		? value
		: 'unknown';
}

/**
 * After this much inbound silence, send an application-level `ping` to
 * the remote so we have something to time out on. Reset on any inbound
 * data — busy connections don't generate ping traffic.
 *
 * Mirrors {@link ProtocolConstants.KeepAliveSendTime} from the regular
 * remote extension host stack.
 */
const PING_INTERVAL_MS = 5_000;

const chatPageTurns = 10;

/**
 * Total inbound silence (ping interval + this) before the watchdog force-closes
 * a connection to trigger reconnect. Reset on any inbound data. After a deferred
 * close resumes, this is also the full budget granted before the next liveness check.
 *
 * Matches {@link ProtocolConstants.TimeoutTime} from the regular remote
 * extension host stack.
 */
const LIVENESS_TIMEOUT_MS = 20_000;

function connectionTimeoutError(address: string, silenceMs: number): ProtocolError {
	return new ClientProtocolError(
		AHP_CLIENT_CONNECTION_CLOSED,
		`Connection appears dead: ${address}; no data received for ${silenceMs}ms.`,
	);
}

function connectionClosedError(address: string): ProtocolError {
	return new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, `Connection closed: ${address}`);
}

function connectionDisposedError(address: string): ProtocolError {
	return new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, `Connection disposed: ${address}`);
}

function transportLostError(address: string): ProtocolError {
	return new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, `Transport lost (reconnecting): ${address}`);
}

/**
 * Whether an error means the transport went away rather than the request
 * being rejected on its merits. Such a failure is transient and must stay
 * recoverable, so it is never reclassified as a terminal condition.
 */
function isConnectionClosedError(error: unknown): boolean {
	return error instanceof ProtocolError && error.code === AHP_CLIENT_CONNECTION_CLOSED;
}

interface IRemoteAgentHostExtensionNotificationMap {
	'setClientManagedSettingsPermissions': { params: { permissions: IAgentHostManagedSettingsPermissions } };
	[ClientForwardingDataNotification]: { params: { connection: number; data: string } };
	[ClientForwardingCloseNotification]: { params: { connection: number } };
	[ClientAssignmentContextChangedNotification]: { params: IClientAssignmentContextChangedParams };
}

interface IPendingRequest {
	readonly acceptResult?: (result: unknown) => void;
	readonly deferred: DeferredPromise<unknown>;
	readonly suppressNotFoundWarning: boolean;
	readonly sentAt: number;
}

/**
 * High-level connection state of an {@link AgentHostProtocolClient}.
 * Exposed via {@link AgentHostProtocolClient.onDidChangeConnectionState}
 * so consumers can surface transient reconnect activity in the UI.
 */
export const enum AgentHostClientState {
	/** Initial handshake in progress. */
	Connecting = 'connecting',
	/** The host rejected the initial protocol version; upgrade remains available. */
	Incompatible = 'incompatible',
	/** Transport is open and handshake/reconnect has completed. */
	Connected = 'connected',
	/** Transport closed unexpectedly; an automatic reconnect is in flight or scheduled. */
	Reconnecting = 'reconnecting',
	/** Client has been disposed or has given up reconnecting. Terminal state. */
	Closed = 'closed',
}

/**
 * Reconnect-only bookkeeping. Lives exclusively inside the `Reconnecting`
 * variant of {@link ClientState} so the fields can't be read or mutated when
 * they're not meaningful.
 */
interface IReconnectState {
	/**
	 * Resolves when the current attempt's handshake succeeds; rejected and
	 * replaced (via {@link _newReconnectGate}) on a failed attempt so awaiting
	 * callers see the failure while new callers gate on the next attempt.
	 */
	gate: DeferredPromise<void>;
	/**
	 * Wire messages buffered while the gate is engaged. Drained onto the new
	 * transport by {@link _drainAfterReconnect} once the handshake completes;
	 * survives across failed attempts so messages ride through retry cycles.
	 */
	readonly outbox: ProtocolMessage[];
	/** Number of reconnect attempts performed in this reconnect cycle. */
	attempt: number;
	/** Whether the current attempt has a transport ready for liveness checks. */
	transportConnected: boolean;
	/** Timer for the next scheduled attempt, if any. */
	timeoutHandle: ReturnType<typeof setTimeout> | undefined;
	/** Deadline for the next scheduled attempt, if any. */
	nextAttemptAt: number | undefined;
	deadline: number | undefined;
	remainingTimeMs: number | undefined;
	inFlight: boolean;
}

/**
 * Internal connection state, discriminated by {@link AgentHostClientState}.
 * Mutually-exclusive fields (close error, reconnect bookkeeping) live inside
 * the variant where they're meaningful so callers can't accidentally read or
 * write them in the wrong state.
 */
type ClientState =
	| { readonly kind: AgentHostClientState.Connecting; readonly outbox: ProtocolMessage[] }
	| { readonly kind: AgentHostClientState.Incompatible; readonly error: ProtocolError }
	| { readonly kind: AgentHostClientState.Connected }
	| { readonly kind: AgentHostClientState.Reconnecting; readonly reconnect: IReconnectState }
	| { readonly kind: AgentHostClientState.Closed; readonly error: ProtocolError };

/** Optional configuration for an {@link AgentHostProtocolClient}. */
export interface IAgentHostProtocolClientOptions {
	/** Maps client and host resource identities for non-local connections. */
	readonly resourceUris?: IAgentHostResourceUriMapper;
	/** Seals relay credentials only after independently authenticating the requested recipient key. */
	readonly sealAuthenticationToken?: (request: IMissionControlCredentialSealingRequest) => Promise<string>;
	/** Estimator used to suppress watchdog closes while the local event loop is saturated. Defaults to the shared instance. */
	readonly loadEstimator?: ILoadEstimator;
	/** Stable client identity. Generated when omitted. */
	readonly clientId?: string;
	/** Client implementation metadata advertised during the handshake. */
	readonly clientInfo?: Implementation;
	/** How a dropped transport is restored. Defaults to {@link DEFAULT_RECONNECT_POLICY}. */
	readonly reconnectPolicy?: IRemoteAgentHostReconnectPolicy;
	/** Paired OS power events exclude sleep from the recovery budget. */
	readonly onDidSuspend?: Event<void>;
	readonly onDidResume?: Event<void>;
	/** Refresh connection prerequisites before constructing a replacement transport. */
	readonly prepareReconnect?: () => Promise<void>;
	/** Prepare credentials before initial authentication or restoration; transient failures remain reconnectable. */
	readonly prepareAuthentication?: () => Promise<void>;
	/** Resolves required credentials; acquisition failures are retried unless explicitly non-reconnectable. */
	readonly resolveInitialAuthentication?: () => Promise<AuthenticateParams | undefined>;
	/** Resolves existing credentials for advertised resources before protected requests are released. */
	readonly resolveAdvertisedAuthentication?: (agents: readonly AgentInfo[]) => Promise<readonly AuthenticateParams[]>;
	/** Serves client trust roots on demand only for remotes sharing the client's network. */
	readonly clientCertificates?: IAgentHostClientCertificatesProvider;
	/** Serves proxy resolution and proxy Kerberos tickets only for remotes sharing the client's network. */
	readonly clientProxy?: IAgentHostClientProxyProvider;
	/**
	 * Whether a remote extension host's server uses the client's proxy configuration by default
	 * (`--use-host-proxy`). Otherwise, like its extension host, the remote's agent host only gets
	 * the client's proxy settings when the remote's `http.useLocalProxyConfiguration` is enabled.
	 */
	readonly useHostProxy?: () => boolean;
	/** Forwards the client's Git configuration and identity, Git credentials and agents, e.g., to a Dev Container's agent host. */
	readonly clientForwarding?: IAgentHostClientForwardingProvider;
	/**
	 * Supplies client-space workspace folder URIs belonging to this connection whose
	 * trust may be backed by a canonical URI on another authority (such as a Dev Container's
	 * host folder). Evaluated via {@link IWorkspaceTrustManagementService.getUriTrustInfo}.
	 */
	readonly workspaceTrustCandidates?: IAgentHostWorkspaceTrustCandidates;
	/** Releases resources owned by the logical protocol client after its final disposal. */
	readonly onDispose?: () => void;
}

/** Required credentials were rejected or cannot safely be sent to the host. */
export class InitialAuthenticationError extends NonReconnectableTransportError {
	constructor(error: unknown) {
		super(`Initial authentication failed: ${error instanceof Error ? error.message : String(error)}`, AgentHostTransportFailureReason.AuthenticationFailed);
		this.name = 'InitialAuthenticationError';
		this.cause = error;
	}
}

/** A credential-encryption prerequisite failed without rejecting the credential or recipient. */
export class RetryableAuthenticationError extends Error {
	constructor(error: unknown) {
		super(getErrorMessage(error), { cause: error });
		this.name = 'RetryableAuthenticationError';
	}
}

class AuthenticationEncryptionError extends Error { }

/** Kerberos is only offered for HTTP proxies. */
function isHttpUrl(value: string): boolean {
	try {
		const { protocol, hostname } = new URL(value);
		return (protocol === 'http:' || protocol === 'https:') && !!hostname;
	} catch {
		return false;
	}
}

const mcpAuthenticationRequestValidator = vObj({
	serverName: vString(),
	auth: vObj({
		reason: vEnum(McpAuthRequiredReason.Required, McpAuthRequiredReason.Expired, McpAuthRequiredReason.InsufficientScope),
		resource: vObj({
			resource: vString(),
			resource_name: vOptionalProp(vString()),
			authorization_servers: vOptionalProp(vArray(vString())),
			scopes_supported: vOptionalProp(vArray(vString())),
		}),
		oauthClient: vOptionalProp(vObj({
			clientId: vString(),
			clientSecret: vOptionalProp(vString()),
		})),
		requiredScopes: vOptionalProp(vArray(vString())),
		description: vOptionalProp(vString()),
	}),
});

/**
 * The session state a snapshot carries: the only state with both a
 * `lifecycle` and a chat catalog. The snapshot's resource is the session.
 */
function readSessionStateSnapshot(snapshot: IStateSnapshot): SessionState | undefined {
	const state: object = snapshot.state;
	return hasKey(state, { lifecycle: true, chats: true }) ? state as SessionState : undefined;
}

/**
 * A protocol-level client for a single agent host connection.
 * Manages the transport, handshake, subscriptions, action dispatch,
 * and command/response correlation.
 *
 * Implements {@link IAgentConnection} so consumers can program against
 * a single interface regardless of whether the agent host is local or remote.
 */
export class AgentHostProtocolClient extends Disposable implements IAgentConnection, IRemoteAgentHostProtocolClient {
	private readonly _windowedChannels = this._register(new DisposableMap<string, AgentHostChannelSubscription | AgentHostTcpConnection>());
	private readonly _windowedStateChannels = new Map<string, number>();
	private _channelSubscriptionGeneration = 0;
	private readonly _pendingChannelSubscriptions = new Map<string, {
		/** Cancelled by {@link unsubscribe}: a subscribe not yet sent is dropped, and one already sent has its result discarded. */
		cancellation: CancellationTokenSource;
		requests: number;
		windowed: boolean;
		readonly messages: { readonly message: ProtocolMessage; readonly bytes: number }[];
		bundles?: DisposableMap<string>;
		bufferedBytes: number;
	}>();
	private readonly _tcpBudget = new AgentHostTcpBudget();
	private readonly _channelScheduler = this._register(new MutableDisposable<AgentHostChannelScheduler>());
	private _mcpAuthenticationHandler: ((request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>) | undefined;
	private readonly _recentFoldersProviders = new Set<() => readonly URI[]>();
	private _authenticationTokenSealer: ((request: IMissionControlCredentialSealingRequest) => Promise<string>) | undefined;
	private readonly _trustedAuthenticationTokenSealer: IAgentHostProtocolClientOptions['sealAuthenticationToken'];

	declare readonly _serviceBrand: undefined;

	private readonly _clientId: string;
	private readonly _address: string;
	private readonly _resourceIdentity: AgentHostResourceIdentity;
	private readonly _transportFactory: (() => IProtocolTransport) | undefined;
	private _transport!: IProtocolTransport;
	get clientConnectionKind(): AgentHostClientConnectionKind | undefined { return this._transport.clientConnectionKind; }
	private _relayRootRefresh: { readonly transport: IProtocolTransport; readonly promise: Promise<void> } | undefined;
	private _initialAuthenticationResource: string | undefined;
	private _expiredRelayAuthentication: { readonly transport: IProtocolTransport; readonly resource: string; readonly unsentTurns: Set<number>; readonly pendingTurns: Set<number> } | undefined;
	/** Disposable holding the listeners attached to the current transport. */
	private readonly _transportListeners = this._register(new MutableDisposable<DisposableStore>());
	/** The next reconnect sends `initialize` instead of `reconnect`, so the host decides its capabilities again. */
	private _freshInitializeRequested = false;
	/** Whether to name the chat subscriptions held once the re-initialize for chats with their own agents connects. */
	private _describeChatSubscriptionsOnReconnect = false;
	/** Whether this connection already re-initialized for `multipleChatProviders` since the host's gate last turned on. */
	private _reinitializedForChatProviders = false;
	private readonly _connectionAuthority: string;
	readonly resourceUris: IAgentHostResourceUriMapper;
	private readonly _workspaceTrustForwarder: AgentHostWorkspaceTrustForwarder;
	/** True while post-handshake setup can send root config directly ahead of queued outbox traffic. */
	private _canSendHandshakeConfig = false;
	private _serverSeq = 0;
	private _nextClientSeq = 1;
	private _defaultDirectory: string | undefined;
	/**
	 * Latest `initialize` response from the host. Captured at the end of
	 * {@link connect} and re-captured after a soft-reconnect that pulled
	 * a fresh snapshot. `undefined` before the handshake completes.
	 */
	private readonly _initializeResult = observableValue<IAgentHostExtensionInitializeResult | undefined>('agentHostInitializeResult', undefined);
	private readonly _gitHubEnvironment = observableValueOpts<IAgentHostGitHubEnvironmentStatus | undefined>({ owner: this, debugName: 'agentHostGitHubEnvironment', equalsFn: structuralEquals }, undefined);
	private readonly _devTunnel = observableValueOpts<IAgentHostDevTunnelStatus | undefined>({ owner: this, debugName: 'agentHostDevTunnel', equalsFn: structuralEquals }, undefined);
	private _authenticationHandshake: Pick<InitializeResult, '_meta'> | undefined;
	/** This window's experiment assignment context, or `undefined` until it is known. */
	private _assignmentContext: string | undefined;
	/** The assignment context the host last received from this client, through a handshake or a notification. */
	private _hostAssignmentContext: string | undefined;
	private _assignmentContextRequest = 0;
	readonly sandboxCertificateInstallationSupported = derived(this, reader => supportsSandboxCertificateInstallation(this._initializeResult.read(reader)));
	readonly sandboxCertificateRotationSupported = derived(this, reader => supportsSandboxCertificateRotation(this._initializeResult.read(reader)));
	readonly sandboxCertificateRemovalSupported = derived(this, reader => supportsSandboxCertificateRemoval(this._initializeResult.read(reader)));
	readonly sandboxCertificateRefreshSupported = derived(this, reader => supportsSandboxCertificateRefresh(this._initializeResult.read(reader)));
	readonly sandboxRequirementsSupported = derived(this, reader => supportsSandboxRequirements(this._initializeResult.read(reader)));
	readonly agentHostRestartSupported = derived(this, reader => supportsAgentHostRestart(this._initializeResult.read(reader)));
	get supportsConversationImport(): boolean {
		return supportsAgentHostCreateSessionImport(this._initializeResult.get());
	}
	private readonly _devContainerService = this._register(new DevContainerAgentHostProtocolClient((method, params) => this._sendExtensionRequest(method, params), () => supportsAgentHostDevContainerEngines(this._initializeResult.get())));

	get devContainerService(): IDevContainerAgentHostMainService | undefined {
		return this._state.kind !== AgentHostClientState.Closed && this._state.kind !== AgentHostClientState.Incompatible && supportsAgentHostDevContainers(this._initializeResult.get())
			? this._devContainerService
			: undefined;
	}

	private readonly _subscriptionManager: AgentSubscriptionManager;

	private readonly _onDidAction = this._register(new Emitter<ActionEnvelope>());
	readonly onDidAction = this._onDidAction.event;
	/** Connection channel subscribers, by channel. Their actions have the channel's own sequence and reach only them. */
	private readonly _connectionChannels = new Map<string, (envelope: { readonly serverSeq: number; readonly action: object }) => void>();
	private readonly _artifactIntegrationUpdates = this._register(new Emitter<ArtifactIntegrationUpdate>());
	private readonly _artifactIntegrationReset = this._register(new Emitter<void>());
	/** The most recent {@link serveArtifactIntegrations} registration; earlier registrations stay inert. */
	private readonly _artifactIntegrationRegistration = observableValue<IDisposable | undefined>(this, undefined);
	/** Answers the host's requests for the integrations this client serves on the current connection. */
	private _servedArtifactIntegrations: IArtifactIntegrationTransport | undefined;

	private readonly _onDidNotification = this._register(new Emitter<INotification>());
	readonly onDidNotification = this._onDidNotification.event;

	private readonly _onMcpNotification = this._register(new Emitter<IMcpNotification>());
	readonly onMcpNotification = this._onMcpNotification.event;

	/**
	 * Fires for every `otlp/exportLogs` notification the host sends on a
	 * channel this client has subscribed to. Each payload is an
	 * OTLP/JSON `ExportLogsServiceRequest` value verbatim; consumers
	 * decode it (see `iterateOtlpLogRecords`) and route the records to a
	 * registered logger or sink.
	 *
	 * Channel URIs are kept opaque on the wire so the same event covers
	 * every {@link TelemetryCapabilities.logs} URI the host advertises —
	 * subscribers should filter by `channel` if they care.
	 */
	private readonly _onDidReceiveOtlpLogs = this._register(new Emitter<OtlpExportLogsParams>());
	readonly onDidReceiveOtlpLogs = this._onDidReceiveOtlpLogs.event;

	private readonly _onDidClose = this._register(new Emitter<AgentHostTransportFailureReason | undefined>());
	readonly onDidClose = this._onDidClose.event;
	private readonly _onDidInvalidateTransport = this._register(new Emitter<IProtocolTransport>());

	private readonly _onDidFatalClose = this._register(new Emitter<ProtocolError>());
	readonly onDidFatalClose = this._onDidFatalClose.event;

	private readonly _onDidChangeConnectionState = this._register(new Emitter<AgentHostClientState>());
	readonly onDidChangeConnectionState = this._onDidChangeConnectionState.event;
	private readonly _connectionAvailable = observableValue(this, false);
	/** Whether the client is connected; already current when {@link onDidChangeConnectionState} listeners run. */
	readonly connectionAvailable: IObservable<boolean> = this._connectionAvailable;
	readonly artifactIntegrationTransport = {
		onDidUpdate: this._artifactIntegrationUpdates.event,
		onDidReset: this._artifactIntegrationReset.event,
		available: this.connectionAvailable,
		request: (request: ArtifactIntegrationRequest) => this.artifactIntegrationRequest(request),
	};
	private readonly _onDidReconnect = this._register(new Emitter<void>());
	readonly onDidReconnect = this._onDidReconnect.event;
	private readonly _onDidScheduleReconnect = this._register(new Emitter<void>());
	readonly onDidScheduleReconnect = this._onDidScheduleReconnect.event;
	private readonly _onDidConnectionDiagnostic = this._register(new Emitter<IConnectionDiagnosticEvent>());
	readonly onDidConnectionDiagnostic = this._onDidConnectionDiagnostic.event;
	private _diagnosticAttemptId = generateUuid();
	private _lastSuccessfulResponseAt: number | undefined;

	getConnectionDiagnosticState(): IConnectionDiagnosticState {
		const reconnect = this._state.kind === AgentHostClientState.Reconnecting ? this._state.reconnect : undefined;
		return {
			connectionState: this._state.kind,
			authenticationRestorePending: this._authenticationRestorePending,
			lastSuccessfulResponseAgeMs: this._lastSuccessfulResponseAt === undefined ? undefined : Math.max(0, Date.now() - this._lastSuccessfulResponseAt),
			reconnectAttempt: reconnect?.attempt,
			reconnectScheduled: reconnect?.timeoutHandle !== undefined,
			reconnectDelayMs: reconnect?.nextAttemptAt === undefined ? undefined : Math.max(0, reconnect.nextAttemptAt - Date.now()),
		};
	}

	private _diagnostic(phase: string, detail: string, closeReason?: ConnectionCloseReason): void {
		this._onDidConnectionDiagnostic.fire({ operationId: this._clientId, attemptId: this._diagnosticAttemptId, phase, outcome: 'info', timestamp: Date.now(), detail, ...(closeReason ? { closeReason } : {}) });
	}

	private _traceConnection<T>(phase: string, operation: () => Promise<T>, session?: URI): Promise<T> {
		const attemptId = phase.startsWith('session.') || phase.startsWith('repository.') ? undefined : this._diagnosticAttemptId;
		const transport = this._transport;
		return traceConnectionOperation(event => this._onDidConnectionDiagnostic.fire({
			...event, attemptId, ...(session ? { sessionResource: session.toString() } : {}),
			...(event.outcome === 'failed' && phase.startsWith('transport.') && transport.closeReason ? { closeReason: transport.closeReason } : {}),
		}), phase, operation);
	}

	/** Adds content-free diagnostics for client-side repository preparation on this connection. */
	traceRepositoryPreparation<T>(phase: 'repository.prepare' | 'repository.clone', operation: () => Promise<T>): Promise<T> {
		return this._traceConnection(phase, operation);
	}

	/**
	 * Discriminated state union. Read via narrowing (`_state.kind === ...`);
	 * reconnect-only fields like the gate/outbox/attempt counter are only
	 * accessible while {@link _state.kind} is {@link AgentHostClientState.Reconnecting},
	 * and protocol errors are only accessible while the state is
	 * {@link AgentHostClientState.Incompatible} or {@link AgentHostClientState.Closed}.
	 */
	private _state: ClientState = { kind: AgentHostClientState.Connecting, outbox: [] };

	/** Pending JSON-RPC requests keyed by request id. */
	private readonly _pendingRequests = new Map<number, IPendingRequest>();
	private readonly _authentication = new Map<string, { readonly params: AuthenticateParams; readonly expiresAt: number | undefined }>();
	private readonly _authenticationOperations = this._register(new DisposableMap<string, CancellationTokenSource>());
	private _nextRequestId = 1;

	/**
	/**
	 * Reverse requests awaiting a response, scoped to their incoming transport.
	 * An active count proves the host is waiting for client work rather than
	 * being silently dead.
	 */
	private readonly _pendingReverseRequests = new WeakMap<IProtocolTransport, number>();

	/** Channels awaiting a post-authentication snapshot. Entries survive interrupted recovery attempts. */
	private readonly _subscriptionsAwaitingRestore = new Set<string>();

	/** Keeps an interrupted authentication pass pending until a replacement connection finishes it. */
	private _authenticationRestorePending = false;

	private readonly _liveness: ProtocolLivenessMonitor;
	private readonly _relayKeepAliveTimer = this._register(new IntervalTimer());
	private _relayKeepAlivePending: Promise<unknown> | undefined;
	private readonly _clientInfo: Implementation | undefined;
	private readonly _reconnectPolicy: IRemoteAgentHostReconnectPolicy;
	private readonly _prepareReconnect: (() => Promise<void>) | undefined;
	private readonly _prepareAuthentication: (() => Promise<void>) | undefined;
	private readonly _reconnectDeadlineTimer = this._register(new TimeoutTimer());
	private _isSuspended = false;
	private _resumeGate: DeferredPromise<void> | undefined;
	private _firstSessionRequestPending = false;
	private _firstSessionOpenPending = false;
	private _connectionOperation: 'connect' | 'recover' = 'connect';
	private readonly _resolveInitialAuthentication: (() => Promise<AuthenticateParams | undefined>) | undefined;
	private readonly _resolveAdvertisedAuthentication: IAgentHostProtocolClientOptions['resolveAdvertisedAuthentication'];
	private readonly _clientCertificates: IAgentHostProtocolClientOptions['clientCertificates'];
	private readonly _clientProxy: IAgentHostProtocolClientOptions['clientProxy'];
	private readonly _useHostProxy: IAgentHostProtocolClientOptions['useHostProxy'];
	private readonly _clientForwarding: IAgentHostProtocolClientOptions['clientForwarding'];
	private _lastSecondaryAssignmentContext: string | undefined;
	/** Connections the host opened to the client's agents, which end with the transport they were opened on. */
	private readonly _forwardedConnections = new Map<number, { readonly connection: IClientForwardingConnection; readonly store: DisposableStore }>();
	/** Changes when the forwarded connections close with their transport, so ones still opening are dropped. */
	private _forwardingGeneration = 0;
	private readonly _onDispose: (() => void) | undefined;
	private _didDispose = false;

	/**
	 * URIs we have already granted implicit read access for on this connection.
	 * Uses URI-aware comparison to dedupe repeat sends and is cleared with the connection.
	 */
	private readonly _grantedImplicitReadUris = new ResourceSet();
	private readonly _implicitReadGrants = this._register(new DisposableStore());
	// The host can retry a published path after the local scope closes, including across a transport reconnect.
	private readonly _publishedBundles = this._register(new DisposableMap<string>());
	private readonly _outboxBundles = this._register(new DisposableMap<string>());

	get clientId(): string {
		return this._clientId;
	}

	get address(): string {
		return this._address;
	}

	get defaultDirectory(): string | undefined {
		return this._defaultDirectory;
	}

	get connectionState(): AgentHostClientState {
		return this._state.kind;
	}

	get connectionError(): ProtocolError | undefined {
		return this._state.kind === AgentHostClientState.Incompatible || this._state.kind === AgentHostClientState.Closed
			? this._state.error : undefined;
	}

	/** Deadline for the next scheduled reconnect attempt, if one is pending. */
	get nextReconnectAt(): number | undefined {
		return this._state.kind === AgentHostClientState.Reconnecting
			? this._state.reconnect.nextAttemptAt
			: undefined;
	}

	/** The versions offered in `initialize`; read on every connection, so the setting applies from the next one. */
	private _offeredProtocolVersions(): string[] {
		return getAgentHostClientProtocolVersions(this._configurationService.getValue<boolean>(ChatProvidersSettingId.Enabled) === true);
	}

	/**
	 * The latest `initialize` response from the host, or `undefined` if
	 * the handshake has not completed yet. Exposed observably so callers can
	 * react as advertised capabilities (telemetry, `completionTriggerCharacters`,
	 * `terminalCommandPrefix`, ...) arrive.
	 */
	get initializeResult(): IObservable<InitializeResult | undefined> {
		return this._initializeResult;
	}

	get gitHubEnvironment(): IObservable<IAgentHostGitHubEnvironmentStatus | undefined> {
		return this._gitHubEnvironment;
	}

	get devTunnel(): IObservable<IAgentHostDevTunnelStatus | undefined> {
		return this._devTunnel;
	}

	constructor(
		identity: AgentHostResourceIdentity,
		transportOrFactory: IProtocolTransport | (() => IProtocolTransport),
		options: IAgentHostProtocolClientOptions | undefined,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostResourceService private readonly _resourceService: IAgentHostResourceService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IWorkspaceTrustEnablementService private readonly _workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustRequestService private readonly _workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IAssignmentService private readonly _assignmentService: IAssignmentService,
	) {
		super();
		this._resourceIdentity = identity;
		this._address = identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? AMBIENT_AGENT_HOST_AUTHORITY : identity;
		this._clientId = options?.clientId ?? generateUuid();
		this._connectionAuthority = identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? AMBIENT_AGENT_HOST_AUTHORITY : agentHostAuthority(identity);
		this.resourceUris = options?.resourceUris ?? createAgentHostResourceUriMapper(this._connectionAuthority);
		this._liveness = this._register(new ProtocolLivenessMonitor({
			pingIntervalMs: PING_INTERVAL_MS,
			timeoutMs: LIVENESS_TIMEOUT_MS,
			loadEstimator: options?.loadEstimator,
			canCheck: () => this._canCheckLiveness(),
			canTimeout: () => this._transport.clientConnectionKind !== AgentHostClientConnectionKind.Local
				&& this._transport.clientConnectionKind !== AgentHostClientConnectionKind.RemoteExtensionHost,
			shouldDefer: () => (this._pendingReverseRequests.get(this._transport) ?? 0) > 0,
			onPing: () => this._onPingTimer(),
			onTimeout: silence => this._onLivenessTimeout(silence),
			onDeferred: duration => this._logService.trace(
				`[RemoteAgentHostProtocol] Liveness: deferring close for ${duration}ms; ${this._pendingReverseRequests.get(this._transport) ?? 0} reverse request(s) outstanding.`,
			),
		}));
		if (options?.onDidSuspend && options.onDidResume) {
			this._register(options.onDidSuspend(() => this._suspendReconnectDeadline()));
			this._register(options.onDidResume(() => this._resumeReconnectDeadline()));
		}
		this._clientInfo = options?.clientInfo;
		this._reconnectPolicy = options?.reconnectPolicy ?? DEFAULT_RECONNECT_POLICY;
		this._prepareReconnect = options?.prepareReconnect;
		this._prepareAuthentication = options?.prepareAuthentication;
		this._resolveInitialAuthentication = options?.resolveInitialAuthentication;
		this._trustedAuthenticationTokenSealer = options?.sealAuthenticationToken;
		this._resolveAdvertisedAuthentication = options?.resolveAdvertisedAuthentication;
		this._clientCertificates = options?.clientCertificates;
		this._clientProxy = options?.clientProxy;
		this._useHostProxy = options?.useHostProxy;
		if (this._clientProxy) {
			this._register(this._clientProxy.onDidChange(() => this._notifyClientProxyChanged()));
		}
		this._clientForwarding = options?.clientForwarding;
		this._register(toDisposable(() => this._closeForwardedConnections()));
		this._onDispose = options?.onDispose;

		if (typeof transportOrFactory === 'function') {
			this._transportFactory = transportOrFactory;
			this._installTransport(transportOrFactory());
		} else {
			this._transportFactory = undefined;
			this._installTransport(transportOrFactory);
		}

		this._subscriptionManager = this._register(new AgentSubscriptionManager(
			this._clientId,
			() => this.nextClientSeq(),
			msg => this._logService.warn(`[AgentHostProtocolClient] ${msg}`),
			resource => this.subscribe(resource),
			resource => this.unsubscribe(resource),
		));

		// Forward action envelopes from the transport to the subscription manager
		this._register(this.onDidAction(envelope => {
			this._subscriptionManager.receiveEnvelope(envelope);
		}));
		// The host's gate for chats with their own agents usually turns on through this client's own mirror, after the handshake.
		this._register(this._subscriptionManager.rootState.onDidChange(() => this._maybeReinitializeForChatProviders()));
		this._register(this.onDidChangeConnectionState(() => this._maybeReinitializeForChatProviders()));

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			const affectsTelemetryLevel = e.affectsConfiguration(TELEMETRY_SETTING_ID) || e.affectsConfiguration(TELEMETRY_OLD_SETTING_ID) || e.affectsConfiguration(TELEMETRY_CRASH_REPORTER_SETTING_ID);
			if (affectsTelemetryLevel) {
				// An assignment context that changed while telemetry was below `all` has not been sent.
				this._syncAssignmentContext();
			}
			// Changes after the handshake's config push count too: a remote window rescopes the proxy settings once it
			// knows the remote environment, which can be while the handshake still authenticates.
			if ((this._state.kind !== AgentHostClientState.Connected && !this._canSendHandshakeConfig) || this._isWebPubSubRelay()) {
				return;
			}
			const patch: Record<string, unknown> = {};
			// These keys are host-level and last-writer-wins across windows.
			const mirrored: string[] = [];
			// Mirrored values exclude workspace, folder, and memory layers, so changes from those layers cannot affect them.
			if (e.source !== ConfigurationTarget.WORKSPACE && e.source !== ConfigurationTarget.WORKSPACE_FOLDER && e.source !== ConfigurationTarget.MEMORY) {
				const target = getAgentHostConfigurationSyncTarget(this._resourceIdentity);
				const useHostProxy = this._useHostProxy?.() === true;
				for (const entry of getAgentHostConfigurationSyncEntries(target)) {
					if (!affectsAgentHostConfigurationSyncValue(e, entry)) {
						continue;
					}
					const value = resolveAgentHostConfigurationSyncValue(this._configurationService, entry, target, useHostProxy);
					if (value !== undefined) {
						for (const key of addAgentHostConfigurationSyncValue(this._configurationService, patch, entry, value)) {
							mirrored.push(`${key}=${formatAgentHostConfigurationSyncValueForLog(entry.settingId, patch[key])} (${entry.settingId})`);
						}
					}
				}
			}
			if (Object.keys(patch).length) {
				this._logService.info(`[RemoteAgentHostProtocol] Mirroring configuration to host root config from ${ConfigurationTargetToString(e.source)}: ${mirrored.join(', ')}`);
				this._dispatchRootConfig(patch);
			}
			if (e.affectsConfiguration(ChatProvidersSettingId.Enabled)) {
				// The host's gate may already be on (e.g. mirrored by another window), so its root state won't change.
				this._maybeReinitializeForChatProviders();
			}
			if (e.affectsConfiguration(GLOBAL_AUTO_APPROVE_SETTING_ID)) {
				this._updateAutoApprovePolicyRestriction();
			}
			if (affectsTelemetryLevel) {
				this._updateTelemetryLevel();
			}
			if (e.affectsConfiguration(TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID)) {
				this._updateTerminalAutoApproveEnabled();
			}
			if (e.affectsConfiguration(DISABLE_REPO_INFO_TELEMETRY_SETTING_ID)) {
				this._updateDisableRepoInfoTelemetry();
			}
			if (managedPermissionsConfigurationIds.some(settingId => e.affectsConfiguration(settingId))) {
				void this._updateManagedSettingsPermissions();
			}
		}));

		this._workspaceTrustForwarder = this._register(new AgentHostWorkspaceTrustForwarder(
			{
				resourceIdentity: this._resourceIdentity,
				address: this._address,
				connectionAuthority: this._connectionAuthority,
				resourceUris: this.resourceUris,
				candidates: options?.workspaceTrustCandidates,
				isConnected: () => this._state.kind === AgentHostClientState.Connected,
				canDispatch: () => this._state.kind === AgentHostClientState.Connected || this._canSendHandshakeConfig,
				dispatch: trust => this._dispatchRootConfig({ [AgentHostWorkspaceTrustConfigKey]: trust }),
			},
			this._workspaceTrustEnablementService,
			this._workspaceTrustManagementService,
			this._logService,
		));

		if (!isClientTransport(this._transport)) {
			// Passive transports are already connected when constructed.
			this._resetLivenessTimers();
		}

		this._register(this._assignmentService.onDidRefetchAssignments(() => void this._refreshAssignmentContext()));
		void this._refreshAssignmentContext();
	}

	/**
	 * Install a transport and wire listeners. Used both for the initial
	 * transport and for replacements created by the factory during a
	 * transport-level reconnect.
	 */
	private _installTransport(transport: IProtocolTransport): void {
		this._canSendHandshakeConfig = false;
		this._lastSuccessfulResponseAt = undefined;
		const listeners = new DisposableStore();
		listeners.add(transport);
		listeners.add(transport.onMessage(msg => this._handleMessage(msg)));
		if (transport.onDidReceiveData) {
			listeners.add(transport.onDidReceiveData(() => this._recordInboundTraffic()));
		}
		listeners.add(transport.onClose(() => this._handleTransportClose()));
		if (transport.onDidCloseDetails) {
			listeners.add(transport.onDidCloseDetails(close => {
				this._diagnostic('transport.closeDetails', `code=${close.code ?? 'unavailable'}; wasClean=${close.wasClean ?? 'unavailable'}; reason=${sanitizeConnectionDiagnosticText(close.reason ?? '(unavailable)')}`);
			}));
		}
		if (this._relayRootRefresh && this._relayRootRefresh.transport !== transport) {
			this._subscriptionManager.cancelSnapshotRefresh(URI.parse(ROOT_STATE_URI));
			this._relayRootRefresh = undefined;
		}
		this._transport = transport;
		this._expiredRelayAuthentication = undefined;
		this._transportListeners.value = listeners;
	}

	/**
	 * Transition to a new {@link ClientState}. Fires {@link onDidChangeConnectionState}
	 * only when the variant kind actually changes; in-place mutation of
	 * reconnect-state fields (e.g. swapping the gate on a failed retry) does
	 * NOT count as a transition and produces no event.
	 */
	private _transitionTo(next: ClientState): void {
		if (this._state.kind === next.kind) {
			return;
		}
		this._canSendHandshakeConfig = false;
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			this._reconnectDeadlineTimer.cancel();
			const reconnect = this._state.reconnect;
			if (reconnect.timeoutHandle !== undefined) {
				clearTimeout(reconnect.timeoutHandle);
				reconnect.timeoutHandle = undefined;
			}
			reconnect.nextAttemptAt = undefined;
		}
		if (this._state.kind === AgentHostClientState.Connected && next.kind === AgentHostClientState.Reconnecting) {
			this._connectionOperation = 'recover';
		}
		this._state = next;
		if (next.kind !== AgentHostClientState.Reconnecting) {
			// Sent messages have transferred their holds; the remaining queued publications were discarded.
			this._outboxBundles.clearAndDisposeAll();
		}
		if (next.kind === AgentHostClientState.Connected) {
			this._firstSessionRequestPending = true;
			this._firstSessionOpenPending = true;
		}
		if (next.kind === AgentHostClientState.Reconnecting) {
			this._armReconnectDeadline(next.reconnect);
		}
		if (next.kind === AgentHostClientState.Reconnecting || next.kind === AgentHostClientState.Closed) {
			this._devContainerService.connectionClosed();
		}
		this._connectionAvailable.set(next.kind === AgentHostClientState.Connected, undefined);
		this._onDidChangeConnectionState.fire(next.kind);
	}

	private _newReconnectGate(): DeferredPromise<void> {
		const deferred = new DeferredPromise<void>();
		// Always-attached handler so a rejection without an awaiter (e.g. a
		// retry-fail during the reconnect RPC bypass window) doesn't get
		// flagged as unhandled. Actual consumers attach their own `.then`/`await`.
		deferred.p.then(undefined, () => { /* swallow — each real consumer handles its own await */ });
		return deferred;
	}

	private _newReconnectState(): IReconnectState {
		return {
			gate: this._newReconnectGate(), outbox: [], attempt: 0, transportConnected: false,
			timeoutHandle: undefined, nextAttemptAt: undefined,
			deadline: this._isSuspended || this._reconnectPolicy.maxElapsedTimeMs === undefined ? undefined : Date.now() + this._reconnectPolicy.maxElapsedTimeMs,
			remainingTimeMs: this._isSuspended ? this._reconnectPolicy.maxElapsedTimeMs : undefined,
			inFlight: false,
		};
	}

	private _armReconnectDeadline(reconnect: IReconnectState): void {
		if (reconnect.deadline !== undefined) {
			this._reconnectDeadlineTimer.setIfNotSet(() => {
				if (this._state.kind === AgentHostClientState.Reconnecting && this._state.reconnect === reconnect) {
					this._handleReconnectTimeout();
				}
			}, Math.max(0, reconnect.deadline - Date.now()));
		}
	}

	private _suspendReconnectDeadline(): void {
		if (this._isSuspended) {
			return;
		}
		this._isSuspended = true;
		this._resumeGate = new DeferredPromise<void>();
		this._diagnostic('power.suspend', '');
		this._cancelLivenessTimers();
		this._relayKeepAliveTimer.cancel();
		if (this._transportFactory && (this._state.kind === AgentHostClientState.Connected || this._state.kind === AgentHostClientState.Connecting)) {
			this._transportListeners.clear();
			this._handleTransportClose('osSuspend');
		}
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			const reconnect = this._state.reconnect;
			if (reconnect.deadline !== undefined) {
				reconnect.remainingTimeMs = Math.max(0, reconnect.deadline - Date.now());
				reconnect.deadline = undefined;
				this._reconnectDeadlineTimer.cancel();
			}
			if (reconnect.timeoutHandle !== undefined) {
				clearTimeout(reconnect.timeoutHandle);
				reconnect.timeoutHandle = undefined;
				reconnect.nextAttemptAt = undefined;
				this._onDidScheduleReconnect.fire();
			}
		}
	}

	private _resumeReconnectDeadline(): void {
		if (!this._isSuspended) {
			return;
		}
		this._isSuspended = false;
		this._resumeGate?.complete();
		this._resumeGate = undefined;
		this._diagnostic('power.resume', '');
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			const reconnect = this._state.reconnect;
			if (reconnect.remainingTimeMs !== undefined) {
				reconnect.deadline = Date.now() + reconnect.remainingTimeMs;
				reconnect.remainingTimeMs = undefined;
				this._armReconnectDeadline(reconnect);
			}
			if (reconnect.transportConnected) {
				this._recordInboundTraffic();
			}
			if (!reconnect.inFlight) {
				this._scheduleReconnect();
			}
		} else if (this._state.kind === AgentHostClientState.Connected) {
			this._recordInboundTraffic();
			this._startRelayKeepAlive(this._initializeResult.get()?._meta);
		}
	}

	private _handleReconnectTimeout(): void {
		const message = localize('agentHost.reconnectTimedOut', "Automatic reconnect timed out after {0}ms.", this._reconnectPolicy.maxElapsedTimeMs);
		this._diagnostic('reconnect.timedOut', message);
		this._logService.warn(`[RemoteAgentHostProtocol] ${message}`);
		this._handleFatalClose(new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, message));
	}

	private _checkReconnectState(reconnect: IReconnectState): boolean {
		if (this._state.kind !== AgentHostClientState.Reconnecting || this._state.reconnect !== reconnect) {
			return false;
		}
		if (reconnect.deadline !== undefined && Date.now() >= reconnect.deadline) {
			this._handleReconnectTimeout();
			return false;
		}
		return true;
	}

	private async _continueReconnectAfterResume(reconnect: IReconnectState, attempt: number, transport?: IProtocolTransport): Promise<boolean> {
		while (this._resumeGate) {
			await this._raceClose(this._resumeGate.p, transport);
		}
		if (!this._checkReconnectState(reconnect) || reconnect.attempt !== attempt) {
			return false;
		}
		if (transport && (transport !== this._transport || !reconnect.transportConnected)) {
			throw transportLostError(this._address);
		}
		return true;
	}

	override dispose(): void {
		if (!this._didDispose) {
			this._didDispose = true;
			try {
				this._onDispose?.();
			} catch (error) {
				this._logService.warn('[AgentHostProtocolClient] Dispose callback failed', error);
			}
		}
		this._handleClose(connectionDisposedError(this._address));
		super.dispose();
	}

	/**
	 * Connect to the remote agent host and perform the protocol handshake.
	 */
	async connect(): Promise<void> {
		const watch = StopWatch.create(false);
		let stage = 'transport';
		try {
			if (isClientTransport(this._transport)) {
				const transport = this._transport;
				await this._traceConnection('transport.connect', () => this._raceClose(transport.connect(), this._transportFactory ? transport : undefined));
			}
			if (this._state.kind !== AgentHostClientState.Connecting) {
				throw transportLostError(this._address);
			}
			// Arm the watchdog before the handshake, as a reconnect does. A relay can be up and
			// acknowledging publishes while the host behind it never answers `initialize`; without a
			// liveness check the handshake would wait on that silence indefinitely.
			this._recordInboundTraffic();

			stage = 'initialize';
			const result = await this._traceConnection('protocol.initialize', () => this._dispatchRequest<IAgentHostExtensionInitializeResult>('initialize', {
				channel: ROOT_STATE_URI,
				// Advertise every compatible version, most-preferred first, so an
				// older host (a cloud sandbox running a 0.5.x `copilotd`) can negotiate down
				// instead of rejecting the connection. A current host still picks the newest.
				protocolVersions: this._offeredProtocolVersions(),
				clientId: this._clientId,
				clientInfo: this._clientInfo,
				_meta: this._clientMeta(),
				initialSubscriptions: [ROOT_STATE_URI],
			}, {
				bypassInitializeQueue: true,
				acceptResult: value => this._applySecondaryAssignmentContext(readAgentHostSecondaryAssignmentContext(value)),
			}));
			if (this._state.kind !== AgentHostClientState.Connecting) {
				throw transportLostError(this._address);
			}
			this._logService.info(`[RemoteAgentHostProtocol] Initialized: address=${this._address} clientId=${this._clientId} durationMs=${watch.elapsed()}`);
			this._canSendHandshakeConfig = true;
			const workspaceTrustReady = this._applyInitializeResult(result);
			// Keep the snapshot even if connection setup must finish on a later replay reconnect.
			this._hydrateInitializedRootState(result);
			if (this._resolveInitialAuthentication || this._resolveAdvertisedAuthentication || this._authentication.size > 0) {
				stage = 'authentication';
				await this._traceConnection('protocol.authentication', () => this._restoreAuthentication(AgentHostClientState.Connecting));
				if (this._state.kind !== AgentHostClientState.Connecting) {
					throw transportLostError(this._address);
				}
			}
			if (workspaceTrustReady) {
				stage = 'workspaceTrust';
				await this._raceClose(workspaceTrustReady);
				if (this._state.kind !== AgentHostClientState.Connecting) {
					throw transportLostError(this._address);
				}
			}

			if (isClientTransport(this._transport) && this._state.kind === AgentHostClientState.Connecting) {
				for (const message of this._state.outbox) {
					this._sendMessage(message);
				}
				this._state.outbox.length = 0;
			}
			this._transitionTo({ kind: AgentHostClientState.Connected });
			this._diagnostic('connection.ready', `clientId=${this._clientId}`);
			this._resetLivenessTimers();
		} catch (error) {
			this._logService.warn(`[RemoteAgentHostProtocol] Connection failed: address=${this._address} clientId=${this._clientId} stage=${stage} durationMs=${watch.elapsed()} pendingRequests=${this._pendingRequests.size}`);
			const protocolError = error instanceof ProtocolError
				? error
				: new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, error instanceof Error ? error.message : String(error));
			if (protocolError.code === AhpErrorCodes.UnsupportedProtocolVersion) {
				this._diagnostic('protocol.incompatible', '');
				this._cancelLivenessTimers();
				if (this._state.kind === AgentHostClientState.Connecting) {
					this._state.outbox.length = 0;
				}
				this._rejectPendingRequests(protocolError);
				this._transitionTo({ kind: AgentHostClientState.Incompatible, error: protocolError });
				throw error;
			}
			if (error instanceof NonReconnectableTransportError) {
				this._diagnostic(error instanceof InitialAuthenticationError ? 'authentication.failed' : 'reconnect.nonReconnectable', '');
				this._handleFatalClose(protocolError, error.reason);
				throw error;
			}
			if (this._state.kind === AgentHostClientState.Reconnecting) {
				throw error;
			}
			if ((protocolError.code === AHP_CLIENT_CONNECTION_CLOSED || (stage === 'authentication' && protocolError.code === JSON_RPC_INTERNAL_ERROR))
				&& this._beginReconnectFromConnecting(protocolError)) {
				throw error;
			}
			this._handleClose(protocolError);
			throw error;
		}
	}

	/**
	 * Externally signal that the transport has closed. Used by services
	 * managing a passive transport (SSH / dev-tunnels) when they observe
	 * a connection-loss IPC event independent of the transport's own
	 * onClose — without this, a single dropped IPC delivery on the
	 * transport's close channel leaves the client stranded in
	 * `Connected` until its watchdog fires (which can take hours when
	 * the renderer is backgrounded and `setTimeout` is throttled).
	 *
	 * Idempotent — no-op if already closed or mid-reconnect.
	 */
	notifyTransportClosed(): void {
		this._handleTransportClose('externalClose');
	}

	/** Close this client's transport without retrying or shutting down a host shared by other windows. */
	disconnect(): void {
		this._handleClose(connectionClosedError(this._address));
		this._transportListeners.clear();
	}

	/**
	 * Called from the transport's `onClose` event. When a {@link _transportFactory}
	 * is configured we attempt to soft-reconnect rather than fire `onDidClose` —
	 * the protocol-level `reconnect` request lets the server replay missed
	 * actions and preserves the `clientId` so pending tool calls etc. are not
	 * cancelled by the host-side disconnect timeout. Without a factory
	 * (passive-transport SSH/relay path) we fall back to "close means closed"
	 * and let the service decide whether to spin up a fresh client.
	 */
	private _handleTransportClose(reason: ConnectionCloseReason = this._transport.closeReason ?? 'unknown'): void {
		this._canSendHandshakeConfig = false;
		this._closeTransportChannels();
		this._closeForwardedConnections();
		this._onDidInvalidateTransport.fire(this._transport);
		this._relayKeepAliveTimer.cancel();
		if (this._state.kind !== AgentHostClientState.Closed) {
			this._diagnostic('transport.closed', `state=${this._state.kind}; sinceLastDataMs=${Date.now() - this._liveness.lastReadTime}`, reason);
		}
		switch (this._state.kind) {
			case AgentHostClientState.Closed:
				return;
			case AgentHostClientState.Connecting:
				if (!this._beginReconnectFromConnecting(connectionClosedError(this._address))) {
					this._handleClose(connectionClosedError(this._address));
				}
				return;
			case AgentHostClientState.Incompatible:
				this._handleClose(connectionClosedError(this._address));
				return;
			case AgentHostClientState.Connected: {
				if (!this._transportFactory) {
					// Passive-transport path (SSH/tunnel): the transport
					// can't be reconstructed from here, so we surface the
					// close and let the service decide whether to spin up
					// a fresh client.
					this._handleClose(connectionClosedError(this._address));
					return;
				}
				if (!this._reconnectPolicy.autoRestore) {
					const error = connectionClosedError(this._address);
					this._logService.info(`[RemoteAgentHostProtocol] Transport lost for ${this._address}; automatic reconnect is disabled.`);
					this._handleFatalClose(error);
					return;
				}
				this._logService.info(`[RemoteAgentHostProtocol] Transport lost for ${this._address}; scheduling reconnect.`);
				this._transitionTo({ kind: AgentHostClientState.Reconnecting, reconnect: this._newReconnectState() });
				this._cancelLivenessTimers();
				// In-flight requests can't be answered — the new transport has a
				// separate request-id space. Reject them so callers can retry.
				this._rejectPendingRequests(transportLostError(this._address));
				this._scheduleReconnect();
				return;
			}
			case AgentHostClientState.Reconnecting:
				// A second transport drop while a reconnect was already in flight.
				// Reject the in-flight `reconnect` RPC so `_attemptReconnect`'s
				// catch path runs and schedules the next attempt — returning early
				// would leave the await pending forever (#agent-host-deadlock).
				// Scheduling lives in the catch so we don't end up with two
				// concurrent setTimeouts racing to install new transports.
				this._logService.info(`[RemoteAgentHostProtocol] Transport lost for ${this._address} mid-reconnect; aborting the current attempt.`);
				this._state.reconnect.transportConnected = false;
				this._cancelLivenessTimers();
				this._rejectPendingRequests(transportLostError(this._address));
				return;
		}
	}

	private _beginReconnectFromConnecting(error: ProtocolError): boolean {
		if (this._state.kind !== AgentHostClientState.Connecting || !this._transportFactory) {
			return false;
		}
		if (!this._reconnectPolicy.autoRestore) {
			this._logService.info(`[RemoteAgentHostProtocol] Connection setup failed for ${this._address}; automatic reconnect is disabled.`);
			this._handleFatalClose(error);
			return true;
		}
		this._logService.info(`[RemoteAgentHostProtocol] Connection setup failed for ${this._address}; scheduling a fresh initialize.`);
		// Carry the pre-handshake outbox into the reconnect state so queued
		// messages are replayed once the fresh initialize succeeds.
		const outbox = this._state.outbox;
		this._rejectPendingRequests(error);
		this._grantedImplicitReadUris.clear();
		this._implicitReadGrants.clear();
		this._transitionTo({
			kind: AgentHostClientState.Reconnecting,
			reconnect: { ...this._newReconnectState(), outbox },
		});
		this._cancelLivenessTimers();
		this._scheduleReconnect();
		return true;
	}

	/**
	 * Reopens a closed connection after a host restart or explicit re-enablement.
	 */
	reconnectFromClosed(): boolean {
		if (this._state.kind !== AgentHostClientState.Closed || !this._transportFactory || this._store.isDisposed) {
			return false;
		}
		this._transitionTo({ kind: AgentHostClientState.Reconnecting, reconnect: this._newReconnectState() });
		this._scheduleReconnect(true);
		return true;
	}

	/**
	 * Skips the remaining backoff and retries immediately. Returns `false` when
	 * there is no pending retry to accelerate.
	 */
	reconnectNow(): boolean {
		if (this._state.kind !== AgentHostClientState.Reconnecting || this._state.reconnect.timeoutHandle === undefined) {
			return false;
		}
		const reconnect = this._state.reconnect;
		clearTimeout(reconnect.timeoutHandle);
		reconnect.timeoutHandle = undefined;
		reconnect.nextAttemptAt = undefined;
		reconnect.attempt = 0;
		this._onDidScheduleReconnect.fire();
		void this._attemptReconnect();
		return true;
	}

	private _scheduleReconnect(userInitiated = false): void {
		if (this._state.kind !== AgentHostClientState.Reconnecting || !this._transportFactory) {
			return;
		}
		const reconnect = this._state.reconnect;
		if (reconnect.timeoutHandle !== undefined || this._isSuspended) {
			return;
		}
		if (!userInitiated && !this._reconnectPolicy.autoRestore) {
			const error = connectionClosedError(this._address);
			this._logService.info(`[RemoteAgentHostProtocol] Automatic reconnect to ${this._address} is disabled.`);
			this._handleFatalClose(error);
			return;
		}
		if (!userInitiated && hasExhaustedReconnectAttempts(this._reconnectPolicy, reconnect.attempt)) {
			this._diagnostic('reconnect.exhausted', `attempts=${reconnect.attempt}`);
			const error = new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, `Automatic reconnect gave up after ${reconnect.attempt} attempts.`);
			this._logService.warn(`[RemoteAgentHostProtocol] Automatic reconnect to ${this._address} gave up after ${reconnect.attempt} attempts.`);
			this._handleFatalClose(error);
			return;
		}
		const attempt = reconnect.attempt + 1;
		const delay = computeReconnectDelay(this._reconnectPolicy, attempt);
		this._diagnostic('reconnect.scheduled', `attempt=${attempt}; delayMs=${delay}`);
		this._logService.info(`[RemoteAgentHostProtocol] Reconnecting to ${this._address} in ${delay}ms (attempt ${attempt}).`);
		reconnect.nextAttemptAt = Date.now() + delay;
		reconnect.timeoutHandle = setTimeout(() => {
			if (this._state.kind === AgentHostClientState.Reconnecting) {
				this._state.reconnect.timeoutHandle = undefined;
				this._state.reconnect.nextAttemptAt = undefined;
			}
			void this._attemptReconnect();
		}, delay);
		this._onDidScheduleReconnect.fire();
	}

	private async _attemptReconnect(): Promise<void> {
		if (this._state.kind !== AgentHostClientState.Reconnecting || !this._transportFactory) {
			return;
		}
		const reconnect = this._state.reconnect;
		if (this._isSuspended || !this._checkReconnectState(reconnect) || reconnect.inFlight) {
			return;
		}
		reconnect.inFlight = true;
		reconnect.attempt++;
		const attempt = reconnect.attempt;
		this._diagnosticAttemptId = generateUuid();
		this._diagnostic('reconnect.started', `attempt=${reconnect.attempt}; clientId=${this._clientId}`);
		let transport: IProtocolTransport | undefined;
		try {
			if (this._prepareReconnect) {
				await this._raceClose(this._prepareReconnect());
				if (!await this._continueReconnectAfterResume(reconnect, attempt)) {
					return;
				}
			}
			transport = this._transportFactory();
			this._installTransport(transport);
			if (isClientTransport(transport)) {
				const clientTransport = transport;
				await this._traceConnection('transport.reconnect', () => this._raceClose(clientTransport.connect()));
			}
			if (!await this._continueReconnectAfterResume(reconnect, attempt)) {
				return;
			}

			reconnect.transportConnected = true;
			this._recordInboundTraffic();

			const allResources = this._subscriptionManager.currentSubscriptionUris();
			// A model response doesn't survive the loss of its connection, and is never part of `reconnect`.
			const lostModelResponses = allResources.filter(resource => isAhpModelResponseChannel(resource.toString()));
			if (lostModelResponses.length) {
				this._subscriptionManager.markSubscriptionsMissing(lostModelResponses);
			}
			const resources = allResources.filter(resource => !isAhpModelResponseChannel(resource.toString()));
			// An older host can return full snapshots. Never combine several paged chat histories in a handshake.
			const chats = resources.filter(resource => this._usesPagedChatHistory(resource) && !this._subscriptionsAwaitingRestore.has(resource.toString())
				&& this._subscriptionManager.getSubscriptionUnmanaged(resource)?.verifiedValue);
			const resumeChat = chats.find(resource => this._subscriptionManager.getSubscriptionUnmanaged(resource)?.hasPendingActions) ?? chats[0];
			const subscriptions = resources.filter(resource => {
				if (resource !== resumeChat && this._usesPagedChatHistory(resource)) {
					this._subscriptionsAwaitingRestore.add(resource.toString());
					return false;
				}
				return true;
			}).map(resource => resource.toString());
			// Always include the always-live root state alongside getSubscription-managed entries.
			if (!subscriptions.includes(ROOT_STATE_URI)) {
				subscriptions.unshift(ROOT_STATE_URI);
			}
			const lastSeenServerSeq = this._serverSeq;
			const { result, freshInitialize, windowSnapshots } = await this._traceConnection('protocol.reconnect', () => this._reconnectOrInitialize(lastSeenServerSeq, subscriptions));
			this._diagnostic('protocol.reconnect.result', `mode=${freshInitialize ? 'freshInitialize' : result.type}`);

			if (!await this._continueReconnectAfterResume(reconnect, attempt, transport)) {
				return;
			}

			const restoreAuthentication = freshInitialize || !!this._resolveInitialAuthentication || !!this._resolveAdvertisedAuthentication || this._authentication.size > 0 || this._authenticationRestorePending;
			if (!freshInitialize) {
				this._authenticationHandshake = result;
				// Status notifications are not replayed, so take the status the reconnect result reports.
				transaction(tx => {
					this._gitHubEnvironment.set(getAgentHostGitHubEnvironmentStatus(result), tx);
					this._devTunnel.set(getAgentHostDevTunnelStatus(result), tx);
				});
			}
			this._applyReconnectResult(result, freshInitialize, restoreAuthentication);
			if (result.type === ReconnectResultType.Snapshot && resumeChat && !result.snapshots.some(s => s.resource === resumeChat.toString())) {
				this._subscriptionsAwaitingRestore.add(resumeChat.toString());
			}
			this._updateManagedSettingsPermissions(true);
			// A replacement transport may need authentication even when the host remembers this client.
			if (restoreAuthentication) {
				if (result.type === ReconnectResultType.Snapshot) {
					this._markSubscriptionsAwaitingRestore(result.snapshots);
				}
				await this._traceConnection('protocol.authentication', () => this._restoreAuthentication(AgentHostClientState.Reconnecting));
				if (!await this._continueReconnectAfterResume(reconnect, attempt, transport)) {
					return;
				}
			}
			// Not limited to a fresh initialize: this attempt may be finishing a
			// restore an earlier one started but never completed, in which case
			// the reconnect above resolved to a snapshot-less `replay`.
			if (windowSnapshots.size > 0 || this._subscriptionsAwaitingRestore.size > 0) {
				await this._traceConnection('protocol.subscriptions', () => this._restoreSubscriptionsAwaitingRestore(windowSnapshots));
				if (!await this._continueReconnectAfterResume(reconnect, attempt, transport)) {
					return;
				}
			}
			if (resumeChat && result.type === ReconnectResultType.Snapshot && result.snapshots.some(s => s.resource === resumeChat.toString())) {
				await this._verifyPendingPagedTurns(resumeChat);
				if (!await this._continueReconnectAfterResume(reconnect, attempt, transport)) {
					return;
				}
			}

			// Re-push renderer-owned config on reconnect too: a reconnected host may
			// be a freshly restarted process that never received these values (the
			// reconnect result itself carries none), which would otherwise leave
			// early-read config like the migrate flag at its host-side default.
			this._canSendHandshakeConfig = true;
			const workspaceTrustReady = this._forwardClientConfig(false);
			if (workspaceTrustReady) {
				await this._raceClose(workspaceTrustReady);
				if (!await this._continueReconnectAfterResume(reconnect, attempt, transport)) {
					return;
				}
			}

			// Drain the outbox BEFORE the transition so listeners reacting to
			// {@link onDidChangeConnectionState} that synchronously dispatch see
			// state=Connected and go direct, landing after the drained outbox
			// in wire order.
			const { gate } = reconnect;
			this._drainAfterReconnect(reconnect.outbox);

			this._recordInboundTraffic();
			this._transitionTo({ kind: AgentHostClientState.Connected });
			this._startRelayKeepAlive(result._meta ?? this._initializeResult.get()?._meta);
			gate.complete();
			this._artifactIntegrationReset.fire();
			this._onDidReconnect.fire();
			this._logService.info(`[RemoteAgentHostProtocol] Reconnected to ${this._address}.`);
			this._diagnostic('reconnect.succeeded', `attempt=${reconnect.attempt}`);
		} catch (err) {
			if (!this._checkReconnectState(reconnect) || reconnect.attempt !== attempt) {
				transport?.dispose();
				return;
			}
			this._onDidConnectionDiagnostic.fire({ operationId: this._clientId, attemptId: this._diagnosticAttemptId, phase: 'reconnect', outcome: 'failed', timestamp: Date.now(), error: getConnectionDiagnosticError(err) });
			this._logService.warn(`[RemoteAgentHostProtocol] Reconnect attempt failed for ${this._address}: ${err instanceof Error ? err.message : String(err)}`);
			reconnect.transportConnected = false;
			this._cancelLivenessTimers();
			this._closeTransportChannels();
			if (err instanceof ProtocolError && err.code === AhpErrorCodes.UnsupportedProtocolVersion) {
				this._rejectPendingRequests(err);
				reconnect.gate.error(err);
				this._diagnostic('protocol.incompatible', '');
				this._transitionTo({ kind: AgentHostClientState.Incompatible, error: err });
				return;
			}
			transport?.dispose();
			if (!this._checkReconnectState(reconnect)) {
				return;
			}
			if (err instanceof NonReconnectableTransportError) {
				this._diagnostic(err instanceof InitialAuthenticationError ? 'authentication.failed' : 'reconnect.nonReconnectable', '');
				const protocolError = new ClientProtocolError(AHP_CLIENT_CONNECTION_CLOSED, err.message);
				this._handleFatalClose(protocolError, err.reason);
				return;
			}
			// Replace the gate so awaiting callers see the failure but new
			// callers gate on the next attempt instead of slipping through onto
			// the dead transport. Outbox carries forward to the next attempt.
			const oldGate = this._state.reconnect.gate;
			this._state.reconnect.gate = this._newReconnectGate();
			oldGate.error(err);
		} finally {
			reconnect.inFlight = false;
			if (this._state.kind === AgentHostClientState.Reconnecting && this._state.reconnect === reconnect) {
				this._scheduleReconnect();
			}
		}
	}

	private async _reconnectOrInitialize(lastSeenServerSeq: number, subscriptions: string[]): Promise<{ result: CommandMap['reconnect']['result'] & { readonly _meta?: Record<string, unknown> }; freshInitialize: boolean; windowSnapshots: Map<string, Promise<IStateSnapshot>> }> {
		const windowSnapshots = new Map<string, Promise<IStateSnapshot>>();
		const windowGenerations = new Map(this._windowedStateChannels);
		const windowed = subscriptions.filter(channel => windowGenerations.has(channel));
		const requestedWindows = this._isWebPubSubRelay() ? [] : windowed;
		const freshInitialize = this._freshInitializeRequested;
		this._freshInitializeRequested = false;
		try {
			if (freshInitialize) {
				throw new ClientProtocolError(AhpErrorCodes.NotFound, 'A fresh initialize was requested');
			}
			const result = await this._dispatchRequest<CommandMap['reconnect']['result'] & { readonly _meta?: Record<string, unknown> }>('reconnect', {
				channel: ROOT_STATE_URI,
				clientId: this._clientId,
				lastSeenServerSeq,
				subscriptions,
				...(requestedWindows.length > 0 ? { windows: { items: requestedWindows.map(channel => ({ channel, flowControl: { receive: agentHostStateReceiveLimits } })) } } : {}),
				_meta: this._clientMeta(),
			} satisfies CommandMap['reconnect']['params'], {
				bypassReconnectGate: true,
				acceptResult: value => {
					const { windows } = vObj({ windows: vOptionalProp(vObj({ items: vArray(vObj({ channel: vString(), flowControl: vUnknown(), recovery: vString() })) })) }).validateOrThrow(value);
					const kept = new Set<string>();
					for (const item of windows?.items ?? []) {
						if (!requestedWindows.includes(item.channel) || kept.has(item.channel)) {
							throw new Error('Invalid reconnected state channel');
						}
						kept.add(item.channel);
						if (this._windowedStateChannels.get(item.channel) !== windowGenerations.get(item.channel)) {
							continue;
						}
						const snapshot = this._acceptStateChannel(item.channel, this._readAcceptedChannelFlowControl(item.flowControl, agentHostStateReceiveLimits), item.recovery !== ChannelRecoveryKind.Snapshot);
						this._subscriptionManager.beginSnapshotRefresh(URI.parse(item.channel));
						// Other recoveries keep the window but are reseated by re-subscribing below.
						if (item.recovery === ChannelRecoveryKind.Snapshot) {
							windowSnapshots.set(item.channel, snapshot);
						}
					}
					this._applySecondaryAssignmentContext(readAgentHostSecondaryAssignmentContext(value));
				},
			});
			for (const channel of windowed) {
				if (this._windowedStateChannels.get(channel) !== windowGenerations.get(channel)) {
					continue;
				}
				if (!windowSnapshots.has(channel)) {
					this._windowedStateChannels.delete(channel);
					if (result.windows && !(result.type === ReconnectResultType.Replay && result.missing.includes(channel))) {
						this._subscriptionsAwaitingRestore.add(channel);
					}
				}
			}
			return { result, freshInitialize: false, windowSnapshots };
		} catch (error) {
			if (error instanceof ProtocolError && error.code === JSON_RPC_INTERNAL_ERROR) {
				const paged = subscriptions.filter(channel => this._usesPagedChatHistory(URI.parse(channel)));
				if (paged.length) {
					for (const channel of paged) {
						this._subscriptionsAwaitingRestore.add(channel);
					}
					return this._reconnectOrInitialize(lastSeenServerSeq, subscriptions.filter(channel => !paged.includes(channel)));
				}
			}
			if (!(error instanceof ProtocolError) || error.code !== AhpErrorCodes.NotFound) {
				throw error;
			}
		}

		this._logService.info(freshInitialize
			? `[RemoteAgentHostProtocol] Re-initializing ${this._address} so the host decides its capabilities again.`
			: `[RemoteAgentHostProtocol] Server forgot client ${this._clientId}; initializing a fresh connection.`);
		const initializeResult = await this._dispatchRequest<IAgentHostExtensionInitializeResult>('initialize', {
			channel: ROOT_STATE_URI,
			protocolVersions: this._offeredProtocolVersions(),
			clientId: this._clientId,
			clientInfo: this._clientInfo,
			_meta: this._clientMeta(),
			initialSubscriptions: subscriptions.filter(channel => !this._usesPagedChatHistory(URI.parse(channel))),
		}, {
			bypassReconnectGate: true,
			acceptResult: value => this._applySecondaryAssignmentContext(readAgentHostSecondaryAssignmentContext(value)),
		});
		this._windowedStateChannels.clear();
		this._applyInitializeResult(initializeResult, false);
		return {
			result: { type: ReconnectResultType.Snapshot, snapshots: initializeResult.snapshots ?? [] },
			freshInitialize: true,
			windowSnapshots,
		};
	}

	/** Restore subscriptions omitted from a handshake snapshot after authentication is re-established. */
	private _markSubscriptionsAwaitingRestore(snapshots: readonly IStateSnapshot[]): void {
		const restored = new Set(snapshots.map(snapshot => snapshot.resource));
		this._subscriptionsAwaitingRestore.clear();
		for (const subscription of this._subscriptionManager.getActiveSubscriptions()) {
			const resource = subscription.resource.toString();
			if (!restored.has(resource)) {
				this._subscriptionsAwaitingRestore.add(resource);
			}
		}
	}

	/**
	 * Re-subscribe every channel recorded by
	 * {@link _markSubscriptionsAwaitingRestore} so it is reseated with state
	 * from the current host process. Windowed channels the host kept across
	 * the reconnect are instead reseated from their `channel/snapshot`.
	 *
	 * A channel leaves the set once it has a fresh snapshot, the server
	 * reported it missing, or it is no longer subscribed. A dropped transport
	 * deliberately leaves the remaining entries in place so the next reconnect
	 * finishes the job — that reconnect may well be answered with a `replay`,
	 * which would otherwise never deliver the snapshot these channels need.
	 */
	private async _restoreSubscriptionsAwaitingRestore(windowSnapshots: ReadonlyMap<string, Promise<IStateSnapshot>> = new Map()): Promise<void> {
		if (this._subscriptionsAwaitingRestore.size === 0 && windowSnapshots.size === 0) {
			return;
		}
		const pending = this._subscriptionManager.getActiveSubscriptions()
			.filter(subscription => this._subscriptionsAwaitingRestore.has(subscription.resource.toString()) || windowSnapshots.has(subscription.resource.toString()));
		// Entries that are no longer subscribed can never be reseated, and a
		// later subscribe issues its own snapshot request anyway.
		this._subscriptionsAwaitingRestore.clear();
		for (const subscription of pending) {
			this._subscriptionsAwaitingRestore.add(subscription.resource.toString());
			// These channels are already live server-side, so an action newer
			// than the snapshot we are about to request can arrive first. Buffer
			// until the snapshot lands rather than letting it be overwritten.
			this._subscriptionManager.beginSnapshotRefresh(subscription.resource);
		}
		const restoreGroup = async (subscriptions: typeof pending) => {
			await Promise.all(subscriptions.map(async subscription => {
				const resource = subscription.resource.toString();
				try {
					const windowSnapshot = windowSnapshots.get(resource);
					const snapshot = windowSnapshot ? this._withOlderHostSnapshot(await windowSnapshot) : await this._requestSnapshot(subscription.resource, true);
					this._applyReconnectSnapshot(snapshot, !windowSnapshot);
					this._serverSeq = Math.max(this._serverSeq, snapshot.fromSeq);
					if (this._usesPagedChatHistory(subscription.resource)) {
						await this._verifyPendingPagedTurns(subscription.resource);
					}
					this._subscriptionsAwaitingRestore.delete(resource);
				} catch (error) {
					if (error instanceof ProtocolError && error.code === AHP_CLIENT_CONNECTION_CLOSED) {
						// Keep the entry: the next reconnect retries this channel.
						this._subscriptionManager.cancelSnapshotRefresh(subscription.resource);
						throw error;
					}

					this._logService.warn(`[AgentHostProtocolClient] Failed to restore subscription ${resource} after reconnect: ${error instanceof Error ? error.message : String(error)}`);
					this._subscriptionManager.cancelSnapshotRefresh(subscription.resource);
					this._subscriptionManager.markSubscriptionsMissing([subscription.resource]);
					this._subscriptionsAwaitingRestore.delete(resource);
				}
			}));
		};

		await restoreGroup(pending.filter(subscription => subscription.kind === StateComponents.Session));
		await Promise.all([
			restoreGroup(pending.filter(subscription => subscription.kind === StateComponents.Chat)),
			restoreGroup(pending.filter(subscription => subscription.kind !== StateComponents.Session && subscription.kind !== StateComponents.Chat)),
		]);
	}

	/** A short snapshot may omit an accepted turn. Look back only to the last turn known when it was sent. */
	private async _verifyPendingPagedTurns(resource: URI): Promise<void> {
		if (!this._usesPagedChatHistory(resource)) {
			return;
		}
		const sub = this._subscriptionManager.getSubscriptionUnmanaged(resource);
		if (!(sub instanceof ChatStateSubscription) || !sub.hasPendingActions) {
			return;
		}
		const channel = resource.toString();
		const queued = new Set(this._expiredRelayAuthentication?.unsentTurns);
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			for (const message of this._state.reconnect.outbox) {
				if (hasKey(message, { method: true }) && message.method === 'dispatchAction') {
					queued.add(message.params.clientSeq);
				}
			}
		}
		const visited = new Set<string>();
		try {
			for (let cursor = sub.getTurnRecoveryCursor(queued); cursor !== undefined; cursor = sub.getTurnRecoveryCursor(queued)) {
				this._subscriptionsAwaitingRestore.add(channel);
				if (visited.has(cursor) || visited.size >= 8) {
					throw new Error('History recovery limit reached');
				}
				visited.add(cursor);
				await this._dispatchRequest('fetchTurns', { channel, cursor }, { bypassReconnectGate: true, timeoutMs: 30_000 });
				if (this._subscriptionManager.getSubscriptionUnmanaged(resource) !== sub) {
					break;
				}
			}
		} catch (error) {
			if (error instanceof ProtocolError && error.code === AHP_CLIENT_CONNECTION_CLOSED) {
				throw error;
			}
			sub.clearPending();
			sub.setError(new Error(localize('unverifiedPendingTurn', "Could not verify delivery of your message. It was not resent: {0}", getErrorMessage(error))));
		}
		this._subscriptionsAwaitingRestore.delete(channel);
	}

	private async _restoreAuthentication(expectedState: AgentHostClientState.Connecting | AgentHostClientState.Reconnecting): Promise<void> {
		const state = this._state;
		const transport = this._transport;
		const operations = new Map(this._authenticationOperations);
		this._authenticationRestorePending = true;
		if (this._prepareAuthentication) {
			await this._raceClose(this._prepareAuthentication());
			if (this._state !== state || this._state.kind !== expectedState) {
				return;
			}
		}
		let initialAuthenticationKey: string | undefined;
		if (this._resolveInitialAuthentication) {
			const initialAuthentication = await this._raceClose(this._resolveInitialAuthentication(), transport);
			if (this._state !== state || this._state.kind !== expectedState) {
				return;
			}
			if (initialAuthentication) {
				const normalizedParams = this._normalizeAuthenticationParams(initialAuthentication);
				const key = this._authenticationKey(normalizedParams);
				if (this._authenticationOperations.get(key) === operations.get(key)) {
					initialAuthenticationKey = key;
					this._initialAuthenticationResource = normalizedParams.resource;
					const expiresAt = getExpirationTime(normalizedParams.expiresIn);
					this._authentication.set(key, { params: normalizedParams, expiresAt });
				}
			}
		}
		const advertisedAuthenticationKeys = new Set<string>();
		const rootState = this.rootState.value;
		const agents = rootState && !(rootState instanceof Error) ? rootState.agents : [];
		const requiredResources = new Set(agents.flatMap(agent => (agent.protectedResources ?? [])
			.filter(resource => resource.required !== false).map(resource => resource.resource)));
		if (this._resolveAdvertisedAuthentication) {
			const missingAgents = agents.map(agent => ({
				...agent,
				protectedResources: agent.protectedResources?.filter(resource => {
					const key = this._authenticationKey(this._normalizeAuthenticationParams({ resource: resource.resource, scopes: resource.scopes_supported, token: '' }));
					const cached = this._authentication.get(key);
					return !cached || isExpired(cached.expiresAt, Date.now());
				}),
			})).filter(agent => agent.protectedResources?.length);
			const authentications = missingAgents.length > 0 ? await this._raceClose(this._resolveAdvertisedAuthentication(missingAgents), transport) : [];
			if (this._transport !== transport || (state.kind === AgentHostClientState.Reconnecting && !state.reconnect.transportConnected)) {
				throw transportLostError(this._address);
			}
			if (this._state !== state || this._state.kind !== expectedState) {
				return;
			}
			for (const params of authentications) {
				const normalizedParams = this._normalizeAuthenticationParams(params);
				const key = this._authenticationKey(normalizedParams);
				const cached = this._authentication.get(key);
				if (this._authenticationOperations.get(key) === operations.get(key) && (!cached || isExpired(cached.expiresAt, Date.now()))) {
					this._authentication.set(key, { params: normalizedParams, expiresAt: getExpirationTime(normalizedParams.expiresIn) });
					advertisedAuthenticationKeys.add(key);
				}
			}
		}
		const authenticationKeys = [...this._authentication.keys()];
		const restoreAuthentication = async (key: string) => {
			if (this._state !== state || this._transport !== transport) {
				throw transportLostError(this._address);
			}
			const authentication = this._authentication.get(key);
			if (!authentication || this._authenticationOperations.get(key) !== operations.get(key)) {
				return;
			}
			const params = authentication.params;
			const required = key === initialAuthenticationKey || (!params.target && requiredResources.has(params.resource));
			const now = Date.now();
			if (isExpired(authentication.expiresAt, now)) {
				this._authentication.delete(key);
				if (required) {
					throw new ClientProtocolError(JSON_RPC_INTERNAL_ERROR, `Authentication expired before restoring ${authentication.params.resource}`);
				}
				return;
			}
			const expiresIn = getRemainingTimeInSeconds(authentication.expiresAt, now);
			const authenticationToken = this._getAuthenticationOperation(key).token;
			try {
				await this._dispatchRequest<CommandMap['authenticate']['result']>('authenticate', {
					channel: ROOT_STATE_URI,
					...params,
					scopes: params.scopes ? [...params.scopes] : undefined,
					...(expiresIn === undefined ? {} : { expiresIn }),
				}, this._state.kind === AgentHostClientState.Connecting
					? { bypassInitializeQueue: true, bypassReconnectGate: true, token: authenticationToken }
					: { bypassReconnectGate: true, token: authenticationToken });
			} catch (error) {
				if (error instanceof CancellationError && authenticationToken.isCancellationRequested) {
					return;
				}
				if (error instanceof AuthenticationEncryptionError && required) {
					throw new InitialAuthenticationError(error);
				}
				// Transport loss and host faults do not prove that the credential was rejected.
				if (error instanceof RetryableAuthenticationError || isConnectionClosedError(error) || (error instanceof ProtocolError && error.code === JSON_RPC_INTERNAL_ERROR
					&& required)) {
					throw error;
				}
				// Only the freshly resolved initial authentication is essential:
				// without it the host cannot serve this client at all. Every other
				// entry is a cached per-resource token (an MCP server, say) that the
				// host may legitimately reject — the protocol requires rejecting a
				// resource the host does not currently advertise — and aborting here
				// would skip the rest of the restart recovery, including the
				// subscription re-snapshot that keeps restored sessions from freezing.
				if (key === initialAuthenticationKey) {
					throw new InitialAuthenticationError(error);
				}
				if ((error instanceof AuthenticationEncryptionError || advertisedAuthenticationKeys.has(key)) && this._authentication.get(key) === authentication) {
					this._authentication.delete(key);
				}
				this._logService.warn(`[AgentHostProtocolClient] Failed to restore authentication for ${params.resource}: ${error instanceof Error ? error.message : String(error)}`);
			}
		};
		if (this._isWebPubSubRelay()) {
			// Relay identity validation must finish before another credential can supersede it.
			if (initialAuthenticationKey !== undefined) {
				await restoreAuthentication(initialAuthenticationKey);
			}
			for (const key of authenticationKeys) {
				if (key !== initialAuthenticationKey) {
					await restoreAuthentication(key);
				}
			}
		} else {
			await Promise.all(authenticationKeys.map(restoreAuthentication));
		}
		await this._refreshRelayRootSnapshot();
		this._authenticationRestorePending = false;
	}

	/** Builds the handshake meta, so it also records the assignment context the handshake gives the host. */
	private _clientMeta(): Record<string, unknown> {
		const telemetryLevel = this._effectiveTelemetryLevel();
		const sendIdentity = telemetryLevel >= TelemetryLevel.USAGE;
		this._hostAssignmentContext = sendIdentity ? this._assignmentContext : undefined;
		return {
			...(this._clientCertificates?.isEnabled() ? { [AgentHostClientCertificatesCapabilityMetaKey]: true } : {}),
			...(this._clientProxy?.isEnabled() ? { [AgentHostClientProxyCapabilityMetaKey]: true } : {}),
			...(this._clientForwarding?.isEnabled() ? { [AgentHostClientForwardingCapabilityMetaKey]: true } : {}),
			...(this._configurationService.getValue<boolean>(ChatProvidersSettingId.Enabled) === true ? { [AgentHostMultipleChatProvidersMetaKey]: true } : {}),
			...toAgentHostClientMeta(
				this._transport.clientConnectionKind,
				telemetryLevel,
				sendIdentity ? this._telemetryService.machineId : undefined,
				sendIdentity ? this._telemetryService.devDeviceId : undefined,
				this._hostAssignmentContext,
			), [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true, [AgentHostClientRecentFoldersCapabilityMetaKey]: true,
		};
	}

	private async _refreshAssignmentContext(): Promise<void> {
		const request = ++this._assignmentContextRequest;
		let experiments: string[] | undefined;
		try {
			experiments = await this._assignmentService.getCurrentExperiments();
		} catch (error) {
			this._logService.debug('[AgentHostProtocolClient] Failed to read the assignment context', error);
			return;
		}
		if (request !== this._assignmentContextRequest || this._store.isDisposed || experiments === undefined) {
			return;
		}
		this._assignmentContext = experiments.join(';');
		this._syncAssignmentContext();
	}

	/**
	 * Tells a host that accepts it this client's current assignment context, under the same
	 * telemetry-level rule as the client identity in the handshake meta.
	 */
	private _syncAssignmentContext(): void {
		// Until a handshake completes, the next handshake's meta or its catch-up carries the context.
		if (this._state.kind !== AgentHostClientState.Connected && !this._canSendHandshakeConfig) {
			return;
		}
		const assignmentContext = this._effectiveTelemetryLevel() >= TelemetryLevel.USAGE ? this._assignmentContext : undefined;
		if (assignmentContext === undefined || assignmentContext === this._hostAssignmentContext || !servesAgentHostClientAssignmentContext(this._initializeResult.get())) {
			return;
		}
		this._hostAssignmentContext = assignmentContext;
		// Right after a handshake, this goes ahead of queued traffic, so queued turns are attributed too.
		this._sendExtensionNotification(ClientAssignmentContextChangedNotification, { assignmentContext }, this._canSendHandshakeConfig);
	}

	private _applySecondaryAssignmentContext(assignmentContext: string | undefined): void {
		if (!assignmentContext || assignmentContext === this._lastSecondaryAssignmentContext) {
			return;
		}
		this._lastSecondaryAssignmentContext = assignmentContext;
		this._telemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, assignmentContext);
	}

	private _applyInitializeResult(result: IAgentHostExtensionInitializeResult, forwardClientConfig = true): Promise<void> | undefined {
		this._authenticationHandshake = result;
		transaction(tx => {
			this._initializeResult.set(result, tx);
			this._gitHubEnvironment.set(getAgentHostGitHubEnvironmentStatus(result), tx);
			this._devTunnel.set(getAgentHostDevTunnelStatus(result), tx);
		});
		this._startRelayKeepAlive(result._meta);
		this._serverSeq = result.serverSeq;
		if (result.defaultDirectory) {
			const directory = result.defaultDirectory;
			this._defaultDirectory = typeof directory === 'string' ? URI.parse(directory).path : URI.revive(directory).path;
		}
		if (forwardClientConfig) {
			return this._forwardClientConfig();
		}
		return undefined;
	}

	private _hydrateInitializedRootState(result: IAgentHostExtensionInitializeResult): void {
		for (const snapshot of result.snapshots ?? []) {
			if (isAhpRootChannel(snapshot.resource)) {
				this._subscriptionManager.handleRootSnapshot(snapshot.state as RootState, snapshot.fromSeq);
			}
		}
	}

	/**
	 * Push the renderer-owned config values the host mirrors (telemetry level,
	 * proxy discovery, migrate flag, …) as `RootConfigChanged` actions. Called on
	 * initial connect AND on reconnect: a reconnected host may be a freshly
	 * restarted process (or one that lost these values), and re-pushing is a cheap
	 * no-op when nothing changed. Without this, a value read early — like the
	 * migrate flag in `listSessions` — can be missing after a window reload.
	 *
	 * Most settings arrive here declaratively, via `agentHost` on their
	 * configuration schema. The explicit calls below cover the cases a single
	 * key-plus-transform can't express: values derived from several settings, and
	 * settings contributed by an extension rather than by core.
	 */
	private _forwardClientConfig(includeManagedSettings = true): Promise<void> | undefined {
		// The assignment context may have changed after the handshake meta was built.
		this._syncAssignmentContext();
		if (this._isWebPubSubRelay()) {
			return undefined;
		}
		this._dispatchRootConfig(resolveAgentHostConfigurationSyncPatch(this._configurationService, getAgentHostConfigurationSyncTarget(this._resourceIdentity), this._useHostProxy?.() === true));
		this._dispatchRootConfig({ [LegacyDynamicAutoTiersConfigKey]: true });
		this._updateTelemetryLevel();
		this._updateTerminalAutoApproveEnabled();
		this._updateAutoApprovePolicyRestriction();
		const workspaceTrustReady = this._workspaceTrustForwarder.update(true);
		this._updateDisableRepoInfoTelemetry();
		if (includeManagedSettings) {
			void this._updateManagedSettingsPermissions();
		}
		return workspaceTrustReady;
	}

	/**
	 * The host decides `multipleChatProviders` from its root config at the
	 * handshake, but this client mirrors `multipleChatProviders.enabled` only
	 * after it, and offers the protocol version that may advertise it only
	 * while the setting is on. When the setting is on, the host's gate is on
	 * (as confirmed by the host's root state), and the handshake didn't
	 * advertise the capability, re-initialize once so the host decides again,
	 * including when the handshake negotiated an older version because the
	 * setting was off then. At most once until the host's gate or the setting
	 * turns off again, so it never loops; nothing happens with the setting off.
	 */
	/**
	 * The chat subscriptions this client holds, by holder: every one is restored after a re-initialize, so this
	 * names the components that make a re-initialize restore many chats.
	 */
	private _describeChatSubscriptions(): string {
		const holders = new Map<string, number>();
		let count = 0;
		for (const subscription of this._subscriptionManager.getActiveSubscriptions()) {
			if (subscription.kind === StateComponents.Chat) {
				count++;
				for (const holder of subscription.holders) {
					holders.set(holder.owner, (holders.get(holder.owner) ?? 0) + holder.count);
				}
			}
		}
		return `${count} chat subscription(s) held by: ${[...holders].map(([owner, holderCount]) => `${owner}=${holderCount}`).join(', ') || 'none'}`;
	}

	private _maybeReinitializeForChatProviders(): void {
		if (this._describeChatSubscriptionsOnReconnect && this._state.kind === AgentHostClientState.Connected) {
			this._describeChatSubscriptionsOnReconnect = false;
			this._logService.trace(`[RemoteAgentHostProtocol] ${this._address} re-initialized for chats with their own agents with ${this._describeChatSubscriptions()}.`);
		}
		if (this._configurationService.getValue<boolean>(ChatProvidersSettingId.Enabled) !== true) {
			this._reinitializedForChatProviders = false;
			return;
		}
		if (this._state.kind !== AgentHostClientState.Connected || !this._transportFactory) {
			return;
		}
		const root = this._subscriptionManager.rootState.value;
		if (!root || root instanceof Error || root.config?.values[ChatProvidersConfigKey.Enabled] !== true) {
			this._reinitializedForChatProviders = false;
			return;
		}
		const result = this._initializeResult.get();
		if (!result || result.multipleChatProviders || this._reinitializedForChatProviders
			|| !this._offeredProtocolVersions().some(version => compareProtocolVersions(version, MULTIPLE_CHAT_PROVIDERS_PROTOCOL_VERSION) >= 0)) {
			return;
		}
		this._reinitializedForChatProviders = true;
		this._freshInitializeRequested = true;
		this._logService.info(`[RemoteAgentHostProtocol] ${this._address} enabled chats with their own agents after the handshake; re-initializing.`);
		this._logService.trace(`[RemoteAgentHostProtocol] ${this._address} re-initializing with ${this._describeChatSubscriptions()}.`);
		this._describeChatSubscriptionsOnReconnect = true;
		// Disposing the listeners closes the transport; route the close through the soft-reconnect path, as the watchdog does.
		this._transportListeners.clear();
		this._handleTransportClose('protocolReinitialize');
	}


	private _updateAutoApprovePolicyRestriction(): void {
		const policyRestricted = this._configurationService.inspect<boolean>(GLOBAL_AUTO_APPROVE_SETTING_ID)?.policyValue === false;
		this._dispatchRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: policyRestricted });
	}

	setRemoteTrustAuthorities(authorities: readonly string[]): void {
		this._workspaceTrustForwarder.setRemoteTrustAuthorities(authorities);
	}

	/**
	 * Apply a `reconnect` RPC result to the subscription manager. On `replay`
	 * we feed each missed envelope through the normal action path; on
	 * `snapshot` we reseat each named subscription with the fresh state and
	 * advance the server seq cursor accordingly.
	 */
	private _applyReconnectResult(result: CommandMap['reconnect']['result'], preservePending = false, restoreMissingSubscriptions = false): void {
		if (result.type === ReconnectResultType.Replay) {
			let maxSeq = this._serverSeq;
			for (const envelope of result.actions) {
				// For own non-rejected actions, drop the matching pending entry up
				// front so we don't resend it via {@link _replayPendingActions}.
				// For rejected actions we MUST leave the entry in place so the
				// subscription's reconcile path sees `idx !== -1` and discards
				// the action instead of applying it to confirmed state.
				if (envelope.origin?.clientId === this._clientId
					&& envelope.origin.clientSeq !== undefined
					&& !envelope.rejectionReason) {
					this._subscriptionManager.dropPendingAction(envelope.channel, envelope.origin.clientSeq);
				}
				if (envelope.serverSeq > maxSeq) {
					maxSeq = envelope.serverSeq;
				}
				this._onDidAction.fire(normalizeLegacyActionEnvelope(envelope));
			}
			this._serverSeq = maxSeq;
			if (result.missing.length > 0) {
				this._logService.info(`[RemoteAgentHostProtocol] Server cannot resume ${result.missing.length} subscription(s) after reconnect.`);
				if (restoreMissingSubscriptions) {
					for (const resource of result.missing) {
						this._subscriptionsAwaitingRestore.add(resource);
					}
				} else {
					this._subscriptionManager.markSubscriptionsMissing(result.missing.map(u => URI.parse(u)));
					for (const resource of result.missing) {
						this._subscriptionsAwaitingRestore.delete(resource);
					}
				}
			}
		} else {
			let maxSeq = this._serverSeq;
			for (const hostSnapshot of result.snapshots) {
				const snapshot = this._withOlderHostSnapshot(hostSnapshot);
				this._applyReconnectSnapshot(snapshot, preservePending);
				// This snapshot came from the current host, so it settles any
				// restore still owed for the channel.
				this._subscriptionsAwaitingRestore.delete(snapshot.resource);
				if (snapshot.fromSeq > maxSeq) {
					maxSeq = snapshot.fromSeq;
				}
			}
			this._serverSeq = maxSeq;
		}
	}

	private _applyReconnectSnapshot(snapshot: IStateSnapshot, preservePending: boolean): void {
		const paged = this._usesPagedChatHistory(URI.parse(snapshot.resource));
		if (paged) {
			// A gated subscribe retry would replace the host cursor after reconnect has taken ownership.
			this._cancelPendingSubscribe(snapshot.resource);
		}
		this._subscriptionManager.applyReconnectSnapshot(snapshot.resource, snapshot.state, snapshot.fromSeq, paged ? 'turns' : preservePending);
	}

	/**
	 * Drain queued outgoing wire traffic after a successful soft reconnect:
	 *
	 * 1. Resend pending optimistic session actions that the server did NOT
	 *    echo back in the replay buffer (i.e. anything still on
	 *    {@link AgentSubscriptionManager.getPendingActions}).
	 * 2. Flush every message that {@link _sendNotification} queued onto the
	 *    outbox while the gate was engaged.
	 *
	 * Replays are deduped against the outbox by `clientSeq` so a session
	 * action that was both optimistic-tracked AND queued during the
	 * reconnect window only goes out once.
	 */
	private _drainAfterReconnect(outbox: readonly ProtocolMessage[]): void {
		// Build the set of clientSeqs already represented in the outbox so we
		// don't replay a duplicate. Only `dispatchAction` notifications carry
		// a clientSeq; nothing else is independently re-emitted by the replay
		// path, so other queued message kinds need no dedup.
		const queuedSeqs = new Set<number>();
		for (const msg of outbox) {
			if (hasKey(msg, { method: true }) && msg.method === 'dispatchAction') {
				queuedSeqs.add(msg.params.clientSeq);
			}
		}

		const replays: ProtocolMessage[] = [];
		for (const entry of this._subscriptionManager.getPendingActions()) {
			if (queuedSeqs.has(entry.clientSeq)) {
				continue;
			}
			this._grantImplicitReadsForOutgoingAction(entry.action);
			replays.push({
				jsonrpc: '2.0',
				method: 'dispatchAction',
				params: { channel: entry.channel, clientSeq: entry.clientSeq, action: entry.action },
			});
		}

		if (replays.length > 0) {
			this._logService.info(`[RemoteAgentHostProtocol] Replaying ${replays.length} pending action(s) after reconnect to ${this._address}.`);
		}

		// Replays first (dispatched before the reconnect window), then the
		// outbox (dispatched during it) so wire order roughly tracks
		// dispatch order.
		for (const msg of replays) {
			this._sendMessage(msg);
		}
		for (const msg of outbox) {
			if (hasKey(msg, { method: true }) && msg.method === 'dispatchAction'
				&& this._subscriptionManager.getSubscriptionUnmanaged(URI.parse(msg.params.channel))?.value instanceof Error) {
				continue;
			}
			this._sendMessage(msg);
		}
	}

	// ---- IAgentConnection subscription API ----------------------------------

	get rootState(): IAgentSubscription<RootState> {
		return this._subscriptionManager.rootState;
	}

	getSubscription<T>(kind: StateComponents, resource: URI, owner: string): IReference<IAgentSubscription<T>> {
		return this._subscriptionManager.getSubscription<T>(kind, resource, owner);
	}

	getSubscriptionUnmanaged<T>(_kind: StateComponents, resource: URI): IAgentSubscription<T> | undefined {
		return this._subscriptionManager.getSubscriptionUnmanaged<T>(resource);
	}

	async fetchTurns(chat: URI, cursor: string): Promise<void> {
		await this._sendRequest('fetchTurns', { channel: chat.toString(), cursor });
	}

	getInflightSessionCreate(resource: URI): Promise<unknown> | undefined {
		return this._subscriptionManager.getInflightSessionCreate(resource);
	}

	trackSessionCreate(resource: URI, promise: Promise<unknown>): void {
		this._subscriptionManager.trackSessionCreate(resource, promise);
	}

	/** Local management IPC can seed a session or chat without sending its creation through this client. */
	retainManagementCustomizations(customizations: readonly ClientPluginCustomization[]): void {
		this._retainBundles(customizations, this._publishedBundles);
	}

	getActiveSubscriptions(): readonly IActiveSubscriptionInfo[] {
		return this._subscriptionManager.getActiveSubscriptions();
	}

	dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction): void {
		// Assisted permissions feedback is restricted telemetry: it goes only to the host, never into this
		// client's state. A replay after a reconnect resends the optimistic copy, so it drops the feedback.
		const optimistic = action.type === ActionType.ChatToolCallConfirmed ? withoutAgentPermissionFeedback(action) : action;
		const seq = this._subscriptionManager.dispatchOptimistic(channel, optimistic);
		this.dispatchAction(channel, action, this._clientId, seq);
	}

	async dispatchBackgroundChatAction(chat: string, action: ArtifactChatAction): Promise<void> {
		if (this._state.kind !== AgentHostClientState.Connected) {
			throw new Error('Cannot dispatch an artifact action while disconnected');
		}
		const sequence = this.nextClientSeq();
		const store = new DisposableStore();
		try {
			await new Promise<void>((resolve, reject) => {
				store.add(this.onDidAction(envelope => {
					if (envelope.origin?.clientId === this._clientId && envelope.origin.clientSeq === sequence) {
						if (envelope.rejectionReason) {
							reject(new Error(envelope.rejectionReason));
						} else {
							resolve();
						}
					}
				}));
				store.add(this.onDidChangeConnectionState(state => {
					if (state !== AgentHostClientState.Connected) {
						reject(new Error('Artifact action acknowledgement was lost; delivery is uncertain'));
					}
				}));
				store.add(new TimeoutTimer(() => reject(new Error('Artifact action acknowledgement timed out; delivery is uncertain')), 30_000));
				this._sendMessage({ jsonrpc: '2.0', method: 'dispatchAction', params: { channel: chat, clientSeq: sequence, action } });
			});
		} finally {
			store.dispose();
		}
	}

	async dispatchConfirmed<T>(channel: string, subscription: IAgentSubscription<T>, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction, token: CancellationToken): Promise<ActionEnvelope> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (this._state.kind === AgentHostClientState.Closed || this._state.kind === AgentHostClientState.Incompatible) {
			throw this._state.error;
		}
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			throw transportLostError(this._address);
		}
		const resource = URI.parse(channel);
		const held = isAhpRootChannel(channel) ? this.rootState : this._subscriptionManager.getSubscriptionUnmanaged<T>(resource);
		if (held !== subscription) {
			throw new Error(`No matching held subscription for ${channel}`);
		}
		const store = new DisposableStore();
		const confirmed = new DeferredPromise<ActionEnvelope>();
		let clientSeq: number | undefined;
		store.add(token.onCancellationRequested(() => confirmed.error(new CancellationError())));
		store.add(Event.once(Event.filter(this.onDidAction, envelope => envelope.channel === channel && clientSeq !== undefined && envelope.origin?.clientId === this._clientId && envelope.origin.clientSeq === clientSeq))(envelope => confirmed.complete(envelope)));
		store.add(Event.once(Event.filter(this.onDidChangeConnectionState, state => state === AgentHostClientState.Closed || state === AgentHostClientState.Incompatible || state === AgentHostClientState.Reconnecting))(() => confirmed.error(transportLostError(this._address))));
		if (subscription.onDidError) {
			store.add(Event.once(subscription.onDidError)(error => confirmed.error(error)));
		}
		try {
			if (subscription.value === undefined) {
				const initialized = new DeferredPromise<void>();
				store.add(Event.once(Event.filter(subscription.onDidChange, () => subscription.value !== undefined))(() => initialized.complete()));
				await Promise.race([initialized.p, confirmed.p]);
			}
			if (subscription.value instanceof Error) {
				throw subscription.value;
			}
			if (!confirmed.isSettled) {
				clientSeq = this._subscriptionManager.dispatchOptimistic(channel, action);
				this.dispatchAction(channel, action, this._clientId, clientSeq);
			}
			return await confirmed.p;
		} finally {
			store.dispose();
		}
	}

	private async artifactIntegrationRequest(request: ArtifactIntegrationRequest): Promise<ArtifactIntegrationResponse> {
		if (this._state.kind !== AgentHostClientState.Connected) {
			throw new Error('The artifact coordinator is disconnected; the request was not submitted');
		}
		const response = await this._sendExtensionRequest(ArtifactIntegrationExtensionMethod, request);
		if (!isArtifactIntegrationResponse(response)) {
			throw new Error('Invalid artifact integration response');
		}
		return response;
	}

	serveArtifactIntegrations(createServer: () => IArtifactIntegrationTransport & IDisposable, integrations: IObservable<readonly ArtifactIntegrationDescriptor[]>): IDisposable {
		const registration = new DisposableStore();
		const offer = (value: readonly ArtifactIntegrationDescriptor[]) => {
			this._sendExtensionRequest(RegisterClientArtifactIntegrationsExtensionMethod, { integrations: value })
				.catch(error => this._logService.warn('[ArtifactIntegrations] Could not offer client integrations to the agent host', error));
		};
		this._artifactIntegrationRegistration.set(registration, undefined);
		registration.add(autorun(reader => {
			if (this._artifactIntegrationRegistration.read(reader) !== registration || !this.connectionAvailable.read(reader)) {
				return;
			}
			// A host drops a connection's subscriptions without releasing them, so each connection gets a fresh server that ends with it.
			const server = reader.store.add(createServer());
			this._servedArtifactIntegrations = server;
			reader.store.add(toDisposable(() => {
				if (this._servedArtifactIntegrations === server) {
					this._servedArtifactIntegrations = undefined;
				}
			}));
			reader.store.add(server.onDidUpdate(update => {
				if (this._state.kind === AgentHostClientState.Connected) {
					this._sendExtensionRequest(ClientArtifactIntegrationUpdateExtensionMethod, update)
						.catch(error => this._logService.warn('[ArtifactIntegrations] Could not deliver a client integration update to the agent host', error));
				}
			}));
			// A reconnected host has lost the previous connection's offer.
			reader.store.add(autorun(catalogReader => offer(integrations.read(catalogReader))));
		}));
		registration.add(toDisposable(() => {
			if (this._artifactIntegrationRegistration.get() === registration) {
				this._artifactIntegrationRegistration.set(undefined, undefined);
				if (this._state.kind === AgentHostClientState.Connected) {
					offer([]);
				}
			}
		}));
		return registration;
	}

	/**
	 * Subscribe to state at a URI. Returns the current state snapshot.
	 *
	 * For stateless channels (e.g. `ahp-otlp:` telemetry channels) use
	 * {@link subscribeStateless} — calling this method on a stateless
	 * channel rejects because the server omits `snapshot` on the
	 * response.
	 */
	async subscribe(resource: URI): Promise<IStateSnapshot> {
		const isSession = this._subscriptionManager.getSubscriptionKind(resource) === StateComponents.Session;
		const subscribe = () => isSession ? this._traceConnection('session.subscribe', () => this._subscribe(resource), resource) : this._subscribe(resource);
		if (this._firstSessionOpenPending && this._state.kind === AgentHostClientState.Connected
			&& isSession) {
			this._firstSessionOpenPending = false;
			const connectionOperation = this._connectionOperation;
			const attemptId = this._diagnosticAttemptId;
			return traceConnectionOperation(event => this._onDidConnectionDiagnostic.fire({ ...event, attemptId, connectionOperation, requestKind: 'subscribeSession' }), 'protocol.sessionOpen', subscribe);
		}
		return subscribe();
	}

	private async _subscribe(resource: URI): Promise<IStateSnapshot> {
		this._logService.trace(`[RemoteAgentHostProtocol] subscribe start: ${resource.toString()}`);
		let snapshot: IStateSnapshot;
		while (true) {
			try {
				snapshot = await this._requestSnapshot(resource);
				break;
			} catch (error) {
				// A subscribe in flight when the transport drops (a soft reconnect, or the re-initialize that enables
				// chats with their own agents) is rejected only because its reply was lost: send it again once the
				// client reconnects, as any request issued while reconnecting is, instead of failing the subscription.
				if (!isConnectionClosedError(error) || (this._state as ClientState).kind !== AgentHostClientState.Reconnecting) {
					throw error;
				}
				this._logService.trace(`[RemoteAgentHostProtocol] subscribe lost to a reconnect, retrying once reconnected: ${resource.toString()}`);
			}
		}
		this._logService.trace(`[RemoteAgentHostProtocol] subscribe done: ${resource.toString()}`);
		return snapshot;
	}

	private async _subscribeWindowedChannel(channel: string, receive: ChannelReceiveLimits | undefined, acceptWindow: (flowControl: ChannelFlowControl) => void, options: { readonly bypassReconnectGate?: boolean; readonly timeoutMs?: number; readonly view?: CommandMap['subscribe']['params']['view'] } = {}): Promise<SubscribeResult> {
		const pending = this._pendingChannelSubscriptions.get(channel) ?? { cancellation: new CancellationTokenSource(), requests: 0, windowed: false, messages: [], bundles: undefined, bufferedBytes: 0 };
		this._pendingChannelSubscriptions.set(channel, pending);
		pending.requests++;
		pending.windowed ||= receive !== undefined;
		const token = pending.cancellation.token;
		let finished = false;
		const finish = () => {
			if (finished) {
				return;
			}
			finished = true;
			if (--pending.requests === 0) {
				try {
					while (pending.requests === 0 && pending.messages.length > 0) {
						const { message, bytes } = pending.messages.shift()!;
						pending.bufferedBytes -= bytes;
						this._sendMessage(message, true);
					}
				} finally {
					if (pending.requests === 0) {
						this._pendingChannelSubscriptions.delete(channel);
						pending.cancellation.dispose();
						pending.bundles?.dispose();
					}
				}
			}
		};
		try {
			const { view, ...requestOptions } = options;
			return await this._dispatchRequest<SubscribeResult>('subscribe', {
				channel,
				...(view && { view }),
				...(receive ? { flowControl: { receive } } : {}),
			}, {
				...requestOptions,
				token,
				acceptResult: value => {
					if (token.isCancellationRequested) {
						throw new CancellationError();
					}
					const result = vObj({ flowControl: vOptionalProp(vUnknown()), snapshot: vOptionalProp(vUnknown()) }).validateOrThrow(value);
					if (result.flowControl !== undefined) {
						if (!receive || result.snapshot !== undefined) {
							throw new Error(receive !== agentHostStateReceiveLimits ? 'Invalid TCP subscription response' : 'Invalid windowed state subscription response');
						}
						// Install routing before a snapshot in the same transport batch.
						acceptWindow(this._readAcceptedChannelFlowControl(result.flowControl, receive));
					} else if (result.snapshot !== undefined) {
						this._windowedChannels.deleteAndDispose(channel);
						this._windowedStateChannels.delete(channel);
					}
					finish();
				},
			});
		} catch (error) {
			throw token.isCancellationRequested ? new CancellationError() : error;
		} finally {
			finish();
		}
	}

	/** Preserves existing client diagnostics around the shared flow-control reader. */
	private _readAcceptedChannelFlowControl(value: unknown, receive: ChannelReceiveLimits): ChannelFlowControl {
		try {
			return readAcceptedChannelFlowControl(value, receive);
		} catch (error) {
			if (error instanceof Error && error.message === 'Host increased the offered receive limits') {
				error.message = `Host increased requested ${receive !== agentHostStateReceiveLimits ? 'TCP' : 'state'} receive limits`;
			}
			throw error;
		}
	}

	private _usesPagedChatHistory(resource: URI): boolean {
		return (this._isWebPubSubRelay() || (this._transport.clientConnectionKind === AgentHostClientConnectionKind.DevTunnel && supportsWindowedChatHistory(this._initializeResult.get())))
			&& this._subscriptionManager.getSubscriptionKind(resource) === StateComponents.Chat;
	}

	private async _requestSnapshot(resource: URI, bypassReconnectGate = false): Promise<IStateSnapshot> {
		const channel = resource.toString();
		const receive = !isAhpRootChannel(channel) && !this._isWebPubSubRelay() ? agentHostStateReceiveLimits : undefined;
		let pending: Promise<IStateSnapshot> | undefined;
		const result = await this._subscribeWindowedChannel(channel, receive, flowControl => {
			pending = this._acceptStateChannel(channel, flowControl);
		}, { bypassReconnectGate, view: this._usesPagedChatHistory(resource) ? { turns: chatPageTurns } : undefined });
		const snapshot = pending ? await pending : result.snapshot;
		if (!snapshot) {
			throw new Error(`subscribe to ${channel} returned no snapshot`);
		}
		if (pending || this._usesPagedChatHistory(resource)) {
			this._serverSeq = Math.max(this._serverSeq, snapshot.fromSeq);
		}
		return this._withOlderHostSnapshot(snapshot);
	}

	private _acceptStateChannel(channel: string, flowControl: ChannelFlowControl, resumeWithoutSnapshot = false): Promise<IStateSnapshot> {
		let subscription = this._windowedChannels.get(channel);
		if (subscription instanceof AgentHostChannelSubscription) {
			subscription.setPeerReceiveLimits(flowControl.hostReceive);
		} else {
			const transport = this._transport;
			const scheduler = this._channelScheduler.value ??= new AgentHostChannelScheduler(transport, error => reportAgentHostChannelFailure(this._logService, this._telemetryService, 'client', undefined, error, true));
			subscription = new AgentHostChannelSubscription(channel, flowControl, false, transport, scheduler, agentHostStateChannelPolicy,
				message => {
					try {
						this._handleNotification(message);
					} catch (error) {
						onUnexpectedError(error);
					}
				}, (error, notifiedPeer) => {
					if (notifiedPeer) {
						reportAgentHostChannelFailure(this._logService, this._telemetryService, 'client', channel, error, true);
					}
				});
			this._windowedChannels.set(channel, subscription);
		}
		this._windowedStateChannels.set(channel, this._windowedStateChannels.get(channel) ?? ++this._channelSubscriptionGeneration);
		if (resumeWithoutSnapshot) {
			subscription.resumeWithoutSnapshot();
		}
		const snapshot = subscription.nextSnapshot();
		void snapshot.catch(() => { });
		return snapshot;
	}

	/**
	 * Subscribe to a stateless channel — one for which the server does
	 * not maintain replayable state and therefore omits `snapshot` from
	 * the `subscribe` response. Used today for the host's OTLP telemetry
	 * channels (`ahp-otlp:`).
	 *
	 * Returns once the subscription is confirmed by the server.
	 * Subsequent notifications on the channel arrive via the relevant
	 * dispatch event (e.g. {@link onDidReceiveOtlpLogs} for log records).
	 */
	async subscribeStateless(resource: URI): Promise<void> {
		await this._sendRequest('subscribe', { channel: resource.toString() });
	}

	private _cancelPendingSubscribe(channel: string): void {
		const pending = this._pendingChannelSubscriptions.get(channel);
		if (pending) {
			pending.cancellation.dispose(true);
			pending.cancellation = new CancellationTokenSource();
		}
	}

	/**
	 * Unsubscribe from state at a URI.
	 */
	unsubscribe(resource: URI): void {
		const channel = resource.toString();
		this._cancelPendingSubscribe(channel);
		this._sendNotification('unsubscribe', { channel });
		this._windowedChannels.deleteAndDispose(channel);
		this._windowedStateChannels.delete(channel);
	}

	subscribeConnectionChannel(channel: string): IAgentHostConnectionChannelSubscription {
		const store = new DisposableStore();
		const onDidSnapshot = store.add(new Emitter<unknown>());
		const onDidAction = store.add(new Emitter<IAgentHostConnectionChannelAction>());
		let generation = 0;
		// The generation whose subscribe still waits for its snapshot.
		let waiting: number | undefined;
		// Actions before the snapshot wait for it, and only those after it apply.
		let fromSeq: number | undefined;
		let buffered: { readonly serverSeq: number; readonly action: object }[] = [];
		const reset = () => {
			generation++;
			fromSeq = undefined;
			buffered = [];
		};
		const subscribe = () => {
			reset();
			const current = waiting = generation;
			this._sendRequest('subscribe', { channel }).then(({ snapshot }) => {
				if (current !== generation) {
					return;
				}
				waiting = undefined;
				fromSeq = snapshot!.fromSeq;
				const pending = buffered;
				buffered = [];
				onDidSnapshot.fire(snapshot!.state);
				for (const envelope of pending) {
					if (current === generation && envelope.serverSeq > snapshot!.fromSeq) {
						onDidAction.fire(envelope.action as IAgentHostConnectionChannelAction);
					}
				}
			}).catch(error => {
				if (current === generation) {
					waiting = undefined;
					this._logService.warn(`[RemoteAgentHostProtocol] subscribe to ${channel} failed`, error);
				}
			});
		};
		const receive = (envelope: { readonly serverSeq: number; readonly action: object }) => {
			if (fromSeq === undefined) {
				buffered.push(envelope);
			} else if (envelope.serverSeq > fromSeq) {
				onDidAction.fire(envelope.action as IAgentHostConnectionChannelAction);
			}
		};
		this._connectionChannels.set(channel, receive);
		store.add(toDisposable(() => {
			if (this._connectionChannels.get(channel) === receive) {
				this._connectionChannels.delete(channel);
			}
		}));
		// The host closes connection channels with the connection that carried them, and when a relay client's authentication
		// expires: the client subscribes again after each reconnect and re-authentication.
		let connected = this._state.kind === AgentHostClientState.Connected;
		store.add(this.onDidChangeConnectionState(state => {
			if (state !== AgentHostClientState.Connected) {
				reset();
			} else if (!connected) {
				connected = true;
				subscribe();
			}
		}));
		// A reconnect also changes the state to Connected, which subscribed already when this subscription was made offline.
		store.add(this.onDidReconnect(() => waiting !== generation && subscribe()));
		if (connected) {
			subscribe();
		}
		return {
			onDidSnapshot: onDidSnapshot.event,
			onDidAction: onDidAction.event,
			dispatch: action => {
				if (fromSeq !== undefined && this._state.kind === AgentHostClientState.Connected) {
					this._sendNotificationMessage('dispatchAction', { channel, clientSeq: this.nextClientSeq(), action });
				}
			},
			dispose: () => {
				if (!store.isDisposed) {
					store.dispose();
					if (this._state.kind === AgentHostClientState.Connected) {
						this._sendNotification('unsubscribe', { channel });
					}
				}
			},
		};
	}

	/**
	 * Dispatch a client action to the server. Returns the clientSeq used.
	 */
	private dispatchAction(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction, _clientId: string, clientSeq: number, sendDuringSetup = false): void {
		if (action.type === ActionType.ChatTurnStarted && this._expiredRelayAuthentication && this._usesPagedChatHistory(URI.parse(channel))) {
			this._expiredRelayAuthentication.unsentTurns.add(clientSeq);
			return;
		}
		this._grantImplicitReadsForOutgoingAction(action);
		if (action.type === ActionType.ChatTurnStarted) {
			this._onDidConnectionDiagnostic.fire({
				phase: 'turn.submit', operationId: generateUuid(), attemptId: this._diagnosticAttemptId,
				chatResource: channel, turnId: action.turnId, timestamp: Date.now(), outcome: 'info',
			});
		}
		this._sendNotification('dispatchAction', { channel, clientSeq, action }, sendDuringSetup);
	}

	/**
	 * Create a new session on the remote agent host.
	 */
	createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		const provider = config?.provider;
		if (!provider) {
			throw new Error('Cannot create remote agent host session without a provider.');
		}
		if (config.importConversation && !this.supportsConversationImport) {
			// A host that does not advertise `vscode.createSessionImport` cannot carry
			// imported history. Creating the session anyway would silently produce an empty one.
			throw new Error('Cannot import a conversation into a remote agent host session.');
		}
		const root = this.rootState.value;
		const session = config?.session ?? newAgentHostSessionUri(provider, generateUuid(), this.initializeResult.get(), root instanceof Error ? undefined : root);
		const customizations = config.activeClient?.customizations;
		if (customizations) {
			this._grantImplicitReadsForCustomizations(customizations);
		}
		const sendCreateSession = (meta: Record<string, unknown> | undefined) => this._traceConnection('session.create', async () => {
			// A reconnect gates requests outside the outbox. Keep their files alive while waiting for the gate.
			const waiting = this._state.kind === AgentHostClientState.Reconnecting && customizations?.length ? new DisposableMap<string>() : undefined;
			try {
				if (waiting) {
					this._retainBundles(customizations, waiting);
				}
				await this._dispatchRequest('createSession', {
					channel: session.toString(),
					_meta: meta,
					provider,
					workingDirectories: config?.workingDirectories?.map(d => this._toHostUri(d).toString()),
					config: config?.config,
					activeClient: config?.activeClient,
					progressToken: config?.progressToken,
				} satisfies CommandMap['createSession']['params'], { customizations });
				return session;
			} finally {
				waiting?.dispose();
			}
		}, session);
		if (config?.importConversation) {
			const serialized = JSON.stringify(serializeCreateSessionImport(config.importConversation));
			if (serialized.length > AGENT_HOST_CREATE_SESSION_IMPORT_CHUNK_CHARS) {
				const chunks = splitCreateSessionImportChunks(serialized);
				const transferId = generateUuid();
				const promise = (async () => {
					const staging = new DisposableMap<string>();
					try {
						this._retainBundles(customizations, staging);
						for (const chunk of chunks) {
							await this._sendExtensionRequest(StageCreateSessionImportChunkExtensionMethod, { transferId, chunk });
						}
						return sendCreateSession(withStagedCreateSessionImportMeta(config._meta, transferId));
					} finally {
						staging.dispose();
					}
				})();
				this._subscriptionManager.trackSessionCreate(session, promise);
				return promise;
			}
		}
		// Track and return the same promise so direct callers and getInflightSessionCreate awaiters resume together.
		const promise = sendCreateSession(config?.importConversation ? withCreateSessionImportMeta(config._meta, config.importConversation) : config?._meta);
		this._subscriptionManager.trackSessionCreate(session, promise);
		return promise;
	}

	async reportFirstResponse(diagnostic: IAgentHostFirstResponseDiagnostic): Promise<void> {
		if (supportsAgentHostTiming(this.initializeResult.get())) {
			await this._sendExtensionRequest(ReportAgentHostFirstResponseExtensionMethod, diagnostic);
		}
	}

	async reportUserInteraction(timing: IChatUserInteractionTiming): Promise<void> {
		if (supportsChatUserInteractionTiming(this.initializeResult.get())) {
			await this._sendExtensionRequest(ReportChatUserInteractionExtensionMethod, timing);
		}
	}

	/** Lets a host serving this client's proxy support refresh the proxy it applies after this client's settings change. */
	private _closeForwardedConnections(): void {
		this._forwardingGeneration++;
		for (const { store } of this._forwardedConnections.values()) {
			store.dispose();
		}
		this._forwardedConnections.clear();
	}

	private _notifyClientProxyChanged(): void {
		if (!this._clientProxy?.isEnabled() || !servesAgentHostClientProxy(this._initializeResult.get())) {
			return;
		}
		this._sendExtensionRequest(ClientProxyChangedExtensionMethod, {}).catch(error => this._logService.debug('[AgentHostProtocolClient] Failed to report a client proxy change', error));
	}

	async removeSessionArtifact(session: URI, artifactId: string): Promise<void> {
		await this._sendExtensionRequest(RemoveSessionArtifactExtensionMethod, { session: session.toString(), artifactId });
	}

	async detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<readonly URI[]> {
		const result = await this._sendExtensionRequest(DetachSessionsFromWorkspaceExtensionMethod, { workspaceFiles: workspaceFiles.map(file => file.toString()) });
		return result.sessions.map(session => URI.parse(session));
	}

	async stopBackgroundWork(chat: URI, id: string): Promise<boolean> {
		const result = await this._sendExtensionRequest(StopBackgroundWorkExtensionMethod, { chat: chat.toString(), id });
		return result.stopped;
	}

	async answerShellAuthentication(chat: URI, requestId: string, answer: string | undefined): Promise<boolean> {
		const result = await this._sendExtensionRequest(AnswerShellAuthenticationExtensionMethod, { chat: chat.toString(), requestId, ...(answer !== undefined ? { answer } : {}) });
		return result?.delivered === true;
	}

	async askDecisions(request: IAgentDecisionsRequest, token: CancellationToken): Promise<IAgentDecisionsResult> {
		if (!supportsAgentHostDecisions(this._initializeResult.get())) {
			throw new AgentDecisionsUnavailableError({ kind: 'notEnabled' });
		}
		return raceCancellationError(this._sendExtensionRequest(AskDecisionsExtensionMethod, request), token);
	}

	async registerGitHubEnvironment(accountId: string, credential: string, name?: string): Promise<IAgentHostGitHubEnvironmentRegistration> {
		if (!this._gitHubEnvironment.get()) {
			throw new Error('This agent host does not support GitHub environment registration.');
		}
		const result = await this._sendExtensionRequest(RegisterGitHubEnvironmentExtensionMethod, { accountId, credential, ...(name ? { name } : {}) });
		if (typeof result?.name !== 'string' || (result.environmentId !== undefined && typeof result.environmentId !== 'string')) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid GitHub environment registration');
		}
		return result;
	}

	async unregisterGitHubEnvironment(accountId: string): Promise<void> {
		if (!this._gitHubEnvironment.get()) {
			return;
		}
		await this._sendExtensionRequest(UnregisterGitHubEnvironmentExtensionMethod, { accountId });
	}

	async shareDevTunnel(): Promise<IAgentHostDevTunnel> {
		if (!this._devTunnel.get()) {
			throw new Error('This agent host cannot share itself through a Dev Tunnel.');
		}
		const { content } = agentHostDevTunnelValidator.validate(await this._sendExtensionRequest(ShareDevTunnelExtensionMethod, {}));
		if (!content) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid Dev Tunnel');
		}
		return content;
	}

	async stopDevTunnel(): Promise<void> {
		const status = this._devTunnel.get();
		// A shared tunnel that reconnects reports no details, but still stops.
		if (!status?.shared && !status?.tunnel) {
			return;
		}
		await this._sendExtensionRequest(StopDevTunnelExtensionMethod, {});
	}

	async requestDevTunnelSignIn(): Promise<void> {
		if (!this._devTunnel.get()) {
			throw new Error('This agent host cannot share itself through a Dev Tunnel.');
		}
		await this._sendExtensionRequest(RequestDevTunnelSignInExtensionMethod, {});
	}

	async measureWorktreeDiskUsage(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (!supportsAgentHostWorktreeDiskUsage(this.initializeResult.get())) {
			this._logService.debug('[WorktreeDiskUsage] Host does not support aggregate measurement');
			return undefined;
		}
		const requestId = generateUuid();
		const measurement = this._sendExtensionRequest(MeasureWorktreeDiskUsageExtensionMethod, { uri: this._toHostUri(root).toString(), requestId, ...(session ? { session: session.toString() } : {}) });
		const cancellation = token.onCancellationRequested(() => {
			void this._sendExtensionRequest(CancelWorktreeDiskUsageExtensionMethod, { requestId })
				.catch(error => this._logService.warn('[WorktreeDiskUsage] Failed to cancel measurement', error));
		});
		try {
			const result = await raceCancellationError(measurement, token);
			if (result.sizeBytes !== undefined && (!Number.isSafeInteger(result.sizeBytes) || result.sizeBytes < 0)) {
				throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid worktree size');
			}
			return result.sizeBytes;
		} finally {
			cancellation.dispose();
		}
	}

	async prepareSessionWorktreeCleanup(session: URI): Promise<void> {
		if (!supportsPrepareSessionWorktreeCleanup(this.initializeResult.get())) {
			throw new Error('This agent host does not support preparing worktree cleanup.');
		}
		await this._sendExtensionRequest(PrepareSessionWorktreeCleanupExtensionMethod, { session: session.toString() });
	}

	async sessionWorktreeCleanup(session: URI, retry: boolean, force = false): Promise<IAgentHostWorktreeCleanupStatus | undefined> {
		if (force && !supportsForceWorktreeCleanup(this.initializeResult.get())) {
			throw new Error('This agent host does not support forced worktree cleanup.');
		}
		if (!supportsAgentHostWorktreeCleanup(this.initializeResult.get())) {
			if (retry) {
				throw new Error('This agent host does not support retrying worktree cleanup.');
			}
			return undefined;
		}
		const result = await this._sendExtensionRequest(SessionWorktreeCleanupExtensionMethod, { session: session.toString(), retry, ...(force ? { force } : {}) });
		const validated = sessionWorktreeCleanupStatusValidator.validate(result);
		if (validated.error) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid worktree cleanup status');
		}
		return validated.content;
	}

	async listManagedWorktrees(repositories: readonly URI[]): Promise<IAgentHostManagedWorktree[]> {
		if (!supportsAgentHostManagedWorktrees(this.initializeResult.get())) {
			return [];
		}
		const result = await this._sendExtensionRequest(ListManagedWorktreesExtensionMethod, { repositories: repositories.map(repository => repository.toString()) });
		const validated = managedWorktreesValidator.validate(result);
		if (validated.error) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid worktree inventory');
		}
		return validated.content;
	}

	async cleanupManagedWorktree(repository: URI, worktree: URI, branch: string, force = false): Promise<void> {
		if (force && !supportsForceWorktreeCleanup(this.initializeResult.get())) {
			throw new Error('This agent host does not support forced worktree cleanup.');
		}
		if (!supportsAgentHostManagedWorktrees(this.initializeResult.get())) {
			throw new Error('This agent host does not support managed worktree cleanup.');
		}
		await this._sendExtensionRequest(CleanupManagedWorktreeExtensionMethod, { repository: repository.toString(), worktree: worktree.toString(), branch, ...(force ? { force } : {}) });
	}

	async installSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		if (!supportsSandboxCertificateInstallation(this.initializeResult.get())) {
			throw new Error('This agent host does not support sandbox certificate installation.');
		}
		await this._sendExtensionRequest(InstallSandboxCertificateExtensionMethod, { chat, scopeId });
	}

	async rotateSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		if (!this.sandboxCertificateRotationSupported.get()) {
			throw new Error('This agent host does not support sandbox certificate rotation.');
		}
		await this._sendExtensionRequest(RotateSandboxCertificateExtensionMethod, { chat, scopeId });
	}

	async removeSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		if (!this.sandboxCertificateRemovalSupported.get()) {
			throw new Error('This agent host does not support sandbox certificate removal.');
		}
		await this._sendExtensionRequest(RemoveSandboxCertificateExtensionMethod, { chat, scopeId });
	}

	refreshSubscription(resource: URI): Promise<void> {
		return this._subscriptionManager.refreshSubscription(resource);
	}

	async refreshSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		if (!this.sandboxCertificateRefreshSupported.get()) {
			throw new Error('This agent host does not support sandbox certificate refresh.');
		}
		await this._sendExtensionRequest(RefreshSandboxCertificateExtensionMethod, { chat, scopeId });
	}

	async checkSandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport> {
		if (!this.sandboxRequirementsSupported.get()) {
			throw new Error('This agent host does not support sandbox requirement checks.');
		}
		return await this._sendExtensionRequest(CheckSandboxRequirementsExtensionMethod, { provider });
	}

	async verifySandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification> {
		if (!this.sandboxRequirementsSupported.get()) {
			throw new Error('This agent host does not support sandbox verification.');
		}
		return await this._sendExtensionRequest(VerifySandboxRequirementsExtensionMethod, { provider });
	}

	async requestAgentHostRestart(): Promise<void> {
		if (!this.agentHostRestartSupported.get()) {
			throw new Error('This agent host does not support restarting.');
		}
		await this._sendExtensionRequest(RestartAgentHostExtensionMethod);
	}

	async readSavedChat(session: URI, chat?: URI): Promise<IAgentHostSavedChat> {
		const initialized = this.initializeResult.get();
		if (initialized && !supportsAgentHostSavedChat(initialized)) {
			throw new Error('This Agent Host cannot read saved chats without their provider.');
		}
		return reviveSavedChat(await this._sendExtensionRequest(ReadSavedChatExtensionMethod, {
			session: session.toString(),
			...(chat ? { chat: chat.toString() } : {}),
		}));
	}

	async completeSavedChatContinuation(request: IAgentHostSavedChatContinuation): Promise<IAgentHostSavedChatContinuationResult> {
		if (!supportsAgentHostSavedChatContinuation(this.initializeResult.get())) {
			throw new Error('This Agent Host cannot complete saved chat continuations.');
		}
		return this._sendExtensionRequest(CompleteSavedChatContinuationExtensionMethod, {
			session: request.session.toString(), chat: request.chat.toString(), identity: request.identity, destination: request.destination.toString(),
		});
	}

	async importSession(session: URI, options?: IAgentImportSessionOptions): Promise<URI | undefined> {
		const result = await this._sendExtensionRequest(ImportSessionExtensionMethod, { session: session.toString(), ...(options?.takeOver ? { takeOver: true } : {}) });
		// Hosts that predate the result, or don't conform, leave the caller with the session it requested.
		return typeof result?.session === 'string' ? URI.parse(result.session) : undefined;
	}

	async moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI> {
		if (!supportsAgentHostSessionMove(this._initializeResult.get())) {
			throw new AgentHostSessionMoveUnsupportedError();
		}
		const result = await this._sendExtensionRequest(MoveAgentHostSessionExtensionMethod, { session: session.toString(), destination: destination.toString(), after: after?.toString() ?? null });
		return URI.parse(result.session);
	}

	async moveChat(chat: URI, destination: AgentChatMoveDestination): Promise<URI> {
		const result = await this._sendRequest('moveChat', {
			channel: chat.toString(),
			destination: destination.kind === 'session'
				? { kind: ChatMoveDestinationKind.Session, session: destination.session.toString(), ...(destination.after ? { after: destination.after.toString() } : {}) }
				: { kind: ChatMoveDestinationKind.NewSession },
		});
		return URI.parse(result.session);
	}

	private async _requestCatalogManagement<M extends keyof IAgentHostCatalogManagementCommandMap>(
		method: M, params: IAgentHostCatalogManagementCommandMap[M]['params'],
		validator?: IValidator<IAgentHostCatalogManagementCommandMap[M]['result']>,
	): Promise<IAgentHostCatalogManagementCommandMap[M]['result']> {
		if (!supportsAgentHostCatalogManagement(this.initializeResult.get())) {
			throw new Error('Agent Host does not support customization catalog management.');
		}
		const result = await this._sendExtensionRequest(method, params);
		if (!validator) {
			return result;
		}
		const validated = validator.validate(method === ApplyCustomizationInstallationMethod ? result ?? undefined : result);
		if (validated.error) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Invalid ${method} response: ${validated.error.message}`);
		}
		return validated.content;
	}

	get searchCustomizationMarketplace(): IAgentHostCatalogManagementService['searchCustomizationMarketplace'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, session, request) =>
			this._requestCatalogManagement(SearchCustomizationMarketplaceMethod, { provider, session: session.toString(), request }, searchCatalogResultValidator);
	}

	private async _listCatalogInstallations(method: typeof ListCustomizationInstallationsMethod | typeof RecoverCustomizationInstallationsMethod, provider: string, session: URI) {
		const installations = await this._requestCatalogManagement(method, { provider, session: session.toString() }, catalogInstallationsResultValidator);
		return installations.map(installation => {
			if (installation.kind !== 'skill' || !installation.targetUri) {
				return installation.kind === 'skill' ? { ...installation, targetUri: undefined } : installation;
			}
			return { ...installation, targetUri: this._toClientUri(URI.parse(installation.targetUri, true)) };
		});
	}

	get listCustomizationInstallations(): IAgentHostCatalogManagementService['listCustomizationInstallations'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, session) =>
			this._listCatalogInstallations(ListCustomizationInstallationsMethod, provider, session);
	}

	get recoverCustomizationInstallations(): IAgentHostCatalogManagementService['recoverCustomizationInstallations'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, session) =>
			this._listCatalogInstallations(RecoverCustomizationInstallationsMethod, provider, session);
	}

	get prepareCustomizationInstallation(): IAgentHostCatalogManagementService['prepareCustomizationInstallation'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, session, request) =>
			this._requestCatalogManagement(PrepareCustomizationInstallationMethod, { provider, session: session.toString(), request }, prepareCatalogResultValidator);
	}

	get applyCustomizationInstallation(): IAgentHostCatalogManagementService['applyCustomizationInstallation'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, request) =>
			this._requestCatalogManagement(ApplyCustomizationInstallationMethod, { provider, request }, applyCatalogResultValidator);
	}

	get addMcpServerConfiguration(): IAgentHostCatalogManagementService['addMcpServerConfiguration'] | undefined {
		return !supportsAgentHostCatalogManagement(this.initializeResult.get()) ? undefined : (provider, name, config) =>
			this._requestCatalogManagement(AddMcpServerConfigurationMethod, { provider, name, config });
	}

	private _pluginManagementScope(provider: string, session?: URI, chat?: URI) {
		return { provider, ...(session ? { session: session.toString() } : {}), ...(chat ? { chat: chat.toString() } : {}) };
	}

	private async _requestPluginManagement<M extends keyof IAgentHostCustomizationManagementCommandMap>(
		method: M, params: IAgentHostCustomizationManagementCommandMap[M]['params'],
		validator?: IValidator<IAgentHostCustomizationManagementCommandMap[M]['result']>,
	): Promise<IAgentHostCustomizationManagementCommandMap[M]['result']> {
		if (!supportsAgentHostPluginManagement(this.initializeResult.get())) {
			throw new Error('Agent Host does not support plugin management.');
		}
		const result = await this._sendExtensionRequest(method, params);
		if (validator) {
			const validated = validator.validate(result);
			if (validated.error) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Invalid ${method} response: ${validated.error.message}`);
			}
			return validated.content;
		}
		return result;
	}

	get installPlugin(): IAgentHostCustomizationManagementService['installPlugin'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, request, session, chat) =>
			this._requestPluginManagement(InstallPluginExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), ...request });
	}

	get listPluginInstallations(): IAgentHostCustomizationManagementService['listPluginInstallations'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : async (provider, session, chat) => {
			const plugins = await this._requestPluginManagement(ListPluginInstallationsExtensionMethod, this._pluginManagementScope(provider, session, chat), pluginInstallationsResultValidator);
			return plugins.map(plugin => {
				if (!plugin.resource) {
					return { ...plugin, resource: undefined };
				}
				let resource: URI;
				try {
					resource = URI.parse(plugin.resource, true);
				} catch {
					throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid plugin installation resource URI');
				}
				return { ...plugin, resource: this._toClientUri(resource) };
			});
		};
	}

	get uninstallPlugin(): IAgentHostCustomizationManagementService['uninstallPlugin'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, request, session, chat) =>
			this._requestPluginManagement(UninstallPluginExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), ...request });
	}

	get setPluginEnabled(): IAgentHostCustomizationManagementService['setPluginEnabled'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, plugin, enabled, scope, session, chat) =>
			this._requestPluginManagement(SetPluginEnabledExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), plugin, enabled, scope });
	}

	get setSessionMcpServerEnabled(): IAgentConnection['setSessionMcpServerEnabled'] {
		return !supportsSessionMcpEnablement(this.initializeResult.get()) ? undefined : (session, id, enabled) =>
			this._sendExtensionRequest(SetSessionMcpServerEnabledMethod, { session: session.toString(), id, enabled });
	}

	get listPluginMarketplaces(): IAgentHostCustomizationManagementService['listPluginMarketplaces'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, session, chat) =>
			this._requestPluginManagement(ListPluginMarketplacesExtensionMethod, this._pluginManagementScope(provider, session, chat), pluginMarketplacesResultValidator);
	}

	get addPluginMarketplace(): IAgentHostCustomizationManagementService['addPluginMarketplace'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, session, source, chat) =>
			this._requestPluginManagement(AddPluginMarketplaceExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), source }, pluginMarketplaceResultValidator);
	}

	get browsePluginMarketplace(): IAgentHostCustomizationManagementService['browsePluginMarketplace'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, session, name, chat) =>
			this._requestPluginManagement(BrowsePluginMarketplaceExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), name }, pluginMarketplaceItemsResultValidator);
	}

	get removePluginMarketplace(): IAgentHostCustomizationManagementService['removePluginMarketplace'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, session, name, force, chat) =>
			this._requestPluginManagement(RemovePluginMarketplaceExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), session: session.toString(), name, force }, removePluginMarketplaceResultValidator);
	}

	get refreshPluginMarketplaces(): IAgentHostCustomizationManagementService['refreshPluginMarketplaces'] | undefined {
		return !supportsAgentHostPluginManagement(this.initializeResult.get()) ? undefined : (provider, session, name, chat) =>
			this._requestPluginManagement(RefreshPluginMarketplacesExtensionMethod, { ...this._pluginManagementScope(provider, session, chat), session: session.toString(), name }, refreshPluginMarketplacesResultValidator);
	}

	async listAgentExtensions(session?: URI, chat?: URI): Promise<IAgentExtensionInventory> {
		if (!supportsAgentHostCopilotExtensions(this.initializeResult.get())) {
			throw new Error('Agent Host does not support Copilot extension inventory.');
		}
		const result = await this._sendExtensionRequest(ListAgentExtensionsExtensionMethod, session || chat ? {
			...(session ? { session: session.toString() } : {}),
			...(chat ? { chat: chat.toString() } : {}),
		} : undefined);
		const mode = toAgentExtensionMode(result.mode);
		if (!mode || !Array.isArray(result.extensions)) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid extension inventory');
		}
		const extensions = result.extensions.flatMap((extension, index) => {
			if (!extension || typeof extension !== 'object'
				|| typeof extension.id !== 'string' || !extension.id
				|| typeof extension.name !== 'string' || !extension.name
				|| extension.resource !== undefined && typeof extension.resource !== 'string'
				|| extension.pluginName !== undefined && typeof extension.pluginName !== 'string') {
				this._logService.warn(`[AgentHostProtocolClient] Ignoring invalid extension inventory item at index ${index}`);
				return [];
			}
			if (!isAgentExtensionSource(extension.source)) {
				this._logService.warn(`[AgentHostProtocolClient] Ignoring extension inventory item with unsupported source at index ${index}`);
				return [];
			}
			const status = toAgentExtensionStatus(extension.status);
			if (!status) {
				this._logService.warn(`[AgentHostProtocolClient] Ignoring extension inventory item with invalid status at index ${index}`);
				return [];
			}
			let resource: URI | undefined;
			if (extension.resource) {
				try {
					const hostResource = URI.parse(extension.resource, true);
					if (hostResource.scheme !== Schemas.file || !hostResource.path.startsWith('/') || hostResource.query || hostResource.fragment) {
						throw new Error('Expected a file resource');
					}
					resource = this._toClientUri(hostResource);
				} catch {
					this._logService.warn(`[AgentHostProtocolClient] Ignoring extension inventory item with invalid resource at index ${index}`);
				}
			}
			return [{
				id: extension.id,
				name: extension.name,
				...(resource ? { resource } : {}),
				source: extension.source,
				status,
				...(extension.pluginName ? { pluginName: extension.pluginName } : {}),
			}];
		});
		return { mode, extensions };
	}

	async setAgentExtensionEnabled(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void> {
		if (!supportsAgentHostCopilotExtensions(this.initializeResult.get())) {
			throw new Error('Agent Host does not support Copilot extension management.');
		}
		await this._sendExtensionRequest(SetAgentExtensionEnabledExtensionMethod, {
			extensionId,
			enabled,
			...(session ? { session: session.toString() } : {}),
			...(chat ? { chat: chat.toString() } : {}),
		});
	}

	async createDetachedWorktree(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }> {
		const result = await this._sendExtensionRequest(CreateAgentHostDetachedWorktreeExtensionMethod, {
			session: session.toString(),
			prompt,
		});
		if (!result) {
			throw new Error('Agent Host does not support detached worktrees.');
		}
		return { handle: result.handle, worktree: URI.parse(result.resource) };
	}

	async setDetachedWorktreeArchived(handle: string, archived: boolean): Promise<void> {
		await this._sendExtensionRequest(SetAgentHostDetachedWorktreeArchivedExtensionMethod, {
			handle,
			archived,
		});
	}

	async claimDetachedWorktree(handle: string): Promise<void> {
		await this._sendExtensionRequest(ClaimAgentHostDetachedWorktreeExtensionMethod, { handle });
	}

	async deleteDetachedWorktree(handle: string): Promise<void> {
		await this._sendExtensionRequest(DeleteAgentHostDetachedWorktreeExtensionMethod, { handle });
	}

	async reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
		await this._sendExtensionRequest(ReconcileAgentHostDetachedWorktreesExtensionMethod, { scope, activeHandles: [...activeHandles] });
	}

	async resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> {
		return this._sendRequest('resolveSessionConfig', {
			channel: ROOT_STATE_URI,
			provider: params.provider,
			workingDirectory: params.workingDirectory ? this._toHostUri(params.workingDirectory).toString() : undefined,
			config: params.config,
		});
	}

	async sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		return this._sendRequest('sessionConfigCompletions', {
			channel: ROOT_STATE_URI,
			provider: params.provider,
			workingDirectory: params.workingDirectory ? this._toHostUri(params.workingDirectory).toString() : undefined,
			config: params.config,
			property: params.property,
			query: params.query,
			...(params._meta ? { _meta: params._meta } : {}),
		});
	}

	async completions(chat: URI, params: Omit<CompletionsParams, 'channel'>): Promise<CompletionsResult> {
		const result = await this._sendRequest('completions', { ...params, channel: chat.toString() });
		const root = this.rootState.value;
		return {
			...result,
			items: result.items.map(item => {
				const attachment = getOlderHostSkillCompletion(item.attachment, this._initializeResult.get(), root instanceof Error ? undefined : root);
				return attachment ? { ...item, attachment } : item;
			}),
		};
	}

	async listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult> {
		return this._sendRequest('listAutomationTriggerDefinitions', params);
	}

	async runAutomation(params: RunAutomationParams): Promise<RunAutomationResult> {
		return this._sendRequest('runAutomation', params);
	}

	async deleteAutomation(resource: string, deleteHistory: boolean, legacySessions: readonly URI[] = [], requestId?: string): Promise<readonly string[]> {
		if (!supportsAgentHostAutomationHistory(this.initializeResult.get())) {
			throw new Error('The Agent Host does not support Automation history retention or deletion.');
		}
		return this._sendExtensionRequest(DeleteAutomationExtensionMethod, {
			automation: resource,
			deleteHistory,
			legacySessions: legacySessions.map(session => session.toString()),
			...(requestId ? { requestId } : {}),
		});
	}

	async acknowledgeAutomationDeletion(requestId: string): Promise<void> {
		await this._sendExtensionRequest(AcknowledgeAutomationDeletionExtensionMethod, { requestId });
	}

	async fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult> {
		return this._sendRequest('fetchAutomationRuns', params);
	}

	/**
	 * Send an application-level ping and wait for the server's response.
	 * Used by {@link _watchdogTick} to keep idle connections under
	 * watchdog supervision; safe to call from external code as well.
	 *
	 * The returned promise rejects with a {@link ProtocolError} if the
	 * connection closes before a response arrives.
	 */
	async ping(): Promise<void> {
		await this._sendRequest('ping', { channel: ROOT_STATE_URI });
	}

	/**
	 * Returns the trigger characters captured from the `initialize` handshake.
	 * Empty when the remote host did not announce any.
	 */
	async getCompletionTriggerCharacters(): Promise<readonly string[]> {
		while (this._state.kind === AgentHostClientState.Connecting) {
			await Event.toPromise(this.onDidChangeConnectionState);
		}
		switch (this._state.kind) {
			case AgentHostClientState.Incompatible:
			case AgentHostClientState.Closed:
				throw this._state.error;
			case AgentHostClientState.Connected:
			case AgentHostClientState.Reconnecting:
				return this._initializeResult.get()?.completionTriggerCharacters ?? [];
		}
	}

	/**
	 * Authenticate with the remote agent host using a specific scheme.
	 */
	/** Registers the handler for silent host-initiated MCP authentication requests. */
	registerMcpAuthenticationHandler(handler: (request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>): IDisposable {
		if (this._mcpAuthenticationHandler) {
			throw new Error('MCP authentication handler is already registered');
		}
		this._mcpAuthenticationHandler = handler;
		return toDisposable(() => {
			this._mcpAuthenticationHandler = undefined;
		});
	}

	/**
	 * Registers a source of folders this client recently used on this connection's host, in client space, which the
	 * host lists with `vscode/listRecentFolders`.
	 */
	registerRecentFoldersProvider(provider: () => readonly URI[]): IDisposable {
		this._recentFoldersProviders.add(provider);
		return toDisposable(() => {
			this._recentFoldersProviders.delete(provider);
		});
	}

	/** The registered recent folders in host space, most recent first; only folders on the host's own file system. */
	private _listRecentFolders(): string[] {
		const folders = new Set<string>();
		for (const provider of this._recentFoldersProviders) {
			for (const folder of provider()) {
				const hostFolder = this.resourceUris.toAgentHost(folder);
				// On a remote connection the client's own files map back to another scheme: they are not folders of the host.
				if (hostFolder.scheme === Schemas.file && this.resourceUris.fromAgentHost(hostFolder).scheme === folder.scheme) {
					folders.add(hostFolder.toString());
				}
			}
		}
		return [...folders];
	}

	registerAuthenticationTokenSealer(seal: (request: IMissionControlCredentialSealingRequest) => Promise<string>): IDisposable {
		if (this._authenticationTokenSealer) {
			throw new Error('Authentication token sealer is already registered.');
		}
		this._authenticationTokenSealer = seal;
		return toDisposable(() => {
			this._authenticationTokenSealer = undefined;
		});
	}

	private _encryptAuthentication(params: CommandMap['authenticate']['params'], modelSource?: IAgentHostModelSourceRegistration): CommandMap['authenticate']['params'] | Promise<CommandMap['authenticate']['params']> {
		if (!params.token || params.token.startsWith('copilot-sealed.')) {
			return params;
		}
		if (isModelSourceAuthenticateTarget(params.target)) {
			if (!this._isWebPubSubRelay()) {
				return params;
			}
			// Through a relay, a model source's key travels only sealed to a host key this client trusts independently,
			// bound to the source and registration this client means it for.
			try {
				const encryption = this._readModelSourceEncryption();
				if (!encryption || !this._trustedAuthenticationTokenSealer) {
					throw new Error('Model source credentials are sent through a relay only sealed to an independently trusted host key.');
				}
				if (!modelSource) {
					throw new Error('Model source credentials are sent through a relay only bound to the registration they are for.');
				}
				return this._sealAuthentication(params, encryption, this._trustedAuthenticationTokenSealer, modelSource);
			} catch (error) {
				throw new AuthenticationEncryptionError(getErrorMessage(error));
			}
		}
		try {
			const value = this.rootState.value;
			const root = value instanceof Error ? undefined : value;
			const purpose = !params.target && root?.agents.some(agent => agent.protectedResources?.some(resource => resource.resource === params.resource))
				? 'auth-token' : 'mcp-auth-token';
			const encryption = readAgentHostAuthenticationEncryption(root, this._authenticationHandshake, purpose);
			if (!encryption) {
				if (this._isWebPubSubRelay() && this._trustedAuthenticationTokenSealer) {
					throw new Error('Mission Control host has no supported credential encryption key.');
				}
				return params;
			}
			if (this._isWebPubSubRelay() && !this._trustedAuthenticationTokenSealer) {
				throw new Error('Relay credentials must be sealed using an independently trusted recipient key.');
			}
			return this._sealAuthentication(params, encryption, this._trustedAuthenticationTokenSealer ?? this._authenticationTokenSealer ?? sealAgentHostCredential);
		} catch (error) {
			throw new AuthenticationEncryptionError(getErrorMessage(error));
		}
	}

	canSendModelSourceCredentials(): boolean {
		if (!this._isWebPubSubRelay()) {
			return true;
		}
		try {
			return !!this._trustedAuthenticationTokenSealer && !!this._readModelSourceEncryption();
		} catch {
			return false;
		}
	}

	/** The host's model source recipient key, with the connection challenge a model source key must be bound to. */
	private _readModelSourceEncryption(): IAgentHostAuthenticationEncryption | undefined {
		const value = this.rootState.value;
		const encryption = readAgentHostAuthenticationEncryption(value instanceof Error ? undefined : value, this._authenticationHandshake, 'model-source-token');
		return encryption?.challenge !== undefined ? encryption : undefined;
	}

	private async _sealAuthentication(params: CommandMap['authenticate']['params'], encryption: IAgentHostAuthenticationEncryption, seal: (request: IMissionControlCredentialSealingRequest) => Promise<string>, modelSource?: IAgentHostModelSourceRegistration): Promise<CommandMap['authenticate']['params']> {
		try {
			const registration = modelSource && isModelSourceAuthenticateTarget(params.target) ? await getModelSourceRegistrationDigest(params.target.modelSourceId, modelSource) : undefined;
			const token = await seal({
				token: params.token, resource: params.resource, key: encryption.key, challenge: encryption.challenge,
				...(registration ? { registration } : {}),
			});
			if (!/^copilot-sealed\.v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
				throw new Error('Local credential encryption returned an invalid sealed token.');
			}
			return { ...params, token };
		} catch (error) {
			if (error instanceof RetryableAuthenticationError) {
				throw error;
			}
			throw new AuthenticationEncryptionError(getErrorMessage(error));
		}
	}

	async authenticate(params: AuthenticateParams, modelSource?: IAgentHostModelSourceRegistration): Promise<AuthenticateResult> {
		const transport = this._transport;
		const normalizedParams = this._normalizeAuthenticationParams(params);
		const key = this._authenticationKey(normalizedParams);
		this._authenticationOperations.get(key)?.cancel();
		const operation = new CancellationTokenSource();
		this._authenticationOperations.set(key, operation);
		if (!params.token) {
			this._authentication.delete(key);
		}
		const expiresAt = getExpirationTime(params.expiresIn);
		await this._dispatchRequest<CommandMap['authenticate']['result']>('authenticate', {
			channel: ROOT_STATE_URI,
			...normalizedParams,
			scopes: normalizedParams.scopes ? [...normalizedParams.scopes] : undefined,
		}, { token: operation.token, modelSource });
		if (operation.token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (params.token && !isModelSourceAuthenticateTarget(params.target)) {
			this._authentication.set(key, { params: normalizedParams, expiresAt });
		} else {
			// A model source's key is delivered only in answer to its current state, never replayed.
			this._authentication.delete(key);
		}
		await this._refreshRelayRootSnapshot();
		const expired = this._expiredRelayAuthentication;
		if (params.token && !params.target && expired?.transport === transport && params.resource === expired.resource) {
			if (operation.token.isCancellationRequested) {
				throw new CancellationError();
			}
			this._markSubscriptionsAwaitingRestore([]);
			await this._restoreSubscriptionsAwaitingRestore();
			if (operation.token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (this._expiredRelayAuthentication === expired && this._transport === transport && !operation.token.isCancellationRequested) {
				this._expiredRelayAuthentication = undefined;
				for (const { channel, clientSeq, action } of this._subscriptionManager.getPendingActions()) {
					if (action.type === ActionType.ChatTurnStarted && (expired.pendingTurns.has(clientSeq) || expired.unsentTurns.has(clientSeq))) {
						this.dispatchAction(channel, action, this._clientId, clientSeq);
					}
				}
				this._onDidReconnect.fire();
			}
		}
		return { authenticated: true };
	}

	private _getAuthenticationOperation(key: string): CancellationTokenSource {
		let operation = this._authenticationOperations.get(key);
		if (!operation) {
			operation = new CancellationTokenSource();
			this._authenticationOperations.set(key, operation);
		}
		return operation;
	}

	private _refreshRelayRootSnapshot(): Promise<void> {
		if (!this._isWebPubSubRelay()) {
			return Promise.resolve();
		}
		if (this._relayRootRefresh?.transport === this._transport) {
			return this._relayRootRefresh.promise;
		}
		const transport = this._transport;
		const refresh = { transport, promise: this._readRelayRootSnapshot(transport) };
		this._relayRootRefresh = refresh;
		const release = () => {
			if (this._relayRootRefresh === refresh) {
				this._relayRootRefresh = undefined;
			}
		};
		void refresh.promise.then(release, release);
		return refresh.promise;
	}

	private async _readRelayRootSnapshot(transport: IProtocolTransport): Promise<void> {
		const root = URI.parse(ROOT_STATE_URI);
		this._subscriptionManager.beginSnapshotRefresh(root);
		try {
			const result = await this._dispatchRequest<SubscribeResult>('subscribe', { channel: ROOT_STATE_URI }, { bypassInitializeQueue: true, bypassReconnectGate: true, timeoutMs: 30_000 });
			if (transport !== this._transport) {
				throw transportLostError(this._address);
			}
			const snapshot = result.snapshot;
			if (!snapshot || !isAhpRootChannel(snapshot.resource) || !hasKey(snapshot.state, { agents: true })) {
				throw new ClientProtocolError(JSON_RPC_INTERNAL_ERROR, 'Relay root subscription returned no root snapshot');
			}
			this._subscriptionManager.handleRootSnapshot(snapshot.state, snapshot.fromSeq);
			this._serverSeq = Math.max(this._serverSeq, snapshot.fromSeq);
		} finally {
			if (transport === this._transport) {
				this._subscriptionManager.cancelSnapshotRefresh(root);
			}
		}
	}

	private _normalizeAuthenticationParams(params: AuthenticateParams): AuthenticateParams {
		return {
			...params,
			scopes: params.scopes ? [...new Set(params.scopes)].sort() : undefined,
		};
	}

	private _authenticationKey(params: AuthenticateParams): string {
		const key = `${params.resource}\0${JSON.stringify(params.scopes ?? [])}`;
		// Targeted MCP credentials are independent of each other and of the provider-level credential.
		return params.target ? `${key}\0${JSON.stringify(getAuthenticateTargetIdentity(params.target))}` : key;
	}

	/**
	 * Gracefully shut down all sessions on the remote host.
	 */
	async shutdown(): Promise<void> {
		await this._sendExtensionRequest('shutdown');
	}

	/**
	 * List the endpoints the remote agent host suggests probing for connectivity.
	 */
	async getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
		return this._sendExtensionRequest('getNetworkDiagnosticsInfo');
	}

	async getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]> {
		return this._sendExtensionRequest('getManagedSettingsDiagnostics');
	}

	async getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		const sessionState = this.getSubscriptionUnmanaged<SessionState>(StateComponents.Session, session)?.value;
		const defaultChat = sessionState && !(sessionState instanceof Error) ? sessionState.defaultChat : undefined;
		const targetChat = chat && chat.toString() !== defaultChat ? chat : undefined;
		if (targetChat && !supportsAgentHostChatStateFile(this._initializeResult.get())) {
			return undefined;
		}
		const result = await this._sendExtensionRequest(GetAgentHostSessionStateFileExtensionMethod, {
			session: session.toString(),
			chat: targetChat?.toString(),
		});
		if (!result.resource) {
			return undefined;
		}
		const resource = URI.parse(result.resource, true);
		if (resource.scheme !== Schemas.file) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, `Agent Host returned a non-file session state resource: ${resource.toString()}`);
		}
		return this.resourceUris.fromAgentHost(resource);
	}

	async collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact> {
		const result = await this._sendExtensionRequest(CollectAgentHostDebugLogsExtensionMethod, {
			session: session?.toString(),
			chat: chat?.toString(),
			kind,
			...(progressToken ? { progressToken } : {}),
		});
		if (result.kind !== kind) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, `Agent Host returned ${result.kind} debug logs for a ${kind} request`);
		}
		const resource = URI.parse(result.resource, true);
		if (resource.scheme !== Schemas.file) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, `Agent Host returned a non-file debug log resource: ${resource.toString()}`);
		}
		if (!Number.isSafeInteger(result.size) || result.size < 0
			|| !Number.isSafeInteger(result.uncompressedSize) || result.uncompressedSize < 0) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned invalid debug log artifact sizes');
		}
		if (!Array.isArray(result.entries) || result.entries.length > AGENT_HOST_DEBUG_LOGS_MAX_ENTRIES) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid debug log artifact manifest');
		}
		const entryPaths = new Set<string>();
		let manifestSize = 0;
		for (const entry of result.entries) {
			const segments = entry.path.split('/');
			if (!entry.path || entry.path.includes('\\') || segments.some((segment: string) => !segment || segment === '.' || segment === '..')
				|| !Number.isSafeInteger(entry.size) || entry.size < 0
				|| entryPaths.has(entry.path)) {
				throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an invalid debug log artifact manifest entry');
			}
			entryPaths.add(entry.path);
			manifestSize += entry.size;
		}
		if (!Number.isSafeInteger(manifestSize) || manifestSize !== result.uncompressedSize) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host debug log artifact manifest size does not match its declared size');
		}
		return {
			kind: result.kind,
			resource: toAgentHostUri(resource, this._connectionAuthority),
			providerLogsIncluded: result.providerLogsIncluded,
			size: result.size,
			uncompressedSize: result.uncompressedSize,
			entries: result.entries,
		};
	}

	async cancelDebugLogs(progressToken: string): Promise<void> {
		if (!supportsAgentHostDebugLogsCancellation(this._initializeResult.get())) {
			this._logService.debug('[ExportAgentHostDebugLogs] Host does not support collection cancellation');
			return;
		}
		await this._dispatchRequest(CancelAgentHostDebugLogsExtensionMethod, { progressToken }, { timeoutMs: 10_000 });
	}

	/**
	 * Read one bounded slice of a debug-log artifact previously returned by
	 * {@link collectDebugLogs}. `resource` is the agent-host URI handed out by
	 * that call; it is unwrapped back to the host-local path here.
	 */
	async readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk> {
		const result = await this._dispatchRequest<IAgentHostExtensionCommandMap[typeof ReadAgentHostDebugLogsChunkExtensionMethod]['result']>(ReadAgentHostDebugLogsChunkExtensionMethod, {
			resource: fromAgentHostUri(resource).toString(),
			position,
		}, { timeoutMs: 60_000 });
		const data = decodeBase64(result.data);
		if (data.byteLength > AGENT_HOST_DEBUG_LOGS_CHUNK_BYTES) {
			throw new ClientProtocolError(JsonRpcErrorCodes.InvalidParams, 'Agent Host returned an oversized debug log chunk');
		}
		return { data, eof: result.eof === true };
	}

	/**
	 * Probe connectivity from the remote agent host to a single `url`.
	 */
	async diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult> {
		return this._sendExtensionRequest('diagnosticsFetch', { url });
	}

	/**
	 * Dispose a session on the remote agent host.
	 */
	async disposeSession(session: URI): Promise<void> {
		await this._traceConnection('session.dispose', () => this._sendRequest('disposeSession', { channel: session.toString() }), session);
	}

	async createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions): Promise<void> {
		const workspace = options?.workspace;
		// A host that does not advertise the extension would ignore the request and create a chat in the session's workspace.
		if (workspace && !supportsAgentHostCreateChatWorkspace(this._initializeResult.get())) {
			throw new Error(localize('agentHost.createChatWorkspaceUnsupported', "This agent host can't create a chat in its own workspace."));
		}
		const withoutSourceContext = options?.sideChat?.includeSourceContext === false;
		if (withoutSourceContext && !supportsAgentHostSideChatWithoutContext(this._initializeResult.get())) {
			throw new Error(localize('agentHost.sideChatWithoutContextUnsupported', "This agent host can't create a side chat without source context. Update the agent host to explain this command."));
		}
		let meta = workspace
			? withCreateChatWorkspaceMeta(undefined, workspace.kind === 'folder' ? { ...workspace, folder: this._toHostUri(workspace.folder) } : workspace)
			: undefined;
		if (withoutSourceContext) {
			meta = withSideChatWithoutContext(meta);
		}
		const initialMessage = options?.initialMessage && {
			...options.initialMessage,
			...(options.initialMessage.model === undefined && options.model !== undefined ? { model: options.model } : {}),
			...(options.initialMessage.agent === undefined && options.agent !== undefined ? { agent: options.agent } : {}),
		};
		await this._sendRequest('createChat', {
			channel: session.toString(),
			chat: chat.toString(),
			...(options?.title !== undefined ? { title: options.title } : {}),
			...(options?.provider !== undefined ? { provider: options.provider } : {}),
			...(initialMessage ? { initialMessage } : {}),
			...(options?.workingDirectories !== undefined && !options.fork
				? { workingDirectories: options.workingDirectories.map(directory => this._toHostUri(directory).toString()) }
				: {}),
			...(options?.fork ? {
				source: { kind: ChatSourceKind.Fork, chat: options.fork.source.toString(), turnId: options.fork.turnId }
			} : {}),
			...(options?.sideChat ? {
				source: {
					kind: ChatSourceKind.SideChat,
					chat: options.sideChat.source.toString(),
					turnId: options.sideChat.turnId,
					...(options.sideChat.selection ? { selection: options.sideChat.selection } : {}),
				}
			} : {}),
			...(meta ? { _meta: meta } : {}),
		});
	}

	async setChatWorkspace(chat: URI, workspace: IAgentCreateChatWorkspace): Promise<void> {
		if (!supportsAgentHostCreateChatWorkspace(this._initializeResult.get())) {
			throw new Error(localize('agentHost.setChatWorkspaceUnsupported', "This agent host can't move a chat into its own workspace."));
		}
		await this._sendExtensionRequest(SetChatWorkspaceExtensionMethod, {
			chat: chat.toString(),
			workspace: serializeChatWorkspace(workspace.kind === 'folder' ? { ...workspace, folder: this._toHostUri(workspace.folder) } : workspace),
		});
	}

	async disposeChat(chat: URI): Promise<void> {
		await this._sendRequest('disposeChat', { channel: chat.toString() });
	}

	/**
	 * Create a new terminal on the remote agent host.
	 */
	async createTerminal(params: CreateTerminalParams): Promise<void> {
		await this._sendRequest('createTerminal', params);
	}

	/**
	 * Dispose a terminal on the remote agent host.
	 */
	async disposeTerminal(terminal: URI): Promise<void> {
		await this._sendRequest('disposeTerminal', { channel: terminal.toString() });
	}

	async invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
		return await this._sendRequest('invokeChangesetOperation', params);
	}

	/**
	 * Send a request on an `mcp://` AHP side channel. The agent-host
	 * routes by `params.channel` so we inject it automatically.
	 */
	async handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		return await this._dispatchRequest<unknown>(method, { ...(params ?? {}), channel });
	}

	/**
	 * List all sessions from the remote agent host.
	 */
	async listSessions(): Promise<(IAgentSessionMetadata & { readonly workingDirectory?: URI })[]> {
		const result = await this._sendRequest('listSessions', { channel: ROOT_STATE_URI });
		return result.items.map((hostSummary: SessionSummary) => {
			const s = this._withOlderHostDefaultChat(hostSummary.resource, hostSummary);
			const model = readCodexSessionModel(s);
			return {
				session: URI.parse(s.resource),
				provider: s.provider,
				startTime: Date.parse(s.createdAt),
				modifiedTime: Date.parse(s.modifiedAt),
				...(s.project ? {
					project: {
						uri: this._toClientUri(URI.parse(s.project.uri)),
						displayName: s.project.displayName,
					}
				} : {}),
				summary: s.title,
				origin: s.origin,
				status: s.status,
				activity: s.activity,
				workingDirectory: typeof s.workingDirectories?.[0] === 'string' ? this._toClientUri(URI.parse(s.workingDirectories[0])) : undefined,
				workingDirectories: s.workingDirectories?.map(d => this._toClientUri(URI.parse(d))),
				changes: s.changes,
				...(s.annotations !== undefined ? { annotations: s.annotations } : {}),
				...(model ? { model } : {}),
				chats: s.chats?.map(chat => ({
					chat: URI.parse(chat.resource),
					summary: chat.title,
					kind: s.defaultChat === chat.resource ? 'default' : 'peer',
					origin: chat.origin,
					...(chat.provider !== undefined ? { provider: chat.provider } : {}),
					...(chat.interactivity !== undefined ? { interactivity: chat.interactivity } : {}),
					...(isSessionChatArchived(chat) ? { archived: true } : {}),
					...(chat.status !== undefined ? { status: chat.status, isRead: isSessionStatusRead(chat.status) } : {}),
					...(chat.changes !== undefined ? { changes: chat.changes } : {}),
				})) ?? (s.defaultChat ? [{ chat: URI.parse(s.defaultChat), kind: 'default' as const }] : undefined),
				// Carry durable host provenance for sessions first materialized from a listing.
				...(s._meta !== undefined ? { _meta: s._meta } : {}),
			};
		});
	}

	/**
	 * `value` with the default chat an older VS Code host did not advertise
	 * ({@link getOlderHostDefaultChat}). Every full session state and summary
	 * the host sends passes through here (subscribe, reconnect and restore
	 * snapshots, listings, `root/sessionAdded`), so the rest of the client
	 * reads `defaultChat` directly. A partial `root/sessionSummaryChanged`
	 * delta is not filled: an absent field there means unchanged. Returns a
	 * new object and never replaces an advertised value.
	 */
	private _withOlderHostDefaultChat<T extends Pick<SessionSummary, 'defaultChat'>>(session: string, value: T): T {
		if (value.defaultChat !== undefined) {
			return value;
		}
		const root = this.rootState.value;
		const defaultChat = getOlderHostDefaultChat(session, this._initializeResult.get(), root instanceof Error ? undefined : root);
		return defaultChat === undefined ? value : { ...value, defaultChat };
	}

	/** {@link _withOlderHostDefaultChat} for the session state of a snapshot; other snapshots pass through. */
	private _withOlderHostSnapshot(snapshot: IStateSnapshot): IStateSnapshot {
		const state = readSessionStateSnapshot(snapshot);
		const normalized = state ? this._withOlderHostDefaultChat(snapshot.resource, state) : undefined;
		if (normalized) {
			const operationId = generateUuid();
			this._onDidConnectionDiagnostic.fire({
				phase: 'session.snapshot', operationId, attemptId: this._diagnosticAttemptId,
				sessionResource: snapshot.resource, sessionState: normalized.lifecycle, timestamp: Date.now(), outcome: 'info',
			});
			const chats = new Set(normalized.chats.map(chat => chat.resource));
			if (normalized.defaultChat) {
				chats.add(normalized.defaultChat);
			}
			for (const chatResource of chats) {
				this._onDidConnectionDiagnostic.fire({
					phase: 'chat.binding', operationId, attemptId: this._diagnosticAttemptId,
					sessionResource: snapshot.resource, chatResource, timestamp: Date.now(), outcome: 'info',
				});
			}
		}
		return normalized ? { ...snapshot, state: normalized } : snapshot;
	}

	private _toHostUri(uri: URI): URI {
		// Local API callers can still pass legacy wrappers from any authority.
		return this._resourceIdentity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? fromAgentHostUri(uri) : this.resourceUris.toAgentHost(uri);
	}

	private _toClientUri(uri: URI): URI {
		return uri.scheme === Schemas.file ? this.resourceUris.fromAgentHost(uri) : uri;
	}

	/**
	 * Inspect an outgoing client-dispatched action and grant implicit reads for
	 * resources that the host will need to read after receiving the action.
	 */
	private _grantImplicitReadsForOutgoingAction(action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction): void {
		switch (action.type) {
			case ActionType.SessionActiveClientSet:
				if (action.activeClient.customizations) {
					this._grantImplicitReadsForCustomizations(action.activeClient.customizations);
				}
				break;
			case ActionType.ChatTurnStarted:
			case ActionType.ChatPendingMessageSet:
				this._grantImplicitReadsForMessage(action.message);
				break;
		}
	}

	private _grantImplicitReadsForMessage(message: Message): void {
		for (const attachment of message.attachments ?? []) {
			if (attachment.type !== MessageAttachmentKind.Resource) {
				continue;
			}
			try {
				this._grantImplicitRead(URI.parse(attachment.uri));
			} catch {
				continue;
			}
		}
	}

	private _messageCustomizations(message: ProtocolMessage): readonly ClientPluginCustomization[] | undefined {
		if (!hasKey(message, { method: true })) {
			return undefined;
		}
		if (message.method === 'createSession') {
			return message.params.activeClient?.customizations;
		}
		if (message.method !== 'dispatchAction') {
			return undefined;
		}
		const { action } = message.params;
		switch (action.type) {
			case ActionType.SessionActiveClientSet:
				return action.activeClient.customizations;
			case ActionType.AutomationCreateRequested:
				return action.definition.session.customizations;
			case ActionType.AutomationUpdateRequested:
				return action.changes.session?.customizations;
			default:
				return undefined;
		}
	}

	/** Retaining bytes does not grant access to them. */
	private _retainBundles(refs: readonly ClientPluginCustomization[] | undefined, target: DisposableMap<string>): void {
		if (!refs?.length || this._state.kind === AgentHostClientState.Closed || this._state.kind === AgentHostClientState.Incompatible) {
			return;
		}
		for (const uri of this._customizationUris(refs)) {
			if (uri.scheme !== SYNCED_CUSTOMIZATION_SCHEME || this._publishedBundles.has(uri.path) || target.has(uri.path)) {
				continue;
			}
			const queued = target === this._publishedBundles ? this._outboxBundles.deleteAndLeak(uri.path) : undefined;
			const bundle = queued ?? this._resourceService.retainSyncedCustomization(uri);
			if (bundle) {
				target.set(uri.path, bundle);
			}
		}
	}

	private *_customizationUris(refs: readonly ClientPluginCustomization[]): Iterable<URI> {
		for (const ref of refs) {
			let uri: URI;
			try {
				uri = URI.parse(ref.uri);
			} catch {
				continue;
			}
			yield uri;
		}
	}

	/** Grant the host read access to materialize the customizations, deduplicated for this connection. */
	private _grantImplicitReadsForCustomizations(refs: readonly ClientPluginCustomization[]): void {
		for (const uri of this._customizationUris(refs)) {
			this._grantImplicitRead(uri);
		}
	}

	private _grantImplicitRead(uri: URI): void {
		if (this._grantedImplicitReadUris.has(uri)) {
			return;
		}
		this._grantedImplicitReadUris.add(uri);
		this._implicitReadGrants.add(this._resourceService.grantImplicitRead(this._resourceIdentity, uri));
	}

	/**
	 * List the contents of a directory on the remote host's filesystem.
	 */
	async resourceList(uri: URI): Promise<CommandMap['resourceList']['result']> {
		return await this._sendRequest('resourceList', { channel: ROOT_STATE_URI, uri: uri.toString() });
	}

	/**
	 * Read the content of a resource on the remote host.
	 */
	async resourceRead(uri: URI, encoding?: ContentEncoding): Promise<CommandMap['resourceRead']['result']> {
		return this._sendRequest('resourceRead', { channel: ROOT_STATE_URI, uri: uri.toString(), encoding });
	}

	async resourceWrite(params: CommandMap['resourceWrite']['params']): Promise<CommandMap['resourceWrite']['result']> {
		return this._sendRequest('resourceWrite', params);
	}

	async resourceCopy(params: CommandMap['resourceCopy']['params']): Promise<CommandMap['resourceCopy']['result']> {
		return this._sendRequest('resourceCopy', params);
	}

	async resourceDelete(params: CommandMap['resourceDelete']['params']): Promise<CommandMap['resourceDelete']['result']> {
		return this._sendRequest('resourceDelete', params);
	}

	async resourceMove(params: CommandMap['resourceMove']['params']): Promise<CommandMap['resourceMove']['result']> {
		return this._sendRequest('resourceMove', params);
	}

	async resourceResolve(params: CommandMap['resourceResolve']['params']): Promise<CommandMap['resourceResolve']['result']> {
		return this._sendRequest('resourceResolve', params);
	}

	async resourceMkdir(params: CommandMap['resourceMkdir']['params']): Promise<CommandMap['resourceMkdir']['result']> {
		return this._sendRequest('resourceMkdir', params);
	}

	async createResourceWatch(params: CommandMap['createResourceWatch']['params']): Promise<CommandMap['createResourceWatch']['result']> {
		return this._sendRequest('createResourceWatch', params);
	}

	async createSearch(params: CommandMap['createSearch']['params']): Promise<CommandMap['createSearch']['result']> {
		return this._sendRequest('createSearch', params);
	}

	/**
	 * Convenience wrapper used by {@link AHPFileSystemProvider.watch}:
	 * runs `createResourceWatch` + `subscribe` and returns a handle that
	 * surfaces `resourceWatch/changed` envelopes as
	 * {@link IFileChange}[] events. Disposing the handle unsubscribes
	 * the watch channel.
	 */
	watchResource(params: CommandMap['createResourceWatch']['params']): Promise<IRemoteWatchHandle> {
		return createRemoteWatchHandle({
			createResourceWatch: p => this.createResourceWatch(p),
			subscribe: uri => this.subscribe(uri),
			unsubscribe: uri => this.unsubscribe(uri),
			onDidAction: this.onDidAction,
		}, params);
	}

	/**
	 * Trigger the CLI-managed upgrade flow for this agent host using the
	 * method name advertised by the server (typically
	 * {@link VSCODE_UPGRADE_METHOD}). Connected clients send it like any other
	 * request. It is also callable before {@link connect} has completed,
	 * typically when the host has just rejected our `initialize` with an
	 * `UnsupportedProtocolVersion` error. The transport stays open after the
	 * rejection, so the extension request rides over it without a special
	 * out-of-band path.
	 *
	 * The result mirrors the CLI's HTTP response: ok flag, whether the
	 * upgrade is needed / started, running/latest commits.
	 */
	triggerVscodeUpgrade(method: string): Promise<IVscodeUpgradeResult> {
		return this._dispatchRequest<IVscodeUpgradeResult>(method, {}, { allowIncompatibleUpgrade: true });
	}

	private _handleMessage(msg: ProtocolMessage): void {
		if (this._state.kind === AgentHostClientState.Closed) {
			// After close, the transport may still emit late messages (e.g.
			// because the same shared event source is also feeding a newer
			// transport for the same connectionId). Drop them so they can't
			// trigger any side effects.
			return;
		}

		// Any inbound traffic — including this message — is evidence the
		// transport is still alive. Reset the liveness timers before
		// dispatch so they're consistent even if a handler synchronously
		// schedules work.
		this._recordInboundTraffic();

		if (isJsonRpcRequest(msg)) {
			this._handleReverseRequest(msg.id, msg.method, msg.params);
		} else if (isJsonRpcResponse(msg)) {
			const pending = this._pendingRequests.get(msg.id);
			if (pending) {
				this._pendingRequests.delete(msg.id);
				if (hasKey(msg, { error: true })) {
					if (this._shouldLogFailedRequest(pending, msg.error)) {
						this._logService.warn(`[RemoteAgentHostProtocol] Request ${msg.id} failed:`, msg.error);
					}
					pending.deferred.error(this._toError(msg.error));
				} else {
					try {
						pending.acceptResult?.(msg.result);
						this._lastSuccessfulResponseAt = Date.now();
						pending.deferred.complete(msg.result);
					} catch (error) {
						pending.deferred.error(error);
					}
				}
			} else {
				this._logService.warn(`[RemoteAgentHostProtocol] Received response for unknown request id ${msg.id}`);
			}
		} else if (isJsonRpcNotification(msg)) {
			if (this._channelScheduler.value?.acceptMessage(msg)) {
				return;
			}
			this._handleNotification(msg);
		} else {
			this._logService.warn(`[RemoteAgentHostProtocol] Unrecognized message:`, JSON.stringify(msg));
		}
	}

	private _handleNotification(notification: JsonRpcNotification): void {
		const msg = notification as AhpNotification;
		if (notification.method === ClientForwardingDataNotification) {
			const { content } = clientForwardingDataParamsValidator.validate(notification.params);
			if (content) {
				this._forwardedConnections.get(content.connection)?.connection.write(decodeBase64(content.data));
			}
			return;
		}
		if (notification.method === ClientForwardingCloseNotification) {
			const { content } = clientForwardingCloseParamsValidator.validate(notification.params);
			const forwarded = content && this._forwardedConnections.get(content.connection);
			if (content && forwarded) {
				this._forwardedConnections.delete(content.connection);
				forwarded.store.dispose();
			}
			return;
		}
		if (notification.method === ArtifactIntegrationUpdateNotification) {
			if (isArtifactIntegrationUpdate(notification.params)) {
				this._artifactIntegrationUpdates.fire(notification.params);
			} else {
				this._logService.error('[ArtifactIntegrations] Invalid update from the agent host');
			}
			return;
		}
		if (notification.method === GitHubEnvironmentChangedNotification) {
			const { content, error } = agentHostGitHubEnvironmentStatusValidator.validate(notification.params);
			if (content) {
				this._gitHubEnvironment.set(content, undefined);
			} else {
				this._logService.error(`[RemoteAgentHostProtocol] Invalid GitHub environment status from ${this._address}: ${error?.message}`);
			}
			return;
		}
		if (notification.method === DevTunnelChangedNotification) {
			const { content, error } = agentHostDevTunnelStatusValidator.validate(notification.params);
			if (content) {
				this._devTunnel.set(content, undefined);
			} else {
				this._logService.error(`[RemoteAgentHostProtocol] Invalid Dev Tunnel status from ${this._address}: ${error?.message}`);
			}
			return;
		}
		if (notification.method === SecondaryAssignmentContextChangedNotification) {
			const assignmentContext = readSecondaryAssignmentContextChangedParams(notification.params);
			if (assignmentContext) {
				this._applySecondaryAssignmentContext(assignmentContext);
			} else {
				this._logService.warn(`[AgentHostProtocolClient] Ignoring invalid secondary assignment context from ${this._address}`);
			}
			return;
		}
		if (this._devContainerService.handleNotification(msg.method, msg.params)) {
			return;
		}
		switch (msg.method) {
			case 'action': {
				// Protocol envelope → VS Code envelope (superset of action types)
				const envelope = msg.params;
				const connectionChannel = this._connectionChannels.get(envelope.channel);
				// A connection channel's actions reach only its subscription, so one that arrives after it closed is dropped.
				if (connectionChannel || servesAgentHostConnectionChannel(this._initializeResult.get(), envelope.channel.slice(0, envelope.channel.indexOf(':')))) {
					connectionChannel?.(envelope);
					break;
				}
				this._serverSeq = Math.max(this._serverSeq, envelope.serverSeq);
				this._onDidAction.fire(normalizeLegacyActionEnvelope(envelope));
				break;
			}
			case 'root/sessionAdded': {
				this._logService.trace(`[RemoteAgentHostProtocol] Notification: ${msg.method}`);
				this._onDidNotification.fire({ type: msg.method, ...msg.params, summary: this._withOlderHostDefaultChat(msg.params.summary.resource, msg.params.summary) });
				break;
			}
			case 'root/sessionRemoved':
			case 'root/sessionSummaryChanged':
			case 'root/progress':
			case 'auth/required': {
				if (msg.method === 'auth/required' && this._isWebPubSubRelay()
					&& isAhpRootChannel(msg.params.channel) && msg.params.reason === AuthRequiredReason.Expired
					&& msg.params.resource.resource === this._initialAuthenticationResource && !this._expiredRelayAuthentication) {
					const pendingTurns = this._subscriptionManager.getPendingActions().filter(p => p.action.type === ActionType.ChatTurnStarted).map(p => p.clientSeq);
					this._expiredRelayAuthentication = { transport: this._transport, resource: msg.params.resource.resource, pendingTurns: new Set(pendingTurns), unsentTurns: new Set() };
					this._markSubscriptionsAwaitingRestore([]);
				}
				this._logService.trace(`[RemoteAgentHostProtocol] Notification: ${msg.method}`);
				// The case narrows `msg.method` to a single literal; the matching params
				// shape is paired with that literal by the {@link ServerNotificationMap}
				// definition, so spreading is safe.
				// eslint-disable-next-line local/code-no-dangerous-type-assertions
				this._onDidNotification.fire({ type: msg.method, ...msg.params } as INotification);
				break;
			}
			case 'otlp/exportLogs':
				this._onDidReceiveOtlpLogs.fire(msg.params);
				break;
			case 'otlp/exportTraces':
			case 'otlp/exportMetrics':
				// Not recorded, yet
				break;
			default: {
				const rawChannel = msg.params && typeof msg.params === 'object'
					? (msg.params as { channel?: unknown }).channel
					: undefined;
				if (typeof rawChannel === 'string' && rawChannel.toLowerCase().startsWith('mcp:/')) {
					const { channel: _channel, ...rest } = msg.params as { channel: string;[k: string]: unknown };
					this._onMcpNotification.fire({ channel: rawChannel, method: msg.method, params: rest });
					break;
				}
				this._logService.trace(`[RemoteAgentHostProtocol] Unhandled method: ${msg.method}`);
				break;
			}
		}
	}

	private _handleFatalClose(error: ProtocolError, reason?: AgentHostTransportFailureReason): void {
		this._relayKeepAliveTimer.cancel();
		this._onDidFatalClose.fire(error);
		this._handleClose(error, reason);
	}

	private _handleClose(error: ProtocolError, reason?: AgentHostTransportFailureReason): void {
		this._closeTransportChannels(error);
		if (this._state.kind === AgentHostClientState.Closed) {
			return;
		}
		this._onDidConnectionDiagnostic.fire({ operationId: this._clientId, attemptId: this._diagnosticAttemptId, phase: 'connection.closed', outcome: 'info', timestamp: Date.now(), error: getConnectionDiagnosticError(error), detail: reason });
		// Stop the liveness timers so they don't keep ticking on a dead
		// connection (the client may outlive the close, waiting to be replaced).
		this._cancelLivenessTimers();
		if (this._state.kind === AgentHostClientState.Reconnecting) {
			const reconnect = this._state.reconnect;
			if (reconnect.timeoutHandle !== undefined) {
				clearTimeout(reconnect.timeoutHandle);
			}
			if (!reconnect.gate.isSettled) {
				reconnect.gate.error(error);
			}
			// Outbox is dropped when the reconnect state is discarded by the
			// transition below.
		}
		if (this._state.kind === AgentHostClientState.Connecting) {
			this._state.outbox.length = 0;
		}
		this._rejectPendingRequests(error);
		this._grantedImplicitReadUris.clear();
		this._implicitReadGrants.clear();
		this._publishedBundles.clearAndDisposeAll();
		this._resourceService.connectionClosed(this._resourceIdentity);
		this._transitionTo({ kind: AgentHostClientState.Closed, error });
		this._onDidClose.fire(reason);
	}

	private async _raceClose<T>(promise: Promise<T>, transport?: IProtocolTransport): Promise<T> {
		if (this._state.kind === AgentHostClientState.Closed) {
			return Promise.reject(this._state.error);
		}
		if (transport && (this._transport !== transport || (this._state.kind === AgentHostClientState.Reconnecting && !this._state.reconnect.transportConnected))) {
			throw transportLostError(this._address);
		}

		let closeListener = Disposable.None;
		const onClose = Event.map(this.onDidClose, () => { });
		const onTransportInvalidated = Event.map(Event.filter(this._onDidInvalidateTransport.event, invalidated => invalidated === transport), () => { });
		const closePromise = new Promise<never>((_resolve, reject) => {
			closeListener = Event.once(transport ? Event.any(onClose, onTransportInvalidated) : onClose)(
				() => reject(this._state.kind === AgentHostClientState.Closed ? this._state.error : transport ? transportLostError(this._address) : connectionClosedError(this._address)),
			);
		});

		try {
			return await Promise.race([promise, closePromise]);
		} finally {
			closeListener.dispose();
		}
	}

	/**
	 * Handles reverse RPC requests from the server (e.g. resourceList,
	 * resourceRead). Thin wire adapter — dispatches each frame to
	 * {@link IAgentHostResourceService} (which owns gating, virtual reads,
	 * and the user-prompt flow) and translates results / errors back into
	 * JSON-RPC frames.
	 */
	private _handleReverseRequest(id: number, method: string, params: unknown): void {
		// Capture the transport at request-entry so async handlers (permission
		// checks, file ops) reply on the same transport the request arrived on.
		// Without this, a soft reconnect mid-handler would route the response
		// onto a new transport with a stale id — stray response at best, id
		// collision with a new server-issued reverse RPC at worst.
		const transport = this._transport;
		if (method === 'ping') {
			transport.send({ jsonrpc: '2.0', id, result: null });
			return;
		}
		this._pendingReverseRequests.set(transport, (this._pendingReverseRequests.get(transport) ?? 0) + 1);
		const sendResponse = (response: JsonRpcResponse) => {
			try {
				transport.send(response);
			} finally {
				const pending = this._pendingReverseRequests.get(transport);
				if (pending === 1) {
					this._pendingReverseRequests.delete(transport);
					// The peer now waits on bytes that still drain plus its own
					// post-response work, and a close timer armed before this
					// request arrived could fire moments from now. Grant a full
					// window from this point instead. Guarded on the transport
					// still being current so a late response cannot extend the
					// life of timers that belong to a replacement transport.
					if (transport === this._transport) {
						this._resetLivenessTimers();
					}
				} else if (pending !== undefined) {
					this._pendingReverseRequests.set(transport, pending - 1);
				}
			}
		};
		const sendResult = (result: unknown) => {
			sendResponse({ jsonrpc: '2.0', id, result });
		};
		const sendError = (err: unknown) => {
			if (err instanceof AgentHostResourcePermissionError) {
				sendResponse({
					jsonrpc: '2.0',
					id,
					error: {
						code: AhpErrorCodes.PermissionDenied,
						message: err.message,
						data: err.request ? { request: err.request } : undefined,
					},
				});
				return;
			}
			const fsCode = toFileSystemProviderErrorCode(err instanceof Error ? err : undefined);
			let code = -32000;
			switch (fsCode) {
				case FileSystemProviderErrorCode.FileNotFound: code = AhpErrorCodes.NotFound; break;
				case FileSystemProviderErrorCode.NoPermissions: code = AhpErrorCodes.PermissionDenied; break;
				case FileSystemProviderErrorCode.FileExists: code = AhpErrorCodes.AlreadyExists; break;
			}
			sendResponse({ jsonrpc: '2.0', id, error: { code, message: err instanceof Error ? err.message : String(err) } });
		};

		const p = (params ?? {}) as Record<string, unknown>;
		const identity = this._resourceIdentity;
		void (async () => {
			try {
				switch (method) {
					case LoadClientCertificatesExtensionMethod: {
						const certificates = this._clientCertificates?.isEnabled() ? await this._clientCertificates.loadCertificates() : [];
						sendResult({ certificates: [...certificates] } satisfies IAgentHostExtensionServerCommandMap[typeof LoadClientCertificatesExtensionMethod]['result']);
						return;
					}
					case ResolveClientProxyExtensionMethod: {
						if (!this._clientProxy?.isEnabled()) {
							throw new Error('This client does not resolve proxies for this agent host');
						}
						const { url } = resolveClientProxyParamsValidator.validateOrThrow(params);
						sendResult({ proxy: await this._clientProxy.resolveProxy(url) } satisfies IAgentHostExtensionServerCommandMap[typeof ResolveClientProxyExtensionMethod]['result']);
						return;
					}
					case LookupClientProxyKerberosAuthorizationExtensionMethod: {
						if (!this._clientProxy?.isEnabled()) {
							throw new Error('This client does not provide Kerberos credentials for this agent host');
						}
						const { proxyUrl } = lookupClientProxyKerberosAuthorizationParamsValidator.validateOrThrow(params);
						if (!isHttpUrl(proxyUrl)) {
							throw new Error('Unsupported proxy URL');
						}
						let authorization: string | undefined;
						try {
							authorization = await this._clientProxy.lookupKerberosAuthorization(proxyUrl);
						} catch {
							throw new Error('Kerberos credential lookup failed');
						}
						sendResult({ authorization } satisfies IAgentHostExtensionServerCommandMap[typeof LookupClientProxyKerberosAuthorizationExtensionMethod]['result']);
						return;
					}
					case LookupClientProxyBasicAuthorizationExtensionMethod: {
						if (!this._clientProxy?.isEnabled()) {
							throw new Error('This client does not provide proxy credentials for this agent host');
						}
						const { proxyUrl, realm, attempt } = lookupClientProxyBasicAuthorizationParamsValidator.validateOrThrow(params);
						if (!isHttpUrl(proxyUrl)) {
							throw new Error('Unsupported proxy URL');
						}
						if (!Number.isSafeInteger(attempt) || attempt < 1) {
							throw new Error('Unsupported attempt');
						}
						let credentials: Credentials | undefined;
						try {
							credentials = await this._clientProxy.lookupBasicAuthorization(proxyUrl, realm, attempt);
						} catch {
							throw new Error('Proxy credential lookup failed');
						}
						sendResult((credentials ? { username: credentials.username, password: credentials.password } : {}) satisfies IAgentHostExtensionServerCommandMap[typeof LookupClientProxyBasicAuthorizationExtensionMethod]['result']);
						return;
					}
					case DescribeClientForwardingExtensionMethod: {
						if (!this._clientForwarding?.isEnabled()) {
							throw new Error('This client does not forward its agents to this agent host');
						}
						sendResult(await this._clientForwarding.describe() satisfies IAgentHostExtensionServerCommandMap[typeof DescribeClientForwardingExtensionMethod]['result']);
						return;
					}
					case OpenClientForwardingExtensionMethod: {
						if (!this._clientForwarding?.isEnabled()) {
							throw new Error('This client does not forward its agents to this agent host');
						}
						const { connection: id, socket } = openClientForwardingParamsValidator.validateOrThrow(params);
						if (this._forwardedConnections.has(id)) {
							throw new Error('The connection is already open');
						}
						const generation = this._forwardingGeneration;
						const connection = await this._clientForwarding.open(socket);
						// The host's side of the connection ends with the transport, which may close before it is replaced.
						if (generation !== this._forwardingGeneration || transport !== this._transport || this._store.isDisposed) {
							connection.dispose();
							throw new Error('The connection to the agent host was closed');
						}
						const store = new DisposableStore();
						store.add(connection);
						this._forwardedConnections.set(id, { connection, store });
						store.add(connection.onDidReceiveData(data => this._sendExtensionNotification(ClientForwardingDataNotification, { connection: id, data: encodeBase64(data) })));
						store.add(connection.onDidClose(() => {
							if (this._forwardedConnections.get(id)?.connection === connection) {
								this._forwardedConnections.delete(id);
								store.dispose();
								this._sendExtensionNotification(ClientForwardingCloseNotification, { connection: id });
							}
						}));
						sendResult({} satisfies IAgentHostExtensionServerCommandMap[typeof OpenClientForwardingExtensionMethod]['result']);
						return;
					}
					case ClientGitCredentialExtensionMethod: {
						if (!this._clientForwarding?.isEnabled()) {
							throw new Error('This client does not forward its Git credentials to this agent host');
						}
						const { operation, input } = clientGitCredentialParamsValidator.validateOrThrow(params);
						sendResult({ gitCredential: await this._clientForwarding.gitCredential(operation, input) } satisfies IAgentHostExtensionServerCommandMap[typeof ClientGitCredentialExtensionMethod]['result']);
						return;
					}
					case ClientGpgKeysExtensionMethod: {
						if (!this._clientForwarding?.isEnabled()) {
							throw new Error('This client does not forward its GPG agent to this agent host');
						}
						sendResult(await this._clientForwarding.gpgKeys() satisfies IAgentHostExtensionServerCommandMap[typeof ClientGpgKeysExtensionMethod]['result']);
						return;
					}
					case ClientGitConfigExtensionMethod: {
						if (!this._clientForwarding?.isEnabled()) {
							throw new Error('This client does not forward its Git configuration to this agent host');
						}
						sendResult(await this._clientForwarding.gitConfig() satisfies IAgentHostExtensionServerCommandMap[typeof ClientGitConfigExtensionMethod]['result']);
						return;
					}
					case ClientArtifactIntegrationExtensionMethod: {
						const server = this._servedArtifactIntegrations;
						if (!server || !isArtifactIntegrationRequest(params)) {
							throw new Error('This client is not serving artifact integrations');
						}
						sendResult(await server.request(params));
						return;
					}
					case RequestAgentHostMcpAuthenticationExtensionMethod: {
						const request = mcpAuthenticationRequestValidator.validateOrThrow(params);
						let authenticated = false;
						try {
							authenticated = await this._mcpAuthenticationHandler?.(request) ?? false;
						} catch (err) {
							this._logService.error('[AgentHostProtocolClient] Failed to silently authenticate MCP server', err);
						}
						sendResult({ authenticated } satisfies IAgentHostExtensionServerCommandMap[typeof RequestAgentHostMcpAuthenticationExtensionMethod]['result']);
						return;
					}
					case ListClientRecentFoldersExtensionMethod: {
						sendResult({ folders: this._listRecentFolders() } satisfies IAgentHostExtensionServerCommandMap[typeof ListClientRecentFoldersExtensionMethod]['result']);
						return;
					}
					case RequestAgentHostWorkspaceTrustExtensionMethod: {
						if (typeof p.workspace !== 'string') {
							throw new Error('Missing workspace');
						}
						const hostWorkspace = URI.parse(p.workspace, true);
						if (hostWorkspace.scheme !== Schemas.file || !hostWorkspace.path.startsWith('/')) {
							throw new Error('Workspace must be an absolute file URI');
						}
						const workspace = this.resourceUris.fromAgentHost(hostWorkspace);
						if (p.trustedParent !== undefined) {
							if (typeof p.trustedParent !== 'string') {
								throw new Error('Invalid trustedParent');
							}
							const hostParent = URI.parse(p.trustedParent, true);
							if (hostParent.scheme !== Schemas.file || !hostParent.path.startsWith('/')) {
								throw new Error('Trusted parent must be an absolute file URI');
							}
							if (!isWorktreeUnderRepository(hostWorkspace, hostParent)) {
								throw new Error('Workspace is not a managed worktree under the trusted parent');
							}
							const parent = this.resourceUris.fromAgentHost(hostParent);
							const parentTrust = await this._workspaceTrustManagementService.getUriTrustInfo(parent);
							if (parentTrust.trusted) {
								const workspaceTrust = await this._workspaceTrustManagementService.getUriTrustInfo(workspace);
								if (!workspaceTrust.trusted) {
									await this._workspaceTrustManagementService.setUrisTrust([workspace], true);
								}
								this._workspaceTrustForwarder.trackCandidate(workspace);
								if (this._state.kind === AgentHostClientState.Connected) {
									await this._workspaceTrustForwarder.update();
								}
								sendResult({ trusted: true } satisfies IAgentHostExtensionServerCommandMap[typeof RequestAgentHostWorkspaceTrustExtensionMethod]['result']);
								return;
							}
						}
						const trusted = await this._workspaceTrustRequestService.requestResourcesTrust({
							uri: workspace,
							message: localize('agentHost.trustWorkspaceMessage', "An agent session will be able to read files, run commands, and make changes in this folder."),
						});
						if (trusted === true) {
							this._workspaceTrustForwarder.trackCandidate(workspace);
							if (this._state.kind === AgentHostClientState.Connected) {
								await this._workspaceTrustForwarder.update();
							}
						}
						sendResult({ trusted: trusted === true } satisfies IAgentHostExtensionServerCommandMap[typeof RequestAgentHostWorkspaceTrustExtensionMethod]['result']);
						return;
					}
					case 'resourceList': {
						if (!p.uri) { throw new Error('Missing uri'); }
						const result = await this._resourceService.list(identity, URI.parse(p.uri as string));
						sendResult({ entries: result.entries });
						return;
					}
					case 'resourceRead': {
						if (!p.uri) { throw new Error('Missing uri'); }
						const result = await this._resourceService.read(identity, URI.parse(p.uri as string));
						sendResult({ data: encodeBase64(result.bytes), encoding: ContentEncoding.Base64 });
						return;
					}
					case 'resourceWrite': {
						if (!p.uri || p.data === undefined) { throw new Error('Missing uri or data'); }
						await this._resourceService.write(identity, p as unknown as Parameters<typeof this._resourceService.write>[1]);
						sendResult({});
						return;
					}
					case 'resourceDelete': {
						if (!p.uri) { throw new Error('Missing uri'); }
						await this._resourceService.del(identity, p as unknown as Parameters<typeof this._resourceService.del>[1]);
						sendResult({});
						return;
					}
					case 'resourceMove': {
						if (!p.source || !p.destination) { throw new Error('Missing source or destination'); }
						await this._resourceService.move(identity, p as unknown as Parameters<typeof this._resourceService.move>[1]);
						sendResult({});
						return;
					}
					case 'resourceCopy': {
						if (!p.source || !p.destination) { throw new Error('Missing source or destination'); }
						await this._resourceService.copy(identity, p as unknown as Parameters<typeof this._resourceService.copy>[1]);
						sendResult({});
						return;
					}
					case 'resourceResolve': {
						if (!p.uri) { throw new Error('Missing uri'); }
						const result = await this._resourceService.resolve(identity, p as unknown as Parameters<typeof this._resourceService.resolve>[1]);
						sendResult(result);
						return;
					}
					case 'resourceMkdir': {
						if (!p.uri) { throw new Error('Missing uri'); }
						await this._resourceService.mkdir(identity, p as unknown as Parameters<typeof this._resourceService.mkdir>[1]);
						sendResult({});
						return;
					}
					case 'resourceRequest': {
						try {
							await this._resourceService.request(identity, p as unknown as ResourceRequestParams);
							sendResult({});
						} catch (err) {
							if (err instanceof CancellationError) {
								throw new AgentHostResourcePermissionError(undefined);
							}
							throw err;
						}
						return;
					}
					default:
						this._logService.warn(`[RemoteAgentHostProtocol] Unhandled reverse request: ${method}`);
						throw new Error(`Unknown method: ${method}`);
				}
			} catch (err) {
				sendError(err);
			}
		})();
	}

	/** Send a typed JSON-RPC notification for a protocol-defined method. */
	private _sendNotification<M extends keyof ClientNotificationMap>(method: M, params: ClientNotificationMap[M]['params'], sendDuringSetup = false): void {
		this._sendNotificationMessage(method, params, sendDuringSetup);
	}

	private _sendExtensionNotification<M extends keyof IRemoteAgentHostExtensionNotificationMap>(method: M, params: IRemoteAgentHostExtensionNotificationMap[M]['params'], sendDuringReconnect = false): void {
		this._sendNotificationMessage(method, params, sendDuringReconnect);
	}

	private _sendNotificationMessage(method: string, params: unknown, sendDuringSetup = false): void {
		if (this._state.kind === AgentHostClientState.Closed || this._state.kind === AgentHostClientState.Incompatible) {
			return;
		}
		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		const message = { jsonrpc: '2.0' as const, method, params } as ProtocolMessage;
		if (isClientTransport(this._transport) && this._state.kind === AgentHostClientState.Connecting && !sendDuringSetup) {
			this._retainBundles(this._messageCustomizations(message), this._outboxBundles);
			this._state.outbox.push(message);
			return;
		}
		if (this._state.kind === AgentHostClientState.Reconnecting && !sendDuringSetup) {
			// Queue for the new transport — drained by {@link _drainAfterReconnect}
			// once the soft-reconnect handshake completes. The outbox persists
			// across failed attempts so a message rides through retry cycles
			// rather than being silently dropped.
			this._retainBundles(this._messageCustomizations(message), this._outboxBundles);
			this._state.reconnect.outbox.push(message);
			return;
		}
		this._sendMessage(message);
	}

	private _sendMessage(message: ProtocolMessage, bypassSubscribeQueue = false): void {
		const customizations = this._messageCustomizations(message);
		if (isJsonRpcNotification(message) && countsAgainstWindow(message.method)) {
			const pending = this._pendingChannelSubscriptions.get(message.params.channel);
			if (pending?.windowed && !bypassSubscribeQueue) {
				const bytes = JSON.stringify(message).length * 2;
				if (pending.messages.length >= 1024 || pending.bufferedBytes + bytes > agentHostStateChannelPolicy.maximumBufferedBytes) {
					const error = new AgentHostChannelError(AgentHostChannelErrorCode.BacklogLimitExceeded, 'Pending channel send queue capacity exceeded');
					reportAgentHostChannelFailure(this._logService, this._telemetryService, 'client', message.params.channel, error, true);
					this._transport.dispose();
					return;
				}
				if (customizations?.length) {
					this._retainBundles(customizations, pending.bundles ??= new DisposableMap<string>());
				}
				pending.messages.push({ message, bytes });
				pending.bufferedBytes += bytes;
				return;
			}
			const window = this._windowedChannels.get(message.params.channel);
			// TCP streams send their own data; only state windows carry client notifications.
			if (window instanceof AgentHostChannelSubscription) {
				if (!customizations?.length) {
					window.send(message);
					return;
				}
				// Channel credit can delay delivery beyond the subscription reply.
				const sending = new DisposableMap<string>();
				this._retainBundles(customizations, sending);
				void window.send(message).then(() => {
					this._retainBundles(customizations, this._publishedBundles);
				}, () => {
					// The channel reports send failures. Only a reconnect may replay the action.
					if (this._state.kind === AgentHostClientState.Reconnecting) {
						this._retainBundles(customizations, this._outboxBundles);
					}
				}).finally(() => sending.dispose());
				return;
			}
		}
		this._transport.send(message);
		this._retainBundles(customizations, this._publishedBundles);
	}

	async openTcpConnection(target: { host: string; port: number }): Promise<IAgentHostTcpConnection> {
		if (this._isWebPubSubRelay()) {
			throw new Error('TCP windowed delivery is unavailable on Web PubSub and Mission Control transports');
		}
		const initialized = this._initializeResult.get();
		if (!initialized?.tcpConnections || this._state.kind !== AgentHostClientState.Connected) {
			throw new Error('Agent host does not support TCP connections on this transport');
		}
		return this._openTcpConnection(target);
	}

	async acquireGitHubEnvironmentServer(token: CancellationToken): Promise<IGitHubEnvironmentServer> {
		// Losing the connection also ends the wait for the host's decision.
		const access = await raceCancellationError(this._sendExtensionRequest(RequestGitHubEnvironmentServerExtensionMethod, {}), token);
		const transport = this._transport;
		return {
			connectionToken: vObj({ connectionToken: vString() }).validateOrThrow(access).connectionToken,
			openStream: async () => {
				if (this._transport !== transport || this._state.kind !== AgentHostClientState.Connected) {
					throw transportLostError(this._address);
				}
				// The command needs a destination, but the host replaces it with its own server.
				return this._openTcpConnection({ host: 'localhost', port: 1 });
			},
		};
	}

	private async _openTcpConnection(target: { host: string; port: number }): Promise<IAgentHostTcpConnection> {
		const reservation = this._tcpBudget.reserveConnection();
		const transport = this._transport;
		const scheduler = this._channelScheduler.value ??= new AgentHostChannelScheduler(transport, error => reportAgentHostChannelFailure(this._logService, this._telemetryService, 'client', undefined, error, true));
		const channel = `ahp-tcp:/${generateUuid()}`;
		let stream: AgentHostTcpConnection | undefined;
		try {
			await this._dispatchRequest('createTcpConnection', { channel, ...target }, { timeoutMs: 30_000, bypassReconnectGate: true });
			if (this._transport !== transport || this._state.kind !== AgentHostClientState.Connected) {
				throw new Error('Agent host disconnected while opening TCP');
			}
			await this._subscribeWindowedChannel(channel, getAgentHostTcpReceiveLimits(transport), flowControl => {
				if (this._transport !== transport || this._state.kind !== AgentHostClientState.Connected) {
					throw new Error('Invalid TCP subscription response');
				}
				stream = new AgentHostTcpConnection(channel, flowControl, false, transport, scheduler, (error, notifiedPeer) => {
					reservation.dispose();
					this._windowedChannels.deleteAndLeak(channel);
					if (notifiedPeer) {
						reportAgentHostChannelFailure(this._logService, this._telemetryService, 'client', channel, error, false);
					}
				}, this._tcpBudget);
				this._windowedChannels.set(channel, stream);
			}, { timeoutMs: 30_000, bypassReconnectGate: true });
			if (!stream) {
				throw new Error('TCP subscription was not activated');
			}
			const readyStream = stream;
			const deadline = setTimeout(() => readyStream.fail(new Error('TCP snapshot timed out')), 30_000);
			try {
				await readyStream.ready;
			} finally {
				clearTimeout(deadline);
			}
			return readyStream;
		} catch (error) {
			reservation.dispose();
			stream?.dispose();
			if (!stream && this._transport === transport && this._state.kind === AgentHostClientState.Connected) {
				scheduler.sendControl({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
			}
			throw error;
		}
	}

	async createModelResponse(params: IAgentModelResponseParams, token: CancellationToken, onDidChange?: (state: ModelResponseState) => void): Promise<ModelResponseState> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// Sent only on a live transport: requests held across a reconnect would reach the host after an `unsubscribe`
		// queued meanwhile, and a model response never survives its connection anyway.
		if (this._state.kind !== AgentHostClientState.Connected) {
			throw new Error('Agent host is not connected');
		}
		const channel = `${AHP_MODEL_RESPONSE_SCHEME}:/${generateUuid()}`;
		// A model response never survives its transport, so both waits end when it does, without waiting for a reconnect.
		const transport = this._transport;
		// The host admits a subscribe that follows `x-createModelResponse` in order, so it's sent without waiting.
		const created = this._sendRequest(CREATE_MODEL_RESPONSE_METHOD, { ...params, channel });
		const reference = this._subscriptionManager.getSubscription(StateComponents.ModelResponse, URI.parse(channel), 'AgentHostProtocolClient.createModelResponse');
		const store = new DisposableStore();
		try {
			const subscription = reference.object as IAgentSubscription<ModelResponseState>;
			const completed = new Promise<ModelResponseState>((resolve, reject) => {
				const check = () => {
					const value = subscription.value;
					if (value instanceof Error) {
						reject(value);
					} else if (value) {
						onDidChange?.(value);
						if (value.lifecycle.status !== ModelResponseLifecycleStatus.Running) {
							resolve(value);
						}
					}
				};
				store.add(subscription.onDidChange(check));
				if (subscription.onDidError) {
					store.add(subscription.onDidError(reject));
				}
				check();
			});
			// A refused call also fails its subscription; report the refusal.
			completed.catch(() => { });
			await raceCancellationError(this._raceClose(created, transport), token);
			return await raceCancellationError(this._raceClose(completed, transport), token);
		} finally {
			store.dispose();
			// Unsubscribing cancels a response that is still running, and releases a finished one.
			reference.dispose();
		}
	}

	private _closeTransportChannels(error = connectionClosedError(this._address)): void {
		// Optimistic actions lost with this transport are replayed by _drainAfterReconnect.
		for (const pending of this._pendingChannelSubscriptions.values()) {
			if (pending.bundles) {
				for (const { message } of pending.messages) {
					this._retainBundles(this._messageCustomizations(message), this._outboxBundles);
				}
				pending.bundles.dispose();
				pending.bundles = undefined;
			}
			pending.messages.length = 0;
			pending.bufferedBytes = 0;
		}
		for (const channel of this._windowedChannels.values()) {
			channel.fail(channel instanceof AgentHostTcpConnection ? new Error('Agent host transport disconnected') : error, false);
		}
		this._windowedChannels.clearAndDisposeAll();
		this._channelScheduler.clear();
	}

	/** Send a typed JSON-RPC request for a protocol-defined method. */
	private _sendRequest<M extends keyof CommandMap>(method: M, params: CommandMap[M]['params']): Promise<CommandMap[M]['result']> {
		return this._dispatchRequest<CommandMap[M]['result']>(method, params);
	}

	/** Send a JSON-RPC request for a VS Code extension method (not in the protocol spec). */
	private _sendExtensionRequest<M extends keyof IAgentHostExtensionCommandMap>(method: M, params?: IAgentHostExtensionCommandMap[M]['params']): Promise<IAgentHostExtensionCommandMap[M]['result']> {
		return this._dispatchRequest<IAgentHostExtensionCommandMap[M]['result']>(method, params);
	}

	/** Sends a host-specific extension request; its consumer must validate the response. */
	sendHostExtensionRequest(method: `extensions/${string}` | `x-${string}`, params: unknown): Promise<unknown> {
		return this._dispatchRequest(method, params);
	}

	private _updateTelemetryLevel(): void {
		this._dispatchRootConfig({ [AgentHostTelemetryLevelConfigKey]: telemetryLevelToAgentHostConfigValue(this._effectiveTelemetryLevel()) });
	}

	private _effectiveTelemetryLevel(): TelemetryLevel {
		return Math.min(getTelemetryLevel(this._configurationService), this._telemetryService.telemetryLevel);
	}

	/** Merge a patch into the agent host's root configuration. */
	private _dispatchRootConfig(config: Record<string, unknown>): void {
		if (this._isWebPubSubRelay()) {
			return;
		}
		this.dispatchAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config,
		}, this._clientId, 0, this._canSendHandshakeConfig);
	}

	private _updateDisableRepoInfoTelemetry(): void {
		const disabled = this._configurationService.getValue<boolean>(DISABLE_REPO_INFO_TELEMETRY_SETTING_ID) === true;
		this._dispatchRootConfig({ [AgentHostDisableRepoInfoTelemetryConfigKey]: disabled });
	}

	private _updateTerminalAutoApproveEnabled(): void {
		// Preserve workspace opt-outs; the globally shared permission rules do not override this toggle.
		const enabled = this._configurationService.getValue<boolean>(TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID) !== false;
		this._dispatchRootConfig({ [AgentHostTerminalAutoApproveEnabledConfigKey]: enabled });
	}

	private _updateManagedSettingsPermissions(sendDuringReconnect = false): void {
		if (this._isWebPubSubRelay()) {
			return;
		}
		const permissions = this._resourceIdentity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY
			? resolveManagedSettingsPermissions(this._configurationService, this._logService)
			: {};
		this._sendExtensionNotification('setClientManagedSettingsPermissions', { permissions }, sendDuringReconnect);
	}

	/**
	 * Common path for outgoing JSON-RPC requests: queue pre-initialize traffic,
	 * gate on any in-flight reconnect (unless explicitly bypassed for the
	 * `reconnect` RPC itself), assign an id, register the pending deferred, and
	 * write to the wire.
	 *
	 * The reconnect-gate bypass exists because the `reconnect` request is sent
	 * from inside `_attemptReconnect` while the gate is engaged, so it can't
	 * wait on its own resolution.
	 */
	private async _dispatchRequest<TResult>(
		method: string,
		params: unknown,
		options: { readonly bypassInitializeQueue?: boolean; readonly allowIncompatibleUpgrade?: boolean; readonly bypassReconnectGate?: boolean; readonly timeoutMs?: number; readonly acceptResult?: (result: unknown) => void; readonly token?: CancellationToken; readonly modelSource?: IAgentHostModelSourceRegistration; readonly customizations?: readonly ClientPluginCustomization[] } = {},
	): Promise<TResult> {
		if (options.token?.isCancellationRequested) {
			throw new CancellationError();
		}
		if (this._state.kind === AgentHostClientState.Closed) {
			throw this._state.error;
		}
		if (this._state.kind === AgentHostClientState.Incompatible) {
			if (!options.allowIncompatibleUpgrade) {
				throw this._state.error;
			}
			const { request, result } = this._createRequest<TResult>(method, params, options.timeoutMs, options.acceptResult);
			this._transport.send(request);
			return result;
		}
		if (!options.bypassInitializeQueue && isClientTransport(this._transport) && this._state.kind === AgentHostClientState.Connecting) {
			if (method === 'authenticate') {
				const ready = Event.toPromise(Event.filter(this.onDidChangeConnectionState, state => state !== AgentHostClientState.Connecting));
				try {
					await raceCancellationError(ready, options.token ?? CancellationToken.None);
				} finally {
					ready.cancel();
				}
				return this._dispatchRequest<TResult>(method, params, options);
			}
			const { request, result } = this._createRequest<TResult>(method, params, options.timeoutMs, options.acceptResult);
			this._retainBundles(options.customizations, this._outboxBundles);
			this._state.outbox.push(request as ProtocolMessage);
			return result;
		}
		// Ride through any number of reconnect cycles until the client is
		// either Connected (proceed) or Closed (throw). A transient failed
		// attempt does NOT surface to the caller — the request stays gated
		// until the connection eventually resumes, matching how the
		// notification outbox rides across retries. A subsequent transport
		// drop that bounces us back into Reconnecting after the gate already
		// resolved is also handled here: the loop re-checks state on each
		// iteration so we never send on a dead/reconnecting transport.
		while (!options.bypassReconnectGate && this._state.kind === AgentHostClientState.Reconnecting) {
			const current = this._state as ClientState;
			if (current.kind !== AgentHostClientState.Reconnecting) {
				break;
			}
			try {
				await raceCancellationError(current.reconnect.gate.p, options.token ?? CancellationToken.None);
			} catch (error) {
				if (options.token?.isCancellationRequested) {
					throw error;
				}
				// Transient attempt failure — swallow and re-check state on the
				// next loop iteration. If we transitioned to Closed the check
				// after the loop surfaces the error; if we're still Reconnecting
				// with a fresh gate we'll await that one.
			}
		}
		const current = this._state as ClientState;
		if (current.kind === AgentHostClientState.Closed || current.kind === AgentHostClientState.Incompatible) {
			throw current.error;
		}

		if (method === 'authenticate') {
			const transport = this._transport;
			const handshake = this._authenticationHandshake;
			const encryption = this._encryptAuthentication(params as CommandMap['authenticate']['params'], options.modelSource);
			if (encryption instanceof Promise) {
				const encrypted = await this._raceClose(raceCancellationError(encryption, options.token ?? CancellationToken.None), transport);
				if (transport !== this._transport || handshake !== this._authenticationHandshake || current !== this._state
					|| (current.kind === AgentHostClientState.Reconnecting && !current.reconnect.transportConnected)) {
					if (options.bypassReconnectGate) {
						throw transportLostError(this._address);
					}
					return this._dispatchRequest<TResult>(method, params, options);
				}
				params = encrypted;
			} else {
				params = encryption;
			}
		}

		if (options.token?.isCancellationRequested) {
			throw new CancellationError();
		}
		const { request, result } = this._createRequest<TResult>(method, params, options.timeoutMs, options.acceptResult);
		if (method === 'initialize') {
			this._logService.info(`[RemoteAgentHostProtocol] Sending initialize: address=${this._address} clientId=${this._clientId} requestId=${request.id}`);
		}
		if (this._firstSessionRequestPending && current.kind === AgentHostClientState.Connected && (method === 'createSession' || method === 'listSessions' || method === 'subscribe')) {
			this._firstSessionRequestPending = false;
			const fields: { readonly channel?: unknown } | undefined = typeof params === 'object' && params !== null ? params : undefined;
			const channel = typeof fields?.channel === 'string' ? fields.channel : undefined;
			const subscriptionKind = method === 'subscribe' ? this._subscriptionManager.getActiveSubscriptions().find(subscription => subscription.resource.toString() === channel)?.kind : undefined;
			const requestKind = method !== 'subscribe' ? method
				: channel !== undefined && isAhpRootChannel(channel) ? 'subscribeRoot'
					: subscriptionKind === StateComponents.Session ? 'subscribeSession'
						: subscriptionKind === StateComponents.Chat || (channel !== undefined && isAhpChatChannel(channel)) ? 'subscribeChat' : 'subscribeOther';
			const attemptId = this._diagnosticAttemptId;
			const connectionOperation = this._connectionOperation;
			return traceConnectionOperation(event => this._onDidConnectionDiagnostic.fire({ ...event, attemptId, connectionOperation, requestKind }), 'protocol.firstSessionRequest', async () => {
				this._transport.send(request);
				this._retainBundles(options.customizations, this._publishedBundles);
				return result;
			});
		}
		this._transport.send(request);
		this._retainBundles(options.customizations, this._publishedBundles);
		return result;
	}

	private _createRequest<TResult>(method: string, params: unknown, timeoutMs?: number, acceptResult?: (result: unknown) => void): { request: JsonRpcRequest; result: Promise<TResult> } {
		const id = this._nextRequestId++;
		const deferred = new DeferredPromise<unknown>();
		this._pendingRequests.set(id, { deferred, acceptResult, suppressNotFoundWarning: isFileResourceRead(method, params), sentAt: Date.now() });
		if (timeoutMs !== undefined) {
			const deadline = disposableTimeout(() => {
				if (this._pendingRequests.get(id)?.deferred === deferred) {
					this._pendingRequests.delete(id);
					deferred.error(new ClientProtocolError(JSON_RPC_INTERNAL_ERROR, `${method} response timed out`));
				}
			}, timeoutMs, this._store);
			void deferred.p.then(() => deadline.dispose(), () => deadline.dispose());
		}
		return {
			request: { jsonrpc: '2.0', id, method, params },
			result: deferred.p as Promise<TResult>,
		};
	}

	private _shouldLogFailedRequest(request: IPendingRequest, error: JsonRpcErrorResponse['error']): boolean {
		if (error.code === AhpErrorCodes.NotFound && request.suppressNotFoundWarning) {
			return false;
		}
		return true;
	}

	private _toError(error: JsonRpcErrorResponse['error']): Error {
		if (error.code === JSON_RPC_INTERNAL_ERROR && isPolicyResolutionErrorData(error.data)) {
			return new AgentPolicyError(error.message);
		}
		return new ProtocolError(error.code, error.message, error.data);
	}

	private _rejectPendingRequests(error: ProtocolError): void {
		for (const pending of this._pendingRequests.values()) {
			pending.deferred.error(error);
		}
		this._pendingRequests.clear();
	}

	private _recordInboundTraffic(): void {
		this._liveness.recordInboundTraffic();
	}

	private _startRelayKeepAlive(meta: Record<string, unknown> | undefined): void {
		if (this._isSuspended) {
			return;
		}
		this._relayKeepAliveTimer.cancel();
		const window = readRelayKeepAliveTimeout({ _meta: meta });
		if (!this._isWebPubSubRelay()
			|| window === undefined) {
			return;
		}
		this._relayKeepAliveTimer.cancelAndSet(() => {
			if (this._state.kind !== AgentHostClientState.Connected || this._relayKeepAlivePending) {
				return;
			}
			const operation = this._dispatchRequest<CommandMap['ping']['result']>('ping', { channel: ROOT_STATE_URI }, { timeoutMs: 10_000 });
			this._relayKeepAlivePending = operation;
			void operation.catch(error => {
				this._logService.warn('[AgentHostProtocolClient] Relay keep-alive failed', error);
			}).finally(() => {
				if (this._relayKeepAlivePending === operation) {
					this._relayKeepAlivePending = undefined;
				}
			});
		}, Math.max(1, Math.min(60_000, Math.floor(window / 3))));
	}

	private _resetLivenessTimers(): void {
		this._liveness.reset();
	}

	private _isWebPubSubRelay(): boolean {
		return this._transport.clientConnectionKind === AgentHostClientConnectionKind.WebPubSub
			|| this._transport.clientConnectionKind === AgentHostClientConnectionKind.MissionControl;
	}

	private _cancelLivenessTimers(): void {
		this._liveness.stop();
	}

	private _canCheckLiveness(): boolean {
		return !this._isSuspended && this._state.kind !== AgentHostClientState.Incompatible
			&& this._state.kind !== AgentHostClientState.Closed
			&& (this._state.kind !== AgentHostClientState.Reconnecting || this._state.reconnect.transportConnected);
	}

	private _onPingTimer(): void {
		if (!this._canCheckLiveness()) {
			return;
		}
		// Fire-and-forget. The reply (or any other inbound message that
		// happens to arrive first) will reset both timers; if nothing
		// arrives, {@link _onCloseTimer} fires. During the initial handshake
		// the ping goes straight to the wire rather than the pre-initialize
		// outbox, since it exists to probe the transport.
		void this._dispatchRequest<CommandMap['ping']['result']>('ping', { channel: ROOT_STATE_URI }, { bypassReconnectGate: true, bypassInitializeQueue: true }).catch(() => undefined);
	}

	private _onLivenessTimeout(silence: number): void {
		this._logService.info(
			`[RemoteAgentHostProtocol] Liveness: no data from ${this._address} for ${silence}ms; forcing close to trigger reconnect.`,
		);
		// Tear down the dead transport so it can't keep delivering messages
		// to a Reconnecting/Closed client (and, on the non-factory path,
		// so we don't leak a half-open socket waiting for client disposal).
		// WebSocketClientTransport.dispose() disposes its emitters
		// synchronously before the native close event arrives, so this
		// won't re-enter {@link _handleTransportClose}.
		this._diagnostic('watchdog.timeout', `sinceLastDataMs=${silence}`);
		this._transportListeners.clear();
		if (this._transportFactory) {
			// In factory mode, route directly through the soft-reconnect path.
			this._rejectPendingRequests(connectionTimeoutError(this._address, silence));
			this._handleTransportClose('watchdog');
			return;
		}
		this._handleClose(connectionTimeoutError(this._address, silence));
	}

	/**
	 * Get the next client sequence number for optimistic dispatch.
	 */
	nextClientSeq(): number {
		return this._nextClientSeq++;
	}
}
