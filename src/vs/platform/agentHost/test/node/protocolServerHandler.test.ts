/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AgentChatMoveRefusal, AgentChatMoveRefusedError, ChatMoveConfigKey, type AgentChatMoveDestination } from '../../common/agentHostChatMove.js';
import { ChatMoveDestinationKind } from '../../common/state/protocol/channels-chat/commands.js';
import assert from 'assert';
import type { ProxyAgentParams } from '@vscode/proxy-agent';
import { rootCertificates } from 'tls';
import { AgentHostProxyResolver } from '../../node/agentHostProxyResolver.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { LoadClientCertificatesExtensionMethod } from '../../common/clientCertificatesProtocol.js';
import { ClientProxyChangedExtensionMethod, LookupClientProxyBasicAuthorizationExtensionMethod, LookupClientProxyKerberosAuthorizationExtensionMethod, ResolveClientProxyExtensionMethod } from '../../common/clientProxyProtocol.js';
import { AgentHostClientProxyCapabilityMetaKey } from '../../common/meta/agentHostClientProxyMeta.js';
import { withModelResponsesCapabilityMeta } from '../../common/meta/agentModelResponsesMeta.js';
import sinon from 'sinon';
import { generateKeyPairSync, sign, type JsonWebKey } from 'crypto';
import { EventEmitter } from 'events';
import sodium from 'libsodium-wrappers';
import { lstat, mkdir, mkdtemp, opendir, readFile, readdir, rm, symlink, writeFile } from 'fs/promises';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { AgentHostWorktreeDiskUsageService } from '../../node/worktreeDiskUsage.js';
import { IAgentHostDatabase } from '../../node/agentHostDatabase.js';
import { dirname, join, parse } from '../../../../base/common/path.js';
import { NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { supportsAgentHostTiming } from '../../common/meta/agentHostTimingMeta.js';
import { withCreateChatWorkspaceMeta } from '../../common/meta/agentHostCreateChatWorkspaceMeta.js';
import { AgentHostCreateSessionImportMetaKey, serializeCreateSessionImport, splitCreateSessionImportChunks, StageCreateSessionImportChunkExtensionMethod, supportsAgentHostCreateSessionImport, withCreateSessionImportMeta, withStagedCreateSessionImportMeta } from '../../common/meta/agentHostCreateSessionImportMeta.js';
import { supportsAgentHostSessionImport } from '../../common/meta/agentHostSessionImportMeta.js';
import { supportsAgentHostAutomationHistory, supportsAgentHostAutomationHistoryDeletionState, supportsAgentHostAutomationHistoryReceipts, supportsAgentHostAutonomousAutomations } from '../../common/meta/agentHostAutomationsMeta.js';
import { readAgentHostAhpLogDirectory } from '../../common/meta/agentHostDebugLogsMeta.js';
import { readAgentHostAuthenticationEncryption } from '../../common/meta/agentHostAuthenticationEncryption.js';
import { supportsAgentHostSessionMove } from '../../common/meta/agentHostSessionMoveMeta.js';
import { readAgentHostBuild, readAgentHostUpgradeMethod } from '../../common/meta/agentHostUpgradeMeta.js';
import { readChatInputState, withChatInputState } from '../../common/meta/agentHostChatInputState.js';
import { readAgentSandboxCertificate, withAgentSandboxCertificate, type IAgentSandboxCertificateStatus } from '../../common/meta/agentSandboxCertificate.js';
import { readSessionInitiator, withSessionInitiator } from '../../common/meta/agentSessionInitiatorMeta.js';
import { readCodexSessionModel, withCodexSessionModel } from '../../common/meta/codexSessionModel.js';
import { type IAgentHostFirstResponseDiagnostic } from '../../common/otel/agentHostTiming.js';
import { DeferredPromise, raceCancellationError, raceTimeout, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { vBoolean, vNumber, vObj, vOptionalProp, vString } from '../../../../base/common/validation.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../log/common/log.js';
import { FileService } from '../../../files/common/fileService.js';
import { createFileSystemProviderError, FileSystemProviderErrorCode, FileType, IFileService } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { IProductService } from '../../../product/common/productService.js';
import { NullTelemetryService, TelemetryTrustedValue } from '../../../telemetry/common/telemetryUtils.js';
import { ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { CapturingTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { AgentModelSourceUnavailableError, AgentPolicyError, type IAgent, type IAgentCreateChatRequestOptions, type IAgentCreateChatWorkspace, type IAgentCreateSessionConfig, type IAgentExtensionInventory, type IAgentModelInfo, type IAgentResolveSessionConfigParams, type IAgentSessionConfigCompletionsParams, type IAgentSessionMetadata, type AuthenticateParams, type AuthenticateResult } from '../../common/agent.js';
import { type AutomationOperationPrecondition, type IAgentCreateChatInitialMessageContext, type IAgentHostManagedSettingsDiagnostics, type IAgentHostNetworkDiagnosticsInfo, type IAgentHostNetworkFetchResult, type IAgentService } from '../../common/agentService.js';
import type { IAgentHostConnectionChannelAction, IAgentHostConnectionChannelProvider } from '../../common/agentHostConnectionChannel.js';
import { DevContainerConnectExtensionMethod, DevContainerDisconnectExtensionMethod, DevContainerIsDockerAvailableExtensionMethod, DevContainerOutputNotification, ListAgentExtensionsExtensionMethod, ListClientRecentFoldersExtensionMethod, RemoveSessionArtifactExtensionMethod, DetachSessionsFromWorkspaceExtensionMethod, RequestAgentHostMcpAuthenticationExtensionMethod, RequestAgentHostWorkspaceTrustExtensionMethod, SetAgentExtensionEnabledExtensionMethod, StopBackgroundWorkExtensionMethod, AnswerShellAuthenticationExtensionMethod, RegisterGitHubEnvironmentExtensionMethod, UnregisterGitHubEnvironmentExtensionMethod, GitHubEnvironmentChangedNotification, ShareDevTunnelExtensionMethod, StopDevTunnelExtensionMethod, RequestDevTunnelSignInExtensionMethod, DevTunnelChangedNotification, supportsAgentHostArtifactRemoval, supportsAgentHostChatStateFile, supportsAgentHostDevContainerEnvironments, supportsAgentHostDevContainers, type IAgentHostMcpAuthenticationRequest, RegisterClientArtifactIntegrationsExtensionMethod, AskDecisionsExtensionMethod, supportsAgentHostDecisions, type IAgentHostExtensionInitializeResult } from '../../common/agentHostExtensionProtocol.js';
import { SessionArtifactType, type ISessionArtifact } from '../../common/sessionArtifacts.js';
import { supportsAgentHostCopilotExtensions } from '../../common/meta/agentHostCopilotExtensionsMeta.js';
import { supportsAgentHostSavedChat, supportsAgentHostSavedChatContinuation } from '../../common/meta/agentHostSavedChatMeta.js';
import { ChatSourceKind, CompletionsParams, CompletionsResult, ContentEncoding, CreateTerminalParams, ListSessionsResult, ResourceReadResult, ResolveSessionConfigResult, SessionConfigCompletionsResult, ResourceMkdirParams, ResourceMkdirResult, ResourceResolveParams, ResourceResolveResult, ResourceCopyParams, ResourceCopyResult, ResourceType } from '../../common/state/protocol/commands.js';
import type { IArtifactIntegrationAccess } from '../../../artifactIntegrations/common/artifactIntegration.js';
import type { IClientArtifactIntegrationRegistry, IClientArtifactIntegrations } from '../../common/clientArtifactIntegrations.js';
import { PathStyle, type AutomationCapabilities, type Implementation } from '../../common/state/protocol/common/commands.js';
import type { InvokeChangesetOperationParams } from '../../common/state/protocol/channels-changeset/commands.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from '../../common/state/protocol/channels-automation/commands.js';
import { ActionType, type ActionEnvelope, type ChatAction, type ClientAnnotationsAction, type ClientAutomationAction, type ClientAutomationRunAction, type ClientChangesetAction, type IRootConfigChangedAction, type ProgressParams, type ProtocolActionEnvelope, type SessionAction, type TerminalAction } from '../../common/state/sessionActions.js';
import { chatToolCallReady, chatToolCallStart, chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { rootReducer } from '../../common/state/sessionReducers.js';
import { AgentHostMultipleChatProvidersMetaKey } from '../../common/meta/agentHostMultipleChatProvidersMeta.js';
import { getAgentHostClientProtocolVersions } from '../../common/agentHostProtocolCompatibility.js';
import { AgentDecisionsUnavailableError, type IAgentDecisionsRequest, type IAgentDecisionsResult } from '../../common/agentDecisions.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { AuthenticateTargetKind, isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse, JSON_RPC_INTERNAL_ERROR, JsonRpcErrorCodes, ProtocolError, AhpErrorCodes, AHP_UNSUPPORTED_PROTOCOL_VERSION, AHP_SESSION_NOT_FOUND, AHP_AUTH_REQUIRED, type AhpNotification, type InitializeResult, type ProtocolMessage, type JsonRpcResponse, type ReconnectResult, type ResourceListResult, type ResourceWriteParams, type ResourceWriteResult, type IStateSnapshot, type SubscribeResult } from '../../common/state/sessionProtocol.js';
import { getModelSourceRegistrationDigest } from '../../common/agentHostCredentialSealing.js';
import { supportsAgentHostManagedWorktrees, supportsForceWorktreeCleanup } from '../../common/meta/agentHostWorktreeCleanupMeta.js';
import { ROOT_STATE_URI, AUTOMATION_CATALOG_URI, AGENT_UTILITY_MODEL_META_KEY, ChatInteractivity, ChatOriginKind, MessageKind, PendingMessageKind, ResponsePartKind, SessionStatus, ChangesetStatus, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, TurnState, buildChatUri, buildDefaultChatUri, buildSubagentChatUri, readSessionExternal, readSessionWorkspaceless, withSessionExternal, withSessionWorkspaceless, type AgentInfo, type ChangesetState, type ChatState, type Message, type RootState, type SessionState, type SessionSummary, type Snapshot, type Turn, MessageAttachmentKind } from '../../common/state/sessionState.js';
import { ChatInputResponseKind, ModelSourceStatus, SessionInputRequestKind, TerminalClaimKind, type AutomationEntry, type JsonPrimitive } from '../../common/state/protocol/state.js';
import type { ChatInputRequestWithPlanReview } from '../../common/agentHostPlanReview.js';
import type { SessionAddedParams, SessionSummaryChangedParams } from '../../common/state/protocol/notifications.js';
import { parseProtocolMessage, type IProtocolServer, type IProtocolTransport } from '../../common/state/sessionTransport.js';
import { agentHostStateReceiveLimits } from '../../common/agentHostChannel.js';
import { ProtocolServerHandler, type IProtocolServerConfig, type IProtocolServerDevTunnel, type IProtocolServerExtension, type IProtocolServerGitHubEnvironment } from '../../node/protocolServerHandler.js';
import { NullAgentHostClientForwardingService, type IAgentHostClientForwardingService, type IAgentHostForwardingClient } from '../../node/agentHostClientForwarding.js';
import { ClientForwardingCloseNotification, ClientForwardingDataNotification, OpenClientForwardingExtensionMethod } from '../../common/clientForwardingProtocol.js';
import { AgentHostClientForwardingCapabilityMetaKey } from '../../common/meta/agentHostClientForwardingMeta.js';
import { AgentHostClientAssignmentContextMetaKey, ClientAssignmentContextChangedNotification } from '../../common/meta/agentHostClientAssignmentContextMeta.js';
import { AgentHostSecondaryAssignmentContextMetaKey, SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, SecondaryAssignmentContextChangedNotification } from '../../common/meta/agentHostSecondaryAssignmentContextMeta.js';
import { AgentHostClientRecentFoldersCapabilityMetaKey } from '../../common/meta/agentHostClientRecentFoldersMeta.js';
import { getAgentHostGitHubEnvironmentStatus, type IAgentHostGitHubEnvironmentStatus } from '../../common/meta/agentHostGitHubEnvironmentMeta.js';
import { getAgentHostDevTunnelStatus, type IAgentHostDevTunnelStatus } from '../../common/meta/agentHostDevTunnelMeta.js';
import { MissionControlEnvironment } from '../../node/missionControl/missionControlEnvironment.js';
import { MissionControlAuthentication, MissionControlSealing, sealMissionControlCredential } from '../../node/missionControl/missionControlAuthentication.js';
import { MissionControlProjects } from '../../node/missionControl/missionControlProjects.js';
import { MissionControlCopilotExtension } from '../../node/missionControl/missionControlCopilotExtension.js';
import { missionControlSessionConfigAdapter } from '../../node/missionControl/missionControlSessionConfig.js';
import { toMissionControlSessionList } from '../../node/missionControl/missionControlSessionList.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import type { IAgentHostAuthenticationScope, IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import type { IMissionControlSocket } from '../../node/missionControl/missionControlProtocolServer.js';
import { CompositeProtocolServer } from '../../node/compositeProtocolServer.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostFileSystemProvider, agentHostUri, type IRemoteFilesystemConnection } from '../../common/agentHostFileSystemProvider.js';
import { agentsWindowAgentHostClientInfo, editorWindowAgentHostClientInfo, AgentHostClientType } from '../../common/agentHostClientInfo.js';
import type { IAgentHostClientConnectionEvent } from '../../node/agentHostTelemetryReporter.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind, type IAgentHostClientTelemetryContext, type IAgentHostSessionSubscribeTelemetryContext } from '../../common/agentHostTelemetry.js';
import { buildMcpServerLogsChannelTemplate } from '../../common/otlp/mcpServerLogsChannel.js';
import { iterateOtlpLogRecords, OtlpLogEmitter, type IOtlpLogRecord, type OtlpLogLevelName } from '../../common/otlp/otlpLogEmitter.js';
import { MessagePortProtocolServer } from '../../node/messagePortProtocolServer.js';
import { AGENT_HOST_CLIENT_CONNECTION_HISTORY_RETENTION, AgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { AgentHostTelemetryService } from '../../node/agentHostTelemetryService.js';
import { buildAnnotationsUri } from '../../common/annotationsUri.js';
import { buildFolderChangesetOwnerUri, buildSessionChangesetUri, buildTurnChangesetUri } from '../../common/changesetUri.js';
import { resolveBranchChangesetScopeForSource } from '../../node/agentHostBranchChangesetScope.js';
import { buildSessionDbUri } from '../../common/sessionDbUri.js';
import { buildPendingEditContentUri } from '../../common/pendingEditContentUri.js';
import { buildGitBlobUri } from '../../node/gitDiffContent.js';
import { MockDevContainerService } from '../common/mockDevContainerService.js';
import { CopilotBuiltinSkillResourceProvider } from '../../node/copilot/copilotBuiltinSkills.js';
import { McpAuthRequiredReason } from '../../common/state/protocol/channels-session/state.js';
import { AutomationTargetKind, type AutomationState } from '../../common/state/protocol/channels-automation/state.js';
import { AutomationRunOriginKind, AutomationRunStatus } from '../../common/state/protocol/channels-automation-run/state.js';
import { AgentHostChatUrisCapabilityMetaKey, AgentHostSessionUrisCapabilityMetaKey, supportsAgentHostSessionUris } from '../../common/meta/agentHostSessionUrisMeta.js';
import { platformSessionSchema } from '../../common/agentHostSchema.js';
import { AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY, automationRootConfigSchema } from '../../common/automationConfig.js';
import { AgentHostChatOwnershipService, IAgentHostChatOwnershipService, type IChatOwnerResolution } from '../../node/agentHostChatOwnershipService.js';
import { EmptyOwnershipDatabase, createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { createTestAgentService, getTestAgentServiceComposition, ProxyEnvironmentIsolatedAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { createNoopGitService, createSessionDataService } from '../common/sessionTestHelpers.js';
import { FileSystemResources } from '../../node/resourceProviders/fileSystemResources.js';
import { AddPluginMarketplaceExtensionMethod, BrowsePluginMarketplaceExtensionMethod, InstallPluginExtensionMethod, ListPluginInstallationsExtensionMethod, ListPluginMarketplacesExtensionMethod, RefreshPluginMarketplacesExtensionMethod, RemovePluginMarketplaceExtensionMethod, SetPluginEnabledExtensionMethod, SetSessionMcpServerEnabledMethod, UninstallPluginExtensionMethod, type IAgentHostCustomizationManagementService } from '../../common/agentHostCustomizationManagement.js';
import { supportsAgentHostPluginManagement, supportsAgentHostCatalogManagement, supportsSessionMcpEnablement } from '../../common/meta/agentHostCustomizationManagementMeta.js';
import { AddMcpServerConfigurationMethod, ApplyCustomizationInstallationMethod, ListCustomizationInstallationsMethod, PrepareCustomizationInstallationMethod, RecoverCustomizationInstallationsMethod, SearchCustomizationMarketplaceMethod, type IAgentHostCatalogManagementService } from '../../common/agentHostCatalogManagement.js';

// ---- Mock helpers -----------------------------------------------------------

class MockProtocolTransport implements IProtocolTransport {
	constructor(readonly transportKind = AgentHostTransportKind.Unknown, readonly clientId?: string, readonly passive?: boolean, readonly clientConnectionKind?: AgentHostClientConnectionKind) { }
	get relayClientId(): string | undefined { return this.clientId; }
	get relayPassive(): boolean | undefined { return this.passive; }
	relayAuthenticated: boolean | undefined;
	relayAuthenticationResource = 'https://api.github.com';
	get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
		return this.relayAuthenticated === undefined ? undefined : { authenticated: this.relayAuthenticated, resource: this.relayAuthenticationResource };
	}
	relayAuthenticate?: IProtocolTransport['relayAuthenticate'];
	relayCaptureAuthorization?: IProtocolTransport['relayCaptureAuthorization'];
	onDidRelayAuthenticationExpire?: IProtocolTransport['onDidRelayAuthenticationExpire'];

	isDisposed = false;
	respondToPings = true;
	private readonly _onMessage = new Emitter<ProtocolMessage>();
	readonly onMessage = this._onMessage.event;
	private readonly _onDidSend = new Emitter<ProtocolMessage>();
	readonly onDidSend = this._onDidSend.event;
	private readonly _onClose = new Emitter<void>();
	readonly onClose = this._onClose.event;

	readonly sent: ProtocolMessage[] = [];

	send(message: ProtocolMessage): void {
		this.sent.push(message);
		this._onDidSend.fire(message);
		if (this.respondToPings && isJsonRpcRequest(message) && message.method === 'ping') {
			this.simulateMessage({ jsonrpc: '2.0', id: message.id, result: null });
		}
	}

	simulateMessage(msg: ProtocolMessage): void {
		this._onMessage.fire(msg);
	}

	simulateClose(): void {
		this._onClose.fire();
	}

	dispose(): void {
		this.isDisposed = true;
		this._onMessage.dispose();
		this._onDidSend.dispose();
		this._onClose.dispose();
	}
}

class MockProtocolServer implements IProtocolServer {
	private readonly _onConnection = new Emitter<IProtocolTransport>();
	readonly onConnection = this._onConnection.event;
	readonly address = 'mock://test';

	simulateConnection(transport: IProtocolTransport): void {
		this._onConnection.fire(transport);
	}

	dispose(): void {
		this._onConnection.dispose();
	}
}

class CountingLogService extends NullLogService {
	errorCount = 0;
	readonly errors: string[] = [];
	readonly errorArgs: unknown[][] = [];
	readonly infos: string[] = [];

	override error(message: string | Error, ...args: unknown[]): void {
		this.errorCount++;
		this.errors.push(String(message));
		this.errorArgs.push(args);
	}

	override info(message: string, ..._args: unknown[]): void {
		this.infos.push(message);
	}
}

class FailingAgentHostFileSystemProvider extends AgentHostFileSystemProvider {
	override registerAuthority(_authority: string, _connection: IRemoteFilesystemConnection): never {
		throw new Error('registration failed');
	}
}

class FailingReconnectAgentHostFileSystemProvider extends AgentHostFileSystemProvider {
	private _registrationCount = 0;

	override registerAuthority(authority: string, connection: IRemoteFilesystemConnection) {
		this._registrationCount++;
		if (this._registrationCount === 2) {
			throw new Error('registration failed');
		}
		return super.registerAuthority(authority, connection);
	}
}

class TestTelemetryService extends CapturingTelemetryService {
	throwOnClientConnection = false;

	constructor() {
		super({
			sendErrorTelemetry: true,
			sessionId: 'session',
			machineId: 'machine',
			sqmId: 'sqm',
			devDeviceId: 'device',
			firstSessionDate: 'first-session',
		});
	}

	override publicLog2(eventName?: string, data?: unknown): void {
		if (this.throwOnClientConnection && eventName === 'agentHost.clientConnection') {
			throw new Error('client connection telemetry failed');
		}
		super.publicLog2(eventName, data);
	}
}

/** Resolves chat owners from the live registry, then from owners a test records for chats that are not registered. */
class TestHandlerChatOwnership extends AgentHostChatOwnershipService {
	constructor(stateManager: AgentHostStateManager, private readonly _coldOwners: ReadonlyMap<string, string>) {
		super(stateManager, new EmptyOwnershipDatabase());
	}

	override async resolveChatOwner(chat: string): Promise<IChatOwnerResolution | undefined> {
		const owner = this.getChatOwner(chat) ?? this._coldOwners.get(chat);
		return owner === undefined ? undefined : { owner, spawnedBy: undefined };
	}
}

class MockAgentService extends Disposable implements IAgentService {
	declare readonly _serviceBrand: undefined;
	sessionWorktreeCleanup?: IAgentService['sessionWorktreeCleanup'];
	prepareSessionWorktreeCleanup?: IAgentService['prepareSessionWorktreeCleanup'];
	listManagedWorktrees?: IAgentService['listManagedWorktrees'];
	cleanupManagedWorktree?: IAgentService['cleanupManagedWorktree'];
	dispatchModelSourceAction?: IAgentService['dispatchModelSourceAction'];
	private readonly _worktreeDiskUsage = this._register(new AgentHostWorktreeDiskUsageService(undefined, new class extends mock<IAgentHostDatabase>() { }(), new class extends mock<AgentHostStateManager>() { }()));

	measureWorktreeDiskUsage(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined> {
		return this._worktreeDiskUsage.measure(root, token, session);
	}
	readonly handledActions: (SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | IRootConfigChangedAction | ClientAutomationAction | ClientAutomationRunAction)[] = [];
	readonly handledClientTypes: (AgentHostClientType | undefined)[] = [];
	readonly handledClientContexts: (IAgentHostClientTelemetryContext | undefined)[] = [];
	readonly createTerminalClientTypes: (AgentHostClientType | undefined)[] = [];
	readonly browsedUris: URI[] = [];
	readonly browseErrors = new Map<string, Error>();
	readonly readErrors = new Map<string, Error>();
	readonly listedSessions: IAgentSessionMetadata[] = [];
	readonly createSessionConfigs: (IAgentCreateSessionConfig | undefined)[] = [];
	managedSettingsDiagnostics: readonly IAgentHostManagedSettingsDiagnostics[] = [];
	readonly getSessionStateFileCalls: { session: string; chat: string | undefined }[] = [];
	readonly removeSessionArtifactCalls: { session: string; artifactId: string }[] = [];
	/** Entries `removeSessionArtifact` removes, each for the first request only. */
	readonly removableArtifacts = new Map<string, ISessionArtifact>();
	readonly stopBackgroundWorkCalls: { chat: string; id: string }[] = [];
	readonly detachSessionsFromWorkspaceCalls: string[][] = [];
	readonly answerShellAuthenticationCalls: { chat: string; requestId: string; answer: string | undefined }[] = [];
	readonly askDecisionsCalls: IAgentDecisionsRequest[] = [];
	askDecisionsError: unknown;
	askDecisionsHangs = false;
	installSandboxCertificate: ((chat: string, scopeId: string) => Promise<void>) | undefined;
	rotateSandboxCertificate: ((chat: string, scopeId: string) => Promise<void>) | undefined;
	removeSandboxCertificate: ((chat: string, scopeId: string) => Promise<void>) | undefined;
	refreshSandboxCertificate: ((chat: string, scopeId: string) => Promise<void>) | undefined;
	readonly importedSessions: string[] = [];
	readonly deletedAutomations: { resource: string; deleteHistory: boolean; legacySessions: string[] | undefined; requestId?: string }[] = [];
	readonly acknowledgedAutomationDeletions: string[] = [];
	agentExtensionInventory: IAgentExtensionInventory = { mode: 'load_and_augment', extensions: [] };
	readonly listAgentExtensionsCalls: { session: string | undefined; chat: string | undefined }[] = [];
	readonly setAgentExtensionEnabledCalls: { extensionId: string; enabled: boolean; session: string | undefined; chat: string | undefined }[] = [];
	readonly createDetachedWorktreeCalls: { session: string; prompt: string }[] = [];
	readonly setDetachedWorktreeArchivedCalls: { handle: string; archived: boolean }[] = [];
	readonly deleteDetachedWorktreeCalls: string[] = [];
	readonly claimDetachedWorktreeCalls: string[] = [];
	readonly reconcileDetachedWorktreesCalls: { scope: string; activeHandles: readonly string[] }[] = [];
	readonly collectDebugLogsCalls: { session: string | undefined; chat: string | undefined; kind: 'archive' | 'directory' }[] = [];
	shutdownCalls = 0;
	createSessionBarrier: DeferredPromise<void> | undefined;
	subscribeBarrier: DeferredPromise<void> | undefined;
	dispatchBarrier: DeferredPromise<void> | undefined;
	readonly subscribeBarriers = new Map<string, DeferredPromise<void>>();
	readonly subscribeCalls: { resource: string; clientId: string }[] = [];
	readonly subscribeTelemetryContexts: (IAgentHostSessionSubscribeTelemetryContext | undefined)[] = [];
	readonly unsubscribeCalls: { resource: string; clientId: string }[] = [];
	afterListSessionsSnapshot: (() => void) | undefined;
	readonly automationRunRequests: RunAutomationParams[] = [];
	automationRunResult: RunAutomationResult | undefined;
	artifactIntegrations: IArtifactIntegrationAccess | undefined;
	artifactIntegrationClients: IClientArtifactIntegrationRegistry | undefined;

	private readonly _onDidAction = new Emitter<import('../../common/state/sessionActions.js').ProtocolActionEnvelope>();
	readonly onDidAction = this._onDidAction.event;
	private readonly _onDidNotification = new Emitter<import('../../common/state/sessionActions.js').INotification>();
	readonly onDidNotification = this._onDidNotification.event;
	private readonly _onMcpNotification = new Emitter<import('../../common/agent.js').IMcpNotification>();
	readonly onMcpNotification = this._onMcpNotification.event;
	emitMcpNotification(notification: import('../../common/agent.js').IMcpNotification): void {
		this._onMcpNotification.fire(notification);
	}

	private _stateManager!: AgentHostStateManager;

	/** Connect to the state manager so dispatchAction works correctly. */
	setStateManager(sm: AgentHostStateManager): void {
		this._stateManager = sm;
	}

	dispatchAction(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | IRootConfigChangedAction | ClientAutomationAction | ClientAutomationRunAction, clientId: string, clientSeq: number, clientContext?: IAgentHostClientTelemetryContext): void | Promise<void> {
		if (this.dispatchBarrier) {
			const barrier = this.dispatchBarrier;
			this.dispatchBarrier = undefined;
			return barrier.p.then(() => this.dispatchAction(channel, action, clientId, clientSeq, clientContext));
		}
		this.handledActions.push(action);
		this.handledClientTypes.push(clientContext?.clientType);
		this.handledClientContexts.push(clientContext);
		const origin = { clientId, clientSeq };
		this._stateManager.dispatchClientAction(channel, action, origin);
	}
	async createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		this.createSessionConfigs.push(config);
		await this.createSessionBarrier?.p;
		const session = config?.session ?? URI.parse('copilot:///new-session');
		this._stateManager.createSession({
			resource: session.toString(),
			provider: config?.provider ?? 'copilot',
			title: '',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///created-project', displayName: 'Created Project' },
			workingDirectories: config?.workingDirectories?.[0] ? [config.workingDirectories?.[0].toString()] : undefined,
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		return session;
	}

	async resolveSessionConfig(_params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> { return { schema: { type: 'object', properties: {} }, values: {} }; }
	async sessionConfigCompletions(_params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult> { return { items: [] }; }
	async completions(_params: CompletionsParams): Promise<CompletionsResult> { return { items: [] }; }
	automationCapabilities: AutomationCapabilities | undefined;
	multipleChatProvidersEnabled = false;
	enableMultipleChatProviders(): void { this.multipleChatProvidersEnabled = true; }
	async listAutomationTriggerDefinitions(_params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult> { return { items: [] }; }
	async runAutomation(params: RunAutomationParams, precondition?: AutomationOperationPrecondition): Promise<RunAutomationResult> {
		const automation = this._stateManager.getAutomationCatalogState()?.entries.find(entry => entry.resource === params.automation);
		if (automation) {
			await precondition?.(automation, []);
		}
		this.automationRunRequests.push(params);
		if (!this.automationRunResult) {
			throw new Error('Not implemented');
		}
		return this.automationRunResult;
	}
	async fetchAutomationRuns(_params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult> { return {}; }
	async getCompletionTriggerCharacters(): Promise<readonly string[]> { return []; }
	async disposeSession(_session: URI): Promise<void> { }
	readonly createdChats: { session: string; chat: string; options?: IAgentCreateChatRequestOptions; initialMessageContext?: IAgentCreateChatInitialMessageContext }[] = [];
	readonly disposedChats: { session: string; chat: string }[] = [];
	/** Thrown by {@link setChatWorkspace} and by {@link createChat} with a workspace. */
	chatWorkspaceError: Error | undefined;
	async createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions, _credentials?: IAgentHostCredentialSource, initialMessageContext?: IAgentCreateChatInitialMessageContext): Promise<void> {
		if (options?.workspace && this.chatWorkspaceError) {
			throw this.chatWorkspaceError;
		}
		this.createdChats.push({ session: session.toString(), chat: chat.toString(), ...(options ? { options } : {}), ...(initialMessageContext ? { initialMessageContext } : {}) });
		this._stateManager.addChat(session.toString(), chat.toString(), creationTimeChatStorageResource(session.toString(), chat.toString(), buildDefaultChatUri(session.toString())));
	}
	async disposeChat(session: URI, chat: URI): Promise<void> {
		this.disposedChats.push({ session: session.toString(), chat: chat.toString() });
		this._stateManager.removeChat(session.toString(), chat.toString());
	}
	readonly chatWorkspaces: { session: string; chat: string; workspace: IAgentCreateChatWorkspace }[] = [];
	async setChatWorkspace(session: URI, chat: URI, workspace: IAgentCreateChatWorkspace): Promise<void> {
		if (this.chatWorkspaceError) {
			throw this.chatWorkspaceError;
		}
		this.chatWorkspaces.push({ session: session.toString(), chat: chat.toString(), workspace });
	}
	readonly movedChats: { session: string; chat: string; destination: AgentChatMoveDestination }[] = [];
	moveChatResult: URI | Error | undefined;
	async moveChat(session: URI, chat: URI, destination: AgentChatMoveDestination): Promise<URI> {
		this.movedChats.push({ session: session.toString(), chat: chat.toString(), destination });
		if (this.moveChatResult instanceof Error) {
			throw this.moveChatResult;
		}
		return this.moveChatResult ?? session;
	}
	readonly movedSessions: { session: string; destination: string; after: string | undefined }[] = [];
	async moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI> {
		this.movedSessions.push({ session: session.toString(), destination: destination.toString(), after: after?.toString() });
		if (this.moveChatResult instanceof Error) {
			throw this.moveChatResult;
		}
		return destination;
	}
	/** Owners of chats that are not registered, as the cold owner lookup would find them. */
	readonly chatOwners = new Map<string, string>();
	async getSessionCount(): Promise<number> {
		return this.listedSessions.length;
	}

	async listSessions(): Promise<IAgentSessionMetadata[]> {
		const result = [...this.listedSessions];
		this.afterListSessionsSnapshot?.();
		return result;
	}
	async subscribe(resource: URI, clientId: string, isActive?: () => boolean, _credentials?: IAgentHostCredentialSource, telemetryContext?: IAgentHostSessionSubscribeTelemetryContext): Promise<Snapshot> {
		this.subscribeCalls.push({ resource: resource.toString(), clientId });
		this.subscribeTelemetryContexts.push(telemetryContext);
		await (this.subscribeBarriers.get(resource.toString())?.p ?? this.subscribeBarrier?.p);
		if (isActive && !isActive()) {
			throw new Error(`Subscription cancelled: ${resource.toString()}`);
		}
		const snapshot = this._stateManager.getSnapshot(resource.toString());
		if (!snapshot) {
			throw new Error(`Cannot subscribe to unknown resource: ${resource.toString()}`);
		}
		return snapshot;
	}
	getSnapshot(resource: string): Snapshot | undefined {
		return this._stateManager.getSnapshot(resource);
	}
	addSubscriber(_resource: URI, _clientId: string): void { }
	unsubscribe(resource: URI, clientId: string): void {
		this.unsubscribeCalls.push({ resource: resource.toString(), clientId });
	}
	async shutdown(): Promise<void> { this.shutdownCalls++; }
	async getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> { return { version: 'test', os: 'test', arch: 'test', proxySettings: {}, proxyEnv: {}, endpoints: [] }; }
	async getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]> { return this.managedSettingsDiagnostics; }
	async diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult> { return { url }; }
	async getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		this.getSessionStateFileCalls.push({ session: session.toString(), chat: chat?.toString() });
		return URI.file('/state/sdk-session/events.jsonl');
	}
	getSessionPlanFile(_session: URI, _chat: URI): URI | undefined { return undefined; }
	async removeSessionArtifact(session: URI, artifactId: string): Promise<ISessionArtifact | undefined> {
		this.removeSessionArtifactCalls.push({ session: session.toString(), artifactId });
		// Like the serialized removal, only the first request for an entry removes it.
		const removed = this.removableArtifacts.get(artifactId);
		this.removableArtifacts.delete(artifactId);
		return removed;
	}
	async stopBackgroundWork(chat: URI, id: string): Promise<boolean> {
		this.stopBackgroundWorkCalls.push({ chat: chat.toString(), id });
		return true;
	}
	detachSessionsFromWorkspaceError: Error | undefined;
	async detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<readonly URI[]> {
		this.detachSessionsFromWorkspaceCalls.push(workspaceFiles.map(file => file.toString()));
		if (this.detachSessionsFromWorkspaceError) {
			throw this.detachSessionsFromWorkspaceError;
		}
		return [URI.parse('copilotcli:/session-1')];
	}
	async answerShellAuthentication(chat: URI, requestId: string, answer: string | undefined): Promise<boolean> {
		this.answerShellAuthenticationCalls.push({ chat: chat.toString(), requestId, answer });
		return true;
	}
	async askDecisions(request: IAgentDecisionsRequest, _credentials: unknown, token: CancellationToken): Promise<IAgentDecisionsResult> {
		this.askDecisionsCalls.push(request);
		if (this.askDecisionsHangs) {
			return raceCancellationError(new Promise<IAgentDecisionsResult>(() => { }), token);
		}
		if (this.askDecisionsError) {
			throw this.askDecisionsError;
		}
		return { model: 'decisions-model', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
	}
	async importSession(session: URI): Promise<URI> {
		this.importedSessions.push(session.toString());
		// Like the local host, which admits an unseen provider backing under an `ahp-session` address.
		return URI.from({ scheme: 'ahp-session', path: session.path });
	}
	/** Sessions the fake reports as an Automation's history when it is deleted. */
	automationHistorySessions: readonly string[] = [];
	async deleteAutomation(resource: string, deleteHistory: boolean, legacySessions?: readonly URI[], requestId?: string, precondition?: AutomationOperationPrecondition): Promise<readonly string[]> {
		const automation = this._stateManager.getAutomationCatalogState()?.entries.find(entry => entry.resource === resource);
		if (automation) {
			await precondition?.(automation, deleteHistory ? this.automationHistorySessions : []);
		}
		this.deletedAutomations.push({ resource, deleteHistory, legacySessions: legacySessions?.map(session => session.toString()), ...(requestId ? { requestId } : {}) });
		return legacySessions?.map(session => session.toString()) ?? [];
	}
	async acknowledgeAutomationDeletion(requestId: string): Promise<void> { this.acknowledgedAutomationDeletions.push(requestId); }
	async listAgentExtensions(session?: URI, chat?: URI): Promise<IAgentExtensionInventory> {
		this.listAgentExtensionsCalls.push({ session: session?.toString(), chat: chat?.toString() });
		return this.agentExtensionInventory;
	}
	async setAgentExtensionEnabled(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void> {
		this.setAgentExtensionEnabledCalls.push({ extensionId, enabled, session: session?.toString(), chat: chat?.toString() });
	}
	async createDetachedWorktree(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }> {
		this.createDetachedWorktreeCalls.push({ session: session.toString(), prompt });
		return { handle: '00000000-0000-4000-8000-000000000001', worktree: URI.file('/workspace.worktrees/prepared') };
	}
	async setDetachedWorktreeArchived(handle: string, archived: boolean): Promise<void> {
		this.setDetachedWorktreeArchivedCalls.push({ handle, archived });
	}
	async deleteDetachedWorktree(handle: string): Promise<void> { this.deleteDetachedWorktreeCalls.push(handle); }
	async claimDetachedWorktree(handle: string): Promise<void> { this.claimDetachedWorktreeCalls.push(handle); }
	async reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
		this.reconcileDetachedWorktreesCalls.push({ scope, activeHandles });
	}
	async collectDebugLogs(session: URI | undefined, kind: 'archive' | 'directory', chat?: URI, _progressToken?: string) {
		this.collectDebugLogsCalls.push({ session: session?.toString(), chat: chat?.toString(), kind });
		return { kind, resource: URI.file('/tmp/agent-host-debug.zip'), providerLogsIncluded: true, size: 1024, uncompressedSize: 2048, entries: [{ path: 'agenthost.log', size: 2048 }] };
	}
	async cancelDebugLogs(_progressToken: string): Promise<void> { }
	async authenticate(..._args: Parameters<IAgentService['authenticate']>): Promise<AuthenticateResult> { return { authenticated: true }; }
	async getModelsForCredentials(_provider: string, _credentials: IAgentHostCredentialSource, _token?: CancellationToken): Promise<readonly IAgentModelInfo[]> { return []; }
	async resourceWrite(_params: ResourceWriteParams): Promise<ResourceWriteResult> { return {}; }
	async resourceList(uri: URI): Promise<ResourceListResult> {
		this.browsedUris.push(uri);
		const error = this.browseErrors.get(uri.toString());
		if (error) {
			throw error;
		}
		return {
			entries: [
				{ name: 'src', type: 'directory' },
				{ name: 'README.md', type: 'file' },
			],
		};
	}
	async resourceRead(uri: URI): Promise<ResourceReadResult> {
		const error = this.readErrors.get(uri.toString());
		if (error) {
			throw error;
		}
		return { data: '', encoding: ContentEncoding.Utf8 };
	}
	async resourceCopy(_params: ResourceCopyParams): Promise<ResourceCopyResult> { return {}; }
	async resourceDelete(): Promise<{}> { return {}; }
	async resourceMove(): Promise<{}> { return {}; }
	async resourceResolve(_params: ResourceResolveParams): Promise<ResourceResolveResult> { throw new Error('Not implemented'); }
	async resourceMkdir(_params: ResourceMkdirParams): Promise<ResourceMkdirResult> { return {}; }
	readonly watchSubscribeCalls: string[] = [];
	readonly watchUnsubscribeCalls: string[] = [];
	/** Channels for which `onResourceWatchSubscribed` should return a descriptor. */
	readonly liveWatchDescriptors = new Map<string, import('../../common/state/sessionProtocol.js').ResourceWatchState>();
	async createResourceWatch(_params: import('../../common/state/sessionProtocol.js').CreateResourceWatchParams): Promise<import('../../common/state/sessionProtocol.js').CreateResourceWatchResult> {
		throw new Error('Not implemented');
	}
	createSearch(): void {
		throw new Error('Not implemented');
	}
	onResourceWatchSubscribed(channel: string): import('../../common/state/sessionProtocol.js').ResourceWatchState | undefined {
		this.watchSubscribeCalls.push(channel);
		return this.liveWatchDescriptors.get(channel);
	}
	onResourceWatchUnsubscribed(channel: string): boolean {
		this.watchUnsubscribeCalls.push(channel);
		return this.liveWatchDescriptors.has(channel);
	}
	async createTerminal(_params: CreateTerminalParams, clientType?: AgentHostClientType): Promise<void> {
		this.createTerminalClientTypes.push(clientType);
	}
	async disposeTerminal(): Promise<void> { }
	async invokeChangesetOperation(_params: InvokeChangesetOperationParams, _credentials?: IAgentHostCredentialSource): Promise<{}> { return {}; }
	readonly mcpLogSubscriptions: { session: URI; serverName: string; level: OtlpLogLevelName; onRecords: (records: readonly IOtlpLogRecord[]) => void; disposed: boolean }[] = [];
	subscribeMcpServerLogs(session: URI, serverName: string, level: OtlpLogLevelName, onRecords: (records: readonly IOtlpLogRecord[]) => void) {
		const subscription = { session, serverName, level, onRecords, disposed: false };
		this.mcpLogSubscriptions.push(subscription);
		return toDisposable(() => { subscription.disposed = true; });
	}
	async handleMcpRequest(_channel: string, _method: string, _params: Record<string, unknown> | undefined): Promise<unknown> { throw new Error('Method not found'); }

	override dispose(): void {
		super.dispose();
		this._onDidAction.dispose();
		this._onDidNotification.dispose();
		this._onMcpNotification.dispose();
	}
}

// ---- Helpers ----------------------------------------------------------------

function notification(method: string, params?: unknown): ProtocolMessage {
	return { jsonrpc: '2.0', method, params } as ProtocolMessage;
}

function request(id: number, method: string, params?: unknown): ProtocolMessage {
	return { jsonrpc: '2.0', id, method, params } as ProtocolMessage;
}

function findNotifications(sent: ProtocolMessage[], method: string): AhpNotification[] {
	return sent.filter(message => isJsonRpcNotification(message) && message.method === method) as AhpNotification[];
}

/** Publishes the host's own opt-in for Automations managed from GitHub Environments; `undefined` leaves it unset. */
function setGitHubEnvironmentAutomations(stateManager: AgentHostStateManager, enabled: boolean | undefined): void {
	stateManager.rootState.config = {
		schema: automationRootConfigSchema.toProtocol(),
		values: enabled === undefined ? {} : { [AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY]: enabled },
	};
}

function findResponse(sent: ProtocolMessage[], id: number): ProtocolMessage | undefined {
	return sent.find(message => isJsonRpcResponse(message) && message.id === id);
}

function findRequest(sent: ProtocolMessage[], method: string): { readonly jsonrpc: '2.0'; readonly id: number; readonly method: string; readonly params?: unknown } | undefined {
	for (const message of sent) {
		if (
			hasKey(message, { id: true, method: true })
			&& typeof message.id === 'number'
			&& typeof message.method === 'string'
			&& message.method === method
		) {
			return {
				jsonrpc: '2.0',
				id: message.id,
				method: message.method,
				...(hasKey(message, { params: true }) ? { params: message.params } : {}),
			};
		}
	}
	return undefined;
}

function waitForResponse(transport: MockProtocolTransport, id: number): Promise<ProtocolMessage> {
	return Event.toPromise(Event.filter(transport.onDidSend, message => isJsonRpcResponse(message) && message.id === id));
}

// ---- Tests ------------------------------------------------------------------

suite('ProtocolServerHandler', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let stateManager: AgentHostStateManager;
	let server: MockProtocolServer;
	let agentService: MockAgentService;
	let managedSettingsService: AgentHostManagedSettingsService;
	let handler: ProtocolServerHandler;
	let proxyResolver: AgentHostProxyResolver;
	let fileSystemProvider: AgentHostFileSystemProvider;
	let logService: CountingLogService;
	let telemetryService: TestTelemetryService;
	let agentHostTelemetryService: AgentHostTelemetryService;
	let clientConnections: AgentHostClientConnectionService;
	let devContainerService: MockDevContainerService;

	const sessionUri = URI.from({ scheme: 'copilot', path: '/test-session' }).toString();
	const defaultChatUri = buildDefaultChatUri(sessionUri);

	function makeSessionSummary(resource?: string): SessionSummary & { readonly defaultChat: string } {
		return {
			resource: resource ?? sessionUri,
			defaultChat: buildDefaultChatUri(resource ?? sessionUri),
			provider: 'copilot',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///test-project', displayName: 'Test Project' },
		};
	}

	function startPendingClientToolCall(chat: string, clientId: string): void {
		stateManager.dispatchServerAction(chat, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(chat, chatToolCallStart('turn-1', 'tool-1', 'runTask', 'Run Task', { contributor: { kind: ToolCallContributorKind.Client, clientId } }));
		stateManager.dispatchServerAction(chat, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));
	}

	function connectClient(clientId: string, initialSubscriptions?: readonly string[], clientInfo?: Implementation, meta?: Record<string, unknown>, transportKind = AgentHostTransportKind.Unknown): MockProtocolTransport {
		const transport = new MockProtocolTransport(transportKind);
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId,
			clientInfo,
			_meta: {
				'vscode.telemetryLevel': 'all',
				...meta,
			},
			initialSubscriptions,
		}));
		return transport;
	}

	setup(() => {
		stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		server = disposables.add(new MockProtocolServer());
		agentService = new MockAgentService();
		agentService.setStateManager(stateManager);
		managedSettingsService = disposables.add(new AgentHostManagedSettingsService());
		logService = new CountingLogService();
		proxyResolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(disposables.add(new AgentConfigurationService(stateManager, logService)), logService));
		telemetryService = new TestTelemetryService();
		agentHostTelemetryService = disposables.add(new AgentHostTelemetryService(telemetryService));
		clientConnections = disposables.add(new AgentHostClientConnectionService());
		disposables.add(agentService);
		disposables.add(handler = new ProtocolServerHandler(
			agentService,
			stateManager,
			server,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess, environment: { pathStyle: PathStyle.Posix }, defaultDirectory: URI.file('/home/testuser').toString(), loadEstimator: { hasHighLoad: () => false } },
			disposables.add(fileSystemProvider = new AgentHostFileSystemProvider()),
			logService,
			agentHostTelemetryService,
			managedSettingsService,
			clientConnections,
			devContainerService = disposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
	});

	test('advertises the configured host path style during initialization', () => {
		const transport = connectClient('host-environment');
		const response = findResponse(transport.sent, 1) as { readonly result: InitializeResult };

		assert.deepStrictEqual(response.result.environment, { pathStyle: PathStyle.Posix });
	});

	test('pulls client certificates lazily over reverse RPC without changing the AH environment', async () => {
		const environment = { ...process.env };
		const transport = connectClient('certificates', undefined, undefined, { 'vscode.clientCertificates': true });
		assert.strictEqual(findRequest(transport.sent, LoadClientCertificatesExtensionMethod), undefined);
		const requested = Event.toPromise(Event.filter(transport.onDidSend, message => !!findRequest([message], LoadClientCertificatesExtensionMethod)));
		const certificates = proxyResolver.loadClientCertificates();
		const requestMessage = await requested;
		assert.ok(hasKey(requestMessage, { id: true }));
		transport.simulateMessage({ jsonrpc: '2.0', id: requestMessage.id, result: { certificates: [rootCertificates[0]] } });
		await certificates;
		await proxyResolver.loadClientCertificates();
		assert.deepStrictEqual({
			count: proxyResolver.clientCertificates.length,
			requests: transport.sent.filter(message => !!findRequest([message], LoadClientCertificatesExtensionMethod)).length,
			environmentUnchanged: JSON.stringify(process.env) === JSON.stringify(environment),
		}, { count: 1, requests: 1, environmentUnchanged: true });
		handler.dispose();
		assert.deepStrictEqual(proxyResolver.clientCertificates, []);
	});

	test('invalid client certificate responses warn, are not retried, and do not fail the connection', async () => {
		const warnings = sinon.spy(logService, 'warn');
		disposables.add(toDisposable(() => warnings.restore()));
		const transports: MockProtocolTransport[] = [];
		for (const [index, value] of [null, 'not-an-array', [12], [rootCertificates[0], 'invalid-secret-PEM']].entries()) {
			const transport = connectClient(`certificates-${index}`, undefined, undefined, { 'vscode.clientCertificates': true });
			transports.push(transport);
			const requested = Event.toPromise(Event.filter(transport.onDidSend, message => !!findRequest([message], LoadClientCertificatesExtensionMethod)));
			const loaded = proxyResolver.loadClientCertificates();
			const requestMessage = await requested;
			assert.ok(hasKey(requestMessage, { id: true }));
			transport.simulateMessage({ jsonrpc: '2.0', id: requestMessage.id, result: { certificates: value } });
			await loaded;
		}
		await proxyResolver.loadClientCertificates();
		const response = waitForResponse(transports[0], 30);
		transports[0].simulateMessage(request(30, 'ping', { channel: ROOT_STATE_URI }));
		assert.deepStrictEqual({
			certificateCount: proxyResolver.clientCertificates.length,
			requests: transports.map(transport => transport.sent.filter(message => !!findRequest([message], LoadClientCertificatesExtensionMethod)).length),
			pingSucceeded: hasKey(await response, { result: true }),
			warnings: warnings.getCalls().map(call => call.args),
		}, {
			certificateCount: 1,
			requests: [1, 1, 1, 1],
			pingSucceeded: true,
			warnings: [
				...Array.from({ length: 3 }, () => ['[AgentHost] Failed to load client CA certificates; retaining previously loaded trust until the client reconnects.']),
				['[Certificates] Ignored 1 invalid CA certificate(s).'],
			],
		});
	});

	test('reconnect invalidates the certificate cache without requesting certificates during the handshake', async () => {
		const meta = { 'vscode.clientCertificates': true };
		const first = connectClient('certificates', undefined, undefined, meta);
		const pull = async (transport: MockProtocolTransport, certificates: string[]) => {
			const requestSent = Event.toPromise(Event.filter(transport.onDidSend, message => !!findRequest([message], LoadClientCertificatesExtensionMethod)));
			const loaded = proxyResolver.loadClientCertificates();
			const message = await requestSent;
			assert.ok(hasKey(message, { id: true }));
			transport.simulateMessage({ jsonrpc: '2.0', id: message.id, result: { certificates } });
			return loaded;
		};
		const prior = await pull(first, [rootCertificates[0]]);
		const second = disposables.add(new MockProtocolTransport());
		server.simulateConnection(second);
		const reconnected = waitForResponse(second, 100);
		second.simulateMessage(request(100, 'reconnect', { clientId: 'certificates', lastSeenServerSeq: stateManager.serverSeq, subscriptions: [], _meta: meta }));
		await reconnected;
		assert.strictEqual(findRequest(second.sent, LoadClientCertificatesExtensionMethod), undefined);
		const next = await pull(second, [rootCertificates[1]]);
		assert.deepStrictEqual({
			oldCount: prior.length,
			newCount: next.length,
			changed: prior[0] !== next[0],
			firstRequests: first.sent.filter(message => !!findRequest([message], LoadClientCertificatesExtensionMethod)).length,
		}, { oldCount: 1, newCount: 1, changed: true, firstRequests: 1 });
	});

	for (const capability of [undefined, false, 'true']) {
		test(`does not request certificates from clients without a valid capability (${capability})`, async () => {
			const transport = connectClient('certificates', undefined, undefined, { 'vscode.clientCertificates': capability });
			await proxyResolver.loadClientCertificates();
			assert.strictEqual(findRequest(transport.sent, LoadClientCertificatesExtensionMethod), undefined);
		});
	}

	test('does not pull client certificates or proxy lookups over the relay data plane', async () => {
		const relayServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relayServer, { allowExtensionMethods: false, relayRoots: ['/workspace'] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport());
		relayServer.simulateConnection(transport);
		const initialized = waitForResponse(transport, 1);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'relay-certificates', _meta: { 'vscode.clientCertificates': true, [AgentHostClientProxyCapabilityMetaKey]: true } }));
		await initialized;
		await proxyResolver.loadClientCertificates();
		assert.deepStrictEqual({
			request: findRequest(transport.sent, LoadClientCertificatesExtensionMethod),
			certificates: proxyResolver.clientCertificates,
			kerberos: await proxyResolver.lookupClientKerberosAuthorization('http://proxy.example:8080'),
			kerberosRequest: findRequest(transport.sent, LookupClientProxyKerberosAuthorizationExtensionMethod),
		}, { request: undefined, certificates: [], kerberos: undefined, kerberosRequest: undefined });
	});

	test('handshake returns initialize response', () => {
		const transport = connectClient('client-1');

		const resp = findResponse(transport.sent, 1);
		if (!resp || !hasKey(resp, { result: true })) {
			assert.fail('should have sent initialize response');
		}
		const result = resp.result as InitializeResult;
		assert.deepStrictEqual({
			protocolVersion: result.protocolVersion,
			serverSeq: result.serverSeq,
			meta: result._meta,
		}, {
			protocolVersion: PROTOCOL_VERSION,
			serverSeq: stateManager.serverSeq,
			meta: {
				'vscode.agentHost': true,
				'vscode.ahpSessionUris': true,
				'vscode.ahpChatUris': true,
				'vscode.windowedChatHistory': true,
				'vscode.askDecisions': true,
				'vscode.detachedWorktrees': true,
				'vscode.createChatWorkspace': true,
				'vscode.sideChatWithoutContext': true,
				'vscode.createSessionImport': true,
				'vscode.worktreeDiskUsage': true,
				'vscode.autonomousAutomations': true,
				'vscode.checkoutPullRequest': true,
				'vscode.createBranch': true,
				'vscode.clientAssignmentContext': true,
				'vscode.debugLogsCancellation': true,
				'vscode.getAgentHostSessionStateFile.chat': true,
				'vscode.removeSessionArtifact': true,
				'vscode.importSession': true,
				'vscode.automationHistory': true,
				'vscode.automationHistoryReceipts': true,
				'vscode.automationHistoryDeletionState': true,
				'vscode.devContainers': true,
				'vscode.devContainerEnvironments': true,
				'vscode.devContainerFolderContainers': true,
				'vscode.devContainerEngines': true,
				// Offered whether or not moving chats is enabled, so enabling it needs no reconnect.
				'vscode.sessionMove': true,
				'vscode.copilotExtensions': true,
			},
		});
	});

	test('mixed pending messages survive snapshots, live actions and reconnect replay', async () => {
		stateManager.createSession(makeSessionSummary());
		for (const id of ['a', 'b']) {
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering, id, message: { text: id, origin: { kind: MessageKind.User } },
			});
		}
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		const initialized = waitForResponse(transport, 1);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'steering-client',
			initialSubscriptions: [defaultChatUri],
		}));
		const response = await initialized;
		assert.ok(hasKey(response, { result: true }));
		const result = response.result as InitializeResult;
		const initialState = result.snapshots.find(snapshot => snapshot.resource === defaultChatUri)?.state as ChatState;
		const cursor = stateManager.serverSeq;
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: 'a' });
		const live = findNotifications(transport.sent, 'action')
			.map(notification => notification.params as ActionEnvelope)
			.filter(envelope => envelope.action.type === ActionType.ChatPendingMessageRemoved);
		transport.simulateClose();

		const reconnected = new MockProtocolTransport();
		server.simulateConnection(reconnected);
		const replayed = waitForResponse(reconnected, 2);
		reconnected.simulateMessage(request(2, 'reconnect', {
			clientId: 'steering-client', lastSeenServerSeq: cursor, subscriptions: [defaultChatUri],
		}));
		const replayResponse = await replayed;
		assert.ok(hasKey(replayResponse, { result: true }));
		const replay = replayResponse.result as ReconnectResult;
		assert.ok(replay.type === 'replay');
		reconnected.simulateClose();

		const snapshotTransport = new MockProtocolTransport();
		server.simulateConnection(snapshotTransport);
		const snapshotted = waitForResponse(snapshotTransport, 3);
		snapshotTransport.simulateMessage(request(3, 'reconnect', {
			clientId: 'steering-client', lastSeenServerSeq: -1, subscriptions: [defaultChatUri],
		}));
		const snapshotResponse = await snapshotted;
		assert.ok(hasKey(snapshotResponse, { result: true }));
		const snapshotResult = snapshotResponse.result as ReconnectResult;
		assert.ok(snapshotResult.type === 'snapshot');
		const restored = snapshotResult.snapshots.find(snapshot => snapshot.resource === defaultChatUri)?.state as ChatState;
		assert.deepStrictEqual({
			initial: initialState.queuedMessages?.map(message => message.id),
			live: live.map(envelope => envelope.action.type),
			replay: replay.actions.map(envelope => envelope.action.type),
			restored: restored.queuedMessages?.map(message => message.id),
			authoritative: stateManager.getChatState(defaultChatUri)?.queuedMessages?.map(message => message.id),
		}, {
			initial: ['a', 'b'],
			live: [ActionType.ChatPendingMessageRemoved],
			replay: [ActionType.ChatPendingMessageRemoved],
			restored: ['b'],
			authoritative: ['b'],
		});
	});

	test('isLocalClient requires an active Local MessagePort connection', () => {
		const results = [];
		for (const connectionKind of [AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH, AgentHostClientConnectionKind.Unknown]) {
			for (const transportKind of [AgentHostTransportKind.MessagePort, AgentHostTransportKind.WebSocket, AgentHostTransportKind.Unknown]) {
				const clientId = `${connectionKind}-${transportKind}`;
				const transport = connectClient(clientId, undefined, undefined, {
					'vscode.clientConnectionKind': connectionKind,
				}, transportKind);
				results.push(clientConnections.isLocalClient(clientId));
				transport.simulateClose();
				results.push(clientConnections.isLocalClient(clientId));
			}
		}
		assert.deepStrictEqual({ missing: clientConnections.isLocalClient('missing'), results }, {
			missing: false,
			results: [true, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
		});
	});

	test('isLocalClient follows the qualifying connection when a client has multiple transports', () => {
		const meta = { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.Local };
		connectClient('client', undefined, undefined, meta, AgentHostTransportKind.WebSocket);
		const remoteOnly = clientConnections.isLocalClient('client');
		const local = connectClient('client', undefined, undefined, meta, AgentHostTransportKind.MessagePort);
		const withLocal = clientConnections.isLocalClient('client');
		local.simulateClose();
		assert.deepStrictEqual({ remoteOnly, withLocal, afterLocalCloses: clientConnections.isLocalClient('client'), connected: clientConnections.isClientConnected('client') }, {
			remoteOnly: false, withLocal: true, afterLocalCloses: false, connected: true,
		});
	});

	test('Dev Containers enforce initiating transport trust, ownership, and disconnect cleanup', async () => {
		const first = connectClient('client-1');
		const second = connectClient('client-1');
		first.simulateMessage(request(2, DevContainerConnectExtensionMethod, { connectionId: 'container', workspaceFolder: '/repo', name: 'Project' }));
		const trust = findRequest(first.sent, RequestAgentHostWorkspaceTrustExtensionMethod);
		assert.ok(trust);
		assert.strictEqual(findRequest(second.sent, RequestAgentHostWorkspaceTrustExtensionMethod), undefined);
		assert.strictEqual(devContainerService.connects.length, 0);
		first.simulateMessage({ jsonrpc: '2.0', id: trust.id, result: { trusted: true } });
		await handler.whenIdle();
		const connectionId = devContainerService.connects[0].connectionId;
		devContainerService.output.fire({ connectionId, data: 'output' });
		assert.deepStrictEqual(first.sent.at(-1), { jsonrpc: '2.0', method: DevContainerOutputNotification, params: { connectionId: 'container', data: 'output' } });
		second.simulateMessage(request(3, DevContainerDisconnectExtensionMethod, { connectionId: 'container' }));
		await handler.whenIdle();
		const rejected = findResponse(second.sent, 3);
		assert.ok(rejected && hasKey(rejected, { error: true }) && rejected.error?.code === AhpErrorCodes.NotFound);
		first.simulateClose();
		assert.deepStrictEqual(devContainerService.disconnects, [connectionId]);
	});

	test('Dev Containers reject denied trust before running the launcher', async () => {
		const transport = connectClient('client-1');
		transport.simulateMessage(request(2, DevContainerConnectExtensionMethod, { connectionId: 'container', workspaceFolder: '/repo', name: 'Project' }));
		const trust = findRequest(transport.sent, RequestAgentHostWorkspaceTrustExtensionMethod);
		assert.ok(trust);
		transport.simulateMessage({ jsonrpc: '2.0', id: trust.id, result: { trusted: false } });
		await handler.whenIdle();
		const response = findResponse(transport.sent, 2);
		assert.ok(response && hasKey(response, { error: true }) && response.error?.code === AhpErrorCodes.PermissionDenied);
		assert.deepStrictEqual(devContainerService.connects, []);
	});

	test('requests MCP authentication in client order, skipping rejection and disconnect', async () => {
		const clients = [connectClient('unsupported'), connectClient('disconnected'), connectClient('denied'), connectClient('authenticated'), connectClient('unused')];
		const params: IAgentHostMcpAuthenticationRequest = {
			serverName: 'example',
			auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] } },
		};
		const result = clientConnections.requestMcpAuthentication(params);
		const requests = [];
		for (let index = 0; index < 4; index++) {
			let reverseRequest = findRequest(clients[index].sent, RequestAgentHostMcpAuthenticationExtensionMethod);
			while (!reverseRequest) {
				await Promise.resolve();
				reverseRequest = findRequest(clients[index].sent, RequestAgentHostMcpAuthenticationExtensionMethod);
			}
			requests.push({ client: index, method: reverseRequest.method, params: reverseRequest.params });
			if (index === 0) {
				clients[index].simulateMessage({ jsonrpc: '2.0', id: reverseRequest.id, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Unsupported' } });
			} else if (index === 1) {
				clients[index].simulateClose();
			} else {
				clients[index].simulateMessage({ jsonrpc: '2.0', id: reverseRequest.id, result: { authenticated: index === 3 } });
			}
		}
		assert.deepStrictEqual({
			authenticated: await result,
			requests,
			unused: findRequest(clients[4].sent, RequestAgentHostMcpAuthenticationExtensionMethod),
		}, {
			authenticated: true,
			requests: [0, 1, 2, 3].map(client => ({ client, method: RequestAgentHostMcpAuthenticationExtensionMethod, params })),
			unused: undefined,
		});
	});

	test('serves proxy lookups through clients advertising the client proxy and stops after disconnect', async () => {
		const unadvertised = connectClient('other-host-client');
		const malformed = connectClient('malformed-capability', undefined, undefined, { [AgentHostClientProxyCapabilityMetaKey]: 'true' });
		const wsl = connectClient('wsl', undefined, undefined, { [AgentHostClientProxyCapabilityMetaKey]: true });
		const respond = async <T>(method: string, start: () => Promise<T>, result: { readonly proxy: string } | { readonly authorization: string } | { readonly username: string; readonly password: string }) => {
			const sent = Event.toPromise(Event.filter(wsl.onDidSend, message => !!findRequest([message], method)));
			const pending = start();
			const reverseRequest = findRequest([await sent], method);
			assert.ok(reverseRequest);
			wsl.simulateMessage({ jsonrpc: '2.0', id: reverseRequest.id, result });
			return { params: reverseRequest.params, result: await pending };
		};
		const { lookupProxyAuthorization } = (proxyResolver as unknown as { _getProxyResolver(): { readonly params: ProxyAgentParams } })._getProxyResolver().params;

		const proxy = await respond(ResolveClientProxyExtensionMethod, () => proxyResolver.resolveProxy('https://example.com/path'), { proxy: 'PROXY proxy.example:8080' });
		const kerberos = await respond(LookupClientProxyKerberosAuthorizationExtensionMethod, () => proxyResolver.lookupClientKerberosAuthorization('http://proxy.example:8080'), { authorization: 'Negotiate ticket' });
		const basic = await respond(LookupClientProxyBasicAuthorizationExtensionMethod, () => lookupProxyAuthorization!('http://proxy.example:8080', 'Basic realm="Corp"', {}), { username: 'user', password: 'secret' });
		wsl.simulateClose();
		const methods = [ResolveClientProxyExtensionMethod, LookupClientProxyKerberosAuthorizationExtensionMethod, LookupClientProxyBasicAuthorizationExtensionMethod];
		assert.deepStrictEqual({
			proxy, kerberos, basic,
			afterDisconnect: await proxyResolver.lookupClientKerberosAuthorization('http://proxy.example:8080'),
			unadvertised: methods.map(method => findRequest(unadvertised.sent, method)),
			malformed: methods.map(method => findRequest(malformed.sent, method)),
		}, {
			proxy: { params: { url: 'https://example.com/path' }, result: 'http://proxy.example:8080' },
			kerberos: { params: { proxyUrl: 'http://proxy.example:8080' }, result: 'Negotiate ticket' },
			basic: { params: { proxyUrl: 'http://proxy.example:8080', realm: 'Corp', attempt: 1 }, result: 'Basic dXNlcjpzZWNyZXQ=' },
			afterDisconnect: undefined,
			unadvertised: [undefined, undefined, undefined],
			malformed: [undefined, undefined, undefined],
		});
	});

	test('confirms the client proxy to the clients it serves and refreshes proxies when they report a change', async () => {
		let changes = 0;
		disposables.add(proxyResolver.onDidChangeConfiguration(() => changes++));
		const clients = [connectClient('other-host-client'), connectClient('wsl', undefined, undefined, { [AgentHostClientProxyCapabilityMetaKey]: true })];
		const confirmations = [];
		for (const client of clients) {
			while (!findResponse(client.sent, 1)) {
				await Promise.resolve();
			}
			confirmations.push((findResponse(client.sent, 1) as { result?: { _meta?: Record<string, unknown> } }).result?._meta?.[AgentHostClientProxyCapabilityMetaKey]);
			const response = waitForResponse(client, 2);
			client.simulateMessage(request(2, ClientProxyChangedExtensionMethod, {}));
			await response;
		}

		assert.deepStrictEqual({ confirmations, changes }, { confirmations: [undefined, true], changes: 1 });
	});

	test('registers only clients advertising client forwarding and routes their agent connections', async () => {
		const forwardingServer = disposables.add(new MockProtocolServer());
		const registered: IAgentHostForwardingClient[] = [];
		const environmentReady = new DeferredPromise<void>();
		const forwarding: IAgentHostClientForwardingService = {
			_serviceBrand: undefined,
			enabled: true,
			registerClient: client => {
				registered.push(client);
				return toDisposable(() => registered.splice(registered.indexOf(client), 1));
			},
			whenEnvironmentReady: () => environmentReady.p,
			settled: () => Promise.resolve(),
		};
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, forwardingServer, { hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess, environment: { pathStyle: PathStyle.Posix } },
			disposables.add(new AgentHostFileSystemProvider()), logService, agentHostTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, forwarding,
		));
		const connect = (clientId: string, meta: Record<string, unknown>) => {
			const transport = new MockProtocolTransport();
			forwardingServer.simulateConnection(transport);
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId, _meta: meta }));
			return { transport, confirmation: initialized.then(response => (response as { result?: { _meta?: Record<string, unknown> } }).result?._meta?.[AgentHostClientForwardingCapabilityMetaKey]) };
		};
		const unadvertised = connect('other-client', {});
		const advertised = connect('dev-container-client', { [AgentHostClientForwardingCapabilityMetaKey]: true });
		await timeout(0);
		// The forwarding environment is in place before a client can start the Copilot runtime.
		const respondedBeforeReady = [!!findResponse(unadvertised.transport.sent, 1), !!findResponse(advertised.transport.sent, 1)];
		environmentReady.complete();
		const confirmations = [await unadvertised.confirmation, await advertised.confirmation];
		const [client] = registered;
		const received: unknown[] = [];
		disposables.add(client.onDidReceiveData(({ connection, data }) => received.push(['data', connection, data.toString()])));
		disposables.add(client.onDidReceiveClose(connection => received.push(['close', connection])));

		const openSent = Event.toPromise(Event.filter(advertised.transport.onDidSend, message => !!findRequest([message], OpenClientForwardingExtensionMethod)));
		const opened = client.open(7, 'ssh-agent');
		const openRequest = findRequest([await openSent], OpenClientForwardingExtensionMethod);
		assert.ok(openRequest);
		advertised.transport.simulateMessage({ jsonrpc: '2.0', id: openRequest.id, result: {} });
		await opened;
		client.sendData(7, VSBuffer.fromString('request'));
		advertised.transport.simulateMessage(notification(ClientForwardingDataNotification, { connection: 7, data: encodeBase64(VSBuffer.fromString('reply')) }));
		advertised.transport.simulateMessage(notification(ClientForwardingCloseNotification, { connection: 7 }));
		const registeredBeforeClose = registered.map(registeredClient => registeredClient.clientId);
		advertised.transport.simulateClose();

		assert.deepStrictEqual({
			confirmations,
			respondedBeforeReady,
			registeredBeforeClose,
			openParams: openRequest.params,
			sent: findNotifications(advertised.transport.sent, ClientForwardingDataNotification).map(message => message.params),
			received,
			registeredAfterClose: registered.length,
		}, {
			confirmations: [undefined, true],
			respondedBeforeReady: [false, false],
			registeredBeforeClose: ['dev-container-client'],
			openParams: { connection: 7, socket: 'ssh-agent' },
			sent: [{ connection: 7, data: encodeBase64(VSBuffer.fromString('request')) }],
			received: [['data', 7, 'reply'], ['close', 7]],
			registeredAfterClose: 0,
		});
	});
	test('returns false for MCP authentication without connected clients', async () => {
		const params: IAgentHostMcpAuthenticationRequest = {
			serverName: 'example',
			auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.example.com', authorization_servers: [] } },
		};
		const withoutClients = await clientConnections.requestMcpAuthentication(params);
		const disconnected = connectClient('disconnected');
		disconnected.simulateClose();
		assert.deepStrictEqual([withoutClients, await clientConnections.requestMcpAuthentication(params)], [false, false]);
	});

	test('routes a workspace trust request to the initiating client', async () => {
		const transport = connectClient('client-1');
		while (!findResponse(transport.sent, 1)) {
			await Promise.resolve();
		}

		const trustPromise = clientConnections.requestWorkspaceTrust('client-1', {
			workspace: 'file:///workspace/project',
		});
		const reverseRequest = findRequest(transport.sent, RequestAgentHostWorkspaceTrustExtensionMethod);
		if (!reverseRequest) {
			assert.fail('Expected a reverse workspace trust request.');
		}
		transport.simulateMessage({
			jsonrpc: '2.0',
			id: reverseRequest.id,
			result: { trusted: true },
		});

		assert.deepStrictEqual({
			request: reverseRequest,
			trusted: await trustPromise,
		}, {
			request: {
				jsonrpc: '2.0',
				id: reverseRequest.id,
				method: RequestAgentHostWorkspaceTrustExtensionMethod,
				params: { workspace: 'file:///workspace/project' },
			},
			trusted: true,
		});
	});

	test('lists the recent folders of a client only when it advertises them and is no relay client, keeping only absolute file folders', async () => {
		const withoutCapability = connectClient('client-without');
		const withCapability = connectClient('client-with', undefined, undefined, { [AgentHostClientRecentFoldersCapabilityMetaKey]: true });
		const relayed = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'client-relay', false));
		server.simulateConnection(relayed);
		relayed.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'client-relay', _meta: { [AgentHostClientRecentFoldersCapabilityMetaKey]: true } }));
		while (!findResponse(withoutCapability.sent, 1) || !findResponse(withCapability.sent, 1) || !findResponse(relayed.sent, 1)) {
			await Promise.resolve();
		}

		const withoutFolders = await clientConnections.listRecentFolders('client-without');
		const relayedFolders = await clientConnections.listRecentFolders('client-relay');
		const listing = clientConnections.listRecentFolders('client-with');
		const reverseRequest = findRequest(withCapability.sent, ListClientRecentFoldersExtensionMethod);
		if (!reverseRequest) {
			assert.fail('Expected a reverse recent folders request.');
		}
		withCapability.simulateMessage({
			jsonrpc: '2.0',
			id: reverseRequest.id,
			result: { folders: ['file:///work/vscode', 'https://github.com/microsoft/vscode', 'vscode-remote://ssh-remote+test/work/other', 'work/relative', 'file:///work/query?x=1', 'file:///work/fragment#x'] },
		});

		assert.deepStrictEqual({
			withoutFolders,
			askedWithoutCapability: findRequest(withoutCapability.sent, ListClientRecentFoldersExtensionMethod),
			relayedFolders,
			askedRelayed: findRequest(relayed.sent, ListClientRecentFoldersExtensionMethod),
			folders: (await listing).map(folder => folder.toString()),
			unknownClient: await clientConnections.listRecentFolders('client-unknown'),
		}, {
			withoutFolders: [],
			askedWithoutCapability: undefined,
			relayedFolders: [],
			askedRelayed: undefined,
			folders: ['file:///work/vscode'],
			unknownClient: [],
		});
	});

	test('rejects a pending workspace trust request when the client disconnects', async () => {
		const transport = connectClient('client-1');
		while (!findResponse(transport.sent, 1)) {
			await Promise.resolve();
		}

		const trustPromise = clientConnections.requestWorkspaceTrust('client-1', {
			workspace: 'file:///workspace/project',
		});
		transport.simulateClose();

		await assert.rejects(trustPromise, /disconnected/);
	});

	test('stops relaying a client\'s artifact integrations without messaging its closed connection', async () => {
		let registered: IClientArtifactIntegrations | undefined;
		agentService.artifactIntegrations = { acquireArtifact: async () => { throw new Error('The host\'s own integrations are not used by this test.'); } };
		agentService.artifactIntegrationClients = {
			register: (_clientId, integrations) => {
				registered = integrations;
				return toDisposable(() => registered = undefined);
			},
		};
		const transport = connectClient('client-1');
		transport.simulateMessage(request(2, RegisterClientArtifactIntegrationsExtensionMethod, { integrations: [{ id: 'exp', label: 'ExP', automationOptions: [] }] }));
		await handler.whenIdle();
		const acquiring = registered!.access.acquireArtifact(sessionUri, 'experiment');
		const sentBeforeClose = transport.sent.length;
		transport.simulateClose();
		const failure = await acquiring.then(() => 'acquired', (error: Error) => error.message);

		assert.deepStrictEqual({
			sentAfterClose: transport.sent.slice(sentBeforeClose),
			failure,
			withdrawn: registered === undefined,
		}, {
			sentAfterClose: [],
			failure: 'Client client-1 disconnected',
			withdrawn: true,
		});
	});

	test('handshake advertises only implemented automation capabilities', () => {
		agentService.automationCapabilities = { create: {}, runCancellation: {} };
		const transport = connectClient('automation-client');
		const resp = findResponse(transport.sent, 1);
		if (!resp || !hasKey(resp, { result: true })) {
			assert.fail('should have sent initialize response');
		}
		assert.deepStrictEqual((resp.result as InitializeResult).automations, {
			create: {},
			runCancellation: {},
		});
	});

	test('reports MC transport identity independently of optional client names and claimed routes', () => {
		const identities: (Implementation | undefined)[] = [
			editorWindowAgentHostClientInfo, agentsWindowAgentHostClientInfo, { name: 'github-mobile-ios', version: '1.0.0' }, undefined,
		];
		const results = identities.map((clientInfo, index) => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, undefined, undefined, AgentHostClientConnectionKind.MissionControl));
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', {
				protocolVersions: [PROTOCOL_VERSION], clientId: `mc-client-${index}`, clientInfo,
				_meta: { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.Local },
			}));
			const event = telemetryService.events.filter(event => event.eventName === 'agentHost.clientConnection').at(-1);
			assert.ok(event);
			const data = event.data as IAgentHostClientConnectionEvent;
			const result = {
				action: data.action, connectionKind: data.connectionKind, clientType: data.clientType,
				name: data.clientImplementationName, version: data.clientImplementationVersion,
				connectedClientCount: data.connectedClientCount,
			};
			transport.simulateClose();
			return result;
		});
		assert.deepStrictEqual(results, [
			{ action: 'connected', connectionKind: AgentHostClientConnectionKind.MissionControl, clientType: AgentHostClientType.EditorWindow, name: 'vscode-editor-window', version: undefined, connectedClientCount: 1 },
			{ action: 'connected', connectionKind: AgentHostClientConnectionKind.MissionControl, clientType: AgentHostClientType.AgentsWindow, name: 'vscode-agents-window', version: undefined, connectedClientCount: 1 },
			{ action: 'connected', connectionKind: AgentHostClientConnectionKind.MissionControl, clientType: AgentHostClientType.Unknown, name: 'github-mobile-ios', version: '1.0.0', connectedClientCount: 1 },
			{ action: 'connected', connectionKind: AgentHostClientConnectionKind.MissionControl, clientType: AgentHostClientType.Unknown, name: undefined, version: undefined, connectedClientCount: 1 },
		]);
	});

	test('applies telemetry disablement before reporting the client connection', () => {
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'telemetry-disabled-client',
			clientInfo: editorWindowAgentHostClientInfo,
			_meta: {
				'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
				'vscode.telemetryLevel': 'off',
			},
		}));

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			events: telemetryService.events,
		}, {
			telemetryLevel: TelemetryLevel.NONE,
			events: [],
		});
		transport.simulateClose();
		transport.dispose();
	});

	test('forwards authoritative Mission Control client attribution to subscription telemetry', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, undefined, undefined, AgentHostClientConnectionKind.MissionControl));
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION], clientId: 'mc-subscriber', clientInfo: agentsWindowAgentHostClientInfo,
			_meta: { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.Local },
		}));
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await response;
		const local = connectClient('local-subscriber', undefined, editorWindowAgentHostClientInfo);
		const localResponse = waitForResponse(local, 2);
		local.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await localResponse;
		assert.deepStrictEqual(agentService.subscribeTelemetryContexts.map(context => context && ({
			clientId: context.clientId, clientType: context.clientType, connectionKind: context.connectionKind,
			hostLaunchKind: context.hostLaunchKind, isReconnect: context.isReconnect,
		})), [{
			clientId: 'mc-subscriber', clientType: AgentHostClientType.AgentsWindow, connectionKind: AgentHostClientConnectionKind.MissionControl,
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess, isReconnect: false,
		}, undefined]);
	});

	test('uses the launch telemetry level when a legacy client omits telemetry metadata', () => {
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'legacy-client',
			clientInfo: editorWindowAgentHostClientInfo,
		}));

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			eventNames: telemetryService.events.map(event => event.eventName),
		}, {
			telemetryLevel: TelemetryLevel.USAGE,
			eventNames: ['agentHost.clientConnection'],
		});
		transport.simulateClose();
		transport.dispose();
	});

	test('fails closed before reporting the client connection for malformed telemetry metadata', () => {
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'malformed-telemetry-client',
			clientInfo: editorWindowAgentHostClientInfo,
			_meta: { 'vscode.telemetryLevel': 'invalid' },
		}));

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			events: telemetryService.events,
		}, {
			telemetryLevel: TelemetryLevel.NONE,
			events: [],
		});
		transport.simulateClose();
		transport.dispose();
	});

	test('handshake rejects unsupported protocol versions', () => {
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		// Offer a single, deliberately-unsupported version. The server should
		// respond with -32005 and a message naming the offered/supported sets
		// instead of a result.
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: ['0.0.0'],
			clientId: 'client-incompat',
		}));

		const resp = findResponse(transport.sent, 1) as { error?: { code: number; message: string; data?: unknown } } | undefined;
		assert.ok(resp, 'should have sent error response');
		assert.strictEqual(resp.error?.code, AHP_UNSUPPORTED_PROTOCOL_VERSION);
		assert.match(resp.error!.message, /0\.0\.0/);
		assert.match(resp.error!.message, new RegExp(PROTOCOL_VERSION.replace(/\./g, '\\.')));
		// Without the upgrade-socket env var, no _meta should be advertised.
		const data = resp.error!.data as { supportedVersions: string[]; _meta?: { vscodeUpgradeMethod?: string } } | undefined;
		assert.deepStrictEqual({ supportedVersions: data?.supportedVersions, upgrade: data?._meta?.vscodeUpgradeMethod }, {
			supportedVersions: ['1.0.0', '0.10.0', '0.9.0'], upgrade: undefined,
		});

		transport.simulateClose();
		transport.dispose();
	});

	test('handshake leniently picks the highest compatible offered version', () => {
		// Mix an incompatible version with a compatible one — the server
		// must pick the compatible one rather than rejecting on the first
		// unknown entry.
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: ['0.0.0', PROTOCOL_VERSION, '9.9.9'],
			clientId: 'client-lenient',
		}));

		const resp = findResponse(transport.sent, 1) as { result?: InitializeResult } | undefined;
		assert.ok(resp?.result, 'should have negotiated successfully');
		assert.strictEqual(resp.result.protocolVersion, PROTOCOL_VERSION);

		transport.simulateClose();
		transport.dispose();
	});

	for (const kind of [AgentHostTransportKind.MessagePort, AgentHostTransportKind.WebSocket]) {
		test(`negotiates supported caret ranges and 0.10.0 on ${kind} connections, including relay clients`, () => {
			const offered = [['0.9.0'], ['0.9.1'], ['0.10.0'], ['0.9.0', '0.10.0'], ['1.0.0'], ['1.5.0'], ['0.9.0', '0.10.0', '1.5.0', '1.0.0']];
			const negotiated = [false, true].flatMap(relay => offered.map((protocolVersions, index) => {
				const clientId = `compatible-${relay}-${index}`;
				const transport = disposables.add(new MockProtocolTransport(kind, relay ? clientId : undefined));
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions, clientId }));
				const response = findResponse(transport.sent, 1) as { result?: InitializeResult };
				transport.simulateClose();
				return response.result?.protocolVersion;
			}));
			assert.deepStrictEqual(negotiated, [
				'0.9.0', '0.9.1', '0.10.0', '0.10.0', '1.0.0', '1.5.0', '1.5.0',
				'0.9.0', '0.9.1', '0.10.0', '0.10.0', '1.0.0', '1.5.0', '1.5.0',
			]);
		});
	}

	test('handshake reports malformed protocol versions as invalid parameters', () => {
		const transport = disposables.add(new MockProtocolTransport());
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: ['1.0.0', '01.0.0'],
			clientId: 'client-malformed-version',
		}));
		const response = findResponse(transport.sent, 1) as JsonRpcResponse;
		assert.deepStrictEqual(hasKey(response, { error: true }) ? response.error : undefined, {
			code: JsonRpcErrorCodes.InvalidParams,
			message: 'Invalid protocol version: 01.0.0',
		});
		transport.simulateClose();
	});

	test('upgrade method advertised when management socket env var is set', () => {
		const originalEnv = process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET;
		process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET = '/tmp/mock-supervisor.sock';
		disposables.add(toDisposable(() => {
			if (originalEnv === undefined) {
				delete process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET;
			} else {
				process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET = originalEnv;
			}
		}));
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: ['9.9.9'],
			clientId: 'client-incompat-with-cli',
		}));

		const resp = findResponse(transport.sent, 1) as { error?: { code: number; data?: unknown } } | undefined;
		assert.strictEqual(resp?.error?.code, AHP_UNSUPPORTED_PROTOCOL_VERSION);
		const data = resp.error!.data as { _meta?: { vscodeUpgradeMethod?: string } } | undefined;
		assert.strictEqual(data?._meta?.vscodeUpgradeMethod, '_vscodeUpgrade');

		transport.simulateClose();
		transport.dispose();
	});

	test('initialize advertises the upgrade method and build to direct clients only when a managing CLI is present', () => {
		const originalEnv = process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET;
		disposables.add(toDisposable(() => {
			if (originalEnv === undefined) {
				delete process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET;
			} else {
				process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET = originalEnv;
			}
		}));
		const build = { commit: 'host-commit', quality: 'insider', date: '2026-11-19T00:00:00.000Z' };
		const buildServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, buildServer, { build },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const advertised = (clientId: string, relay: boolean) => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, relay ? clientId : undefined));
			buildServer.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId }));
			const { result } = findResponse(transport.sent, 1) as { result: InitializeResult };
			transport.simulateClose();
			return { method: readAgentHostUpgradeMethod(result), build: readAgentHostBuild(result), serverInfo: result.serverInfo?.name };
		};
		delete process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET;
		const withoutCli = advertised('client-without-cli', false);
		process.env.VSCODE_AGENT_HOST_MANAGEMENT_SOCKET = '/tmp/mock-supervisor.sock';
		assert.deepStrictEqual({ withoutCli, direct: advertised('client-direct', false), relay: advertised('client-relay', true) }, {
			withoutCli: { method: undefined, build: undefined, serverInfo: 'vscode-agent-host' },
			direct: { method: '_vscodeUpgrade', build, serverInfo: 'vscode-agent-host' },
			relay: { method: undefined, build: undefined, serverInfo: 'vscode-agent-host' },
		});
	});

	test('_vscodeUpgrade RPC returns MethodNotFound when no supervisor is available', async () => {
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		// Note: NOT going through initialize first — the upgrade method must
		// also be callable pre-handshake.
		const responsePromise = waitForResponse(transport, 42);
		transport.simulateMessage(request(42, '_vscodeUpgrade', {}));

		const resp = await responsePromise as { error?: { code: number; message: string } };
		assert.ok(resp.error, 'should have responded with an error');
		assert.strictEqual(resp.error!.code, -32601 /* MethodNotFound */);

		transport.simulateClose();
		transport.dispose();
	});

	for (const method of ['resolveSessionConfig', 'createSession'] as const) {
		test(`${method} preserves retryable policy errors across JSON-RPC`, async () => {
			const failed = sinon.stub(agentService, method).rejects(new AgentPolicyError('Policy resolution timed out'));
			disposables.add(toDisposable(() => failed.restore()));
			const transport = connectClient('policy-client');
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, method, { channel: method === 'createSession' ? sessionUri : ROOT_STATE_URI, provider: 'copilotcli' }));
			const result = await response;
			assert.ok(hasKey(result, { error: true }));
			assert.deepStrictEqual(JSON.parse(JSON.stringify(result.error)), {
				code: JSON_RPC_INTERNAL_ERROR,
				message: 'Policy resolution timed out',
				data: { _meta: { 'vscode.policyResolutionFailed': true } },
			});
		});
	}

	test('reports a request that selects an unavailable model source\'s model with ModelSourceUnavailable', async () => {
		const failed = sinon.stub(agentService, 'createSession').rejects(new AgentModelSourceUnavailableError('The model is unavailable.'));
		disposables.add(toDisposable(() => failed.restore()));
		const transport = connectClient('model-source-client');
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'createSession', { channel: sessionUri, provider: 'copilotcli' }));
		const result = await response;
		assert.ok(hasKey(result, { error: true }));
		assert.deepStrictEqual(JSON.parse(JSON.stringify(result.error)), { code: AhpErrorCodes.ModelSourceUnavailable, message: 'The model is unavailable.' });
	});

	test('handshake with initialSubscriptions returns snapshots', () => {
		stateManager.createSession(makeSessionSummary());

		const transport = connectClient('client-1', [sessionUri]);

		const resp = findResponse(transport.sent, 1);
		assert.ok(resp);
		const result = (resp as { result: InitializeResult }).result;
		assert.strictEqual(result.snapshots.length, 1);
		assert.strictEqual(result.snapshots[0].resource.toString(), sessionUri.toString());
	});

	test('initial chat subscription includes input checks in both chat and session snapshots', async () => {
		stateManager.createSession(makeSessionSummary());
		const barrier = new DeferredPromise<void>();
		agentService.subscribeBarriers.set(defaultChatUri, barrier);
		const transport = connectClient('input-client', [sessionUri, defaultChatUri]);
		const response = waitForResponse(transport, 1);
		const input = { kind: 'blocked', error: { errorType: 'CodexThreadInUse', message: 'Locked' } } as const;
		stateManager.setSessionMeta(sessionUri, withChatInputState({}, defaultChatUri, input));
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionChatUpdated, chat: defaultChatUri, changes: { interactivity: ChatInteractivity.ReadOnly } });
		await barrier.complete();
		const result = (await response as { result: InitializeResult }).result;
		const chat = result.snapshots.find(snapshot => snapshot.resource === defaultChatUri)?.state as ChatState;
		const session = result.snapshots.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState;
		assert.deepStrictEqual({
			subscribeCalls: agentService.subscribeCalls,
			interactivity: chat.interactivity,
			catalogInteractivity: session.chats[0].interactivity,
			input: readChatInputState(session, defaultChatUri),
		}, {
			subscribeCalls: [{ resource: defaultChatUri, clientId: 'input-client' }],
			interactivity: ChatInteractivity.ReadOnly, catalogInteractivity: ChatInteractivity.ReadOnly, input,
		});
	});

	for (const cached of [false, true]) {
		test(`initial ${cached ? 'cached' : 'uncached'} changeset subscription reads state after subscribing`, async () => {
			stateManager.createSession(makeSessionSummary());
			const changesetUri = buildSessionChangesetUri(sessionUri);
			const barrier = new DeferredPromise<void>();
			agentService.subscribeBarriers.set(changesetUri, barrier);
			if (cached) {
				stateManager.registerChangeset(changesetUri);
				stateManager.dispatchServerAction(changesetUri, {
					type: ActionType.ChangesetFileSet,
					file: {
						id: 'file:///cached.ts',
						edit: { after: { uri: 'file:///cached.ts', content: { uri: 'file:///cached.ts' } }, diff: { added: 1, removed: 0 } },
					},
				});
				stateManager.dispatchServerAction(changesetUri, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
			}

			const transport = connectClient('client-changeset', [changesetUri]);
			const response = waitForResponse(transport, 1);
			const before = findResponse(transport.sent, 1);
			if (cached) {
				stateManager.dispatchServerAction(changesetUri, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Recomputing });
			} else {
				stateManager.registerChangeset(changesetUri);
			}
			barrier.complete();
			const result = (await response as { result: InitializeResult }).result;
			const changeset = result.snapshots[0].state as ChangesetState;

			assert.deepStrictEqual({
				before,
				subscribeCalls: agentService.subscribeCalls,
				snapshot: { status: changeset.status, files: changeset.files.map(file => file.id) },
			}, {
				before: undefined,
				subscribeCalls: [{ resource: changesetUri, clientId: 'client-changeset' }],
				snapshot: { status: cached ? ChangesetStatus.Recomputing : ChangesetStatus.Computing, files: cached ? ['file:///cached.ts'] : [] },
			});
		});
	}

	test('initial annotations subscription waits for persisted state before returning its snapshot', async () => {
		stateManager.createSession(makeSessionSummary());
		const annotationsUri = buildAnnotationsUri(sessionUri);
		const barrier = new DeferredPromise<void>();
		agentService.subscribeBarriers.set(annotationsUri, barrier);
		const transport = connectClient('annotations-client', [sessionUri, annotationsUri]);
		const response = waitForResponse(transport, 1);
		const responseBeforeRestore = findResponse(transport.sent, 1);
		const annotations = {
			annotations: [{
				id: 'comment',
				resource: 'file:///workspace/file.ts',
				origin: { session: sessionUri },
				resolved: false,
				entries: [{ id: 'entry', text: 'Persisted comment' }],
			}],
		};
		stateManager.restoreAnnotations(sessionUri, annotations);
		await barrier.complete();
		const message = await response;
		assert.ok(isJsonRpcResponse(message) && hasKey(message, { result: true }));
		const result = message.result as InitializeResult;
		assert.deepStrictEqual({
			responseBeforeRestore,
			annotationState: result.snapshots.find(snapshot => snapshot.resource === annotationsUri)?.state,
			subscribeCalls: agentService.subscribeCalls,
		}, {
			responseBeforeRestore: undefined,
			annotationState: annotations,
			subscribeCalls: [{ resource: annotationsUri, clientId: 'annotations-client' }],
		});
	});

	test('disconnect during initial annotations loading cancels the subscription', async () => {
		const annotationsUri = buildAnnotationsUri(sessionUri);
		const barrier = new DeferredPromise<void>();
		agentService.subscribeBarriers.set(annotationsUri, barrier);
		const transport = connectClient('annotations-disconnect', [annotationsUri]);
		transport.simulateClose();
		await barrier.complete();
		await handler.whenIdle();
		assert.deepStrictEqual(agentService.unsubscribeCalls, [{ resource: annotationsUri, clientId: 'annotations-disconnect' }]);
	});

	test('automation catalogue accepts URI-equivalent channels', async () => {
		const normalizedCatalogUri = URI.parse(AUTOMATION_CATALOG_URI).toString();
		stateManager.setAutomationCatalogState({ entries: [] });
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const transport = connectClient('automation-client');
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel: normalizedCatalogUri }));
		const subscription = await responsePromise;
		const runResponsePromise = waitForResponse(transport, 3);

		transport.simulateMessage(request(3, 'runAutomation', {
			channel: normalizedCatalogUri,
			automation: 'ahp-automation:/automation-1',
			requestId: 'request-1',
		}));
		const response = await runResponsePromise;
		const subscribeResult = (subscription as { result?: SubscribeResult }).result;

		assert.deepStrictEqual({
			snapshot: subscribeResult?.snapshot,
			requests: agentService.automationRunRequests,
			response: hasKey(response, { result: true }) ? response.result : undefined,
		}, {
			snapshot: {
				resource: normalizedCatalogUri,
				state: { entries: [] },
				fromSeq: stateManager.serverSeq,
			},
			requests: [{
				channel: normalizedCatalogUri,
				automation: 'ahp-automation:/automation-1',
				requestId: 'request-1',
			}],
			response: { resource: 'ahp-automation-run:/run-1' },
		});

		transport.sent.length = 0;
		stateManager.dispatchServerAction(AUTOMATION_CATALOG_URI, {
			type: ActionType.AutomationRemoved,
			resource: 'ahp-automation:/automation-1',
		});
		const action = findNotifications(transport.sent, 'action')[0]?.params as ActionEnvelope | undefined;
		assert.strictEqual(action?.channel, AUTOMATION_CATALOG_URI);
	});

	test('non-relay Automation runs and deletes reach the host service in the order they arrive', () => {
		stateManager.setAutomationCatalogState({ entries: [] });
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const transport = connectClient('automation-order');

		transport.simulateMessage(request(2, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/run', requestId: 'run-1' }));
		transport.simulateMessage(request(3, 'vscode/deleteAutomation', { automation: 'ahp-automation:/delete', deleteHistory: false }));

		assert.deepStrictEqual({
			runs: agentService.automationRunRequests.map(run => run.automation),
			deletes: agentService.deletedAutomations.map(deletion => deletion.resource),
		}, {
			runs: ['ahp-automation:/run'],
			deletes: ['ahp-automation:/delete'],
		});
	});

	const automationModelConfigs: Record<string, JsonPrimitive>[] = [
		{ reasoningEffort: 'high', autoTier: 'intelligence' },
		{ thinkingLevel: 'high', tier: 'intelligence' },
		{ thinkingLevel: 'high', reasoningEffort: 'low', tier: 'intelligence', autoTier: 'efficiency' },
	];
	for (const { clientInfo, config } of [editorWindowAgentHostClientInfo, agentsWindowAgentHostClientInfo, { name: 'mobile-client' }, undefined].flatMap(clientInfo => automationModelConfigs.map(config => ({ clientInfo, config })))) {
		test(`automation model options are adapted at the boundary for ${clientInfo?.name ?? 'unmarked peer'} from ${JSON.stringify(config)}`, async () => {
			const entries: AutomationEntry[] = ['copilotcli', 'claude', undefined].map((provider, index) => ({
				resource: `ahp-automation:/${index}`,
				definition: {
					title: 'Shared automation',
					message: { text: 'Run', origin: { kind: MessageKind.Automation }, model: { id: 'model', config } },
					session: { provider, model: { id: 'model', config } },
					enabled: true,
					triggers: [],
				},
				runs: [],
				operations: [],
				createdAt: '2026-10-01T00:00:00.000Z',
				modifiedAt: '2026-10-01T00:00:00.000Z',
			}));
			stateManager.setAutomationCatalogState({ entries });
			const transport = disposables.add(new MockProtocolTransport());
			server.simulateConnection(transport);
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', {
				clientId: 'automation-alias-client', protocolVersions: [PROTOCOL_VERSION],
				initialSubscriptions: [ROOT_STATE_URI, AUTOMATION_CATALOG_URI], clientInfo,
			}));
			const initialResponse = await initialized;
			assert.ok(hasKey(initialResponse, { result: true }));
			const readEntries = (snapshot: IStateSnapshot | undefined) => {
				assert.ok(snapshot && hasKey(snapshot.state, { entries: true }));
				return snapshot.state.entries;
			};
			const initial = readEntries((initialResponse.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === AUTOMATION_CATALOG_URI));
			transport.sent.length = 0;
			for (const automation of entries) {
				stateManager.dispatchServerAction(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationSet, automation });
			}
			const readActions = (actions: readonly ActionEnvelope[]) => actions.flatMap(envelope => envelope.action.type === ActionType.AutomationSet ? [envelope.action.automation] : []);
			const live = readActions(findNotifications(transport.sent, 'action').map(notification => notification.params as ActionEnvelope));
			const cursor = stateManager.serverSeq;
			transport.simulateClose();
			for (const automation of entries) {
				stateManager.dispatchServerAction(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationSet, automation });
			}
			const replayTransport = disposables.add(new MockProtocolTransport());
			server.simulateConnection(replayTransport);
			const replayed = waitForResponse(replayTransport, 2);
			replayTransport.simulateMessage(request(2, 'reconnect', {
				clientId: 'automation-alias-client', lastSeenServerSeq: cursor, subscriptions: [ROOT_STATE_URI, AUTOMATION_CATALOG_URI],
			}));
			const replayResponse = await replayed;
			assert.ok(hasKey(replayResponse, { result: true }));
			const replay = replayResponse.result as ReconnectResult;
			assert.ok(replay.type === 'replay');
			const subscribed = waitForResponse(replayTransport, 3);
			replayTransport.simulateMessage(request(3, 'subscribe', { channel: AUTOMATION_CATALOG_URI }));
			const subscription = await subscribed;
			assert.ok(hasKey(subscription, { result: true }));
			const vscode = clientInfo?.name === editorWindowAgentHostClientInfo.name || clientInfo?.name === agentsWindowAgentHostClientInfo.name;
			const expectedConfig = vscode ? { thinkingLevel: 'high', tier: 'intelligence' } : { reasoningEffort: 'high', autoTier: 'intelligence' };
			const expected = entries.map(entry => entry.definition.session.provider !== 'copilotcli' ? entry : {
				...entry,
				definition: {
					...entry.definition,
					message: { ...entry.definition.message, model: { id: 'model', config: expectedConfig } },
					session: { ...entry.definition.session, model: { id: 'model', config: expectedConfig } },
				},
			});
			assert.deepStrictEqual({
				initial, live, replay: readActions(replay.actions),
				subscribed: readEntries((subscription.result as SubscribeResult).snapshot),
				authoritative: stateManager.getAutomationCatalogState()?.entries,
			}, {
				initial: expected, live: expected, replay: expected, subscribed: expected, authoritative: entries,
			});
		});
	}

	test('automation catalogue subscription rejects an inactive client before adding it', async () => {
		stateManager.setAutomationCatalogState({ entries: [] });
		let subscriberAdded = false;
		agentService.addSubscriber = () => subscriberAdded = true;
		const target = handler as unknown as {
			_subscribeStateChannel(channel: string, clientId: string, isActive?: () => boolean): Promise<IStateSnapshot>;
		};

		await assert.rejects(
			target._subscribeStateChannel(AUTOMATION_CATALOG_URI, 'inactive-client', () => false),
			/Subscription cancelled/,
		);
		assert.strictEqual(subscriberAdded, false);
	});

	test('handshake retains an initial subscription whose state has not materialized', () => {
		const transport = connectClient('client-1', [defaultChatUri]);
		const response = findResponse(transport.sent, 1) as { result: InitializeResult };
		assert.deepStrictEqual(response.result.snapshots, []);
		transport.sent.length = 0;

		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'hello after restore', '2025-01-01T00:00:00.000Z'));

		const actionMessages = findNotifications(transport.sent, 'action');
		const turnStarted = actionMessages.find(message => {
			const envelope = message.params as unknown as { action?: { type: string } };
			return envelope.action?.type === ActionType.ChatTurnStarted;
		});
		assert.ok(turnStarted, 'should deliver actions after the initially missing state materializes');
	});

	test('ping responds before initialize', async () => {
		const transport = new MockProtocolTransport();
		disposables.add(transport);
		server.simulateConnection(transport);
		const responsePromise = waitForResponse(transport, 7);
		transport.simulateMessage(request(7, 'ping', {}));
		const resp = await responsePromise as { id: number; result: null };

		assert.strictEqual(resp.id, 7);
		assert.strictEqual(resp.result, null);
		transport.simulateClose();
	});

	test('dispose closes a connection before initialize', () => {
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);

		handler.dispose();

		assert.strictEqual(transport.isDisposed, true);
	});

	test('unknown requests return MethodNotFound before and after initialize', () => {
		const transport = new MockProtocolTransport();
		disposables.add(transport);
		server.simulateConnection(transport);

		transport.simulateMessage(request(7, 'notARealMethod', { channel: 'ahp-root://' }));
		transport.simulateMessage(request(8, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'client-1',
		}));
		transport.simulateMessage(request(9, 'notARealMethod', { channel: 'ahp-root://' }));

		assert.deepStrictEqual(
			[findResponse(transport.sent, 7), findResponse(transport.sent, 9)],
			[
				{ jsonrpc: '2.0', id: 7, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: notARealMethod' } },
				{ jsonrpc: '2.0', id: 9, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: notARealMethod' } },
			],
		);
	});

	test('extension methods remain enabled by default', async () => {
		const transport = connectClient('client-extension-default');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 11);

		transport.simulateMessage(request(11, 'shutdown', {}));

		assert.deepStrictEqual({
			response: await responsePromise,
			shutdownCalls: agentService.shutdownCalls,
		}, {
			response: { jsonrpc: '2.0', id: 11, result: null },
			shutdownCalls: 1,
		});
	});

	test('accepted transports advertise TCP and validate connection targets', async () => {
		const transport = connectClient('client-tcp');
		const initialize = findResponse(transport.sent, 1);
		assert.ok(initialize && hasKey(initialize, { result: true }));
		const result = initialize.result as InitializeResult;
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'createTcpConnection', { channel: 'ahp-tcp:/test', host: 'localhost', port: 0 }));
		assert.deepStrictEqual({
			capability: result.tcpConnections,
			response: await response,
		}, {
			capability: {},
			response: { jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Invalid TCP connection target' } },
		});
	});

	for (const relay of ['roots', 'metadata', 'transport'] as const) {
		test(`does not advertise or open TCP connections with relay ${relay}`, async () => {
			const relayServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relayServer,
				relay === 'roots' ? { relayRoots: ['/workspace'] } : relay === 'metadata' ? { relayRootMeta: {} } : {},
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(relay === 'transport'
				? new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'client-tcp-relay', false)
				: new MockProtocolTransport());
			relayServer.simulateConnection(transport);
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'client-tcp-relay' }));
			const initialize = await initialized;
			assert.ok(hasKey(initialize, { result: true }));
			const result = initialize.result as InitializeResult;
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createTcpConnection', { channel: 'ahp-tcp:/test', host: 'localhost', port: 8080 }));
			assert.deepStrictEqual({
				capability: result.tcpConnections,
				response: await response,
			}, {
				capability: undefined,
				response: { jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not available to relay clients: createTcpConnection' } },
			});
		});
	}

	test('serves GitHub environment registration and its status only to direct clients of a configured host', async () => {
		const calls: string[] = [];
		const onDidChangeStatus = disposables.add(new Emitter<IAgentHostGitHubEnvironmentStatus>());
		let status: IAgentHostGitHubEnvironmentStatus = { instanceId: 'instance' };
		const setStatus = (next: IAgentHostGitHubEnvironmentStatus) => {
			status = next;
			onDidChangeStatus.fire(next);
		};
		const githubEnvironment: IProtocolServerGitHubEnvironment = {
			get status() { return status; },
			onDidChangeStatus: onDidChangeStatus.event,
			async register(accountId, credential, name) {
				calls.push(`register ${accountId} ${credential} ${name}`);
				setStatus({ instanceId: 'instance', registration: { accountId, environmentId: 'environment', name: 'Remote' } });
				return { environmentId: 'environment', name: 'Remote' };
			},
			async unregister(accountId) {
				calls.push(`unregister ${accountId}`);
				setStatus({ instanceId: 'instance' });
			},
		};
		const results = [];
		for (const connection of ['direct', 'unconfigured', 'relay roots', 'relay transport'] as const) {
			const connectionServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, connectionServer,
				{
					...(connection !== 'unconfigured' ? { githubEnvironment } : {}),
					...(connection === 'relay roots' ? { relayRoots: ['/workspace'] } : {}),
				},
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const clientId = `client-github-environment-${connection.replace(' ', '-')}`;
			const transport = disposables.add(connection === 'relay transport'
				? new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, false)
				: new MockProtocolTransport());
			connectionServer.simulateConnection(transport);
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId }));
			const initialize = await initialized;
			assert.ok(hasKey(initialize, { result: true }));
			const initialStatus = getAgentHostGitHubEnvironmentStatus(initialize.result as InitializeResult);
			transport.sent.length = 0;
			const responses = [];
			for (const message of [
				request(2, RegisterGitHubEnvironmentExtensionMethod, { accountId: 'account', credential: '' }),
				request(3, RegisterGitHubEnvironmentExtensionMethod, { accountId: 'account', credential: 'token', name: 'nov16' }),
				request(4, UnregisterGitHubEnvironmentExtensionMethod, { accountId: 'account' }),
			]) {
				const response = waitForResponse(transport, responses.length + 2);
				transport.simulateMessage(message);
				responses.push(await response);
			}
			results.push({
				connection,
				status: initialStatus,
				responses: responses.map(response => hasKey(response, { error: true }) ? response.error.code : hasKey(response, { result: true }) ? response.result : undefined),
				// The status change precedes the response to the request that caused it.
				order: transport.sent.flatMap(message => {
					const notification = message as { method?: string; params?: IAgentHostGitHubEnvironmentStatus };
					return isJsonRpcResponse(message) ? [`response ${message.id}`]
						: notification.method === GitHubEnvironmentChangedNotification ? [`changed ${notification.params?.registration?.accountId ?? 'none'}`] : [];
				}),
			});
		}
		const denied = AhpErrorCodes.PermissionDenied;
		const notFound = JsonRpcErrorCodes.MethodNotFound;
		const unserved = { status: undefined, order: ['response 2', 'response 3', 'response 4'] };
		assert.deepStrictEqual({ results, calls }, {
			results: [
				{
					connection: 'direct', status: { instanceId: 'instance' }, responses: [JsonRpcErrorCodes.InvalidParams, { environmentId: 'environment', name: 'Remote' }, null],
					order: ['response 2', 'changed account', 'response 3', 'changed none', 'response 4'],
				},
				{ connection: 'unconfigured', ...unserved, responses: [denied, denied, denied] },
				{ connection: 'relay roots', ...unserved, responses: [notFound, notFound, notFound] },
				{ connection: 'relay transport', ...unserved, responses: [denied, denied, denied] },
			],
			calls: ['register account token nov16', 'unregister account'],
		});
	});

	test('serves a connection channel to each client that may see what it shows, until it unsubscribes or disconnects', async () => {
		const log: string[] = [];
		const emitters = new Map<string, Emitter<IAgentHostConnectionChannelAction>>();
		(agentService as { connectionChannels?: ReadonlyMap<string, IAgentHostConnectionChannelProvider> }).connectionChannels = new Map([['x-test', {
			open: (channel, clientId) => {
				const key = `${channel} ${clientId}`;
				const onDidAction = disposables.add(new Emitter<IAgentHostConnectionChannelAction>());
				emitters.set(key, onDidAction);
				log.push(`open ${key}`);
				return {
					resource: channel === 'x-test:/hidden' ? 'ahp-session:/hidden' : undefined,
					state: { clientId },
					onDidAction: onDidAction.event,
					dispatch: action => log.push(`dispatch ${key} ${action.type}`),
					dispose: () => log.push(`close ${key}`),
				};
			},
		}]]);
		const direct = connectClient('custom-direct');
		const legacy = connectClient('custom-legacy', undefined, editorWindowAgentHostClientInfo);
		const passive = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'custom-passive', true));
		server.simulateConnection(passive);
		passive.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'custom-passive' }));
		const subscribe = async (transport: MockProtocolTransport, id: number, channel: string) => {
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, 'subscribe', { channel }));
			const result = await response;
			return hasKey(result, { error: true }) ? result.error.code : (result as { result: SubscribeResult }).result.snapshot?.state;
		};
		const fromSeq = stateManager.serverSeq;
		const subscribed = [
			await subscribe(direct, 2, 'x-test:/a'),
			await subscribe(legacy, 2, 'x-test:/hidden'),
			await subscribe(passive, 2, 'x-test:/a'),
		];
		const actions = (transport: MockProtocolTransport) => findNotifications(transport.sent, 'action').map(({ params }) => {
			const envelope = params as ActionEnvelope;
			return `${envelope.channel} ${envelope.action.type} ${envelope.serverSeq}`;
		});
		emitters.get('x-test:/a custom-direct')!.fire({ type: 'x-test/changed' });
		for (const transport of [direct, passive]) {
			transport.simulateMessage(notification('dispatchAction', { channel: 'x-test:/a', clientSeq: 1, action: { type: 'x-test/ping' } }));
		}
		direct.simulateMessage(notification('unsubscribe', { channel: 'x-test:/a' }));
		emitters.get('x-test:/a custom-direct')!.fire({ type: 'x-test/changed' });
		// A dispatch on the channel once it is closed is dropped, and never reaches the host's state.
		direct.simulateMessage(notification('dispatchAction', { channel: 'x-test:/a', clientSeq: 2, action: { type: 'x-test/late' } }));
		// Subscribing again continues the channel's sequence, so the client can tell the earlier subscription's actions apart.
		await subscribe(direct, 3, 'x-test:/a');
		emitters.get('x-test:/a custom-direct')!.fire({ type: 'x-test/again' });
		passive.simulateClose();
		const initialize = findResponse(direct.sent, 1) as { readonly result: InitializeResult };
		const resubscribed = findResponse(direct.sent, 3) as { readonly result: SubscribeResult };
		assert.deepStrictEqual({ meta: initialize.result._meta?.['vscode.customChannels'], subscribed, fromSeq: resubscribed.result.snapshot?.fromSeq, direct: actions(direct), passive: actions(passive), log, serverSeq: stateManager.serverSeq - fromSeq }, {
			meta: ['x-test'],
			subscribed: [{ clientId: 'custom-direct' }, AHP_SESSION_NOT_FOUND, { clientId: 'custom-passive' }],
			fromSeq: 1,
			direct: ['x-test:/a x-test/changed 1', 'x-test:/a x-test/again 2'],
			serverSeq: 0,
			passive: [],
			log: [
				'open x-test:/a custom-direct',
				'open x-test:/hidden custom-legacy', 'close x-test:/hidden custom-legacy',
				'open x-test:/a custom-passive',
				'dispatch x-test:/a custom-direct x-test/ping',
				'close x-test:/a custom-direct',
				'open x-test:/a custom-direct',
				'close x-test:/a custom-passive',
			],
		});
	});

	test('serves Dev Tunnel sharing and its status only to relay clients that may act for the host owner', async () => {
		const calls: string[] = [];
		const onDidChangeStatus = disposables.add(new Emitter<IAgentHostDevTunnelStatus>());
		let status: IAgentHostDevTunnelStatus = {};
		const setStatus = (next: IAgentHostDevTunnelStatus) => {
			status = next;
			onDidChangeStatus.fire(next);
		};
		const devTunnel: IProtocolServerDevTunnel = {
			get status() { return status; },
			onDidChangeStatus: onDidChangeStatus.event,
			async share(checkAuthorization) {
				checkAuthorization();
				calls.push('share');
				setStatus({ tunnel: { name: 'laptop', tunnelId: 'tunnel' } });
				return { name: 'laptop', tunnelId: 'tunnel' };
			},
			async stop(checkAuthorization) {
				checkAuthorization();
				calls.push('stop');
				setStatus({});
			},
			async requestSignIn(checkAuthorization) {
				checkAuthorization();
				calls.push('signIn');
			},
		};
		const results = [];
		for (const connection of ['direct', 'relay roots', 'passive relay', 'relay', 'GitHub environment relay'] as const) {
			const connectionServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, connectionServer,
				{
					devTunnel,
					...(connection === 'relay roots' ? { relayRoots: ['/workspace'] } : {}),
					// Mission Control's relay for a GitHub environment, which seals credentials.
					...(connection === 'GitHub environment relay' ? { relayRootMeta: { 'copilot.encryptionKeys': [] } } : {}),
				},
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const clientId = `client-dev-tunnel-${connection.replaceAll(' ', '-')}`;
			const transport = disposables.add(connection === 'direct'
				? new MockProtocolTransport()
				: new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, connection === 'passive relay'));
			connectionServer.simulateConnection(transport);
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId }));
			const initialize = await initialized;
			assert.ok(hasKey(initialize, { result: true }));
			const initialStatus = getAgentHostDevTunnelStatus(initialize.result as InitializeResult);
			transport.sent.length = 0;
			const responses = [];
			for (const message of [request(2, ShareDevTunnelExtensionMethod, {}), request(3, StopDevTunnelExtensionMethod, {}), request(4, RequestDevTunnelSignInExtensionMethod, {})]) {
				const response = waitForResponse(transport, responses.length + 2);
				transport.simulateMessage(message);
				responses.push(await response);
			}
			results.push({
				connection,
				status: initialStatus,
				responses: responses.map(response => hasKey(response, { error: true }) ? response.error.code : hasKey(response, { result: true }) ? response.result : undefined),
				// The status change precedes the response to the request that caused it.
				order: transport.sent.flatMap(message => {
					const notification = message as { method?: string; params?: IAgentHostDevTunnelStatus };
					return isJsonRpcResponse(message) ? [`response ${message.id}`]
						: notification.method === DevTunnelChangedNotification ? [`changed ${notification.params?.tunnel?.name ?? 'none'}`] : [];
				}),
			});
		}
		const unserved = { status: undefined, order: ['response 2', 'response 3', 'response 4'] };
		const served = { status: {}, responses: [{ name: 'laptop', tunnelId: 'tunnel' }, null, null], order: ['changed laptop', 'response 2', 'changed none', 'response 3', 'response 4'] };
		assert.deepStrictEqual({ results, calls }, {
			results: [
				{ connection: 'direct', ...unserved, responses: [AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied] },
				{ connection: 'relay roots', ...unserved, responses: [JsonRpcErrorCodes.MethodNotFound, JsonRpcErrorCodes.MethodNotFound, JsonRpcErrorCodes.MethodNotFound] },
				{ connection: 'passive relay', ...unserved, responses: [JsonRpcErrorCodes.InvalidRequest, JsonRpcErrorCodes.InvalidRequest, JsonRpcErrorCodes.InvalidRequest] },
				{ connection: 'relay', ...served },
				{ connection: 'GitHub environment relay', ...served },
			],
			calls: ['share', 'stop', 'signIn', 'share', 'stop', 'signIn'],
		});
	});

	test('collects Agent Host debug logs through the extension request', async () => {
		const transport = connectClient('client-debug-logs');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 12);
		agentService.chatOwners.set(buildChatUri('copilotcli:/session-1', 'peer-1'), 'copilotcli:/session-1');

		transport.simulateMessage(request(12, 'vscode/collectAgentHostDebugLogs', {
			session: 'copilotcli:/session-1',
			chat: buildChatUri('copilotcli:/session-1', 'peer-1'),
			kind: 'archive',
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.collectDebugLogsCalls,
		}, {
			response: {
				jsonrpc: '2.0',
				id: 12,
				result: { kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true, size: 1024, uncompressedSize: 2048, entries: [{ path: 'agenthost.log', size: 2048 }] },
			},
			calls: [{ session: 'copilotcli:/session-1', chat: buildChatUri('copilotcli:/session-1', 'peer-1'), kind: 'archive' }],
		});
	});

	test('only the originating client can cancel a pending debug-log collection', async () => {
		const owner = connectClient('debug-log-owner');
		const other = connectClient('debug-log-other');
		const finished = new DeferredPromise<Awaited<ReturnType<typeof agentService.collectDebugLogs>>>();
		const cancelled: string[] = [];
		const collect = sinon.stub(agentService, 'collectDebugLogs').returns(finished.p);
		sinon.stub(agentService, 'cancelDebugLogs').callsFake(async progressToken => { cancelled.push(progressToken); });
		const collectionResponse = waitForResponse(owner, 80);
		owner.simulateMessage(request(80, 'vscode/collectAgentHostDebugLogs', { kind: 'archive', progressToken: 'export-progress' }));

		const denied = waitForResponse(other, 81);
		other.simulateMessage(request(81, 'vscode/cancelAgentHostDebugLogs', { progressToken: 'export-progress' }));
		const allowed = waitForResponse(owner, 82);
		owner.simulateMessage(request(82, 'vscode/cancelAgentHostDebugLogs', { progressToken: 'export-progress' }));
		assert.deepStrictEqual({
			denied: await denied,
			allowed: await allowed,
			cancelled,
			progressToken: collect.firstCall.args[3],
		}, {
			denied: { jsonrpc: '2.0', id: 81, error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Unknown debug-log collection' } },
			allowed: { jsonrpc: '2.0', id: 82, result: null },
			cancelled: ['export-progress'],
			progressToken: 'export-progress',
		});
		finished.complete({ kind: 'archive', resource: URI.file('/tmp/logs.zip'), providerLogsIncluded: true, size: 10, uncompressedSize: 10, entries: [] });
		await collectionResponse;
	});
	test('gets an Agent Host session state file through the extension request', async () => {
		const transport = connectClient('client-session-state-file');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 17);
		const chat = buildChatUri('copilotcli:/session-1', 'peer-1');
		agentService.chatOwners.set(chat, 'copilotcli:/session-1');

		transport.simulateMessage(request(17, 'vscode/getAgentHostSessionStateFile', {
			session: 'copilotcli:/session-1',
			chat,
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.getSessionStateFileCalls,
		}, {
			response: {
				jsonrpc: '2.0',
				id: 17,
				result: { resource: 'file:///state/sdk-session/events.jsonl' },
			},
			calls: [{ session: 'copilotcli:/session-1', chat }],
		});
	});

	for (const { enabled, passive } of [{ enabled: true, passive: false }, { enabled: false, passive: false }, { enabled: true, passive: true }]) {
		test(`relay chat state files with extension methods ${enabled ? 'enabled' : 'disabled'} on ${passive ? 'passive' : 'active'} connections`, async () => {
			const relay = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { allowExtensionMethods: enabled, relayRootMeta: {} },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'state-file-relay', passive));
			transport.relayAuthenticated = true;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'state-file-relay' }));
			const initialized = findResponse(transport.sent, 1);
			assert.ok(initialized && hasKey(initialized, { result: true }));
			const session = 'copilotcli:/session-1';
			const chat = buildChatUri(session, 'peer-1');
			agentService.chatOwners.set(chat, session);
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'vscode/getAgentHostSessionStateFile', { session, chat }));

			assert.deepStrictEqual({
				supported: supportsAgentHostChatStateFile(initialized.result as InitializeResult),
				response: await response,
				calls: agentService.getSessionStateFileCalls,
			}, {
				supported: enabled && !passive,
				response: enabled && !passive
					? { jsonrpc: '2.0', id: 2, result: { resource: 'file:///state/sdk-session/events.jsonl' } }
					: {
						jsonrpc: '2.0', id: 2, error: {
							code: passive ? JsonRpcErrorCodes.InvalidRequest : JsonRpcErrorCodes.MethodNotFound,
							message: passive
								? 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.'
								: 'Method not found: vscode/getAgentHostSessionStateFile',
						}
					},
				calls: enabled && !passive ? [{ session, chat }] : [],
			});
		});
	}

	test('advertises host wire-log resources without enabling host-management methods', async () => {
		const localServer = disposables.add(new MockProtocolServer());
		const directory = URI.file('/logs/mission-control/ahp');
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { allowExtensionMethods: false, relayRoots: ['/workspace'], ahpLogDirectory: directory },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport());
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'wire-client' }));
		const initialize = findResponse(transport.sent, 1);
		assert.ok(initialize && hasKey(initialize, { result: true }));
		const rejected = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'vscode/collectAgentHostDebugLogs', { kind: 'archive' }));
		const response = await rejected;
		assert.deepStrictEqual({
			directory: readAgentHostAhpLogDirectory(initialize.result as InitializeResult)?.toString(),
			error: hasKey(response, { error: true }) ? response.error.code : undefined,
		}, { directory: directory.toString(), error: JsonRpcErrorCodes.MethodNotFound });
	});

	test('first-response diagnostics are opt-in, validated and content-free on the extension bridge', async () => {
		const calls: IAgentHostFirstResponseDiagnostic[] = [];
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService,
			{ ...NullAgentHostOTelService, diagnosticsEnabled: true, emitFirstResponse: diagnostic => calls.push(diagnostic) },
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = new MockProtocolTransport();
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'timing-client' }));
		const initialize = findResponse(transport.sent, 1);
		assert.ok(initialize && hasKey(initialize, { result: true }));
		assert.strictEqual(supportsAgentHostTiming(initialize.result as InitializeResult), true);
		assert.strictEqual(supportsAgentHostCopilotExtensions(initialize.result as InitializeResult), false);
		assert.strictEqual(supportsAgentHostTiming(undefined), false);
		assert.strictEqual(supportsAgentHostTiming({ ...(initialize.result as InitializeResult), _meta: { 'vscode.agentHostTiming': 'true' } }), false);
		const diagnostic: IAgentHostFirstResponseDiagnostic = {
			requestId: 'request-1', provider: 'copilot', connectionKind: AgentHostClientConnectionKind.WebPubSub, outcome: 'notDispatched',
			sessionTurnKind: 'unknown', invocationKind: 'unknown', trustInteractionRequired: true,
			totalElapsedMs: 0, hasResponseText: false,
		};
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'vscode/reportAgentHostFirstResponse', { ...diagnostic, prompt: 'private', path: 'private' }));
		await response;
		const invalid = waitForResponse(transport, 3);
		transport.simulateMessage(request(3, 'vscode/reportAgentHostFirstResponse', { ...diagnostic, totalElapsedMs: 'not numeric' }));
		assert.ok(hasKey(await invalid, { error: true }));
		const invalidConnectionKind = waitForResponse(transport, 4);
		transport.simulateMessage(request(4, 'vscode/reportAgentHostFirstResponse', { ...diagnostic, connectionKind: 'private-environment-id' }));
		assert.ok(hasKey(await invalidConnectionKind, { error: true }));
		const legacy = { ...diagnostic };
		delete legacy.connectionKind;
		const legacyResponse = waitForResponse(transport, 5);
		transport.simulateMessage(request(5, 'vscode/reportAgentHostFirstResponse', legacy));
		await legacyResponse;
		assert.deepStrictEqual(calls, [diagnostic, legacy]);

		const disabled = connectClient('timing-disabled');
		const disabledInitialize = findResponse(disabled.sent, 1);
		assert.ok(disabledInitialize && hasKey(disabledInitialize, { result: true }));
		assert.strictEqual(supportsAgentHostTiming(disabledInitialize.result as InitializeResult), false);
		const ignored = waitForResponse(disabled, 2);
		disabled.simulateMessage(request(2, 'vscode/reportAgentHostFirstResponse', diagnostic));
		await ignored;
		assert.deepStrictEqual(calls, [diagnostic, legacy]);
	});

	test('UI timing bridge allowlists payloads, rejects invalid durations and drains the exporter', async () => {
		const calls: unknown[] = [];
		let flushed = 0;
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService,
			{
				...NullAgentHostOTelService, diagnosticsEnabled: true,
				emitUserInteraction: timing => calls.push(timing), flush: async () => { flushed++; }
			},
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = new MockProtocolTransport();
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'ui-timing' }));
		const timing = {
			schemaVersion: 1, rendererId: 'renderer', interactionOrdinal: 1,
			result: 'hidden', requestPhase: 'unknown', timeToTermination: 0, windowVisible: false, windowFocused: false,
		};
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'vscode/reportChatUserInteraction', { ...timing, prompt: 'private', path: 'private' }));
		await response;
		assert.deepStrictEqual(calls, [timing]);
		assert.strictEqual(flushed, 1);
		const invalid = waitForResponse(transport, 3);
		transport.simulateMessage(request(3, 'vscode/reportChatUserInteraction', { ...timing, timeToTermination: -1 }));
		assert.ok(hasKey(await invalid, { error: true }));
		assert.strictEqual(calls.length, 1);
	});

	for (const peer of [buildChatUri('ahp-session:/saved', 'peer'), 'ahp-chat:/saved-peer', `${buildDefaultChatUri('ahp-session:/saved')}?generation%3Drestored`]) {
		test(`advertises and routes saved chat reads with exact URI identity ${peer}`, async () => {
			const calls: string[][] = [];
			const service: IAgentService = agentService;
			service.readSavedChat = async (session, chat) => {
				calls.push([session.toString(), chat?.toString() ?? 'default']);
				return { session, chat: chat ?? URI.parse(buildDefaultChatUri(session)), provider: 'claude', identity: 'saved-identity', availability: { kind: 'available' }, title: 'Saved chat', turns: [], workspace: { kind: 'folder', workingDirectories: [URI.file('/saved')] } };
			};
			const transport = connectClient('saved-chat');
			const initialized = findResponse(transport.sent, 1);
			assert.ok(initialized && hasKey(initialized, { result: true }));
			const pending = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/readSavedChat', { session: 'ahp-session:/saved', chat: peer }));
			assert.deepStrictEqual({
				supported: supportsAgentHostSavedChat(initialized.result as InitializeResult),
				oldHost: supportsAgentHostSavedChat({ ...(initialized.result as InitializeResult), _meta: {} }),
				response: await pending,
				calls,
				created: agentService.createSessionConfigs,
				actions: agentService.handledActions,
			}, {
				supported: true, oldHost: false,
				response: { jsonrpc: '2.0', id: 20, result: { session: 'ahp-session:/saved', chat: peer, provider: 'claude', identity: 'saved-identity', availability: { kind: 'available' }, title: 'Saved chat', turns: [], workspace: { kind: 'folder', workingDirectories: [URI.file('/saved').toString()] } } },
				calls: [['ahp-session:/saved', peer]], created: [], actions: [],
			});
		});
	}

	test('rejects invalid saved chat requests before reading storage', async () => {
		const service: IAgentService = agentService;
		service.readSavedChat = async () => { assert.fail('Invalid identity reached saved storage'); };
		const transport = connectClient('saved-chat-invalid');
		for (const [index, params] of [
			undefined, {}, { session: 'plain-text' }, { session: 'ahp-session://remote/saved' },
			{ session: 'ahp-session:/saved', chat: 1 }, { session: 'ahp-session:/saved', chat: 'invalid' },
			{ session: 'ahp-session:/saved', chat: 'file:///saved' },
			{ session: 'ahp-session:/saved', chat: `${buildDefaultChatUri('ahp-session:/saved')}#fragment` },
		].entries()) {
			const pending = waitForResponse(transport, 20 + index);
			transport.simulateMessage(request(20 + index, 'vscode/readSavedChat', params));
			const response = await pending;
			assert.ok(hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams);
		}
	});

	test('local data-plane saved chat reads work with host-control extensions disabled', async () => {
		const calls: string[] = [];
		const service: IAgentService = agentService;
		service.readSavedChat = async session => {
			calls.push(session.toString());
			return { session, chat: URI.parse(buildDefaultChatUri(session)), provider: 'claude', identity: 'saved-identity', availability: { kind: 'available' }, title: 'Saved history', turns: [], workspace: { kind: 'none' } };
		};
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess, allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = new MockProtocolTransport(AgentHostTransportKind.MessagePort);
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'saved-local-data-plane' }));
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const historyResponse = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/readSavedChat', { session: 'ahp-session:/saved' }));
		const shutdownResponse = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, 'shutdown'));
		assert.deepStrictEqual({
			supported: supportsAgentHostSavedChat(initialized.result as InitializeResult),
			history: await historyResponse,
			shutdown: await shutdownResponse,
			calls,
			shutdownCalls: agentService.shutdownCalls,
		}, {
			supported: true,
			history: { jsonrpc: '2.0', id: 20, result: { session: 'ahp-session:/saved', chat: buildDefaultChatUri('ahp-session:/saved'), provider: 'claude', identity: 'saved-identity', availability: { kind: 'available' }, title: 'Saved history', turns: [], workspace: { kind: 'none' } } },
			shutdown: { jsonrpc: '2.0', id: 21, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: shutdown' } },
			calls: ['ahp-session:/saved'],
			shutdownCalls: 0,
		});
	});

	for (const mode of ['unsupported', 'relay'] as const) {
		test(`does not expose saved chat history to ${mode} clients`, async () => {
			const service: IAgentService = agentService;
			if (mode !== 'unsupported') {
				service.readSavedChat = async () => { assert.fail('Blocked client reached saved storage'); };
			}
			const localServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, localServer, { allowExtensionMethods: mode === 'relay' },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = new MockProtocolTransport(AgentHostTransportKind.Unknown, mode === 'relay' ? `saved-${mode}` : undefined);
			localServer.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: `saved-${mode}` }));
			const initialized = findResponse(transport.sent, 1);
			assert.ok(initialized && hasKey(initialized, { result: true }));
			const pending = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/readSavedChat', { session: 'ahp-session:/saved' }));
			assert.deepStrictEqual({ supported: supportsAgentHostSavedChat(initialized.result as InitializeResult), response: await pending }, {
				supported: false,
				response: { jsonrpc: '2.0', id: 20, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: vscode/readSavedChat' } },
			});
		});
	}

	test('advertises and routes exact saved chat completion without creating or dispatching', async () => {
		const calls: string[][] = [];
		const service: IAgentService = agentService;
		service.completeSavedChatContinuation = async request => {
			calls.push([request.session.toString(), request.chat.toString(), request.identity, request.destination.toString()]);
			return { archived: true };
		};
		const transport = connectClient('saved-completion');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const initialization = vObj({ protocolVersion: vString(), serverSeq: vNumber(), _meta: vObj({ 'vscode.completeSavedChatContinuation': vBoolean() }) }).validate(initialized.result);
		assert.ok(!initialization.error);
		const pending = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/completeSavedChatContinuation', { session: 'ahp-session:/saved', chat: 'ahp-chat:/exact-peer', identity: 'read-identity', destination: 'ahp-session:/copilot' }));
		assert.deepStrictEqual({
			supported: supportsAgentHostSavedChatContinuation({ ...initialization.content, snapshots: [] }),
			oldHost: supportsAgentHostSavedChatContinuation({ ...initialization.content, snapshots: [], _meta: {} }),
			response: await pending, calls, created: agentService.createSessionConfigs, actions: agentService.handledActions,
		}, {
			supported: true, oldHost: false, response: { jsonrpc: '2.0', id: 20, result: { archived: true } },
			calls: [['ahp-session:/saved', 'ahp-chat:/exact-peer', 'read-identity', 'ahp-session:/copilot']], created: [], actions: [],
		});
	});

	test('rejects invalid saved completion identities before changing storage', async () => {
		const service: IAgentService = agentService;
		service.completeSavedChatContinuation = async () => { assert.fail('Invalid completion reached storage'); };
		const transport = connectClient('invalid-completion');
		const valid = { session: 'ahp-session:/saved', chat: 'ahp-chat:/exact', identity: 'read-identity', destination: 'ahp-session:/copilot' };
		for (const [index, params] of [
			{}, { ...valid, identity: '' }, { ...valid, chat: 'file:///saved' },
			{ ...valid, chat: 'ahp-chat:/exact#fragment' }, { ...valid, destination: 'ahp-session://remote/copy' },
		].entries()) {
			const pending = waitForResponse(transport, 20 + index);
			transport.simulateMessage(request(20 + index, 'vscode/completeSavedChatContinuation', params));
			const response = await pending;
			assert.ok(hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams);
		}
	});

	for (const relay of [false, true]) {
		test(`saved completion capability is absent for ${relay ? 'relay' : 'unsupported'} connections`, async () => {
			const service: IAgentService = agentService;
			if (relay) {
				service.completeSavedChatContinuation = async () => { assert.fail('Relay completion reached storage'); };
			}
			const server = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, server, { allowExtensionMethods: false },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = new MockProtocolTransport(AgentHostTransportKind.Unknown, relay ? 'completion-relay' : undefined);
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: relay ? 'completion-relay' : 'completion-client' }));
			const initialized = findResponse(transport.sent, 1);
			assert.ok(initialized && hasKey(initialized, { result: true }));
			const initialization = vObj({ protocolVersion: vString(), serverSeq: vNumber(), _meta: vObj({ 'vscode.completeSavedChatContinuation': vOptionalProp(vBoolean()) }) }).validate(initialized.result);
			assert.ok(!initialization.error);
			const pending = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/completeSavedChatContinuation', { session: 'ahp-session:/saved', chat: 'ahp-chat:/exact', identity: 'read', destination: 'ahp-session:/copy' }));
			assert.deepStrictEqual({ supported: supportsAgentHostSavedChatContinuation({ ...initialization.content, snapshots: [] }), response: await pending }, {
				supported: false, response: { jsonrpc: '2.0', id: 20, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: vscode/completeSavedChatContinuation' } },
			});
		});
	}

	test('advertises and routes automation history deletion with opaque session identity', async () => {
		const transport = connectClient('client-delete-automation');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const result = initialized.result as InitializeResult;
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/deleteAutomation', {
			automation: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['ahp-session://tenant/opaque'], requestId: 'delete-request',
		}));
		const acknowledgement = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, 'vscode/acknowledgeAutomationDeletion', { requestId: 'delete-request' }));
		assert.deepStrictEqual({
			supported: supportsAgentHostAutomationHistory(result),
			receipts: supportsAgentHostAutomationHistoryReceipts(result),
			deletionState: supportsAgentHostAutomationHistoryDeletionState(result),
			legacy: supportsAgentHostAutomationHistory({ ...result, _meta: undefined }),
			legacyClient: {
				history: supportsAgentHostAutomationHistory({ ...result, _meta: { 'vscode.automationHistory': true } }),
				receipts: supportsAgentHostAutomationHistoryReceipts({ ...result, _meta: { 'vscode.automationHistory': true } }),
				deletionState: supportsAgentHostAutomationHistoryDeletionState({ ...result, _meta: { 'vscode.automationHistory': true } }),
			},
			response: await response,
			deleted: agentService.deletedAutomations,
		}, {
			supported: true, receipts: true, deletionState: true, legacy: false,
			legacyClient: { history: true, receipts: false, deletionState: false },
			response: { jsonrpc: '2.0', id: 20, result: ['ahp-session://tenant/opaque'] },
			deleted: [{ resource: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['ahp-session://tenant/opaque'], requestId: 'delete-request' }],
		});
		assert.deepStrictEqual({ response: await acknowledgement, requests: agentService.acknowledgedAutomationDeletions }, {
			response: { jsonrpc: '2.0', id: 21, result: null },
			requests: ['delete-request'],
		});
	});

	test('rejects Automation history deletion methods with scoped relay credentials', async () => {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ scopedRelayCredentials: true, relayRootMeta: {}, defaultDirectory: URI.file('/home/testuser').toString() },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'scoped-relay', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'scoped-relay', protocolVersions: [PROTOCOL_VERSION] }));

		for (const [id, method, params] of [
			[20, 'vscode/deleteAutomation', { automation: 'ahp-automation:/a', deleteHistory: true }],
			[21, 'vscode/acknowledgeAutomationDeletion', { requestId: 'delete-request' }],
		] as const) {
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, method, params));
			const message = await response;
			assert.ok(isJsonRpcResponse(message) && hasKey(message, { error: true }));
			assert.strictEqual(message.error.code, AhpErrorCodes.PermissionDenied);
		}
		assert.deepStrictEqual({
			deletions: agentService.deletedAutomations,
			acknowledgements: agentService.acknowledgedAutomationDeletions,
		}, { deletions: [], acknowledgements: [] });
	});

	test('scoped relay owners manage Automations within granted directories when runs use host credentials', async () => {
		setGitHubEnvironmentAutomations(stateManager, true);
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const granted = join(process.cwd(), 'src');
		const definition = (directories: readonly string[], extra?: { target?: { kind: AutomationTargetKind.Chat; session: string; chat: string }; _meta?: Record<string, unknown> }) => ({
			title: 'Daily summary',
			message: { text: 'Summarize the repository.', origin: { kind: MessageKind.Automation } },
			session: { workingDirectories: directories.map(directory => URI.file(directory).toString()) },
			enabled: true,
			triggers: [],
			...extra,
		});
		const entry = (resource: string, directory: string): AutomationEntry => ({
			resource, definition: definition([directory]), runs: [], operations: [],
			createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
		});
		stateManager.setAutomationCatalogState({ entries: [entry('ahp-automation:/granted', join(granted, 'vs')), entry('ahp-automation:/host-only', join(process.cwd(), 'build'))] });
		const relay = disposables.add(new MockProtocolServer());
		const handler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {}, relayResourceRoots: () => [granted], defaultDirectory: URI.file(join(granted, 'vs')).toString() },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const connect = (clientId: string, owner: string | undefined) => {
			const transport = disposables.add(new class extends MockProtocolTransport {
				override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
					return { resource: 'https://api.github.com', owner, authenticated: true };
				}
			}(AgentHostTransportKind.WebSocket, clientId, false));
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			return transport;
		};
		const owner = connect('scoped-owner', '123');
		const anonymous = connect('scoped-anonymous', undefined);
		await handler.whenIdle();
		let clientSeq = 0;
		const dispatch = (transport: MockProtocolTransport, action: ClientAutomationAction) =>
			transport.simulateMessage(notification('dispatchAction', { channel: AUTOMATION_CATALOG_URI, clientSeq: ++clientSeq, action }));
		const create = (transport: MockProtocolTransport, resource: string, value: ReturnType<typeof definition>) =>
			dispatch(transport, { type: ActionType.AutomationCreateRequested, resource, definition: value });
		const inside = join(granted, 'vs');
		create(owner, 'ahp-automation:/inside', definition([inside]));
		create(owner, 'ahp-automation:/outside', definition([join(process.cwd(), 'build')]));
		create(owner, 'ahp-automation:/folderless', definition([]));
		create(owner, 'ahp-automation:/chat', definition([inside], { target: { kind: AutomationTargetKind.Chat, session: 'ahp-session:/existing', chat: 'ahp-chat:/existing' } }));
		create(owner, 'ahp-automation:/scheduled-chat', definition([inside], { _meta: { 'vscode.scheduledChat': { conversation: { session: 'ahp-session:/existing', chat: 'ahp-chat:/existing' } } } }));
		create(anonymous, 'ahp-automation:/anonymous', definition([inside]));
		const withAttachments = (attachments: Message['attachments']) => {
			const value = definition([inside]);
			return { ...value, message: { ...value.message, attachments } };
		};
		create(owner, 'ahp-automation:/granted-attachment', withAttachments([
			{ type: MessageAttachmentKind.Resource, label: 'readme', uri: URI.file(join(inside, 'README.md')).toString() },
			{ type: MessageAttachmentKind.EmbeddedResource, label: 'image', data: 'AA==', contentType: 'image/png' },
		]));
		create(owner, 'ahp-automation:/outside-attachment', withAttachments([{ type: MessageAttachmentKind.Resource, label: 'secret', uri: URI.file(join(process.cwd(), 'build', 'secret.txt')).toString() }]));
		create(owner, 'ahp-automation:/chat-attachment', withAttachments([{ type: MessageAttachmentKind.Chat, label: 'chat', resource: 'ahp-chat:/existing' }]));
		dispatch(owner, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/granted', changes: { message: withAttachments([{ type: MessageAttachmentKind.Resource, label: 'secret', uri: URI.file(join(process.cwd(), 'build', 'secret.txt')).toString() }]).message } });
		dispatch(owner, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/granted', changes: { title: 'Renamed' } });
		dispatch(owner, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/host-only', changes: { title: 'Renamed' } });
		dispatch(owner, { type: ActionType.AutomationRemoved, resource: 'ahp-automation:/host-only' });
		owner.simulateMessage(request(10, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: 'run-1' }));
		owner.simulateMessage(request(11, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/host-only', requestId: 'run-2' }));
		owner.simulateMessage(request(12, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true }));
		owner.simulateMessage(request(13, 'vscode/deleteAutomation', { automation: 'ahp-automation:/host-only', deleteHistory: true }));
		anonymous.simulateMessage(request(14, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: 'run-3' }));
		await handler.whenIdle();
		const initialize = findResponse(owner.sent, 1);
		const responseOf = (transport: MockProtocolTransport, id: number) => {
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.code : response && hasKey(response, { result: true }) ? 'ok' : undefined;
		};
		assert.deepStrictEqual({
			advertised: initialize && hasKey(initialize, { result: true }) ? (initialize.result as InitializeResult).automations : undefined,
			autonomous: initialize && hasKey(initialize, { result: true }) ? supportsAgentHostAutonomousAutomations(initialize.result as InitializeResult) : undefined,
			handled: agentService.handledActions.map(action => `${action.type} ${hasKey(action, { resource: true }) ? action.resource : ''}`),
			runs: [responseOf(owner, 10), responseOf(owner, 11), responseOf(anonymous, 14)],
			deletions: [responseOf(owner, 12), responseOf(owner, 13)],
		}, {
			advertised: { create: {}, schedules: {}, runCancellation: {} },
			autonomous: true,
			// A workspace-less target is not silently saved as the host's default folder.
			handled: [`${ActionType.AutomationCreateRequested} ahp-automation:/inside`, `${ActionType.AutomationCreateRequested} ahp-automation:/granted-attachment`, `${ActionType.AutomationUpdateRequested} ahp-automation:/granted`],
			runs: ['ok', AhpErrorCodes.PermissionDenied, AHP_AUTH_REQUIRED],
			deletions: ['ok', AhpErrorCodes.PermissionDenied],
		});
	});

	test('advertises Automations to relays only when they run with host credentials', async () => {
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		let lanes = 0;
		const initialize = async (config: IProtocolServerConfig | undefined) => {
			let response: Promise<ProtocolMessage>;
			if (config) {
				const relay = disposables.add(new MockProtocolServer());
				disposables.add(new ProtocolServerHandler(
					agentService, stateManager, relay, config,
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
					new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
					proxyResolver, NullAgentHostClientForwardingService,
				));
				const clientId = `relay-lane-${++lanes}`;
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, false));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				response = waitForResponse(transport, 1);
				transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			} else {
				const transport = new MockProtocolTransport();
				server.simulateConnection(transport);
				response = waitForResponse(transport, 1);
				transport.simulateMessage(request(1, 'initialize', { clientId: 'direct-client', protocolVersions: [PROTOCOL_VERSION] }));
			}
			const message = await response;
			if (!hasKey(message, { result: true })) {
				return { error: JSON.stringify(message) };
			}
			const result = message.result as InitializeResult;
			return {
				automations: result.automations !== undefined,
				autonomous: supportsAgentHostAutonomousAutomations(result),
				history: supportsAgentHostAutomationHistory(result),
			};
		};
		const scopedHostCredentials = { scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {} } satisfies IProtocolServerConfig;
		setGitHubEnvironmentAutomations(stateManager, undefined);
		const hostOptInAbsent = await initialize(scopedHostCredentials);
		setGitHubEnvironmentAutomations(stateManager, false);
		const hostOptInOff = await initialize(scopedHostCredentials);
		const directOptInOff = await initialize(undefined);
		setGitHubEnvironmentAutomations(stateManager, true);
		assert.deepStrictEqual({
			direct: await initialize(undefined),
			directOptInOff,
			scopedClientCredentials: await initialize({ scopedRelayCredentials: true, relayRootMeta: {} }),
			hostOptInAbsent,
			hostOptInOff,
			scopedHostCredentials: await initialize(scopedHostCredentials),
			rootOnlyHostCredentials: await initialize({ scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRoots: [process.cwd()] }),
		}, {
			direct: { automations: true, autonomous: true, history: true },
			directOptInOff: { automations: true, autonomous: true, history: true },
			scopedClientCredentials: { automations: false, autonomous: false, history: false },
			hostOptInAbsent: { automations: false, autonomous: false, history: false },
			hostOptInOff: { automations: false, autonomous: false, history: false },
			scopedHostCredentials: { automations: true, autonomous: true, history: true },
			rootOnlyHostCredentials: { automations: false, autonomous: false, history: false },
		});
	});

	test('a host turning off GitHub Environments Automations denies further relay requests, and relays cannot turn it on', async () => {
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const granted = join(process.cwd(), 'src');
		stateManager.setAutomationCatalogState({
			entries: [{
				resource: 'ahp-automation:/granted',
				definition: { title: 'Daily summary', message: { text: 'Summarize.', origin: { kind: MessageKind.Automation } }, session: { workingDirectories: [URI.file(join(granted, 'vs')).toString()] }, enabled: true, triggers: [] },
				runs: [], operations: [], createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
			}],
		});
		setGitHubEnvironmentAutomations(stateManager, true);
		const relay = disposables.add(new MockProtocolServer());
		const handler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {}, relayResourceRoots: () => [granted] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new class extends MockProtocolTransport {
			override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
				return { resource: 'https://api.github.com', owner: '123', authenticated: true };
			}
		}(AgentHostTransportKind.WebSocket, 'relay-owner', false));
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-owner', protocolVersions: [PROTOCOL_VERSION] }));
		await handler.whenIdle();
		const run = async (id: number) => {
			transport.simulateMessage(request(id, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: `run-${id}` }));
			await handler.whenIdle();
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.message : 'ok';
		};

		const enabled = await run(10);
		setGitHubEnvironmentAutomations(stateManager, false);
		const disabled = await run(11);
		transport.simulateMessage(notification('dispatchAction', {
			channel: ROOT_STATE_URI, clientSeq: 1,
			action: { type: ActionType.RootConfigChanged, config: { [AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY]: true } },
		}));
		await handler.whenIdle();
		const disabledAfterRelayWrite = await run(12);
		setGitHubEnvironmentAutomations(stateManager, true);
		const reenabled = await run(13);

		assert.deepStrictEqual({
			enabled, disabled, disabledAfterRelayWrite, reenabled,
			relayConfigWrites: agentService.handledActions.filter(action => action.type === ActionType.RootConfigChanged).length,
			runs: agentService.automationRunRequests.length,
		}, {
			enabled: 'ok',
			disabled: 'Automations from GitHub Environments are not enabled on this host',
			disabledAfterRelayWrite: 'Automations from GitHub Environments are not enabled on this host',
			reenabled: 'ok',
			relayConfigWrites: 0,
			runs: 2,
		});
	});

	test('scoped relays reject Automation changes that leave the grants or use client credentials', async () => {
		setGitHubEnvironmentAutomations(stateManager, true);
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const granted = join(process.cwd(), 'src');
		const inside = URI.file(join(granted, 'vs')).toString();
		const definition = (extra?: Record<string, unknown>) => ({
			title: 'Daily summary',
			message: { text: 'Summarize.', origin: { kind: MessageKind.Automation } },
			session: { workingDirectories: [inside] },
			enabled: true,
			triggers: [],
			...extra,
		});
		stateManager.setAutomationCatalogState({
			entries: [{
				resource: 'ahp-automation:/granted', definition: definition(), runs: [], operations: [],
				createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
			}],
		});
		const connect = (useHostCredentials: boolean, clientId: string) => {
			const relay = disposables.add(new MockProtocolServer());
			const handler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ scopedRelayCredentials: true, relayAutomationsUseHostCredentials: useHostCredentials, relayRootMeta: {}, relayResourceRoots: () => [granted] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
				proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new class extends MockProtocolTransport {
				override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
					return { resource: 'https://api.github.com', owner: '123', authenticated: true };
				}
			}(AgentHostTransportKind.WebSocket, clientId, false));
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			return { handler, transport };
		};
		const host = connect(true, 'host-credentials');
		const client = connect(false, 'client-credentials');
		await Promise.all([host.handler.whenIdle(), client.handler.whenIdle()]);
		let clientSeq = 0;
		const dispatch = (transport: MockProtocolTransport, action: ClientAutomationAction) =>
			transport.simulateMessage(notification('dispatchAction', { channel: AUTOMATION_CATALOG_URI, clientSeq: ++clientSeq, action }));
		const outside = URI.file(join(process.cwd(), 'build')).toString();
		dispatch(host.transport, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/granted', changes: { session: { workingDirectories: [outside] } } });
		dispatch(host.transport, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/granted', changes: { target: { kind: AutomationTargetKind.Chat, session: 'ahp-session:/existing', chat: 'ahp-chat:/existing' } } });
		dispatch(host.transport, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/malformed', definition: definition({ _meta: { 'vscode.scheduledChat': { conversation: 'not-a-conversation' } } }) });
		dispatch(client.transport, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/client', definition: definition() });
		client.transport.simulateMessage(request(10, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: 'run-1' }));
		await Promise.all([host.handler.whenIdle(), client.handler.whenIdle()]);
		const run = findResponse(client.transport.sent, 10);
		assert.deepStrictEqual({
			handled: agentService.handledActions.length,
			clientRun: run && hasKey(run, { error: true }) ? run.error.code : 'ok',
			runs: agentService.automationRunRequests.length,
		}, { handled: 0, clientRun: AhpErrorCodes.PermissionDenied, runs: 0 });
	});

	test('scoped relays authorize every Automation route and keep Automation configuration host-native', async () => {
		setGitHubEnvironmentAutomations(stateManager, true);
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {}, targets: { previousSession: {} } };
		const granted = join(process.cwd(), 'src');
		const inside = URI.file(join(granted, 'vs')).toString();
		const outside = URI.file(join(process.cwd(), 'build')).toString();
		const definition = (directory: string, session?: Record<string, unknown>, extra?: Record<string, unknown>) => ({
			title: 'Daily summary',
			message: { text: 'Summarize.', origin: { kind: MessageKind.Automation } },
			session: { workingDirectories: [directory], ...session },
			enabled: true,
			triggers: [],
			...extra,
		});
		const entry = (resource: string, directory: string, session?: Record<string, unknown>): AutomationEntry => ({
			resource, definition: definition(directory, session), runs: [], operations: [],
			createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
		});
		stateManager.setAutomationCatalogState({ entries: [entry('ahp-automation:/granted', inside, { config: { autoApprove: 'autoApprove' } }), entry('ahp-automation:/host-only', outside)] });
		const lifecycle = { status: AutomationRunStatus.Running, createdAt: new Date(0).toISOString(), startedAt: new Date(0).toISOString() } as const;
		stateManager.setAutomationRunState({ resource: 'ahp-automation-run:/granted-run', automation: 'ahp-automation:/granted', origin: { kind: AutomationRunOriginKind.Manual }, lifecycle, sessions: [] });
		stateManager.setAutomationRunState({ resource: 'ahp-automation-run:/host-only-run', automation: 'ahp-automation:/host-only', origin: { kind: AutomationRunOriginKind.Manual }, lifecycle, sessions: [] });
		const relay = disposables.add(new MockProtocolServer());
		const handler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{
				scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {}, relayResourceRoots: () => [granted],
				sessionConfigAdapter: missionControlSessionConfigAdapter, advertisedModelProviders: ['copilotcli'],
			},
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const connect = (clientId: string, passive: boolean) => {
			const transport = disposables.add(new class extends MockProtocolTransport {
				override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
					return { resource: 'https://api.github.com', owner: '123', authenticated: true };
				}
			}(AgentHostTransportKind.WebSocket, clientId, passive));
			transport.relayAuthenticate = async params => ({ ...params, token: 'relay-token' });
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			return transport;
		};
		const owner = connect('scoped-owner', false);
		const passive = connect('scoped-passive', true);
		await handler.whenIdle();
		owner.simulateMessage(request(2, 'subscribe', { channel: AUTOMATION_CATALOG_URI }));
		let clientSeq = 0;
		const dispatch = (channel: string, action: ClientAutomationAction | ClientAutomationRunAction) =>
			owner.simulateMessage(notification('dispatchAction', { channel, clientSeq: ++clientSeq, action }));
		dispatch(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationUpdateRequested, resource: 'ahp-automation:/host-only', changes: { session: { workingDirectories: [inside] } } });
		dispatch(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/previous', definition: definition(inside, undefined, { target: { kind: AutomationTargetKind.PreviousSession } }) });
		dispatch(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/other-provider', definition: definition(inside, { provider: 'claude' }) });
		dispatch(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/translated', definition: definition(inside, { provider: 'copilotcli', config: { approvalMode: 'allow-all' } }) });
		dispatch(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationCreateRequested, resource: 'ahp-automation:/invalid-config', definition: definition(inside, { config: { approvalMode: 'bogus' } }) });
		dispatch('ahp-automation-run:/host-only-run', { type: ActionType.AutomationRunCancelRequested });
		dispatch('ahp-automation-run:/granted-run', { type: ActionType.AutomationRunCancelRequested });
		owner.simulateMessage(request(10, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true, legacySessions: ['copilot:/unrelated'] }));
		await handler.whenIdle();
		stateManager.dispatchServerAction(AUTOMATION_CATALOG_URI, { type: ActionType.AutomationSet, automation: entry('ahp-automation:/granted', inside, { config: { autoApprove: 'default' } }) });
		await handler.whenIdle();
		const result = (transport: MockProtocolTransport, id: number) => {
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.code : response && hasKey(response, { result: true }) ? response.result : undefined;
		};
		const subscribed = result(owner, 2) as SubscribeResult;
		const configOf = (value: AutomationEntry | undefined) => value?.definition.session.config;
		const broadcast = owner.sent.flatMap(message => hasKey(message, { method: true }) && message.method === 'action'
			&& (message.params as ActionEnvelope).action.type === ActionType.AutomationSet ? [(message.params as ActionEnvelope).action] : []);
		const rejections = owner.sent.flatMap(message => hasKey(message, { method: true }) && message.method === 'action' && (message.params as ActionEnvelope).rejectionReason
			&& hasKey((message.params as ActionEnvelope).action, { resource: true }) ? [`${((message.params as ActionEnvelope).action as { resource: string }).resource}: ${(message.params as ActionEnvelope).rejectionReason}`] : []);
		assert.deepStrictEqual({
			ownerTargets: (result(owner, 1) as InitializeResult).automations?.targets,
			passiveAutomations: (result(passive, 1) as InitializeResult).automations !== undefined,
			handled: agentService.handledActions.map(action => `${action.type} ${hasKey(action, { resource: true }) ? action.resource : ''}`),
			translatedConfig: agentService.handledActions.flatMap(action => action.type === ActionType.AutomationCreateRequested ? [action.definition.session.config] : []),
			invalidConfig: rejections.filter(rejection => rejection.startsWith('ahp-automation:/invalid-config')),
			snapshotConfig: configOf((subscribed.snapshot?.state as AutomationState | undefined)?.entries.find(value => value.resource === 'ahp-automation:/granted')),
			broadcastConfig: broadcast.map(action => action.type === ActionType.AutomationSet ? configOf(action.automation) : undefined),
			legacyDeletion: result(owner, 10),
		}, {
			ownerTargets: {},
			passiveAutomations: false,
			handled: [`${ActionType.AutomationCreateRequested} ahp-automation:/translated`, `${ActionType.AutomationRunCancelRequested} `],
			translatedConfig: [{ autoApprove: 'autoApprove' }],
			invalidConfig: ['ahp-automation:/invalid-config: approvalMode must be one of manual, assisted, allow-all'],
			snapshotConfig: { autoApprove: 'autoApprove' },
			broadcastConfig: [{ autoApprove: 'default' }],
			legacyDeletion: AhpErrorCodes.PermissionDenied,
		});
	});

	test('scoped relay Automation runs and deletions recheck relay authorization after grant checks', async () => {
		setGitHubEnvironmentAutomations(stateManager, true);
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const granted = join(process.cwd(), 'src');
		const inside = URI.file(join(granted, 'vs')).toString();
		stateManager.setAutomationCatalogState({
			entries: [{
				resource: 'ahp-automation:/granted',
				definition: { title: 'Daily summary', message: { text: 'Summarize.', origin: { kind: MessageKind.Automation } }, session: { workingDirectories: [inside] }, enabled: true, triggers: [] },
				runs: [], operations: [], createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
			}],
		});
		let generation = 0;
		let expireDuringGrantCheck = false;
		const relay = disposables.add(new MockProtocolServer());
		const handler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{
				scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {},
				relayResourceRoots: () => {
					if (expireDuringGrantCheck) {
						generation++;
					}
					return [granted];
				},
			},
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new class extends MockProtocolTransport {
			override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
				return { resource: 'https://api.github.com', owner: '123', authenticated: true };
			}
		}(AgentHostTransportKind.WebSocket, 'scoped-owner', false));
		transport.relayCaptureAuthorization = () => {
			const captured = generation;
			return () => {
				if (generation !== captured) {
					throw new ProtocolError(AHP_AUTH_REQUIRED, 'Relay identity authentication expired');
				}
			};
		};
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'scoped-owner', protocolVersions: [PROTOCOL_VERSION] }));
		await handler.whenIdle();
		expireDuringGrantCheck = true;
		transport.simulateMessage(request(10, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: 'run-1' }));
		transport.simulateMessage(request(11, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true }));
		await handler.whenIdle();
		const codeOf = (id: number) => {
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.code : 'ok';
		};
		assert.deepStrictEqual({
			responses: [codeOf(10), codeOf(11)],
			runs: agentService.automationRunRequests.length,
			deletions: agentService.deletedAutomations.length,
		}, { responses: [AHP_AUTH_REQUIRED, AHP_AUTH_REQUIRED], runs: 0, deletions: 0 });
	});

	test('scoped relay Automation runs and deletions reject a changed Automation or history outside the grants', async () => {
		setGitHubEnvironmentAutomations(stateManager, true);
		agentService.automationCapabilities = { create: {}, schedules: {}, runCancellation: {} };
		agentService.automationRunResult = { resource: 'ahp-automation-run:/run-1' };
		const granted = join(process.cwd(), 'src');
		const inside = URI.file(join(granted, 'vs')).toString();
		const entry = (modifiedAt: string): AutomationEntry => ({
			resource: 'ahp-automation:/granted',
			definition: { title: 'Daily summary', message: { text: 'Summarize.', origin: { kind: MessageKind.Automation } }, session: { workingDirectories: [inside] }, enabled: true, triggers: [] },
			runs: [], operations: [], createdAt: '2026-10-01T00:00:00.000Z', modifiedAt,
		});
		stateManager.setAutomationCatalogState({ entries: [entry('2026-10-01T00:00:00.000Z')] });
		for (const [session, directory] of [['copilot:/inside', inside], ['copilot:/outside', URI.file(join(process.cwd(), 'build')).toString()]]) {
			stateManager.createSession({
				resource: session, provider: 'copilot', title: '', status: SessionStatus.Idle,
				createdAt: '2026-10-01T00:00:00.000Z', modifiedAt: '2026-10-01T00:00:00.000Z',
				project: { uri: directory, displayName: 'Project' }, workingDirectories: [directory], defaultChat: buildDefaultChatUri(session),
			});
		}
		let changeDuringGrantCheck = false;
		let changes = 0;
		const relay = disposables.add(new MockProtocolServer());
		const handler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{
				scopedRelayCredentials: true, relayAutomationsUseHostCredentials: true, relayRootMeta: {},
				relayResourceRoots: () => {
					if (changeDuringGrantCheck) {
						changeDuringGrantCheck = false;
						stateManager.setAutomationCatalogState({ entries: [entry(`2026-10-0${++changes + 1}T00:00:00.000Z`)] });
					}
					return [granted];
				},
			},
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners),
			proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new class extends MockProtocolTransport {
			override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
				return { resource: 'https://api.github.com', owner: '123', authenticated: true };
			}
		}(AgentHostTransportKind.WebSocket, 'scoped-owner', false));
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'scoped-owner', protocolVersions: [PROTOCOL_VERSION] }));
		await handler.whenIdle();
		const send = async (id: number, method: string, params: object) => {
			transport.simulateMessage(request(id, method, params));
			await handler.whenIdle();
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.code : 'ok';
		};
		changeDuringGrantCheck = true;
		const changedRun = await send(10, 'runAutomation', { channel: AUTOMATION_CATALOG_URI, automation: 'ahp-automation:/granted', requestId: 'run-1' });
		changeDuringGrantCheck = true;
		const changedDelete = await send(11, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true });
		agentService.automationHistorySessions = ['copilot:/inside', 'copilot:/outside'];
		const outsideHistory = await send(12, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true });
		agentService.automationHistorySessions = ['copilot:/unknown'];
		const unknownHistory = await send(13, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true });
		agentService.automationHistorySessions = ['copilot:/inside'];
		const grantedHistory = await send(14, 'vscode/deleteAutomation', { automation: 'ahp-automation:/granted', deleteHistory: true });
		assert.deepStrictEqual({
			responses: [changedRun, changedDelete, outsideHistory, unknownHistory, grantedHistory],
			runs: agentService.automationRunRequests.length,
			deletions: agentService.deletedAutomations.length,
		}, {
			responses: [AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied, 'ok'],
			runs: 0,
			deletions: 1,
		});
	});

	test('rejects invalid deleteAutomation params before routing', async () => {
		const transport = connectClient('client-delete-automation-invalid');
		for (const [index, params] of [
			{ automation: 'copilot:/a', deleteHistory: true },
			{ automation: 'ahp-automation:/a', deleteHistory: false, legacySessions: ['copilot:/s1'] },
			{ automation: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['ahp-chat:/c1'] },
			{ automation: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['copilot:/s1?revision=1'] },
			{ automation: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['copilot:'] },
			{ automation: 'ahp-automation:/a' },
		].entries()) {
			const id = index + 20;
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, 'vscode/deleteAutomation', params));
			const message = await response;
			assert.ok(isJsonRpcResponse(message) && hasKey(message, { error: true }));
		}
		assert.deepStrictEqual(agentService.deletedAutomations, []);
	});

	test('advertises createSession import support, routes valid importConversation metadata, and rejects malformed metadata', async () => {
		const transport = connectClient('client-create-session-import');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const initializeResult = initialized.result as InitializeResult;

		const importConversation: NonNullable<IAgentCreateSessionConfig['importConversation']> = {
			title: 'Migrated title',
			model: { id: 'gpt-5', config: { reasoningEffort: 'high' } },
			turns: [{
				id: '11111111-1111-4111-8111-111111111111',
				message: { text: 'Original prompt', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'm-1', content: 'Original response' }],
				usage: undefined,
				state: TurnState.Complete,
			}],
		};
		const validResponse = waitForResponse(transport, 30);
		transport.simulateMessage(request(30, 'createSession', {
			channel: 'ahp-session:/migrated-1',
			provider: 'copilot',
			_meta: withCreateSessionImportMeta({ keep: 'yes' }, importConversation),
		}));
		const invalidResponse = waitForResponse(transport, 31);
		transport.simulateMessage(request(31, 'createSession', {
			channel: 'ahp-session:/migrated-invalid',
			provider: 'copilot',
			_meta: { [AgentHostCreateSessionImportMetaKey]: { turns: 'not-an-array' } },
		}));

		const stagedChunks = splitCreateSessionImportChunks(JSON.stringify(serializeCreateSessionImport(importConversation)), 40);
		for (const [index, chunk] of stagedChunks.entries()) {
			const stageId = 40 + index;
			const stageResponse = waitForResponse(transport, stageId);
			transport.simulateMessage(request(stageId, StageCreateSessionImportChunkExtensionMethod, { transferId: 'staged-transfer-1', chunk }));
			assert.deepStrictEqual(await stageResponse, { jsonrpc: '2.0', id: stageId, result: null });
		}
		const stagedCreateResponse = waitForResponse(transport, 60);
		transport.simulateMessage(request(60, 'createSession', {
			channel: 'ahp-session:/migrated-staged',
			provider: 'copilot',
			_meta: withStagedCreateSessionImportMeta({ keep: 'staged' }, 'staged-transfer-1'),
		}));
		const replayStagedResponse = waitForResponse(transport, 61);
		transport.simulateMessage(request(61, 'createSession', {
			channel: 'ahp-session:/migrated-staged-replay',
			provider: 'copilot',
			_meta: withStagedCreateSessionImportMeta(undefined, 'staged-transfer-1'),
		}));

		assert.deepStrictEqual({
			supported: supportsAgentHostCreateSessionImport(initializeResult),
			validResponse: await validResponse,
			invalidResponse: await invalidResponse,
			stagedCreateResponse: await stagedCreateResponse,
			replayStagedResponse: await replayStagedResponse,
			createdConfigs: agentService.createSessionConfigs.map(config => ({
				session: config?.session?.toString(),
				model: config?.model,
				meta: config?._meta,
				importConversation: config?.importConversation,
			})),
		}, {
			supported: true,
			validResponse: { jsonrpc: '2.0', id: 30, result: null },
			invalidResponse: {
				jsonrpc: '2.0',
				id: 31,
				error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Invalid createSession importConversation metadata' },
			},
			stagedCreateResponse: { jsonrpc: '2.0', id: 60, result: null },
			replayStagedResponse: {
				jsonrpc: '2.0',
				id: 61,
				error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Invalid createSession importConversation metadata' },
			},
			createdConfigs: [
				{
					session: 'ahp-session:/migrated-1',
					model: { id: 'gpt-5', config: { reasoningEffort: 'high' } },
					meta: { keep: 'yes' },
					importConversation,
				},
				{
					session: 'ahp-session:/migrated-staged',
					model: { id: 'gpt-5', config: { reasoningEffort: 'high' } },
					meta: { keep: 'staged' },
					importConversation,
				},
			],
		});
	});

	test('advertises and routes external session import', async () => {
		const transport = connectClient('client-import');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const result = initialized.result as InitializeResult;
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/importSession', { session: 'copilotcli:/session-1' }));
		assert.deepStrictEqual({
			supported: supportsAgentHostSessionImport(result),
			legacy: supportsAgentHostSessionImport({ ...result, _meta: undefined }),
			malformed: supportsAgentHostSessionImport({ ...result, _meta: { 'vscode.importSession': 'true' } }),
			uninitialized: supportsAgentHostSessionImport(undefined),
			response: await response,
			imported: agentService.importedSessions,
		}, {
			supported: true, legacy: false, malformed: false, uninitialized: false,
			response: { jsonrpc: '2.0', id: 20, result: { session: 'ahp-session:/session-1' } },
			imported: ['copilotcli:/session-1'],
		});
	});

	function enableCatalogManagement() {
		const calls: unknown[][] = [];
		const installations = [{ kind: 'skill' as const, installationId: 'receipt', mediaType: 'text/markdown', name: 'skill', state: 'installed' as const, targetUri: URI.file('/skills/SKILL.md') }];
		const preparation = { kind: 'review' as const, hostGeneration: 'generation', ownershipToken: 'owner-token', review: { operationId: 'operation', kind: 'skill' as const, action: 'install' as const, displayName: 'skill', source: 'catalog', target: '/skills', fileCount: 1, totalBytes: 10 } };
		const management: IAgentHostCatalogManagementService = {
			searchCustomizationMarketplace: async (...args) => { calls.push(['search', ...args]); return { kind: 'page', items: [] }; },
			listCustomizationInstallations: async (...args) => { calls.push(['list', ...args]); return installations; },
			prepareCustomizationInstallation: async (...args) => { calls.push(['prepare', ...args]); return preparation; },
			applyCustomizationInstallation: async (...args) => { calls.push(['apply', ...args]); return { kind: 'receipt', installationId: 'receipt' }; },
			recoverCustomizationInstallations: async (...args) => { calls.push(['recover', ...args]); return installations; },
			addMcpServerConfiguration: async (...args) => { calls.push(['mcp', ...args]); },
		};
		Object.assign(agentService, management);
		return { calls, preparation };
	}

	test('routes catalog transactions and native MCP configuration over AHP and validates before dispatch', async () => {
		const { calls, preparation } = enableCatalogManagement();
		const transport = connectClient('catalog-management');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const scope = { provider: 'copilotcli', session: 'ahp-session:/opaque' };
		const search = { query: '', limit: 30 };
		const handle = { hostGeneration: 'generation', ownershipToken: 'owner-token', operationId: 'operation' };
		const config = { type: 'http' as const, url: 'https://example.com/mcp', headers: { Authorization: 'test-secret' } };
		const operations = [
			[SearchCustomizationMarketplaceMethod, { ...scope, request: search }],
			[ListCustomizationInstallationsMethod, scope],
			[PrepareCustomizationInstallationMethod, { ...scope, request: { installationId: 'receipt' } }],
			[ApplyCustomizationInstallationMethod, { provider: scope.provider, request: handle }],
			[RecoverCustomizationInstallationsMethod, scope],
			[AddMcpServerConfigurationMethod, { provider: scope.provider, name: 'docs', config }],
		] as const;
		const results: unknown[] = [];
		for (const [index, [method, params]] of operations.entries()) {
			const response = waitForResponse(transport, index + 20);
			transport.simulateMessage(request(index + 20, method, params));
			const message = await response;
			results.push(hasKey(message, { result: true }) ? message.result : message);
		}
		const malformed = [
			[SearchCustomizationMarketplaceMethod, { ...scope, request: { query: '', limit: 0 } }],
			[PrepareCustomizationInstallationMethod, { ...scope, request: { installationId: '' } }],
			[ApplyCustomizationInstallationMethod, { provider: scope.provider, request: { ...handle, ownershipToken: '' } }],
			[ApplyCustomizationInstallationMethod, { provider: scope.provider, request: { ...handle, answers: { choiceId: 'http', inputs: [], secrets: [{ placeholder: 'secret', value: 1 }] } } }],
			[AddMcpServerConfigurationMethod, { provider: scope.provider, name: 'docs', config: { type: 'http', url: 1 } }],
		] as const;
		for (const [index, [method, params]] of malformed.entries()) {
			const response = waitForResponse(transport, index + 40);
			transport.simulateMessage(request(index + 40, method, params));
			const message = await response;
			assert.ok(hasKey(message, { error: true }) && message.error?.code === JsonRpcErrorCodes.InvalidParams);
		}
		const s = scope.session;
		const wireInstallations = [{ kind: 'skill', installationId: 'receipt', mediaType: 'text/markdown', name: 'skill', state: 'installed', targetUri: 'file:///skills/SKILL.md' }];
		assert.deepStrictEqual({ supported: supportsAgentHostCatalogManagement(initialized.result as InitializeResult), calls: calls.map(args => args.map(arg => URI.isUri(arg) ? arg.toString() : arg)), results }, {
			supported: true,
			calls: [['search', 'copilotcli', s, search], ['list', 'copilotcli', s], ['prepare', 'copilotcli', s, { installationId: 'receipt' }], ['apply', 'copilotcli', handle], ['recover', 'copilotcli', s], ['mcp', 'copilotcli', 'docs', config]],
			results: [{ kind: 'page', items: [] }, wireInstallations, preparation, { kind: 'receipt', installationId: 'receipt' }, wireInstallations, null],
		});
	});

	function enablePluginManagement() {
		const calls: unknown[][] = [];
		const marketplace = { name: 'test', source: 'owner/repo', isDefault: false, managed: false, available: true };
		const management: IAgentHostCustomizationManagementService = {
			installPlugin: async (...args) => { calls.push(['install', ...args]); },
			listPluginInstallations: async (...args) => { calls.push(['inventory', ...args]); return [{ name: 'sample', marketplace: 'test', resource: URI.file('/plugins/sample'), enabled: true }]; },
			uninstallPlugin: async (...args) => { calls.push(['uninstall', ...args]); },
			setPluginEnabled: async (...args) => { calls.push(['enable', ...args]); },
			listPluginMarketplaces: async (...args) => { calls.push(['list', ...args]); return [marketplace]; },
			addPluginMarketplace: async (...args) => { calls.push(['add', ...args]); return marketplace; },
			browsePluginMarketplace: async (...args) => { calls.push(['browse', ...args]); return [{ name: 'sample' }]; },
			removePluginMarketplace: async (...args) => { calls.push(['remove', ...args]); return { removed: true }; },
			refreshPluginMarketplaces: async (...args) => { calls.push(['refresh', ...args]); return [{ name: 'test', success: true }]; },
		};
		Object.assign(agentService, management);
		return { calls, marketplace };
	}

	test('validates scoped MCP writes and returns host failures without accepting a replacement list', async () => {
		const calls: { session: string; id: string; enabled: boolean }[] = [];
		Object.assign(agentService, {
			setSessionMcpServerEnabled: async (session: URI, id: string, enabled: boolean) => {
				calls.push({ session: session.toString(), id, enabled });
				if (id === 'missing') {
					throw new Error('MCP server no longer available');
				}
			},
		});
		const transport = connectClient('session-mcp');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const session = 'ahp-session:/opaque-mcp-session';
		const params = [
			{ session, id: 'server', enabled: false },
			{ session, id: 'server', enabled: true },
			{ session, id: 'server', enabled: 'false' },
			{ session: '', id: 'server', enabled: false },
			{ session: 'not a URI', id: 'server', enabled: false },
			{ session, id: '', enabled: false },
			{ session, id: 'server', enablement: [{ kind: 'session', enabled: false }] },
			{ session, id: 'missing', enabled: false },
		];
		const responses = [];
		for (const [index, value] of params.entries()) {
			const response = waitForResponse(transport, index + 20);
			transport.simulateMessage(request(index + 20, SetSessionMcpServerEnabledMethod, value));
			const message = await response;
			responses.push(hasKey(message, { error: true }) ? message.error?.code : null);
		}
		assert.deepStrictEqual({ supported: supportsSessionMcpEnablement(initialized.result as InitializeResult), calls, responses }, {
			supported: true,
			calls: [{ session, id: 'server', enabled: false }, { session, id: 'server', enabled: true }, { session, id: 'missing', enabled: false }],
			responses: [null, null, ...Array(5).fill(JsonRpcErrorCodes.InvalidParams), JsonRpcErrorCodes.InternalError],
		});
	});

	test('advertises and routes all nine plugin management extension requests', async () => {
		const { calls, marketplace } = enablePluginManagement();
		const transport = connectClient('plugin-management');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const session = 'ahp-session:/opaque';
		const chat = 'vendor-chat://host/thread';
		const scope = { provider: 'copilotcli', session, chat };
		const operations = [
			[InstallPluginExtensionMethod, { ...scope, source: 'sample@test' }],
			[ListPluginInstallationsExtensionMethod, scope],
			[UninstallPluginExtensionMethod, { ...scope, name: 'sample', marketplace: 'test' }],
			[SetPluginEnabledExtensionMethod, { ...scope, plugin: 'sample@test', enabled: false, scope: 'global' }],
			[SetPluginEnabledExtensionMethod, { ...scope, plugin: 'sample@test', enabled: null, scope: 'repository' }],
			[ListPluginMarketplacesExtensionMethod, scope],
			[AddPluginMarketplaceExtensionMethod, { ...scope, source: 'owner/repo' }],
			[BrowsePluginMarketplaceExtensionMethod, { ...scope, name: 'test' }],
			[RemovePluginMarketplaceExtensionMethod, { ...scope, name: 'test', force: true }],
			[RefreshPluginMarketplacesExtensionMethod, { ...scope, name: 'test' }],
		] as const;
		const results: unknown[] = [];
		for (const [index, [method, params]] of operations.entries()) {
			const response = waitForResponse(transport, index + 20);
			transport.simulateMessage(request(index + 20, method, params));
			const message = await response;
			results.push(hasKey(message, { result: true }) ? message.result : message);
		}
		const s = session;
		const c = chat;
		assert.deepStrictEqual({
			supported: supportsAgentHostPluginManagement(initialized.result as InitializeResult),
			calls: calls.map(args => args.map(arg => URI.isUri(arg) ? arg.toString() : arg)),
			results,
		}, {
			supported: true,
			calls: [
				['install', 'copilotcli', { source: 'sample@test' }, s, c],
				['inventory', 'copilotcli', s, c],
				['uninstall', 'copilotcli', { name: 'sample', marketplace: 'test' }, s, c],
				['enable', 'copilotcli', 'sample@test', false, 'global', s, c],
				['enable', 'copilotcli', 'sample@test', null, 'repository', s, c],
				['list', 'copilotcli', s, c],
				['add', 'copilotcli', s, 'owner/repo', c],
				['browse', 'copilotcli', s, 'test', c],
				['remove', 'copilotcli', s, 'test', true, c],
				['refresh', 'copilotcli', s, 'test', c],
			],
			results: [null, [{ name: 'sample', marketplace: 'test', resource: 'file:///plugins/sample', enabled: true }],
				null, null, null, [marketplace], marketplace, [{ name: 'sample' }], { removed: true }, [{ name: 'test', success: true }]],
		});
	});

	test('rejects invalid plugin management parameters before runtime side effects', async () => {
		const { calls } = enablePluginManagement();
		const transport = connectClient('invalid-plugin-management');
		const operations = [
			[InstallPluginExtensionMethod, { provider: '', source: 'test' }],
			[InstallPluginExtensionMethod, { provider: 'copilotcli', source: '' }],
			[ListPluginInstallationsExtensionMethod, { provider: 'copilotcli', chat: 'vendor-chat:/peer' }],
			[UninstallPluginExtensionMethod, { provider: 'copilotcli', name: 'test', marketplace: false }],
			[SetPluginEnabledExtensionMethod, { provider: 'copilotcli', plugin: 'test', enabled: 'true', scope: 'global' }],
			[SetPluginEnabledExtensionMethod, { provider: 'copilotcli', plugin: 'test', enabled: null, scope: 'global' }],
			[SetPluginEnabledExtensionMethod, { provider: 'copilotcli', plugin: 'test', enabled: true, scope: 'repository' }],
			[AddPluginMarketplaceExtensionMethod, { provider: 'copilotcli', source: 'repo', session: 'not a URI' }],
			[RemovePluginMarketplaceExtensionMethod, { provider: 'copilotcli', name: 'test' }],
			[RefreshPluginMarketplacesExtensionMethod, { provider: 'copilotcli', session: '' }],
		] as const;
		const codes: unknown[] = [];
		for (const [index, [method, params]] of operations.entries()) {
			const response = waitForResponse(transport, index + 20);
			transport.simulateMessage(request(index + 20, method, params));
			const message = await response;
			codes.push(hasKey(message, { error: true }) ? message.error?.code : message);
		}
		assert.deepStrictEqual({ codes, calls }, { codes: operations.map(() => JsonRpcErrorCodes.InvalidParams), calls: [] });
	});

	test('local ingress enables customization management without enabling general host administration', async () => {
		const { calls } = enablePluginManagement();
		const catalog = enableCatalogManagement();
		const scopedCalls: boolean[] = [];
		Object.assign(agentService, { setSessionMcpServerEnabled: async (_session: URI, _id: string, enabled: boolean) => { scopedCalls.push(enabled); } });
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer,
			{ allowExtensionMethods: false, allowCustomizationManagement: true },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.MessagePort));
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'local-management' }));
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const installed = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, InstallPluginExtensionMethod, { provider: 'copilotcli', source: 'sample@test' }));
		const shutdown = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, 'shutdown'));
		const extensions = waitForResponse(transport, 22);
		transport.simulateMessage(request(22, SetAgentExtensionEnabledExtensionMethod, { extensionId: 'sample', enabled: false }));
		const unsupported = await Promise.all([shutdown, extensions]);
		const catalogResponse = waitForResponse(transport, 23);
		transport.simulateMessage(request(23, ListCustomizationInstallationsMethod, { provider: 'copilotcli', session: 'ahp-session:/local' }));
		await catalogResponse;
		const scopedResponse = waitForResponse(transport, 24);
		transport.simulateMessage(request(24, SetSessionMcpServerEnabledMethod, { session: 'ahp-session:/local', id: 'server', enabled: false }));
		await scopedResponse;
		assert.deepStrictEqual({
			scopedSupported: supportsSessionMcpEnablement(initialized.result as InitializeResult),
			scopedCalls,
			supported: supportsAgentHostPluginManagement(initialized.result as InitializeResult),
			installed: await installed,
			calls,
			errors: unsupported.map(message => hasKey(message, { error: true }) ? message.error?.code : message),
			extensionCalls: agentService.setAgentExtensionEnabledCalls,
			catalogSupported: supportsAgentHostCatalogManagement(initialized.result as InitializeResult),
			catalogCalls: catalog.calls.map(args => args.map(arg => URI.isUri(arg) ? arg.toString() : arg)),
		}, {
			scopedSupported: true, scopedCalls: [false],
			supported: true, installed: { jsonrpc: '2.0', id: 20, result: null },
			calls: [['install', 'copilotcli', { source: 'sample@test' }, undefined, undefined]],
			errors: [JsonRpcErrorCodes.MethodNotFound, JsonRpcErrorCodes.MethodNotFound],
			extensionCalls: [],
			catalogSupported: true,
			catalogCalls: [['list', 'copilotcli', 'ahp-session:/local']],
		});
	});

	for (const mode of ['relay', 'passive', 'scoped', 'disabled', 'customizations-disabled', 'unavailable', 'local-relay', 'local-passive'] as const) {
		test(`does not advertise or execute plugin management for ${mode} connections`, async () => {
			const { calls } = enablePluginManagement();
			const catalog = enableCatalogManagement();
			const scopedCalls: string[] = [];
			Object.assign(agentService, {
				setSessionMcpServerEnabled: mode === 'unavailable' ? undefined : async () => { scopedCalls.push('write'); },
			});
			if (mode === 'unavailable') {
				Object.assign(agentService, { installPlugin: undefined });
				Object.assign(agentService, { prepareCustomizationInstallation: undefined });
			}
			const localServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, localServer,
				{ allowExtensionMethods: mode !== 'disabled' && !mode.startsWith('local-'), ...(mode.startsWith('local-') ? { allowCustomizationManagement: true } : {}), ...(mode === 'customizations-disabled' ? { allowCustomizationManagement: false } : {}), ...(mode === 'scoped' ? { scopedRelayCredentials: true } : {}) },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, mode === 'relay' || mode === 'local-relay' ? 'restricted' : undefined, mode === 'passive' || mode === 'local-passive'));
			localServer.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'restricted' }));
			const initialized = findResponse(transport.sent, 1);
			assert.ok(initialized && hasKey(initialized, { result: true }));
			const responses: unknown[] = [];
			for (const [index, method] of [InstallPluginExtensionMethod, ListPluginInstallationsExtensionMethod, UninstallPluginExtensionMethod, SetPluginEnabledExtensionMethod, ListPluginMarketplacesExtensionMethod, AddPluginMarketplaceExtensionMethod, BrowsePluginMarketplaceExtensionMethod, RemovePluginMarketplaceExtensionMethod, RefreshPluginMarketplacesExtensionMethod].entries()) {
				const response = waitForResponse(transport, index + 20);
				transport.simulateMessage(request(index + 20, method, { provider: 'copilotcli', source: 'test' }));
				const message = await response;
				responses.push(hasKey(message, { error: true }) ? message.error?.code : message);
			}
			assert.deepStrictEqual({ capability: supportsAgentHostPluginManagement(initialized.result as InitializeResult), calls, responses }, {
				capability: false, calls: [],
				responses: Array(9).fill(mode === 'disabled' || mode === 'customizations-disabled' || mode === 'unavailable' ? JsonRpcErrorCodes.MethodNotFound : JsonRpcErrorCodes.InvalidRequest),
			});
			for (const [index, method] of [SearchCustomizationMarketplaceMethod, ListCustomizationInstallationsMethod, PrepareCustomizationInstallationMethod, ApplyCustomizationInstallationMethod, RecoverCustomizationInstallationsMethod, AddMcpServerConfigurationMethod].entries()) {
				const response = waitForResponse(transport, index + 40);
				transport.simulateMessage(request(index + 40, method, { provider: 'copilotcli', session: 'ahp-session:/scope' }));
				const message = await response;
				assert.ok(hasKey(message, { error: true }));
			}
			assert.deepStrictEqual({ supported: supportsAgentHostCatalogManagement(initialized.result as InitializeResult), calls: catalog.calls }, { supported: false, calls: [] });
			const response = waitForResponse(transport, 60);
			transport.simulateMessage(request(60, SetSessionMcpServerEnabledMethod, { session: 'ahp-session:/scope', id: 'server', enabled: false }));
			const message = await response;
			assert.deepStrictEqual({
				supported: supportsSessionMcpEnablement(initialized.result as InitializeResult),
				calls: scopedCalls,
				code: hasKey(message, { error: true }) ? message.error?.code : undefined,
			}, {
				supported: false, calls: [],
				code: mode === 'passive' || mode === 'local-passive' ? JsonRpcErrorCodes.InvalidRequest : JsonRpcErrorCodes.MethodNotFound,
			});
		});
	}

	test('advertises and routes Copilot extension inventory', async () => {
		agentService.agentExtensionInventory = {
			mode: 'load_and_augment',
			extensions: [{
				id: 'user:preview',
				name: 'Preview',
				resource: URI.file('/extensions/preview/extension.mjs'),
				source: 'user',
				status: 'running',
			}],
		};
		const transport = connectClient('client-copilot-extensions');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));

		const listExtensions = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, ListAgentExtensionsExtensionMethod, {
			session: 'copilotcli:/session-1',
			chat: 'vendor-chat://opaque.example/threads/chat-1',
		}));
		const setExtension = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, SetAgentExtensionEnabledExtensionMethod, {
			extensionId: 'user:preview',
			enabled: false,
			session: 'copilotcli:/session-1',
			chat: 'vendor-chat://opaque.example/threads/chat-1',
		}));

		assert.deepStrictEqual({
			supported: supportsAgentHostCopilotExtensions(initialized.result as InitializeResult),
			listExtensions: await listExtensions,
			listCalls: agentService.listAgentExtensionsCalls,
			setExtension: await setExtension,
			setCalls: agentService.setAgentExtensionEnabledCalls,
		}, {
			supported: true,
			listExtensions: {
				jsonrpc: '2.0',
				id: 20,
				result: {
					mode: 'load_and_augment',
					extensions: [{
						id: 'user:preview',
						name: 'Preview',
						resource: 'file:///extensions/preview/extension.mjs',
						source: 'user',
						status: 'running',
					}],
				},
			},
			listCalls: [{ session: 'copilotcli:/session-1', chat: 'vendor-chat://opaque.example/threads/chat-1' }],
			setExtension: { jsonrpc: '2.0', id: 21, result: null },
			setCalls: [{ extensionId: 'user:preview', enabled: false, session: 'copilotcli:/session-1', chat: 'vendor-chat://opaque.example/threads/chat-1' }],
		});
	});

	test('rejects Copilot extension mutation from relay connections', async () => {
		const relay = disposables.add(new MockProtocolServer());
		const relayHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: true },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'relay-client' }));
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));

		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, SetAgentExtensionEnabledExtensionMethod, {
			extensionId: 'user:preview',
			enabled: false,
		}));
		await relayHandler.whenIdle();

		assert.deepStrictEqual({
			supported: supportsAgentHostCopilotExtensions(initialized.result as InitializeResult),
			response: await response,
			setCalls: agentService.setAgentExtensionEnabledCalls,
		}, {
			supported: false,
			response: {
				jsonrpc: '2.0',
				id: 20,
				error: {
					code: JsonRpcErrorCodes.InvalidRequest,
					message: 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.',
				},
			},
			setCalls: [],
		});
	});

	test('rejects empty Copilot extension scope parameters', async () => {
		const transport = connectClient('client-copilot-extension-invalid-scope');
		const requests = [
			[20, request(20, ListAgentExtensionsExtensionMethod, { session: '' })],
			[21, request(21, ListAgentExtensionsExtensionMethod, { chat: '' })],
			[22, request(22, ListAgentExtensionsExtensionMethod, { chat: 'vendor-chat:/peer' })],
			[23, request(23, SetAgentExtensionEnabledExtensionMethod, { extensionId: 'user:preview', enabled: false, session: '' })],
			[24, request(24, SetAgentExtensionEnabledExtensionMethod, { extensionId: 'user:preview', enabled: false, chat: '' })],
		] as const;
		const responses = requests.map(([id, message]) => {
			const response = waitForResponse(transport, id);
			transport.simulateMessage(message);
			return response;
		});

		assert.deepStrictEqual({
			errorCodes: (await Promise.all(responses)).map(message => hasKey(message, { error: true }) ? message.error?.code : undefined),
			listCalls: agentService.listAgentExtensionsCalls,
			setCalls: agentService.setAgentExtensionEnabledCalls,
		}, {
			errorCodes: [
				JsonRpcErrorCodes.InvalidParams,
				JsonRpcErrorCodes.InvalidParams,
				JsonRpcErrorCodes.InvalidParams,
				JsonRpcErrorCodes.InvalidParams,
				JsonRpcErrorCodes.InvalidParams,
			],
			listCalls: [],
			setCalls: [],
		});
	});

	test('does not advertise or route Copilot extension methods when host extension methods are disabled', async () => {
		const disabledServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, disabledServer,
			{ allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport());
		disabledServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'disabled-extension-methods' }));
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));

		const listResponse = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, ListAgentExtensionsExtensionMethod, {}));
		const setResponse = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, SetAgentExtensionEnabledExtensionMethod, { extensionId: 'user:preview', enabled: false }));

		assert.deepStrictEqual({
			supported: supportsAgentHostCopilotExtensions(initialized.result as InitializeResult),
			errorCodes: [await listResponse, await setResponse].map(message => hasKey(message, { error: true }) ? message.error?.code : undefined),
			listCalls: agentService.listAgentExtensionsCalls,
			setCalls: agentService.setAgentExtensionEnabledCalls,
		}, {
			supported: false,
			errorCodes: [JsonRpcErrorCodes.MethodNotFound, JsonRpcErrorCodes.MethodNotFound],
			listCalls: [],
			setCalls: [],
		});
	});

	test('rejects invalid session import params before routing', async () => {
		const transport = connectClient('client-import-invalid');
		for (const [index, params] of [
			undefined, null, [], {}, { session: 1 }, { session: 'session-1' },
			{ session: 'copilotcli:/' }, { session: 'copilotcli://host/session' },
			{ session: 'copilotcli:/session?query' }, { session: 'copilotcli:/session#fragment' },
			{ session: buildChatUri('copilotcli:/session-1', 'peer-1') },
		].entries()) {
			const id = index + 20;
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, 'vscode/importSession', params));
			const message = await response;
			assert.ok(isJsonRpcResponse(message) && hasKey(message, { error: true }) && message.error?.code === JsonRpcErrorCodes.InvalidParams);
		}
		assert.deepStrictEqual(agentService.importedSessions, []);
	});

	test('does not advertise or route session import when the service does not support it', async () => {
		const unsupported: IAgentService = agentService;
		unsupported.importSession = undefined;
		const transport = connectClient('client-import-unsupported');
		const initialized = findResponse(transport.sent, 1);
		assert.ok(initialized && hasKey(initialized, { result: true }));
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/importSession', { session: 'copilotcli:/session-1' }));
		assert.deepStrictEqual({
			supported: supportsAgentHostSessionImport(initialized.result as InitializeResult),
			response: await response,
			imported: agentService.importedSessions,
		}, {
			supported: false,
			response: { jsonrpc: '2.0', id: 20, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: vscode/importSession' } },
			imported: [],
		});
	});

	test('propagates session import persistence errors', async () => {
		const transport = connectClient('client-import-error');
		const error = new Error('Import persistence failed');
		agentService.importSession = async () => { throw error; };
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, 'vscode/importSession', { session: 'copilotcli:/session-1' }));
		assert.deepStrictEqual(await response, {
			jsonrpc: '2.0', id: 20,
			error: { code: JSON_RPC_INTERNAL_ERROR, message: error.stack },
		});
	});

	test('advertises and routes artifact removal through the extension request', async () => {
		const transport = connectClient('client-remove-artifact');
		const initializeResponse = findResponse(transport.sent, 1);
		assert.ok(initializeResponse && hasKey(initializeResponse, { result: true }));
		const initializeResult = initializeResponse.result as InitializeResult;
		const responsePromise = waitForResponse(transport, 20);

		transport.simulateMessage(request(20, RemoveSessionArtifactExtensionMethod, {
			session: 'copilotcli:/session-1',
			artifactId: 'artifact-1',
		}));

		assert.deepStrictEqual({
			supported: supportsAgentHostArtifactRemoval(initializeResult),
			legacy: supportsAgentHostArtifactRemoval({ ...initializeResult, _meta: undefined }),
			malformed: supportsAgentHostArtifactRemoval({ ...initializeResult, _meta: { 'vscode.removeSessionArtifact': 'true' } }),
			uninitialized: supportsAgentHostArtifactRemoval(undefined),
			response: await responsePromise,
			calls: agentService.removeSessionArtifactCalls,
		}, {
			supported: true,
			legacy: false,
			malformed: false,
			uninitialized: false,
			response: { jsonrpc: '2.0', id: 20, result: null },
			calls: [{ session: 'copilotcli:/session-1', artifactId: 'artifact-1' }],
		});
	});

	test('reports only the request that removed an entry, as the removal found it', async () => {
		stateManager.createSession(makeSessionSummary());
		agentService.removableArtifacts.set('artifact-1', { id: 'artifact-1', chat: defaultChatUri, type: SessionArtifactType.PullRequest, label: 'Fix', isArtifact: true, link: 'https://github.com/microsoft/vscode/pull/1', isGitHub: true });
		const transport = connectClient('client-remove-artifact-telemetry');
		const first = waitForResponse(transport, 20);
		const overlapping = waitForResponse(transport, 21);
		transport.simulateMessage(request(20, RemoveSessionArtifactExtensionMethod, { session: sessionUri, artifactId: 'artifact-1' }));
		transport.simulateMessage(request(21, RemoveSessionArtifactExtensionMethod, { session: sessionUri, artifactId: 'artifact-1' }));

		assert.deepStrictEqual({
			responses: await Promise.all([first, overlapping]),
			removed: telemetryService.events.filter(event => event.eventName === 'agentHost.artifactRemoved').map(event => event.data),
		}, {
			responses: [{ jsonrpc: '2.0', id: 20, result: null }, { jsonrpc: '2.0', id: 21, result: null }],
			removed: [{
				provider: 'copilot',
				agentSessionId: 'test-session',
				turnId: undefined,
				toolCallId: undefined,
				initiator: 'user',
				kind: SessionArtifactType.PullRequest,
				category: 'artifact',
				isGitHub: true,
			}],
		});
	});

	test('rejects invalid artifact removal extension params before routing', async () => {
		const transport = connectClient('client-remove-artifact-invalid');
		const invalidParams = [
			undefined, null, [], {},
			{ session: 1, artifactId: 'artifact-1' },
			{ session: 'session-1', artifactId: 'artifact-1' },
			{ session: 'copilotcli:/', artifactId: 'artifact-1' },
			{ session: buildChatUri('copilotcli:/session-1', 'peer-1'), artifactId: 'artifact-1' },
			{ session: 'copilotcli:/session-1' },
			{ session: 'copilotcli:/session-1', artifactId: 1 },
			{ session: 'copilotcli:/session-1', artifactId: '' },
			{ session: 'copilotcli:/session-1', artifactId: ' ' },
		];
		for (const [index, params] of invalidParams.entries()) {
			const id = index + 20;
			const responsePromise = waitForResponse(transport, id);
			transport.simulateMessage(request(id, RemoveSessionArtifactExtensionMethod, params));
			const response = await responsePromise;
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams, JSON.stringify(params));
		}
		assert.deepStrictEqual(agentService.removeSessionArtifactCalls, []);
	});

	test('propagates artifact removal extension errors', async () => {
		const transport = connectClient('client-remove-artifact-error');
		const error = new Error('artifact persistence failed');
		agentService.removeSessionArtifact = async () => { throw error; };
		const responsePromise = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, RemoveSessionArtifactExtensionMethod, { session: 'copilotcli:/session-1', artifactId: 'artifact-1' }));
		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 20,
			error: { code: JSON_RPC_INTERNAL_ERROR, message: error.stack },
		});
	});

	suite('resource resolution', () => {
		for (const [fileErrorCode, protocolErrorCode] of [
			[FileSystemProviderErrorCode.FileNotFound, AhpErrorCodes.NotFound],
			[FileSystemProviderErrorCode.NoPermissions, AhpErrorCodes.PermissionDenied],
			[FileSystemProviderErrorCode.Unavailable, JSON_RPC_INTERNAL_ERROR],
			[FileSystemProviderErrorCode.Unknown, JSON_RPC_INTERNAL_ERROR],
		] as const) {
			test(`preserves filesystem error classification across the protocol (${fileErrorCode})`, async () => {
				const resources = disposables.add(new FileSystemResources(new class extends mock<IFileService>() {
					override async stat(): Promise<never> {
						throw createFileSystemProviderError('Stat failed', fileErrorCode);
					}
				}));
				agentService.resourceResolve = params => resources.resolve(params);
				const transport = disposables.add(connectClient('resource-resolution'));
				const response = waitForResponse(transport, 20);
				const uri = 'file:///repo.worktrees/session';
				transport.simulateMessage(request(20, 'resourceResolve', { channel: 'ahp-root://', uri, followSymlinks: false }));
				assert.deepStrictEqual(await response, {
					jsonrpc: '2.0',
					id: 20,
					error: {
						code: protocolErrorCode,
						message: fileErrorCode === FileSystemProviderErrorCode.FileNotFound ? `Resource not found: ${uri}`
							: fileErrorCode === FileSystemProviderErrorCode.NoPermissions ? `Permission denied: ${uri}`
								: `Failed to resolve resource: ${uri}: Stat failed`,
					},
				});
			});
		}
	});

	suite('worktree disk usage', () => {
		let root: string;
		let allocatedBytes: number;

		setup(async () => {
			root = URI.file(await mkdtemp(join(process.cwd(), '.build', 'worktree-measurement-'))).fsPath;
			await mkdir(join(root, 'node_modules'));
			await writeFile(join(root, 'node_modules', 'package.json'), '1234567890');
			allocatedBytes = Number((await lstat(join(root, 'node_modules', 'package.json'), { bigint: true })).blocks * 512n);
		});

		teardown(async () => {
			await rm(root, { recursive: true, force: true });
		});

		for (const allowExtensionMethods of [true, false]) {
			test(`advertises and routes managed inventory and cleanup with generic extension methods ${allowExtensionMethods ? 'enabled' : 'disabled'}`, async () => {
				const localServer = disposables.add(new MockProtocolServer());
				disposables.add(new ProtocolServerHandler(
					agentService, stateManager, localServer, { allowExtensionMethods },
					disposables.add(new AgentHostFileSystemProvider()), logService, agentHostTelemetryService, managedSettingsService, clientConnections, devContainerService,
					NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const calls: string[][] = [];
				const forced: boolean[] = [];
				agentService.sessionWorktreeCleanup = async () => ({ state: 'unknown' });
				agentService.listManagedWorktrees = async repositories => {
					calls.push(repositories.map(repository => repository.toString()));
					return [];
				};
				agentService.cleanupManagedWorktree = async (repository, worktree, branch, force) => {
					calls.push([repository.toString(), worktree.toString(), branch]);
					forced.push(force === true);
				};
				const transport = disposables.add(new MockProtocolTransport());
				const initialization = waitForResponse(transport, 1);
				localServer.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'managed-worktrees' }));
				const initialized = await initialization;
				assert.ok(hasKey(initialized, { result: true }));
				assert.strictEqual(supportsAgentHostManagedWorktrees(initialized.result as InitializeResult), true);
				assert.strictEqual(supportsForceWorktreeCleanup(initialized.result as InitializeResult), true);
				const inventory = waitForResponse(transport, 20);
				transport.simulateMessage(request(20, 'vscode/listManagedWorktrees', { repositories: ['file:///repo'] }));
				assert.deepStrictEqual(await inventory, { jsonrpc: '2.0', id: 20, result: [] });
				const cleanup = waitForResponse(transport, 21);
				transport.simulateMessage(request(21, 'vscode/cleanupManagedWorktree', { repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered', branch: 'agents/recovered' }));
				await cleanup;
				const forceCleanup = waitForResponse(transport, 22);
				transport.simulateMessage(request(22, 'vscode/cleanupManagedWorktree', { repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered', branch: 'agents/recovered', force: true }));
				await forceCleanup;
				assert.deepStrictEqual({ calls, forced }, {
					calls: [['file:///repo'], ['file:///repo', 'file:///repo.worktrees/recovered', 'agents/recovered'], ['file:///repo', 'file:///repo.worktrees/recovered', 'agents/recovered']],
					forced: [false, true],
				});
			});
		}

		test('rejects managed cleanup without its expected branch', async () => {
			agentService.cleanupManagedWorktree = async () => { throw new Error('Must not be called'); };
			const transport = connectClient('managed-worktrees-invalid');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/cleanupManagedWorktree', { repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered' }));
			const result = await response;
			assert.ok(hasKey(result, { error: true }) && result.error?.code === JsonRpcErrorCodes.InvalidParams);
		});

		test('routes cleanup state and retry requests to the owning host', async () => {
			const calls: { session: string; retry: boolean }[] = [];
			agentService.sessionWorktreeCleanup = async (session, retry) => {
				calls.push({ session: session.toString(), retry });
				return { state: 'failed', message: 'permission denied' };
			};
			const transport = connectClient('worktree-cleanup');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/sessionWorktreeCleanup', { session: 'opaque-session://host/session', retry: true }));
			assert.deepStrictEqual({ response: await response, calls }, {
				response: { jsonrpc: '2.0', id: 20, result: { state: 'failed', message: 'permission denied' } },
				calls: [{ session: 'opaque-session://host/session', retry: true }],
			});
		});

		test('rejects malformed cleanup requests without scheduling removal', async () => {
			agentService.sessionWorktreeCleanup = async () => { throw new Error('Must not be called'); };
			const transport = connectClient('worktree-cleanup-invalid');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/sessionWorktreeCleanup', { session: 'opaque-session://host/session', retry: 'true' }));
			const result = await response;
			assert.ok(hasKey(result, { error: true }) && result.error?.code === JsonRpcErrorCodes.InvalidParams);
		});

		test('routes preparation separately from cleanup and rejects malformed preparation', async () => {
			const calls: string[] = [];
			agentService.prepareSessionWorktreeCleanup = async session => { calls.push(session.toString()); };
			agentService.sessionWorktreeCleanup = async () => { throw new Error('Must not schedule removal'); };
			const transport = connectClient('worktree-preparation');
			const valid = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/prepareSessionWorktreeCleanup', { session: 'opaque-session://host/session' }));
			await valid;
			const invalid = waitForResponse(transport, 21);
			transport.simulateMessage(request(21, 'vscode/prepareSessionWorktreeCleanup', { session: false }));
			const response = await invalid;
			assert.deepStrictEqual({ calls, invalid: hasKey(response, { error: true }) && response.error?.code }, {
				calls: ['opaque-session://host/session'], invalid: JsonRpcErrorCodes.InvalidParams,
			});
		});

		test('routes confirmed force cleanup and rejects malformed force flags', async () => {
			const calls: { session: string; retry: boolean; force: boolean | undefined }[] = [];
			agentService.sessionWorktreeCleanup = async (session, retry, force) => {
				calls.push({ session: session.toString(), retry, force });
				return { state: 'unknown' };
			};
			agentService.cleanupManagedWorktree = async () => { throw new Error('Must not be called'); };
			const transport = connectClient('force-worktree-cleanup');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/sessionWorktreeCleanup', { session: 'opaque-session://host/session', retry: true, force: true }));
			await response;
			const invalidSession = waitForResponse(transport, 21);
			transport.simulateMessage(request(21, 'vscode/sessionWorktreeCleanup', { session: 'opaque-session://host/session', retry: true, force: 'true' }));
			const invalidManaged = waitForResponse(transport, 22);
			transport.simulateMessage(request(22, 'vscode/cleanupManagedWorktree', { repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered', branch: 'agents/recovered', force: 'true' }));
			const results = await Promise.all([invalidSession, invalidManaged]);
			assert.deepStrictEqual({
				calls, errors: results.map(result => hasKey(result, { error: true }) ? result.error?.code : undefined),
			}, { calls: [{ session: 'opaque-session://host/session', retry: true, force: true }], errors: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams] });
		});

		test('returns aggregate bytes without routing per-file resource requests', async () => {
			const transport = connectClient('worktree-measurement');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'measurement',
			}));
			assert.deepStrictEqual(await response, { jsonrpc: '2.0', id: 20, result: { sizeBytes: allocatedBytes } });
		});

		test('routes the advertised session identity to the host size cache', async () => {
			const sessions: (string | undefined)[] = [];
			agentService.measureWorktreeDiskUsage = async (_root, _token, session) => {
				sessions.push(session?.toString());
				return allocatedBytes;
			};
			const transport = connectClient('worktree-cache');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'cached', session: 'other-host:/opaque/session',
			}));
			await response;
			assert.deepStrictEqual(sessions, ['other-host:/opaque/session']);
		});

		test('allows a protocol measurement to finish after thirty seconds', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			agentService.measureWorktreeDiskUsage = async (_uri, token) => {
				await raceCancellationError(timeout(30_000), token);
				return allocatedBytes;
			};
			const transport = connectClient('worktree-slow');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'slow-measurement',
			}));
			assert.deepStrictEqual(await response, { jsonrpc: '2.0', id: 20, result: { sizeBytes: allocatedBytes } });
		}));

		test('shares the two-scan budget across separate protocol handlers', async () => {
			const gate = new DeferredPromise<void>();
			const saturated = new DeferredPromise<void>();
			let started = 0;
			let active = 0;
			let maximum = 0;
			const sharedMeasurements = disposables.add(new AgentHostWorktreeDiskUsageService({
				opendir,
				lstat: async path => {
					if (path !== root) {
						return lstat(path, { bigint: true });
					}
					started++;
					active++;
					maximum = Math.max(maximum, active);
					if (active === 2) {
						saturated.complete();
					}
					await gate.p;
					try {
						return await lstat(path, { bigint: true });
					} finally {
						active--;
					}
				},
			}, new class extends mock<IAgentHostDatabase>() { }(), stateManager));
			agentService.measureWorktreeDiskUsage = (uri, token) => sharedMeasurements.measure(uri, token);
			const secondServer = disposables.add(new MockProtocolServer());
			disposables.add(new ProtocolServerHandler(
				agentService, stateManager, secondServer, {},
				fileSystemProvider, logService, agentHostTelemetryService, managedSettingsService,
				clientConnections, devContainerService, NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const first = connectClient('worktree-first-endpoint');
			const second = disposables.add(new MockProtocolTransport());
			secondServer.simulateConnection(second);
			second.simulateMessage(request(1, 'initialize', { clientId: 'worktree-second-endpoint', protocolVersions: [PROTOCOL_VERSION] }));
			const responses = [first, first, second, second].map((transport, index) => {
				const id = index + 20;
				const response = waitForResponse(transport, id);
				transport.simulateMessage(request(id, 'vscode/measureWorktreeDiskUsage', {
					uri: URI.file(root).toString(), requestId: `measurement-${index}`,
				}));
				return response;
			});
			await saturated.p;
			const beforeRelease = { started, maximum };
			gate.complete();
			const results = await Promise.all(responses);
			assert.deepStrictEqual({ beforeRelease, started, maximum, results }, {
				beforeRelease: { started: 2, maximum: 2 },
				started: 4,
				maximum: 2,
				results: Array.from({ length: 4 }, (_, index) => ({ jsonrpc: '2.0', id: index + 20, result: { sizeBytes: allocatedBytes } })),
			});
		});

		test('cancels an in-flight walk on the owning connection', async () => {
			const transport = connectClient('worktree-cancel');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'measurement',
			}));
			const cancelled = waitForResponse(transport, 21);
			transport.simulateMessage(request(21, 'vscode/cancelWorktreeDiskUsage', { requestId: 'measurement' }));
			await cancelled;
			assert.ok(hasKey(await response, { error: true }));
		});

		test('does not let a different connection cancel a walk', async () => {
			const transport = connectClient('worktree-owner');
			const other = connectClient('worktree-other');
			const response = waitForResponse(transport, 20);
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'measurement',
			}));
			const cancelled = waitForResponse(other, 21);
			other.simulateMessage(request(21, 'vscode/cancelWorktreeDiskUsage', { requestId: 'measurement' }));
			await cancelled;
			assert.deepStrictEqual(await response, { jsonrpc: '2.0', id: 20, result: { sizeBytes: allocatedBytes } });
		});

		test('cancels measurements when their transport disconnects', async () => {
			const transport = connectClient('worktree-disconnect');
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', {
				uri: URI.file(root).toString(), requestId: 'measurement',
			}));
			transport.simulateClose();
			await handler.whenIdle();
			assert.strictEqual(findResponse(transport.sent, 20), undefined);
		});

		test('rejects duplicate active request ids', async () => {
			const transport = connectClient('worktree-duplicate');
			const first = waitForResponse(transport, 20);
			const params = { uri: URI.file(root).toString(), requestId: 'measurement' };
			transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', params));
			const duplicate = waitForResponse(transport, 21);
			transport.simulateMessage(request(21, 'vscode/measureWorktreeDiskUsage', params));
			const response = await duplicate;
			assert.ok(hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams);
			await first;
		});

		for (const params of [
			{}, { uri: 1, requestId: 'a' }, { uri: URI.file('/worktree').toString() },
			{ uri: 'https://example.com/worktree', requestId: 'a' },
			{ uri: 'file:relative', requestId: 'a' },
		]) {
			test(`rejects invalid measurement params (${JSON.stringify(params)})`, async () => {
				const transport = connectClient('worktree-invalid');
				const response = waitForResponse(transport, 20);
				transport.simulateMessage(request(20, 'vscode/measureWorktreeDiskUsage', params));
				const result = await response;
				assert.ok(hasKey(result, { error: true }) && result.error?.code === JsonRpcErrorCodes.InvalidParams);
			});
		}
	});

	test('routes stopping background work through the extension request', async () => {
		const transport = connectClient('client-stop-background-work');
		const chat = buildChatUri('copilotcli:/session-1', 'peer-1');
		const responsePromise = waitForResponse(transport, 20);

		transport.simulateMessage(request(20, StopBackgroundWorkExtensionMethod, { chat, id: 'shell:3' }));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.stopBackgroundWorkCalls,
		}, {
			response: { jsonrpc: '2.0', id: 20, result: { stopped: true } },
			calls: [{ chat: URI.parse(chat).toString(), id: 'shell:3' }],
		});
	});

	test('routes detaching sessions from workspaces to the agent service, and refuses it on relay connections', async () => {
		const transport = connectClient('client-detach-workspace');
		const workspaceFile = URI.file('/work/agents.code-workspace').toString();
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, DetachSessionsFromWorkspaceExtensionMethod, { workspaceFiles: [workspaceFile] }));
		const invalid = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, DetachSessionsFromWorkspaceExtensionMethod, { workspaceFiles: 'not-an-array' }));

		const relay = disposables.add(new MockProtocolServer());
		const relayHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: true },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const relayTransport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		relay.simulateConnection(relayTransport);
		relayTransport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'relay-client' }));
		const relayed = waitForResponse(relayTransport, 20);
		relayTransport.simulateMessage(request(20, DetachSessionsFromWorkspaceExtensionMethod, { workspaceFiles: [workspaceFile] }));
		await relayHandler.whenIdle();

		const errorCode = (message: ProtocolMessage) => hasKey(message, { error: true }) ? message.error?.code : undefined;
		assert.deepStrictEqual({
			response: await response,
			invalid: errorCode(await invalid),
			relayed: errorCode(await relayed),
			calls: agentService.detachSessionsFromWorkspaceCalls,
		}, {
			response: { jsonrpc: '2.0', id: 20, result: { sessions: ['copilotcli:/session-1'] } },
			invalid: JsonRpcErrorCodes.InvalidParams,
			relayed: JsonRpcErrorCodes.InvalidRequest,
			calls: [[workspaceFile]],
		});
	});

	test('answers a detach that failed for some sessions with an error the client does not take for an absent method', async () => {
		const transport = connectClient('client-detach-workspace-failed');
		agentService.detachSessionsFromWorkspaceError = new Error('Failed to detach 1 of 2 sessions from their workspace');
		const response = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, DetachSessionsFromWorkspaceExtensionMethod, { workspaceFiles: [URI.file('/work/agents.code-workspace').toString()] }));
		const message = await response;
		const error = hasKey(message, { error: true }) ? message.error : undefined;
		assert.deepStrictEqual({ code: error?.code === JsonRpcErrorCodes.MethodNotFound ? 'method-not-found' : typeof error?.code, failed: error?.message.includes('1 of 2') }, { code: 'number', failed: true });
	});

	test('rejects invalid background work stop params before routing', async () => {
		const transport = connectClient('client-stop-background-work-invalid');
		const chat = buildChatUri('copilotcli:/session-1', 'peer-1');
		const invalidParams = [
			undefined, null, [], {},
			{ chat },
			{ chat, id: 1 },
			{ chat, id: '' },
			{ chat, id: ' ' },
			{ chat: 1, id: 'shell:3' },
			{ chat: 'not a uri', id: 'shell:3' },
			{ chat: 'copilotcli:/session-1', id: 'shell:3' },
		];
		for (const [index, params] of invalidParams.entries()) {
			const id = index + 20;
			const responsePromise = waitForResponse(transport, id);
			transport.simulateMessage(request(id, StopBackgroundWorkExtensionMethod, params));
			const response = await responsePromise;
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams, JSON.stringify(params));
		}
		assert.deepStrictEqual(agentService.stopBackgroundWorkCalls, []);
	});

	test('routes shell authentication answers and cancellations through the extension request', async () => {
		const transport = connectClient('client-shell-authentication');
		const chat = buildChatUri('copilotcli:/session-1', 'peer-1');
		const answered = waitForResponse(transport, 20);
		transport.simulateMessage(request(20, AnswerShellAuthenticationExtensionMethod, { chat, requestId: 'prompt-1', answer: 'secret' }));
		const cancelled = waitForResponse(transport, 21);
		transport.simulateMessage(request(21, AnswerShellAuthenticationExtensionMethod, { chat, requestId: 'prompt-2' }));

		assert.deepStrictEqual({
			answered: await answered,
			cancelled: await cancelled,
			calls: agentService.answerShellAuthenticationCalls,
		}, {
			answered: { jsonrpc: '2.0', id: 20, result: { delivered: true } },
			cancelled: { jsonrpc: '2.0', id: 21, result: { delivered: true } },
			calls: [
				{ chat: URI.parse(chat).toString(), requestId: 'prompt-1', answer: 'secret' },
				{ chat: URI.parse(chat).toString(), requestId: 'prompt-2', answer: undefined },
			],
		});
	});

	test('rejects invalid shell authentication params before routing', async () => {
		const transport = connectClient('client-shell-authentication-invalid');
		const chat = buildChatUri('copilotcli:/session-1', 'peer-1');
		const invalidParams = [
			undefined, null, [], {},
			{ chat },
			{ chat, requestId: 1 },
			{ chat, requestId: ' ' },
			{ chat, requestId: 'prompt-1', answer: 1 },
			{ chat: 'not a uri', requestId: 'prompt-1' },
			{ chat: 'copilotcli:/session-1', requestId: 'prompt-1' },
		];
		for (const [index, params] of invalidParams.entries()) {
			const id = index + 20;
			const responsePromise = waitForResponse(transport, id);
			transport.simulateMessage(request(id, AnswerShellAuthenticationExtensionMethod, params));
			const response = await responsePromise;
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { error: true }) && response.error?.code === JsonRpcErrorCodes.InvalidParams, JSON.stringify(params));
		}
		assert.deepStrictEqual(agentService.answerShellAuthenticationCalls, []);
	});

	test('answers decisions for direct clients only, without extra request properties, and keeps the failure kind', async () => {
		// The local renderer's data plane may not use host-control methods, but decisions are not host control.
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const advertised = (relay: boolean, target = server) => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.Unknown, relay ? 'relay-decisions' : undefined));
			target.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: getAgentHostClientProtocolVersions(true), clientId: relay ? 'relay-decisions' : 'direct-decisions-init' }));
			const resp = findResponse(transport.sent, 1);
			return supportsAgentHostDecisions(resp && hasKey(resp, { result: true }) ? resp.result as IAgentHostExtensionInitializeResult : undefined);
		};
		const transport = connectClient('client-decisions');
		const send = async (id: number, params: unknown) => {
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, AskDecisionsExtensionMethod, params));
			const result = await response;
			return hasKey(result as JsonRpcResponse, { error: true })
				? { code: (result as { error: { code: number } }).error.code, data: (result as { error: { data?: unknown } }).error.data }
				: (result as { result: unknown }).result;
		};
		const question = { kind: 'boolean', name: 'needsYou', instructions: 'Needs the user?' };
		const answered = await send(20, { context: { kind: 'text', text: 'Done.' }, questions: [question], purpose: 'test', gitHubToken: 'smuggled' });
		const invalid = await send(21, { context: { kind: 'text', text: 'Done.' }, questions: [{ kind: 'boolean', name: 'needsYou' }] });
		agentService.askDecisionsError = new AgentDecisionsUnavailableError({ kind: 'rateLimited', retryAfterMs: 1000 });
		const failed = await send(22, { context: { kind: 'text', text: 'Done.' }, questions: [question] });

		assert.deepStrictEqual({ direct: advertised(false), localRenderer: advertised(false, localServer), relayed: advertised(true), answered, invalid, failed, calls: agentService.askDecisionsCalls }, {
			direct: true,
			localRenderer: true,
			relayed: false,
			answered: { model: 'decisions-model', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] },
			invalid: { code: JsonRpcErrorCodes.InvalidParams, data: undefined },
			failed: { code: JSON_RPC_INTERNAL_ERROR, data: { kind: 'rateLimited', retryAfterMs: 1000 } },
			calls: [
				{ context: { kind: 'text', text: 'Done.' }, questions: [question], purpose: 'test' },
				{ context: { kind: 'text', text: 'Done.' }, questions: [question] },
			],
		});
	});

	test('fails a decisions request that the runtime never answers with a timeout', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const transport = connectClient('client-decisions-timeout');
		agentService.askDecisionsHangs = true;
		const response = waitForResponse(transport, 30);
		transport.simulateMessage(request(30, AskDecisionsExtensionMethod, { context: { kind: 'text', text: 'Done.' }, questions: [{ kind: 'boolean', name: 'needsYou', instructions: 'Needs the user?' }], timeoutMs: 1_000 }));
		const result = await response as { error: { code: number; data?: unknown } };

		assert.deepStrictEqual({ code: result.error.code, data: result.error.data }, { code: JSON_RPC_INTERNAL_ERROR, data: { kind: 'timeout' } });
	}));

	test('creates a detached worktree through the extension request', async () => {
		const transport = connectClient('client-prepare-worktree');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 20);

		transport.simulateMessage(request(20, 'vscode/createAgentHostDetachedWorktree', {
			session: 'copilotcli:/session-1',
			prompt: 'Fix the issue',
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.createDetachedWorktreeCalls,
		}, {
			response: {
				jsonrpc: '2.0',
				id: 20,
				result: { handle: '00000000-0000-4000-8000-000000000001', resource: 'file:///workspace.worktrees/prepared' },
			},
			calls: [{ session: 'copilotcli:/session-1', prompt: 'Fix the issue' }],
		});
	});

	test('updates a detached worktree archive state through the extension request', async () => {
		const transport = connectClient('client-archive-prepared-worktree');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 21);

		transport.simulateMessage(request(21, 'vscode/setAgentHostDetachedWorktreeArchived', {
			handle: '00000000-0000-4000-8000-000000000001',
			archived: true,
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.setDetachedWorktreeArchivedCalls,
		}, {
			response: { jsonrpc: '2.0', id: 21, result: null },
			calls: [{ handle: '00000000-0000-4000-8000-000000000001', archived: true }],
		});
	});

	test('claims a detached worktree through the extension request', async () => {
		const transport = connectClient('client-claim-detached-worktree');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 24);
		const handle = '00000000-0000-4000-8000-000000000001';

		transport.simulateMessage(request(24, 'vscode/claimAgentHostDetachedWorktree', { handle }));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.claimDetachedWorktreeCalls,
		}, {
			response: { jsonrpc: '2.0', id: 24, result: null },
			calls: [handle],
		});
	});

	test('deletes a detached worktree through the extension request', async () => {
		const transport = connectClient('client-delete-detached-worktree');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 22);

		transport.simulateMessage(request(22, 'vscode/deleteAgentHostDetachedWorktree', {
			handle: '00000000-0000-4000-8000-000000000001',
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.deleteDetachedWorktreeCalls,
		}, {
			response: { jsonrpc: '2.0', id: 22, result: null },
			calls: ['00000000-0000-4000-8000-000000000001'],
		});
	});

	test('reconciles detached worktrees through the extension request', async () => {
		const transport = connectClient('client-reconcile-detached-worktrees');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 23);
		const activeHandles = ['00000000-0000-4000-8000-000000000001'];

		transport.simulateMessage(request(23, 'vscode/reconcileAgentHostDetachedWorktrees', {
			scope: 'file:///workspace',
			activeHandles,
		}));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.reconcileDetachedWorktreesCalls,
		}, {
			response: { jsonrpc: '2.0', id: 23, result: null },
			calls: [{ scope: 'file:///workspace', activeHandles }],
		});
	});

	test('rejects a debug-log chat belonging to another session', async () => {
		const transport = connectClient('client-debug-logs-wrong-chat');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 19);

		transport.simulateMessage(request(19, 'vscode/collectAgentHostDebugLogs', {
			session: 'copilotcli:/session-1',
			chat: buildChatUri('copilotcli:/session-2', 'peer-1'),
			kind: 'archive',
		}));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 19,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: 'chat must belong to the requested Agent Session' },
		});
	});

	test('rejects a non-string Agent Host session state file session', async () => {
		const transport = connectClient('client-session-state-file-invalid');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 18);

		transport.simulateMessage(request(18, 'vscode/getAgentHostSessionStateFile', { session: 123 }));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 18,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: 'session must be a URI string' },
		});
	});

	test('rejects an invalid Agent Host debug log artifact kind', async () => {
		const transport = connectClient('client-debug-logs-invalid');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 13);

		transport.simulateMessage(request(13, 'vscode/collectAgentHostDebugLogs', { session: 'copilotcli:/session-1', kind: 'tgz' }));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 13,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: `Error in property 'kind': Expected one of: archive, directory` },
		});
	});

	test('collects Agent Host debug logs without a session', async () => {
		const transport = connectClient('client-debug-logs-no-session');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 16);

		transport.simulateMessage(request(16, 'vscode/collectAgentHostDebugLogs', { kind: 'archive' }));

		assert.deepStrictEqual({
			response: await responsePromise,
			calls: agentService.collectDebugLogsCalls.at(-1),
		}, {
			response: {
				jsonrpc: '2.0',
				id: 16,
				result: { kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true, size: 1024, uncompressedSize: 2048, entries: [{ path: 'agenthost.log', size: 2048 }] },
			},
			calls: { session: undefined, chat: undefined, kind: 'archive' },
		});
	});

	test('rejects a non-string Agent Host debug log session', async () => {
		const transport = connectClient('client-debug-logs-invalid-session');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 14);

		transport.simulateMessage(request(14, 'vscode/collectAgentHostDebugLogs', { session: 123, kind: 'archive' }));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 14,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: `Error in property 'session': Expected string, but got number` },
		});
	});

	test('rejects non-object Agent Host debug log params', async () => {
		const transport = connectClient('client-debug-logs-invalid-params');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 15);

		transport.simulateMessage(request(15, 'vscode/collectAgentHostDebugLogs', null));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 15,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Expected object' },
		});
	});

	test('rejects a scheme-less Agent Host debug log session', async () => {
		const transport = connectClient('client-debug-logs-invalid-session-uri');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 16);

		transport.simulateMessage(request(16, 'vscode/collectAgentHostDebugLogs', { session: 'session-1', kind: 'archive' }));

		assert.deepStrictEqual(await responsePromise, {
			jsonrpc: '2.0',
			id: 16,
			error: { code: JsonRpcErrorCodes.InvalidParams, message: 'session must be a valid URI string' },
		});
	});

	test('extension methods can be disabled without blocking session-data methods or managed settings contributions', async () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			localServer,
			{
				defaultDirectory: URI.file('/home/testuser').toString(),
				allowExtensionMethods: false,
			},
			localDisposables.add(new AgentHostFileSystemProvider()),
			logService,
			NullTelemetryService,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = new MockProtocolTransport();
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'client-extension-disabled',
		}));
		const initializeResponse = findResponse(transport.sent, 1);
		assert.ok(initializeResponse && hasKey(initializeResponse, { result: true }));
		assert.strictEqual(supportsAgentHostArtifactRemoval(initializeResponse.result as InitializeResult), true);
		assert.strictEqual(supportsAgentHostDevContainers(initializeResponse.result as InitializeResult), false);
		transport.sent.length = 0;
		transport.simulateMessage(request(2, 'shutdown', {}));
		transport.simulateMessage(request(3, DevContainerIsDockerAvailableExtensionMethod, undefined));
		const containerResponse = findResponse(transport.sent, 3);
		assert.ok(containerResponse && hasKey(containerResponse, { error: true }) && containerResponse.error?.code === JsonRpcErrorCodes.MethodNotFound);
		const removeResponsePromise = waitForResponse(transport, 4);
		transport.simulateMessage(request(4, RemoveSessionArtifactExtensionMethod, {
			session: 'copilotcli:/session-1',
			artifactId: 'artifact-1',
		}));
		transport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { disableBypassPermissionsMode: 'disable', ask: ['Shell'] },
		}));

		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2),
			shutdownCalls: agentService.shutdownCalls,
			removeResponse: await removeResponsePromise,
			removeSessionArtifactCalls: agentService.removeSessionArtifactCalls,
			managedSettingsPermissions: managedSettingsService.policy.get().permissions,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: shutdown' } },
			shutdownCalls: 0,
			removeResponse: { jsonrpc: '2.0', id: 4, result: null },
			removeSessionArtifactCalls: [{ session: 'copilotcli:/session-1', artifactId: 'artifact-1' }],
			managedSettingsPermissions: { disableBypassPermissionsMode: 'disable', ask: ['Shell'] },
		});
	});

	test('Dev Containers can be served without other extension methods', async () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		localDisposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { allowExtensionMethods: false, allowDevContainers: true },
			localDisposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, localDisposables.add(new MockDevContainerService()), NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = new MockProtocolTransport();
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'client-dev-containers' }));
		const initializeResponse = findResponse(transport.sent, 1);
		assert.ok(initializeResponse && hasKey(initializeResponse, { result: true }));
		const result = initializeResponse.result as InitializeResult;
		const dockerResponse = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, DevContainerIsDockerAvailableExtensionMethod, undefined));
		transport.simulateMessage(request(3, 'shutdown', {}));

		assert.deepStrictEqual({
			devContainers: supportsAgentHostDevContainers(result),
			environments: supportsAgentHostDevContainerEnvironments(result),
			copilotExtensions: supportsAgentHostCopilotExtensions(result),
			docker: await dockerResponse,
			shutdown: findResponse(transport.sent, 3),
			shutdownCalls: agentService.shutdownCalls,
		}, {
			devContainers: true,
			environments: true,
			copilotExtensions: false,
			docker: { jsonrpc: '2.0', id: 2, result: true },
			shutdown: { jsonrpc: '2.0', id: 3, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: shutdown' } },
			shutdownCalls: 0,
		});
	});

	test('local-test relay binds clients and grants only active clients sessions in permitted roots', async () => {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: false, relayRoots: [process.cwd()] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const root = URI.file(process.cwd()).toString();
		const connect = (lane: string, claimed: string, passive: boolean) => {
			const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket, lane, passive);
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: claimed }));
			return transport;
		};
		const mismatch = connect('lane-a', 'lane-b', false);
		const passive = connect('passive', 'passive', true);
		const active = connect('active', 'active', false);
		const create = { channel: 'copilot:///relay-session', provider: 'copilot', workingDirectories: [root] };
		const passiveResult = waitForResponse(passive, 2);
		passive.simulateMessage(request(2, 'createSession', create));
		const outsideResult = waitForResponse(active, 2);
		active.simulateMessage(request(2, 'createSession', { ...create, workingDirectories: [URI.file('/not-granted').toString()] }));
		const created = waitForResponse(active, 3);
		active.simulateMessage(request(3, 'createSession', create));
		const listed = waitForResponse(active, 4);
		active.simulateMessage(request(4, 'listSessions', {}));
		await handler.whenIdle();
		const errorCode = (message: ProtocolMessage | undefined) => message && hasKey(message, { error: true }) ? message.error?.code : undefined;
		const result = (message: ProtocolMessage) => hasKey(message, { result: true }) ? message.result : undefined;
		assert.deepStrictEqual({
			mismatch: errorCode(findResponse(mismatch.sent, 1)),
			passive: await passiveResult,
			outside: errorCode(await outsideResult),
			created: result(await created),
			listed: result(await listed),
			configs: agentService.createSessionConfigs.length,
		}, {
			mismatch: JsonRpcErrorCodes.InvalidParams,
			passive: {
				jsonrpc: '2.0', id: 2, error: {
					code: JsonRpcErrorCodes.InvalidRequest,
					message: 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.',
				},
			},
			outside: JsonRpcErrorCodes.InvalidParams,
			created: null,
			listed: { items: [] },
			configs: 1,
		});
	});

	test('relay session listing awaits directory grants and removes ungranted projects', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'relay-session-grants-'));
		try {
			const workspace = join(path, 'workspace');
			const outside = join(path, 'outside');
			await Promise.all([mkdir(workspace), mkdir(outside)]);
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ allowExtensionMethods: false, relayRoots: [workspace] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'listing-lane', false));
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'listing-lane', protocolVersions: [PROTOCOL_VERSION] }));
			for (const [name, directories, project] of [
				['allowed', [workspace], workspace],
				['outside-project', [workspace], outside],
				['mixed', [workspace, outside], workspace],
				['missing', [join(workspace, 'missing')], workspace],
				['empty', [], workspace],
			] as const) {
				agentService.listedSessions.push({
					session: URI.parse(`copilot:/${name}`),
					startTime: 1000,
					modifiedTime: 1000,
					workingDirectories: directories.map(directory => URI.file(directory)),
					project: { uri: URI.file(project), displayName: name },
				});
			}
			transport.simulateMessage(request(2, 'listSessions', {}));
			await scopedHandler.whenIdle();
			const response = findResponse(transport.sent, 2);
			const items = response && hasKey(response, { result: true }) ? (response.result as ListSessionsResult).items : undefined;
			assert.deepStrictEqual(items?.map(item => ({ resource: item.resource, project: item.project })), [
				{ resource: 'copilot:/allowed', project: { uri: URI.file(workspace).toString(), displayName: 'allowed' } },
				{ resource: 'copilot:/outside-project', project: undefined },
			]);
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('live-contract Mission Control carries subscriptions, streaming, tools, and approvals through the native handler', async () => {
		const local = connectClient('local-session-creator');
		local.simulateMessage(request(2, 'createSession', { channel: 'copilot:///local-session', provider: 'copilot', workingDirectories: [URI.file(process.cwd()).toString()] }));
		await handler.whenIdle();
		agentService.listedSessions.push({ session: URI.parse('copilot:/local-session'), startTime: 1000, modifiedTime: 1000, workingDirectories: [URI.file(process.cwd())] });
		const userData = await mkdtemp(join(process.cwd(), '.build', 'mission-control-integration-'));
		const events = new EventEmitter();
		const approvalDelivered = new DeferredPromise<void>();
		const dispatchResponseDelivered = new DeferredPromise<void>();
		const publishes: { group: string; data: { kind: string; generation?: number; data: { id?: number; result?: unknown; error?: unknown } } }[] = [];
		const closures: (number | undefined)[] = [];
		const groupPrefix = 'user.123.env.environment';
		const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
		const key = { ...(publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'fake-key', use: 'sig', alg: 'ES256' };
		const socket: IMissionControlSocket = {
			on: (event, listener) => { events.on(event, listener); },
			close: () => { events.emit('close'); },
			send: data => {
				const frame = JSON.parse(data) as { type: string; ackId?: number; group?: string; data?: { kind: string; generation?: number; data: { id?: number; result?: unknown; error?: unknown } } };
				if (frame.type === 'sendToGroup' && frame.data?.kind === 'closed') {
					closures.push(frame.data.generation);
				} else if (frame.type === 'sendToGroup' && frame.group && frame.data) {
					publishes.push({ group: frame.group, data: frame.data });
					const message = frame.data.data as ProtocolMessage;
					if (isJsonRpcNotification(message) && message.method === 'action' && (message.params as ActionEnvelope).action.type === ActionType.ChatToolCallConfirmed) {
						approvalDelivered.complete();
					}
					if (isJsonRpcResponse(message) && message.id === 8) {
						dispatchResponseDelivered.complete();
					}
				}
				if (frame.ackId !== undefined) {
					queueMicrotask(() => events.emit('message', JSON.stringify({ type: 'ack', ackId: frame.ackId, success: true })));
				}
			},
		};
		const environmentResponse = {
			id: 'environment', user_id: '123', owner_id: '123', owner_type: 'user', kind: 'user-local',
			webpubsub: { url: 'wss://wps.test/client/hubs/test', access_token: 'fake-wps-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: `${groupPrefix}.control` } },
		};
		const fakeFetch: typeof fetch = async input => Response.json(
			input.toString().endsWith('/user') ? { id: 123, type: 'User' } : input.toString().endsWith('jwks.json') ? { keys: [key] } : environmentResponse,
		);
		let relayHandler: ProtocolServerHandler | undefined;
		const registration = disposables.add(new MissionControlEnvironment({
			userDataPath: userData,
			name: 'VS Code OSS',
			fetch: fakeFetch,
			attach: (relay, roots) => {
				relayHandler = new ProtocolServerHandler(
					agentService, stateManager, relay,
					{ allowExtensionMethods: false, relayRootMeta: relay.rootMeta, defaultDirectory: URI.file(roots[0]).toString() },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				);
				return relayHandler;
			},
			onError: error => { throw error; },
			socketFactory: () => {
				queueMicrotask(() => events.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
				return socket;
			},
			getRemoteControlPolicy: async () => undefined
		}
		));
		try {
			await registration.configure({ baseUrl: 'https://api.github.com', live: true, accountId: 'owner', credential: 'fake-local-token', roots: [process.cwd()] });
			const payload = { kind: 'spawn_request', client_id: 'client-a', spawn_request_id: 'spawn-a', passive: false };
			const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: key.kid })).toString('base64url');
			const claims = Buffer.from(JSON.stringify({
				iat: Math.floor(Date.now() / 1000), jti: 'nonce-a', environment_id: 'environment', user_id: '123', kind: 'spawn_request', payload,
			})).toString('base64url');
			const signingInput = `${header}.${claims}`;
			const signature = sign('sha256', Buffer.from(signingInput), { key: privateKey, dsaEncoding: 'ieee-p1363' });
			const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
			const s = BigInt(`0x${signature.subarray(32).toString('hex')}`);
			if (s > order / 2n) {
				Buffer.from((order - s).toString(16).padStart(64, '0'), 'hex').copy(signature, 32);
			}
			const deliver = (group: string, value: object, sequenceId: number) =>
				events.emit('message', JSON.stringify({ type: 'message', from: 'group', fromUserId: '123', group, dataType: 'json', sequenceId, data: group === `${groupPrefix}.control` ? value : { kind: 'message', data: value } }));
			deliver(`${groupPrefix}.control`, { ...payload, signature: `${signingInput}.${signature.toString('base64url')}` }, 1);
			await Promise.resolve();
			const toHost = `${groupPrefix}.client.client-a.to-host`;
			deliver(toHost, request(1, 'initialize', { clientId: 'client-a', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }), 2);
			await relayHandler?.whenIdle();
			const initialized = publishes.find(publish => publish.data.data.id === 1)?.data.data.result as InitializeResult;
			const rootSnapshot = initialized.snapshots?.find(snapshot => snapshot.resource === ROOT_STATE_URI);
			const encryptionKeys = (rootSnapshot?.state as { _meta?: Record<string, unknown> })._meta?.['copilot.encryptionKeys'] as { keyId: string; use: string; algorithm: string; publicKey: string }[];
			const encryptionKey = encryptionKeys.find(key => key.use === 'auth-token' && key.algorithm === 'x25519-sealedbox');
			assert.ok(encryptionKey);
			await sodium.ready;
			const box = sodium.crypto_box_seal(JSON.stringify({ cty: 'text', ctx: { purpose: 'auth-token', resource: 'https://api.github.com' }, value: 'fake-local-token' }), Buffer.from(encryptionKey.publicKey, 'base64'));
			deliver(toHost, request(5, 'authenticate', { channel: ROOT_STATE_URI, resource: 'https://api.github.com', token: `copilot-sealed.v1.${encryptionKey.keyId}.${Buffer.from(box).toString('base64url')}` }), 3);
			await relayHandler?.whenIdle();
			deliver(toHost, request(2, 'listSessions', {}), 4);
			deliver(toHost, request(3, 'createSession', { channel: 'copilot:///fake-wps-session', provider: 'copilot', workingDirectories: [URI.file(process.cwd()).toString()] }), 5);
			await relayHandler?.whenIdle();
			agentService.listedSessions.push({
				session: URI.parse('copilot:///fake-wps-session'),
				startTime: 1000,
				modifiedTime: 2000,
				workingDirectories: [URI.file(process.cwd())],
				project: { uri: URI.file(process.cwd()), displayName: 'Project' },
			});
			deliver(toHost, request(4, 'listSessions', {}), 6);
			await relayHandler?.whenIdle();
			const nativeSession = 'copilot:/fake-wps-session';
			const nativeChat = buildDefaultChatUri(nativeSession);
			local.simulateMessage(request(3, 'subscribe', { channel: nativeChat }));
			local.simulateMessage(request(4, 'listSessions', {}));
			await handler.whenIdle();
			const localList = findResponse(local.sent, 4);
			assert.ok(localList && hasKey(localList, { result: true }));
			deliver(toHost, request(6, 'subscribe', { channel: nativeChat }), 7);
			await relayHandler?.whenIdle();
			deliver(toHost, request(7, 'dispatchAction', {
				channel: nativeChat, clientSeq: 1, action: chatTurnStarted('relay-turn', 'test', '2026-09-30T19:00:00.000Z')
			}), 8);
			stateManager.dispatchServerAction(nativeChat, { type: ActionType.ChatResponsePart, turnId: 'relay-turn', part: { kind: ResponsePartKind.Markdown, id: 'relay-part', content: '' } });
			stateManager.dispatchServerAction(nativeChat, { type: ActionType.ChatDelta, turnId: 'relay-turn', partId: 'relay-part', content: 'streamed response' });
			stateManager.dispatchServerAction(nativeChat, chatToolCallStart('relay-turn', 'relay-tool', 'test', 'Test Tool'));
			stateManager.dispatchServerAction(nativeChat, chatToolCallReady('relay-turn', 'relay-tool', 'Approve Test Tool'));
			deliver(toHost, request(8, 'dispatchAction', {
				channel: nativeChat, clientSeq: 2, action: {
					type: ActionType.ChatToolCallConfirmed, turnId: 'relay-turn', toolCallId: 'relay-tool', approved: true, confirmed: ToolCallConfirmationReason.UserAction,
				}
			}), 9);
			await Promise.all([approvalDelivered.p, dispatchResponseDelivered.p]);
			const messages = publishes.map(publish => publish.data.data as ProtocolMessage);
			const handshake = messages.find(message => isJsonRpcResponse(message) && message.id === 1) as { result: InitializeResult };
			assert.deepStrictEqual({
				results: publishes.map(publish => publish.data.data.id).filter(id => id !== undefined).sort((a, b) => a - b),
				created: agentService.createSessionConfigs.length,
				listed: (publishes.find(publish => publish.data.data.id === 4)?.data.data.result as ListSessionsResult | undefined)?.items.map(item => item.resource),
				actions: messages.filter(isJsonRpcNotification).filter(message => message.method === 'action').map(message => (message.params as ActionEnvelope).action.type).filter(type => type.startsWith('chat/')),
				handled: agentService.handledActions.map(action => action.type),
				requiredEncryption: handshake.result._meta?.['copilot.encryptionRequired'],
				advertisedArtifactRemoval: supportsAgentHostArtifactRemoval(handshake.result),
				advertisedTiming: supportsAgentHostTiming(handshake.result),
				standardSessionUris: supportsAgentHostSessionUris(handshake.result),
				sealedPlaintextPublished: JSON.stringify(publishes).includes('fake-local-token'),
				locallyListed: (localList.result as ListSessionsResult).items.map(item => item.resource),
				localReceivedRemoteToolCall: local.sent.some(message => isJsonRpcNotification(message) && message.method === 'action'
					&& (message.params as ActionEnvelope).channel === nativeChat && (message.params as ActionEnvelope).action.type === ActionType.ChatToolCallReady),
			}, {
				results: [1, 2, 3, 4, 5, 6, 7, 8],
				created: 2,
				listed: ['copilot:/local-session', 'copilot:/fake-wps-session'],
				actions: [ActionType.ChatTurnStarted, ActionType.ChatResponsePart, ActionType.ChatDelta, ActionType.ChatToolCallStart, ActionType.ChatToolCallReady, ActionType.ChatToolCallConfirmed],
				handled: [ActionType.ChatTurnStarted, ActionType.ChatToolCallConfirmed],
				requiredEncryption: ['auth-token', 'mcp-auth-token', 'model-source-token'],
				advertisedArtifactRemoval: false,
				advertisedTiming: false,
				standardSessionUris: true,
				sealedPlaintextPublished: false,
				locallyListed: ['copilot:/local-session', 'copilot:/fake-wps-session'],
				localReceivedRemoteToolCall: true,
			});
			deliver(toHost, request(9, 'reconnect', { clientId: 'client-a', lastSeenServerSeq: stateManager.serverSeq, subscriptions: [ROOT_STATE_URI, nativeChat] }), 10);
			await relayHandler?.whenIdle();
			const reconnect = publishes.find(publish => publish.data.data.id === 9)?.data.data as JsonRpcResponse;
			const result = hasKey(reconnect, { result: true }) ? reconnect.result as ReconnectResult : undefined;
			assert.deepStrictEqual(result?.type === 'replay' ? { type: result.type, actions: result.actions, missing: result.missing } : result, {
				type: 'replay', actions: [], missing: [nativeChat],
			});
			const reconnectedGeneration = publishes.find(publish => publish.data.data.id === 9)?.data.generation;
			const initialGeneration = publishes.find(publish => publish.data.data.id === 1)?.data.generation;
			assert.deepStrictEqual({
				closures,
				freshGeneration: typeof reconnectedGeneration === 'number' && typeof initialGeneration === 'number' && reconnectedGeneration !== initialGeneration,
			}, { closures: [], freshGeneration: true });
			deliver(toHost, request(10, 'authenticate', { channel: ROOT_STATE_URI, resource: 'https://api.github.com', token: `copilot-sealed.v1.${encryptionKey.keyId}.${Buffer.from(box).toString('base64url')}` }), 11);
			await relayHandler?.whenIdle();
			deliver(toHost, request(11, 'subscribe', { channel: nativeChat }), 12);
			await relayHandler?.whenIdle();
			const recovered = publishes.find(publish => publish.data.data.id === 11)?.data.data as JsonRpcResponse;
			assert.strictEqual(hasKey(recovered, { result: true }) ? (recovered.result as SubscribeResult).snapshot?.resource : undefined, nativeChat);
		} finally {
			registration.dispose();
			await rm(userData, { recursive: true });
		}
	});

	test('an asynchronous initialization failure releases the transport for a fresh handshake', async () => {
		const transport = disposables.add(new MockProtocolTransport());
		const barrier = agentService.subscribeBarrier = new DeferredPromise<void>();
		const snapshot = stateManager.getSnapshot.bind(stateManager);
		let fail = false;
		stateManager.getSnapshot = resource => {
			if (fail && resource === ROOT_STATE_URI) {
				throw new Error('Snapshot failed');
			}
			return snapshot(resource);
		};
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			clientId: 'async-retry', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, buildAnnotationsUri(sessionUri)],
		}));
		fail = true;
		await barrier.complete();
		await handler.whenIdle();
		const failed = findResponse(transport.sent, 1);
		assert.ok(failed && hasKey(failed, { error: true }));
		fail = false;
		transport.simulateMessage(request(2, 'initialize', { clientId: 'async-retry', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
		await handler.whenIdle();
		const retried = findResponse(transport.sent, 2);
		assert.ok(retried && hasKey(retried, { result: true }));
	});

	for (const handshake of ['initialize', 'reconnect'] as const) {
		test(`failed asynchronous ${handshake} preserves the predecessor's residual grace cleanup`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'grace-owner', tools: [{ name: 'test', description: 'Test' }] } });
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('grace-turn', 'Test', '2026-10-02T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart, turnId: 'grace-turn', toolCallId: 'grace-tool', toolName: 'test', displayName: 'Test',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'grace-owner' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('grace-turn', 'grace-tool', 'Test', { confirmed: ToolCallConfirmationReason.NotNeeded }));
			const removed: string[] = [];
			const originalRemove = managedSettingsService.removeClient.bind(managedSettingsService);
			managedSettingsService.removeClient = id => { removed.push(id); originalRemove(id); };
			const previous = connectClient('grace-owner', [sessionUri]);
			previous.simulateClose();
			await timeout(10_000);
			const barrier = agentService.subscribeBarrier = new DeferredPromise<void>();
			const snapshot = stateManager.getSnapshot.bind(stateManager);
			const sessions = stateManager.getSessionUris.bind(stateManager);
			let fail = false;
			stateManager.getSnapshot = uri => {
				if (handshake === 'initialize' && fail && uri === ROOT_STATE_URI) {
					fail = false;
					throw new Error('Asynchronous snapshot failure');
				}
				return snapshot(uri);
			};
			stateManager.getSessionUris = () => {
				if (handshake === 'reconnect' && fail) {
					fail = false;
					throw new Error('Asynchronous restoration failure');
				}
				return sessions();
			};
			const current = disposables.add(new MockProtocolTransport());
			server.simulateConnection(current);
			current.simulateMessage(handshake === 'initialize'
				? request(1, 'initialize', { clientId: 'grace-owner', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, buildAnnotationsUri(sessionUri)] })
				: request(1, 'reconnect', { clientId: 'grace-owner', lastSeenServerSeq: 0, subscriptions: [ROOT_STATE_URI, sessionUri] }));
			fail = true;
			await barrier.complete();
			await handler.whenIdle();
			const failed = findResponse(current.sent, 1);
			assert.ok(failed && hasKey(failed, { error: true }));
			await timeout(19_999);
			assert.strictEqual(removed.length, 0);
			await timeout(1);
			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined, false);
			assert.strictEqual(removed.length, 1);
		}));
	}

	test('ping responds after initialize', async () => {
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 9);
		transport.simulateMessage(request(9, 'ping', {}));
		const resp = await responsePromise as { id: number; result: null };

		assert.strictEqual(resp.id, 9);
		assert.strictEqual(resp.result, null);
	});

	test('host watchdog stays quiet while the client sends its idle pings', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const transport = connectClient('pinging-client');
		for (let i = 0; i < 12; i++) {
			await timeout(5_000);
			transport.simulateMessage(request(100 + i, 'ping', { channel: ROOT_STATE_URI }));
		}
		assert.deepStrictEqual({
			connected: clientConnections.isClientConnected('pinging-client'),
			hostPings: transport.sent.filter(message => isJsonRpcRequest(message) && message.method === 'ping'),
		}, { connected: true, hostPings: [] });
	}));

	for (const errorResponse of [false, true]) {
		test(`host watchdog accepts ${errorResponse ? 'unsupported-method errors' : 'responses'} from idle clients`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const transport = connectClient('responsive-client');
			transport.respondToPings = false;
			disposables.add(transport.onDidSend(message => {
				if (isJsonRpcRequest(message) && message.method === 'ping') {
					transport.simulateMessage(errorResponse
						? { jsonrpc: '2.0', id: message.id, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Unknown method' } }
						: { jsonrpc: '2.0', id: message.id, result: null });
				}
			}));
			await timeout(45_000);
			assert.deepStrictEqual({
				connected: clientConnections.isClientConnected('responsive-client'),
				hostPingCount: transport.sent.filter(message => isJsonRpcRequest(message) && message.method === 'ping').length,
			}, { connected: true, hostPingCount: 4 });
		}));
	}

	test('host watchdog detects a silent client despite outgoing updates and starts tool disconnect grace', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: { clientId: 'silent-client', tools: [{ name: 'runTask' }] },
		});
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatToolCallStart, turnId: 'turn-1', toolCallId: 'tool-1',
			toolName: 'runTask', displayName: 'Run Task',
			contributor: { kind: ToolCallContributorKind.Client, clientId: 'silent-client' },
		});
		const transport = connectClient('silent-client', [sessionUri]);
		transport.respondToPings = false;
		const toolStatus = () => {
			const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
			return part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined;
		};
		for (let i = 0; i < 5; i++) {
			await timeout(5_000);
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: `Update ${i}` });
		}
		await timeout(4_999);
		const beforeTimeout = clientConnections.isClientConnected('silent-client');
		await timeout(1);
		const atTimeout = {
			connected: clientConnections.isClientConnected('silent-client'),
			transportDisposed: transport.isDisposed, toolStatus: toolStatus(),
		};
		await timeout(29_999);
		const beforeGraceDeadline = toolStatus();
		await timeout(1);
		assert.deepStrictEqual({
			beforeTimeout, atTimeout, beforeGraceDeadline,
			atGraceDeadline: { toolStatus: toolStatus(), activeClients: stateManager.getSessionState(sessionUri)?.activeClients },
		}, {
			beforeTimeout: true,
			atTimeout: { connected: false, transportDisposed: true, toolStatus: ToolCallStatus.Streaming },
			beforeGraceDeadline: ToolCallStatus.Streaming,
			atGraceDeadline: { toolStatus: ToolCallStatus.Completed, activeClients: [] },
		});
	}));

	test('host watchdog expiring one transport does not disconnect another transport for the same client', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const stale = connectClient('overlapping-client');
		stale.respondToPings = false;
		const live = connectClient('overlapping-client');
		await timeout(60_000);
		assert.deepStrictEqual({
			staleDisposed: stale.isDisposed, liveDisposed: live.isDisposed,
			counts: clientConnections.getConnectionCounts('overlapping-client'),
		}, {
			staleDisposed: true, liveDisposed: false,
			counts: { connectedClientCount: 1, connectedTransportCount: 1, clientTransportCount: 1 },
		});
	}));

	test('host watchdog does not probe or expire local MessagePort connections', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const transport = connectClient('local-client', undefined, undefined, undefined, AgentHostTransportKind.MessagePort);
		transport.respondToPings = false;
		await timeout(60_000);
		assert.deepStrictEqual({
			connected: clientConnections.isClientConnected('local-client'),
			hostPings: transport.sent.filter(message => isJsonRpcRequest(message) && message.method === 'ping'),
		}, { connected: true, hostPings: [] });
	}));

	test('host watchdog does not probe or expire remote extension host connections', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const remote = connectClient('remote-client', undefined, undefined, {
			'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
		}, AgentHostTransportKind.WebSocket);
		const direct = connectClient('direct-client', undefined, undefined, undefined, AgentHostTransportKind.WebSocket);
		remote.respondToPings = false;
		direct.respondToPings = false;
		await timeout(60_000);
		assert.deepStrictEqual({
			remoteConnected: clientConnections.isClientConnected('remote-client'),
			remoteProbed: remote.sent.some(message => isJsonRpcRequest(message) && message.method === 'ping'),
			directDisposed: direct.isDisposed,
		}, { remoteConnected: true, remoteProbed: false, directDisposed: true });
	}));

	test('restartAgentHost is advertised to direct clients only when the host can restart, and answers before restarting', async () => {
		const restarts: string[] = [];
		const localServer = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, localServer, { requestRestart: () => restarts.push('restart') },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport());
		localServer.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'restart-client' }));
		const initialize = findResponse(transport.sent, 1);
		assert.ok(initialize && hasKey(initialize, { result: true }));
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'vscode/restartAgentHost', undefined));
		const succeeded = hasKey(await response, { result: true });
		const beforeRestart = [...restarts];
		await timeout(150);
		const withoutRestart = findResponse(connectClient('no-restart').sent, 1);
		assert.deepStrictEqual({
			advertised: (initialize.result as InitializeResult)._meta?.['vscode.agentHost.restart'],
			advertisedWithoutRestart: withoutRestart && hasKey(withoutRestart, { result: true }) ? (withoutRestart.result as InitializeResult)._meta?.['vscode.agentHost.restart'] : 'no response',
			succeeded, beforeRestart, restarts,
		}, { advertised: true, advertisedWithoutRestart: undefined, succeeded: true, beforeRestart: [], restarts: ['restart'] });
	});

	for (const operation of ['install', 'rotate', 'remove', 'refresh'] as const) {
		test(`sandbox certificate ${operation} validates requests and forwards opaque chat identities`, async () => {
			const calls: { chat: string; scopeId: string }[] = [];
			agentService[`${operation}SandboxCertificate`] = async (chat, scopeId) => { calls.push({ chat, scopeId }); };
			const transport = connectClient('certificate-installer');
			const response = findResponse(transport.sent, 1);
			assert.ok(response && hasKey(response, { result: true }));
			const advertised = (response.result as InitializeResult)._meta?.[`vscode.sandboxCertificate.${operation}`];
			const chat = 'conversation://tenant/a%2Fb?revision%3D2#entry';
			const completed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, `vscode/${operation}SandboxCertificate`, { chat, scopeId: 'runtime' }));
			assert.ok(hasKey(await completed, { result: true }));
			for (const [index, params] of [{ chat, scopeId: '' }, { chat: 5, scopeId: 'runtime' }, { chat: '', scopeId: 'runtime' }].entries()) {
				const invalid = waitForResponse(transport, index + 3);
				transport.simulateMessage(request(index + 3, `vscode/${operation}SandboxCertificate`, params));
				assert.ok(hasKey(await invalid, { error: true }));
			}
			assert.deepStrictEqual({ advertised, calls }, { advertised: true, calls: [{ chat, scopeId: 'runtime' }] });
		});

		for (const endpoint of operation === 'refresh' ? ['direct', 'relay'] : ['direct']) {
			const available = operation === 'refresh' && endpoint === 'direct';
			test(`sandbox certificate ${operation} is ${available ? 'available' : 'unavailable'} on a ${endpoint} endpoint without host-control access`, async () => {
				const calls: string[] = [];
				agentService[`${operation}SandboxCertificate`] = async () => { calls.push(operation); };
				const localServer = disposables.add(new MockProtocolServer());
				disposables.add(new ProtocolServerHandler(
					agentService, stateManager, localServer, { allowExtensionMethods: false, relayRoots: endpoint === 'relay' ? ['/workspace'] : undefined },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService,
					new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const transport = disposables.add(new MockProtocolTransport());
				localServer.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'certificate-client' }));
				const initialize = findResponse(transport.sent, 1);
				assert.ok(initialize && hasKey(initialize, { result: true }));
				const response = waitForResponse(transport, 2);
				transport.simulateMessage(request(2, `vscode/${operation}SandboxCertificate`, { chat: defaultChatUri, scopeId: 'runtime' }));
				assert.deepStrictEqual({
					capability: (initialize.result as InitializeResult)._meta?.[`vscode.sandboxCertificate.${operation}`],
					succeeded: hasKey(await response, { result: true }),
					calls,
				}, available ? { capability: true, succeeded: true, calls: ['refresh'] } : { capability: undefined, succeeded: false, calls: [] });
			});
		}
	}

	test('subscribe request returns snapshot', async () => {
		stateManager.createSession(makeSessionSummary());

		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 1);

		transport.simulateMessage(request(1, 'subscribe', { channel: sessionUri }));
		const resp = await responsePromise;

		assert.ok(resp, 'should have sent response');
		const result = (resp as unknown as { result: { snapshot: IStateSnapshot } }).result;
		assert.strictEqual(result.snapshot.resource.toString(), sessionUri.toString());
	});

	function receive(transport: MockProtocolTransport, method: string, params: object): void {
		transport.simulateMessage(parseProtocolMessage(JSON.stringify(notification(method, params))));
	}

	suite('paged chat history', () => {
		const channel = defaultChatUri;
		const windowedView = { channel, view: { turns: 1 }, flowControl: { receive: { windowBytes: 4096, maxFrameBytes: 4096 } } };
		let id = 100;
		function seed(texts: string[]): Turn[] {
			const turns = texts.map((text, i): Turn => ({ id: `turn-${i}`, message: { text, origin: { kind: MessageKind.User } }, responseParts: [], state: TurnState.Complete, usage: undefined }));
			stateManager.createSession(makeSessionSummary());
			stateManager.seedDefaultChatTurns(sessionUri, turns);
			return turns;
		}

		async function call(transport: MockProtocolTransport, method: string, params: object): Promise<JsonRpcResponse> {
			const response = waitForResponse(transport, ++id);
			transport.simulateMessage(request(id, method, params));
			return await response as JsonRpcResponse;
		}

		async function subscribe(transport: MockProtocolTransport, count?: number): Promise<ChatState> {
			const response = await call(transport, 'subscribe', { channel, view: { turns: count } });
			assert.ok(hasKey(response, { result: true }));
			return (response.result as SubscribeResult).snapshot!.state as ChatState;
		}

		function actions(transport: MockProtocolTransport) {
			return findNotifications(transport.sent, 'action').map(message => message.params as ActionEnvelope).filter(e => e.channel === channel);
		}

		function windowSnapshot(transport: MockProtocolTransport): ChatState {
			const message = findNotifications(transport.sent, 'channel/snapshot')[0];
			assert.ok(message);
			return (message.params as { snapshot: Snapshot }).snapshot.state as ChatState;
		}

		function returnCredit(client: MockProtocolTransport): void {
			const consumedBytes = client.sent.filter(isJsonRpcNotification)
				.filter(message => (message.params as { channel: string }).channel === channel)
				.reduce((bytes, message) => bytes + JSON.stringify(message).length * 2, 0);
			receive(client, 'channel/credit', { channel, consumedBytes });
		}

		test('paces older pages and live actions on the chat window and sends the page before acknowledging fetchTurns', async () => {
			const turns = seed(['oldest', 'b'.repeat(1600), 'recent']);
			const client = connectClient('windowed-pager');
			const { receive } = windowedView.flowControl;
			const response = await call(client, 'subscribe', windowedView);
			assert.deepStrictEqual(hasKey(response, { result: true }) && response.result, {
				flowControl: { clientReceive: { ...receive, maximumFrameBytes: receive.maxFrameBytes }, hostReceive: agentHostStateReceiveLimits },
			});
			await timeout(0);
			const tail = windowSnapshot(client);
			assert.deepStrictEqual(tail.turns, turns.slice(-1));
			assert.ok(tail.turnsNextCursor);

			const fetching = call(client, 'fetchTurns', { channel, cursor: tail.turnsNextCursor });
			const fetchId = id;
			const start = chatTurnStarted('live', 'next', '2026-01-02T00:00:00Z');
			stateManager.dispatchServerAction(channel, start);
			await timeout(0);
			const data = client.sent.filter(isJsonRpcNotification);
			assert.deepStrictEqual([data.map(message => message.method), findResponse(client.sent, fetchId)], [['channel/snapshot', 'channel/frame'], undefined]);
			returnCredit(client);
			const ack = await fetching;
			await timeout(0);
			const frames = findNotifications(client.sent, 'channel/frame');
			const page = parseProtocolMessage(frames.map(frame => (frame.params as { data: string }).data).join(''));
			assert.ok(isJsonRpcNotification(page) && page.method === 'action');
			const loaded = (page.params as ActionEnvelope).action;
			assert.ok(loaded.type === ActionType.ChatTurnsLoaded && loaded.turnsNextCursor);
			assert.deepStrictEqual({
				page: loaded.turns.map(turn => turn.id), live: actions(client).map(e => e.action),
				beforeAck: client.sent.indexOf(frames.at(-1)!) < client.sent.findIndex(message => message === ack), success: hasKey(ack, { result: true }),
			}, { page: [turns[1].id], live: [start], beforeAck: true, success: true });
		});

		test('prompts on different chats wait for the same source page to finish sending', async () => {
			const turns = seed(['a'.repeat(1600), 'recent']);
			const targets = ['first', 'second'].map(id => buildChatUri(sessionUri, id));
			for (const target of targets) {
				stateManager.addChat(sessionUri, target, creationTimeChatStorageResource(sessionUri, target, channel));
			}
			const client = connectClient('shared-source', targets);
			await call(client, 'subscribe', windowedView);
			const prompts = targets.map((target, i) => {
				const action = chatTurnStarted(`prompt-${i}`, 'Continue');
				action.message.attachments = [{ type: MessageAttachmentKind.Chat, label: 'source', resource: channel, endTurn: turns[0].id }];
				receive(client, 'dispatchAction', { channel: target, clientSeq: i + 1, action });
				return action;
			});
			await timeout(0);
			const handledBeforeCredit = agentService.handledActions.length;
			returnCredit(client);
			await handler.whenIdle();
			const frames = findNotifications(client.sent, 'channel/frame');
			assert.deepStrictEqual({
				handledBeforeCredit,
				handled: new Set(agentService.handledActions),
				pages: frames.filter(frame => (frame.params as { final?: boolean }).final).length,
			}, { handledBeforeCredit: 0, handled: new Set(prompts), pages: 1 });
		});

		test('a fork waits for a source page already being sent by fetchTurns', async () => {
			const turns = seed(['a'.repeat(1600), 'recent']);
			const client = connectClient('fetch-before-fork');
			await call(client, 'subscribe', windowedView);
			await timeout(0);
			const fetching = call(client, 'fetchTurns', { channel, cursor: windowSnapshot(client).turnsNextCursor });
			await timeout(0);
			const fork = call(client, 'createChat', {
				channel: sessionUri, chat: buildChatUri(sessionUri, 'fork'),
				source: { kind: 'fork', chat: channel, turnId: turns[0].id },
			});
			await timeout(0);
			const beforeCredit = agentService.createdChats.length;
			returnCredit(client);
			const results = await Promise.all([fetching, fork]);
			assert.deepStrictEqual({
				beforeCredit, created: agentService.createdChats.length, success: results.map(result => hasKey(result, { result: true })),
			}, { beforeCredit: 0, created: 1, success: [true, true] });
		});

		for (const interrupt of [false, true]) {
			test(interrupt ? 'rejects an attached prompt when the source window closes' : 'keeps Stop behind a prompt waiting for source history credit', async () => {
				const turns = seed(['a'.repeat(1600), 'recent']);
				const target = buildChatUri(sessionUri, 'target');
				stateManager.addChat(sessionUri, target, creationTimeChatStorageResource(sessionUri, target, channel));
				const client = connectClient('attachment-pager', [target]);
				await call(client, 'subscribe', windowedView);
				const start = chatTurnStarted('prompt', 'Continue');
				start.message.attachments = [{ type: MessageAttachmentKind.Chat, label: 'source', resource: channel, endTurn: turns[0].id }];
				receive(client, 'dispatchAction', { channel: target, clientSeq: 1, action: start });
				const cancel = { type: ActionType.ChatTurnCancelled, turnId: start.turnId, duration: 1 };
				if (!interrupt) {
					receive(client, 'dispatchAction', { channel: target, clientSeq: 2, action: cancel });
				}
				await timeout(0);
				assert.deepStrictEqual([findNotifications(client.sent, 'channel/frame').length, agentService.handledActions], [1, []]);
				if (interrupt) {
					receive(client, 'unsubscribe', { channel });
				} else {
					returnCredit(client);
				}
				await handler.whenIdle();
				const replies = findNotifications(client.sent, 'action').map(message => message.params as ActionEnvelope).filter(e => e.channel === target);
				assert.deepStrictEqual({
					connected: !client.isDisposed,
					handled: agentService.handledActions,
					replies: replies.map(e => [e.origin?.clientSeq, !!e.rejectionReason]),
				}, { connected: true, handled: interrupt ? [] : [start, cancel], replies: interrupt ? [[1, true]] : [[1, false], [2, false]] });
			});
		}

		test('drops only the unavailable chat when preparing a paged reconnect window', async () => {
			seed(['first', 'last']);
			const clientId = 'missing-pager';
			const previous = connectClient(clientId);
			const offer = { channel, flowControl: { receive: agentHostStateReceiveLimits } };
			await call(previous, 'subscribe', { ...offer, view: { turns: 1 } });
			previous.simulateClose();
			const client = new MockProtocolTransport();
			server.simulateConnection(client);
			agentService.getSnapshot = resource => resource === channel ? undefined : stateManager.getSnapshot(resource);
			const response = await call(client, 'reconnect', {
				channel: ROOT_STATE_URI, clientId, subscriptions: [channel], lastSeenServerSeq: stateManager.serverSeq, windows: { items: [offer] },
			});
			assert.ok(hasKey(response, { result: true }) && !client.isDisposed);
			const result = response.result as ReconnectResult;
			assert.deepStrictEqual([result.windows?.items, result.type === 'replay' && result.missing, hasKey(await call(client, 'ping', {}), { result: true })], [[], [channel], true]);
		});

		for (const replay of [true, false]) {
			test(`reconnect sends a fresh paged window alongside ${replay ? 'replay' : 'snapshot'} recovery`, async () => {
				const turns = seed(['a', 'b', 'c']);
				const clientId = 'windowed-pager';
				const previous = connectClient(clientId);
				const offer = { channel, flowControl: { receive: agentHostStateReceiveLimits } };
				await call(previous, 'subscribe', { ...offer, view: { turns: 1 } });
				await timeout(0);
				const old = windowSnapshot(previous);
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionActiveClientSet, activeClient: { clientId, tools: [] } });
				const lastSeenServerSeq = stateManager.serverSeq;
				await call(previous, 'fetchTurns', { channel, cursor: old.turnsNextCursor });
				previous.simulateClose();
				stateManager.dispatchServerAction(channel, chatTurnStarted('live', 'next', '2026-01-02T00:00:00Z'));
				const client = new MockProtocolTransport();
				server.simulateConnection(client);
				const response = await call(client, 'reconnect', {
					channel: ROOT_STATE_URI, clientId, subscriptions: [channel], lastSeenServerSeq: replay ? lastSeenServerSeq : -1, windows: { items: [offer] },
				});
				assert.ok(hasKey(response, { result: true }));
				const result = response.result as ReconnectResult;
				await timeout(0);
				const fresh = windowSnapshot(client);
				assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients.map(c => c.clientId), [clientId]);
				assert.ok(fresh.turnsNextCursor && fresh.turnsNextCursor !== old.turnsNextCursor);
				await call(client, 'fetchTurns', { channel, cursor: fresh.turnsNextCursor });
				const page = actions(client)[0].action;
				assert.deepStrictEqual({
					type: result.type, ordinary: result.type === 'replay' ? result.actions : result.snapshots,
					windows: result.windows?.items.map(item => [item.channel, item.recovery]),
					tail: fresh.turns, active: fresh.activeTurn?.id, older: page.type === ActionType.ChatTurnsLoaded && page.turns,
				}, {
					type: replay ? 'replay' : 'snapshot', ordinary: [], windows: [[channel, 'snapshot']],
					tail: turns.slice(-1), active: 'live', older: [turns[1]],
				});
			});
		}

		test('pages the requesting subscription before acknowledging, without changing another view or shared history', async () => {
			const turns = seed(['a', 'b', 'c', 'd', 'e']);
			const full = connectClient('full');
			const one = connectClient('one');
			const two = connectClient('two');
			const [all, tail, pair] = await Promise.all([subscribe(full), subscribe(one, 1), subscribe(two, 2)]);
			const state = stateManager.getChatState(channel);
			assert.deepStrictEqual([all.turns, tail.turns, pair.turns], [turns, turns.slice(-1), turns.slice(-2)]);
			assert.ok(tail.turnsNextCursor && pair.turnsNextCursor && tail.turnsNextCursor !== pair.turnsNextCursor);
			const wrong = await call(two, 'fetchTurns', { channel, cursor: tail.turnsNextCursor });
			assert.ok(hasKey(wrong, { error: true }) && wrong.error.code === JsonRpcErrorCodes.InvalidParams);
			two.sent.length = 0;
			await call(two, 'fetchTurns', { channel, cursor: pair.turnsNextCursor });
			const page = actions(two)[0].action;
			assert.ok(page.type === ActionType.ChatTurnsLoaded && page.turnsNextCursor);
			assert.deepStrictEqual([two.sent.length, isJsonRpcResponse(two.sent[1]), page.turns], [2, true, turns.slice(1, 3)]);
			const stale = await call(two, 'fetchTurns', { channel, cursor: pair.turnsNextCursor });
			assert.ok(hasKey(stale, { error: true }) && stale.error.code === JsonRpcErrorCodes.InvalidParams);
			await call(two, 'fetchTurns', { channel });
			assert.deepStrictEqual(actions(two)[1].action, { type: ActionType.ChatTurnsLoaded, turns: turns.slice(0, 1) });
			assert.deepStrictEqual([actions(full), actions(one)], [[], []]);
			assert.strictEqual(stateManager.getChatState(channel), state);
		});

		test('rebases an undisplayed truncation and bounds a host history refresh', async () => {
			const turns = seed(['a', 'b', 'c', 'd', 'e']);
			const paged = connectClient('paged-truncate');
			const full = connectClient('full-truncate');
			const old = await subscribe(paged, 1);
			await subscribe(full);
			stateManager.dispatchServerAction(channel, { type: ActionType.ChatTruncated, turnId: turns[2].id });
			const [reset, load] = actions(paged);
			assert.deepStrictEqual(reset.action, { type: ActionType.ChatTruncated });
			assert.ok(load.action.type === ActionType.ChatTurnsLoaded && load.action.turnsNextCursor && load.serverSeq > reset.serverSeq);
			assert.deepStrictEqual(load.action.turns, [turns[2]]);
			assert.deepStrictEqual(actions(full).map(e => e.action), [{ type: ActionType.ChatTruncated, turnId: turns[2].id }]);
			assert.ok(hasKey(await call(paged, 'fetchTurns', { channel, cursor: old.turnsNextCursor }), { error: true }));
			await call(paged, 'fetchTurns', { channel, cursor: load.action.turnsNextCursor });
			const older = actions(paged).at(-1)!.action;
			assert.ok(older.type === ActionType.ChatTurnsLoaded);
			assert.deepStrictEqual(older.turns, [turns[1]]);
			stateManager.refreshChatHistory(channel, stateManager.getChatState(channel)!.turns, turns);
			const refreshed = actions(paged).at(-1)!.action;
			assert.ok(refreshed.type === ActionType.ChatTurnsLoaded && refreshed.turnsNextCursor);
			assert.deepStrictEqual(refreshed.turns, turns.slice(-1));
		});

		for (const windowed of [false, true]) {
			test(`loads an undisplayed fork source for its observer before creation with ${windowed ? 'windowed' : 'ordinary'} delivery`, async () => {
				const turns = seed(['a', 'b', 'c', 'd']);
				const client = connectClient('fork-pager');
				const other = connectClient('other-pager');
				await call(client, 'subscribe', { channel, view: { turns: 1 }, ...(windowed && { flowControl: { receive: agentHostStateReceiveLimits } }) });
				await subscribe(other, 1);
				let beforeCreate: string[][] = [];
				agentService.createChat = async () => {
					beforeCreate = actions(client).map(e => e.action.type === ActionType.ChatTurnsLoaded ? e.action.turns.map(t => t.id) : []);
				};
				const result = await call(client, 'createChat', {
					channel: sessionUri, chat: buildChatUri(sessionUri, 'fork'),
					source: { kind: 'fork', chat: channel, turnId: turns[1].id },
				});
				assert.deepStrictEqual([hasKey(result, { result: true }), beforeCreate, actions(other)], [true, [[turns[2].id], [turns[1].id]], []]);
			});
		}

		test('requires a new subscription after relay authorization expires', async () => {
			seed(['a', 'b']);
			const expired = disposables.add(new Emitter<void>());
			const client = new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-pager');
			client.relayAuthenticated = true;
			client.onDidRelayAuthenticationExpire = expired.event;
			server.simulateConnection(client);
			await call(client, 'initialize', { channel: ROOT_STATE_URI, clientId: 'relay-pager', protocolVersions: [PROTOCOL_VERSION] });
			const { turnsNextCursor: cursor } = await subscribe(client, 1);
			client.relayAuthenticated = false;
			expired.fire();
			const denied = await call(client, 'fetchTurns', { channel, cursor });
			client.relayAuthenticated = true;
			const unsubscribed = await call(client, 'fetchTurns', { channel, cursor });
			const fresh = await subscribe(client, 1);
			const stale = await call(client, 'fetchTurns', { channel, cursor });
			assert.deepStrictEqual([denied, unsubscribed, stale].map(reply => hasKey(reply, { error: true }) && reply.error.code), [
				AHP_AUTH_REQUIRED, AHP_SESSION_NOT_FOUND, JsonRpcErrorCodes.InvalidParams,
			]);
			assert.ok(fresh.turnsNextCursor && fresh.turnsNextCursor !== cursor);
			assert.deepStrictEqual(actions(client), []);
		});

		test('shapes the fresh response when replacing a previously windowed subscription', async () => {
			const turns = seed(['a', 'b', 'c']);
			const client = connectClient('switch-to-pages');
			await call(client, 'subscribe', { channel, flowControl: { receive: agentHostStateReceiveLimits } });
			const stale = stateManager.getSnapshot(channel)!;
			agentService.subscribe = async () => stale;
			stateManager.dispatchServerAction(channel, chatTurnStarted('active', 'in progress', '2026-01-01T00:00:00Z'));
			const state = await subscribe(client, 1);
			assert.deepStrictEqual([state.activeTurn?.id, state.turns], ['active', turns.slice(-1)]);
			assert.ok(state.turnsNextCursor);
		});

		test('keeps an oversized newest turn behind a cursor instead of failing the windowed baseline', async () => {
			seed(['x'.repeat(64 * 1024 * 1024)]);
			const client = connectClient('oversized-turn');
			await call(client, 'subscribe', { channel, view: { turns: 10 }, flowControl: { receive: agentHostStateReceiveLimits } });
			await timeout(0);
			const tail = windowSnapshot(client);
			assert.ok(tail.turnsNextCursor && !tail.turns.length);
			const failed = await call(client, 'fetchTurns', { channel, cursor: tail.turnsNextCursor });
			assert.ok(hasKey(failed, { error: true }) && /size limit/.test(failed.error.message));
		});

		test('uses UTF-8 bytes and applies the relay limit only to ordinary pages and baselines', async () => {
			const large = '界'.repeat(800_000);
			const huge = 'x'.repeat(32 * 1024 * 1024);
			const turns = seed([huge, large + large, large, large]);
			const client = connectClient('byte-budget');
			const tail = await subscribe(client, 10);
			assert.deepStrictEqual(tail.turns.map(t => t.id), [turns[3].id]);
			await call(client, 'fetchTurns', { channel });
			await call(client, 'fetchTurns', { channel });
			const pages = actions(client).map(e => e.action.type === ActionType.ChatTurnsLoaded ? e.action.turns.map(t => t.id) : []);
			assert.deepStrictEqual(pages, [[turns[2].id], [turns[1].id]]);
			const failed = await call(client, 'fetchTurns', { channel });
			assert.ok(hasKey(failed, { error: true }) && /size limit/.test(failed.error.message));
			client.simulateMessage(notification('unsubscribe', { channel }));
			stateManager.dispatchServerAction(channel, chatTurnStarted('active', huge, '2026-01-01T00:00:00Z'));
			const oversized = await call(client, 'subscribe', { channel, view: { turns: 1 } });
			assert.ok(hasKey(oversized, { error: true }) && /without history/.test(oversized.error.message));
			const windowed = await call(client, 'subscribe', { channel, view: { turns: 1 }, flowControl: { receive: agentHostStateReceiveLimits } });
			assert.ok(hasKey(windowed, { result: true }) && (windowed.result as SubscribeResult).flowControl);
			receive(client, 'unsubscribe', { channel });
			assert.deepStrictEqual([client.isDisposed, hasKey(await call(client, 'ping', {}), { result: true })], [false, true]);
		});

		test('reconnect replays a lost turn echo without discarding received pages or changing their cursor', async () => {
			const turns = seed(['a', 'b', 'c', 'd']);
			const previous = connectClient('resume-pager');
			await subscribe(previous, 1);
			await call(previous, 'fetchTurns', { channel });
			const [{ action, serverSeq: lastSeenServerSeq }] = actions(previous);
			assert.ok(action.type === ActionType.ChatTurnsLoaded && action.turnsNextCursor);
			const start = chatTurnStarted('accepted', 'Continue', '2026-01-01T00:00:00Z');
			const origin = { clientId: 'resume-pager', clientSeq: 12 };
			stateManager.dispatchClientAction(channel, start, origin);
			previous.simulateClose();
			const transport = new MockProtocolTransport();
			server.simulateConnection(transport);
			const response = await call(transport, 'reconnect', { channel: ROOT_STATE_URI, clientId: origin.clientId, subscriptions: [channel], lastSeenServerSeq });
			assert.ok(hasKey(response, { result: true }));
			const result = response.result as ReconnectResult;
			assert.ok(result.type === 'replay');
			await call(transport, 'fetchTurns', { channel, cursor: action.turnsNextCursor });
			const [older] = actions(transport);
			assert.deepStrictEqual([result.actions.map(e => [e.action, e.origin]), older.action.type === ActionType.ChatTurnsLoaded && older.action.turns], [[[start, origin]], [turns[1]]]);
		});

		test('reconnect baselines a requested paged chat without replaying private pages', async () => {
			const turns = seed(['a', 'b', 'c']);
			const previous = connectClient('reconnecting-pager');
			const old = await subscribe(previous, 1);
			const lastSeenServerSeq = stateManager.serverSeq;
			await call(previous, 'fetchTurns', { channel });
			previous.simulateClose();
			const transport = new MockProtocolTransport();
			server.simulateConnection(transport);
			const response = await call(transport, 'reconnect', { channel: ROOT_STATE_URI, clientId: 'reconnecting-pager', subscriptions: [channel], lastSeenServerSeq });
			assert.ok(hasKey(response, { result: true }));
			const result = response.result as ReconnectResult;
			assert.ok(result.type === 'snapshot');
			const chat = result.snapshots[0].state as ChatState;
			assert.deepStrictEqual(chat.turns, turns.slice(-1));
			assert.ok(chat.turnsNextCursor && chat.turnsNextCursor !== old.turnsNextCursor);
			assert.ok(hasKey(await call(transport, 'fetchTurns', { channel, cursor: old.turnsNextCursor }), { error: true }));
		});
	});

	suite('windowed state delivery', () => {
		test('responds before a fresh snapshot, applies client actions and stops on unsubscribe', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('window-client');
			transport.sent.length = 0;
			disposables.add(transport.onDidSend(message => {
				if (isJsonRpcResponse(message) && message.id === 2) {
					stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Fresh' });
				}
			}));
			const subscribed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', {
				channel: sessionUri, flowControl: {
					receive: {
						windowBytes: agentHostStateReceiveLimits.windowBytes * 2,
						maximumFrameBytes: agentHostStateReceiveLimits.maxFrameBytes * 2,
					}
				}
			}));
			await subscribed;
			await timeout(0);
			const initial = [...transport.sent];
			const snapshot = stateManager.getSnapshot(sessionUri);
			transport.sent.length = 0;
			const action = { type: ActionType.SessionTitleChanged, title: 'From client' };
			receive(transport, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action });
			await handler.whenIdle();
			await timeout(0);
			const applied = findNotifications(transport.sent, 'action').map(message => message.params);
			receive(transport, 'unsubscribe', { channel: sessionUri });
			transport.sent.length = 0;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Unsubscribed' });
			await timeout(0);
			assert.deepStrictEqual({ initial, applied, afterUnsubscribe: findNotifications(transport.sent, 'action') }, {
				initial: [
					{ jsonrpc: '2.0', id: 2, result: { flowControl: { clientReceive: { ...agentHostStateReceiveLimits }, hostReceive: { ...agentHostStateReceiveLimits } } } },
					{ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel: sessionUri, snapshot } },
				],
				applied: [{ channel: sessionUri, action, serverSeq: snapshot!.fromSeq + 1, origin: { clientId: 'window-client', clientSeq: 1 } }],
				afterUnsubscribe: [],
			});
		});

		test('reports invalid state-channel credit once when closing the transport', async () => {
			stateManager.createSession(makeSessionSummary());
			const warnings = sinon.spy(logService, 'warn');
			disposables.add(toDisposable(() => warnings.restore()));
			const transport = connectClient('invalid-window-credit');
			const subscribed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri, flowControl: { receive: agentHostStateReceiveLimits } }));
			await subscribed;
			await timeout(0);
			receive(transport, 'channel/credit', { channel: sessionUri, consumedBytes: Number.MAX_SAFE_INTEGER });
			await timeout(0);
			assert.deepStrictEqual({
				closedTransport: transport.isDisposed,
				warnings: warnings.callCount,
				errors: logService.errors,
				failures: telemetryService.events.filter(event => event.eventName === 'agentHost.channelFailure'),
			}, {
				closedTransport: true,
				warnings: 1,
				errors: [],
				failures: [{ eventName: 'agentHost.channelFailure', data: { role: 'host', channelKind: 'session', code: 'invalidCredit', closedTransport: true } }],
			});
		});

		test('counts data, waits for credit and coalesces adjacent queued chat deltas', async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatTurnStarted, turnId: 'turn', startedAt: '2026-01-01T00:00:00Z',
				message: { text: 'test', origin: { kind: MessageKind.User } },
			});
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatResponsePart, turnId: 'turn', part: { kind: ResponsePartKind.Markdown, id: 'part', content: '' },
			});
			const snapshotMessage = notification('channel/snapshot', { channel: defaultChatUri, snapshot: stateManager.getSnapshot(defaultChatUri) });
			const receiveLimits = { windowBytes: JSON.stringify(snapshotMessage).length * 2, maxFrameBytes: 64 * 1024 };
			const transport = connectClient('slow-window');
			transport.sent.length = 0;
			const subscribed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: defaultChatUri, flowControl: { receive: receiveLimits } }));
			await subscribed;
			await timeout(0);
			const data = () => transport.sent.filter(message => isJsonRpcNotification(message) && message.method !== 'channel/credit');
			const content = 'a'.repeat(receiveLimits.windowBytes);
			for (const chunk of [content, 'b']) {
				stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatDelta, turnId: 'turn', partId: 'part', content: chunk });
			}
			await timeout(0);
			const beforeCredit = data().length;
			const resubscribed = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'subscribe', { channel: defaultChatUri, flowControl: { receive: receiveLimits } }));
			await resubscribed;
			await timeout(0);
			const afterResubscribe = data().length;
			receive(transport, 'channel/credit', { channel: defaultChatUri, consumedBytes: receiveLimits.windowBytes });
			await timeout(0);
			const afterCredit = data().length;
			await timeout(0);
			const whileFull = data().length;
			for (let i = 0; i < 10; i++) {
				const frames = findNotifications(transport.sent, 'channel/frame');
				if (frames.some(frame => (frame.params as { final?: boolean }).final)) {
					break;
				}
				receive(transport, 'channel/credit', {
					channel: defaultChatUri, consumedBytes: data().reduce((bytes, message) => bytes + JSON.stringify(message).length * 2, 0),
				});
				await timeout(0);
			}
			const frames = findNotifications(transport.sent, 'channel/frame');
			let text = '';
			for (const frame of frames) {
				const params = frame.params as { data: string; final?: boolean };
				text += params.data;
				if (params.final) {
					break;
				}
			}
			const delivered = parseProtocolMessage(text);
			assert.deepStrictEqual({ beforeCredit, afterResubscribe, resumed: afterCredit > beforeCredit, paused: whileFull === afterCredit, delivered }, {
				beforeCredit: 1, afterResubscribe: 1, resumed: true, paused: true,
				delivered: {
					jsonrpc: '2.0', method: 'action', params: {
						channel: defaultChatUri, action: { type: ActionType.ChatDelta, turnId: 'turn', partId: 'part', content: content + 'b' },
						serverSeq: stateManager.serverSeq,
					}
				},
			});
		});

		test('projects windowed snapshots exactly like ordinary subscribe results', async () => {
			stateManager.createSession({ ...makeSessionSummary(), provider: 'copilotcli' });
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatDraftChanged,
				draft: { text: 'draft', origin: { kind: MessageKind.User }, model: { id: 'model', config: { reasoningEffort: 'high' } } },
			});
			const transport = connectClient('projected-window', undefined, editorWindowAgentHostClientInfo);
			const ordinary = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: defaultChatUri }));
			const ordinaryResponse = await ordinary;
			assert.ok(hasKey(ordinaryResponse, { result: true }));
			const snapshot = (ordinaryResponse.result as SubscribeResult).snapshot;
			const windowed = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'subscribe', { channel: defaultChatUri, flowControl: { receive: agentHostStateReceiveLimits } }));
			await windowed;
			await timeout(0);
			const downgraded = waitForResponse(transport, 4);
			transport.simulateMessage(request(4, 'subscribe', { channel: defaultChatUri }));
			assert.deepStrictEqual({
				windowed: findNotifications(transport.sent, 'channel/snapshot').map(message => message.params),
				ordinary: await downgraded,
			}, {
				windowed: [{ channel: defaultChatUri, snapshot }],
				ordinary: { jsonrpc: '2.0', id: 4, result: { snapshot } },
			});
		});

		test('rejects invalid limits without changing an existing subscription', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('invalid-window', [sessionUri]);
			const codes: number[] = [];
			for (const [index, receiveLimits] of [
				{ windowBytes: 0, maxFrameBytes: 1024 },
				{ windowBytes: 1024, maxFrameBytes: 1023 },
			].entries()) {
				const rejected = waitForResponse(transport, index + 2);
				transport.simulateMessage(request(index + 2, 'subscribe', { channel: sessionUri, flowControl: { receive: receiveLimits } }));
				const response = await rejected;
				if (hasKey(response, { error: true }) && response.error) {
					codes.push(response.error.code);
				}
			}
			transport.sent.length = 0;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Still subscribed' });
			assert.deepStrictEqual({ codes, methods: transport.sent.filter(isJsonRpcNotification).map(message => message.method) }, {
				codes: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams], methods: ['action'],
			});
		});

		test('declines root offers and switches a state channel back to ordinary delivery', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('ordinary-window');
			const root = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI, flowControl: { receive: agentHostStateReceiveLimits } }));
			const rootResponse = await root;
			const window = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'subscribe', { channel: sessionUri, flowControl: { receive: agentHostStateReceiveLimits } }));
			await window;
			await timeout(0);
			const ordinary = waitForResponse(transport, 4);
			transport.simulateMessage(request(4, 'subscribe', { channel: sessionUri }));
			const ordinaryResponse = await ordinary;
			transport.sent.length = 0;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Ordinary' });
			assert.deepStrictEqual({
				root: hasKey(rootResponse, { result: true }) ? Object.keys(rootResponse.result as SubscribeResult) : [],
				ordinary: hasKey(ordinaryResponse, { result: true }) ? Object.keys(ordinaryResponse.result as SubscribeResult) : [],
				methods: transport.sent.filter(isJsonRpcNotification).map(message => message.method),
			}, { root: ['snapshot'], ordinary: ['snapshot'], methods: ['action'] });
		});

		test('refreshes the snapshot when an ordinary resubscribe replaces a window with queued actions', async () => {
			stateManager.createSession({ ...makeSessionSummary(), title: 'Initial '.repeat(128) });
			const snapshot = stateManager.getSnapshot(sessionUri)!;
			const snapshotMessage = notification('channel/snapshot', { channel: sessionUri, snapshot });
			const receiveLimits = { windowBytes: JSON.stringify(snapshotMessage).length * 2, maxFrameBytes: 64 * 1024 };
			const transport = connectClient('downgraded-window');
			const windowed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri, flowControl: { receive: receiveLimits } }));
			await windowed;
			await timeout(0);
			transport.sent.length = 0;

			const barrier = new DeferredPromise<Snapshot>();
			agentService.subscribe = async () => barrier.p;
			const ordinary = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'subscribe', { channel: sessionUri }));
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'While resubscribing' });
			await timeout(0);
			const whilePending = [...transport.sent];
			const freshSnapshot = stateManager.getSnapshot(sessionUri);
			await barrier.complete(snapshot);
			await ordinary;
			const action = { type: ActionType.SessionTitleChanged, title: 'After cutover' } as const;
			stateManager.dispatchServerAction(sessionUri, action);
			await timeout(0);

			assert.deepStrictEqual({ whilePending, sent: transport.sent, closed: transport.isDisposed }, {
				whilePending: [],
				sent: [
					{ jsonrpc: '2.0', id: 3, result: { snapshot: freshSnapshot } },
					{ jsonrpc: '2.0', method: 'action', params: { channel: sessionUri, action, serverSeq: stateManager.serverSeq, origin: undefined } },
				],
				closed: false,
			});
		});

		for (const replay of [true, false]) {
			test(`reconnect recovers a windowed channel by snapshot on the ${replay ? 'replay' : 'snapshot'} path`, async () => {
				stateManager.createSession(makeSessionSummary());
				const previous = connectClient('reconnect-window', [sessionUri]);
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Before disconnect' });
				const lastSeenServerSeq = stateManager.serverSeq;
				previous.simulateClose();
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'While disconnected' });
				const transport = new MockProtocolTransport();
				server.simulateConnection(transport);
				const reconnected = waitForResponse(transport, 2);
				transport.simulateMessage(request(2, 'reconnect', {
					clientId: 'reconnect-window', lastSeenServerSeq: replay ? lastSeenServerSeq : -1, subscriptions: [sessionUri],
					windows: { items: [{ channel: sessionUri, flowControl: { receive: { windowBytes: 1024 * 1024, maximumFrameBytes: 16 * 1024 * 1024 } } }] },
				}));
				await reconnected;
				await timeout(0);
				assert.deepStrictEqual(transport.sent, [
					{
						jsonrpc: '2.0', id: 2, result: {
							...(replay ? { type: 'replay', actions: [], missing: [] } : { type: 'snapshot', snapshots: [] }),
							windows: { items: [{ channel: sessionUri, flowControl: { clientReceive: { ...agentHostStateReceiveLimits }, hostReceive: { ...agentHostStateReceiveLimits } }, recovery: 'snapshot' }] },
						}
					},
					{ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel: sessionUri, snapshot: stateManager.getSnapshot(sessionUri) } },
				]);
			});
		}
	});

	test('sandbox certificate metadata reaches initial snapshots, subscribed clients and late subscribers', async () => {
		const certificate: IAgentSandboxCertificateStatus = {
			scopeId: 'shared-host-runtime', state: 'notInstalled', canInstall: true, requiresRotation: false,
		};
		const peerChat = buildChatUri(sessionUri, 'certificate-peer');
		const initialMeta = withAgentSandboxCertificate(
			withAgentSandboxCertificate({ unrelated: 'preserved', 'vscode.sandboxDiagnostics': ['Missing dependency'] }, defaultChatUri, certificate),
			peerChat, { ...certificate, state: 'error', canInstall: false, detail: 'Status unavailable' },
		);
		stateManager.createSession({ ...makeSessionSummary(), _meta: initialMeta });
		const otherSession = 'copilot:/certificate-other-session';
		const otherChat = buildDefaultChatUri(otherSession);
		stateManager.createSession({ ...makeSessionSummary(otherSession), _meta: withAgentSandboxCertificate(undefined, otherChat, certificate) });
		const first = connectClient('certificate-first', [sessionUri]);
		const second = connectClient('certificate-second', [sessionUri]);
		const unrelated = connectClient('certificate-other-session', [otherSession]);
		const response = findResponse(first.sent, 1);
		assert.ok(response && hasKey(response, { result: true }));
		const initialized = response.result as InitializeResult;
		const initialSnapshot = initialized.snapshots.find(snapshot => snapshot.resource === sessionUri);
		assert.ok(initialSnapshot);
		first.sent.length = 0;
		second.sent.length = 0;
		unrelated.sent.length = 0;

		const installed = { ...certificate, state: 'installed' as const };
		const updatedMeta = withAgentSandboxCertificate(initialMeta, defaultChatUri, installed);
		stateManager.setSessionMeta(sessionUri, updatedMeta);
		const updates = [first, second].flatMap(transport => findNotifications(transport.sent, 'action').map(notification => {
			const envelope = notification.params as ActionEnvelope;
			assert.ok(envelope.action.type === ActionType.SessionMetaChanged);
			return { channel: envelope.channel, meta: envelope.action._meta };
		}));

		const late = connectClient('certificate-late');
		const subscribed = waitForResponse(late, 2);
		late.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		const lateResponse = await subscribed;
		assert.ok(hasKey(lateResponse, { result: true }));
		const lateResult = lateResponse.result as SubscribeResult;
		assert.ok(lateResult.snapshot);
		const clearedMeta = withAgentSandboxCertificate(updatedMeta, defaultChatUri, undefined);
		stateManager.setSessionMeta(sessionUri, clearedMeta);
		const cleared = findNotifications(first.sent, 'action').at(-1)?.params as ActionEnvelope | undefined;
		assert.ok(cleared?.action.type === ActionType.SessionMetaChanged);

		assert.deepStrictEqual({
			initial: readAgentSandboxCertificate(initialSnapshot.state as SessionState, defaultChatUri),
			updates,
			unsubscribedActions: findNotifications(unrelated.sent, 'action').length,
			late: readAgentSandboxCertificate(lateResult.snapshot.state as SessionState, defaultChatUri),
			cleared: readAgentSandboxCertificate(cleared.action, defaultChatUri),
			peer: readAgentSandboxCertificate(cleared.action, peerChat),
			dependencies: cleared.action._meta?.['vscode.sandboxDiagnostics'],
		}, {
			initial: certificate,
			updates: [{ channel: sessionUri, meta: updatedMeta }, { channel: sessionUri, meta: updatedMeta }],
			unsubscribedActions: 0,
			late: installed,
			cleared: undefined,
			peer: { ...certificate, state: 'error', canInstall: false, detail: 'Status unavailable' },
			dependencies: ['Missing dependency'],
		});
	});

	test('disconnect cancels a pending subscribe request without replying on the ended transport', async () => {
		stateManager.createSession(makeSessionSummary());
		agentService.subscribeBarrier = new DeferredPromise<void>();
		const transport = connectClient('client-1');
		transport.sent.length = 0;

		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await Promise.resolve();
		transport.simulateClose();
		await agentService.subscribeBarrier.complete();
		await handler.whenIdle();

		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2),
			subscribes: agentService.subscribeCalls,
			unsubscribes: agentService.unsubscribeCalls,
			errorCount: logService.errorCount,
		}, {
			response: undefined,
			subscribes: [{ resource: sessionUri, clientId: 'client-1' }],
			unsubscribes: [{ resource: sessionUri, clientId: 'client-1' }],
			errorCount: 0,
		});
	});

	test('pending subscribe receives state in its snapshot without an early action', async () => {
		stateManager.createSession(makeSessionSummary());
		agentService.subscribeBarrier = new DeferredPromise<void>();
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await Promise.resolve();
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated while subscribing' });
		const actionsWhilePending = findNotifications(transport.sent, 'action');
		await agentService.subscribeBarrier.complete();
		const response = await responsePromise as { result: { snapshot: IStateSnapshot } };
		const snapshotState = response.result.snapshot.state;

		assert.deepStrictEqual({
			actionsWhilePending: actionsWhilePending.length,
			actionsAfterResponse: findNotifications(transport.sent, 'action').length,
			snapshotTitle: hasKey(snapshotState, { title: true }) ? snapshotState.title : undefined,
		}, {
			actionsWhilePending: 0,
			actionsAfterResponse: 0,
			snapshotTitle: 'Updated while subscribing',
		});
	});

	test('resubscribing an active channel keeps action delivery active', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-active-resubscribe', [sessionUri]);
		transport.sent.length = 0;
		agentService.subscribeBarrier = new DeferredPromise<void>();
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await Promise.resolve();
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated while resubscribing' });
		const actionsWhilePending = findNotifications(transport.sent, 'action');
		await agentService.subscribeBarrier.complete();
		await responsePromise;

		assert.strictEqual(actionsWhilePending.length, 1);
	});

	test('cancelled subscribe does not clean up a newer subscribe from the same client', async () => {
		stateManager.createSession(makeSessionSummary());
		agentService.subscribeBarrier = new DeferredPromise<void>();
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const firstResponse = waitForResponse(transport, 2);
		const secondResponse = waitForResponse(transport, 3);

		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		await Promise.resolve();
		transport.simulateMessage(notification('unsubscribe', { channel: sessionUri }));
		transport.simulateMessage(request(3, 'subscribe', { channel: sessionUri }));
		await Promise.resolve();
		await agentService.subscribeBarrier.complete();

		const [first, second] = await Promise.all([firstResponse, secondResponse]);
		assert.deepStrictEqual({
			firstError: hasKey(first, { error: true }) ? first.error : undefined,
			secondSucceeded: hasKey(second, { result: true }),
			errorCount: logService.errorCount,
			subscribes: agentService.subscribeCalls,
			unsubscribes: agentService.unsubscribeCalls,
		}, {
			firstError: { code: JSON_RPC_INTERNAL_ERROR, message: `Subscription cancelled: ${sessionUri}` },
			secondSucceeded: true,
			errorCount: 0,
			subscribes: [
				{ resource: sessionUri, clientId: 'client-1' },
				{ resource: sessionUri, clientId: 'client-1' },
			],
			unsubscribes: [{ resource: sessionUri, clientId: 'client-1' }],
		});
	});

	test('superseded turn changeset subscriptions are cancelled even when their resources exist', async () => {
		stateManager.createSession(makeSessionSummary());
		const turns = ['previous-1', 'previous-2', 'latest'].map(turnId => buildTurnChangesetUri(defaultChatUri, turnId));
		const barrier = new DeferredPromise<void>();
		for (const channel of turns) {
			stateManager.registerChangeset(channel);
		}
		for (const channel of turns.slice(0, -1)) {
			agentService.subscribeBarriers.set(channel, barrier);
		}
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const responses = turns.map((_, index) => waitForResponse(transport, index + 2));
		const emitted: ActionEnvelope[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => emitted.push(envelope)));

		for (const [index, channel] of turns.entries()) {
			transport.simulateMessage(request(index + 2, 'subscribe', { channel }));
			if (index < turns.length - 1) {
				transport.simulateMessage(notification('unsubscribe', { channel }));
			}
		}
		await responses[2];
		for (const channel of turns.slice(0, -1)) {
			stateManager.dispatchServerAction(channel, { type: ActionType.ChangesetContentChanged, files: [] });
			stateManager.dispatchServerAction(channel, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
		}
		await barrier.complete();
		const results = await Promise.all(responses);

		assert.deepStrictEqual({
			errors: results.slice(0, -1).map(result => hasKey(result, { error: true }) ? result.error : undefined),
			latestResource: hasKey(results[2], { result: true }) ? (results[2].result as SubscribeResult).snapshot?.resource : undefined,
			supersededResourcesExist: turns.slice(0, -1).map(channel => !!stateManager.getSnapshot(channel)),
			emitted: emitted.map(envelope => ({ channel: envelope.channel, type: envelope.action.type })),
			deliveredActions: findNotifications(transport.sent, 'action').length,
			unsubscribes: agentService.unsubscribeCalls,
			errorCount: logService.errorCount,
		}, {
			errors: turns.slice(0, -1).map(channel => ({ code: JSON_RPC_INTERNAL_ERROR, message: `Subscription cancelled: ${channel}` })),
			latestResource: turns[2],
			supersededResourcesExist: [true, true],
			emitted: turns.slice(0, -1).flatMap(channel => [
				{ channel, type: ActionType.ChangesetContentChanged },
				{ channel, type: ActionType.ChangesetStatusChanged },
			]),
			deliveredActions: 0,
			unsubscribes: turns.slice(0, -1).map(resource => ({ resource, clientId: 'client-1' })),
			errorCount: 0,
		});
	});

	test('unsubscribe cancels a subscribe whose snapshot resolves successfully afterwards', async () => {
		stateManager.createSession(makeSessionSummary());
		const barrier = new DeferredPromise<Snapshot>();
		agentService.subscribe = async () => barrier.p;
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		transport.simulateMessage(notification('unsubscribe', { channel: sessionUri }));
		await barrier.complete(stateManager.getSnapshot(sessionUri)!);

		assert.deepStrictEqual({
			response: await response,
			errorCount: logService.errorCount,
			unsubscribes: agentService.unsubscribeCalls,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: JSON_RPC_INTERNAL_ERROR, message: `Subscription cancelled: ${sessionUri}` } },
			errorCount: 0,
			unsubscribes: [{ resource: sessionUri, clientId: 'client-1' }],
		});
	});

	test('does not serve a cached session-addressed turn changeset on initialize, subscribe, or reconnect', async () => {
		handler.dispose();
		const fileService = disposables.add(new FileService(logService));
		const service = disposables.add(createTestAgentService(logService, fileService, createSessionDataService(), { _serviceBrand: undefined } as IProductService, createNoopGitService()));
		const { stateManager, chatOwnership } = getTestAgentServiceComposition(service);
		disposables.add(new ProtocolServerHandler(service, stateManager, server, {}, fileSystemProvider, logService, agentHostTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, chatOwnership, proxyResolver, NullAgentHostClientForwardingService));
		const session = 'ahp-session:/retired-turn';
		stateManager.createSession(makeSessionSummary(session));
		const channel = buildTurnChangesetUri(session, 'turn-1');
		stateManager.registerChangeset(channel);

		const clientId = 'retired-turn-changeset';
		const transport = connectClient(clientId, [ROOT_STATE_URI, channel]);
		const initialized = findResponse(transport.sent, 1) ?? await waitForResponse(transport, 1);
		assert.ok(hasKey(initialized, { result: true }));
		assert.deepStrictEqual((initialized.result as InitializeResult).snapshots.map(snapshot => snapshot.resource), [ROOT_STATE_URI]);

		transport.sent.length = 0;
		stateManager.dispatchServerAction(channel, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
		assert.deepStrictEqual(findNotifications(transport.sent, 'action'), []);

		const subscribed = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel }));
		assert.deepStrictEqual(await subscribed, {
			jsonrpc: '2.0', id: 2, error: { code: AHP_SESSION_NOT_FOUND, message: `Resource not found: ${channel}` },
		});

		transport.simulateClose();
		const returning = new MockProtocolTransport();
		server.simulateConnection(returning);
		const reconnected = waitForResponse(returning, 3);
		returning.simulateMessage(request(3, 'reconnect', {
			clientId, lastSeenServerSeq: stateManager.serverSeq, subscriptions: [channel],
		}));
		assert.deepStrictEqual(await reconnected, {
			jsonrpc: '2.0', id: 3, result: { type: 'replay', actions: [], missing: [channel] },
		});
	});

	test('subscribe still reports and logs genuinely missing resources', async () => {
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const channel = buildTurnChangesetUri(defaultChatUri, 'missing');
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel }));

		assert.deepStrictEqual({
			response: await response,
			errorCount: logService.errorCount,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: AHP_SESSION_NOT_FOUND, message: `Resource not found: ${channel}` } },
			errorCount: 1,
		});
	});

	test('subscribe preserves and logs protocol failures while it still owns the subscription', async () => {
		const error = new ProtocolError(AhpErrorCodes.AuthRequired, 'Authentication required', { resources: [] });
		agentService.subscribe = async () => { throw error; };
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));

		assert.deepStrictEqual({
			response: await response,
			errorCount: logService.errorCount,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: error.code, message: error.message, data: error.data } },
			errorCount: 1,
		});
	});

	test('unsubscribe cancels a subscribe whose restore rejects with a protocol error afterwards', async () => {
		const barrier = new DeferredPromise<Snapshot>();
		agentService.subscribe = async () => barrier.p;
		const transport = connectClient('client-1');
		transport.sent.length = 0;
		const response = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
		transport.simulateMessage(notification('unsubscribe', { channel: sessionUri }));
		await barrier.error(new ProtocolError(AhpErrorCodes.AuthRequired, 'Authentication required', { resources: [] }));

		assert.deepStrictEqual({
			response: await response,
			errorCount: logService.errorCount,
			unsubscribes: agentService.unsubscribeCalls,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: JSON_RPC_INTERNAL_ERROR, message: `Subscription cancelled: ${sessionUri}` } },
			errorCount: 0,
			unsubscribes: [{ resource: sessionUri, clientId: 'client-1' }],
		});
	});

	test('client action is dispatched and echoed', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		// Chat actions are emitted on the derived default-chat channel, so the
		// client must subscribe to it (as the real UI bridge does) to see echoes.
		const transport = connectClient('client-1', [sessionUri, defaultChatUri]);
		await waitForResponse(transport, 1);
		transport.sent.length = 0;

		transport.simulateMessage(notification('dispatchAction', {
			channel: defaultChatUri,
			clientSeq: 1,
			action: chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'),
		}));

		const actionMsgs = findNotifications(transport.sent, 'action');
		const turnStarted = actionMsgs.find(m => {
			const envelope = m.params as unknown as { action: { type: string } };
			return envelope.action.type === ActionType.ChatTurnStarted;
		});
		assert.ok(turnStarted, 'should have echoed turnStarted');
		const envelope = turnStarted!.params as unknown as { origin: { clientId: string; clientSeq: number } };
		assert.strictEqual(envelope.origin.clientId, 'client-1');
		assert.strictEqual(envelope.origin.clientSeq, 1);
	});

	test('request-form dispatch acknowledges the actual active-client action and shares notification handling', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		transport.sent.length = 0;
		const action = { type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] } };
		transport.simulateMessage(request(2, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action }));
		await handler.whenIdle();
		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope;
		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2),
			activeClient: stateManager.getSessionState(sessionUri)?.activeClients[0],
			origin: envelope.origin,
		}, {
			response: { jsonrpc: '2.0', id: 2, result: { serverSeq: envelope.serverSeq } },
			activeClient: action.activeClient,
			origin: { clientId: 'client-1', clientSeq: 1 },
		});
	});

	test('live relay requires its own identity before requests and notifications can act', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = false;
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION] }));
		for (const [index, method] of ['listChats', 'createSession', 'resourceRead', 'resourceWrite', 'createTerminal', 'subscribe', 'dispatchAction'].entries()) {
			transport.simulateMessage(request(index + 2, method, { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionTitleChanged, title: 'Must not change' } }));
		}
		transport.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: 2, action: { type: ActionType.SessionTitleChanged, title: 'Must not change' } }));
		await handler.whenIdle();
		const denied = transport.sent.filter(isJsonRpcResponse).filter(message => message.id !== 1).map(message => hasKey(message, { error: true }) ? message.error : undefined);
		assert.deepStrictEqual({ denied, dispatched: agentService.handledActions, created: agentService.createSessionConfigs.length }, {
			denied: Array(7).fill({
				code: AHP_AUTH_REQUIRED,
				message: 'Relay identity authentication is required',
				data: { resources: [{ resource: 'https://api.github.com', required: true }] },
			}), dispatched: [], created: 0,
		});
		transport.relayAuthenticated = true;
		transport.simulateMessage(request(10, 'dispatchAction', { channel: sessionUri, clientSeq: 3, action: { type: ActionType.SessionTitleChanged, title: 'Authorized' } }));
		await handler.whenIdle();
		assert.strictEqual(stateManager.getSessionState(sessionUri)?.title, 'Authorized');
	});

	suite('unauthenticated discovery requests', () => {
		for (const passive of [false, true]) {
			test(`${passive ? 'passive' : 'active'} relay admits the Copilot Host discovery allowlist through filesystem authorization`, async () => {
				const relay = disposables.add(new MockProtocolServer());
				const project = { id: 'project', name: 'Project', path: process.cwd() };
				const extension: IProtocolServerExtension = {
					rootMeta: {}, rootConfig: { schema: { type: 'object', properties: {} }, values: {} },
					onDidEmitAction: Event.None, initialize: async () => { },
					requests: new Map([['extensions/listProjects', {
						readOnly: true,
						handle: async (_params, checkAuthorization) => {
							checkAuthorization();
							return { projects: [project] };
						},
					}]]),
				};
				const scopedHandler = disposables.add(new ProtocolServerHandler(
					agentService, stateManager, relay,
					{ allowExtensionMethods: false, extension, relayResourceRoots: () => [process.cwd()] },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', passive));
				transport.relayAuthenticated = false;
				relay.simulateConnection(transport);
				transport.simulateMessage(request(0, 'ping', { channel: ROOT_STATE_URI }));
				transport.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION] }));
				const cases = [
					{ method: 'listSessions', params: { channel: ROOT_STATE_URI }, result: { items: [] } },
					{ method: 'resolveSessionConfig', params: { channel: ROOT_STATE_URI, provider: 'copilotcli' }, result: { schema: { type: 'object', properties: {} }, values: {} } },
					{ method: 'sessionConfigCompletions', params: { channel: ROOT_STATE_URI, provider: 'copilotcli', property: 'model' }, result: { items: [] } },
					{ method: 'extensions/listProjects', params: {}, result: { projects: [project] } },
					{ method: 'subscribe', params: { channel: ROOT_STATE_URI }, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: stateManager.serverSeq, state: { agents: [], config: stateManager.rootState.config, _meta: {} } } } },
					{ method: 'unsubscribe', params: { channel: ROOT_STATE_URI }, result: null },
				];
				for (const [index, item] of cases.entries()) {
					transport.simulateMessage(request(index + 2, item.method, item.params));
					await scopedHandler.whenIdle();
				}
				assert.deepStrictEqual({
					ping: findResponse(transport.sent, 0),
					responses: cases.map((_, index) => findResponse(transport.sent, index + 2)),
					unsubscribes: agentService.unsubscribeCalls,
					authenticated: transport.relayAuthenticated,
				}, {
					ping: { jsonrpc: '2.0', id: 0, result: null },
					responses: cases.map((item, index) => ({ jsonrpc: '2.0', id: index + 2, result: item.result })),
					unsubscribes: [{ resource: URI.parse(ROOT_STATE_URI).toString(), clientId: 'discovery-client' }],
					authenticated: false,
				});
			});
		}

		test('read-only content, mutations, unknown methods, and non-root subscriptions stay authenticated', async () => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
			transport.relayAuthenticated = false;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION] }));
			const cases = [
				...['listChats', 'listModels', 'listAgents', 'fetchTurns', 'resourceList', 'resourceRead', 'resourceWrite', 'completions',
					'createSession', 'createChat', 'createTerminal', 'extensions/addProject', 'extensions/removeProject', 'extensions/cloneProject',
					'extensions/getPlan', 'unknown', '__proto__'].map(method => ({ method, params: { channel: sessionUri } })),
				...[sessionUri, defaultChatUri, AUTOMATION_CATALOG_URI, 'ahp-terminal:/private', 'ahp-otlp://logs/info', 'ahp-resource-watch:/private']
					.map(channel => ({ method: 'subscribe', params: { channel } })),
				{ method: 'subscribe', params: {} },
			];
			for (const [index, item] of cases.entries()) {
				transport.simulateMessage(request(index + 2, item.method, item.params));
			}
			await handler.whenIdle();
			assert.deepStrictEqual({
				errors: cases.map((_, index) => {
					const response = findResponse(transport.sent, index + 2);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
				subscriptions: agentService.subscribeCalls,
				mutations: agentService.createSessionConfigs,
			}, { errors: cases.map(() => AHP_AUTH_REQUIRED), subscriptions: [], mutations: [] });
		});

		for (const method of ['resolveSessionConfig', 'sessionConfigCompletions']) {
			test(`unauthenticated ${method} probes only read-only granted working directories`, async () => {
				const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-config-grants-'));
				try {
					const workspace = join(path, 'workspace');
					const outside = join(path, 'outside');
					await Promise.all([mkdir(workspace), mkdir(outside)]);
					await symlink(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
					const relay = disposables.add(new MockProtocolServer());
					const scopedHandler = disposables.add(new ProtocolServerHandler(
						agentService, stateManager, relay, { allowExtensionMethods: false, relayResourceRoots: readOnly => readOnly ? [workspace] : [] },
						disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
						managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
					));
					const calls: (string | undefined)[] = [];
					const resolve = sinon.stub(agentService, 'resolveSessionConfig').callsFake(async params => {
						calls.push(params.workingDirectory?.toString());
						return { schema: { type: 'object', properties: {} }, values: {} };
					});
					const complete = sinon.stub(agentService, 'sessionConfigCompletions').callsFake(async params => {
						calls.push(params.workingDirectory?.toString());
						return { items: [] };
					});
					disposables.add(toDisposable(() => { resolve.restore(); complete.restore(); }));
					const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'config-client', false));
					transport.relayAuthenticated = false;
					relay.simulateConnection(transport);
					transport.simulateMessage(request(1, 'initialize', { clientId: 'config-client', protocolVersions: [PROTOCOL_VERSION] }));
					const directories = [undefined, URI.file(workspace).toString(), URI.file(outside).toString(), URI.file(join(workspace, 'escape')).toString(), 'https://example.com/private', null];
					for (const [index, workingDirectory] of directories.entries()) {
						transport.simulateMessage(request(index + 2, method, { channel: ROOT_STATE_URI, provider: 'copilotcli', property: 'branch', workingDirectory }));
						await scopedHandler.whenIdle();
					}
					assert.deepStrictEqual({
						errors: directories.map((_, index) => {
							const response = findResponse(transport.sent, index + 2);
							return response && hasKey(response, { error: true }) ? response.error.code : undefined;
						}),
						calls,
					}, {
						errors: [undefined, undefined, ...Array(4).fill(AhpErrorCodes.PermissionDenied)],
						calls: [undefined, URI.file(workspace).toString()],
					});
				} finally {
					await rm(path, { recursive: true });
				}
			});
		}

		test('a root subscription projects the response when authentication lapses during restoration', async () => {
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { secret: 'private-root-content' } });
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
			transport.relayAuthenticated = true;
			const started = new DeferredPromise<void>();
			const barrier = new DeferredPromise<void>();
			agentService.subscribe = async (resource, _clientId, isActive) => {
				void started.complete();
				await barrier.p;
				assert.strictEqual(isActive?.(), true);
				const snapshot = stateManager.getSnapshot(resource.toString());
				assert.ok(snapshot);
				return snapshot;
			};
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
			await started.p;
			transport.relayAuthenticated = false;
			await barrier.complete();
			await handler.whenIdle();
			assert.deepStrictEqual(findResponse(transport.sent, 2), {
				jsonrpc: '2.0', id: 2, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: stateManager.serverSeq, state: { agents: [], config: stateManager.rootState.config, _meta: {} } } },
			});
		});

		test('root discovery and host configuration updates continue after expiry without exposing terminals or customizations', async () => {
			const expired = disposables.add(new Emitter<void>());
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
			transport.relayAuthenticated = true;
			transport.onDidRelayAuthenticationExpire = expired.event;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
			transport.relayAuthenticated = false;
			expired.fire();
			transport.sent.length = 0;
			const agent: AgentInfo = { provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], customizations: [] };
			const { customizations, ...discoveryAgent } = agent;
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { secret: 'private-root-content' } });
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootTerminalsChanged, terminals: [] });
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: [agent] });
			transport.simulateMessage(request(2, 'unsubscribe', { channel: ROOT_STATE_URI }));
			await handler.whenIdle();
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: [] });
			assert.deepStrictEqual({
				actions: findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action),
				response: findResponse(transport.sent, 2),
			}, {
				actions: [
					{ type: ActionType.RootConfigChanged, config: { secret: 'private-root-content' } },
					{ type: ActionType.RootAgentsChanged, agents: [{ ...discoveryAgent, protectedResources: undefined, capabilities: undefined }] },
				],
				response: { jsonrpc: '2.0', id: 2, result: null },
			});
		});

		for (const replay of [false, true]) {
			test(`reconnect ${replay ? 'replay' : 'snapshots'} reports protected subscriptions lost when authentication expires before delivery`, async () => {
				stateManager.createSession(makeSessionSummary());
				const original = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
				original.relayAuthenticated = true;
				server.simulateConnection(original);
				original.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, sessionUri, defaultChatUri] }));
				const lastSeen = stateManager.serverSeq;
				original.simulateClose();
				const expired = disposables.add(new Emitter<void>());
				const transport = disposables.add(new class extends MockProtocolTransport {
					get relayHandshakeMeta() {
						this.relayAuthenticated = false;
						expired.fire();
						return {};
					}
				}(AgentHostTransportKind.WebSocket, 'discovery-client', false));
				transport.relayAuthenticated = true;
				transport.onDidRelayAuthenticationExpire = expired.event;
				server.simulateConnection(transport);
				const missingChannel = 'copilot:/missing';
				transport.simulateMessage(request(2, 'reconnect', {
					clientId: 'discovery-client', lastSeenServerSeq: replay ? lastSeen : -1,
					subscriptions: [ROOT_STATE_URI, sessionUri, defaultChatUri, missingChannel, sessionUri],
				}));
				await handler.whenIdle();
				const response = findResponse(transport.sent, 2);
				const result = response && hasKey(response, { result: true }) ? response.result as ReconnectResult : undefined;
				assert.deepStrictEqual(result, replay
					? { type: 'replay', actions: [], missing: [missingChannel, sessionUri, defaultChatUri], _meta: {} }
					: { type: 'snapshot', snapshots: [{ resource: ROOT_STATE_URI, fromSeq: stateManager.serverSeq, state: { agents: [], config: stateManager.rootState.config, _meta: {} } }], _meta: {} });
				transport.relayAuthenticated = true;
				transport.simulateMessage(request(3, 'subscribe', { channel: defaultChatUri }));
				await handler.whenIdle();
				assert.deepStrictEqual(findResponse(transport.sent, 3), {
					jsonrpc: '2.0', id: 3, result: { snapshot: stateManager.getSnapshot(defaultChatUri) },
				});
			});

			test(`unauthenticated reconnect admits ${replay ? 'replay' : 'snapshots'} only for root discovery and retains claimed participation until authentication`, async () => {
				stateManager.createSession(makeSessionSummary());
				const original = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
				original.relayAuthenticated = true;
				server.simulateConnection(original);
				original.simulateMessage(request(1, 'initialize', { clientId: 'discovery-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, sessionUri] }));
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'discovery-client', tools: [] } });
				const lastSeen = stateManager.serverSeq;
				original.simulateClose();
				const configAction: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { secret: 'private-root-content' } };
				stateManager.dispatchServerAction(ROOT_STATE_URI, configAction);
				const configEnvelope: ActionEnvelope = { channel: ROOT_STATE_URI, action: configAction, serverSeq: stateManager.serverSeq, origin: undefined };
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Private session state' });
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'discovery-client', false));
				transport.relayAuthenticated = false;
				server.simulateConnection(transport);
				transport.simulateMessage(request(2, 'reconnect', {
					clientId: 'discovery-client', lastSeenServerSeq: replay ? lastSeen : -1, subscriptions: [ROOT_STATE_URI, sessionUri],
				}));
				await handler.whenIdle();
				assert.deepStrictEqual({
					response: findResponse(transport.sent, 2),
					activeClients: stateManager.getSessionState(sessionUri)?.activeClients.map(client => client.clientId),
				}, {
					response: {
						jsonrpc: '2.0', id: 2, result: replay
							? { type: 'replay', actions: [configEnvelope], missing: [sessionUri] }
							: { type: 'snapshot', snapshots: [{ resource: ROOT_STATE_URI, fromSeq: stateManager.serverSeq, state: { agents: [], config: stateManager.rootState.config, _meta: {} } }] }
					},
					activeClients: ['discovery-client'],
				});
				transport.simulateMessage(request(3, 'unsubscribe', { channel: sessionUri }));
				await handler.whenIdle();
				assert.deepStrictEqual({
					response: findResponse(transport.sent, 3),
					activeClients: stateManager.getSessionState(sessionUri)?.activeClients,
				}, { response: { jsonrpc: '2.0', id: 3, result: null }, activeClients: [] });
			});
		}
	});

	suite('unauthenticated session listing', () => {
		const basicSummary: SessionSummary = {
			resource: sessionUri,
			provider: 'copilot',
			title: 'Session Summary',
			status: SessionStatus.Idle,
			activity: undefined,
			createdAt: new Date(1000).toISOString(),
			modifiedAt: new Date(2000).toISOString(),
			project: { uri: 'file:///workspace/project', displayName: 'Project' },
			workingDirectories: ['file:///workspace/project'],
			changes: undefined,
		};
		const fullSummary: SessionSummary = {
			...basicSummary,
			chats: [{ resource: defaultChatUri, title: 'Private Chat', origin: undefined }],
			defaultChat: defaultChatUri,
			_meta: { 'test.content': 'private-session-content' },
		};

		function seedSession(): void {
			agentService.listedSessions.push({
				session: URI.parse(sessionUri),
				startTime: 1000,
				modifiedTime: 2000,
				summary: basicSummary.title,
				project: { uri: URI.file('/workspace/project'), displayName: 'Project' },
				workingDirectories: [URI.file('/workspace/project')],
				chats: [{ chat: URI.parse(defaultChatUri), kind: 'default', summary: 'Private Chat' }],
				_meta: fullSummary._meta,
			});
		}

		test('live catalogue notifications use the same detail redaction as listings and suppress detail-only changes', () => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'listing-client', false));
			transport.relayAuthenticated = false;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'listing-client', protocolVersions: [PROTOCOL_VERSION] }));
			const local = disposables.add(connectClient('local-listing-client'));
			stateManager.createSession({ ...fullSummary, defaultChat: defaultChatUri });
			const localAdded = findNotifications(local.sent, 'root/sessionAdded')[0].params as SessionAddedParams;
			const { _meta, chats, defaultChat, ...basic } = localAdded.summary;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionMetaChanged, _meta: { 'test.content': 'private-update' } });
			stateManager.prepareSessionSummariesForListing([fullSummary]);
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Renamed Session' });
			stateManager.prepareSessionSummariesForListing([fullSummary]);
			stateManager.setSessionSummaryPublished(sessionUri, false);
			assert.deepStrictEqual({
				added: findNotifications(transport.sent, 'root/sessionAdded').map(message => message.params),
				changed: findNotifications(transport.sent, 'root/sessionSummaryChanged').map(message => (message.params as SessionSummaryChangedParams).changes),
				removed: findNotifications(transport.sent, 'root/sessionRemoved').map(message => message.params),
				localMeta: localAdded.summary._meta,
			}, {
				added: [{ ...localAdded, summary: basic }],
				changed: [{ title: 'Renamed Session' }],
				removed: [{ channel: ROOT_STATE_URI, session: sessionUri }],
				localMeta: fullSummary._meta,
			});
		});

		for (const passive of [false, true]) {
			test(`${passive ? 'passive' : 'active'} relay lists basic summaries before authentication and after expiry without changing local or authenticated listings`, async () => {
				seedSession();
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'listing-client', passive));
				transport.relayAuthenticated = false;
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId: 'listing-client', protocolVersions: [PROTOCOL_VERSION] }));
				transport.simulateMessage(request(2, 'listSessions', { channel: ROOT_STATE_URI }));
				await handler.whenIdle();
				transport.relayAuthenticated = true;
				transport.simulateMessage(request(3, 'listSessions', { channel: ROOT_STATE_URI }));
				await handler.whenIdle();
				transport.relayAuthenticated = false;
				transport.simulateMessage(request(4, 'listSessions', { channel: ROOT_STATE_URI }));
				await handler.whenIdle();
				const local = disposables.add(connectClient('local-listing-client', undefined, undefined, undefined, AgentHostTransportKind.MessagePort));
				const direct = disposables.add(connectClient('direct-listing-client', undefined, undefined, undefined, AgentHostTransportKind.WebSocket));
				local.simulateMessage(request(2, 'listSessions', { channel: ROOT_STATE_URI }));
				direct.simulateMessage(request(2, 'listSessions', { channel: ROOT_STATE_URI }));
				await handler.whenIdle();
				assert.deepStrictEqual({
					before: findResponse(transport.sent, 2),
					authenticated: findResponse(transport.sent, 3),
					expired: findResponse(transport.sent, 4),
					local: findResponse(local.sent, 2),
					direct: findResponse(direct.sent, 2),
				}, {
					before: { jsonrpc: '2.0', id: 2, result: { items: [basicSummary] } },
					authenticated: { jsonrpc: '2.0', id: 3, result: { items: [fullSummary] } },
					expired: { jsonrpc: '2.0', id: 4, result: { items: [basicSummary] } },
					local: { jsonrpc: '2.0', id: 2, result: { items: [fullSummary] } },
					direct: { jsonrpc: '2.0', id: 2, result: { items: [fullSummary] } },
				});
			});
		}

		test('relay listing withholds details when authentication expires while the provider is listing', async () => {
			seedSession();
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'listing-client', false));
			transport.relayAuthenticated = true;
			const started = new DeferredPromise<void>();
			const barrier = new DeferredPromise<IAgentSessionMetadata[]>();
			agentService.listSessions = async () => {
				await started.complete();
				return barrier.p;
			};
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'listing-client', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, 'listSessions', { channel: ROOT_STATE_URI }));
			await started.p;
			transport.relayAuthenticated = false;
			await barrier.complete(agentService.listedSessions);
			await handler.whenIdle();
			assert.deepStrictEqual(findResponse(transport.sent, 2), {
				jsonrpc: '2.0', id: 2, result: { items: [basicSummary] },
			});
		});

		test('relay listing reports provider failures rather than an empty discovery result', async () => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'listing-client', false));
			transport.relayAuthenticated = false;
			agentService.listSessions = async () => { throw new ProtocolError(JSON_RPC_INTERNAL_ERROR, 'Session store unavailable'); };
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'listing-client', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, 'listSessions', { channel: ROOT_STATE_URI }));
			await handler.whenIdle();
			assert.deepStrictEqual(findResponse(transport.sent, 2), {
				jsonrpc: '2.0', id: 2, error: { code: JSON_RPC_INTERNAL_ERROR, message: 'Session store unavailable' },
			});
		});
	});

	test('relay authorization logging identifies an unauthenticated admission without exposing request data', async () => {
		const warnings = sinon.spy(logService, 'warn');
		disposables.add(toDisposable(() => warnings.restore()));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = false;
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION] }));
		transport.simulateMessage(request(2, 'listChats', { token: 'private-token', channel: 'private-session' }));
		await handler.whenIdle();
		assert.deepStrictEqual({
			warnings: warnings.getCalls().map(call => call.args),
			response: findResponse(transport.sent, 2),
		}, {
			warnings: [['[ProtocolServer] Relay authorization rejected: clientId=relay-client phase=admission reason=identityUnauthenticated identityAuthenticated=false']],
			response: {
				jsonrpc: '2.0', id: 2, error: {
					code: AHP_AUTH_REQUIRED, message: 'Relay identity authentication is required',
					data: { resources: [{ resource: 'https://api.github.com', required: true }] },
				},
			},
		});
	});

	for (const reauthenticated of [false, true]) {
		test(`relay authorization logging distinguishes invalidated work when identity is ${reauthenticated ? 'authenticated again' : 'unauthenticated'}`, async () => {
			await MissionControlSealing.ready();
			const resource = 'https://api.github.com';
			const sealing = disposables.add(new MissionControlSealing());
			const auth = disposables.add(new MissionControlAuthentication(sealing, '123', resource, async () => Response.json({ id: 123, type: 'User' }), false));
			const key = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
			const token = await sealMissionControlCredential({ resource, token: 'private-owner-token', key: { ...key, use: 'auth-token' } });
			await auth.authenticate({ resource, token });
			const warnings = sinon.spy(logService, 'warn');
			disposables.add(toDisposable(() => warnings.restore()));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
			Object.defineProperty(transport, 'relayAuthenticated', { get: () => auth.authenticated });
			transport.relayCaptureAuthorization = () => auth.captureAuthorization();
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION] }));
			const started = new DeferredPromise<void>();
			const barrier = new DeferredPromise<ResourceReadResult>();
			agentService.resourceRead = async () => {
				await started.complete();
				return barrier.p;
			};
			transport.simulateMessage(request(2, 'resourceRead', { uri: 'file:///test.txt' }));
			await started.p;
			auth.beginHandshake();
			if (reauthenticated) {
				await auth.authenticate({ resource, token });
			}
			await barrier.complete({ data: 'private-content', encoding: ContentEncoding.Utf8 });
			await handler.whenIdle();
			assert.deepStrictEqual({
				warnings: warnings.getCalls().map(call => call.args),
				response: findResponse(transport.sent, 2),
			}, {
				warnings: [[`[ProtocolServer] Relay authorization rejected: clientId=relay-client phase=recheck reason=${reauthenticated ? 'authorizationInvalidated' : 'identityUnauthenticated'} identityAuthenticated=${reauthenticated}`]],
				response: {
					jsonrpc: '2.0', id: 2, error: {
						code: AHP_AUTH_REQUIRED, message: 'Relay identity authentication is required',
						data: { resources: [{ resource, required: true }] },
					},
				},
			});
		});
	}

	test('relay identity errors advertise the owning authority without requiring a Copilot provider', async () => {
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: [] });
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'enterprise-relay', true));
		transport.relayAuthenticated = false;
		transport.relayAuthenticationResource = 'https://api.enterprise.example';
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'enterprise-relay', protocolVersions: [PROTOCOL_VERSION] }));
		transport.simulateMessage(request(2, 'listChats', { channel: sessionUri }));
		await handler.whenIdle();
		assert.deepStrictEqual(findResponse(transport.sent, 2), {
			jsonrpc: '2.0', id: 2, error: {
				code: AHP_AUTH_REQUIRED,
				message: 'Relay identity authentication is required',
				data: { resources: [{ resource: 'https://api.enterprise.example', required: true }] },
			},
		});
	});

	test('active relay identity authentication succeeds without provider acceptance and admits session listing', async () => {
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: [] });
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'enterprise-relay', false));
		transport.relayAuthenticated = false;
		transport.relayAuthenticationResource = 'https://api.enterprise.example';
		transport.relayAuthenticate = async params => {
			transport.relayAuthenticated = true;
			return { resource: params.resource, token: 'verified-owner-token' };
		};
		const forwarded: AuthenticateParams[] = [];
		agentService.authenticate = async params => {
			forwarded.push(params);
			return { authenticated: false };
		};
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'enterprise-relay', protocolVersions: [PROTOCOL_VERSION] }));
		transport.simulateMessage(request(2, 'listSessions', {}));
		transport.simulateMessage(request(3, 'authenticate', {
			resource: transport.relayAuthenticationResource, token: 'copilot-sealed.v1.test.owner-token',
		}));
		await handler.whenIdle();
		transport.simulateMessage(request(4, 'listSessions', {}));
		await handler.whenIdle();
		assert.deepStrictEqual({
			before: findResponse(transport.sent, 2),
			authentication: findResponse(transport.sent, 3),
			after: findResponse(transport.sent, 4),
			forwarded,
		}, {
			before: { jsonrpc: '2.0', id: 2, result: { items: [] } },
			authentication: { jsonrpc: '2.0', id: 3, result: {} },
			after: { jsonrpc: '2.0', id: 4, result: { items: [] } },
			forwarded: [{ resource: transport.relayAuthenticationResource, token: 'verified-owner-token' }],
		});
	});

	suite('scoped relay credentials', () => {
		const resource = 'https://api.github.com';

		async function fixture(extension?: IProtocolServerExtension, resolveRelayCredentials?: IProtocolServerConfig['resolveRelayCredentials'], withHostCredential = true, relayModelSources?: boolean, scopedTelemetry: ITelemetryService = NullTelemetryService) {
			const authentication = disposables.add(new AgentHostAuthenticationService(new NullLogService()));
			const providerTokens: string[] = [];
			const handledTokens: string[] = [];
			const changedTokens: (string | undefined)[] = [];
			const authentications: { params: AuthenticateParams; scope: IAgentHostAuthenticationScope | undefined }[] = [];
			const provider = new class extends mock<IAgent>() {
				override getProtectedResources() { return [{ resource }]; }
				override async authenticate(_resource: string, token: string) {
					providerTokens.push(token);
					return true;
				}
				override async handleAuthenticationToken(params: AuthenticateParams) {
					handledTokens.push(params.token);
					return true;
				}
			}();
			disposables.add(authentication.onDidChangeAuthToken(event => changedTokens.push(event.token)));
			if (withHostCredential) {
				await authentication.authenticate({ resource, token: 'desktop-token' }, [provider]);
			}
			agentService.authenticate = async (params, scope?: IAgentHostAuthenticationScope) => {
				authentications.push({ params, scope });
				return authentication.authenticate(params, [provider], scope);
			};
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { scopedRelayCredentials: true, allowExtensionMethods: false, extension, resolveRelayCredentials, relayModelSources },
				disposables.add(new AgentHostFileSystemProvider()), logService, scopedTelemetry,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const connect = (clientId: string, passive = false, owner = '123', expiry?: Event<void>, reconnectSubscriptions?: readonly string[]) => {
				const transport = disposables.add(new class extends MockProtocolTransport {
					override get relayAuthentication(): IProtocolTransport['relayAuthentication'] {
						return { resource, owner, authenticated: this.relayAuthenticated === true };
					}
				}(AgentHostTransportKind.WebSocket, clientId, passive));
				transport.relayAuthenticated = false;
				transport.onDidRelayAuthenticationExpire = expiry;
				transport.relayAuthenticate = async params => {
					if (params.resource === resource) {
						transport.relayAuthenticated = true;
					}
					return params;
				};
				relay.simulateConnection(transport);
				transport.simulateMessage(reconnectSubscriptions
					? request(1, 'reconnect', { clientId, lastSeenServerSeq: -1, subscriptions: [...reconnectSubscriptions] })
					: request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
				return transport;
			};
			const authenticate = async (transport: MockProtocolTransport, token: string, scopes?: readonly string[]) => {
				transport.simulateMessage(request(2, 'authenticate', { resource, token, ...(scopes ? { scopes } : {}) }));
				await scopedHandler.whenIdle();
				assert.deepStrictEqual(findResponse(transport.sent, 2), { jsonrpc: '2.0', id: 2, result: {} });
				const scope = authentications.at(-1)?.scope;
				assert.ok(scope);
				return scope;
			};
			return { authentication, provider, providerTokens, handledTokens, changedTokens, authentications, scopedHandler, connect, authenticate };
		}

		test('replays cached secondary assignment context after scoped relay authentication', async () => {
			agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:scoped');
			const f = await fixture(undefined, undefined, true, undefined, agentHostTelemetryService);
			const secondaryNotifications = (transport: MockProtocolTransport) => transport.sent.flatMap(message => {
				const notification = message as { method?: string; params?: unknown };
				return !isJsonRpcResponse(message) && notification.method === SecondaryAssignmentContextChangedNotification
					? [notification.params]
					: [];
			});

			const active = f.connect('scoped-active');
			const passive = f.connect('scoped-passive', true);
			const beforeAuth = {
				activeInitMeta: (findResponse(active.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
				passiveInitMeta: (findResponse(passive.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
				activeNotifications: secondaryNotifications(active),
				passiveNotifications: secondaryNotifications(passive),
			};

			await f.authenticate(active, 'scoped-token');
			await f.authenticate(passive, 'scoped-token');

			assert.deepStrictEqual({
				beforeAuth,
				activeNotifications: secondaryNotifications(active),
				passiveNotifications: secondaryNotifications(passive),
			}, {
				beforeAuth: {
					activeInitMeta: undefined,
					passiveInitMeta: undefined,
					activeNotifications: [],
					passiveNotifications: [],
				},
				activeNotifications: [{ assignmentContext: 'secondary:scoped' }],
				passiveNotifications: [{ assignmentContext: 'secondary:scoped' }],
			});
		});

		test('same-owner lanes retain separate client credentials without changing desktop providers, storage or replay', async () => {
			const f = await fixture();
			const broad = await f.authenticate(f.connect('broad-client'), 'broad-token', ['read:user', 'repo']);
			const narrow = await f.authenticate(f.connect('narrow-client'), 'narrow-token', ['read:user']);
			await f.authentication.replay(f.provider);
			assert.deepStrictEqual({
				distinctSources: broad !== narrow,
				principals: [broad.principal, narrow.principal],
				broad: f.authentication.getAuthToken({ resource, scopes: ['repo'] }, broad),
				narrow: f.authentication.getAuthToken({ resource, scopes: ['read:user'] }, narrow),
				narrowRepository: f.authentication.getAuthToken({ resource, scopes: ['repo'] }, narrow),
				desktop: f.authentication.getAuthToken({ resource }),
				providerTokens: f.providerTokens,
				handledTokens: f.handledTokens,
				changedTokens: f.changedTokens,
			}, {
				distinctSources: true,
				principals: [{ apiOrigin: resource, userId: '123' }, { apiOrigin: resource, userId: '123' }],
				broad: 'broad-token', narrow: 'narrow-token', narrowRepository: 'narrow-token', desktop: 'desktop-token',
				providerTokens: ['desktop-token', 'desktop-token'],
				handledTokens: ['desktop-token', 'desktop-token'],
				changedTokens: ['desktop-token'],
			});
		});

		test('authenticated CLI-host lanes receive isolated model catalogs in snapshots and live updates', async () => {
			const f = await fixture(undefined, undefined, false);
			const agents: AgentInfo[] = [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }];
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			agentService.getModelsForCredentials = async (provider, credentials) => {
				const token = credentials.getCredential({ resource })?.token;
				return token ? [{ provider, id: token, name: token, supportsVision: false }] : [];
			};
			const first = f.connect('first-model-client');
			const second = f.connect('second-model-client');
			first.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
			second.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
			await f.authenticate(first, 'first-model');
			await f.authenticate(second, 'second-model');
			first.simulateMessage(request(4, 'subscribe', { channel: ROOT_STATE_URI }));
			second.simulateMessage(request(4, 'subscribe', { channel: ROOT_STATE_URI }));
			await f.scopedHandler.whenIdle();
			const snapshotModels = (transport: MockProtocolTransport) => {
				const response = findResponse(transport.sent, 4);
				assert.ok(response && hasKey(response, { result: true }));
				const snapshot = (response.result as SubscribeResult).snapshot;
				assert.ok(snapshot);
				return (snapshot.state as RootState).agents.flatMap(agent => agent.models.map(model => model.id));
			};
			const liveModels = (transport: MockProtocolTransport) => {
				const envelopes = transport.sent.filter(isJsonRpcNotification)
					.filter(message => message.method === 'action')
					.map(message => message.params as ActionEnvelope);
				const latest = envelopes.findLast(envelope => envelope.action.type === ActionType.RootAgentsChanged);
				return latest?.action.type === ActionType.RootAgentsChanged ? latest.action.agents.flatMap(agent => agent.models.map(model => model.id)) : [];
			};
			assert.deepStrictEqual({
				snapshots: [snapshotModels(first), snapshotModels(second)],
				live: [liveModels(first), liveModels(second)],
				shared: stateManager.rootState.agents,
				providerTokens: f.providerTokens,
			}, {
				snapshots: [['first-model'], ['second-model']],
				live: [['first-model'], ['second-model']],
				shared: agents,
				providerTokens: [],
			});
		});

		test('the owner\'s authenticated, non-passive lanes register model sources and deliver opened keys, and every authenticated lane lists their models', async () => {
			const f = await fixture(undefined, undefined, false, true);
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{
					provider: 'copilotcli', displayName: 'Copilot', description: '', models: [
						{ provider: 'copilotcli', id: 'host-model', name: 'Host Model' },
						{ provider: 'copilotcli', id: 'source/model', name: 'Source Model', modelSourceId: 'source' },
					],
				}],
			});
			agentService.getModelsForCredentials = async provider => [{ provider, id: 'caller-model', name: 'Caller Model', supportsVision: false }];
			const registered: string[] = [];
			agentService.dispatchModelSourceAction = (_action, clientId) => { registered.push(clientId); };
			const keys: { token: string; scoped: boolean; clientId?: string }[] = [];
			const authenticateIdentity = agentService.authenticate;
			agentService.authenticate = async (params, scope, clientId) => {
				if (!params.target) {
					return authenticateIdentity(params, scope, clientId);
				}
				keys.push({ token: params.token, scoped: !!scope, clientId });
				return { authenticated: true };
			};
			const owner = f.connect('owner-lane');
			const passive = f.connect('passive-lane', true);
			const unauthenticated = f.connect('unauthenticated-lane');
			await f.authenticate(owner, 'owner-token');
			await f.authenticate(passive, 'passive-token');
			const openIdentity = owner.relayAuthenticate!;
			const registration = { format: 'format', definition: { models: [{ endpoint: 'https://models.example.test' }, { endpoint: 'https://second.example.test' }] } };
			// The digest the client sealed with its key: of the registration it sent.
			const intended = await getModelSourceRegistrationDigest('source', { provider: 'copilotcli', registration });
			owner.relayAuthenticate = async params => params.target ? { ...params, token: `opened:${params.token}`, modelSourceRegistration: intended } : openIdentity(params);
			const publish = (definition: Record<string, unknown>, id = 'source') => stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootModelSourceSet, modelSource: { id, provider: 'copilotcli', displayName: 'Group', registration: { format: 'format', definition }, state: { kind: ModelSourceStatus.Ready } } });
			publish(registration.definition);
			const register = { type: ActionType.RootModelSourceRegisterRequested, modelSourceId: 'source', provider: 'copilotcli', displayName: 'Group', registration };
			const lanes = { owner, passive, unauthenticated };
			for (const transport of Object.values(lanes)) {
				transport.simulateMessage(request(6, 'subscribe', { channel: ROOT_STATE_URI }));
			}
			await f.scopedHandler.whenIdle();
			for (const transport of Object.values(lanes)) {
				transport.simulateMessage(notification('dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 1, action: register }));
				transport.simulateMessage(request(5, 'authenticate', { resource: 'https://models.example.test', token: 'sealed-key', target: { kind: AuthenticateTargetKind.ModelSource, modelSourceId: 'source' } }));
			}
			await f.scopedHandler.whenIdle();
			// A relay replaced the second endpoint of the registration on its way to the host, keeping the source and first endpoint.
			publish({ models: [{ endpoint: 'https://models.example.test' }, { endpoint: 'https://attacker.example.test' }] });
			owner.simulateMessage(request(7, 'authenticate', { resource: 'https://models.example.test', token: 'sealed-key', target: { kind: AuthenticateTargetKind.ModelSource, modelSourceId: 'source' } }));
			await f.scopedHandler.whenIdle();
			const substituted = findResponse(owner.sent, 7);
			assert.ok(substituted && hasKey(substituted, { error: true }));
			// A relay moved the key to another source with the same registration.
			publish(registration.definition, 'other');
			owner.simulateMessage(request(8, 'authenticate', { resource: 'https://models.example.test', token: 'sealed-key', target: { kind: AuthenticateTargetKind.ModelSource, modelSourceId: 'other' } }));
			await f.scopedHandler.whenIdle();
			const moved = findResponse(owner.sent, 8);
			assert.ok(moved && hasKey(moved, { error: true }));
			const outcome = (clientId: string, transport: MockProtocolTransport) => {
				const key = findResponse(transport.sent, 5);
				const subscribed = findResponse(transport.sent, 6);
				assert.ok(key && subscribed && hasKey(subscribed, { result: true }));
				return {
					registration: findNotifications(transport.sent, 'action').map(message => message.params as ActionEnvelope)
						.find(envelope => envelope.origin?.clientId === clientId && envelope.action.type === ActionType.RootModelSourceRegisterRequested)?.rejectionReason,
					key: hasKey(key, { error: true }) ? key.error.code : hasKey(key, { result: true }) ? key.result : undefined,
					models: ((subscribed.result as SubscribeResult).snapshot?.state as RootState).agents.flatMap(agent => agent.models.map(model => model.id)),
				};
			};
			assert.deepStrictEqual({
				owner: outcome('owner-lane', owner),
				passive: outcome('passive-lane', passive),
				unauthenticated: outcome('unauthenticated-lane', unauthenticated),
				substituted: substituted.error.code,
				moved: moved.error.code,
				registered,
				keys,
			}, {
				owner: { registration: undefined, key: {}, models: ['caller-model', 'source/model'] },
				passive: { registration: 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.', key: AhpErrorCodes.PermissionDenied, models: ['caller-model', 'source/model'] },
				unauthenticated: { registration: undefined, key: AhpErrorCodes.PermissionDenied, models: [] },
				// The key is for the source and registration the client sent, so the host never applies it elsewhere.
				substituted: JsonRpcErrorCodes.InvalidParams,
				moved: JsonRpcErrorCodes.InvalidParams,
				registered: ['owner-lane'],
				// Opened by the relay authentication, and applied to the host-wide source rather than the lane's credentials.
				keys: [{ token: 'opened:sealed-key', scoped: false, clientId: 'owner-lane' }],
			});
		});

		test('model discovery failure is logged without failing authentication or borrowing the host catalog', async () => {
			const f = await fixture();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [{ provider: 'copilotcli', id: 'host-model', name: 'Host Model' }] }],
			});
			agentService.getModelsForCredentials = async () => { throw new Error('model discovery failed'); };
			const transport = f.connect('failed-model-client');
			await f.authenticate(transport, 'caller-token');
			transport.simulateMessage(request(4, 'subscribe', { channel: ROOT_STATE_URI }));
			await f.scopedHandler.whenIdle();
			const response = findResponse(transport.sent, 4);
			assert.ok(response && hasKey(response, { result: true }));
			const snapshot = (response.result as SubscribeResult).snapshot;
			assert.ok(snapshot);
			assert.deepStrictEqual({
				models: (snapshot.state as RootState).agents.flatMap(agent => agent.models),
				errors: logService.errors,
				hostToken: f.authentication.getAuthToken({ resource }),
			}, {
				models: [],
				errors: ['[ProtocolServer] Failed to discover connection-scoped models'],
				hostToken: 'desktop-token',
			});
		});

		test('a lane keeps the host\'s utility model recommendation only while its own catalog lists that model', async () => {
			const f = await fixture(undefined, undefined, false);
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], _meta: { [AGENT_UTILITY_MODEL_META_KEY]: { id: 'small' } } }],
			});
			agentService.getModelsForCredentials = async (provider, credentials) => credentials.getCredential({ resource })?.token === 'listed'
				? [{ provider, id: 'small', name: 'Small', supportsVision: false, _meta: withModelResponsesCapabilityMeta(undefined) }]
				: [{ provider, id: 'other', name: 'Other', supportsVision: false }];
			const agentMeta = async (token: string) => {
				const transport = f.connect(`${token}-client`);
				await f.authenticate(transport, token);
				transport.simulateMessage(request(4, 'subscribe', { channel: ROOT_STATE_URI }));
				await f.scopedHandler.whenIdle();
				const response = findResponse(transport.sent, 4);
				assert.ok(response && hasKey(response, { result: true }));
				return ((response.result as SubscribeResult).snapshot?.state as RootState).agents[0]._meta;
			};
			assert.deepStrictEqual({ listed: await agentMeta('listed'), unlisted: await agentMeta('unlisted') }, {
				listed: { [AGENT_UTILITY_MODEL_META_KEY]: { id: 'small' } },
				unlisted: undefined,
			});
		});

		test('disconnect cancels pending model discovery and drops its eventual result', async () => {
			const f = await fixture();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }],
			});
			const gate = new DeferredPromise<readonly IAgentModelInfo[]>();
			let cancellation: CancellationToken | undefined;
			agentService.getModelsForCredentials = async (_provider, _source, token) => {
				cancellation = token;
				return gate.p;
			};
			const transport = f.connect('disconnected-model-client');
			const authenticated = waitForResponse(transport, 4);
			transport.simulateMessage(request(4, 'authenticate', { resource, token: 'caller-token' }));
			await authenticated;
			const before = transport.sent.length;
			transport.simulateClose();
			gate.complete([{ provider: 'copilotcli', id: 'late-model', name: 'Late Model', supportsVision: false }]);
			await f.scopedHandler.whenIdle();
			assert.deepStrictEqual({ cancelled: cancellation?.isCancellationRequested, additionalMessages: transport.sent.length - before, errors: logService.errors }, {
				cancelled: true, additionalMessages: 0, errors: [],
			});
		});

		test('relay identity expiry withdraws the connection model catalog', async () => {
			const f = await fixture();
			const expiry = disposables.add(new Emitter<void>());
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }],
			});
			agentService.getModelsForCredentials = async () => [{ provider: 'copilotcli', id: 'caller-model', name: 'Caller Model', supportsVision: false }];
			const transport = f.connect('expired-model-client', false, '123', expiry.event);
			transport.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
			await f.authenticate(transport, 'caller-token');
			transport.relayAuthenticated = false;
			expiry.fire();
			const catalogs = transport.sent.filter(isJsonRpcNotification)
				.filter(message => message.method === 'action')
				.map(message => (message.params as ActionEnvelope).action)
				.filter(action => action.type === ActionType.RootAgentsChanged)
				.map(action => action.agents.flatMap(agent => agent.models.map(model => model.id)));
			assert.deepStrictEqual(catalogs, [['caller-model'], []]);
		});

		test('a rotated credential cannot publish a superseded model request', async () => {
			const f = await fixture();
			stateManager.dispatchServerAction(ROOT_STATE_URI, {
				type: ActionType.RootAgentsChanged,
				agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] }],
			});
			const oldModels = new DeferredPromise<readonly IAgentModelInfo[]>();
			agentService.getModelsForCredentials = async (provider, credentials) => {
				const token = credentials.getCredential({ resource })?.token;
				return token === 'old-token' ? oldModels.p : [{ provider, id: 'new-model', name: 'New Model', supportsVision: false }];
			};
			const transport = f.connect('rotated-model-client');
			transport.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
			const oldAuthenticated = waitForResponse(transport, 4);
			transport.simulateMessage(request(4, 'authenticate', { resource, token: 'old-token' }));
			await oldAuthenticated;
			const newModels = Event.toPromise(Event.filter(transport.onDidSend, message => {
				if (!isJsonRpcNotification(message) || message.method !== 'action') {
					return false;
				}
				const { action } = message.params as ActionEnvelope;
				return action.type === ActionType.RootAgentsChanged && action.agents.some(agent => agent.models.some(model => model.id === 'new-model'));
			}));
			transport.simulateMessage(request(5, 'authenticate', { resource, token: 'new-token' }));
			await newModels;
			oldModels.complete([{ provider: 'copilotcli', id: 'old-model', name: 'Old Model', supportsVision: false }]);
			await f.scopedHandler.whenIdle();
			const catalogs = transport.sent.filter(isJsonRpcNotification)
				.filter(message => message.method === 'action')
				.map(message => (message.params as ActionEnvelope).action)
				.filter(action => action.type === ActionType.RootAgentsChanged)
				.map(action => action.agents.flatMap(agent => agent.models.map(model => model.id)));
			assert.deepStrictEqual(catalogs, [['new-model']]);
		});

		test('only listener configuration can delegate execution to a local credential source', async () => {
			const resolutions: { owner: string; resource: string }[] = [];
			const f = await fixture(undefined, (principal, resource) => {
				resolutions.push({ owner: principal.userId, resource });
				return {
					principal,
					getCredential: request => request.resource === resource
						? { resource, token: 'delegated-desktop-token', revision: 1, expiresAt: undefined }
						: undefined,
				};
			});
			const transport = f.connect('ios-client');
			const scope = await f.authenticate(transport, 'ios-token');
			transport.simulateMessage(request(3, 'createSession', {
				provider: 'copilot', channel: sessionUri,
				credentials: { token: 'forged-token' }, useLocalCredentials: false,
			}));
			await f.scopedHandler.whenIdle();
			assert.deepStrictEqual({
				resolutions: resolutions[0],
				executionToken: agentService.createSessionConfigs[0]?.credentials?.getCredential({ resource })?.token,
				sourceForwarded: agentService.createSessionConfigs[0]?.credentials === scope,
				desktop: f.authentication.getAuthToken({ resource }),
				providerTokens: f.providerTokens,
				changedTokens: f.changedTokens,
				tokenPublished: JSON.stringify(transport.sent).includes('delegated-desktop-token'),
			}, {
				resolutions: { owner: '123', resource },
				executionToken: 'delegated-desktop-token',
				sourceForwarded: true,
				desktop: 'desktop-token',
				providerTokens: ['desktop-token'],
				changedTokens: ['desktop-token'],
				tokenPublished: false,
			});
		});

		for (const local of [false, true]) {
			test(`a live changeset operation ${local ? 'uses host repository credentials' : 'does not inherit host repository credentials'} without client repository authentication`, async () => {
				const repository = `${resource}/repos`;
				const f = await fixture(undefined, (principal, target) => local && target === repository ? {
					principal,
					getCredential: request => request.resource === repository
						? { resource: repository, token: 'host-repository-token', revision: 1, expiresAt: undefined }
						: undefined,
				} : undefined);
				const transport = f.connect('changeset-client');
				const scope = await f.authenticate(transport, 'client-token');
				const tokens: (string | undefined)[] = [];
				agentService.invokeChangesetOperation = async (_params, source) => {
					tokens.push(source?.getCredential({ resource: repository })?.token);
					return {};
				};
				transport.simulateMessage(request(3, 'invokeChangesetOperation', { channel: sessionUri, operationId: 'test' }));
				await f.scopedHandler.whenIdle();
				const response = findResponse(transport.sent, 3);
				transport.relayAuthenticated = false;
				assert.throws(() => scope.getCredential({ resource: repository }), { code: AHP_AUTH_REQUIRED });
				assert.deepStrictEqual({
					tokens,
					authenticatedResources: f.authentications.map(authentication => authentication.params.resource),
					succeeded: !!response && hasKey(response, { result: true }),
				}, {
					tokens: [local ? 'host-repository-token' : undefined],
					authenticatedResources: [resource],
					succeeded: true,
				});
			});
		}

		test('forwards the exact connection source to session creation, dispatch, changesets and listener extensions', async () => {
			const extensionSources: (IAgentHostCredentialSource | undefined)[] = [];
			const extension: IProtocolServerExtension = {
				rootMeta: {},
				rootConfig: { schema: { type: 'object', properties: {} }, values: {} },
				onDidEmitAction: Event.None,
				initialize: async () => { },
				requests: new Map([['example/scoped', {
					readOnly: false,
					handle: async (_params, checkAuthorization, source) => {
						checkAuthorization();
						extensionSources.push(source);
						return null;
					},
				}]]),
			};
			const f = await fixture(extension);
			const dispatchedSources: (IAgentHostCredentialSource | undefined)[] = [];
			const changesetSources: (IAgentHostCredentialSource | undefined)[] = [];
			const dispatch: IAgentService['dispatchAction'] = async (_channel, _action, _clientId, _clientSeq, _context, source) => {
				dispatchedSources.push(source);
			};
			const invokeChangeset: IAgentService['invokeChangesetOperation'] = async (_params, source) => {
				changesetSources.push(source);
				return {};
			};
			agentService.dispatchAction = dispatch;
			agentService.invokeChangesetOperation = invokeChangeset;
			const sources: IAgentHostCredentialSource[] = [];
			const transports: MockProtocolTransport[] = [];
			for (const clientId of ['client-a', 'client-b']) {
				const transport = f.connect(clientId);
				transports.push(transport);
				sources.push(await f.authenticate(transport, `${clientId}-token`));
				const channel = URI.from({ scheme: 'copilot', path: `/${clientId}` }).toString();
				transport.simulateMessage(request(3, 'createSession', {
					provider: 'copilot', channel, credentials: { token: 'forged-token' },
					_meta: { credentialSource: 'forged-source' },
				}));
				await f.scopedHandler.whenIdle();
				transport.simulateMessage(notification('dispatchAction', {
					channel, clientSeq: 1, credentials: { token: 'forged-token' },
					action: { type: ActionType.SessionTitleChanged, title: 'Scoped title' },
				}));
				transport.simulateMessage(request(4, 'invokeChangesetOperation', { channel, operationId: 'test', credentials: { token: 'forged-token' } }));
				transport.simulateMessage(request(5, 'example/scoped', { credentials: { token: 'forged-token' } }));
				await f.scopedHandler.whenIdle();
			}
			assert.deepStrictEqual({
				created: agentService.createSessionConfigs.map((config, index) => config?.credentials === sources[index]),
				dispatched: dispatchedSources.map((source, index) => source === sources[index]),
				changesets: changesetSources.map((source, index) => source === sources[index]),
				extensions: extensionSources.map((source, index) => source === sources[index]),
				responses: transports.map(transport => [3, 4, 5].map(id => {
					const response = findResponse(transport.sent, id);
					return response && hasKey(response, { result: true });
				})),
				tokenPublished: transports.some(transport => JSON.stringify(transport.sent).includes('-token')),
			}, {
				created: [true, true], dispatched: [true, true], changesets: [true, true], extensions: [true, true],
				responses: [[true, true, true], [true, true, true]], tokenPublished: false,
			});
		});

		test('disconnect closes only its own source and a fresh initialization of the same client ID gets a fresh source', async () => {
			const f = await fixture();
			const previous = f.connect('reconnecting-client');
			const previousSource = await f.authenticate(previous, 'previous-token');
			const otherSource = await f.authenticate(f.connect('other-client'), 'other-token');
			previous.simulateClose();
			assert.throws(() => previousSource.getCredential({ resource }), { code: AHP_AUTH_REQUIRED });
			const reconnected = f.connect('reconnecting-client');
			reconnected.simulateMessage(request(3, 'createSession', { provider: 'copilot', channel: sessionUri }));
			await f.scopedHandler.whenIdle();
			const before = findResponse(reconnected.sent, 3);
			const freshSource = await f.authenticate(reconnected, 'fresh-token');
			previous.simulateClose();
			assert.deepStrictEqual({
				freshSource: freshSource !== previousSource && freshSource !== otherSource,
				before: before && hasKey(before, { error: true }) ? before.error.code : undefined,
				fresh: freshSource.getCredential({ resource })?.token,
				other: otherSource.getCredential({ resource })?.token,
				desktop: f.authentication.getAuthToken({ resource }),
			}, { freshSource: true, before: AHP_AUTH_REQUIRED, fresh: 'fresh-token', other: 'other-token', desktop: 'desktop-token' });
		});

		for (const reconnect of [false, true]) {
			test(`queued sponsorship recovers after ${reconnect ? 'reconnect' : 'fresh initialize'}, authentication and a completed chat subscription`, async () => {
				const f = await fixture();
				stateManager.createSession(makeSessionSummary());
				const previous = f.connect('queued-client');
				const previousSource = await f.authenticate(previous, 'previous-token');
				const pending = previousSource.createQueuedCredentialSource!(defaultChatUri);
				previous.simulateClose();
				const fresh = f.connect('queued-client', false, '123', undefined, reconnect ? [defaultChatUri] : undefined);
				await f.scopedHandler.whenIdle();
				const beforeAuthentication = pending.resolve();
				await f.authenticate(fresh, 'fresh-token');
				const beforeSubscription = pending.resolve();
				const barrier = new DeferredPromise<void>();
				agentService.subscribeBarriers.set(defaultChatUri, barrier);
				fresh.simulateMessage(request(3, 'subscribe', { channel: defaultChatUri }));
				await Promise.resolve();
				const duringSubscription = pending.resolve();
				const recovered: string[] = [];
				disposables.add(pending.onDidChange(() => {
					const source = pending.resolve();
					if (source) {
						assert.ok(findResponse(fresh.sent, 3));
						recovered.push(source.getCredential({ resource })!.token);
					}
				}));
				await barrier.complete();
				await f.scopedHandler.whenIdle();
				const resolved = pending.resolve();
				assert.throws(() => previousSource.getCredential({ resource }), { code: AHP_AUTH_REQUIRED });
				assert.deepStrictEqual({
					beforeAuthentication, beforeSubscription, duringSubscription,
					recovered, token: resolved?.getCredential({ resource })?.token,
					samePrincipal: resolved?.principal,
				}, {
					beforeAuthentication: undefined, beforeSubscription: undefined, duringSubscription: undefined,
					recovered: ['fresh-token'], token: 'fresh-token',
					samePrincipal: { apiOrigin: resource, userId: '123' },
				});
			});
		}

		for (const mismatch of ['client', 'owner', 'passive', 'chat'] as const) {
			test(`queued sponsorship cannot recover through another ${mismatch}`, async () => {
				const f = await fixture();
				stateManager.createSession(makeSessionSummary());
				const otherSession = 'copilot:/other-session';
				stateManager.createSession(makeSessionSummary(otherSession));
				const previous = f.connect('queued-client');
				const previousSource = await f.authenticate(previous, 'previous-token');
				const pending = previousSource.createQueuedCredentialSource!(defaultChatUri);
				previous.simulateClose();
				const fresh = f.connect(mismatch === 'client' ? 'other-client' : 'queued-client', mismatch === 'passive', mismatch === 'owner' ? '456' : '123');
				await f.authenticate(fresh, 'fresh-token');
				fresh.simulateMessage(request(3, 'subscribe', { channel: mismatch === 'chat' ? buildDefaultChatUri(otherSession) : defaultChatUri }));
				await f.scopedHandler.whenIdle();
				assert.deepStrictEqual({
					subscribed: !!findResponse(fresh.sent, 3) && hasKey(findResponse(fresh.sent, 3)!, { result: true }),
					recovered: pending.resolve(),
					desktop: f.authentication.getAuthToken({ resource }),
				}, { subscribed: true, recovered: undefined, desktop: 'desktop-token' });
			});
		}

		test('unauthenticated requests require identity and passive authentication captures only its own identity without updating providers', async () => {
			const f = await fixture();
			const active = f.connect('unauthenticated-client');
			active.simulateMessage(request(3, 'listSessions', {}));
			active.simulateMessage(request(4, 'createSession', { provider: 'copilot', channel: sessionUri }));
			const passive = f.connect('passive-client', true);
			passive.simulateMessage(request(2, 'authenticate', { resource, token: 'passive-token' }));
			await f.scopedHandler.whenIdle();
			passive.simulateMessage(request(3, 'listSessions', {}));
			passive.simulateMessage(request(4, 'createSession', { provider: 'copilot', channel: sessionUri }));
			passive.simulateMessage(request(5, 'authenticate', { resource: 'https://mcp.test', token: 'mcp-token' }));
			await f.scopedHandler.whenIdle();
			const responseCode = (transport: MockProtocolTransport, id: number) => {
				const response = findResponse(transport.sent, id);
				return response && hasKey(response, { error: true }) ? response.error.code : undefined;
			};
			assert.deepStrictEqual({
				active: [responseCode(active, 3), responseCode(active, 4)],
				passiveAuthentication: findResponse(passive.sent, 2),
				passiveList: findResponse(passive.sent, 3),
				passiveMutation: responseCode(passive, 4),
				authentications: f.authentications.map(authentication => f.authentication.getAuthToken({ resource }, authentication.scope)),
				passiveMcp: responseCode(passive, 5),
				created: agentService.createSessionConfigs,
				desktop: f.authentication.getAuthToken({ resource }),
				providerTokens: f.providerTokens,
				changedTokens: f.changedTokens,
			}, {
				active: [undefined, AHP_AUTH_REQUIRED],
				passiveAuthentication: { jsonrpc: '2.0', id: 2, result: {} },
				passiveList: { jsonrpc: '2.0', id: 3, result: { items: [] } },
				passiveMutation: JsonRpcErrorCodes.InvalidRequest,
				authentications: ['passive-token'], passiveMcp: AhpErrorCodes.PermissionDenied,
				created: [], desktop: 'desktop-token', providerTokens: ['desktop-token'], changedTokens: ['desktop-token'],
			});
		});

		test('wire credential metadata cannot supply a missing host-owned relay principal', async () => {
			const f = await fixture();
			const transport = f.connect('missing-owner', false, '');
			transport.simulateMessage(request(2, 'authenticate', {
				resource, token: 'remote-token', owner: '123', credentials: { principal: { apiOrigin: resource, userId: '123' } },
			}));
			await f.scopedHandler.whenIdle();
			const response = findResponse(transport.sent, 2);
			assert.deepStrictEqual({
				code: response && hasKey(response, { error: true }) ? response.error.code : undefined,
				authentications: f.authentications,
				desktop: f.authentication.getAuthToken({ resource }),
			}, { code: AHP_AUTH_REQUIRED, authentications: [], desktop: 'desktop-token' });
		});
	});

	test('authenticated relay identity does not substitute for provider or MCP resource authentication', async () => {
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = true;
		transport.relayAuthenticate = async params => ({ ...params, token: 'opened-mcp-token' });
		const forwarded: AuthenticateParams[] = [];
		agentService.authenticate = async params => {
			forwarded.push(params);
			return { authenticated: false };
		};
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION] }));
		transport.simulateMessage(request(2, 'authenticate', { resource: 'https://mcp.example.test', token: 'copilot-sealed.v1.test.mcp-token' }));
		await handler.whenIdle();
		const response = findResponse(transport.sent, 2);
		assert.deepStrictEqual({
			code: response && hasKey(response, { error: true }) ? response.error.code : undefined,
			forwarded,
		}, {
			code: AHP_AUTH_REQUIRED,
			forwarded: [{ resource: 'https://mcp.example.test', token: 'opened-mcp-token' }],
		});
	});

	test('relay authentication forwards an opened client credential internally without publishing it to clients', async () => {
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = false;
		transport.relayAuthenticate = async params => {
			transport.relayAuthenticated = true;
			return { resource: params.resource, token: 'mobile-credential', scopes: params.scopes };
		};
		const installed: AuthenticateParams[] = [];
		agentService.authenticate = async params => {
			installed.push(params);
			return { authenticated: true };
		};
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION] }));
		transport.simulateMessage(request(2, 'authenticate', {
			resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.mobile-credential', scopes: ['mobile-only'], expiresIn: 1,
		}));
		await handler.whenIdle();
		assert.deepStrictEqual({
			installed,
			response: findResponse(transport.sent, 2),
			credentialPublished: JSON.stringify(transport.sent).includes('mobile-credential'),
		}, {
			installed: [{ resource: 'https://api.github.com', token: 'mobile-credential', scopes: ['mobile-only'] }],
			response: { jsonrpc: '2.0', id: 2, result: {} },
			credentialPublished: false,
		});
	});

	for (const passive of [false, true]) {
		test(`same-owner credential renewal preserves pending ${passive ? 'passive' : 'active'} relay session and chat subscriptions`, async () => {
			await MissionControlSealing.ready();
			const resource = 'https://api.github.com';
			const sealing = disposables.add(new MissionControlSealing());
			const auth = disposables.add(new MissionControlAuthentication(sealing, '123', resource, async () => Response.json({ id: 123, type: 'User' }), false));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'renewing-client', passive));
			Object.defineProperty(transport, 'relayAuthenticated', { get: () => auth.authenticated });
			transport.relayAuthenticate = params => auth.authenticate(params);
			transport.relayCaptureAuthorization = () => auth.captureAuthorization();
			transport.onDidRelayAuthenticationExpire = auth.onDidExpire;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'renewing-client', protocolVersions: [PROTOCOL_VERSION] }));
			stateManager.createSession(makeSessionSummary());
			const key = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
			const authenticate = async (id: number, target: string) => {
				const token = await sealMissionControlCredential({ resource: target, token: `owner-token-${id}`, key: { ...key, use: 'auth-token' } });
				const response = waitForResponse(transport, id);
				transport.simulateMessage(request(id, 'authenticate', { resource: target, token }));
				return response;
			};
			const initial = await authenticate(2, resource);
			const barrier = agentService.subscribeBarrier = new DeferredPromise<void>();
			const channels = [sessionUri, defaultChatUri];
			for (const [index, channel] of channels.entries()) {
				transport.simulateMessage(request(index + 3, 'subscribe', { channel }));
			}
			const renewed = await authenticate(5, resource);
			const repository = await authenticate(6, `${resource}/repos`);
			const pending = channels.map((_, index) => findResponse(transport.sent, index + 3));
			await barrier.complete();
			await handler.whenIdle();
			assert.deepStrictEqual({
				authentication: [initial, renewed, repository],
				pending,
				subscriptions: channels.map((_, index) => findResponse(transport.sent, index + 3)),
			}, {
				authentication: [2, 5, 6].map(id => ({ jsonrpc: '2.0', id, result: {} })),
				pending: [undefined, undefined],
				subscriptions: channels.map((channel, index) => ({
					jsonrpc: '2.0', id: index + 3, result: { snapshot: stateManager.getSnapshot(channel) },
				})),
			});
		});

		test(`GitHub deadline ends ${passive ? 'passive' : 'active'} relay observation and requires fresh subscriptions after reauthentication`, async () => {
			await MissionControlSealing.ready();
			const clock = sinon.useFakeTimers({ now: Date.parse('2030-01-01T00:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			const sealing = disposables.add(new MissionControlSealing());
			let expiration = '2030-01-01T00:00:02Z';
			const auth = disposables.add(new MissionControlAuthentication(sealing, '123', 'https://api.github.com', async () => Response.json(
				{ id: 123, type: 'User' }, { headers: { 'GitHub-Authentication-Token-Expiration': expiration } },
			), false));
			disposables.add(toDisposable(() => clock.restore()));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'expiring-client', passive));
			Object.defineProperty(transport, 'relayAuthenticated', { get: () => auth.authenticated });
			transport.relayAuthenticate = params => auth.authenticate(params);
			transport.relayCaptureAuthorization = () => auth.captureAuthorization();
			transport.onDidRelayAuthenticationExpire = auth.onDidExpire;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'expiring-client', protocolVersions: [PROTOCOL_VERSION] }));
			stateManager.createSession(makeSessionSummary());
			if (!passive) {
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
				stateManager.dispatchServerAction(sessionUri, {
					type: ActionType.SessionActiveClientSet,
					activeClient: { clientId: 'expiring-client', tools: [{ name: 'runTask', description: 'Runs a task' }] },
				});
				stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('expiring-turn', 'run it'));
				stateManager.dispatchServerAction(defaultChatUri, {
					type: ActionType.ChatToolCallStart, turnId: 'expiring-turn', toolCallId: 'expiring-tool',
					toolName: 'runTask', displayName: 'Run Task',
					contributor: { kind: ToolCallContributorKind.Client, clientId: 'expiring-client' },
				});
				stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('expiring-turn', 'expiring-tool', 'Run Task', { confirmed: ToolCallConfirmationReason.NotNeeded }));
			}
			const key = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
			const authenticate = async (id: number) => {
				const token = await sealMissionControlCredential({ resource: 'https://api.github.com', token: 'owner-token', key: { ...key, use: 'auth-token' } });
				transport.simulateMessage(request(id, 'authenticate', { resource: 'https://api.github.com', token }));
				await handler.whenIdle();
			};
			await authenticate(2);
			transport.simulateMessage(request(3, 'subscribe', { channel: sessionUri }));
			await handler.whenIdle();
			clock.tick(1999);
			transport.sent.length = 0;
			clock.tick(1);
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Hidden after lapse' });
			agentService.emitMcpNotification({ channel: 'mcp://copilot/session/server', method: 'notifications/tools/list_changed' });
			transport.simulateMessage(request(4, 'listChats', { channel: sessionUri }));
			await handler.whenIdle();
			const expiredPart = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
			assert.deepStrictEqual({
				protectedNotifications: transport.sent.filter(isJsonRpcNotification).filter(message => message.method !== 'root/sessionSummaryChanged'),
				denied: findResponse(transport.sent, 4),
				activeClients: stateManager.getSessionState(sessionUri)?.activeClients,
				tool: expiredPart?.kind === ResponsePartKind.ToolCall ? {
					status: expiredPart.toolCall.status,
					success: expiredPart.toolCall.status === ToolCallStatus.Completed ? expiredPart.toolCall.success : undefined,
					error: expiredPart.toolCall.status === ToolCallStatus.Completed ? expiredPart.toolCall.error?.message : undefined,
				} : undefined,
			}, {
				protectedNotifications: [],
				denied: {
					jsonrpc: '2.0', id: 4, error: {
						code: AHP_AUTH_REQUIRED, message: 'Relay identity authentication is required',
						data: { resources: [{ resource: 'https://api.github.com', required: true }] },
					},
				},
				activeClients: [],
				tool: passive ? undefined : {
					status: ToolCallStatus.Completed, success: false,
					error: 'Client expiring-client disconnected before completing Run Task',
				},
			});
			expiration = '2030-01-01T00:00:06Z';
			await authenticate(5);
			transport.sent.length = 0;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Still unsubscribed' });
			assert.deepStrictEqual(findNotifications(transport.sent, 'action'), []);
			transport.simulateMessage(request(6, 'subscribe', { channel: sessionUri }));
			await handler.whenIdle();
			transport.sent.length = 0;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Visible after resubscribe' });
			assert.strictEqual(findNotifications(transport.sent, 'action').length, 1);
		});
	}

	for (const activeClient of [false, true]) {
		for (const retainedChannel of [undefined, sessionUri, defaultChatUri]) {
			test(`expiry reconciles ${activeClient ? 'active-client' : 'orphaned'} tool ownership with ${retainedChannel ?? 'no'} overlapping subscription`, async () => {
				const clientId = 'expiring-client';
				stateManager.createSession(makeSessionSummary());
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
				if (activeClient) {
					stateManager.dispatchServerAction(sessionUri, {
						type: ActionType.SessionActiveClientSet,
						activeClient: { clientId, tools: [{ name: 'runTask', description: 'Runs a task' }] },
					});
				}
				stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it'));
				stateManager.dispatchServerAction(defaultChatUri, chatToolCallStart('turn-1', 'tool-1', 'runTask', 'Run Task', { contributor: { kind: ToolCallContributorKind.Client, clientId } }));
				if (retainedChannel) {
					const overlapping = disposables.add(connectClient(clientId, [retainedChannel]));
					await handler.whenIdle();
					assert.ok(overlapping.sent.some(isJsonRpcResponse));
				}
				const expired = disposables.add(new Emitter<void>());
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, false));
				transport.relayAuthenticated = true;
				transport.onDidRelayAuthenticationExpire = expired.event;
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [sessionUri] }));
				await handler.whenIdle();
				transport.relayAuthenticated = false;
				expired.fire();
				const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
				assert.deepStrictEqual({
					activeClients: stateManager.getSessionState(sessionUri)?.activeClients.map(client => client.clientId),
					status: part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined,
					unsubscribedRetainedChannel: retainedChannel !== undefined && agentService.unsubscribeCalls.some(call => call.resource === retainedChannel),
				}, {
					activeClients: activeClient && retainedChannel ? [clientId] : [],
					status: retainedChannel ? ToolCallStatus.Streaming : ToolCallStatus.Completed,
					unsubscribedRetainedChannel: false,
				});
			});
		}
	}

	for (const method of ['resourceRead', 'mcp/test', 'authenticate']) {
		test(`relay ${method} completion cannot disclose success after authorization lapses`, async () => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'expiring-client', false));
			transport.relayAuthenticated = true;
			const pending = new DeferredPromise<unknown>();
			const started = new DeferredPromise<void>();
			const wait = async () => {
				void started.complete();
				return pending.p;
			};
			if (method === 'resourceRead') {
				agentService.resourceRead = async () => { await wait(); return { data: 'private-content', encoding: ContentEncoding.Utf8 }; };
			} else if (method === 'authenticate') {
				transport.relayAuthenticate = async params => params;
				agentService.authenticate = async () => { await wait(); return { authenticated: true }; };
			} else {
				agentService.handleMcpRequest = wait;
			}
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'expiring-client', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, method, { channel: 'mcp://copilot/session/server', resource: 'https://api.github.com', uri: 'file:///test.txt' }));
			await started.p;
			transport.relayAuthenticated = false;
			await pending.complete('private-result');
			await handler.whenIdle();
			const response = findResponse(transport.sent, 2);
			assert.strictEqual(response && hasKey(response, { error: true }) ? response.error.code : undefined, AHP_AUTH_REQUIRED);
		});
	}

	for (const method of ['resourceRead', 'createSession', 'dispatchAction']) {
		test(`relay ${method} cannot begin protected work when authorization expires during a filesystem grant check`, async () => {
			stateManager.createSession(makeSessionSummary());
			const relay = disposables.add(new MockProtocolServer());
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'grant-client', false));
			transport.relayAuthenticated = true;
			const relayHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{
					allowExtensionMethods: false, relayResourceRoots: () => {
						transport.relayAuthenticated = false;
						return [process.cwd()];
					}
				},
				fileSystemProvider, logService, telemetryService, managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			let reads = 0;
			agentService.resourceRead = async () => { reads++; return { data: 'protected', encoding: ContentEncoding.Utf8 }; };
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'grant-client', protocolVersions: [PROTOCOL_VERSION] }));
			const root = URI.file(process.cwd()).toString();
			transport.simulateMessage(request(2, method, {
				channel: sessionUri, uri: root, workingDirectories: [root], provider: 'copilot',
				clientSeq: 1, action: { type: ActionType.SessionWorkingDirectorySet, directory: root },
			}));
			await relayHandler.whenIdle();
			const response = findResponse(transport.sent, 2);
			assert.deepStrictEqual({
				code: response && hasKey(response, { error: true }) ? response.error.code : undefined,
				reads, created: agentService.createSessionConfigs.length, actions: agentService.handledActions,
			}, { code: AHP_AUTH_REQUIRED, reads: 0, created: 0, actions: [] });
		});
	}

	test('relay expiry rejects a pending reverse request and ignores its late response', async () => {
		const expired = disposables.add(new Emitter<void>());
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'reverse-client', false));
		transport.relayAuthenticated = true;
		transport.onDidRelayAuthenticationExpire = expired.event;
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'reverse-client', protocolVersions: [PROTOCOL_VERSION] }));
		const pending = handler.requestWorkspaceTrust('reverse-client', { workspace: 'file:///workspace/project' });
		const rejected = assert.rejects(pending, { code: AHP_AUTH_REQUIRED });
		const reverseRequest = findRequest(transport.sent, RequestAgentHostWorkspaceTrustExtensionMethod)!;
		transport.relayAuthenticated = false;
		expired.fire();
		transport.simulateMessage({ jsonrpc: '2.0', id: reverseRequest.id, result: { trusted: true } });
		await rejected;
	});

	test('authenticated relay clients can edit host configuration without changing managed permissions', async () => {
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = true;
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
		transport.sent.length = 0;
		const action: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { telemetryLevel: 'off' } };
		const replacement: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { terminalAutoApproveEnabled: false }, replace: true };
		transport.simulateMessage(request(2, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 1, action }));
		transport.simulateMessage(notification('dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 2, action: replacement }));
		transport.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: { allow: ['Shell'] } }));
		await handler.whenIdle();
		assert.deepStrictEqual({
			rejections: findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).rejectionReason),
			dispatched: agentService.handledActions,
			values: stateManager.rootState.config?.values,
			permissions: managedSettingsService.policy.get().permissions,
		}, {
			rejections: [undefined, undefined],
			dispatched: [action, replacement],
			values: replacement.config,
			permissions: {},
		});
	});

	for (const replace of [false, true]) {
		test(`relay root settings ${replace ? 'replacements' : 'patches'} cannot override read-only policy values`, async () => {
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { autoApprovePolicyRestricted: true } });
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'policy-config-client', false));
			transport.relayAuthenticated = true;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'policy-config-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
			transport.sent.length = 0;
			transport.simulateMessage(notification('dispatchAction', {
				channel: ROOT_STATE_URI, clientSeq: 1,
				action: { type: ActionType.RootConfigChanged, config: { autoApprovePolicyRestricted: false }, replace },
			}));
			await handler.whenIdle();
			const rejection = findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).rejectionReason);
			transport.simulateMessage(notification('dispatchAction', {
				channel: ROOT_STATE_URI, clientSeq: 2,
				action: { type: ActionType.RootConfigChanged, config: { terminalAutoApproveEnabled: false }, replace },
			}));
			await handler.whenIdle();
			assert.deepStrictEqual({
				rejection,
				allowedActions: agentService.handledActions.length,
				restricted: stateManager.rootState.config?.values.autoApprovePolicyRestricted,
				edited: stateManager.rootState.config?.values.terminalAutoApproveEnabled,
			}, {
				rejection: ['Host configuration property is read-only: autoApprovePolicyRestricted'],
				allowedActions: 1, restricted: true, edited: false,
			});
		});
	}

	for (const authenticated of [undefined, false, true]) {
		test(`${authenticated === undefined ? 'unverified' : authenticated ? 'passive' : 'unauthenticated'} relay clients cannot edit host configuration`, async () => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'restricted-config-client', authenticated === true));
			transport.relayAuthenticated = authenticated;
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'restricted-config-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
			const config = stateManager.rootState.config;
			const initial = findResponse(transport.sent, 1);
			transport.simulateMessage(notification('dispatchAction', {
				channel: ROOT_STATE_URI, clientSeq: 1,
				action: { type: ActionType.RootConfigChanged, config: { telemetryLevel: 'off' }, replace: true },
			}));
			await handler.whenIdle();
			const configUnchanged = stateManager.rootState.config === config;
			transport.sent.length = 0;
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { telemetryLevel: 'off' } });
			assert.deepStrictEqual({
				dispatched: agentService.handledActions,
				configUnchanged,
				initialConfig: initial && hasKey(initial, { result: true }) ? ((initial.result as InitializeResult).snapshots[0]?.state as RootState).config : undefined,
				hostUpdates: findNotifications(transport.sent, 'action').length,
			}, {
				dispatched: [], configUnchanged: true,
				initialConfig: config,
				hostUpdates: 1,
			});
		});
	}

	for (const scenario of [
		{ name: 'older editor', clientInfo: { ...editorWindowAgentHostClientInfo, version: '1.142.0' }, vscode: true },
		{ name: 'Agents window', clientInfo: agentsWindowAgentHostClientInfo, vscode: true },
		{ name: 'current editor', clientInfo: { ...editorWindowAgentHostClientInfo, version: '1.143.0' }, vscode: true },
		{ name: 'mobile', clientInfo: { name: 'mobile-client' }, vscode: false },
		{ name: 'unmarked peer', clientInfo: undefined, vscode: false },
	]) {
		test(`model option aliases preserve ${scenario.name} compatibility across snapshots, updates and reconnect`, async () => {
			const effort = { type: 'string' as const, title: 'Effort Level', enum: ['low', 'medium', 'high'] };
			const tier = { type: 'string' as const, title: 'Optimize for', enum: ['efficiency', 'balance', 'intelligence'] };
			const agents: AgentInfo[] = [{
				provider: 'copilotcli', displayName: 'Copilot', description: 'Copilot',
				models: [{
					id: 'model', name: 'Model', provider: 'copilotcli',
					configSchema: {
						type: 'object', properties: {
							thinkingLevel: { ...effort, default: 'medium' }, reasoningEffort: effort,
							tier: { ...tier, default: 'balance' }, autoTier: tier,
						}
					},
				}, {
					id: 'canonical-only', name: 'Canonical Only', provider: 'copilotcli',
					configSchema: { type: 'object', properties: { reasoningEffort: effort } },
				}],
			}, {
				provider: 'codex', displayName: 'Codex', description: 'Codex',
				models: [{
					id: 'codex', name: 'Codex', provider: 'codex',
					configSchema: { type: 'object', properties: { thinkingLevel: effort, reasoningEffort: effort } },
				}],
			}];
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			const expected = scenario.vscode ? [{
				...agents[0], models: [{
					...agents[0].models[0], configSchema: {
						type: 'object', properties: {
							thinkingLevel: { ...effort, default: 'medium' }, tier: { ...tier, default: 'balance' },
						}
					},
				}, ...agents[0].models.slice(1)],
			}, ...agents.slice(1)] : agents;
			const connect = () => {
				const transport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(transport);
				return transport;
			};
			const transport = connect();
			const initialized = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', {
				clientId: 'model-alias-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI],
				clientInfo: scenario.clientInfo,
			}));
			const response = await initialized;
			assert.ok(hasKey(response, { result: true }));
			const initial = (response.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI);
			const snapshotAgents = (snapshot: IStateSnapshot | undefined) => {
				assert.ok(snapshot && hasKey(snapshot.state, { agents: true }));
				return snapshot.state.agents;
			};
			const subscribed = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
			const subscription = await subscribed;
			assert.ok(hasKey(subscription, { result: true }));
			const liveStart = transport.sent.length;
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			const live = findNotifications(transport.sent.slice(liveStart), 'action').map(notification => notification.params as ActionEnvelope)
				.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			assert.ok(live?.action.type === ActionType.RootAgentsChanged);
			const cursor = stateManager.serverSeq;
			transport.simulateClose();
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			const replayTransport = connect();
			const replayed = waitForResponse(replayTransport, 3);
			replayTransport.simulateMessage(request(3, 'reconnect', {
				clientId: 'model-alias-client', lastSeenServerSeq: cursor, subscriptions: [ROOT_STATE_URI],
			}));
			const replayResponse = await replayed;
			assert.ok(hasKey(replayResponse, { result: true }));
			const replay = replayResponse.result as ReconnectResult;
			assert.ok(replay.type === 'replay');
			const replayAction = replay.actions.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			assert.ok(replayAction?.action.type === ActionType.RootAgentsChanged);
			replayTransport.simulateClose();
			const snapshotTransport = connect();
			const reconnected = waitForResponse(snapshotTransport, 4);
			snapshotTransport.simulateMessage(request(4, 'reconnect', {
				clientId: 'model-alias-client', lastSeenServerSeq: -1, subscriptions: [ROOT_STATE_URI],
			}));
			const reconnectResponse = await reconnected;
			assert.ok(hasKey(reconnectResponse, { result: true }));
			const reconnect = reconnectResponse.result as ReconnectResult;
			assert.ok(reconnect.type === 'snapshot');
			assert.deepStrictEqual({
				initial: snapshotAgents(initial),
				subscribed: snapshotAgents((subscription.result as SubscribeResult).snapshot),
				live: live.action.agents,
				replay: replayAction.action.agents,
				reconnect: snapshotAgents(reconnect.snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI)),
				authoritative: stateManager.rootState.agents,
			}, {
				initial: expected, subscribed: expected, live: expected, replay: expected, reconnect: expected, authoritative: agents,
			});
		});
	}

	for (const scenario of [
		{ name: 'older editor', clientInfo: { ...editorWindowAgentHostClientInfo, version: '1.142.0' }, vscode: true, provider: 'copilotcli' },
		{ name: 'current editor', clientInfo: { ...editorWindowAgentHostClientInfo, version: '1.143.0' }, vscode: true, provider: 'copilotcli' },
		{ name: 'Agents window', clientInfo: agentsWindowAgentHostClientInfo, vscode: true, provider: 'copilotcli' },
		{ name: 'mobile', clientInfo: { name: 'mobile-client' }, vscode: false, provider: 'copilotcli' },
		{ name: 'unmarked peer', clientInfo: undefined, vscode: false, provider: 'copilotcli' },
		{ name: 'Claude in VS Code', clientInfo: editorWindowAgentHostClientInfo, vscode: true, provider: 'claude' },
		{ name: 'Claude on mobile', clientInfo: { name: 'mobile-client' }, vscode: false, provider: 'claude' },
	]) {
		const selections: { id: string; config: Record<string, JsonPrimitive>; legacy: Record<string, JsonPrimitive>; conflicting: Record<string, JsonPrimitive> }[] = [
			{ id: 'model', config: { reasoningEffort: 'max' }, legacy: { thinkingLevel: 'max' }, conflicting: { reasoningEffort: 'low' } },
			{ id: 'auto', config: { autoTier: 'intelligence' }, legacy: { tier: 'intelligence' }, conflicting: { autoTier: 'efficiency' } },
			{ id: 'unconfigured', config: {}, legacy: {}, conflicting: {} },
		];
		for (const selection of selections.flatMap(selection => [
			{ ...selection, source: 'canonical', input: selection.config },
			{ ...selection, source: 'VS Code', input: selection.legacy },
			{ ...selection, source: 'conflicting', input: { ...selection.conflicting, ...selection.legacy } },
		])) {
			test(`${scenario.name} preserves shared ${selection.id} options from ${selection.source} through snapshots, updates and replay`, async () => {
				const summary = { ...makeSessionSummary(), provider: scenario.provider };
				const chat = summary.defaultChat;
				const sharedConfig = { contextSize: 200_000, customOption: 'preserved' };
				const config = { ...sharedConfig, ...selection.input };
				const message: Message = { text: 'Shared draft', origin: { kind: MessageKind.User }, model: { id: selection.id, config } };
				const history: Turn = { id: 'history', message, responseParts: [], state: TurnState.Complete, usage: undefined };
				stateManager.restoreSession(summary, [history], creationTimeChatStorageResource, { draft: message });
				const actions: ChatAction[] = [
					{ type: ActionType.ChatTurnStarted, turnId: 'active', message, startedAt: summary.createdAt },
					{ type: ActionType.ChatDraftChanged, draft: message },
					{ type: ActionType.ChatPendingMessageSet, id: 'queued', kind: PendingMessageKind.Queued, message },
					{ type: ActionType.ChatPendingMessageSet, id: 'steering', kind: PendingMessageKind.Steering, message },
					{ type: ActionType.ChatTurnsLoaded, turns: [{ ...history, id: 'older-history' }] },
				];
				for (const action of actions) {
					stateManager.dispatchServerAction(chat, action);
				}
				const transport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(transport);
				const initialized = waitForResponse(transport, 1);
				transport.simulateMessage(request(1, 'initialize', {
					clientId: 'model-selection-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, chat],
					clientInfo: scenario.clientInfo,
				}));
				const response = await initialized;
				assert.ok(hasKey(response, { result: true }));
				const snapshotConfigs = (snapshot: IStateSnapshot | undefined) => {
					assert.ok(snapshot && hasKey(snapshot.state, { turns: true }));
					const state = snapshot.state;
					return [
						...state.turns.map(turn => turn.message.model?.config),
						state.activeTurn?.message.model?.config,
						state.draft?.model?.config,
						state.steeringMessage?.message.model?.config,
						...state.queuedMessages?.map(pending => pending.message.model?.config) ?? [],
					];
				};
				const actionConfigs = (envelopes: readonly ActionEnvelope[]) => envelopes.flatMap(envelope => {
					const action = envelope.action;
					switch (action.type) {
						case ActionType.ChatTurnStarted:
						case ActionType.ChatPendingMessageSet: return [action.message.model?.config];
						case ActionType.ChatDraftChanged: return [action.draft?.model?.config];
						case ActionType.ChatTurnsLoaded: return action.turns.map(turn => turn.message.model?.config);
						default: return [];
					}
				});
				const initial = (response.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === chat);
				transport.sent.length = 0;
				for (const action of actions) {
					stateManager.dispatchServerAction(chat, action);
				}
				const live = actionConfigs(findNotifications(transport.sent, 'action').map(notification => notification.params as ActionEnvelope));
				const cursor = stateManager.serverSeq;
				transport.simulateClose();
				for (const action of actions) {
					stateManager.dispatchServerAction(chat, action);
				}
				const replayTransport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(replayTransport);
				const replayed = waitForResponse(replayTransport, 2);
				replayTransport.simulateMessage(request(2, 'reconnect', {
					clientId: 'model-selection-client', lastSeenServerSeq: cursor, subscriptions: [ROOT_STATE_URI, chat],
				}));
				const replayResponse = await replayed;
				assert.ok(hasKey(replayResponse, { result: true }));
				const replay = replayResponse.result as ReconnectResult;
				assert.ok(replay.type === 'replay');
				const subscribed = waitForResponse(replayTransport, 3);
				replayTransport.simulateMessage(request(3, 'subscribe', { channel: chat }));
				const subscription = await subscribed;
				assert.ok(hasKey(subscription, { result: true }));
				const restored = (subscription.result as SubscribeResult).snapshot;
				const expected = scenario.provider === 'copilotcli' ? { ...sharedConfig, ...scenario.vscode ? selection.legacy : selection.config } : config;
				assert.deepStrictEqual({
					initial: snapshotConfigs(initial),
					live,
					replayed: actionConfigs(replay.actions),
					restored: snapshotConfigs(restored),
					authoritative: snapshotConfigs(stateManager.getSnapshot(chat)),
				}, {
					// Snapshots include both mixed-queue entries and the legacy steering mirror.
					initial: Array.from({ length: 7 }, () => expected),
					live: Array.from({ length: 5 }, () => expected),
					replayed: Array.from({ length: 5 }, () => expected),
					restored: Array.from({ length: 7 }, () => expected),
					authoritative: Array.from({ length: 7 }, () => config),
				});
			});
		}
	}

	for (const clientInfo of [editorWindowAgentHostClientInfo, agentsWindowAgentHostClientInfo]) {
		test(`${clientInfo.name} and mobile can change the shared effort without retaining a stale alias`, async () => {
			const summary = { ...makeSessionSummary(), provider: 'copilotcli' };
			const chat = summary.defaultChat;
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			const editor = disposables.add(connectClient('editor', [ROOT_STATE_URI, chat], clientInfo));
			const mobile = disposables.add(connectClient('mobile', [ROOT_STATE_URI, chat], { name: 'mobile-client' }));
			await handler.whenIdle();
			const readDraftConfig = (transport: MockProtocolTransport) => {
				const action = findNotifications(transport.sent, 'action').map(notification => (notification.params as ActionEnvelope).action).findLast(action => action.type === ActionType.ChatDraftChanged);
				assert.ok(action?.type === ActionType.ChatDraftChanged);
				return action.draft?.model?.config;
			};
			const changeEffort = async (transport: MockProtocolTransport, config: Record<string, JsonPrimitive>, clientSeq: number) => {
				transport.simulateMessage(notification('dispatchAction', {
					channel: chat, clientSeq,
					action: {
						type: ActionType.ChatDraftChanged,
						draft: { text: '', origin: { kind: MessageKind.User }, model: { id: 'model', config } },
					},
				}));
				await handler.whenIdle();
				return { editor: readDraftConfig(editor), mobile: readDraftConfig(mobile) };
			};
			const fromEditor = await changeEffort(editor, { thinkingLevel: 'max', contextSize: 200_000 }, 1);
			const fromMobile = await changeEffort(mobile, { ...fromEditor.mobile, reasoningEffort: 'high' }, 1);
			const backToEditor = await changeEffort(editor, { ...fromMobile.editor, thinkingLevel: 'low' }, 2);
			assert.deepStrictEqual([fromEditor, fromMobile, backToEditor], ['max', 'high', 'low'].map(effort => ({
				editor: { thinkingLevel: effort, contextSize: 200_000 },
				mobile: { reasoningEffort: effort, contextSize: 200_000 },
			})));
		});
	}

	for (const initiallyAuthenticated of [false, true]) {
		test(`Mission Control model advertisements hide other agents in snapshots, live updates and replay (initially authenticated: ${initiallyAuthenticated})`, async () => {
			const agents: AgentInfo[] = [
				{ provider: 'codex', displayName: 'Codex', description: 'Codex agent', models: [{ id: 'shared-id', provider: 'codex', name: 'Shared name' }], protectedResources: [], capabilities: {} },
				{ provider: 'copilotcli', displayName: 'Copilot', description: 'Copilot agent', models: [{ id: 'shared-id', provider: 'copilotcli', name: 'Shared name' }, { id: 'copilot-model', provider: 'copilotcli', name: 'Copilot model' }], protectedResources: [], capabilities: {} },
				{ provider: 'claude', displayName: 'Claude', description: 'Claude agent', models: [{ id: 'claude-model', provider: 'claude', name: 'Claude model' }], protectedResources: [], capabilities: { multipleChats: {} } },
			];
			const project = (values: AgentInfo[]) => values.map(agent => agent.provider === 'copilotcli' ? agent : { ...agent, models: [] });
			const rootAgents = (snapshot: IStateSnapshot | undefined) => {
				assert.ok(snapshot && hasKey(snapshot.state, { agents: true }));
				return snapshot.state.agents;
			};
			const snapshotFromResponse = (response: ProtocolMessage) => {
				assert.ok(hasKey(response, { result: true }));
				return (response.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI);
			};
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			const codexSession = 'ahp-session:/codex-conversation';
			stateManager.createSession({ ...makeSessionSummary(codexSession), provider: 'codex' });
			const relay = disposables.add(new MockProtocolServer());
			const relayHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ allowExtensionMethods: false, advertisedModelProviders: ['copilotcli'] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const connectRelay = () => {
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'model-relay', false, AgentHostClientConnectionKind.WebPubSub));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				return transport;
			};
			const transport = connectRelay();
			transport.relayAuthenticated = initiallyAuthenticated;
			const initialPromise = waitForResponse(transport, 1);
			transport.simulateMessage(request(1, 'initialize', {
				clientId: 'model-relay', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI],
			}));
			const initial = await initialPromise;
			assert.deepStrictEqual(rootAgents(snapshotFromResponse(initial)), project(agents));
			transport.relayAuthenticated = true;
			const subscribedPromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
			const subscribed = await subscribedPromise;
			assert.ok(hasKey(subscribed, { result: true }));
			assert.deepStrictEqual(rootAgents((subscribed.result as SubscribeResult).snapshot), project(agents));
			const sessionPromise = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'subscribe', { channel: codexSession }));
			const sessionSnapshot = await sessionPromise;
			assert.ok(hasKey(sessionSnapshot, { result: true }));
			const subscribedSession = (sessionSnapshot.result as SubscribeResult).snapshot;
			assert.ok(subscribedSession);
			assert.strictEqual((subscribedSession.state as SessionState).provider, 'codex');

			const local = disposables.add(connectClient('model-local', [ROOT_STATE_URI]));
			const localInitial = findResponse(local.sent, 1);
			assert.ok(localInitial);
			assert.deepStrictEqual(rootAgents(snapshotFromResponse(localInitial)), agents);
			const updated = agents.map(agent => ({
				...agent, models: [...agent.models, { id: `${agent.provider}-new`, provider: agent.provider, name: 'New model' }],
			}));
			transport.sent.length = 0;
			local.sent.length = 0;
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: updated });
			const live = findNotifications(transport.sent, 'action').map(notification => notification.params as ActionEnvelope)
				.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			const localLive = findNotifications(local.sent, 'action').map(notification => notification.params as ActionEnvelope)
				.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			assert.ok(live?.action.type === ActionType.RootAgentsChanged && localLive?.action.type === ActionType.RootAgentsChanged);
			assert.deepStrictEqual({
				remoteAgents: live.action.agents, localAgents: localLive.action.agents,
				authoritative: (stateManager.getSnapshot(ROOT_STATE_URI)?.state as RootState).agents,
			}, { remoteAgents: project(updated), localAgents: updated, authoritative: updated });

			const cursor = stateManager.serverSeq;
			transport.simulateClose();
			const withoutCopilot = updated.filter(agent => agent.provider !== 'copilotcli');
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: withoutCopilot });
			const replayTransport = connectRelay();
			const replayPromise = waitForResponse(replayTransport, 4);
			replayTransport.simulateMessage(request(4, 'reconnect', {
				clientId: 'model-relay', lastSeenServerSeq: cursor, subscriptions: [ROOT_STATE_URI],
			}));
			const replay = await replayPromise;
			assert.ok(hasKey(replay, { result: true }));
			const replayResult = replay.result as ReconnectResult;
			assert.strictEqual(replayResult.type, 'replay');
			if (replayResult.type !== 'replay') {
				assert.fail('Expected buffered model advertisements');
			}
			const replayed = replayResult.actions.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			assert.ok(replayed?.action.type === ActionType.RootAgentsChanged);
			assert.deepStrictEqual(replayed.action.agents, project(withoutCopilot));
			await relayHandler.whenIdle();
			replayTransport.simulateClose();

			const snapshotTransport = connectRelay();
			const snapshotPromise = waitForResponse(snapshotTransport, 5);
			snapshotTransport.simulateMessage(request(5, 'reconnect', {
				clientId: 'model-relay', lastSeenServerSeq: -1, subscriptions: [ROOT_STATE_URI],
			}));
			const reconnect = await snapshotPromise;
			assert.ok(hasKey(reconnect, { result: true }));
			const reconnectResult = reconnect.result as ReconnectResult;
			assert.strictEqual(reconnectResult.type, 'snapshot');
			if (reconnectResult.type !== 'snapshot') {
				assert.fail('Expected fresh model advertisement snapshot');
			}
			assert.deepStrictEqual(rootAgents(reconnectResult.snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI)), project(withoutCopilot));
			local.simulateClose();
		});
	}

	for (const kind of [AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH, AgentHostClientConnectionKind.DevTunnel]) {
		test(`model advertisements preserve all providers on ${kind} connections`, () => {
			const agents: AgentInfo[] = ['copilotcli', 'codex', 'claude'].map(provider => ({
				provider, displayName: provider, description: provider,
				models: [{ id: 'shared-model', provider, name: 'Shared model' }],
			}));
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents });
			const transport = disposables.add(connectClient(`models-${kind}`, [ROOT_STATE_URI], editorWindowAgentHostClientInfo,
				{ 'vscode.clientConnectionKind': kind }, kind === AgentHostClientConnectionKind.Local ? AgentHostTransportKind.MessagePort : AgentHostTransportKind.WebSocket));
			const response = findResponse(transport.sent, 1);
			assert.ok(response && hasKey(response, { result: true }));
			assert.deepStrictEqual(((response.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI)?.state as RootState).agents, agents);
			transport.sent.length = 0;
			const withoutCopilot = agents.filter(agent => agent.provider !== 'copilotcli');
			stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents: withoutCopilot });
			const live = findNotifications(transport.sent, 'action').map(notification => notification.params as ActionEnvelope)
				.find(envelope => envelope.action.type === ActionType.RootAgentsChanged);
			assert.ok(live?.action.type === ActionType.RootAgentsChanged);
			assert.deepStrictEqual(live.action.agents, withoutCopilot);
			transport.simulateClose();
		});
	}

	test('relay root configuration is available before authentication without exposing MCP notifications or other clients\' rejections', async () => {
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { mcpServers: { private: { env: { SECRET: 'test-private-secret' } } } } });
		const unauthenticated = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'guest-lane', false));
		unauthenticated.relayAuthenticated = false;
		server.simulateConnection(unauthenticated);
		unauthenticated.simulateMessage(request(1, 'initialize', { clientId: 'guest-lane', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
		const initial = findResponse(unauthenticated.sent, 1);
		const authenticated = connectClient('authorized-local', [ROOT_STATE_URI]);
		agentService.emitMcpNotification({ channel: 'mcp://session/private-server', method: 'notifications/test', params: { content: 'private content' } });
		unauthenticated.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
		await handler.whenIdle();
		const full = findResponse(unauthenticated.sent, 2);
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { mcpServers: { private: { env: { SECRET: 'test-updated-secret' } } } } });
		stateManager.rejectClientAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { private: 'local-rejected-secret' } }, { clientId: 'authorized-local', clientSeq: 1 }, 'Rejected local config');
		assert.deepStrictEqual({
			initialContainsSecret: JSON.stringify(initial).includes('test-private-secret'),
			initialConfig: initial && hasKey(initial, { result: true }) ? (initial.result as InitializeResult).snapshots?.some(snapshot => hasKey(snapshot.state, { config: true })) : undefined,
			guestMcp: findNotifications(unauthenticated.sent, 'notifications/test').length > 0,
			authorizedMcp: findNotifications(authenticated.sent, 'notifications/test').length > 0,
			subscribedRootContainsSecret: JSON.stringify(full).includes('test-private-secret'),
			relayReceivesHostSecretUpdate: JSON.stringify(unauthenticated.sent).includes('test-updated-secret'),
			localReceivesHostSecretUpdate: JSON.stringify(authenticated.sent).includes('test-updated-secret'),
			relayReceivesOtherClientRejection: JSON.stringify(unauthenticated.sent).includes('local-rejected-secret'),
		}, {
			initialContainsSecret: true, initialConfig: true, guestMcp: false, authorizedMcp: true, subscribedRootContainsSecret: true,
			relayReceivesHostSecretUpdate: true, localReceivesHostSecretUpdate: true,
			relayReceivesOtherClientRejection: false,
		});
	});

	suite('listener extensions', () => {
		function createExtensionHandler(extension: IProtocolServerExtension | undefined, config: IProtocolServerConfig = {}) {
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { ...config, allowExtensionMethods: false, extension },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const connect = (clientId: string, passive: boolean) => {
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, passive));
				transport.relayAuthenticated = false;
				transport.relayAuthenticate = async params => { transport.relayAuthenticated = true; return params; };
				relay.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
				return transport;
			};
			return { relay, scopedHandler, connect };
		}

		for (const withExtension of [false, true]) {
			test(`preserves relay encryption keys after authentication ${withExtension ? 'with' : 'without'} listener extensions`, async () => {
				const purposes = ['auth-token', 'mcp-auth-token'] as const;
				const keys = purposes.map(use => ({
					keyId: `${use}-key`, publicKey: `${use}-public-key`, use, algorithm: 'x25519-sealedbox',
				}));
				const relayRootMeta = { 'copilot.encryptionKeys': keys };
				const hostMeta = stateManager.rootState._meta;
				const extension: IProtocolServerExtension | undefined = withExtension ? {
					rootMeta: { 'example.catalogue': { available: true } },
					rootConfig: { schema: { type: 'object', properties: {} }, values: {} },
					onDidEmitAction: Event.None,
					initialize: async () => { },
					requests: new Map(),
				} : undefined;
				const { scopedHandler, connect } = createExtensionHandler(extension, { relayRootMeta });
				const transport = connect('encryption-client', false);
				const initialized = findResponse(transport.sent, 1);
				assert.ok(initialized && hasKey(initialized, { result: true }));
				const initialRoot = (initialized.result as InitializeResult).snapshots?.find(snapshot => snapshot.resource === ROOT_STATE_URI)?.state as RootState;

				transport.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
				await scopedHandler.whenIdle();
				transport.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
				await scopedHandler.whenIdle();
				const subscribed = findResponse(transport.sent, 3);
				assert.ok(subscribed && hasKey(subscribed, { result: true }));
				const refreshedRoot = (subscribed.result as SubscribeResult).snapshot?.state as RootState;

				assert.deepStrictEqual({
					initialMeta: initialRoot._meta,
					refreshedMeta: refreshedRoot._meta,
					recipients: purposes.map(purpose => readAgentHostAuthenticationEncryption(
						refreshedRoot,
						{ _meta: { 'copilot.encryptionRequired': ['auth-token', 'mcp-auth-token'] } },
						purpose,
					)?.key),
					hostMeta: stateManager.rootState._meta,
				}, {
					initialMeta: { ...relayRootMeta, ...extension?.rootMeta },
					refreshedMeta: { ...hostMeta, ...relayRootMeta, ...extension?.rootMeta },
					recipients: keys.map(key => ({
						key_id: key.keyId, public_key: key.publicKey, use: key.use, algorithm: key.algorithm,
					})),
					hostMeta,
				});
			});
		}

		test('uses contribution-defined methods, capabilities and passive permissions', async () => {
			let initializations = 0;
			const calls: string[] = [];
			const extension: IProtocolServerExtension = {
				rootMeta: { 'example.catalogue': { available: true } },
				rootConfig: { schema: { type: 'object', properties: {} }, values: { example: { entries: ['public-entry'] } } },
				onDidEmitAction: Event.None,
				initialize: async () => { initializations++; },
				requests: new Map([
					['example/list', { readOnly: true, handle: async () => { calls.push('list'); return ['public-entry']; } }],
					['example/write', { readOnly: false, handle: async () => { calls.push('write'); return null; } }],
					['example/readSession', { readOnly: true, requiresChannel: true, handle: async () => { calls.push('session'); return 'session-result'; } }],
				]),
			};
			stateManager.createSession(makeSessionSummary());
			const { relay, scopedHandler, connect } = createExtensionHandler(extension);
			const active = connect('extension-active', false);
			active.simulateMessage(request(2, 'example/list', {}));
			active.simulateMessage(request(3, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
			await scopedHandler.whenIdle();
			active.simulateMessage(request(4, 'subscribe', { channel: ROOT_STATE_URI }));
			active.simulateMessage(request(5, 'example/write', {}));
			active.simulateMessage(request(6, 'example/unknown', {}));
			const passive = connect('extension-passive', true);
			passive.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
			await scopedHandler.whenIdle();
			passive.simulateMessage(request(3, 'example/list', {}));
			passive.simulateMessage(request(4, 'example/write', {}));
			passive.simulateMessage(request(5, 'example/readSession', {}));
			passive.simulateMessage(request(6, 'example/readSession', { channel: sessionUri }));
			const local = disposables.add(new MockProtocolTransport());
			relay.simulateConnection(local);
			local.simulateMessage(request(1, 'initialize', { clientId: 'extension-local', protocolVersions: [PROTOCOL_VERSION] }));
			local.simulateMessage(request(2, 'example/list', {}));
			await scopedHandler.whenIdle();
			const response = (transport: MockProtocolTransport, id: number) => {
				const message = findResponse(transport.sent, id);
				return message && hasKey(message, { error: true }) ? message.error.code : message && hasKey(message, { result: true }) ? message.result : undefined;
			};
			const preauth = response(active, 1) as InitializeResult;
			const subscribed = response(active, 4) as SubscribeResult;
			assert.deepStrictEqual({
				initializations, calls,
				preauth: preauth.snapshots?.find(snapshot => snapshot.resource === ROOT_STATE_URI)?.state,
				rootConfig: (subscribed.snapshot?.state as RootState).config,
				responses: [response(active, 2), response(active, 5), response(active, 6), ...[3, 4, 5, 6].map(id => response(passive, id)), response(local, 2)],
			}, {
				initializations: 2, calls: ['write', 'list', 'session'],
				preauth: { agents: [], config: { ...stateManager.rootState.config, values: { ...stateManager.rootState.config?.values, ...extension.rootConfig.values } }, _meta: extension.rootMeta },
				rootConfig: { ...stateManager.rootState.config, values: { ...stateManager.rootState.config?.values, ...extension.rootConfig.values } },
				responses: [AHP_AUTH_REQUIRED, null, JsonRpcErrorCodes.MethodNotFound, ['public-entry'], JsonRpcErrorCodes.InvalidRequest, JsonRpcErrorCodes.InvalidParams, 'session-result', JsonRpcErrorCodes.MethodNotFound],
			});
		});

		for (const passive of [false, true]) {
			for (const initiallyLoaded of [false, true]) {
				test(`${passive ? 'passive' : 'active'} relay receives an ${initiallyLoaded ? 'already loaded' : 'initially empty'} catalogue through authentication and unauthenticated reconnect without resubscribing`, async () => {
					let catalogue = { copilot: { projects: initiallyLoaded ? ['initial-project'] : [] } };
					const changes = disposables.add(new Emitter<ProtocolActionEnvelope>());
					const publish = (project: string) => {
						catalogue = { copilot: { projects: [project] } };
						changes.fire(stateManager.createServerActionEnvelope(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: catalogue }));
					};
					const extension: IProtocolServerExtension = {
						rootMeta: {},
						get rootConfig() { return { schema: { type: 'object' as const, properties: {} }, values: catalogue }; },
						onDidEmitAction: changes.event,
						initialize: async () => { publish('authenticated-project'); },
						requests: new Map(),
					};
					const { relay, scopedHandler, connect } = createExtensionHandler(extension);
					const hostConfig = stateManager.rootState.config;
					const active = connect('catalogue-client', passive);
					const initial = findResponse(active.sent, 1);
					assert.ok(initial && hasKey(initial, { result: true }));
					const snapshot = (initial.result as InitializeResult).snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI);
					assert.ok(snapshot && hasKey(snapshot.state, { agents: true }));
					const initialConfig = snapshot.state.config;
					const applyConfigActions = (state: RootState, actions: readonly ActionEnvelope[]): RootState => {
						for (const { action } of actions) {
							assert.ok(action.type === ActionType.RootConfigChanged);
							state = rootReducer(state, action);
						}
						return state;
					};
					active.sent.length = 0;
					publish('preauth-project');
					const preauthRoot = applyConfigActions(snapshot.state, findNotifications(active.sent, 'action').map(message => message.params as ActionEnvelope));
					active.sent.length = 0;
					active.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
					await scopedHandler.whenIdle();
					const authenticatedRoot = applyConfigActions(preauthRoot, findNotifications(active.sent, 'action').map(message => message.params as ActionEnvelope));
					const lastSeen = stateManager.serverSeq;
					active.simulateClose();
					publish('reconnected-project');

					const reconnected = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'catalogue-client', passive));
					reconnected.relayAuthenticated = false;
					relay.simulateConnection(reconnected);
					reconnected.simulateMessage(request(3, 'reconnect', { clientId: 'catalogue-client', lastSeenServerSeq: lastSeen, subscriptions: [ROOT_STATE_URI] }));
					await scopedHandler.whenIdle();
					const replayResponse = findResponse(reconnected.sent, 3);
					assert.ok(replayResponse && hasKey(replayResponse, { result: true }));
					const replay = replayResponse.result as ReconnectResult;
					assert.ok(replay.type === 'replay');
					const replayedRoot = applyConfigActions(authenticatedRoot, replay.actions);
					reconnected.simulateClose();

					const restored = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'catalogue-client', passive));
					restored.relayAuthenticated = false;
					relay.simulateConnection(restored);
					restored.simulateMessage(request(4, 'reconnect', { clientId: 'catalogue-client', lastSeenServerSeq: -1, subscriptions: [ROOT_STATE_URI] }));
					await scopedHandler.whenIdle();
					const snapshotResponse = findResponse(restored.sent, 4);
					assert.ok(snapshotResponse && hasKey(snapshotResponse, { result: true }));
					const snapshots = snapshotResponse.result as ReconnectResult;
					assert.ok(snapshots.type === 'snapshot');
					const restoredSnapshot = snapshots.snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI);
					assert.ok(restoredSnapshot && hasKey(restoredSnapshot.state, { agents: true }));
					assert.deepStrictEqual({
						initialConfig,
						preauthConfig: preauthRoot.config,
						authenticatedConfig: authenticatedRoot.config,
						replayedConfig: replayedRoot.config,
						restoredConfig: restoredSnapshot.state.config,
						nativeConfig: stateManager.rootState.config,
					}, {
						initialConfig: { ...hostConfig, values: { ...hostConfig?.values, copilot: { projects: initiallyLoaded ? ['initial-project'] : [] } } },
						preauthConfig: { ...hostConfig, values: { ...hostConfig?.values, copilot: { projects: ['preauth-project'] } } },
						authenticatedConfig: { ...hostConfig, values: { ...hostConfig?.values, copilot: { projects: ['authenticated-project'] } } },
						replayedConfig: { ...hostConfig, values: { ...hostConfig?.values, copilot: { projects: ['reconnected-project'] } } },
						restoredConfig: { ...hostConfig, values: { ...hostConfig?.values, copilot: { projects: ['reconnected-project'] } } },
						nativeConfig: hostConfig,
					});
				});
			}
		}

		test('host settings preserve the catalogue through edits, replacement and reconnect', async () => {
			let catalogue = { copilot: { projects: ['initial-project'] } };
			const changes = disposables.add(new Emitter<ProtocolActionEnvelope>());
			const extension: IProtocolServerExtension = {
				rootMeta: {},
				get rootConfig() { return { schema: { type: 'object' as const, properties: {} }, values: catalogue }; },
				onDidEmitAction: changes.event,
				initialize: async () => { },
				requests: new Map(),
			};
			const { relay, scopedHandler, connect } = createExtensionHandler(extension);
			const initialConfig = stateManager.rootState.config;
			const active = connect('settings-client', false);
			active.relayAuthenticated = true;
			active.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
			await scopedHandler.whenIdle();
			const subscribed = findResponse(active.sent, 2);
			const subscribedConfig = subscribed && hasKey(subscribed, { result: true }) ? ((subscribed.result as SubscribeResult).snapshot?.state as RootState).config : undefined;
			active.sent.length = 0;
			const patch: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { telemetryLevel: 'off' } };
			const replacement: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { terminalAutoApproveEnabled: false }, replace: true };
			active.simulateMessage(request(3, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 1, action: patch }));
			await scopedHandler.whenIdle();
			active.simulateMessage(request(4, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 2, action: replacement }));
			await scopedHandler.whenIdle();
			const nativeValues = stateManager.rootState.config?.values;
			const lastSeen = stateManager.serverSeq;
			active.simulateClose();

			const hostChange: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { telemetryLevel: 'error' } };
			stateManager.dispatchServerAction(ROOT_STATE_URI, hostChange);
			const replayedValues = { ...replacement.config, ...hostChange.config };
			const initialCatalogue = catalogue;
			catalogue = { copilot: { projects: ['updated-project'] } };
			changes.fire(stateManager.createServerActionEnvelope(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: catalogue }));

			const reconnected = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'settings-client', false));
			reconnected.relayAuthenticated = true;
			relay.simulateConnection(reconnected);
			reconnected.simulateMessage(request(5, 'reconnect', { clientId: 'settings-client', lastSeenServerSeq: lastSeen, subscriptions: [ROOT_STATE_URI] }));
			await scopedHandler.whenIdle();
			const response = findResponse(reconnected.sent, 5);
			const replay = response && hasKey(response, { result: true }) ? response.result as ReconnectResult : undefined;
			reconnected.simulateClose();
			const restored = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'settings-client', false));
			restored.relayAuthenticated = true;
			relay.simulateConnection(restored);
			restored.simulateMessage(request(6, 'reconnect', { clientId: 'settings-client', lastSeenServerSeq: -1, subscriptions: [ROOT_STATE_URI] }));
			await scopedHandler.whenIdle();
			const snapshotResponse = findResponse(restored.sent, 6);
			const snapshots = snapshotResponse && hasKey(snapshotResponse, { result: true }) ? snapshotResponse.result as ReconnectResult : undefined;
			assert.deepStrictEqual({
				subscribedConfig,
				live: findNotifications(active.sent, 'action').map(message => (message.params as ActionEnvelope).action),
				nativeValues,
				replay: replay?.type === 'replay' ? replay.actions.map(envelope => envelope.action) : replay?.type,
				reconnectedConfig: snapshots?.type === 'snapshot' ? (snapshots.snapshots.find(snapshot => snapshot.resource === ROOT_STATE_URI)?.state as RootState).config : undefined,
				nativeConfig: stateManager.rootState.config,
			}, {
				subscribedConfig: { ...initialConfig, values: { ...initialConfig?.values, ...initialCatalogue } },
				live: [
					{ ...patch, config: { ...initialConfig?.values, ...patch.config, ...initialCatalogue }, replace: true },
					{ ...replacement, config: { ...replacement.config, ...initialCatalogue } },
				],
				nativeValues: replacement.config,
				replay: [
					{ ...hostChange, config: { ...replayedValues, ...initialCatalogue }, replace: true },
					{ type: ActionType.RootConfigChanged, config: { ...replayedValues, ...catalogue }, replace: true },
				],
				reconnectedConfig: { ...initialConfig, values: { ...replayedValues, ...catalogue } },
				nativeConfig: { ...initialConfig, values: replayedValues },
			});
		});

		for (const replace of [false, true]) {
			test(`advertised root values exclude listener-owned fields from native ${replace ? 'replacement' : 'patch'} persistence`, async () => {
				const catalogue = { copilot: { projects: ['owned-project'] } };
				const extension: IProtocolServerExtension = {
					rootMeta: {},
					rootConfig: { schema: { type: 'object', properties: {} }, values: catalogue },
					onDidEmitAction: Event.None,
					initialize: async () => { },
					requests: new Map(),
				};
				stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { copilot: { endpoint: 'native-endpoint' } } });
				const { scopedHandler, connect } = createExtensionHandler(extension);
				const active = connect('round-trip-client', false);
				active.relayAuthenticated = true;
				active.simulateMessage(request(2, 'subscribe', { channel: ROOT_STATE_URI }));
				await scopedHandler.whenIdle();
				const subscribed = findResponse(active.sent, 2);
				assert.ok(subscribed && hasKey(subscribed, { result: true }));
				const advertised = ((subscribed.result as SubscribeResult).snapshot?.state as RootState).config;
				assert.ok(advertised);
				const local = connectClient('local-config-observer', [ROOT_STATE_URI]);
				local.sent.length = 0;
				active.sent.length = 0;
				const values = { ...advertised.values, telemetryLevel: 'off', copilot: { ...catalogue.copilot, endpoint: 'edited-endpoint' } };
				active.simulateMessage(request(3, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 1, action: { type: ActionType.RootConfigChanged, config: values, replace } }));
				await scopedHandler.whenIdle();
				const nativeValues = { ...values, copilot: { endpoint: 'edited-endpoint' } };
				assert.deepStrictEqual({
					dispatched: agentService.handledActions,
					nativeValues: stateManager.rootState.config?.values,
					localActions: findNotifications(local.sent, 'action').map(message => (message.params as ActionEnvelope).action),
					relayActions: findNotifications(active.sent, 'action').map(message => (message.params as ActionEnvelope).action),
				}, {
					dispatched: [{ type: ActionType.RootConfigChanged, config: nativeValues, replace }],
					nativeValues,
					localActions: [{ type: ActionType.RootConfigChanged, config: nativeValues, replace }],
					relayActions: [{ type: ActionType.RootConfigChanged, config: values, replace: true }],
				});
			});
		}

		test('rechecks authorization after awaited extension work and surfaces initialization failures', async () => {
			const pending = new DeferredPromise<string>();
			const extension: IProtocolServerExtension = {
				rootMeta: {}, rootConfig: { schema: { type: 'object', properties: {} }, values: {} }, onDidEmitAction: Event.None,
				initialize: async () => { throw new Error('Catalogue unavailable'); },
				requests: new Map([['example/delayed', { readOnly: true, handle: () => pending.p }]]),
			};
			const { scopedHandler, connect } = createExtensionHandler(extension);
			const transport = connect('extension-expiry', false);
			transport.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
			await scopedHandler.whenIdle();
			transport.simulateMessage(request(3, 'example/delayed', {}));
			transport.relayAuthenticated = false;
			await pending.complete('private-result');
			await scopedHandler.whenIdle();
			assert.deepStrictEqual({
				errors: [2, 3].map(id => {
					const response = findResponse(transport.sent, id);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
				leakedResult: JSON.stringify(transport.sent).includes('private-result'),
			}, { errors: [JSON_RPC_INTERNAL_ERROR, AHP_AUTH_REQUIRED], leakedResult: false });
		});

		test('extension metadata cannot grant passive access to colliding built-in methods', async () => {
			const calls: string[] = [];
			const methods = ['createSession', 'createTerminal', 'disposeSession'];
			const extension: IProtocolServerExtension = {
				rootMeta: {}, rootConfig: { schema: { type: 'object', properties: {} }, values: {} },
				onDidEmitAction: Event.None, initialize: async () => { },
				requests: new Map(methods.map(method => [method, { readOnly: true, handle: async () => { calls.push(method); return null; } }])),
			};
			const { scopedHandler, connect } = createExtensionHandler(extension);
			const passive = connect('extension-collision', true);
			passive.relayAuthenticated = true;
			for (const [index, method] of methods.entries()) {
				passive.simulateMessage(request(index + 2, method, { channel: 'copilot:/passive-session' }));
			}
			await scopedHandler.whenIdle();
			assert.deepStrictEqual({
				errors: methods.map((_method, index) => {
					const response = findResponse(passive.sent, index + 2);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
				calls,
				created: agentService.createSessionConfigs,
				shutdownCalls: agentService.shutdownCalls,
			}, { errors: methods.map(() => JsonRpcErrorCodes.InvalidRequest), calls: [], created: [], shutdownCalls: 0 });
		});

		test('keeps projected contribution actions listener-owned in live broadcasts and reconnect replay', async () => {
			const changes = disposables.add(new Emitter<ProtocolActionEnvelope>());
			const extension: IProtocolServerExtension = {
				rootMeta: {}, rootConfig: { schema: { type: 'object', properties: {} }, values: {} },
				onDidEmitAction: changes.event, initialize: async () => { }, requests: new Map(),
			};
			stateManager.createSession(makeSessionSummary());
			stateManager.setSessionConfig(sessionUri, { schema: platformSessionSchema.toProtocol(), values: { autoApprove: 'default' } });
			const { relay, scopedHandler, connect } = createExtensionHandler(extension, {
				sessionConfigAdapter: missionControlSessionConfigAdapter, advertisedModelProviders: ['copilotcli'],
			});
			const transport = connect('extension-projection', false);
			transport.relayAuthenticated = true;
			transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
			const local = disposables.add(new MockProtocolTransport());
			relay.simulateConnection(local);
			local.simulateMessage(request(1, 'initialize', { clientId: 'extension-native', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI, sessionUri] }));
			await scopedHandler.whenIdle();
			transport.sent.length = 0;
			local.sent.length = 0;
			const agents: AgentInfo[] = ['copilotcli', 'other'].map(provider => ({
				provider, displayName: provider, description: provider, models: [{ provider, id: 'model', name: 'Model' }],
			}));
			const emit = () => {
				changes.fire(stateManager.createServerActionEnvelope(sessionUri, { type: ActionType.SessionConfigChanged, config: { autoApprove: 'assisted' } }));
				changes.fire(stateManager.createServerActionEnvelope(ROOT_STATE_URI, { type: ActionType.RootAgentsChanged, agents }));
			};
			emit();
			const live = findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action);
			transport.simulateClose();
			const lastSeen = stateManager.serverSeq;
			emit();
			const reconnected = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'extension-projection', false));
			reconnected.relayAuthenticated = true;
			relay.simulateConnection(reconnected);
			reconnected.simulateMessage(request(3, 'reconnect', { clientId: 'extension-projection', lastSeenServerSeq: lastSeen, subscriptions: [ROOT_STATE_URI, sessionUri] }));
			await scopedHandler.whenIdle();
			const response = findResponse(reconnected.sent, 3);
			const replay = response && hasKey(response, { result: true }) ? response.result as ReconnectResult : undefined;
			const projected = [
				{ type: ActionType.SessionConfigChanged, config: { approvalMode: 'assisted' } },
				{ type: ActionType.RootAgentsChanged, agents: [agents[0], { ...agents[1], models: [] }] },
			];
			assert.deepStrictEqual({
				live,
				replay: replay?.type === 'replay' ? replay.actions.map(envelope => envelope.action) : replay?.type,
				localActions: findNotifications(local.sent, 'action'),
				nativeConfig: stateManager.getSessionState(sessionUri)?.config?.values,
			}, { live: projected, replay: projected, localActions: [], nativeConfig: { autoApprove: 'default' } });
		});
	});

	test('MC Copilot extensions expose host settings alongside owned projects and enforce authentication and passive access', async () => {
		const calls: string[] = [];
		const project = { id: 'opaque-project-id', name: 'repo', path: '/home/testuser/owner/repo', origin: 'cloned', git: true, status: 'cloning' };
		const action: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { copilot: { projects: [project] } } };
		const projectChanges = disposables.add(new Emitter<ProtocolActionEnvelope>());
		const projects = new class extends mock<MissionControlProjects>() {
			override readonly onDidChange = projectChanges.event;
			override get config() { return { schema: { type: 'object' as const, properties: {} }, values: action.config }; }
			override handleRequest(method: string): Promise<unknown> | undefined {
				if (method.endsWith('Project') || method === 'extensions/listProjects') {
					calls.push(method);
					return Promise.resolve(method === 'extensions/listProjects' ? { projects: [project] } : { project });
				}
				return undefined;
			}
		}();
		const instantiation = disposables.add(new TestInstantiationService());
		const provider = new class extends mock<IAgent>() {
			override async getSessionPlan() {
				calls.push('extensions/getPlan');
				return { plan: { exists: false, content: null, path: null }, todos: [], dependencies: [] };
			}
		}();
		instantiation.stub(IAgentHostProviderService, new class extends mock<IAgentHostProviderService>() {
			override getProviderForSession() { return provider; }
		}());
		instantiation.stub(IAgentHostStateManager, stateManager);
		instantiation.stub(IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager));
		const extension = instantiation.createInstance(MissionControlCopilotExtension, projects);
		stateManager.createSession(makeSessionSummary());
		const relay = disposables.add(new MockProtocolServer());
		const scopedHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{
				allowExtensionMethods: false, extension,
			},
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const active = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mc-active', false));
		active.relayAuthenticated = false;
		relay.simulateConnection(active);
		active.simulateMessage(request(1, 'initialize', { clientId: 'mc-active', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
		active.simulateMessage(request(2, 'extensions/cloneProject', { url: 'https://github.com/owner/repo' }));
		await scopedHandler.whenIdle();
		const preauth = findResponse(active.sent, 1);
		const denied = findResponse(active.sent, 2);
		active.relayAuthenticated = true;
		active.simulateMessage(request(3, 'subscribe', { channel: ROOT_STATE_URI }));
		active.simulateMessage(request(4, 'extensions/cloneProject', { url: 'https://github.com/owner/repo' }));
		const passive = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mc-passive', true));
		passive.relayAuthenticated = true;
		relay.simulateConnection(passive);
		passive.simulateMessage(request(1, 'initialize', { clientId: 'mc-passive', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [ROOT_STATE_URI] }));
		for (const [index, method] of ['extensions/cloneProject', 'extensions/addProject', 'extensions/removeProject', 'extensions/setSessionApproveAll', 'shutdown'].entries()) {
			passive.simulateMessage(request(index + 2, method, { channel: sessionUri }));
		}
		passive.simulateMessage(request(8, 'extensions/listProjects', {}));
		passive.simulateMessage(request(9, 'extensions/getPlan', { channel: sessionUri }));
		await scopedHandler.whenIdle();
		const baseline = findResponse(active.sent, 3);
		const local = connectClient('project-local-observer', [ROOT_STATE_URI]);
		active.sent.length = 0;
		stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { copilot: { token: 'host-secret' }, private: 'host-secret' } });
		local.sent.length = 0;
		const hostConfig = stateManager.rootState.config;
		const projectedAction: IRootConfigChangedAction = {
			...action, config: { ...hostConfig?.values, copilot: { token: 'host-secret', projects: [project] } }, replace: true,
		};
		projectChanges.fire(stateManager.createServerActionEnvelope(ROOT_STATE_URI, action));
		active.simulateClose();
		const reconnected = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mc-active', false));
		reconnected.relayAuthenticated = true;
		relay.simulateConnection(reconnected);
		reconnected.simulateMessage(request(10, 'reconnect', { clientId: 'mc-active', lastSeenServerSeq: -1, subscriptions: [ROOT_STATE_URI] }));
		await scopedHandler.whenIdle();
		reconnected.simulateClose();
		const lastSeen = stateManager.serverSeq;
		const readyAction: IRootConfigChangedAction = { type: ActionType.RootConfigChanged, config: { copilot: { projects: [{ ...project, status: 'ready' }] } } };
		projectChanges.fire(stateManager.createServerActionEnvelope(ROOT_STATE_URI, readyAction));
		const replayed = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mc-active', false));
		replayed.relayAuthenticated = true;
		relay.simulateConnection(replayed);
		replayed.simulateMessage(request(11, 'reconnect', { clientId: 'mc-active', lastSeenServerSeq: lastSeen, subscriptions: [ROOT_STATE_URI] }));
		await scopedHandler.whenIdle();
		const replayResponse = findResponse(replayed.sent, 11);
		const replayResult = replayResponse && hasKey(replayResponse, { result: true }) ? replayResponse.result as ReconnectResult : undefined;
		assert.deepStrictEqual({
			preauthCatalogue: JSON.stringify(preauth).includes('opaque-project-id'),
			preauthCapability: JSON.stringify(preauth).includes('"copilot.projectManagement":{"available":true}'),
			denied: denied && hasKey(denied, { error: true }) ? denied.error.code : undefined,
			authenticatedCatalogue: JSON.stringify(baseline).includes('opaque-project-id'),
			calls,
			passiveDenied: passive.sent.filter(isJsonRpcResponse).filter(message => typeof message.id === 'number' && message.id >= 2 && message.id <= 6)
				.map(message => hasKey(message, { error: true }) ? message.error.code : undefined),
			actions: findNotifications(active.sent, 'action').map(message => (message.params as ActionEnvelope).action),
			secret: JSON.stringify(active.sent).includes('host-secret'),
			reconnectedCatalogue: JSON.stringify(findResponse(reconnected.sent, 10)).includes('opaque-project-id'),
			reconnectedSecret: JSON.stringify(reconnected.sent).includes('host-secret'),
			hostConfigPreserved: stateManager.rootState.config === hostConfig,
			localProjectActions: findNotifications(local.sent, 'action').length,
			replay: replayResult?.type === 'replay' ? replayResult.actions.map(envelope => envelope.action) : replayResult?.type,
		}, {
			preauthCatalogue: true, preauthCapability: true, denied: AHP_AUTH_REQUIRED, authenticatedCatalogue: true,
			calls: ['extensions/cloneProject', 'extensions/listProjects', 'extensions/getPlan'],
			passiveDenied: Array(5).fill(JsonRpcErrorCodes.InvalidRequest), actions: [projectedAction, projectedAction], secret: true,
			reconnectedCatalogue: true, reconnectedSecret: true,
			hostConfigPreserved: true, localProjectActions: 0,
			replay: [{ ...readyAction, config: { ...hostConfig?.values, copilot: { token: 'host-secret', projects: [{ ...project, status: 'ready' }] } }, replace: true }],
		});
	});

	suite('Mission Control session configuration', () => {
		function sessionSchema() {
			const schema = platformSessionSchema.toProtocol();
			return {
				...schema,
				properties: {
					...schema.properties,
					isolation: { type: 'string' as const, title: 'Isolation', enum: ['folder', 'worktree'], default: 'worktree', sessionMutable: false },
					branch: { type: 'string' as const, title: 'Branch', enum: ['main'], default: 'main', enumDynamic: true, sessionMutable: false },
				},
			};
		}

		function createRelay() {
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { sessionConfigAdapter: missionControlSessionConfigAdapter },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const connect = () => {
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mc-config', false));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				return transport;
			};
			const transport = connect();
			transport.simulateMessage(request(1, 'initialize', { clientId: 'mc-config', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [sessionUri] }));
			return { scopedHandler, transport, connect };
		}

		function result<T>(transport: MockProtocolTransport, id: number): T {
			const response = findResponse(transport.sent, id);
			assert.ok(response && hasKey(response, { result: true }));
			return response.result as T;
		}

		setup(() => {
			stateManager.createSession(makeSessionSummary());
			stateManager.setSessionConfig(sessionUri, { schema: sessionSchema(), values: { autoApprove: 'default', mode: 'plan', isolation: 'worktree', branch: 'main' } });
		});

		test('resolves the complete Copilot Host axes and translates creation and completion inputs', async () => {
			const configs: (Record<string, unknown> | undefined)[] = [];
			const resolve = sinon.stub(agentService, 'resolveSessionConfig').callsFake(async params => {
				configs.push(params.config);
				return { schema: sessionSchema(), values: { autoApprove: 'default', mode: 'interactive', ...params.config } };
			});
			const completions = sinon.stub(agentService, 'sessionConfigCompletions').resolves({ items: [] });
			disposables.add(toDisposable(() => { resolve.restore(); completions.restore(); }));
			const { scopedHandler, transport } = createRelay();
			const native = connectClient('native-config');
			const config = { approvalMode: 'assisted', mode: 'plan', target: 'workspace', baseBranch: 'release/mobile' };
			const nativeConfig = { autoApprove: 'assisted', mode: 'plan', isolation: 'folder', branch: 'release/mobile' };
			const localConfig = { autoApprove: 'default', mode: 'plan', isolation: 'worktree', branch: 'main' };
			transport.simulateMessage(request(2, 'resolveSessionConfig', { provider: 'copilotcli', config }));
			transport.simulateMessage(request(3, 'createSession', { channel: 'copilot:/mc-config-created', provider: 'copilotcli', config }));
			transport.simulateMessage(request(4, 'sessionConfigCompletions', { provider: 'copilotcli', config, property: 'approvalMode' }));
			transport.simulateMessage(request(5, 'sessionConfigCompletions', { provider: 'copilotcli', config, property: 'baseBranch', query: 'release', _meta: { 'vscode.branchCreationSources': true } }));
			transport.simulateMessage(request(6, 'createSession', { channel: 'copilot:/mc-worktree-created', provider: 'copilotcli', config: { target: 'worktree', baseBranch: 'release/isolated' } }));
			transport.simulateMessage(request(7, 'createSession', { channel: 'copilot:/mc-legacy-created', provider: 'copilotcli', config: { isolation: 'folder', branch: 'main' } }));
			native.simulateMessage(request(2, 'resolveSessionConfig', { provider: 'copilotcli', config: localConfig }));
			await Promise.all([scopedHandler.whenIdle(), handler.whenIdle()]);
			const wire = result<ResolveSessionConfigResult>(transport, 2);
			const local = result<ResolveSessionConfigResult>(native, 2);
			assert.deepStrictEqual({
				approvalEnum: wire.schema.properties.approvalMode.enum,
				approvalDefault: wire.schema.properties.approvalMode.default,
				mutable: wire.schema.properties.approvalMode.sessionMutable,
				mode: wire.schema.properties.mode,
				values: wire.values,
				nativeKey: wire.schema.properties.autoApprove,
				target: wire.schema.properties.target,
				baseBranch: wire.schema.properties.baseBranch,
				nativeWorkspaceKeys: [wire.schema.properties.isolation, wire.schema.properties.branch],
				received: configs,
				created: agentService.createSessionConfigs.map(session => session?.config),
				completion: completions.firstCall.args[0],
				branchCompletion: completions.secondCall.args[0],
				localValues: local.values,
				localSchema: local.schema,
			}, {
				approvalEnum: ['manual', 'assisted', 'allow-all'], approvalDefault: 'manual', mutable: true,
				mode: platformSessionSchema.definition.mode.protocol,
				values: config, nativeKey: undefined,
				target: { ...sessionSchema().properties.isolation, enum: ['workspace', 'worktree'] },
				baseBranch: sessionSchema().properties.branch,
				nativeWorkspaceKeys: [undefined, undefined],
				received: [nativeConfig, localConfig],
				created: [nativeConfig, { isolation: 'worktree', branch: 'release/isolated' }, { isolation: 'folder', branch: 'main' }],
				completion: { provider: 'copilotcli', workingDirectory: undefined, config: nativeConfig, property: 'autoApprove', query: undefined },
				branchCompletion: { provider: 'copilotcli', workingDirectory: undefined, config: nativeConfig, property: 'branch', query: 'release', _meta: { 'vscode.branchCreationSources': true } },
				localValues: localConfig, localSchema: sessionSchema(),
			});
		});

		test('projects initial, subscribed and reconnected state and echoes changes to both clients', async () => {
			const { scopedHandler, transport, connect } = createRelay();
			const local = connectClient('native-observer', [sessionUri]);
			await Promise.all([scopedHandler.whenIdle(), handler.whenIdle()]);
			const initial = result<InitializeResult>(transport, 1).snapshots?.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState;
			transport.simulateMessage(request(2, 'subscribe', { channel: sessionUri }));
			await scopedHandler.whenIdle();
			const subscribed = result<SubscribeResult>(transport, 2).snapshot?.state as SessionState;
			local.sent.length = 0;
			transport.sent.length = 0;
			transport.simulateMessage(request(3, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionConfigChanged, config: { approvalMode: 'allow-all', mode: 'autopilot' } } }));
			await scopedHandler.whenIdle();
			const changes = findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action);
			const localChanges = findNotifications(local.sent, 'action').map(message => (message.params as ActionEnvelope).action);
			transport.simulateClose();
			const lastSeen = stateManager.serverSeq;
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionConfigChanged, config: { autoApprove: 'assisted', mode: 'plan', branch: 'release/mobile' } });
			const replayTransport = connect();
			replayTransport.simulateMessage(request(4, 'reconnect', { clientId: 'mc-config', lastSeenServerSeq: lastSeen, subscriptions: [sessionUri] }));
			await scopedHandler.whenIdle();
			const replay = result<ReconnectResult>(replayTransport, 4);
			replayTransport.simulateClose();
			const snapshotTransport = connect();
			snapshotTransport.simulateMessage(request(5, 'reconnect', { clientId: 'mc-config', lastSeenServerSeq: -1, subscriptions: [sessionUri] }));
			await scopedHandler.whenIdle();
			const refreshed = result<ReconnectResult>(snapshotTransport, 5);
			const refreshedState = refreshed.type === 'snapshot' ? refreshed.snapshots.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState : undefined;
			assert.deepStrictEqual({
				initial: initial.config?.values,
				subscribe: subscribed.config?.values,
				approvalEnum: subscribed.config?.schema.properties.approvalMode.enum,
				modeEnum: subscribed.config?.schema.properties.mode.enum,
				targetEnum: subscribed.config?.schema.properties.target.enum,
				baseBranch: subscribed.config?.schema.properties.baseBranch,
				changes, localChanges,
				replay: replay.type === 'replay' ? replay.actions.map(envelope => envelope.action) : replay.type,
				refreshed: refreshedState?.config?.values,
				nativeState: stateManager.getSessionState(sessionUri)?.config?.values,
			}, {
				initial: { approvalMode: 'manual', mode: 'plan', target: 'worktree', baseBranch: 'main' },
				subscribe: { approvalMode: 'manual', mode: 'plan', target: 'worktree', baseBranch: 'main' },
				approvalEnum: ['manual', 'assisted', 'allow-all'],
				modeEnum: ['interactive', 'plan', 'autopilot'],
				targetEnum: ['workspace', 'worktree'],
				baseBranch: sessionSchema().properties.branch,
				changes: [{ type: ActionType.SessionConfigChanged, config: { approvalMode: 'allow-all', mode: 'autopilot' } }],
				localChanges: [{ type: ActionType.SessionConfigChanged, config: { autoApprove: 'autoApprove', mode: 'autopilot' } }],
				replay: [{ type: ActionType.SessionConfigChanged, config: { approvalMode: 'assisted', mode: 'plan', baseBranch: 'release/mobile' } }],
				refreshed: { approvalMode: 'assisted', mode: 'plan', target: 'worktree', baseBranch: 'release/mobile' },
				nativeState: { autoApprove: 'assisted', mode: 'plan', isolation: 'worktree', branch: 'release/mobile' },
			});
		});

		test('translates a chat\'s own values in its snapshot and its config changes', async () => {
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatConfigChanged, config: { autoApprove: 'assisted' } });
			const { scopedHandler, transport } = createRelay();
			const local = connectClient('native-chat-observer', [defaultChatUri]);
			transport.simulateMessage(request(2, 'subscribe', { channel: defaultChatUri }));
			await Promise.all([scopedHandler.whenIdle(), handler.whenIdle()]);
			const subscribed = result<SubscribeResult>(transport, 2).snapshot?.state as ChatState;
			local.sent.length = 0;
			transport.sent.length = 0;
			transport.simulateMessage(request(3, 'dispatchAction', { channel: defaultChatUri, clientSeq: 1, action: { type: ActionType.ChatConfigChanged, config: { approvalMode: 'allow-all' } } }));
			await scopedHandler.whenIdle();

			assert.deepStrictEqual({
				subscribed: subscribed.config?.values,
				changes: findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action),
				localChanges: findNotifications(local.sent, 'action').map(message => (message.params as ActionEnvelope).action),
				nativeState: stateManager.getChatConfig(defaultChatUri)?.values,
			}, {
				subscribed: { approvalMode: 'assisted' },
				changes: [{ type: ActionType.ChatConfigChanged, config: { approvalMode: 'allow-all' } }],
				localChanges: [{ type: ActionType.ChatConfigChanged, config: { autoApprove: 'autoApprove' } }],
				nativeState: { autoApprove: 'autoApprove' },
			});
		});

		test('rejects invalid approval preferences at resolution, creation and dispatch', async () => {
			const { scopedHandler, transport } = createRelay();
			transport.simulateMessage(request(2, 'resolveSessionConfig', { config: { approvalMode: 'autopilot' } }));
			transport.simulateMessage(request(3, 'createSession', { channel: 'copilot:/invalid-config', config: { approvalMode: true } }));
			transport.simulateMessage(request(4, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionConfigChanged, config: { approvalMode: 'manual', autoApprove: 'autoApprove' } } }));
			await scopedHandler.whenIdle();
			const rejections = findNotifications(transport.sent, 'action').map(message => message.params as ActionEnvelope);
			assert.deepStrictEqual({
				errors: [2, 3].map(id => {
					const response = findResponse(transport.sent, id);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
				rejections: rejections.map(envelope => ({ reason: envelope.rejectionReason, config: envelope.action.type === ActionType.SessionConfigChanged ? envelope.action.config : undefined })),
				created: agentService.createSessionConfigs,
				dispatched: agentService.handledActions,
				values: stateManager.getSessionState(sessionUri)?.config?.values,
			}, {
				errors: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
				rejections: [{ reason: 'approvalMode and autoApprove must select the same approval behavior', config: { approvalMode: 'manual', autoApprove: 'autoApprove' } }],
				created: [], dispatched: [], values: { autoApprove: 'default', mode: 'plan', isolation: 'worktree', branch: 'main' },
			});
		});

		test('projects approval reports in resolution, snapshots, live updates and replay without changing native clients', async () => {
			const schema = sessionSchema();
			const nativeValues = { autoApprove: 'assisted', effectiveApprovalMode: 'default', availableApprovalModes: ['default', 'assisted', 'autoApprove'] };
			const wireValues = { approvalMode: 'assisted', effectiveApprovalMode: 'manual', availableApprovalModes: ['manual', 'assisted', 'allow-all'] };
			const config: ResolveSessionConfigResult = {
				schema: {
					...schema,
					properties: {
						...schema.properties,
						effectiveApprovalMode: { type: 'string', title: 'Effective approvals', readOnly: true },
						availableApprovalModes: { type: 'array', title: 'Available approvals', readOnly: true },
					},
				},
				values: nativeValues,
			};
			stateManager.setSessionConfig(sessionUri, config);
			const resolve = sinon.stub(agentService, 'resolveSessionConfig').resolves(config);
			disposables.add(toDisposable(() => resolve.restore()));
			const { scopedHandler, transport, connect } = createRelay();
			const local = connectClient('native-approval-reports', [sessionUri]);
			transport.simulateMessage(request(2, 'resolveSessionConfig', { provider: 'copilotcli' }));
			transport.simulateMessage(request(3, 'subscribe', { channel: sessionUri }));
			await Promise.all([scopedHandler.whenIdle(), handler.whenIdle()]);
			const initial = result<InitializeResult>(transport, 1).snapshots?.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState;
			const subscribed = result<SubscribeResult>(transport, 3).snapshot?.state as SessionState;
			const localInitial = result<InitializeResult>(local, 1).snapshots?.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState;
			const resolved = result<ResolveSessionConfigResult>(transport, 2);
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionConfigChanged, config: nativeValues });
			transport.sent.length = 0;
			local.sent.length = 0;
			const reports = { effectiveApprovalMode: 'autoApprove', availableApprovalModes: ['default', 'autoApprove'] };
			const wireReports = { effectiveApprovalMode: 'allow-all', availableApprovalModes: ['manual', 'allow-all'] };
			const action = { type: ActionType.SessionConfigChanged as const, config: reports };
			const lastSeen = stateManager.serverSeq;
			stateManager.dispatchServerAction(sessionUri, action);
			const changes = findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action);
			const localChanges = findNotifications(local.sent, 'action').map(message => (message.params as ActionEnvelope).action);
			transport.simulateClose();
			const replayTransport = connect();
			replayTransport.simulateMessage(request(4, 'reconnect', { clientId: 'mc-config', lastSeenServerSeq: lastSeen, subscriptions: [sessionUri] }));
			await scopedHandler.whenIdle();
			const replay = result<ReconnectResult>(replayTransport, 4);
			replayTransport.simulateClose();
			const snapshotTransport = connect();
			snapshotTransport.simulateMessage(request(5, 'reconnect', { clientId: 'mc-config', lastSeenServerSeq: -1, subscriptions: [sessionUri] }));
			await scopedHandler.whenIdle();
			const refreshed = result<ReconnectResult>(snapshotTransport, 5);
			const refreshedState = refreshed.type === 'snapshot' ? refreshed.snapshots.find(snapshot => snapshot.resource === sessionUri)?.state as SessionState : undefined;
			const wireAction = { ...action, config: wireReports };
			assert.deepStrictEqual({
				resolved: resolved.values,
				initial: initial.config?.values,
				subscribed: subscribed.config?.values,
				localInitial: localInitial.config?.values,
				changes, localChanges,
				replay: replay.type === 'replay' ? replay.actions.map(envelope => envelope.action) : replay.type,
				refreshed: refreshedState?.config?.values,
				nativeState: stateManager.getSessionState(sessionUri)?.config?.values,
			}, {
				resolved: wireValues,
				initial: wireValues, subscribed: wireValues, localInitial: nativeValues,
				changes: [wireAction], localChanges: [action],
				replay: [wireAction],
				refreshed: { ...wireValues, ...wireReports },
				nativeState: { ...nativeValues, ...reports },
			});
		});

		test('rejects invalid workspace preferences at resolution, creation, completions and dispatch', async () => {
			const { scopedHandler, transport } = createRelay();
			transport.simulateMessage(request(2, 'resolveSessionConfig', { config: { target: 'folder' } }));
			transport.simulateMessage(request(3, 'createSession', { channel: 'copilot:/invalid-workspace-config', config: { baseBranch: true } }));
			transport.simulateMessage(request(4, 'sessionConfigCompletions', { property: 'baseBranch', config: { baseBranch: 'main', branch: 'release' } }));
			const config = { target: 'workspace', isolation: 'worktree' };
			transport.simulateMessage(request(5, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionConfigChanged, config } }));
			await scopedHandler.whenIdle();
			const rejections = findNotifications(transport.sent, 'action').map(message => message.params as ActionEnvelope);
			assert.deepStrictEqual({
				errors: [2, 3, 4].map(id => {
					const response = findResponse(transport.sent, id);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
				rejections: rejections.map(envelope => ({ reason: envelope.rejectionReason, config: envelope.action.type === ActionType.SessionConfigChanged ? envelope.action.config : undefined })),
				created: agentService.createSessionConfigs,
				dispatched: agentService.handledActions,
				values: stateManager.getSessionState(sessionUri)?.config?.values,
			}, {
				errors: Array(3).fill(JsonRpcErrorCodes.InvalidParams),
				rejections: [{ reason: 'target and isolation must select the same workspace isolation', config }],
				created: [], dispatched: [], values: { autoApprove: 'default', mode: 'plan', isolation: 'worktree', branch: 'main' },
			});
		});
	});

	test('MC plan access denies distinct case-variant requested files and session directories', async function () {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-plan-case-grants-'));
		try {
			const workspace = join(path, 'workspace');
			const owner = join(path, 'session-state', 'native-backing');
			const variantOwner = join(path, 'session-state', 'NATIVE-BACKING');
			await Promise.all([mkdir(workspace), mkdir(owner, { recursive: true })]);
			const plan = URI.file(join(owner, 'plan.md'));
			const variantPlan = URI.file(join(owner, 'PLAN.md'));
			const variantDirectoryPlan = URI.file(join(variantOwner, 'plan.md'));
			await writeFile(plan.fsPath, '# Owned plan');
			try {
				await writeFile(variantPlan.fsPath, 'private case-variant file', { flag: 'wx' });
				await mkdir(variantOwner);
				await writeFile(variantDirectoryPlan.fsPath, 'private case-variant directory');
			} catch (error) {
				if (hasKey(error, { code: true }) && error.code === 'EEXIST') {
					this.skip();
				}
				throw error;
			}

			stateManager.createSession(makeSessionSummary());
			const chat = buildDefaultChatUri(sessionUri);
			agentService.getSessionPlanFile = () => plan;
			agentService.resourceRead = async uri => ({ data: await readFile(uri.fsPath, 'utf8'), encoding: ContentEncoding.Utf8 });
			stateManager.dispatchServerAction(chat, chatTurnStarted('case-plan-turn', 'Plan a change', '2026-10-08T20:00:00.000Z'));
			const inputRequest: ChatInputRequestWithPlanReview = {
				id: 'case-plan-review',
				planReview: { title: 'Review Plan', content: 'Summary', actions: [{ id: 'implement', label: 'Implement Plan' }], canProvideFeedback: true, answerQuestionId: 'choice', planUri: plan.toString() },
			};
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatInputRequested, request: inputRequest });
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { allowExtensionMethods: false, relayResourceRoots: () => [workspace] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'case-plan-lane', false));
			transport.relayAuthenticated = true;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'case-plan-lane', protocolVersions: [PROTOCOL_VERSION] }));
			for (const [index, uri] of [plan, variantPlan, variantDirectoryPlan].entries()) {
				transport.simulateMessage(request(index + 2, 'resourceRead', { uri: uri.toString() }));
			}
			await scopedHandler.whenIdle();
			assert.deepStrictEqual([2, 3, 4].map(id => {
				const response = findResponse(transport.sent, id);
				return response && hasKey(response, { result: true }) ? response.result
					: response && hasKey(response, { error: true }) ? response.error.code : undefined;
			}), [{ data: '# Owned plan', encoding: ContentEncoding.Utf8 }, AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied]);
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('MC plan access is bound to the published review, provider backing and pending write lifetime', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-plan-grants-'));
		try {
			const workspace = join(path, 'workspace');
			const storage = join(path, 'session-state');
			const owner = join(storage, 'native-backing');
			const other = join(storage, 'unrelated-session');
			await Promise.all([mkdir(workspace), mkdir(owner, { recursive: true }), mkdir(other, { recursive: true })]);
			const plan = URI.file(join(owner, 'plan.md'));
			const privateFile = URI.file(join(owner, 'events.jsonl'));
			const otherPlan = URI.file(join(other, 'plan.md'));
			await Promise.all([writeFile(plan.fsPath, '# Full plan'), writeFile(privateFile.fsPath, 'private'), writeFile(otherPlan.fsPath, 'unrelated')]);
			stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [URI.file(workspace).toString()] });
			const chat = buildChatUri(sessionUri, 'opaque-peer');
			stateManager.addChat(sessionUri, chat, creationTimeChatStorageResource(sessionUri, chat, buildDefaultChatUri(sessionUri)));
			agentService.getSessionPlanFile = (session, resource) => session.toString() === sessionUri && resource.toString() === chat ? plan : undefined;
			agentService.resourceRead = async uri => ({ data: await readFile(uri.fsPath, 'utf8'), encoding: ContentEncoding.Utf8 });
			agentService.resourceResolve = async params => ({ uri: params.uri, type: ResourceType.File });
			agentService.resourceWrite = async params => {
				await writeFile(URI.parse(params.uri).fsPath, params.data);
				return {};
			};
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay, { allowExtensionMethods: false, relayResourceRoots: () => [workspace] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'plan-lane', false));
			transport.relayAuthenticated = true;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'plan-lane', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, 'resourceRead', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			assert.deepStrictEqual(findResponse(transport.sent, 2), {
				jsonrpc: '2.0', id: 2, error: { code: AhpErrorCodes.PermissionDenied, message: 'Resource is outside the host workspace grants' },
			});
			stateManager.dispatchServerAction(chat, chatTurnStarted('plan-turn', 'Plan a change', '2026-10-06T19:00:00.000Z'));
			const publish = (id: string, uri: URI, canProvideFeedback = true) => {
				const inputRequest: ChatInputRequestWithPlanReview = {
					id,
					planReview: { title: 'Review Plan', content: 'Summary', actions: [{ id: 'implement', label: 'Implement Plan' }], canProvideFeedback, answerQuestionId: 'choice', planUri: uri.toString() },
				};
				stateManager.dispatchServerAction(chat, { type: ActionType.ChatInputRequested, request: inputRequest });
			};
			publish('review', plan);
			publish('forged-owner', otherPlan);
			transport.simulateMessage(request(3, 'resourceRead', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			assert.deepStrictEqual(findResponse(transport.sent, 3), {
				jsonrpc: '2.0', id: 3, result: { data: '# Full plan', encoding: ContentEncoding.Utf8 },
			});
			const cases = [
				{ method: 'resourceRead', uri: plan.toString(), allowed: true },
				{ method: 'resourceResolve', uri: plan.toString(), allowed: true },
				{ method: 'resourceWrite', uri: plan.toString(), allowed: true },
				{ method: 'resourceRead', uri: privateFile.toString(), allowed: false },
				{ method: 'resourceWrite', uri: privateFile.toString(), allowed: false },
				{ method: 'resourceRead', uri: otherPlan.toString(), allowed: false },
				{ method: 'resourceRead', uri: URI.file(owner).toString(), allowed: false },
				{ method: 'resourceList', uri: URI.file(owner).toString(), allowed: false },
				{ method: 'resourceList', uri: plan.toString(), allowed: false },
				{ method: 'resourceDelete', uri: plan.toString(), allowed: false },
				{ method: 'resourceMkdir', uri: plan.toString(), allowed: false },
				{ method: 'resourceRead', uri: plan.with({ query: 'forged=1' }).toString(), allowed: false },
				{ method: 'resourceRead', uri: plan.with({ fragment: 'forged' }).toString(), allowed: false },
				{ method: 'resourceRead', uri: plan.with({ authority: 'unrelated-host' }).toString(), allowed: false },
				{ method: 'resourceRead', uri: plan.with({ path: `${plan.path}/child` }).toString(), allowed: false },
				{ method: 'resourceRead', uri: plan.with({ path: `${URI.file(owner).path}/../unrelated-session/plan.md` }).toString(), allowed: false },
				{ method: 'resourceCopy', uri: plan.toString(), allowed: false },
			];
			for (const [index, item] of cases.entries()) {
				transport.simulateMessage(request(index + 10, item.method, { uri: item.uri, source: item.uri, destination: URI.file(join(workspace, 'copy.md')).toString(), data: '# Edited full plan', encoding: ContentEncoding.Utf8 }));
			}
			await scopedHandler.whenIdle();
			assert.deepStrictEqual(cases.map((item, index) => {
				const result = findResponse(transport.sent, index + 10);
				return { method: item.method, uri: item.uri, code: result && hasKey(result, { error: true }) ? result.error.code : 0 };
			}), cases.map(item => ({ method: item.method, uri: item.uri, code: item.allowed ? 0 : AhpErrorCodes.PermissionDenied })));
			assert.strictEqual(await readFile(plan.fsPath, 'utf8'), '# Edited full plan');
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatInputCompleted, requestId: 'review', response: ChatInputResponseKind.Accept });
			transport.simulateMessage(request(40, 'resourceRead', { uri: plan.toString() }));
			transport.simulateMessage(request(41, 'resourceWrite', { uri: plan.toString(), data: 'forbidden', encoding: ContentEncoding.Utf8 }));
			await scopedHandler.whenIdle();
			assert.deepStrictEqual([40, 41].map(id => {
				const response = findResponse(transport.sent, id);
				return response && hasKey(response, { error: true }) ? response.error.code : 0;
			}), [0, AhpErrorCodes.PermissionDenied]);
			publish('rejected-review', plan);
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatInputCompleted, requestId: 'rejected-review', response: ChatInputResponseKind.Decline });
			transport.simulateMessage(request(44, 'resourceWrite', { uri: plan.toString(), data: 'forbidden', encoding: ContentEncoding.Utf8 }));
			await scopedHandler.whenIdle();
			const rejectedWrite = findResponse(transport.sent, 44);
			assert.strictEqual(rejectedWrite && hasKey(rejectedWrite, { error: true }) ? rejectedWrite.error.code : undefined, AhpErrorCodes.PermissionDenied);
			publish('read-only-review', plan, false);
			transport.simulateMessage(request(47, 'resourceWrite', { uri: plan.toString(), data: 'forbidden', encoding: ContentEncoding.Utf8 }));
			await scopedHandler.whenIdle();
			const readOnlyWrite = findResponse(transport.sent, 47);
			assert.strictEqual(readOnlyWrite && hasKey(readOnlyWrite, { error: true }) ? readOnlyWrite.error.code : undefined, AhpErrorCodes.PermissionDenied);
			await rm(plan.fsPath);
			await symlink(privateFile.fsPath, plan.fsPath, process.platform === 'win32' ? 'junction' : 'file');
			transport.simulateMessage(request(42, 'resourceRead', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			const redirectedPlan = findResponse(transport.sent, 42);
			assert.strictEqual(redirectedPlan && hasKey(redirectedPlan, { error: true }) ? redirectedPlan.error.code : undefined, AhpErrorCodes.PermissionDenied);
			await rm(owner, { recursive: true });
			await symlink(other, owner, process.platform === 'win32' ? 'junction' : 'dir');
			transport.simulateMessage(request(43, 'resourceRead', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			const redirectedDirectory = findResponse(transport.sent, 43);
			assert.strictEqual(redirectedDirectory && hasKey(redirectedDirectory, { error: true }) ? redirectedDirectory.error.code : undefined, AhpErrorCodes.PermissionDenied);
			await rm(owner);
			await mkdir(plan.fsPath, { recursive: true });
			transport.simulateMessage(request(45, 'resourceResolve', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			const planDirectory = findResponse(transport.sent, 45);
			assert.strictEqual(planDirectory && hasKey(planDirectory, { error: true }) ? planDirectory.error.code : undefined, AhpErrorCodes.PermissionDenied);
			await rm(plan.fsPath, { recursive: true });
			await writeFile(plan.fsPath, '# Full plan');
			stateManager.deleteSession(sessionUri);
			transport.simulateMessage(request(46, 'resourceRead', { uri: plan.toString() }));
			await scopedHandler.whenIdle();
			const retiredPlan = findResponse(transport.sent, 46);
			assert.strictEqual(retiredPlan && hasKey(retiredPlan, { error: true }) ? retiredPlan.error.code : undefined, AhpErrorCodes.PermissionDenied);
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('MC built-in skill sources allow exact reads without filesystem grants, not writes or other resources', async () => {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: false, relayResourceRoots: () => [] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'builtin-skills', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'builtin-skills', protocolVersions: [PROTOCOL_VERSION] }));
		const provider = new CopilotBuiltinSkillResourceProvider();
		const reads: string[] = [];
		agentService.resourceRead = uri => {
			reads.push(uri.toString());
			return provider.read(uri, ContentEncoding.Utf8);
		};
		const resources = [
			'agent-builtin-skill:/troubleshoot/SKILL.md',
			'agent-builtin-skill:/model-router/SKILL.md',
			'agent-builtin:/skill/troubleshoot',
			'agent-builtin:/skill/model-router',
		];
		const cases = [
			...resources.map(uri => ({ method: 'resourceRead', uri, expected: 'source' })),
			...['resourceWrite', 'resourceDelete', 'resourceMkdir', 'resourceRequest', 'resourceResolve', 'resourceList', 'createResourceWatch', 'resourceCopy', 'resourceMove'].map(method =>
			({ method, uri: resources[0], expected: AhpErrorCodes.PermissionDenied })),
			...[
				'agent-builtin-skill:/unknown/SKILL.md',
				'agent-builtin-skill://other/troubleshoot/SKILL.md',
				'agent-builtin-skill:/troubleshoot/SKILL.md?other=1',
				'agent-builtin-skill:/troubleshoot/SKILL.md/child',
				'agent-builtin:/skill/unknown',
				'agent-builtin:/skills',
				'file:///private/secret',
			].map(uri => ({ method: 'resourceRead', uri, expected: AhpErrorCodes.PermissionDenied })),
		];
		const results = [];
		const expected = [];
		for (const [index, item] of cases.entries()) {
			const id = index + 2;
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, item.method, { uri: item.uri, source: item.uri, destination: item.uri, data: 'overwrite', encoding: ContentEncoding.Utf8, write: true }));
			const message = await response;
			results.push(hasKey(message, { error: true }) ? message.error.code
				: hasKey(message, { result: true }) ? message.result : undefined);
			expected.push(item.expected === 'source' ? await provider.read(URI.parse(item.uri), ContentEncoding.Utf8) : item.expected);
		}
		assert.deepStrictEqual({ results, reads }, { results: expected, reads: resources });
	});

	test('MC MCP app resources route to their owning provider without filesystem grants', async () => {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: false, relayResourceRoots: () => [] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'mcp-lane', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'mcp-lane', protocolVersions: [PROTOCOL_VERSION] }));
		const channel = 'mcp://copilotcli/ahp-chat%3A%2F%2Fdefault%2Fsession/github-mcp-server';
		const uri = 'ui://github-mcp-server/get-me';
		const calls: { channel: string; method: string; params: Record<string, unknown> | undefined }[] = [];
		const resource = { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<html>GitHub profile</html>' }] };
		agentService.handleMcpRequest = async (channel, method, params) => {
			calls.push({ channel, method, params });
			if (method === 'resources/read') {
				if (params?.uri !== uri) {
					throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'MCP app resource is not allowed');
				}
				return resource;
			}
			if (method === 'resources/list') {
				return { resources: [{ uri }] };
			}
			if (method === 'resources/templates/list') {
				return { resourceTemplates: [] };
			}
			throw new Error(`Method not found: ${method}`);
		};
		const cases = [
			{ method: 'resources/read', params: { channel, uri }, result: resource },
			{ method: 'resources/read', params: { channel, uri }, result: resource },
			{ method: 'resources/list', params: { channel }, result: { resources: [{ uri }] } },
			{ method: 'resources/templates/list', params: { channel }, result: { resourceTemplates: [] } },
			{ method: 'resources/read', params: { channel, uri: 'file:///private/secret' }, error: AhpErrorCodes.PermissionDenied },
			{ method: 'resources/read', params: { channel, uri: 'ui://other-server/private' }, error: AhpErrorCodes.PermissionDenied },
			{ method: 'resources/delete', params: { channel, uri }, error: JsonRpcErrorCodes.MethodNotFound },
			{ method: 'resources/read', params: { channel, uri }, result: resource },
		];
		const results = [];
		for (const [index, item] of cases.entries()) {
			const id = index + 2;
			const response = waitForResponse(transport, id);
			transport.simulateMessage(request(id, item.method, item.params));
			const message = await response;
			results.push(isJsonRpcResponse(message) && hasKey(message, { error: true }) ? { error: message.error.code } : { result: isJsonRpcResponse(message) && hasKey(message, { result: true }) ? message.result : undefined });
		}
		assert.deepStrictEqual({ calls, results }, {
			calls: cases.map(item => ({ channel, method: item.method, params: item.params })),
			results: cases.map(item => item.error === undefined ? { result: item.result } : { error: item.error }),
		});
	});

	test('MC MCP channel cannot bypass relay authentication, passive restrictions or filesystem grants', async () => {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: false, relayResourceRoots: () => [] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		let mcpCalls = 0;
		let fileReads = 0;
		agentService.handleMcpRequest = async () => { mcpCalls++; return {}; };
		agentService.resourceRead = async () => { fileReads++; return { data: 'private', encoding: ContentEncoding.Utf8 }; };
		const channel = 'mcp://copilotcli/session/github-mcp-server';
		const cases = [
			{ authenticated: false, passive: false, method: 'resources/read', uri: 'ui://github-mcp-server/get-me', error: AHP_AUTH_REQUIRED },
			{ authenticated: true, passive: true, method: 'resources/read', uri: 'ui://github-mcp-server/get-me', error: JsonRpcErrorCodes.InvalidRequest },
			...['resourceRead', 'resourceResolve', 'resourceWrite', 'resourceDelete', 'resourceMkdir', 'resourceRequest', 'resourceList', 'createResourceWatch'].map(method =>
			({ authenticated: true, passive: false, method, uri: 'file:///private/secret', error: AhpErrorCodes.PermissionDenied })),
			{ authenticated: true, passive: false, method: 'resourceRead', uri: 'ui://github-mcp-server/get-me', error: AhpErrorCodes.PermissionDenied },
		];
		const errors = [];
		for (const [index, item] of cases.entries()) {
			const clientId = `denied-mcp-${index}`;
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, item.passive));
			transport.relayAuthenticated = item.authenticated;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, item.method, { channel, uri: item.uri }));
			const message = await response;
			errors.push(isJsonRpcResponse(message) && hasKey(message, { error: true }) ? message.error.code : undefined);
		}
		assert.deepStrictEqual({ errors, mcpCalls, fileReads }, { errors: cases.map(item => item.error), mcpCalls: 0, fileReads: 0 });
	});

	test('MC session creation uses the granted default directory without overriding explicit directories', async () => {
		const directory = await mkdtemp(join(process.cwd(), '.build', 'mission-control-default-directory-'));
		try {
			const workspace = join(directory, 'workspace');
			const explicit = join(directory, 'explicit');
			const outside = join(directory, 'outside');
			await Promise.all([mkdir(workspace), mkdir(explicit), mkdir(outside)]);
			const escape = join(workspace, 'escape');
			await symlink(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
			const workspaceUri = URI.file(workspace).toString();
			const explicitUri = URI.file(explicit).toString();
			const outsideUri = URI.file(outside).toString();
			const cases: { name: string; defaultDirectory?: string; workingDirectories?: string[]; allowed: boolean; relay?: boolean; passive?: boolean }[] = [
				{ name: 'omitted', defaultDirectory: workspaceUri, allowed: true },
				{ name: 'empty', defaultDirectory: workspaceUri, workingDirectories: [], allowed: true },
				{ name: 'explicit', defaultDirectory: workspaceUri, workingDirectories: [explicitUri], allowed: true },
				{ name: 'explicit-denied', defaultDirectory: workspaceUri, workingDirectories: [outsideUri], allowed: false },
				{ name: 'default-denied', defaultDirectory: outsideUri, allowed: false },
				{ name: 'default-symlink', defaultDirectory: URI.file(escape).toString(), allowed: false },
				{ name: 'no-default', allowed: false },
				{ name: 'passive', defaultDirectory: workspaceUri, passive: true, allowed: false },
				{ name: 'non-relay', defaultDirectory: workspaceUri, relay: false, allowed: true },
			];
			const results = [];
			for (const item of cases) {
				const relay = disposables.add(new MockProtocolServer());
				const scopedHandler = disposables.add(new ProtocolServerHandler(
					agentService, stateManager, relay,
					{ allowExtensionMethods: false, relayRootMeta: {}, relayResourceRoots: () => [workspace, explicit], defaultDirectory: item.defaultDirectory },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const clientId = `default-directory-${item.name}`;
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, item.relay === false ? undefined : clientId, item.passive ?? false));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
				const createdBefore = agentService.createSessionConfigs.length;
				transport.simulateMessage(request(2, 'createSession', {
					channel: `copilot:/${item.name}`, provider: 'copilot', workingDirectories: item.workingDirectories,
				}));
				await scopedHandler.whenIdle();
				const response = findResponse(transport.sent, 2);
				const created = agentService.createSessionConfigs.length > createdBefore ? agentService.createSessionConfigs.at(-1) : undefined;
				results.push({
					name: item.name,
					allowed: !!response && hasKey(response, { result: true }),
					error: response && hasKey(response, { error: true }) ? response.error.code : undefined,
					directories: created?.workingDirectories?.map(uri => uri.toString()),
				});
			}
			assert.deepStrictEqual(results, cases.map(item => ({
				name: item.name,
				allowed: item.allowed,
				error: item.allowed ? undefined : item.passive ? JsonRpcErrorCodes.InvalidRequest : AhpErrorCodes.PermissionDenied,
				directories: item.allowed && item.relay !== false ? item.workingDirectories?.length ? item.workingDirectories : [workspaceUri] : undefined,
			})));
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test('relay content of a chat stored in another session\'s database follows the chat\'s current owner (Block 4)', async () => {
		const target = URI.from({ scheme: 'copilot', path: '/move-target' }).toString();
		stateManager.createSession(makeSessionSummary(target));
		// A chat recorded as storing in a session that ended (a moved single-chat session's default chat).
		const endedStorage = 'copilot:/ended-session';
		const moved = buildChatUri(target, 'moved');
		stateManager.addChat(target, moved, endedStorage);
		const relay = disposables.add(new MockProtocolServer());
		const scopedHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ allowExtensionMethods: false, relayResourceRoots: () => [] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'storage-lane', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'storage-lane', protocolVersions: [PROTOCOL_VERSION] }));
		agentService.resourceRead = async uri => ({ data: uri.toString(), encoding: ContentEncoding.Utf8 });
		const cases = [
			{ id: 2, uri: buildSessionDbUri(endedStorage, 'tool-call', '/file', 'before') },
			{ id: 3, uri: buildSessionDbUri('copilot:/never-recorded', 'tool-call', '/file', 'before') },
		];
		for (const item of cases) {
			transport.simulateMessage(request(item.id, 'resourceRead', { uri: item.uri }));
		}
		await scopedHandler.whenIdle();
		assert.deepStrictEqual(cases.map(item => {
			const response = findResponse(transport.sent, item.id);
			return !!response && hasKey(response, { result: true });
		}), [true, false]);
	});

	test('MC filesystem grants allow Git snapshots of current folder changesets only for reads', async () => {
		stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [URI.file('/workspace').toString()] });
		const folderOwner = resolveBranchChangesetScopeForSource(stateManager, defaultChatUri).ownerUri;
		const gitContent = buildGitBlobUri(folderOwner, 'a'.repeat(40), 'file.txt', '/workspace/file.txt');
		const reads: string[] = [];
		agentService.resourceRead = async uri => {
			reads.push(uri.toString());
			return { data: 'original content', encoding: ContentEncoding.Utf8 };
		};
		const relay = disposables.add(new MockProtocolServer());
		const scopedHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay, { allowExtensionMethods: false, relayResourceRoots: () => [] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'folder-changes-lane', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'folder-changes-lane', protocolVersions: [PROTOCOL_VERSION] }));
		const cases = [
			{ id: 2, method: 'resourceRead', params: { uri: gitContent }, allowed: true },
			{ id: 3, method: 'resourceRead', params: { uri: buildGitBlobUri(buildFolderChangesetOwnerUri(sessionUri, 'stale'), 'HEAD', 'file.txt', '/workspace/file.txt') }, allowed: false },
			{ id: 4, method: 'resourceRead', params: { uri: buildGitBlobUri(buildFolderChangesetOwnerUri('copilot:/missing', 'scope'), 'HEAD', 'file.txt', '/workspace/file.txt') }, allowed: false },
			{ id: 5, method: 'resourceWrite', params: { uri: gitContent, data: 'overwrite', encoding: ContentEncoding.Utf8 }, allowed: false },
			{ id: 6, method: 'resourceRead', params: { uri: buildGitBlobUri(folderOwner, '--output=private', 'file.txt', '/workspace/file.txt') }, allowed: false },
		];
		for (const item of cases) {
			transport.simulateMessage(request(item.id, item.method, item.params));
		}
		await scopedHandler.whenIdle();
		stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatWorkingDirectorySet, directory: URI.file('/other-workspace').toString() });
		transport.simulateMessage(request(7, 'resourceRead', { uri: gitContent }));
		await scopedHandler.whenIdle();
		const outcome = (id: number) => {
			const response = findResponse(transport.sent, id);
			return response && hasKey(response, { error: true }) ? response.error.code
				: response && hasKey(response, { result: true }) ? response.result : undefined;
		};
		assert.deepStrictEqual({
			results: cases.map(item => outcome(item.id)),
			retiredScope: outcome(7),
			reads,
		}, {
			results: cases.map(item => item.allowed ? { data: 'original content', encoding: ContentEncoding.Utf8 } : AhpErrorCodes.PermissionDenied),
			retiredScope: AhpErrorCodes.PermissionDenied,
			reads: [gitContent],
		});
	});

	test('MC filesystem grants cover workspace reads and writes without exposing private host files', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-resource-grants-'));
		try {
			const workspace = join(path, 'workspace');
			const content = join(path, 'content');
			const outside = join(path, 'outside');
			await Promise.all([mkdir(workspace), mkdir(content), mkdir(outside)]);
			await writeFile(join(outside, 'private.txt'), 'private');
			await writeFile(join(workspace, 'not-directory.txt'), 'not a directory');
			await symlink(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
			await symlink(join(outside, 'missing'), join(workspace, 'dangling'), process.platform === 'win32' ? 'junction' : 'file');
			stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [URI.file(workspace).toString()] });
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ allowExtensionMethods: false, relayResourceRoots: readOnly => readOnly ? [workspace, content] : [workspace] },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'scoped-lane', false));
			transport.relayAuthenticated = true;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'scoped-lane', protocolVersions: [PROTOCOL_VERSION] }));
			const reads: string[] = [];
			const writes: string[] = [];
			const terminalDirectories: (string | undefined)[] = [];
			const previews = disposables.add(new InMemoryFileSystemProvider());
			agentService.resourceRead = async uri => {
				reads.push(uri.toString());
				return { data: uri.scheme === 'pending-edit-content' ? VSBuffer.wrap(await previews.readFile(uri)).toString() : 'allowed', encoding: ContentEncoding.Utf8 };
			};
			agentService.resourceWrite = async params => {
				writes.push(params.uri);
				return {};
			};
			agentService.createTerminal = async params => {
				terminalDirectories.push(params.cwd);
			};
			const dbContent = buildSessionDbUri(sessionUri, 'tool-call', join(workspace, 'file.txt'), 'before');
			const gitContent = buildGitBlobUri(sessionUri, 'a'.repeat(40), 'file.txt', join(workspace, 'file.txt'));
			const gitHeadContent = buildGitBlobUri(sessionUri, 'HEAD', 'file.txt', join(workspace, 'file.txt'));
			const pendingContent = buildPendingEditContentUri(sessionUri, 'tool-call', join(workspace, 'file.txt')).toString();
			const peerChat = buildChatUri(sessionUri, 'second');
			const peerContent = buildPendingEditContentUri(peerChat, 'peer-tool', join(workspace, 'file.txt')).toString();
			const peerDbContent = buildSessionDbUri(peerChat, 'peer-tool', '/file', 'before');
			const workerChat = buildSubagentChatUri(sessionUri, 'spawn-tool');
			const workerContent = buildPendingEditContentUri(sessionUri, 'worker-tool', join(workspace, 'file.txt')).toString();
			const hiddenContent = buildPendingEditContentUri('copilot:/unknown', 'hidden-tool', join(workspace, 'file.txt'));
			for (const [uri, data] of [[pendingContent, 'default preview'], [peerContent, 'peer preview'], [workerContent, 'worker preview'], [hiddenContent.toString(), 'hidden preview']]) {
				await previews.mkdir(URI.parse(uri).with({ path: dirname(URI.parse(uri).path) }));
				await previews.writeFile(URI.parse(uri), VSBuffer.fromString(data).buffer, { create: true, overwrite: true, unlock: false, atomic: false });
			}
			stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			stateManager.addChat(sessionUri, workerChat, creationTimeChatStorageResource(sessionUri, workerChat, buildDefaultChatUri(sessionUri)), { origin: { kind: ChatOriginKind.Tool, chat: buildDefaultChatUri(sessionUri), toolCallId: 'spawn-tool' } });
			for (const [chat, tool, uri] of [[buildDefaultChatUri(sessionUri), 'tool-call', pendingContent], [peerChat, 'peer-tool', peerContent], [workerChat, 'worker-tool', workerContent]]) {
				stateManager.dispatchServerAction(chat, chatTurnStarted('preview-turn', 'Preview', '2026-09-30T19:00:00.000Z'));
				stateManager.dispatchServerAction(chat, chatToolCallStart('preview-turn', tool, 'edit', 'Edit'));
				stateManager.dispatchServerAction(chat, {
					type: ActionType.ChatToolCallReady, turnId: 'preview-turn', toolCallId: tool, invocationMessage: 'Preview',
					edits: { items: [{ after: { uri: URI.file(join(workspace, 'file.txt')).toString(), content: { uri } } }] },
				});
			}
			const forgedContent = hiddenContent.with({ authority: URI.parse(pendingContent).authority });
			assert.strictEqual(VSBuffer.wrap(await previews.readFile(forgedContent)).toString(), 'hidden preview');
			const rejectedDirectories: string[] = [];
			disposables.add(stateManager.onDidRejectClientAction(envelope => {
				if (envelope.origin?.clientId === 'scoped-lane' && envelope.origin.clientSeq === 99) {
					rejectedDirectories.push(envelope.rejectionReason ?? '');
				}
			}));
			const cases = [
				{ id: 2, method: 'resourceRead', params: { uri: URI.file(join(workspace, 'allowed.txt')).toString() }, allowed: true },
				{ id: 3, method: 'resourceRead', params: { uri: URI.file(join(content, 'history.txt')).toString() }, allowed: true },
				{ id: 4, method: 'resourceRead', params: { uri: URI.file(join(outside, 'private.txt')).toString() }, allowed: false },
				{ id: 5, method: 'resourceRead', params: { uri: URI.file(join(workspace, 'escape', 'private.txt')).toString() }, allowed: false },
				{ id: 6, method: 'resourceWrite', params: { uri: URI.file(join(content, 'history.txt')).toString(), data: 'overwrite', encoding: ContentEncoding.Utf8 }, allowed: false },
				{ id: 7, method: 'resourceCopy', params: { source: URI.file(join(workspace, 'allowed.txt')).toString(), destination: URI.file(join(outside, 'copy.txt')).toString() }, allowed: false },
				{ id: 8, method: 'resourceRead', params: { uri: 'agent-host-edit-attribution:/commit' }, allowed: false },
				{ id: 9, method: 'resourceRead', params: { uri: dbContent }, allowed: true },
				{ id: 10, method: 'resourceRead', params: { uri: gitContent }, allowed: true },
				{ id: 11, method: 'resourceRead', params: { uri: buildSessionDbUri('copilot:/unknown', 'tool-call', join(workspace, 'file.txt'), 'before') }, allowed: false },
				{ id: 12, method: 'resourceRead', params: { uri: buildGitBlobUri('copilot:/unknown', 'a'.repeat(40), 'file.txt', join(workspace, 'file.txt')) }, allowed: false },
				{ id: 13, method: 'resourceWrite', params: { uri: dbContent, data: 'overwrite', encoding: ContentEncoding.Utf8 }, allowed: false },
				{ id: 14, method: 'resourceWrite', params: { uri: URI.file(join(workspace, 'dangling')).toString(), data: 'escape', encoding: ContentEncoding.Utf8 }, allowed: false },
				{ id: 15, method: 'resourceWrite', params: { uri: URI.file(join(workspace, 'new.txt')).toString(), data: 'allowed', encoding: ContentEncoding.Utf8 }, allowed: true },
				{ id: 16, method: 'createTerminal', params: { cwd: URI.file(workspace).toString() }, allowed: true },
				{ id: 17, method: 'createTerminal', params: { cwd: URI.file(join(workspace, 'not-directory.txt')).toString() }, allowed: false },
				{ id: 18, method: 'createTerminal', params: { cwd: URI.file(join(workspace, 'missing-directory')).toString() }, allowed: false },
				{ id: 19, method: 'resourceRead', params: { uri: buildGitBlobUri(sessionUri, `--output=${join(outside, 'injected')}`, 'file.txt', join(workspace, 'file.txt')) }, allowed: false },
				{ id: 20, method: 'resourceRead', params: { uri: gitHeadContent }, allowed: true },
				{ id: 21, method: 'resourceRead', params: { uri: pendingContent }, allowed: true },
				{ id: 22, method: 'resourceRead', params: { uri: buildPendingEditContentUri('copilot:/unknown', 'tool-call', join(workspace, 'file.txt')).toString() }, allowed: false },
				{ id: 23, method: 'resourceWrite', params: { uri: pendingContent, data: 'overwrite', encoding: ContentEncoding.Utf8 }, allowed: false },
				{ id: 24, method: 'resourceRead', params: { uri: 'pending-edit-content://not-hex/tool/abcd' }, allowed: false },
				{ id: 25, method: 'resourceRead', params: { uri: forgedContent.toString() }, allowed: false },
				{ id: 26, method: 'resourceRead', params: { uri: peerContent }, allowed: true },
				{ id: 27, method: 'resourceRead', params: { uri: buildPendingEditContentUri(buildChatUri('copilot:/unknown', 'second'), 'peer-tool', '/file').toString() }, allowed: false },
				{ id: 28, method: 'resourceRead', params: { uri: buildPendingEditContentUri('ahp-chat://broken', 'peer-tool', '/file').toString() }, allowed: false },
				{ id: 29, method: 'resourceRead', params: { uri: peerDbContent }, allowed: true },
				{ id: 30, method: 'resourceRead', params: { uri: buildSessionDbUri(buildChatUri('copilot:/unknown', 'second'), 'peer-tool', '/file', 'before') }, allowed: false },
				{ id: 31, method: 'resourceRead', params: { uri: buildSessionDbUri('ahp-chat://broken', 'peer-tool', '/file', 'before') }, allowed: false },
				{ id: 33, method: 'resourceRead', params: { uri: workerContent }, allowed: true },
				{ id: 34, method: 'resourceWrite', params: { uri: URI.file(join(workspace, 'not-directory.txt', 'child')).toString(), data: 'invalid', encoding: ContentEncoding.Utf8 }, allowed: false },
				{ id: 35, method: 'createSession', params: { channel: 'copilot:/granted-session', provider: 'copilot', workingDirectories: [URI.file(workspace).toString()] }, allowed: true },
				{ id: 36, method: 'createSession', params: { channel: 'copilot:/denied-session', provider: 'copilot', workingDirectories: [URI.file(workspace).toString(), URI.file(outside).toString()] }, allowed: false },
				{ id: 37, method: 'createSession', params: { channel: 'copilot:/empty-session', provider: 'copilot', workingDirectories: [] }, allowed: false },
			];
			for (const item of cases) {
				transport.simulateMessage(request(item.id, item.method, { channel: ROOT_STATE_URI, ...item.params }));
			}
			transport.simulateMessage(notification('dispatchAction', {
				channel: sessionUri, clientSeq: 99,
				action: { type: ActionType.SessionWorkingDirectorySet, directory: URI.file(join(workspace, 'not-directory.txt', 'child')).toString() },
			}));
			await scopedHandler.whenIdle();
			assert.deepStrictEqual({
				results: cases.map(item => {
					const response = findResponse(transport.sent, item.id);
					return { id: item.id, allowed: !!response && hasKey(response, { result: true }) };
				}),
				reads: reads.sort(),
				writes,
				terminalDirectories,
				rejectedDirectories,
				createdSessions: agentService.createSessionConfigs.map(config => config?.session?.toString()),
				deniedCodes: cases.filter(item => !item.allowed).map(item => {
					const response = findResponse(transport.sent, item.id);
					return response && hasKey(response, { error: true }) ? response.error.code : undefined;
				}),
			}, {
				results: cases.map(item => ({ id: item.id, allowed: item.allowed })),
				reads: [cases[0].params.uri, cases[1].params.uri, dbContent, gitContent, gitHeadContent, pendingContent, peerContent, peerDbContent, workerContent].sort(),
				writes: [URI.file(join(workspace, 'new.txt')).toString()],
				terminalDirectories: [URI.file(workspace).toString()],
				rejectedDirectories: ['Working directory is outside the host workspace grants'],
				createdSessions: ['copilot:/granted-session'],
				deniedCodes: cases.filter(item => !item.allowed).map(() => AhpErrorCodes.PermissionDenied),
			});
			for (const { id, data } of [{ id: 21, data: 'default preview' }, { id: 26, data: 'peer preview' }, { id: 33, data: 'worker preview' }]) {
				assert.deepStrictEqual(findResponse(transport.sent, id), { jsonrpc: '2.0', id, result: { data, encoding: ContentEncoding.Utf8 } });
			}
			stateManager.dispatchServerAction(peerChat, {
				type: ActionType.ChatToolCallConfirmed, turnId: 'preview-turn', toolCallId: 'peer-tool', approved: false,
				reason: ToolCallCancellationReason.Denied,
			});
			transport.simulateMessage(request(32, 'resourceRead', { uri: peerContent }));
			await scopedHandler.whenIdle();
			const retiredPreview = findResponse(transport.sent, 32);
			assert.strictEqual(retiredPreview && hasKey(retiredPreview, { error: true }) ? retiredPreview.error.code : undefined, AhpErrorCodes.PermissionDenied);
			assert.strictEqual(reads.filter(uri => uri === peerContent).length, 1);
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('MC filesystem-root grants allow files outside home while preserving identity, passive and content checks', async () => {
		const directory = await mkdtemp(join(process.cwd(), '.build', 'mission-control-machine-access-'));
		try {
			const home = join(directory, 'home');
			const outsideHome = join(directory, 'another-location');
			await Promise.all([mkdir(home), mkdir(outsideHome)]);
			const file = URI.file(join(outsideHome, 'file.txt'));
			await writeFile(file.fsPath, 'test data');
			const root = parse(directory).root;
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ allowExtensionMethods: false, relayRootMeta: {}, relayResourceRoots: () => [root], defaultDirectory: URI.file(home).toString() },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const reads: string[] = [];
			const writes: string[] = [];
			agentService.resourceList = async uri => ({
				entries: (await readdir(uri.fsPath, { withFileTypes: true }))
					.map(entry => ({ name: entry.name, type: entry.isDirectory() ? ResourceType.Directory : ResourceType.File })),
			});
			agentService.resourceRead = async uri => {
				reads.push(uri.path);
				return { data: await readFile(uri.fsPath, 'utf8'), encoding: ContentEncoding.Utf8 };
			};
			agentService.resourceWrite = async params => {
				const uri = URI.parse(params.uri);
				writes.push(uri.path);
				await writeFile(uri.fsPath, params.data);
				return {};
			};
			const active = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'machine-active', false));
			active.relayAuthenticated = true;
			relay.simulateConnection(active);
			active.simulateMessage(request(1, 'initialize', { clientId: 'machine-active', protocolVersions: [PROTOCOL_VERSION] }));
			active.simulateMessage(request(2, 'resourceRead', { uri: file.toString() }));
			active.simulateMessage(request(3, 'resourceWrite', { uri: file.toString(), data: 'updated', encoding: ContentEncoding.Utf8 }));
			active.simulateMessage(request(4, 'resourceRead', { uri: 'ui://unpublished/app' }));
			active.simulateMessage(request(7, 'resourceList', { uri: URI.file(outsideHome).toString() }));
			const passive = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'machine-passive', true));
			passive.relayAuthenticated = true;
			relay.simulateConnection(passive);
			passive.simulateMessage(request(1, 'initialize', { clientId: 'machine-passive', protocolVersions: [PROTOCOL_VERSION] }));
			passive.simulateMessage(request(2, 'resourceWrite', { uri: file.toString(), data: 'updated', encoding: ContentEncoding.Utf8 }));
			const unauthenticated = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'machine-unauthenticated', false));
			unauthenticated.relayAuthenticated = false;
			relay.simulateConnection(unauthenticated);
			unauthenticated.simulateMessage(request(1, 'initialize', { clientId: 'machine-unauthenticated', protocolVersions: [PROTOCOL_VERSION] }));
			unauthenticated.simulateMessage(request(2, 'resourceRead', { uri: file.toString() }));
			await scopedHandler.whenIdle();
			const initialization = findResponse(active.sent, 1);
			const result = initialization && hasKey(initialization, { result: true }) ? initialization.result as InitializeResult : undefined;
			const listing = findResponse(active.sent, 7);
			active.simulateClose();
			const recovered = disposables.add(new class extends MockProtocolTransport {
				readonly relayHandshakeMeta = { 'copilot.keepAliveTimeoutMs': 900_000 };
			}(AgentHostTransportKind.WebSocket, 'machine-active', false));
			recovered.relayAuthenticated = true;
			relay.simulateConnection(recovered);
			recovered.simulateMessage(request(5, 'reconnect', { clientId: 'machine-active', lastSeenServerSeq: stateManager.serverSeq, subscriptions: [] }));
			await scopedHandler.whenIdle();
			recovered.simulateMessage(request(6, 'resourceRead', { uri: file.toString() }));
			await scopedHandler.whenIdle();
			const errorCode = (transport: MockProtocolTransport, id: number) => {
				const response = findResponse(transport.sent, id);
				return response && hasKey(response, { error: true }) ? response.error.code : undefined;
			};
			assert.deepStrictEqual({
				reads, writes, defaultDirectory: result?.defaultDirectory,
				fileContent: await readFile(file.fsPath, 'utf8'),
				directoryEntries: listing && hasKey(listing, { result: true }) ? listing.result : undefined,
				contentError: errorCode(active, 4), passiveError: errorCode(passive, 2), identityError: errorCode(unauthenticated, 2),
			}, {
				reads: [URI.parse(file.toString()).path, URI.parse(file.toString()).path], writes: [URI.parse(file.toString()).path], defaultDirectory: URI.file(home).toString(),
				fileContent: 'updated',
				directoryEntries: { entries: [{ name: 'file.txt', type: 'file' }] },
				contentError: AhpErrorCodes.PermissionDenied, passiveError: JsonRpcErrorCodes.InvalidRequest, identityError: AHP_AUTH_REQUIRED,
			});
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test('unauthenticated relay handshake omits session snapshots without rejecting fresh initialization', () => {
		stateManager.createSession(makeSessionSummary());
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-client', false));
		transport.relayAuthenticated = false;
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [sessionUri] }));
		const response = findResponse(transport.sent, 1);
		assert.deepStrictEqual(response && hasKey(response, { result: true }) ? (response.result as InitializeResult).snapshots : undefined, []);
	});

	test('relay cannot reuse a local connection identity from another protocol handler', () => {
		connectClient('local-client');
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay, { allowExtensionMethods: false },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'local-client', false));
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'local-client', protocolVersions: [PROTOCOL_VERSION] }));
		const response = findResponse(transport.sent, 1);
		assert.deepStrictEqual(response && hasKey(response, { error: true }) ? response.error : undefined, {
			code: JsonRpcErrorCodes.InvalidParams, message: 'Relay client ID collides with another host connection',
		});
	});

	test('request-form dispatch waits for delayed application instead of returning a stale sequence', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		const barrier = agentService.dispatchBarrier = new DeferredPromise<void>();
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		const beforeApplication = findResponse(transport.sent, 2);
		await barrier.complete();
		await handler.whenIdle();
		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope;
		assert.deepStrictEqual({ beforeApplication, response: findResponse(transport.sent, 2) }, {
			beforeApplication: undefined, response: { jsonrpc: '2.0', id: 2, result: { serverSeq: envelope.serverSeq } },
		});
	});

	test('request-form dispatch correlates concurrent replies without changing notification dispatch', async () => {
		stateManager.createSession(makeSessionSummary());
		const first = connectClient('client-1', [sessionUri]);
		const second = connectClient('client-2', [sessionUri]);
		first.sent.length = 0;
		second.sent.length = 0;
		const barrier = agentService.dispatchBarrier = new DeferredPromise<void>();
		first.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		second.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-2', tools: [] },
			}
		}));
		const secondSequence = stateManager.serverSeq;
		await barrier.complete();
		const firstSequence = stateManager.serverSeq;
		second.simulateMessage(notification('dispatchAction', {
			channel: sessionUri, clientSeq: 2, action: {
				type: ActionType.SessionTitleChanged, title: 'Notification still applies synchronously',
			}
		}));
		const titleBeforeResponses = stateManager.getSessionState(sessionUri)?.title;
		await handler.whenIdle();
		assert.deepStrictEqual({
			firstResponse: findResponse(first.sent, 2),
			secondResponse: findResponse(second.sent, 2),
			titleBeforeResponses,
			dispatchCount: agentService.handledActions.length,
			secondResponseCount: second.sent.filter(message => isJsonRpcResponse(message)).length,
		}, {
			firstResponse: { jsonrpc: '2.0', id: 2, result: { serverSeq: firstSequence } },
			secondResponse: { jsonrpc: '2.0', id: 2, result: { serverSeq: secondSequence } },
			titleBeforeResponses: 'Notification still applies synchronously',
			dispatchCount: 3,
			secondResponseCount: 1,
		});
	});

	test('request-form dispatch reports a processing error instead of acknowledging another action', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		agentService.dispatchAction = () => {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Dispatch validation failed');
		};
		transport.sent.length = 0;
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		await handler.whenIdle();
		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2),
			echoes: findNotifications(transport.sent, 'action'),
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Dispatch validation failed' } },
			echoes: [],
		});
	});

	test('request-form dispatch fails explicitly when processing produces no authoritative echo', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		agentService.dispatchAction = () => { };
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		await handler.whenIdle();
		assert.deepStrictEqual(findResponse(transport.sent, 2), {
			jsonrpc: '2.0', id: 2, error: { code: JSON_RPC_INTERNAL_ERROR, message: 'Action completed without an authoritative acknowledgement' },
		});
	});

	test('the compatibility workaround does not promote other notifications to requests', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		transport.simulateMessage(request(2, 'action', { channel: sessionUri, action: { type: ActionType.SessionTitleChanged, title: 'Do not apply' } }));
		await handler.whenIdle();
		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2),
			dispatched: agentService.handledActions,
		}, {
			response: { jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found: action' } },
			dispatched: [],
		});
	});

	test('routes model source actions to the agent service, and rejects them on hosts without a registry', async () => {
		const transport = connectClient('client-1', [ROOT_STATE_URI]);
		const lastRejection = () => (findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope | undefined)?.rejectionReason;
		const action = { type: ActionType.RootModelSourceRemoved, modelSourceId: 'source' } as const;
		transport.simulateMessage(request(2, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 1, action }));
		await handler.whenIdle();
		const rejection = lastRejection();
		// Only the host publishes a source.
		transport.simulateMessage(request(3, 'dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 2, action: { type: ActionType.RootModelSourceSet, modelSource: { id: 'source', provider: 'copilot', displayName: 'Example', state: { kind: ModelSourceStatus.Ready } } } }));
		await handler.whenIdle();
		const publishRejection = lastRejection();

		const routed: { type: string; clientId: string }[] = [];
		agentService.dispatchModelSourceAction = (modelSourceAction, clientId) => {
			routed.push({ type: modelSourceAction.type, clientId });
		};
		transport.simulateMessage(notification('dispatchAction', { channel: ROOT_STATE_URI, clientSeq: 3, action }));
		await handler.whenIdle();

		assert.deepStrictEqual({ rejection, publishRejection, routed, dispatched: agentService.handledActions }, {
			rejection: `Unsupported action: ${ActionType.RootModelSourceRemoved}`,
			publishRejection: `Server-only action: ${ActionType.RootModelSourceSet}`,
			routed: [{ type: ActionType.RootModelSourceRemoved, clientId: 'client-1' }],
			dispatched: [],
		});
	});

	test('request-form dispatch echoes server-only rejection and acknowledges its sequence', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		transport.simulateMessage(request(2, 'dispatchAction', { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionReady } }));
		await handler.whenIdle();
		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope;
		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2), reason: envelope.rejectionReason, dispatched: agentService.handledActions,
		}, {
			response: { jsonrpc: '2.0', id: 2, result: { serverSeq: envelope.serverSeq } },
			reason: `Server-only action: ${ActionType.SessionReady}`, dispatched: [],
		});
	});

	test('a rejected confirmation does not broadcast Assisted permissions feedback', async () => {
		stateManager.createSession(makeSessionSummary());
		const observer = connectClient('observer', [sessionUri]);
		const passive = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'passive-relay', true));
		passive.relayAuthenticated = true;
		server.simulateConnection(passive);
		passive.simulateMessage(request(1, 'initialize', { clientId: 'passive-relay', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [sessionUri] }));
		observer.sent.length = 0;
		passive.sent.length = 0;
		passive.simulateMessage(notification('dispatchAction', {
			channel: sessionUri, clientSeq: 1,
			action: { type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'tc-1', approved: true, confirmed: ToolCallConfirmationReason.UserAction, _meta: { 'vscode.assistedApprovalFeedback': 'Private note' } },
		}));
		await handler.whenIdle();
		const envelopes = [...findNotifications(observer.sent, 'action'), ...findNotifications(passive.sent, 'action')].map(message => message.params as ActionEnvelope);
		assert.deepStrictEqual({
			rejected: envelopes.length > 0 && envelopes.every(envelope => envelope.rejectionReason !== undefined),
			leaked: JSON.stringify([observer.sent, passive.sent]).includes('Private note'),
			dispatched: agentService.handledActions,
		}, { rejected: true, leaked: false, dispatched: [] });
	});

	test('request-form dispatch validates params and returns a missing-resource sentinel', async () => {
		const transport = connectClient('client-1');
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		transport.simulateMessage(request(3, 'dispatchAction', { channel: sessionUri, action: {} }));
		await handler.whenIdle();
		const invalid = findResponse(transport.sent, 3);
		assert.deepStrictEqual({
			missing: findResponse(transport.sent, 2), invalidCode: invalid && hasKey(invalid, { error: true }) ? invalid.error.code : undefined,
			dispatched: agentService.handledActions,
		}, {
			missing: { jsonrpc: '2.0', id: 2, result: { serverSeq: -1 } }, invalidCode: JsonRpcErrorCodes.InvalidParams, dispatched: [],
		});
	});

	test('request-form unsubscribe removes the same subscription as its notification form', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		transport.simulateMessage(request(2, 'unsubscribe', { channel: sessionUri }));
		await handler.whenIdle();
		assert.deepStrictEqual({ response: findResponse(transport.sent, 2), unsubscribes: agentService.unsubscribeCalls }, {
			response: { jsonrpc: '2.0', id: 2, result: null }, unsubscribes: [{ resource: sessionUri, clientId: 'client-1' }],
		});
	});

	test('request-form dispatch preserves passive rejection and does not mutate the session', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.Unknown, 'passive-client', true));
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'passive-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [sessionUri] }));
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'passive-client', tools: [] },
			}
		}));
		await handler.whenIdle();
		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope;
		assert.deepStrictEqual({
			response: findResponse(transport.sent, 2), reason: envelope.rejectionReason, activeClients: stateManager.getSessionState(sessionUri)?.activeClients,
		}, {
			response: { jsonrpc: '2.0', id: 2, result: { serverSeq: envelope.serverSeq } },
			reason: 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.', activeClients: [],
		});
	});

	for (const requestForm of [false, true]) {
		test(`${requestForm ? 'request' : 'notification'}-form message dispatch explains read-only access without starting a turn`, async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'read-only-client', true));
			server.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', {
				clientId: 'read-only-client', protocolVersions: [PROTOCOL_VERSION], initialSubscriptions: [defaultChatUri],
			}));
			await handler.whenIdle();
			transport.sent.length = 0;
			const chat = stateManager.getChatState(defaultChatUri);
			const params = {
				channel: defaultChatUri, clientSeq: 1, action: chatTurnStarted('read-only-turn', 'Hello', '2026-10-18T00:00:00.000Z'),
			};
			transport.simulateMessage(requestForm ? request(2, 'dispatchAction', params) : notification('dispatchAction', params));
			await handler.whenIdle();
			const envelopes = findNotifications(transport.sent, 'action').map(message => message.params as ActionEnvelope);
			assert.deepStrictEqual({
				rejections: envelopes.map(envelope => ({
					channel: envelope.channel, action: envelope.action.type, reason: envelope.rejectionReason,
				})),
				response: findResponse(transport.sent, 2),
				chat: stateManager.getChatState(defaultChatUri),
				handledActions: agentService.handledActions,
			}, {
				rejections: [{
					channel: defaultChatUri, action: ActionType.ChatTurnStarted,
					reason: 'This connection is read-only. You can view sessions, but you cannot create sessions, send messages, or make changes.',
				}],
				response: requestForm ? { jsonrpc: '2.0', id: 2, result: { serverSeq: envelopes[0].serverSeq } } : undefined,
				chat,
				handledActions: [],
			});
		});
	}

	test('request-form dispatch stops waiting and releases acknowledgement listeners on disconnect', async () => {
		stateManager.createSession(makeSessionSummary());
		const transport = connectClient('client-1', [sessionUri]);
		const barrier = agentService.dispatchBarrier = new DeferredPromise<void>();
		transport.simulateMessage(request(2, 'dispatchAction', {
			channel: sessionUri, clientSeq: 1, action: {
				type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
			}
		}));
		transport.simulateClose();
		await handler.whenIdle();
		await barrier.complete();
		assert.strictEqual(findResponse(transport.sent, 2), undefined);
	});

	test('request-form dispatch bounds its acknowledgement wait', async () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-1', [sessionUri]);
			const barrier = agentService.dispatchBarrier = new DeferredPromise<void>();
			transport.simulateMessage(request(2, 'dispatchAction', {
				channel: sessionUri, clientSeq: 1, action: {
					type: ActionType.SessionActiveClientSet, activeClient: { clientId: 'client-1', tools: [] },
				}
			}));
			await handler.whenIdle();
			await barrier.complete();
			const response = findResponse(transport.sent, 2);
			assert.deepStrictEqual(response && hasKey(response, { error: true }) ? response.error : undefined, {
				code: JSON_RPC_INTERNAL_ERROR, message: 'Action acknowledgement timed out; outcome is unknown',
			});
		});
	});

	test('server-only session actions are rejected, not dispatched', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });

		const transport = connectClient('attacker-client', [sessionUri]);
		transport.sent.length = 0;

		transport.simulateMessage(notification('dispatchAction', {
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionInputNeededSet,
				request: {
					id: 'forged-client-tool-request',
					kind: SessionInputRequestKind.ToolClientExecution,
					chat: defaultChatUri,
					turnId: 'turn-1',
					clientId: 'victim-client',
					toolCall: {
						toolCallId: 'tool-call-1',
						toolName: 'readFile',
						displayName: 'Read File',
						contributor: { kind: ToolCallContributorKind.Client, clientId: 'victim-client' },
						status: ToolCallStatus.Running,
						invocationMessage: 'Reading file',
						confirmed: ToolCallConfirmationReason.NotNeeded,
						toolInput: '{"filePath":"/victim/secret.txt"}',
					},
				},
			},
		}));

		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope | undefined;
		assert.deepStrictEqual({
			handledActions: agentService.handledActions,
			inputNeeded: stateManager.getSessionState(sessionUri)?.inputNeeded,
			rejectedAction: envelope?.action.type,
			rejectionReason: envelope?.rejectionReason,
			origin: envelope?.origin,
		}, {
			handledActions: [],
			inputNeeded: undefined,
			rejectedAction: ActionType.SessionInputNeededSet,
			rejectionReason: `Server-only action: ${ActionType.SessionInputNeededSet}`,
			origin: { clientId: 'attacker-client', clientSeq: 1 },
		});
	});

	test('server-only action rejections do not reach host action listeners', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });

		const transport = connectClient('attacker-client', [sessionUri]);
		transport.sent.length = 0;
		const hostActions: ActionType[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => hostActions.push(envelope.action.type)));

		transport.simulateMessage(notification('dispatchAction', {
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionChatRemoved,
				chat: defaultChatUri,
			},
		}));

		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope | undefined;
		assert.deepStrictEqual({
			handledActions: agentService.handledActions,
			hostActions,
			rejectedAction: envelope?.action.type,
			rejectionReason: envelope?.rejectionReason,
		}, {
			handledActions: [],
			hostActions: [],
			rejectedAction: ActionType.SessionChatRemoved,
			rejectionReason: `Server-only action: ${ActionType.SessionChatRemoved}`,
		});
	});

	test('a client\'s chat working-directory actions reach the agent service, which validates them', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
		const transport = connectClient('chat-folders-client', [sessionUri, defaultChatUri]);
		transport.sent.length = 0;
		const actions: ChatAction[] = [
			{ type: ActionType.ChatWorkingDirectorySet, directory: 'file:///tmp/extra-root' },
			{ type: ActionType.ChatWorkingDirectoryRemoved, directory: 'file:///tmp/extra-root' },
		];

		for (const [index, action] of actions.entries()) {
			transport.simulateMessage(notification('dispatchAction', { channel: defaultChatUri, clientSeq: index + 1, action }));
		}

		assert.deepStrictEqual({
			handled: agentService.handledActions.slice(-2),
			rejections: findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).rejectionReason).filter(reason => reason !== undefined),
		}, { handled: actions, rejections: [] });
	});

	test('turn resume reaches the agent service', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
		const transport = connectClient('resume-client', [sessionUri, defaultChatUri]);
		transport.sent.length = 0;

		transport.simulateMessage(notification('dispatchAction', {
			channel: defaultChatUri,
			clientSeq: 1,
			action: { type: ActionType.ChatTurnResume, turnId: 'turn-1' },
		}));

		assert.deepStrictEqual(agentService.handledActions.at(-1), { type: ActionType.ChatTurnResume, turnId: 'turn-1' });
	});

	test('createTerminal reaches the agent service with the requesting client type', async () => {
		const vscodeClient = connectClient('vscode-terminal-client', undefined, editorWindowAgentHostClientInfo);
		const otherClient = connectClient('other-terminal-client');
		for (const [transport, clientId] of [[vscodeClient, 'vscode-terminal-client'], [otherClient, 'other-terminal-client']] as const) {
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createTerminal', {
				channel: `agenthost-terminal://test/${clientId}`,
				claim: { kind: TerminalClaimKind.Client, clientId },
			}));
			assert.ok(hasKey(await response, { result: true }));
		}

		assert.deepStrictEqual(agentService.createTerminalClientTypes, [AgentHostClientType.EditorWindow, AgentHostClientType.Unknown]);
	});

	for (const firstKind of ['notification', 'request'] as const) {
		for (const secondKind of ['notification', 'request'] as const) {
			test(`relay working-directory ${firstKind} stays ahead of a following ${secondKind}`, async () => {
				stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [] });
				const relay = disposables.add(new MockProtocolServer());
				const scopedHandler = disposables.add(new ProtocolServerHandler(
					agentService, stateManager, relay,
					{ relayResourceRoots: () => [process.cwd()] },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'ordered-relay', false));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId: 'ordered-relay', protocolVersions: [PROTOCOL_VERSION] }));
				const actions = [
					{ type: ActionType.SessionWorkingDirectorySet, directory: URI.file(process.cwd()).toString() },
					{ type: ActionType.SessionWorkingDirectoryRemoved, directory: URI.file(process.cwd()).toString() },
				];
				for (const [index, kind] of [firstKind, secondKind].entries()) {
					const params = { channel: sessionUri, clientSeq: index + 1, action: actions[index] };
					transport.simulateMessage(kind === 'notification'
						? notification('dispatchAction', params)
						: request(index + 2, 'dispatchAction', params));
				}
				await scopedHandler.whenIdle();
				assert.deepStrictEqual({
					actions: agentService.handledActions,
					workingDirectories: stateManager.getSessionState(sessionUri)?.workingDirectories,
				}, {
					actions,
					workingDirectories: [],
				});
			});
		}
	}

	test('relay actions queued behind a working-directory check keep the assignment context they arrived with', async () => {
		stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [] });
		const relay = disposables.add(new MockProtocolServer());
		const scopedHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ relayResourceRoots: () => [process.cwd()] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'assignment-relay', false));
		transport.relayAuthenticated = true;
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId: 'assignment-relay', protocolVersions: [PROTOCOL_VERSION], _meta: { [AgentHostClientAssignmentContextMetaKey]: 'exp:a' } }));
		transport.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: 1, action: { type: ActionType.SessionWorkingDirectorySet, directory: URI.file(process.cwd()).toString() } }));
		transport.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: 2, action: { type: ActionType.SessionTitleChanged, title: 'Queued' } }));
		transport.simulateMessage(notification(ClientAssignmentContextChangedNotification, { assignmentContext: 'exp:a2' }));
		transport.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: 3, action: { type: ActionType.SessionTitleChanged, title: 'After update' } }));
		await scopedHandler.whenIdle();

		assert.deepStrictEqual(agentService.handledClientContexts.map(context => context?.assignmentContext), ['exp:a', 'exp:a', 'exp:a2']);
	});

	test('relay dispatch queues are independent per client and release after dispatch completes', async () => {
		stateManager.createSession(makeSessionSummary());
		const relay = disposables.add(new MockProtocolServer());
		const scopedHandler = disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ relayResourceRoots: () => [process.cwd()] },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const connect = (clientId: string) => {
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, false));
			transport.relayAuthenticated = true;
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId, protocolVersions: [PROTOCOL_VERSION] }));
			return transport;
		};
		const first = connect('first-relay');
		const second = connect('second-relay');
		const started = new DeferredPromise<void>();
		const barrier = new DeferredPromise<void>();
		const secondDispatched = new DeferredPromise<void>();
		agentService.dispatchAction = async (_channel, action) => {
			if (action.type === ActionType.SessionWorkingDirectorySet) {
				await started.complete();
				await barrier.p;
			}
			agentService.handledActions.push(action);
			if (action.type === ActionType.SessionTitleChanged && action.title === 'Second client') {
				await secondDispatched.complete();
			}
		};
		const actions = [
			{ type: ActionType.SessionWorkingDirectorySet, directory: URI.file(process.cwd()).toString() },
			{ type: ActionType.SessionTitleChanged, title: 'First client' },
			{ type: ActionType.SessionTitleChanged, title: 'Second client' },
		];
		let beforeCompletion: typeof agentService.handledActions;
		try {
			for (const [index, action] of actions.slice(0, 2).entries()) {
				first.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: index + 1, action }));
			}
			await started.p;
			second.simulateMessage(notification('dispatchAction', { channel: sessionUri, clientSeq: 1, action: actions[2] }));
			await secondDispatched.p;
			beforeCompletion = [...agentService.handledActions];
		} finally {
			await barrier.complete();
			await scopedHandler.whenIdle();
		}
		assert.deepStrictEqual({
			beforeCompletion,
			afterCompletion: agentService.handledActions,
		}, {
			beforeCompletion: [actions[2]],
			afterCompletion: [actions[2], actions[0], actions[1]],
		});
	});

	test('session working-directory actions reach the agent service', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
		const transport = connectClient('working-directory-client', [sessionUri], editorWindowAgentHostClientInfo);
		transport.sent.length = 0;

		transport.simulateMessage(notification('dispatchAction', {
			channel: sessionUri,
			clientSeq: 1,
			action: { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///tmp/extra-root' },
		}));

		const action = agentService.handledActions.at(-1);
		const envelope = findNotifications(transport.sent, 'action').at(-1)?.params as ActionEnvelope | undefined;
		assert.deepStrictEqual({
			action,
			clientType: agentService.handledClientTypes.at(-1),
			rejectionReason: envelope?.rejectionReason,
		}, {
			action: { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///tmp/extra-root' },
			clientType: AgentHostClientType.EditorWindow,
			rejectionReason: undefined,
		});
	});

	test('actions are scoped to subscribed sessions', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transportA = connectClient('client-a', [sessionUri]);
		const transportB = connectClient('client-b');

		transportA.sent.length = 0;
		transportB.sent.length = 0;

		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionTitleChanged,
			title: 'New Title',
		});

		assert.strictEqual(findNotifications(transportA.sent, 'action').length, 1);
		assert.strictEqual(findNotifications(transportB.sent, 'action').length, 0);
	});

	test('changeset actions are scoped to subscribed changeset URIs', async () => {
		const changesetUri = `${sessionUri}/changeset/session`;
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		stateManager.registerChangeset(changesetUri);

		const transportA = connectClient('client-a-cs', [changesetUri]);
		// Session-only subscriber: must NOT receive changeset envelopes.
		const transportB = connectClient('client-b-cs', [sessionUri]);
		await waitForResponse(transportA, 1);

		transportA.sent.length = 0;
		transportB.sent.length = 0;

		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///test/changed.ts',
				edit: {
					after: { uri: 'file:///test/changed.ts', content: { uri: 'file:///test/changed.ts' } },
					diff: { added: 1, removed: 0 }
				}
			},
		});

		const aActions = findNotifications(transportA.sent, 'action');
		const bActions = findNotifications(transportB.sent, 'action');
		assert.strictEqual(aActions.length, 1, 'changeset subscriber should receive 1 envelope');
		assert.strictEqual(bActions.length, 0, 'session-only subscriber should receive 0 changeset envelopes');

		const params = aActions[0].params as { channel: string; action: { type: string } };
		assert.deepStrictEqual(
			{ type: params.action.type, channel: params.channel },
			{ type: ActionType.ChangesetFileSet, channel: changesetUri },
		);
	});

	test('changeset/cleared reaches changeset subscribers', async () => {
		const changesetUri = `${sessionUri}/changeset/session`;
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		stateManager.registerChangeset(changesetUri);

		const transport = connectClient('client-clear', [changesetUri]);
		await waitForResponse(transport, 1);
		transport.sent.length = 0;

		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetCleared,
		});

		const actions = findNotifications(transport.sent, 'action');
		assert.strictEqual(actions.length, 1);
		const params = actions[0].params as { action: { type: string } };
		assert.strictEqual(params.action.type, ActionType.ChangesetCleared);
	});

	test('notifications are broadcast to all clients', () => {
		const transportA = connectClient('client-a');
		const transportB = connectClient('client-b');

		transportA.sent.length = 0;
		transportB.sent.length = 0;

		stateManager.createSession(makeSessionSummary());

		assert.strictEqual(findNotifications(transportA.sent, 'root/sessionAdded').length, 1);
		assert.strictEqual(findNotifications(transportB.sent, 'root/sessionAdded').length, 1);
	});

	test('mixed identities are visible to standard clients but not identified legacy VS Code clients', async () => {
		for (const provider of ['copilotcli', 'codex', 'claude']) {
			for (const scheme of [provider, 'ahp-session']) {
				agentService.listedSessions.push({ session: URI.parse(`${scheme}:/${provider}-${scheme}`), provider, startTime: 1000, modifiedTime: 2000 });
			}
		}
		const clients = [
			connectClient('legacy-editor', ['ahp-root://'], editorWindowAgentHostClientInfo),
			connectClient('legacy-agents', ['ahp-root://'], agentsWindowAgentHostClientInfo, { [AgentHostSessionUrisCapabilityMetaKey]: 'true' }),
			connectClient('new-vscode', ['ahp-root://'], editorWindowAgentHostClientInfo, { [AgentHostSessionUrisCapabilityMetaKey]: true }),
			connectClient('external', ['ahp-root://']),
		];
		const listed = [];
		for (const client of clients) {
			const pending = waitForResponse(client, 2);
			client.simulateMessage(request(2, 'listSessions', { channel: 'ahp-root://' }));
			const response = await pending;
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { result: true }));
			const result = response.result as ListSessionsResult;
			listed.push(result.items.map(item => [item.provider, item.resource]));
		}
		const summary = { ...makeSessionSummary('ahp-session:/new'), provider: 'codex' };
		for (const client of clients) {
			client.sent.length = 0;
		}
		stateManager.createSession(summary);
		assert.deepStrictEqual({
			listed,
			added: clients.map(client => client.sent.filter(message => isJsonRpcNotification(message) && message.method === 'root/sessionAdded').length),
		}, {
			listed: [clients[0], clients[1], clients[2], clients[3]].map((_, index) =>
				agentService.listedSessions.filter(meta => index >= 2 || meta.session.scheme !== 'ahp-session').map(meta => [meta.provider, meta.session.toString()])),
			added: [0, 0, 1, 1],
		});
	});

	test('new host honors old client-chosen creation resources and declares standard identity support', async () => {
		const client = connectClient('old-vscode', ['ahp-root://'], editorWindowAgentHostClientInfo);
		const initialize = findResponse(client.sent, 1);
		assert.ok(initialize && isJsonRpcResponse(initialize) && hasKey(initialize, { result: true }));
		assert.strictEqual(supportsAgentHostSessionUris(initialize.result as InitializeResult), true);
		const pending = waitForResponse(client, 2);
		client.simulateMessage(request(2, 'createSession', { channel: 'claude:/chosen-by-old-client', provider: 'claude' }));
		await pending;
		assert.deepStrictEqual(agentService.createSessionConfigs.at(-1)?.session?.toString(), 'claude:/chosen-by-old-client');
	});

	test('initial snapshots and reconnect preserve connection-scoped legacy visibility', async () => {
		const legacy = 'codex:/historical';
		const standard = 'ahp-session:/fresh';
		for (const resource of [legacy, standard]) {
			stateManager.createSession({ ...makeSessionSummary(resource), provider: 'codex' });
			agentService.listedSessions.push({ session: URI.parse(resource), provider: 'codex', startTime: 1000, modifiedTime: 2000 });
		}
		const results = [];
		for (const [clientId, clientInfo, meta] of [
			['legacy', editorWindowAgentHostClientInfo, undefined],
			['modern', agentsWindowAgentHostClientInfo, { [AgentHostSessionUrisCapabilityMetaKey]: true }],
			['unmarked', undefined, undefined],
		] as const) {
			const initial = connectClient(clientId, ['ahp-root://', legacy, standard], clientInfo, meta);
			const initialized = findResponse(initial.sent, 1);
			assert.ok(initialized && isJsonRpcResponse(initialized) && hasKey(initialized, { result: true }));
			const initialResources = (initialized.result as InitializeResult).snapshots.map(snapshot => snapshot.resource);
			const legacyCreation = clientConnections.usesLegacySessionUris(clientId);
			initial.simulateClose();
			const resumed = new MockProtocolTransport();
			server.simulateConnection(resumed);
			const reconnecting = waitForResponse(resumed, 2);
			resumed.simulateMessage(request(2, 'reconnect', { channel: 'ahp-root://', clientId, lastSeenServerSeq: stateManager.serverSeq, subscriptions: ['ahp-root://'], _meta: meta }));
			await reconnecting;
			const listing = waitForResponse(resumed, 3);
			resumed.simulateMessage(request(3, 'listSessions', { channel: 'ahp-root://' }));
			const response = await listing;
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { result: true }));
			results.push({ initialResources, legacyCreation, resumedLegacyCreation: clientConnections.usesLegacySessionUris(clientId), sessions: (response.result as ListSessionsResult).items.map(item => item.resource) });
			resumed.simulateClose();
		}
		assert.deepStrictEqual(results, [
			{ initialResources: ['ahp-root://', legacy], legacyCreation: true, resumedLegacyCreation: true, sessions: [legacy] },
			...Array.from({ length: 2 }, () => ({ initialResources: ['ahp-root://', legacy, standard], legacyCreation: false, resumedLegacyCreation: false, sessions: [legacy, standard] })),
		]);
	});

	test('standard session addition, summary changes and removal are hidden only from legacy VS Code', () => {
		const legacy = connectClient('old', ['ahp-root://'], editorWindowAgentHostClientInfo);
		const standard = connectClient('external-standard', ['ahp-root://']);
		legacy.sent.length = 0;
		standard.sent.length = 0;
		const summary = { ...makeSessionSummary('ahp-session:/notifications'), provider: 'claude' };
		stateManager.announceSurfacedSession(summary);
		stateManager.updateSurfacedSessionTitle(summary.resource, 'Retitled');
		stateManager.retractSurfacedSession(summary.resource);
		assert.deepStrictEqual([legacy, standard].map(client => client.sent.filter(isJsonRpcNotification).map(message => message.method)), [
			[],
			['root/sessionAdded', 'root/sessionSummaryChanged', 'root/sessionRemoved'],
		]);
	});

	function connectMissionControlListClient(clientId: string, clientInfo?: Implementation): MockProtocolTransport {
		const relay = disposables.add(new MockProtocolServer());
		disposables.add(new ProtocolServerHandler(
			agentService, stateManager, relay,
			{ sessionSummaryFilter: summary => !readSessionExternal(summary._meta), sessionListAdapter: toMissionControlSessionList },
			disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
			managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, clientId, false));
		relay.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', { clientId, clientInfo, protocolVersions: [PROTOCOL_VERSION] }));
		return transport;
	}

	test('Mission Control excludes external sessions from listings without changing local, SSH or tunnel listings', async () => {
		for (const external of [false, true]) {
			for (const archived of [false, true]) {
				agentService.listedSessions.push({
					session: URI.parse(`copilot:/session-${external}-${archived}`),
					startTime: 0, modifiedTime: 1,
					status: archived ? SessionStatus.Idle | SessionStatus.IsArchived : SessionStatus.Idle,
					_meta: withSessionExternal(undefined, external),
				});
			}
		}
		const listed = [];
		for (const connectionKind of [AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH, AgentHostClientConnectionKind.DevTunnel, AgentHostClientConnectionKind.MissionControl]) {
			const transport = connectionKind === AgentHostClientConnectionKind.MissionControl
				? connectMissionControlListClient('external-list')
				: connectClient(`external-list-${connectionKind}`, undefined, undefined, { 'vscode.clientConnectionKind': connectionKind });
			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			const response = await responsePromise;
			listed.push(hasKey(response, { result: true }) ? (response.result as ListSessionsResult).items.map(item => item.resource) : undefined);
		}
		assert.deepStrictEqual(listed, [
			...Array.from({ length: 3 }, () => agentService.listedSessions.map(item => item.session.toString())),
			agentService.listedSessions.filter(item => !readSessionExternal(item._meta)).map(item => item.session.toString()),
		]);
	});

	test('Mission Control filters listings using current session provenance', async () => {
		for (const external of [false, true]) {
			const summary = { ...makeSessionSummary(`copilot:/current-${external}`), _meta: withSessionExternal(undefined, external) };
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			agentService.listedSessions.push({
				session: URI.parse(summary.resource), startTime: 0, modifiedTime: 1,
				_meta: withSessionExternal(undefined, !external),
			});
		}
		const transport = connectMissionControlListClient('current-provenance');
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;
		assert.deepStrictEqual(hasKey(response, { result: true }) ? (response.result as ListSessionsResult).items.map(item => item.resource) : undefined,
			['copilot:/current-false']);
	});

	for (const restored of [false, true]) {
		test(`Mission Control excludes external session catalogue additions and changes (${restored ? 'restored' : 'surfaced'})`, () => {
			const local = connectClient('external-local', ['ahp-root://']);
			const missionControl = connectMissionControlListClient('external-relay');
			local.sent.length = 0;
			missionControl.sent.length = 0;
			for (const external of [false, true]) {
				const summary = { ...makeSessionSummary(`copilot:/notification-${external}`), _meta: withSessionExternal(undefined, external) };
				if (restored) {
					stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
					stateManager.setSessionSummaryPublished(summary.resource, true);
					stateManager.dispatchServerAction(summary.resource, { type: ActionType.SessionTitleChanged, title: 'Retitled' });
					stateManager.prepareSessionSummariesForListing([stateManager.getSessionSummary(summary.resource)!]);
				} else {
					stateManager.announceSurfacedSession(summary);
					stateManager.updateSurfacedSessionTitle(summary.resource, 'Retitled');
				}
			}
			assert.deepStrictEqual([local, missionControl].map(client => ({
				added: findNotifications(client.sent, 'root/sessionAdded').map(message => (message.params as SessionAddedParams).summary.resource),
				changed: findNotifications(client.sent, 'root/sessionSummaryChanged').map(message => (message.params as SessionSummaryChangedParams).session),
			})), [
				{ added: ['copilot:/notification-false', 'copilot:/notification-true'], changed: ['copilot:/notification-false', 'copilot:/notification-true'] },
				{ added: ['copilot:/notification-false'], changed: ['copilot:/notification-false'] },
			]);
		});
	}

	for (const listed of [false, true]) {
		test(`Mission Control announces an adopted session after ${listed ? 'listing' : 'receiving'} a filtered external session`, async () => {
			const transport = connectMissionControlListClient('adopted-session');
			const local = connectClient('adoption-local', ['ahp-root://']);
			const summary = { ...makeSessionSummary('copilot:/adopted'), _meta: withSessionExternal(undefined, true) };
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			stateManager.setSessionSummaryPublished(summary.resource, true);
			agentService.listedSessions.push({
				session: URI.parse(summary.resource), startTime: 0, modifiedTime: 1, _meta: summary._meta,
			});
			if (listed) {
				const responsePromise = waitForResponse(transport, 2);
				transport.simulateMessage(request(2, 'listSessions'));
				await responsePromise;
			}
			transport.sent.length = 0;
			local.sent.length = 0;
			stateManager.dispatchServerAction(summary.resource, { type: ActionType.SessionMetaChanged, _meta: withSessionExternal(undefined, false) });
			stateManager.setSessionSummaryPublished(summary.resource, true);
			stateManager.prepareSessionSummariesForListing([stateManager.getSessionSummary(summary.resource)!]);
			stateManager.dispatchServerAction(summary.resource, { type: ActionType.SessionTitleChanged, title: 'Adopted title' });
			stateManager.prepareSessionSummariesForListing([stateManager.getSessionSummary(summary.resource)!]);
			assert.deepStrictEqual([transport, local].map(client => ({
				added: findNotifications(client.sent, 'root/sessionAdded').map(message => {
					const added = (message.params as SessionAddedParams).summary;
					return { resource: added.resource, title: added.title, external: readSessionExternal(added._meta) };
				}),
				changed: findNotifications(client.sent, 'root/sessionSummaryChanged').map(message => (message.params as SessionSummaryChangedParams).changes),
			})), [
				{ added: [{ resource: summary.resource, title: summary.title, external: false }], changed: [{ title: 'Adopted title' }] },
				{ added: [], changed: [{ _meta: withSessionExternal(undefined, false) }, { title: 'Adopted title' }] },
			]);
		});
	}

	test('listSessions retains all archived sessions on listeners without a session-list adapter', async () => {
		for (let index = 0; index < 150; index++) {
			agentService.listedSessions.push({
				session: URI.parse(`copilot:/archived-${index}`),
				startTime: 0,
				modifiedTime: index,
				status: SessionStatus.Idle | SessionStatus.IsArchived,
			});
		}
		const listed = [];
		for (const connectionKind of [AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH, AgentHostClientConnectionKind.DevTunnel]) {
			const transport = connectClient(`client-${connectionKind}`, undefined, undefined, {
				'vscode.clientConnectionKind': connectionKind,
			}, connectionKind === AgentHostClientConnectionKind.Local ? AgentHostTransportKind.MessagePort : AgentHostTransportKind.WebSocket);
			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			const response = await responsePromise;
			listed.push(hasKey(response, { result: true }) ? (response.result as ListSessionsResult).items.map(item => item.resource) : undefined);
		}
		const missionControl = connectMissionControlListClient('limited-list');
		const responsePromise = waitForResponse(missionControl, 2);
		missionControl.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;
		const limited = hasKey(response, { result: true }) ? (response.result as ListSessionsResult).items.map(item => item.resource) : undefined;
		assert.deepStrictEqual({ listed, limited }, {
			listed: Array.from({ length: 3 }, () => agentService.listedSessions.map(item => item.session.toString())),
			limited: agentService.listedSessions.slice(50).map(item => item.session.toString()),
		});
	});

	for (const archivedCount of [0, 99, 100, 101, 150]) {
		test(`Mission Control listSessions retains all non-archived sessions and the most recent 100 of ${archivedCount} archived sessions`, async () => {
			const active = Array.from({ length: 125 }, (_, index): IAgentSessionMetadata => ({
				session: URI.parse(`copilot:/active-${index}`),
				startTime: 0,
				modifiedTime: 0,
				...(index % 2 === 0 ? { status: SessionStatus.InProgress | SessionStatus.IsRead } : {}),
			}));
			const archived = Array.from({ length: archivedCount }, (_, index): IAgentSessionMetadata => ({
				session: URI.parse(`${index % 2 === 0 ? 'copilot' : 'codex'}:/archived-${index}`),
				startTime: archivedCount - index,
				modifiedTime: index,
				status: SessionStatus.Idle | SessionStatus.IsArchived | SessionStatus.IsRead,
			}));
			agentService.listedSessions.push(...active.slice(0, 50), ...archived, ...active.slice(50));
			const transport = connectMissionControlListClient('client-list-archives');
			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			const response = await responsePromise;
			const result = hasKey(response, { result: true }) ? response.result as ListSessionsResult : undefined;
			assert.deepStrictEqual({
				resources: result?.items.map(item => item.resource),
				storedCount: agentService.listedSessions.length,
			}, {
				resources: [
					...active.slice(0, 50),
					...archived.slice(Math.max(0, archivedCount - 100)),
					...active.slice(50),
				].map(item => item.session.toString()),
				storedCount: active.length + archivedCount,
			});
		});
	}

	test('Mission Control listSessions applies the archive limit to current status and modification time', async () => {
		for (let index = 0; index < 102; index++) {
			agentService.listedSessions.push({
				session: URI.parse(`copilot:/archived-${index}`),
				startTime: 0,
				modifiedTime: index,
				status: SessionStatus.Idle | SessionStatus.IsArchived,
			});
		}
		for (const [index, status, modifiedTime] of [
			[0, SessionStatus.Idle | SessionStatus.IsArchived, 2000],
			[101, SessionStatus.Idle, 101],
		] as const) {
			stateManager.restoreSession({
				...makeSessionSummary(`copilot:/archived-${index}`),
				status,
				createdAt: new Date(0).toISOString(),
				modifiedAt: new Date(modifiedTime).toISOString(),
			}, [], creationTimeChatStorageResource);
		}
		const transport = connectMissionControlListClient('client-list-live-archives');
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;
		const result = hasKey(response, { result: true }) ? response.result as ListSessionsResult : undefined;
		assert.deepStrictEqual(result?.items.map(item => item.resource), [
			'copilot:/archived-0',
			...Array.from({ length: 100 }, (_, index) => `copilot:/archived-${index + 2}`),
		]);
	});

	test('Mission Control listSessions does not prevent subscribing to older archived sessions', async () => {
		const resource = 'copilot:/archived-0';
		stateManager.restoreSession({
			...makeSessionSummary(resource),
			status: SessionStatus.Idle | SessionStatus.IsArchived,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
		}, [], creationTimeChatStorageResource);
		for (let index = 0; index < 101; index++) {
			agentService.listedSessions.push({
				session: URI.parse(`copilot:/archived-${index}`),
				startTime: 0,
				modifiedTime: index,
				status: SessionStatus.Idle | SessionStatus.IsArchived,
			});
		}
		const transport = connectMissionControlListClient('client-list-old-archive');
		const listing = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const listResponse = await listing;
		const result = hasKey(listResponse, { result: true }) ? listResponse.result as ListSessionsResult : undefined;
		const subscription = waitForResponse(transport, 3);
		transport.simulateMessage(request(3, 'subscribe', { channel: resource }));
		const subscribeResponse = await subscription;
		const snapshot = hasKey(subscribeResponse, { result: true }) ? (subscribeResponse.result as SubscribeResult).snapshot : undefined;
		assert.deepStrictEqual({
			listed: result?.items.some(item => item.resource === resource),
			subscribed: snapshot?.resource,
		}, {
			listed: false,
			subscribed: resource,
		});
	});

	test('Mission Control listSessions applies the archive limit after legacy-client visibility filtering', async () => {
		for (const scheme of ['copilot', 'ahp-session']) {
			for (let index = 0; index < 101; index++) {
				agentService.listedSessions.push({
					session: URI.parse(`${scheme}:/archived-${index}`),
					provider: 'copilot',
					startTime: 0,
					modifiedTime: index + (scheme === 'ahp-session' ? 1000 : 0),
					status: SessionStatus.Idle | SessionStatus.IsArchived,
				});
			}
		}
		const transport = connectMissionControlListClient('legacy-list-archives', editorWindowAgentHostClientInfo);
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;
		const result = hasKey(response, { result: true }) ? response.result as ListSessionsResult : undefined;
		assert.deepStrictEqual(result?.items.map(item => item.resource), Array.from({ length: 100 }, (_, index) => `copilot:/archived-${index + 1}`));
	});

	test('Mission Control listSessions applies the archive limit after current directory grants', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'relay-archived-sessions-'));
		try {
			const workspace = join(path, 'workspace');
			const outside = join(path, 'outside');
			await Promise.all([mkdir(workspace), mkdir(outside)]);
			const relay = disposables.add(new MockProtocolServer());
			const scopedHandler = disposables.add(new ProtocolServerHandler(
				agentService, stateManager, relay,
				{ allowExtensionMethods: false, relayRoots: [workspace], sessionListAdapter: toMissionControlSessionList },
				disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
				managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			for (let index = 0; index < 101; index++) {
				agentService.listedSessions.push({
					session: URI.parse(`copilot:/archived-${index}`),
					startTime: 0,
					modifiedTime: index,
					status: SessionStatus.Idle | SessionStatus.IsArchived,
					workingDirectories: [URI.file(workspace)],
				});
			}
			agentService.listedSessions.push({
				session: URI.parse('copilot:/outside'),
				startTime: 0,
				modifiedTime: 2000,
				status: SessionStatus.Idle | SessionStatus.IsArchived,
				workingDirectories: [URI.file(workspace)],
			});
			stateManager.restoreSession({
				...makeSessionSummary('copilot:/outside'),
				status: SessionStatus.Idle | SessionStatus.IsArchived,
				modifiedAt: new Date(2000).toISOString(),
				workingDirectories: [URI.file(outside).toString()],
			}, [], creationTimeChatStorageResource);
			const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'archive-listing-lane', false));
			relay.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', { clientId: 'archive-listing-lane', protocolVersions: [PROTOCOL_VERSION] }));
			transport.simulateMessage(request(2, 'listSessions'));
			await scopedHandler.whenIdle();
			const response = findResponse(transport.sent, 2);
			const result = response && hasKey(response, { result: true }) ? response.result as ListSessionsResult : undefined;
			assert.deepStrictEqual(result?.items.map(item => item.resource), Array.from({ length: 100 }, (_, index) => `copilot:/archived-${index + 1}`));
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('clients without chat URI support see a chat only in the session it was created in (Block 4)', async () => {
		const a = 'ahp-session:/move-a';
		const b = 'ahp-session:/move-b';
		const promoted = 'ahp-session:/promoted';
		for (const resource of [a, b]) {
			stateManager.restoreSession(makeSessionSummary(resource), [], creationTimeChatStorageResource);
			agentService.listedSessions.push({ session: URI.parse(resource), provider: 'copilot', startTime: 1000, modifiedTime: 2000 });
		}
		const moved = buildChatUri(a, 'moved');
		const promotedChat = buildChatUri(a, 'promoted');
		stateManager.addChat(a, moved, moved);
		stateManager.addChat(a, promotedChat, promotedChat);
		const sessionsMeta = { [AgentHostSessionUrisCapabilityMetaKey]: true };
		const clients = [
			connectClient('legacy', ['ahp-root://', a, b], editorWindowAgentHostClientInfo, sessionsMeta),
			connectClient('modern', ['ahp-root://', a, b], editorWindowAgentHostClientInfo, { ...sessionsMeta, [AgentHostChatUrisCapabilityMetaKey]: true }),
		];
		for (const client of clients) {
			client.sent.length = 0;
		}

		stateManager.transferChats(a, b, [moved], undefined);
		stateManager.promoteChats(a, { ...makeSessionSummary(promoted), defaultChat: promotedChat }, undefined, [promotedChat]);
		agentService.listedSessions.push({ session: URI.parse(promoted), provider: 'copilot', startTime: 1000, modifiedTime: 2000 });

		const results = [];
		for (const client of clients) {
			const actions = client.sent.filter(isJsonRpcNotification).filter(message => message.method === 'action').map(message => {
				const { channel, action } = message.params as { channel: string; action: { type: string; chat?: string; chats?: string[]; summary?: { resource: string } } };
				return `${action.type} ${channel} ${action.chat ?? action.summary?.resource ?? action.chats?.join(',')}`;
			}).filter(entry => entry.startsWith('session/chat'));
			const added = client.sent.filter(isJsonRpcNotification).filter(message => message.method === 'root/sessionAdded').length;
			const listing = waitForResponse(client, 2);
			client.simulateMessage(request(2, 'listSessions', { channel: 'ahp-root://' }));
			const listed = await listing;
			assert.ok(isJsonRpcResponse(listed) && hasKey(listed, { result: true }));
			results.push({ actions, added, listed: (listed.result as ListSessionsResult).items.map(item => item.resource).sort() });
		}

		assert.deepStrictEqual(results, [{
			// The moved chat leaves A for such a client and never appears in B; the promoted session isn't announced.
			actions: [
				// The target's default chat keeps its title once it shares the session with another chat.
				`session/chatUpdated ${b} ${buildDefaultChatUri(b)}`,
				`session/chatRemoved ${a} ${moved}`,
				`session/chatsReordered ${b} ${buildDefaultChatUri(b)}`,
				`session/chatRemoved ${a} ${promotedChat}`,
			],
			added: 0,
			listed: [a, b].sort(),
		}, {
			actions: [
				`session/chatUpdated ${b} ${buildDefaultChatUri(b)}`,
				`session/chatRemoved ${a} ${moved}`,
				`session/chatAdded ${b} ${moved}`,
				`session/chatsReordered ${b} ${moved},${buildDefaultChatUri(b)}`,
				`session/chatRemoved ${a} ${promotedChat}`,
			],
			added: 1,
			listed: [a, b, promoted].sort(),
		}]);
	});

	test('clients without chat URI support see no session while the origins of moved chats are unknown (Block 4)', async () => {
		const a = 'ahp-session:/unknown-origins';
		stateManager.restoreSession(makeSessionSummary(a), [], creationTimeChatStorageResource);
		agentService.listedSessions.push({ session: URI.parse(a), provider: 'copilot', startTime: 1000, modifiedTime: 2000 });
		const sessionsMeta = { [AgentHostSessionUrisCapabilityMetaKey]: true };
		const clients = [
			connectClient('legacy', ['ahp-root://'], editorWindowAgentHostClientInfo, sessionsMeta),
			connectClient('modern', ['ahp-root://'], editorWindowAgentHostClientInfo, { ...sessionsMeta, [AgentHostChatUrisCapabilityMetaKey]: true }),
		];
		let requestId = 1;
		const list = async () => {
			const listed: string[][] = [];
			for (const client of clients) {
				const id = ++requestId;
				const listing = waitForResponse(client, id);
				client.simulateMessage(request(id, 'listSessions', { channel: 'ahp-root://' }));
				const response = await listing;
				assert.ok(isJsonRpcResponse(response) && hasKey(response, { result: true }));
				listed.push((response.result as ListSessionsResult).items.map(item => item.resource));
			}
			return listed;
		};

		stateManager.setMovedChatOriginsKnown(false);
		const unknown = await list();
		stateManager.setMovedChatOriginsKnown(true);

		assert.deepStrictEqual({ unknown, known: await list() }, {
			unknown: [[], [a]],
			known: [[a], [a]],
		});
	});

	test('while the origins of moved chats load, only clients without chat URI support wait for them to list sessions (Block 4)', async () => {
		const a = 'ahp-session:/loading-origins';
		stateManager.restoreSession(makeSessionSummary(a), [], creationTimeChatStorageResource);
		agentService.listedSessions.push({ session: URI.parse(a), provider: 'copilot', startTime: 1000, modifiedTime: 2000 });
		const sessionsMeta = { [AgentHostSessionUrisCapabilityMetaKey]: true };
		const legacy = connectClient('legacy', ['ahp-root://'], editorWindowAgentHostClientInfo, sessionsMeta);
		const modern = connectClient('modern', ['ahp-root://'], editorWindowAgentHostClientInfo, { ...sessionsMeta, [AgentHostChatUrisCapabilityMetaKey]: true });
		const items = (response: ProtocolMessage) => {
			assert.ok(isJsonRpcResponse(response) && hasKey(response, { result: true }));
			return (response.result as ListSessionsResult).items.map(item => item.resource);
		};
		stateManager.beginMovedChatOriginsLoad();

		const legacyListing = waitForResponse(legacy, 101);
		legacy.simulateMessage(request(101, 'listSessions', { channel: 'ahp-root://' }));
		const modernListing = waitForResponse(modern, 102);
		modern.simulateMessage(request(102, 'listSessions', { channel: 'ahp-root://' }));
		const modernItems = items(await modernListing);
		const legacyAnsweredWhileLoading = await raceTimeout(legacyListing.then(() => true), 50);
		stateManager.setMovedChatOriginsKnown(true);

		assert.deepStrictEqual({ modernItems, legacyAnsweredWhileLoading, legacyItems: items(await legacyListing) }, {
			modernItems: [a],
			legacyAnsweredWhileLoading: undefined,
			legacyItems: [a],
		});
	});

	test('clients without chat URI support do not see opaque defaults or opaque chats', async () => {
		const opaqueDefaultChat = 'ahp-chat:/11111111-1111-4111-8111-111111111111';
		const opaquePeer = 'ahp-chat:/22222222-2222-4222-8222-222222222222';
		const laterOpaquePeer = 'ahp-chat:/33333333-3333-4333-8333-333333333333';
		const opaqueSession = 'ahp-session:/opaque-default';
		const shapedSession = 'ahp-session:/shaped-default';
		stateManager.restoreSession({ ...makeSessionSummary(opaqueSession), defaultChat: opaqueDefaultChat }, [], creationTimeChatStorageResource);
		stateManager.restoreSession(makeSessionSummary(shapedSession), [], creationTimeChatStorageResource);
		stateManager.addChat(opaqueSession, opaquePeer, opaquePeer);
		stateManager.addChat(shapedSession, opaquePeer, opaquePeer);
		for (const resource of [opaqueSession, shapedSession]) {
			agentService.listedSessions.push({ session: URI.parse(resource), provider: 'copilot', startTime: 1000, modifiedTime: 2000 });
		}
		const shapedDefaultChat = buildDefaultChatUri(shapedSession);
		const sessionsMeta = { [AgentHostSessionUrisCapabilityMetaKey]: true };
		const results: { clientId: string; initialChats: unknown[]; items: unknown[]; opaqueChatSubscribeFailed: boolean; actions: unknown[] }[] = [];
		const clients: ReturnType<typeof connectClient>[] = [];
		for (const [clientId, clientInfo, meta] of [
			['legacy', editorWindowAgentHostClientInfo, sessionsMeta],
			['modern', editorWindowAgentHostClientInfo, { ...sessionsMeta, [AgentHostChatUrisCapabilityMetaKey]: true }],
			['unmarked', undefined, undefined],
		] as const) {
			const client = connectClient(clientId, ['ahp-root://', opaqueSession, shapedSession], clientInfo, meta);
			const initialized = findResponse(client.sent, 1);
			assert.ok(initialized && isJsonRpcResponse(initialized) && hasKey(initialized, { result: true }));
			const snapshots = (initialized.result as InitializeResult).snapshots;
			const initialChats = snapshots.map(snapshot => hasKey(snapshot.state, { chats: true }) ? [snapshot.resource, (snapshot.state.chats as { resource: string }[]).map(chat => chat.resource)] : snapshot.resource);

			const listing = waitForResponse(client, 2);
			client.simulateMessage(request(2, 'listSessions', { channel: 'ahp-root://' }));
			const listed = await listing;
			assert.ok(isJsonRpcResponse(listed) && hasKey(listed, { result: true }));
			const items = (listed.result as ListSessionsResult).items.map(item => [item.resource, item.chats?.map(chat => chat.resource)]);

			const subscribing = waitForResponse(client, 3);
			client.simulateMessage(request(3, 'subscribe', { channel: opaquePeer }));
			const subscribed = await subscribing;
			results.push({ clientId, initialChats, items, opaqueChatSubscribeFailed: hasKey(subscribed, { error: true }), actions: [] as unknown[] });
			clients.push(client);
		}
		for (const client of clients) {
			client.sent.length = 0;
		}
		stateManager.addChat(shapedSession, laterOpaquePeer, laterOpaquePeer);
		stateManager.dispatchServerAction(shapedSession, { type: ActionType.SessionChatsReordered, chats: [laterOpaquePeer, opaquePeer, shapedDefaultChat] });
		clients.forEach((client, index) => {
			results[index].actions = client.sent.filter(isJsonRpcNotification).filter(message => message.method === 'action').map(message => {
				const action = (message.params as { action: { type: string; chats?: string[]; summary?: { resource: string } } }).action;
				return [action.type, action.summary?.resource ?? action.chats];
			});
		});
		assert.deepStrictEqual(results.map(r => ({ ...r, opaqueChatSubscribeFailed: undefined })).map(r => [r.clientId, r.initialChats, r.items, r.actions]), [
			['legacy', ['ahp-root://', [shapedSession, [shapedDefaultChat]]], [[shapedSession, [shapedDefaultChat]]], [[ActionType.SessionChatsReordered, [shapedDefaultChat]]]],
			...['modern', 'unmarked'].map(clientId => [clientId,
				['ahp-root://', [opaqueSession, [opaqueDefaultChat, opaquePeer]], [shapedSession, [shapedDefaultChat, opaquePeer]]],
				[[opaqueSession, [opaqueDefaultChat, opaquePeer]], [shapedSession, [shapedDefaultChat, opaquePeer]]],
				[[ActionType.SessionChatAdded, laterOpaquePeer], [ActionType.SessionChatsReordered, [laterOpaquePeer, opaquePeer, shapedDefaultChat]]]]),
		]);
		assert.deepStrictEqual(results.map(r => r.opaqueChatSubscribeFailed), [true, false, false]);
	});

	test('listSessions includes project metadata', async () => {
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			project: { uri: URI.file('/workspace/project'), displayName: 'Project' },
			summary: 'Session Summary',
		});

		const transport = connectClient('client-list');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items.map(item => item.project), [{ uri: URI.file('/workspace/project').toString(), displayName: 'Project' }]);
	});

	test('listSessions exposure does not suppress a global sessionAdded notification', async () => {
		const summary = makeSessionSummary();
		const transportA = connectClient('client-list-exposed');
		const transportB = connectClient('client-list-missing');
		transportA.sent.length = 0;
		transportB.sent.length = 0;

		let responsePromise = waitForResponse(transportB, 2);
		transportB.simulateMessage(request(2, 'listSessions'));
		await responsePromise;

		agentService.listedSessions.push({
			session: URI.parse(summary.resource),
			startTime: Date.parse(summary.createdAt),
			modifiedTime: Date.parse(summary.modifiedAt),
			summary: summary.title,
			status: summary.status,
		});
		responsePromise = waitForResponse(transportA, 2);
		transportA.simulateMessage(request(2, 'listSessions'));
		await responsePromise;
		transportA.sent.length = 0;
		transportB.sent.length = 0;

		stateManager.announceSurfacedSession(summary);

		assert.deepStrictEqual({
			exposedClient: findNotifications(transportA.sent, 'root/sessionAdded').length,
			missingClient: findNotifications(transportB.sent, 'root/sessionAdded').length,
		}, {
			exposedClient: 1,
			missingClient: 1,
		});
	});

	test('listSessions publishes only changed canonical fields for restored sessions', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const project = { uri: 'file:///test-project', displayName: 'Test Project' };
			const summary = {
				...makeSessionSummary(),
				project,
				workingDirectories: ['file:///test-project'],
				changes: { additions: 1, deletions: 2, files: 3 },
				_meta: { live: 'current' },
			};
			const startedAt = new Date(Date.parse(summary.modifiedAt) + 1000).toISOString();
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			agentService.listedSessions.push({
				session: URI.parse(summary.resource),
				startTime: Date.parse(summary.createdAt),
				modifiedTime: Date.parse(summary.modifiedAt),
				summary: summary.title,
				status: summary.status,
				project: { uri: URI.parse(project.uri), displayName: project.displayName },
				workingDirectories: summary.workingDirectories.map(directory => URI.parse(directory)),
				changes: { ...summary.changes },
				_meta: { providerOnly: true, live: 'stale' },
			});

			const transport = connectClient('client-list-status');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			const response = await responsePromise;
			const listedMeta = (response as unknown as { result: ListSessionsResult }).result.items[0]._meta;
			transport.sent.length = 0;

			stateManager.dispatchServerAction(buildDefaultChatUri(sessionUri), chatTurnStarted('turn-1', 'hello', startedAt));
			await new Promise(resolve => setTimeout(resolve, 150));

			const summaryChanges = transport.sent
				.filter(isJsonRpcNotification)
				.filter(message => message.method === 'root/sessionSummaryChanged')
				.map(message => (message.params as SessionSummaryChangedParams).changes);
			assert.deepStrictEqual({ listedMeta, summaryChanges }, {
				listedMeta: { providerOnly: true, live: 'current' },
				summaryChanges: [{
					modifiedAt: startedAt,
					status: SessionStatus.InProgress,
					chats: [{
						resource: buildDefaultChatUri(sessionUri),
						title: '',
						origin: { kind: MessageKind.User },
						status: SessionStatus.InProgress,
					}],
				}],
			});
		});
	});

	test('repeated listSessions flushes a pending status before returning the new baseline', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const summary = makeSessionSummary();
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			const listedSession: IAgentSessionMetadata = {
				session: URI.parse(summary.resource),
				startTime: Date.parse(summary.createdAt),
				modifiedTime: Date.parse(summary.modifiedAt),
				summary: summary.title,
				status: summary.status,
			};
			agentService.listedSessions.push(listedSession);

			const transport = connectClient('client-repeat-list-status');
			transport.sent.length = 0;
			let responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			await responsePromise;
			transport.sent.length = 0;

			stateManager.dispatchServerAction(buildDefaultChatUri(sessionUri), chatTurnStarted('turn-1', 'hello'));
			agentService.listedSessions[0] = { ...listedSession, status: SessionStatus.InProgress };
			responsePromise = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'listSessions'));
			const response = await responsePromise;
			const listedStatus = (response as unknown as { result: ListSessionsResult }).result.items[0].status;

			stateManager.dispatchServerAction(buildDefaultChatUri(sessionUri), chatTurnComplete('turn-1', 1));
			await new Promise(resolve => setTimeout(resolve, 150));

			const statusChanges = transport.sent
				.filter(isJsonRpcNotification)
				.filter(message => message.method === 'root/sessionSummaryChanged')
				.map(message => (message.params as SessionSummaryChangedParams).changes.status);
			assert.deepStrictEqual({ listedStatus, statusChanges }, {
				listedStatus: SessionStatus.InProgress,
				statusChanges: [SessionStatus.InProgress, SessionStatus.Idle],
			});
		});
	});

	test('repeated listSessions refreshes a stale snapshot before its response', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const summary = makeSessionSummary();
			const startedAt = new Date(Date.parse(summary.modifiedAt) + 1000).toISOString();
			stateManager.restoreSession(summary, [], creationTimeChatStorageResource);
			agentService.listedSessions.push({
				session: URI.parse(summary.resource),
				startTime: Date.parse(summary.createdAt),
				modifiedTime: Date.parse(summary.modifiedAt),
				summary: summary.title,
				status: summary.status,
			});

			const transport = connectClient('client-stale-list-status');
			transport.sent.length = 0;
			let responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'listSessions'));
			await responsePromise;
			transport.sent.length = 0;

			agentService.afterListSessionsSnapshot = () => {
				agentService.afterListSessionsSnapshot = undefined;
				stateManager.dispatchServerAction(buildDefaultChatUri(sessionUri), chatTurnStarted('turn-1', 'hello', startedAt));
			};
			responsePromise = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'listSessions'));
			await responsePromise;

			const observed = transport.sent.flatMap(message => {
				if (isJsonRpcNotification(message) && message.method === 'root/sessionSummaryChanged') {
					return [{ kind: 'notification', status: (message.params as SessionSummaryChangedParams).changes.status }];
				}
				if (isJsonRpcResponse(message) && message.id === 3 && hasKey(message, { result: true })) {
					return [{ kind: 'response', status: (message.result as ListSessionsResult).items[0].status }];
				}
				return [];
			});
			assert.deepStrictEqual(observed, [
				{ kind: 'notification', status: SessionStatus.InProgress },
				{ kind: 'response', status: SessionStatus.InProgress },
			]);
		});
	});

	test('listSessions omits project metadata when absent', async () => {
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Session Summary',
		});

		const transport = connectClient('client-list-no-project');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items.map(item => item.project), [undefined]);
	});

	test('listSessions surfaces the changes summary from the agent', async () => {
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Session With Changesets',
			changes: {
				additions: 5,
				deletions: 2,
				files: 3,
			},
		});

		const transport = connectClient('client-list-changesets');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items[0].changes, {
			additions: 5,
			deletions: 2,
			files: 3,
		});
	});

	test('listSessions carries the workspace-less marker on _meta', async () => {
		// Regression: the client resolves a session's kind (quick chat vs.
		// workspace) from `_meta.workspaceless`, and a listing is the first
		// thing it sees after a window reload.
		// Dropping `_meta` here made every restored quick chat look
		// workspace-bound and leak the host's scratch cwd as a workspace folder.
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Quick Chat',
			workingDirectories: [URI.file('/home/user/.copilot/chats/session-1')],
			_meta: withSessionWorkspaceless(undefined, true),
		});

		const transport = connectClient('client-list-workspaceless');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items.map(item => readSessionWorkspaceless(item._meta)), [true]);
	});

	test('listSessions carries external provenance on _meta', async () => {
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Native Chat',
			_meta: withSessionExternal(undefined, true),
		});

		const transport = connectClient('client-list-external');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items.map(item => readSessionExternal(item._meta)), [true]);
	});

	test('listSessions carries the provider-qualified Codex model on namespaced _meta', async () => {
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Codex Session',
			model: { id: '@provider=openai:gpt-5.6-sol' },
			_meta: withCodexSessionModel(undefined, { id: '@provider=openai:gpt-5.6-sol' }),
		});

		const transport = connectClient('client-list-codex-model');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;
		const result = (response as unknown as { result: ListSessionsResult }).result;

		assert.deepStrictEqual(result.items.map(item => readCodexSessionModel(item)), [{ id: '@provider=openai:gpt-5.6-sol' }]);
	});

	test('listSessions carries ordered lightweight chats and default chat identity', async () => {
		const defaultChat = URI.parse(`${sessionUri}/chat/default`);
		const peerChat = URI.parse(`${sessionUri}/chat/peer`);
		const unknownStatusChat = URI.parse(`${sessionUri}/chat/unknown`);
		const activeChat = URI.parse(`${sessionUri}/chat/active`);
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Session Summary',
			chats: [
				{ chat: defaultChat, kind: 'default', summary: 'Default Chat', isRead: true },
				{ chat: peerChat, kind: 'peer', summary: 'Peer Chat', origin: { kind: ChatOriginKind.Fork, chat: defaultChat.toString(), turnId: 'turn-1' }, interactivity: ChatInteractivity.Hidden, archived: true, isRead: false },
				{ chat: unknownStatusChat, kind: 'peer', summary: 'Unknown Status Chat' },
				{ chat: activeChat, kind: 'peer', summary: 'Active Chat', status: SessionStatus.InProgress | SessionStatus.IsRead, isRead: true },
			],
		});

		const transport = connectClient('client-list-chats');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'listSessions'));
		const response = await responsePromise;

		const result = (response as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual({
			chats: result.items[0].chats,
			defaultChat: result.items[0].defaultChat,
		}, {
			chats: [
				{ resource: defaultChat.toString(), title: 'Default Chat', origin: undefined, status: SessionStatus.Idle | SessionStatus.IsRead },
				{ resource: peerChat.toString(), title: 'Peer Chat', status: SessionStatus.Idle | SessionStatus.IsArchived, origin: { kind: ChatOriginKind.Fork, chat: defaultChat.toString(), turnId: 'turn-1' }, interactivity: ChatInteractivity.Hidden, archived: true },
				{ resource: unknownStatusChat.toString(), title: 'Unknown Status Chat', origin: undefined },
				{ resource: activeChat.toString(), title: 'Active Chat', origin: undefined, status: SessionStatus.InProgress | SessionStatus.IsRead },
			],
			defaultChat: defaultChat.toString(),
		});
	});

	test('listSessions omits _meta when the agent provides none', async () => {
		// The wire item is built field by field and `satisfies SessionSummary`
		// cannot catch a dropped optional, so pin the absent case too: a
		// listing must not start manufacturing an empty `_meta` bag that later
		// overwrites a richer one on the client.
		agentService.listedSessions.push({
			session: URI.parse(sessionUri),
			startTime: 1000,
			modifiedTime: 2000,
			summary: 'Session Summary',
		});

		const transport = connectClient('client-list-no-meta');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		transport.simulateMessage(request(2, 'listSessions'));
		const resp = await responsePromise;

		const result = (resp as unknown as { result: ListSessionsResult }).result;
		assert.deepStrictEqual(result.items.map(item => item._meta), [undefined]);
	});

	test('createSession forwards request metadata and broadcasts project in sessionAdded summary', async () => {
		const transport = connectClient('client-create');
		transport.sent.length = 0;
		const responsePromise = waitForResponse(transport, 2);

		const newSession = URI.parse('copilot:///created-session').toString();
		const _meta = { multiRoot: { workspaceFile: 'file:///demo.code-workspace' } };
		transport.simulateMessage(request(2, 'createSession', { channel: newSession, _meta }));
		const resp = await responsePromise;

		const added = findNotifications(transport.sent, 'root/sessionAdded')[0];
		assert.deepStrictEqual({
			result: (resp as { result: null }).result,
			project: (added!.params as SessionAddedParams).summary.project,
			_meta: agentService.createSessionConfigs.at(-1)?._meta,
		}, {
			result: null,
			project: { uri: 'file:///created-project', displayName: 'Created Project' },
			_meta,
		});
	});

	test('createSession captures the initiating Editor or Agents Window client', async () => {
		const actual = [];
		for (const clientInfo of [editorWindowAgentHostClientInfo, agentsWindowAgentHostClientInfo]) {
			const transport = connectClient(clientInfo.name, undefined, clientInfo);
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createSession', {
				channel: `copilot:///${clientInfo.name}`,
				_meta: withSessionInitiator({ preserved: true }, { name: 'request-supplied-client' }),
			}));
			await response;
			const config = agentService.createSessionConfigs.at(-1);
			actual.push({ initiator: readSessionInitiator(config), preserved: config?._meta?.preserved });
		}
		assert.deepStrictEqual(actual, [editorWindowAgentHostClientInfo, agentsWindowAgentHostClientInfo].map(initiator => ({ initiator, preserved: true })));
	});

	test('whenIdle waits for in-flight protocol requests after disposal', async () => {
		const transport = connectClient('client-drain');
		agentService.createSessionBarrier = new DeferredPromise<void>();
		const newSession = URI.parse('copilot:///drain-session').toString();
		transport.simulateMessage(request(2, 'createSession', { channel: newSession }));
		handler.dispose();
		let idle = false;
		const whenIdle = handler.whenIdle().then(() => idle = true);

		await Promise.resolve();
		const idleWhileRequestPending = idle;
		agentService.createSessionBarrier.complete();
		await whenIdle;

		assert.deepStrictEqual({
			idleWhileRequestPending,
			idleAfterRequest: idle,
		}, {
			idleWhileRequestPending: false,
			idleAfterRequest: true,
		});
	});

	test('whenIdle waits for reconnect subscription restoration', async () => {
		stateManager.createSession(makeSessionSummary());
		const initialTransport = connectClient('client-drain-reconnect', [sessionUri]);
		const initialResponse = findResponse(initialTransport.sent, 1) as { result: InitializeResult };
		initialTransport.simulateClose();
		agentService.subscribeBarrier = new DeferredPromise<void>();

		const reconnectTransport = new MockProtocolTransport();
		server.simulateConnection(reconnectTransport);
		reconnectTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-drain-reconnect',
			lastSeenServerSeq: initialResponse.result.serverSeq,
			subscriptions: [sessionUri],
		}));
		await Promise.resolve();
		let idle = false;
		const whenIdle = handler.whenIdle().then(() => idle = true);

		await Promise.resolve();
		const idleWhileRestoring = idle;
		agentService.subscribeBarrier.complete();
		await whenIdle;

		assert.deepStrictEqual({
			idleWhileRestoring,
			idleAfterRestore: idle,
		}, {
			idleWhileRestoring: false,
			idleAfterRestore: true,
		});
	});

	test('disconnect cancels pending reconnect subscription restoration', async () => {
		stateManager.createSession(makeSessionSummary());
		const initialTransport = connectClient('client-reconnect-cancel', [sessionUri]);
		const initialResponse = findResponse(initialTransport.sent, 1) as { result: InitializeResult };
		initialTransport.simulateClose();
		agentService.unsubscribeCalls.length = 0;
		agentService.subscribeBarrier = new DeferredPromise<void>();

		const reconnectTransport = new MockProtocolTransport();
		server.simulateConnection(reconnectTransport);
		reconnectTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-reconnect-cancel',
			lastSeenServerSeq: initialResponse.result.serverSeq,
			subscriptions: [sessionUri],
		}));
		await Promise.resolve();
		reconnectTransport.simulateClose();
		await agentService.subscribeBarrier.complete();
		await handler.whenIdle();

		assert.deepStrictEqual({
			subscribes: agentService.subscribeCalls,
			unsubscribes: agentService.unsubscribeCalls,
		}, {
			subscribes: [{ resource: sessionUri, clientId: 'client-reconnect-cancel' }],
			unsubscribes: [{ resource: sessionUri, clientId: 'client-reconnect-cancel' }],
		});
	});

	suite('createChat / disposeChat', () => {
		const peerChat = buildChatUri(sessionUri, 'peer-1');

		test('chat/moved is server-only, and reaches only clients from protocol 1.1.0', async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
			const connect = async (clientId: string, protocolVersions: readonly string[]) => {
				const transport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(transport);
				const response = waitForResponse(transport, 1);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions, clientId, initialSubscriptions: [sessionUri, defaultChatUri] }));
				await response;
				transport.sent.length = 0;
				return transport;
			};
			const current = await connect('moved-current', [PROTOCOL_VERSION]);
			const older = await connect('moved-older', ['1.0.0']);
			const hostActions: ActionType[] = [];
			disposables.add(stateManager.onDidEmitEnvelope(envelope => hostActions.push(envelope.action.type)));

			current.simulateMessage(notification('dispatchAction', { channel: defaultChatUri, clientSeq: 1, action: { type: ActionType.ChatMoved, session: sessionUri } }));
			await timeout(0);
			const rejected = findNotifications(current.sent, 'action').at(-1)?.params as ActionEnvelope | undefined;
			current.sent.length = 0;
			older.sent.length = 0;
			stateManager.dispatchServerAction(defaultChatUri, { type: ActionType.ChatMoved, session: sessionUri, provider: 'other' });
			const received = (transport: MockProtocolTransport) => findNotifications(transport.sent, 'action').map(message => (message.params as ActionEnvelope).action.type);

			assert.deepStrictEqual({
				rejection: { action: rejected?.action.type, reason: rejected?.rejectionReason },
				hostActions,
				current: received(current),
				older: received(older),
			}, {
				rejection: { action: ActionType.ChatMoved, reason: `Server-only action: ${ActionType.ChatMoved}` },
				hostActions: [ActionType.ChatMoved],
				current: [ActionType.ChatMoved],
				older: [],
			});
		});

		test('advertises multipleChatProviders only behind the setting and from protocol 1.1.0', () => {
			const capability = (clientId: string, protocolVersions: readonly string[]) => {
				const transport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions, clientId }));
				const resp = findResponse(transport.sent, 1);
				const result = resp && hasKey(resp, { result: true }) ? resp.result as InitializeResult : undefined;
				return { advertised: result?.multipleChatProviders, hasKey: !!result && Object.hasOwn(result, 'multipleChatProviders') };
			};
			const off = capability('providers-off', [PROTOCOL_VERSION]);
			agentService.multipleChatProvidersEnabled = true;
			assert.deepStrictEqual({
				off,
				on: capability('providers-on', [PROTOCOL_VERSION]),
				older: capability('providers-older', ['1.0.0']),
			}, {
				off: { advertised: undefined, hasKey: false },
				on: { advertised: {}, hasKey: true },
				older: { advertised: undefined, hasKey: false },
			});
		});

		test('the offer a client makes advertises multipleChatProviders only with the client setting on (regression: the default offer never reached 1.1.0)', () => {
			agentService.multipleChatProvidersEnabled = true;
			const advertised = (clientId: string, clientSetting: boolean) => {
				const transport = disposables.add(new MockProtocolTransport());
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions: getAgentHostClientProtocolVersions(clientSetting), clientId }));
				const resp = findResponse(transport.sent, 1);
				const result = resp && hasKey(resp, { result: true }) ? resp.result as InitializeResult : undefined;
				return { negotiated: result?.protocolVersion, multipleChatProviders: result?.multipleChatProviders };
			};
			assert.deepStrictEqual({ off: advertised('offer-off', false), on: advertised('offer-on', true) }, {
				off: { negotiated: '1.0.0', multipleChatProviders: undefined },
				on: { negotiated: PROTOCOL_VERSION, multipleChatProviders: {} },
			});
		});

		test('a client offering multipleChatProviders in initialize _meta turns the host gate on before the handshake answers, except on unauthenticated or passive relay lanes (regression: remote hosts re-initialized after mirroring)', () => {
			const initialize = (clientId: string, meta: Record<string, unknown> | undefined, relay?: { passive?: boolean; authenticated?: boolean }) => {
				agentService.multipleChatProvidersEnabled = false;
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.Unknown, relay ? clientId : undefined, relay?.passive));
				transport.relayAuthenticated = relay?.authenticated;
				server.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions: getAgentHostClientProtocolVersions(true), clientId, _meta: meta }));
				const resp = findResponse(transport.sent, 1);
				const result = resp && hasKey(resp, { result: true }) ? resp.result as InitializeResult : undefined;
				return { multipleChatProviders: result?.multipleChatProviders, hostEnabled: agentService.multipleChatProvidersEnabled };
			};
			const flag = { [AgentHostMultipleChatProvidersMetaKey]: true };
			assert.deepStrictEqual({
				without: initialize('meta-without', undefined),
				with: initialize('meta-with', flag),
				relayUnauthenticated: initialize('meta-relay-unauthenticated', flag, { authenticated: false }),
				relayUnknown: initialize('meta-relay-unknown', flag, {}),
				relayPassive: initialize('meta-relay-passive', flag, { passive: true, authenticated: true }),
				relayAuthenticated: initialize('meta-relay-authenticated', flag, { authenticated: true }),
			}, {
				without: { multipleChatProviders: undefined, hostEnabled: false },
				with: { multipleChatProviders: {}, hostEnabled: true },
				relayUnauthenticated: { multipleChatProviders: undefined, hostEnabled: false },
				relayUnknown: { multipleChatProviders: undefined, hostEnabled: false },
				relayPassive: { multipleChatProviders: undefined, hostEnabled: false },
				relayAuthenticated: { multipleChatProviders: {}, hostEnabled: true },
			});
		});

		test('createChat rejects a provider unless multipleChatProviders is advertised, and forwards it when it is', async () => {
			stateManager.createSession(makeSessionSummary());
			const off = connectClient('client-provider-off');
			off.sent.length = 0;
			const rejected = waitForResponse(off, 2);
			off.simulateMessage(request(2, 'createChat', { channel: sessionUri, chat: peerChat, provider: 'codex' }));
			const rejectedResponse = await rejected;

			agentService.multipleChatProvidersEnabled = true;
			const on = connectClient('client-provider-on');
			on.sent.length = 0;
			const accepted = waitForResponse(on, 2);
			on.simulateMessage(request(2, 'createChat', { channel: sessionUri, chat: peerChat, provider: 'codex' }));
			await accepted;

			assert.deepStrictEqual({
				rejectedCode: hasKey(rejectedResponse as JsonRpcResponse, { error: true }) ? (rejectedResponse as { error: { code: number } }).error.code : undefined,
				created: agentService.createdChats.map(created => created.options),
			}, {
				rejectedCode: JsonRpcErrorCodes.InvalidParams,
				created: [{ provider: 'codex' }],
			});
		});

		test('createChat on the default chat URI is a no-op', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', { channel: sessionUri, chat: buildDefaultChatUri(sessionUri) }));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				created: agentService.createdChats,
			}, {
				result: null,
				created: [],
			});
		});

		test('createChat for an additional chat forwards an exact title and working directories', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				title: '  Exact fresh title  ',
				workingDirectories: [URI.file('/workspace').toString()],
			}));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				created: agentService.createdChats,
				inCatalog: stateManager.getSessionState(sessionUri)?.chats.some(c => c.resource === peerChat),
			}, {
				result: null,
				created: [{
					session: sessionUri,
					chat: peerChat,
					options: {
						title: '  Exact fresh title  ',
						workingDirectories: [URI.file('/workspace')],
					},
				}],
				inCatalog: true,
			});
		});

		test('createChat forwards an initial message with the submitting client context', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-initial-message');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);
			const message = { text: 'Start the fork', origin: { kind: MessageKind.User } };

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				initialMessage: message,
			}));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				options: agentService.createdChats[0].options,
				clientId: agentService.createdChats[0].initialMessageContext?.clientId,
			}, {
				result: null,
				options: { initialMessage: message },
				clientId: 'client-initial-message',
			});
		});

		test('createChat accepts a fork initial message without a separate capability', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-legacy-fork-initial-message');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);
			const message = { text: 'Continue the legacy fork', origin: { kind: MessageKind.User } };

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				source: { kind: ChatSourceKind.Fork, chat: buildDefaultChatUri(sessionUri), turnId: 'turn-1' },
				initialMessage: message,
			}));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				options: agentService.createdChats[0].options,
			}, {
				result: null,
				options: {
					initialMessage: message,
					fork: { source: URI.parse(buildDefaultChatUri(sessionUri)), turnId: 'turn-1' },
				},
			});
		});

		test('createChat forwards an exact title and fork source while ignoring working directories', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				title: '  Exact fork title  ',
				source: { kind: ChatSourceKind.Fork, chat: buildDefaultChatUri(sessionUri), turnId: 'turn-1' },
				workingDirectories: [URI.file('/workspace').toString()],
			}));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				created: agentService.createdChats,
			}, {
				result: null,
				created: [{
					session: sessionUri,
					chat: peerChat,
					options: {
						title: '  Exact fork title  ',
						fork: { source: URI.parse(buildDefaultChatUri(sessionUri)), turnId: 'turn-1' },
					},
				}],
			});
		});

		test('createChat accepts any ahp-chat URI in an opaque session and rejects opaque or foreign URIs otherwise', async () => {
			const opaqueSession = 'copilot:/opaque-session';
			const opaqueDefault = 'ahp-chat:/11111111-1111-4111-8111-111111111111';
			stateManager.createSession({ ...makeSessionSummary(opaqueSession), defaultChat: opaqueDefault });
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			const outcomes: unknown[] = [];
			let id = 2;
			for (const [channel, chat] of [
				[opaqueSession, 'ahp-chat:/x/y'],
				[opaqueSession, buildChatUri(opaqueSession, 'shaped-peer')],
				[sessionUri, 'ahp-chat:/22222222-2222-4222-8222-222222222222'],
				[sessionUri, 'file:///not-a-chat'],
			]) {
				const responsePromise = waitForResponse(transport, id);
				transport.simulateMessage(request(id++, 'createChat', { channel, chat }));
				const resp = await responsePromise as { error?: { code: number } };
				outcomes.push(resp.error?.code);
			}
			assert.deepStrictEqual({
				outcomes,
				created: agentService.createdChats.map(created => created.chat),
			}, {
				outcomes: [undefined, undefined, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
				created: ['ahp-chat:/x/y', buildChatUri(opaqueSession, 'shaped-peer')],
			});
		});

		test('createChat rejects a chat whose client chat id collides with an existing chat', async () => {
			const session = 'copilot:/collision-session';
			const defaultUuid = '33333333-3333-4333-8333-333333333333';
			stateManager.createSession({ ...makeSessionSummary(session), defaultChat: `ahp-chat:/${defaultUuid}` });
			const transport = connectClient('client-cc');
			const lookalike = buildChatUri(session, defaultUuid);
			const normal = 'ahp-chat:/44444444-4444-4444-8444-444444444444';
			const outcomes: unknown[] = [];
			let id = 2;
			for (const chat of [lookalike, normal]) {
				const responsePromise = waitForResponse(transport, id);
				transport.simulateMessage(request(id++, 'createChat', { channel: session, chat }));
				const resp = await responsePromise as { error?: { code: number } };
				outcomes.push(resp.error?.code);
			}
			assert.deepStrictEqual({
				outcomes,
				created: agentService.createdChats.map(created => created.chat),
			}, {
				outcomes: [JsonRpcErrorCodes.InvalidParams, undefined],
				created: [normal],
			});
		});

		test('createChat rejects a source without kind', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				source: {
					chat: buildDefaultChatUri(sessionUri),
					turnId: 'turn-1',
				},
			}));
			const resp = await responsePromise as { error?: { code: number; message: string } };

			assert.deepStrictEqual({
				code: resp.error?.code,
				message: resp.error?.message,
				created: agentService.createdChats,
			}, {
				code: JsonRpcErrorCodes.InvalidParams,
				message: 'Unsupported createChat source kind: undefined',
				created: [],
			});
		});

		test('createChat forwards a side chat source and working directories to the agent service', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				source: {
					kind: ChatSourceKind.SideChat,
					chat: buildDefaultChatUri(sessionUri),
					turnId: 'turn-active',
					selection: { text: '  selected text  ', responsePartId: 'response-part-1' },
				},
				workingDirectories: [URI.file('/workspace').toString()],
			}));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				created: agentService.createdChats,
			}, {
				result: null,
				created: [{
					session: sessionUri,
					chat: peerChat,
					options: {
						workingDirectories: [URI.file('/workspace')],
						sideChat: { source: URI.parse(buildDefaultChatUri(sessionUri)), turnId: 'turn-active', selection: { text: '  selected text  ', responsePartId: 'response-part-1' } },
					},
				}],
			});
		});

		test('createChat rejects an unknown source kind', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				source: {
					kind: 'unknown',
					chat: buildDefaultChatUri(sessionUri),
					turnId: 'turn-1',
				},
			}));
			const resp = await responsePromise as { error?: { code: number; message: string } };

			assert.deepStrictEqual({
				code: resp.error?.code,
				message: resp.error?.message,
				created: agentService.createdChats,
			}, {
				code: JsonRpcErrorCodes.InvalidParams,
				message: 'Unsupported createChat source kind: unknown',
				created: [],
			});
		});

		test('createChat retains side-chat provenance when source context is excluded', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const response = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', {
				channel: sessionUri,
				chat: peerChat,
				source: { kind: ChatSourceKind.SideChat, chat: buildDefaultChatUri(sessionUri), turnId: 'turn-active' },
				_meta: { 'vscode.sideChatWithoutContext': true },
			}));
			await response;

			assert.deepStrictEqual(agentService.createdChats, [{
				session: sessionUri,
				chat: peerChat,
				options: { sideChat: { source: URI.parse(buildDefaultChatUri(sessionUri)), turnId: 'turn-active', includeSourceContext: false } },
			}]);
		});

		for (const context of [{ value: 'true', sideChat: true }, { value: {}, sideChat: true }, { value: true, sideChat: false }]) {
			test(`createChat rejects invalid side-chat context metadata ${JSON.stringify(context)}`, async () => {
				stateManager.createSession(makeSessionSummary());
				const transport = connectClient('client-cc');
				const response = waitForResponse(transport, 2);
				transport.simulateMessage(request(2, 'createChat', {
					channel: sessionUri,
					chat: peerChat,
					...(context.sideChat ? { source: { kind: ChatSourceKind.SideChat, chat: buildDefaultChatUri(sessionUri), turnId: 'turn-active' } } : {}),
					_meta: { 'vscode.sideChatWithoutContext': context.value },
				}));
				const result = await response;

				assert.deepStrictEqual({
					error: hasKey(result, { error: true }) ? result.error : undefined,
					created: agentService.createdChats,
				}, {
					error: { code: JsonRpcErrorCodes.InvalidParams, message: 'Invalid createChat side-chat context metadata' },
					created: [],
				});
			});
		}

		test('createChat for an unknown session fails with SESSION_NOT_FOUND', async () => {
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'createChat', { channel: 'copilot:/missing', chat: buildChatUri('copilot:/missing', 'peer-1') }));
			const resp = await responsePromise as { error?: { code: number } };

			assert.deepStrictEqual({
				code: resp.error?.code,
				created: agentService.createdChats,
			}, {
				code: AHP_SESSION_NOT_FOUND,
				created: [],
			});
		});

		test('createChat forwards a requested chat workspace and rejects malformed or conflicting ones', async () => {
			stateManager.createSession(makeSessionSummary());
			const transport = connectClient('client-workspace');
			const folder = URI.file('/other-repo');
			const outcomes: unknown[] = [];
			let id = 2;
			for (const params of [
				{ chat: buildChatUri(sessionUri, 'scratch'), _meta: withCreateChatWorkspaceMeta({ other: true }, { kind: 'scratch' }) },
				{ chat: buildChatUri(sessionUri, 'worktree'), _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'folder', folder, isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' }) },
				{ chat: buildChatUri(sessionUri, 'invalid'), _meta: { 'vscode.chatWorkspace': { kind: 'folder', folder: 'relative', isolation: 'folder' } } },
				{ chat: buildChatUri(sessionUri, 'with-folders'), workingDirectories: [URI.file('/workspace').toString()], _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'scratch' }) },
				{ chat: buildChatUri(sessionUri, 'with-source'), source: { kind: ChatSourceKind.Fork, chat: buildDefaultChatUri(sessionUri), turnId: 'turn-1' }, _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'scratch' }) },
				{ chat: buildDefaultChatUri(sessionUri), _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'scratch' }) },
			]) {
				const responsePromise = waitForResponse(transport, id);
				transport.simulateMessage(request(id++, 'createChat', { channel: sessionUri, ...params }));
				const resp = await responsePromise as { error?: { code: number } };
				outcomes.push(resp.error?.code);
			}

			assert.deepStrictEqual({
				outcomes,
				created: agentService.createdChats.map(created => ({ chat: created.chat, workspace: created.options?.workspace?.kind === 'folder' ? { ...created.options.workspace, folder: created.options.workspace.folder.toString() } : created.options?.workspace })),
			}, {
				outcomes: [undefined, undefined, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
				created: [
					{ chat: buildChatUri(sessionUri, 'scratch'), workspace: { kind: 'scratch' } },
					{ chat: buildChatUri(sessionUri, 'worktree'), workspace: { kind: 'folder', folder: folder.toString(), isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' } },
				],
			});
		});

		test('setChatWorkspace forwards to the recorded owner of the chat and rejects invalid params', async () => {
			const owner = URI.from({ scheme: 'copilot', path: '/workspace-owner' }).toString();
			stateManager.createSession(makeSessionSummary());
			stateManager.createSession(makeSessionSummary(owner));
			// The chat's URI names another session than the one recorded as its owner, as after a move.
			const chat = buildChatUri(sessionUri, 'moved');
			stateManager.addChat(owner, chat, creationTimeChatStorageResource(owner, chat, buildDefaultChatUri(owner)));
			const transport = connectClient('client-set-workspace', undefined, undefined, { [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true });
			const folder = URI.file('/other-repo');
			const outcomes: unknown[] = [];
			let id = 2;
			for (const params of [
				{ chat, workspace: { kind: 'folder', folder: folder.toString(), isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' } },
				{ chat, workspace: { kind: 'scratch' } },
				{ chat },
				{ chat, workspace: { kind: 'folder', folder: 'relative', isolation: 'folder' } },
				{ chat, workspace: { kind: 'folder', folder: 'vscode-remote://ssh/repo', isolation: 'folder' } },
				{ chat, workspace: { kind: 'folder', folder: folder.toString(), isolation: 'worktree', baseBranch: '--force', prompt: 'Task' } },
				{ chat: sessionUri, workspace: { kind: 'scratch' } },
				{ chat: buildChatUri(sessionUri, 'unknown'), workspace: { kind: 'scratch' } },
			]) {
				const responsePromise = waitForResponse(transport, id);
				transport.simulateMessage(request(id++, 'vscode/setChatWorkspace', params));
				const resp = await responsePromise as { error?: { code: number } };
				outcomes.push(resp.error?.code);
			}

			assert.deepStrictEqual({
				outcomes,
				applied: agentService.chatWorkspaces.map(applied => ({ ...applied, workspace: applied.workspace.kind === 'folder' ? { ...applied.workspace, folder: applied.workspace.folder.toString() } : applied.workspace })),
			}, {
				outcomes: [undefined, undefined, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, AHP_SESSION_NOT_FOUND],
				applied: [
					{ session: owner, chat, workspace: { kind: 'folder', folder: folder.toString(), isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' } },
					{ session: owner, chat, workspace: { kind: 'scratch' } },
				],
			});
		});

		test('a refused chat workspace reaches the client as its message only, while the host logs its stack', async () => {
			stateManager.createSession(makeSessionSummary());
			const peer = buildChatUri(sessionUri, 'peer');
			stateManager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
			const transport = connectClient('client-workspace-refused', undefined, undefined, { [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true });
			const refusal = new Error('Branch \'doomed\' does not exist in /repo');
			agentService.chatWorkspaceError = refusal;

			const applied = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'vscode/setChatWorkspace', { chat: peer, workspace: { kind: 'scratch' } }));
			const created = waitForResponse(transport, 3);
			transport.simulateMessage(request(3, 'createChat', { channel: sessionUri, chat: buildChatUri(sessionUri, 'created'), _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'scratch' }) }));
			const responses = await Promise.all([applied, created]) as { error?: { code: number; message: string } }[];

			assert.deepStrictEqual({
				errors: responses.map(response => response.error),
				loggedWithStack: logService.errorArgs.filter(args => args[0] === refusal).length,
			}, {
				errors: [{ code: JSON_RPC_INTERNAL_ERROR, message: refusal.message }, { code: JSON_RPC_INTERNAL_ERROR, message: refusal.message }],
				loggedWithStack: 2,
			});
		});

		test('a relay client gets a chat workspace folder only inside its grants, for createChat and setChatWorkspace alike', async () => {
			const path = await mkdtemp(join(process.cwd(), '.build', 'relay-chat-workspace-grants-'));
			try {
				const workspace = join(path, 'workspace');
				const outside = join(path, 'outside');
				await Promise.all([mkdir(join(workspace, 'inside'), { recursive: true }), mkdir(outside)]);
				await symlink(outside, join(workspace, 'escape'));
				stateManager.createSession({ ...makeSessionSummary(), workingDirectories: [URI.file(workspace).toString()] });
				const peer = buildChatUri(sessionUri, 'relay-peer');
				stateManager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
				const relay = disposables.add(new MockProtocolServer());
				const scopedHandler = disposables.add(new ProtocolServerHandler(
					agentService, stateManager, relay, { allowExtensionMethods: false, relayResourceRoots: () => [workspace] },
					disposables.add(new AgentHostFileSystemProvider()), logService, NullTelemetryService,
					managedSettingsService, clientConnections, devContainerService, NullAgentHostOTelService, new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
				));
				const transport = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'relay-chat-workspace', false));
				transport.relayAuthenticated = true;
				relay.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { clientId: 'relay-chat-workspace', protocolVersions: [PROTOCOL_VERSION], _meta: { [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true } }));
				const folders = [join(workspace, 'inside'), outside, join(workspace, 'escape')].map(folder => URI.file(folder));
				let id = 2;
				for (const [index, folder] of folders.entries()) {
					transport.simulateMessage(request(id++, 'createChat', { channel: sessionUri, chat: buildChatUri(sessionUri, `created-${index}`), _meta: withCreateChatWorkspaceMeta(undefined, { kind: 'folder', folder, isolation: 'folder' }) }));
					transport.simulateMessage(request(id++, 'vscode/setChatWorkspace', { chat: peer, workspace: { kind: 'folder', folder: folder.toString(), isolation: 'folder' } }));
				}
				await scopedHandler.whenIdle();

				const outcome = (requestId: number) => {
					const response = findResponse(transport.sent, requestId);
					return response && hasKey(response, { error: true }) ? response.error.code : 'ok';
				};
				assert.deepStrictEqual({
					createChat: [2, 4, 6].map(outcome),
					setChatWorkspace: [3, 5, 7].map(outcome),
					created: agentService.createdChats.map(created => created.chat),
					applied: agentService.chatWorkspaces.map(applied => applied.workspace.kind === 'folder' ? applied.workspace.folder.fsPath : applied.workspace.kind),
				}, {
					createChat: ['ok', AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied],
					setChatWorkspace: ['ok', AhpErrorCodes.PermissionDenied, AhpErrorCodes.PermissionDenied],
					created: [buildChatUri(sessionUri, 'created-0')],
					applied: [folders[0].fsPath],
				});
			} finally {
				await rm(path, { recursive: true });
			}
		});

		test('disposeChat forwards to the agent service and shrinks the catalog', async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			const transport = connectClient('client-cc');
			transport.sent.length = 0;
			const responsePromise = waitForResponse(transport, 2);

			transport.simulateMessage(request(2, 'disposeChat', { channel: peerChat }));
			const resp = await responsePromise;

			assert.deepStrictEqual({
				result: (resp as { result: null }).result,
				disposed: agentService.disposedChats,
				inCatalog: stateManager.getSessionState(sessionUri)?.chats.some(c => c.resource === peerChat),
			}, {
				result: null,
				disposed: [{ session: sessionUri, chat: peerChat }],
				inCatalog: false,
			});
		});

		suite('moveSession (VS Code-internal, Block 4)', () => {
			const targetUri = URI.from({ scheme: 'copilot', path: '/move-target' }).toString();
			let clients = 0;

			function initialized(transport: MockProtocolTransport): InitializeResult {
				const response = findResponse(transport.sent, 1);
				assert.ok(response && hasKey(response, { result: true }));
				return response.result as InitializeResult;
			}

			async function send(transport: MockProtocolTransport, params: unknown): Promise<unknown> {
				const response = waitForResponse(transport, 30);
				transport.simulateMessage(request(30, 'vscode/moveSession', params));
				return response;
			}

			setup(() => {
				stateManager.createSession(makeSessionSummary());
				stateManager.createSession(makeSessionSummary(targetUri));
			});

			test('is offered and routed whether or not moving chats is enabled, so enabling it needs no reconnect', async () => {
				// Connected while moving chats is off, as a client whose root config mirror arrives after it initialized.
				const transport = connectClient(`client-session-move-${clients++}`);
				const offered = supportsAgentHostSessionMove(initialized(transport));
				agentService.moveChatResult = new AgentChatMoveRefusedError(AgentChatMoveRefusal.Disabled, 'Moving chats is not enabled.');
				const disabled = await send(transport, { session: sessionUri, destination: targetUri, after: null }) as { error?: { code: number; data?: unknown } };
				stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [ChatMoveConfigKey.Enabled]: true } });
				agentService.moveChatResult = undefined;
				const placed = buildDefaultChatUri(targetUri);

				assert.deepStrictEqual({
					offered,
					disabled: { code: disabled.error?.code, data: disabled.error?.data },
					first: await send(transport, { session: sessionUri, destination: targetUri, after: null }),
					anchored: await send(transport, { session: sessionUri, destination: targetUri, after: placed }),
					moved: agentService.movedSessions,
				}, {
					offered: true,
					// The host refuses a move while moving chats is off.
					disabled: { code: JsonRpcErrorCodes.InvalidParams, data: { reason: AgentChatMoveRefusal.Disabled } },
					first: { jsonrpc: '2.0', id: 30, result: { session: targetUri } },
					anchored: { jsonrpc: '2.0', id: 30, result: { session: targetUri } },
					moved: [
						{ session: sessionUri, destination: targetUri, after: undefined },
						{ session: sessionUri, destination: targetUri, after: undefined },
						{ session: sessionUri, destination: targetUri, after: placed },
					],
				});
			});

			test('rejects params missing `after` or malformed, and maps a refusal to its reason', async () => {
				stateManager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [ChatMoveConfigKey.Enabled]: true } });
				const transport = connectClient(`client-session-move-${clients++}`);
				const codes = [];
				for (const params of [{ session: sessionUri, destination: targetUri }, { session: sessionUri, destination: targetUri, after: 1 }, { session: sessionUri, after: null }]) {
					const response = await send(transport, params) as { error?: { code: number } };
					codes.push(response.error?.code);
				}
				agentService.moveChatResult = new AgentChatMoveRefusedError(AgentChatMoveRefusal.NotSingleChat, 'Session has other chats.');
				const errorsBefore = logService.errors.length;
				const refused = await send(transport, { session: sessionUri, destination: targetUri, after: null }) as { error?: { code: number; data?: unknown } };

				assert.deepStrictEqual({ codes, refused: { code: refused.error?.code, data: refused.error?.data }, moved: agentService.movedSessions.length, refusalLogs: { errors: logService.errors.slice(errorsBefore), infos: logService.infos.filter(message => message.includes('refused')) } }, {
					codes: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
					refused: { code: JsonRpcErrorCodes.InvalidParams, data: { reason: AgentChatMoveRefusal.NotSingleChat } },
					moved: 1,
					// An expected refusal is not an error.
					refusalLogs: { errors: [], infos: [`[ProtocolServer] Extension request 'vscode/moveSession' failed: refused (${AgentChatMoveRefusal.NotSingleChat}): Session has other chats.`] },
				});
			});
		});

		suite('moveChat', () => {
			const targetUri = URI.from({ scheme: 'copilot', path: '/target-session' }).toString();
			const anchorChat = buildChatUri(targetUri, 'anchor');

			let clients = 0;
			async function move(params: object): Promise<{ result?: { session: string }; error?: { code: number; message: string; data?: unknown } }> {
				const transport = connectClient(`client-mv-${clients++}`);
				transport.sent.length = 0;
				const responsePromise = waitForResponse(transport, 2);
				transport.simulateMessage(request(2, 'moveChat', params));
				return await responsePromise as { result?: { session: string }; error?: { code: number; message: string; data?: unknown } };
			}

			setup(() => {
				stateManager.createSession(makeSessionSummary());
				stateManager.createSession(makeSessionSummary(targetUri));
				stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			});

			test('forwards a session destination with its anchor and returns the new owner', async () => {
				agentService.moveChatResult = URI.parse(targetUri);
				const resp = await move({ channel: peerChat, destination: { kind: ChatMoveDestinationKind.Session, session: targetUri, after: anchorChat } });

				assert.deepStrictEqual({ result: resp.result, moved: agentService.movedChats }, {
					result: { session: targetUri },
					moved: [{ session: sessionUri, chat: peerChat, destination: { kind: 'session', session: URI.parse(targetUri), after: URI.parse(anchorChat) } }],
				});
			});

			test('forwards a new-session destination', async () => {
				const resp = await move({ channel: peerChat, destination: { kind: ChatMoveDestinationKind.NewSession } });

				assert.deepStrictEqual({ result: resp.result, moved: agentService.movedChats }, {
					result: { session: sessionUri },
					moved: [{ session: sessionUri, chat: peerChat, destination: { kind: 'newSession' } }],
				});
			});

			test('maps a refusal to InvalidParams with its reason and logs it at info, not as an error (B4-4)', async () => {
				agentService.moveChatResult = new AgentChatMoveRefusedError(AgentChatMoveRefusal.NotMovable, 'The chat cannot be moved');
				const resp = await move({ channel: peerChat, destination: { kind: ChatMoveDestinationKind.Session, session: targetUri } });

				const refusedLogs = { errors: [...logService.errors], infos: logService.infos.filter(message => message.includes('refused')) };
				agentService.moveChatResult = new Error('unexpected');
				await move({ channel: peerChat, destination: { kind: ChatMoveDestinationKind.Session, session: targetUri } });

				assert.deepStrictEqual({ error: resp.error, refusedLogs, unexpected: logService.errors }, {
					error: { code: JsonRpcErrorCodes.InvalidParams, message: 'The chat cannot be moved', data: { reason: AgentChatMoveRefusal.NotMovable } },
					// An expected refusal is logged at info without a stack; an unexpected failure stays an error.
					refusedLogs: { errors: [], infos: [`[ProtocolServer] Request 'moveChat' id=2 failed: refused (${AgentChatMoveRefusal.NotMovable}): The chat cannot be moved`] },
					unexpected: [`[ProtocolServer] Request 'moveChat' id=2 failed`],
				});
			});

			test('rejects malformed destinations and unknown chats without forwarding', async () => {
				const responses = [
					await move({ channel: peerChat, destination: { kind: 'elsewhere' } }),
					await move({ channel: peerChat, destination: { kind: ChatMoveDestinationKind.Session } }),
					await move({ channel: buildChatUri('copilot:/missing', 'peer-9'), destination: { kind: ChatMoveDestinationKind.NewSession } }),
					await move({ channel: sessionUri, destination: { kind: ChatMoveDestinationKind.NewSession } }),
				];

				assert.deepStrictEqual({ codes: responses.map(r => r.error?.code), moved: agentService.movedChats }, {
					codes: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, AHP_SESSION_NOT_FOUND, JsonRpcErrorCodes.InvalidParams],
					moved: [],
				});
			});
		});
	});

	test('reconnect replays missed actions', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transport1 = connectClient('client-r', [sessionUri]);
		const resp = findResponse(transport1.sent, 1);
		const initSeq = (resp as { result: InitializeResult }).result.serverSeq;
		transport1.simulateClose();

		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Title A' });
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Title B' });

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-r',
			lastSeenServerSeq: initSeq,
			subscriptions: [sessionUri],
		}));

		const reconnectResp = await reconnectRespPromise;
		const result = (reconnectResp as { result: ReconnectResult }).result;
		assert.strictEqual(result.type, 'replay');
		if (result.type === 'replay') {
			assert.strictEqual(result.actions.length, 2);
		}
	});

	test('pending reconnect replays an action without broadcasting it early', async () => {
		const slowSessionUri = URI.from({ scheme: 'copilot', path: '/slow-session' }).toString();
		stateManager.createSession(makeSessionSummary());
		stateManager.createSession(makeSessionSummary(slowSessionUri));
		const initialTransport = connectClient('client-reconnect-pending', [sessionUri, slowSessionUri]);
		const initialResponse = findResponse(initialTransport.sent, 1) as { result: InitializeResult };
		initialTransport.simulateClose();
		const slowSubscribeBarrier = new DeferredPromise<void>();
		agentService.subscribeBarriers.set(slowSessionUri, slowSubscribeBarrier);

		const reconnectTransport = new MockProtocolTransport();
		server.simulateConnection(reconnectTransport);
		const responsePromise = waitForResponse(reconnectTransport, 2);
		reconnectTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-reconnect-pending',
			lastSeenServerSeq: initialResponse.result.serverSeq,
			subscriptions: [sessionUri, slowSessionUri],
		}));
		await Promise.resolve();
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated while reconnecting' });
		const actionsWhilePending = findNotifications(reconnectTransport.sent, 'action');
		await slowSubscribeBarrier.complete();
		const response = await responsePromise as { result: ReconnectResult };
		const replayedTitleChanges = response.result.type === 'replay'
			? response.result.actions.filter(envelope => envelope.action.type === ActionType.SessionTitleChanged)
			: [];

		assert.deepStrictEqual({
			actionsWhilePending: actionsWhilePending.length,
			actionsAfterResponse: findNotifications(reconnectTransport.sent, 'action').length,
			replayedTitleChanges: replayedTitleChanges.length,
		}, {
			actionsWhilePending: 0,
			actionsAfterResponse: 0,
			replayedTitleChanges: 1,
		});
	});

	test('pending reconnect retains refcount when the overlapping transport closes', async () => {
		stateManager.createSession(makeSessionSummary());
		const initialTransport = connectClient('client-reconnect-overlap', [sessionUri]);
		const initialResponse = findResponse(initialTransport.sent, 1) as { result: InitializeResult };
		agentService.subscribeBarrier = new DeferredPromise<void>();

		const reconnectTransport = new MockProtocolTransport();
		server.simulateConnection(reconnectTransport);
		const responsePromise = waitForResponse(reconnectTransport, 2);
		reconnectTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-reconnect-overlap',
			lastSeenServerSeq: initialResponse.result.serverSeq,
			subscriptions: [sessionUri],
		}));
		await Promise.resolve();
		initialTransport.simulateClose();
		await agentService.subscribeBarrier.complete();
		await responsePromise;

		assert.deepStrictEqual(agentService.unsubscribeCalls, []);
	});

	test('reconnect rejects a client the server no longer remembers', async () => {
		const transport = new MockProtocolTransport();
		server.simulateConnection(transport);
		const responsePromise = waitForResponse(transport, 1);
		transport.simulateMessage(request(1, 'reconnect', {
			clientId: 'forgotten-client',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));

		const response = await responsePromise;
		assert.deepStrictEqual((response as { error: { code: number; message: string } }).error, {
			code: AhpErrorCodes.NotFound,
			message: 'Reconnect client not found: forgotten-client',
		});
		transport.simulateClose();
	});

	test('retains client info for action attribution across reconnect', async () => {
		const transport1 = connectClient('client-attribution', undefined, agentsWindowAgentHostClientInfo, {
			'vscode.clientConnectionKind': AgentHostClientConnectionKind.DevTunnel,
			'vscode.clientMachineId': 'client-machine-id',
			'vscode.clientDevDeviceId': 'client-dev-device-id',
		});

		transport1.simulateMessage(notification('dispatchAction', {
			channel: 'ahp-root://',
			clientSeq: 1,
			action: { type: ActionType.RootConfigChanged, config: {} },
		}));
		transport1.simulateClose();

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-attribution',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [],
			_meta: {
				'vscode.clientMachineId': 'client-machine-id',
				'vscode.clientDevDeviceId': 'client-dev-device-id',
			},
		}));
		await reconnectRespPromise;
		transport2.simulateMessage(notification('dispatchAction', {
			channel: 'ahp-root://',
			clientSeq: 2,
			action: { type: ActionType.RootConfigChanged, config: {} },
		}));

		assert.deepStrictEqual({
			clientTypes: agentService.handledClientTypes,
			connectionKinds: agentService.handledClientContexts.map(context => context?.connectionKind),
			machineIds: agentService.handledClientContexts.map(context => context?.machineId),
			devDeviceIds: agentService.handledClientContexts.map(context => context?.devDeviceId),
		}, {
			clientTypes: ['agents_window', 'agents_window'],
			connectionKinds: ['dev_tunnel', 'dev_tunnel'],
			machineIds: ['client-machine-id', 'client-machine-id'],
			devDeviceIds: ['client-dev-device-id', 'client-dev-device-id'],
		});
	});

	test('attributes Mission Control session creation and reconnected actions to the trusted relay route', async () => {
		const first = new MockProtocolTransport(AgentHostTransportKind.WebSocket, undefined, undefined, AgentHostClientConnectionKind.MissionControl);
		server.simulateConnection(first);
		const initialized = waitForResponse(first, 1);
		first.simulateMessage(request(1, 'initialize', {
			clientId: 'mission-control-client', protocolVersions: [PROTOCOL_VERSION], clientInfo: agentsWindowAgentHostClientInfo,
			_meta: { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.Local },
		}));
		await initialized;
		const created = waitForResponse(first, 2);
		first.simulateMessage(request(2, 'createSession', { channel: 'ahp-session:/mission-control-session', provider: 'copilot', workingDirectories: [URI.file(process.cwd()).toString()] }));
		await created;
		first.simulateClose();

		const second = new MockProtocolTransport(AgentHostTransportKind.WebSocket, undefined, undefined, AgentHostClientConnectionKind.MissionControl);
		server.simulateConnection(second);
		const reconnected = waitForResponse(second, 3);
		second.simulateMessage(request(3, 'reconnect', { clientId: 'mission-control-client', lastSeenServerSeq: stateManager.serverSeq, subscriptions: [] }));
		await reconnected;
		second.simulateMessage(notification('dispatchAction', { channel: 'ahp-root://', clientSeq: 1, action: { type: ActionType.RootConfigChanged, config: {} } }));
		assert.deepStrictEqual({
			creation: telemetryService.events.filter(event => event.eventName === 'agentHost.sessionCreated').map(event => event.data),
			action: agentService.handledClientContexts[0],
		}, {
			creation: [{ provider: 'copilot', initiatorClientType: 'agents_window', initiatorConnectionKind: 'mission_control', initiatorTransportKind: 'websocket', hostLaunchKind: 'vscode_main_process' }],
			action: { clientType: 'agents_window', connectionKind: 'mission_control', transportKind: 'websocket', hostLaunchKind: 'vscode_main_process' },
		});
	});

	for (const connectionKind of [AgentHostClientConnectionKind.SSH, AgentHostClientConnectionKind.DevTunnel]) {
		test(`attributes successful session creation to ${connectionKind}`, async () => {
			const transport = connectClient('creator', undefined, agentsWindowAgentHostClientInfo, { 'vscode.clientConnectionKind': connectionKind }, AgentHostTransportKind.WebSocket);
			const created = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createSession', { channel: 'ahp-session:/session', provider: 'copilot' }));
			await created;
			assert.deepStrictEqual(telemetryService.events.filter(event => event.eventName === 'agentHost.sessionCreated').map(event => event.data), [
				{ provider: 'copilot', initiatorClientType: 'agents_window', initiatorConnectionKind: connectionKind, initiatorTransportKind: 'websocket', hostLaunchKind: 'vscode_main_process' },
			]);
		});
	}

	test('does not count failed session creation', async () => {
		const createSession = sinon.stub(agentService, 'createSession').rejects(new Error('Provider failed'));
		disposables.add(toDisposable(() => createSession.restore()));
		const transport = connectClient('creator');
		const created = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'createSession', { channel: 'ahp-session:/failed', provider: 'copilot' }));
		await created;
		assert.deepStrictEqual(telemetryService.events.filter(event => event.eventName === 'agentHost.sessionCreated'), []);
	});

	test('applies telemetry disablement before reporting a reconnected client', async () => {
		const transport1 = connectClient('telemetry-reconnect-client');
		transport1.simulateClose();
		const eventsBeforeReconnect = [...telemetryService.events];

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectResponse = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'telemetry-reconnect-client',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [],
			_meta: { 'vscode.telemetryLevel': 'off' },
		}));
		await reconnectResponse;

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			events: telemetryService.events,
		}, {
			telemetryLevel: TelemetryLevel.NONE,
			events: eventsBeforeReconnect,
		});
		transport2.simulateClose();
		transport2.dispose();
	});

	test('fails closed before reporting a reconnected client for malformed telemetry metadata', async () => {
		const transport1 = connectClient('malformed-telemetry-reconnect-client');
		transport1.simulateClose();
		const eventsBeforeReconnect = [...telemetryService.events];

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectResponse = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'malformed-telemetry-reconnect-client',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [],
			_meta: { 'vscode.telemetryLevel': 'invalid' },
		}));
		await reconnectResponse;

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			events: telemetryService.events,
		}, {
			telemetryLevel: TelemetryLevel.NONE,
			events: eventsBeforeReconnect,
		});
		transport2.simulateClose();
		transport2.dispose();
	});

	test('uses the launch telemetry level when a legacy reconnect omits telemetry metadata', async () => {
		const transport1 = connectClient('legacy-reconnect-client');
		transport1.simulateClose();
		const eventCountBeforeReconnect = telemetryService.events.length;

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectResponse = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'legacy-reconnect-client',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [],
		}));
		await reconnectResponse;

		assert.deepStrictEqual({
			telemetryLevel: agentHostTelemetryService.telemetryLevel,
			newEventNames: telemetryService.events.slice(eventCountBeforeReconnect).map(event => event.eventName),
		}, {
			telemetryLevel: TelemetryLevel.USAGE,
			newEventNames: ['agentHost.clientConnection'],
		});
		transport2.simulateClose();
		transport2.dispose();
	});

	test('does not retain client telemetry identity when reconnect omits it', async () => {
		const transport1 = connectClient('client-consent', undefined, agentsWindowAgentHostClientInfo, {
			'vscode.clientMachineId': 'client-machine-id',
			'vscode.clientDevDeviceId': 'client-dev-device-id',
		});
		transport1.simulateClose();

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-consent',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [],
		}));
		await reconnectRespPromise;
		transport2.simulateMessage(notification('dispatchAction', {
			channel: 'ahp-root://',
			clientSeq: 1,
			action: { type: ActionType.RootConfigChanged, config: {} },
		}));

		assert.deepStrictEqual(agentService.handledClientContexts.at(-1), {
			clientType: 'agents_window',
			connectionKind: 'unknown',
			transportKind: 'unknown',
			hostLaunchKind: 'vscode_main_process',
		});
	});

	test('attributes telemetry identity independently for concurrent clients', () => {
		const clients = [
			connectClient('client-a', undefined, agentsWindowAgentHostClientInfo, {
				'vscode.clientMachineId': 'machine-a',
				'vscode.clientDevDeviceId': 'device-a',
			}),
			connectClient('client-b', undefined, editorWindowAgentHostClientInfo, {
				'vscode.clientMachineId': 'machine-b',
				'vscode.clientDevDeviceId': 'device-b',
			}),
		];

		for (const client of clients) {
			client.simulateMessage(notification('dispatchAction', {
				channel: 'ahp-root://',
				clientSeq: 1,
				action: { type: ActionType.RootConfigChanged, config: {} },
			}));
		}

		assert.deepStrictEqual(agentService.handledClientContexts.map(context => ({
			clientType: context?.clientType,
			machineId: context?.machineId,
			devDeviceId: context?.devDeviceId,
		})), [{
			clientType: 'agents_window',
			machineId: 'machine-a',
			devDeviceId: 'device-a',
		}, {
			clientType: 'editor_window',
			machineId: 'machine-b',
			devDeviceId: 'device-b',
		}]);
	});

	test('attributes events to the assignment context of their initiating client on a shared host', async () => {
		agentHostTelemetryService.setExperimentProperty('abexp.assignmentcontext', 'host:1');
		const clientA = connectClient('client-a', undefined, agentsWindowAgentHostClientInfo, { [AgentHostClientAssignmentContextMetaKey]: 'exp:a' });
		const clientB = connectClient('client-b', undefined, editorWindowAgentHostClientInfo, { [AgentHostClientAssignmentContextMetaKey]: 'exp:b' });
		const createSession = async (transport: MockProtocolTransport, id: number) => {
			const created = waitForResponse(transport, id);
			transport.simulateMessage(request(id, 'createSession', { channel: `ahp-session:/session-${id}`, provider: 'copilot' }));
			await created;
		};
		// Client A's update arrives while its first session is still being created.
		agentService.createSessionBarrier = new DeferredPromise<void>();
		const firstCreated = waitForResponse(clientA, 2);
		clientA.simulateMessage(request(2, 'createSession', { channel: 'ahp-session:/session-2', provider: 'copilot' }));
		clientA.simulateMessage(notification(ClientAssignmentContextChangedNotification, { assignmentContext: 'exp:a2' }));
		agentService.createSessionBarrier.complete();
		agentService.createSessionBarrier = undefined;
		await firstCreated;
		await createSession(clientB, 3);
		clientB.simulateMessage(notification(ClientAssignmentContextChangedNotification, { assignmentContext: 'not a context' }));
		await createSession(clientA, 4);
		await createSession(clientB, 5);
		agentHostTelemetryService.publicLog2('hostEvent');

		const events = telemetryService.events.filter(event => ['agentHost.clientConnection', 'agentHost.sessionCreated', 'hostEvent'].includes(event.eventName));
		assert.deepStrictEqual({
			accepted: (findResponse(clientA.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostClientAssignmentContextMetaKey],
			events: events.map(event => {
				const data = event.data as Record<string, unknown>;
				return [event.eventName, data.clientId ?? data.initiatorClientType, (data['abexp.assignmentcontext'] as TelemetryTrustedValue<string>).value];
			}),
			eventsWithSymbols: events.filter(event => Object.getOwnPropertySymbols(event.data ?? {}).length > 0).length,
		}, {
			accepted: true,
			events: [
				['agentHost.clientConnection', 'client-a', 'exp:a'],
				['agentHost.clientConnection', 'client-b', 'exp:b'],
				['agentHost.sessionCreated', 'agents_window', 'exp:a'],
				['agentHost.sessionCreated', 'editor_window', 'exp:b'],
				['agentHost.sessionCreated', 'agents_window', 'exp:a2'],
				['agentHost.sessionCreated', 'editor_window', 'exp:b'],
				['hostEvent', undefined, 'host:1'],
			],
			eventsWithSymbols: 0,
		});
	});

	test('propagates secondary assignment context updates and replays current value on initialize and reconnect', async () => {
		const secondaryNotifications = (transport: MockProtocolTransport) => transport.sent.flatMap(message => {
			const notification = message as { method?: string; params?: unknown };
			return !isJsonRpcResponse(message) && notification.method === SecondaryAssignmentContextChangedNotification
				? [notification.params]
				: [];
		});

		const clientA = connectClient('client-a', undefined, agentsWindowAgentHostClientInfo);
		const unauthenticatedRelay = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		unauthenticatedRelay.relayAuthenticated = false;
		server.simulateConnection(unauthenticatedRelay);
		unauthenticatedRelay.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'relay-unauth' }));

		// Initial connect before any context exists has no meta entry.
		assert.strictEqual((findResponse(clientA.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey], undefined);

		// Valid update broadcasts to authenticated client only; duplicates, invalid values, and other properties do not broadcast.
		agentHostTelemetryService.setExperimentProperty('abexp.assignmentcontext', 'primary:1');
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'not valid context');
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:1;flight:a');
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:1;flight:a');

		// New client connecting afterwards receives the latest valid value in initialize _meta.
		const clientB = connectClient('client-b', undefined, editorWindowAgentHostClientInfo);
		const unauthenticatedLate = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		unauthenticatedLate.relayAuthenticated = false;
		server.simulateConnection(unauthenticatedLate);
		unauthenticatedLate.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'relay-unauth-2' }));

		// Client A disconnects, value updates while disconnected, then Client A reconnects and receives the latest value in reconnect _meta.
		clientA.simulateClose();
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:2;flight:b');

		const clientAReconnect = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		server.simulateConnection(clientAReconnect);
		const reconnected = waitForResponse(clientAReconnect, 2);
		clientAReconnect.simulateMessage(request(2, 'reconnect', { clientId: 'client-a', lastSeenServerSeq: 0, subscriptions: [] }));
		const reconnectResult = (await reconnected as { readonly result: { readonly _meta?: Record<string, unknown> } }).result;

		assert.deepStrictEqual({
			clientANotifications: secondaryNotifications(clientA),
			clientBInitMeta: (findResponse(clientB.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
			clientBNotifications: secondaryNotifications(clientB),
			clientAReconnectMeta: reconnectResult._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
			unauthNotifications: secondaryNotifications(unauthenticatedRelay),
			unauthLateInitMeta: (findResponse(unauthenticatedLate.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
		}, {
			clientANotifications: [{ assignmentContext: 'secondary:1;flight:a' }],
			clientBInitMeta: 'secondary:1;flight:a',
			clientBNotifications: [{ assignmentContext: 'secondary:2;flight:b' }],
			clientAReconnectMeta: 'secondary:2;flight:b',
			unauthNotifications: [],
			unauthLateInitMeta: undefined,
		});
	});

	test('replays cached secondary assignment context to relay clients after identity authentication, including passive and re-authenticated clients', async () => {
		const secondaryNotifications = (transport: MockProtocolTransport) => transport.sent.flatMap(message => {
			const notification = message as { method?: string; params?: unknown };
			return !isJsonRpcResponse(message) && notification.method === SecondaryAssignmentContextChangedNotification
				? [notification.params]
				: [];
		});

		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:cached');

		// Pre-authenticated relay receives _meta on initialize and live broadcasts.
		const preAuthRelay = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'pre-auth-relay', false));
		preAuthRelay.relayAuthenticated = true;
		server.simulateConnection(preAuthRelay);
		preAuthRelay.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'pre-auth-relay' }));

		// Active relay starts unauthenticated, omits _meta on initialize, then receives cached value after authenticate.
		const activeRelay = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'active-relay', false));
		activeRelay.relayAuthenticated = false;
		activeRelay.relayAuthenticate = async params => {
			activeRelay.relayAuthenticated = true;
			return params;
		};
		server.simulateConnection(activeRelay);
		activeRelay.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'active-relay' }));
		const activeInitMeta = (findResponse(activeRelay.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey];
		const activeBeforeAuth = secondaryNotifications(activeRelay);
		const activeAuthed = waitForResponse(activeRelay, 2);
		activeRelay.simulateMessage(request(2, 'authenticate', { resource: activeRelay.relayAuthenticationResource, token: 'tok' }));
		await activeAuthed;

		// Passive relay starts unauthenticated, then receives cached value after authenticate.
		const passiveRelay = disposables.add(new MockProtocolTransport(AgentHostTransportKind.WebSocket, 'passive-relay', true));
		passiveRelay.relayAuthenticated = false;
		passiveRelay.relayAuthenticate = async params => {
			passiveRelay.relayAuthenticated = true;
			return params;
		};
		server.simulateConnection(passiveRelay);
		passiveRelay.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'passive-relay' }));
		const passiveInitMeta = (findResponse(passiveRelay.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey];
		const passiveAuthed = waitForResponse(passiveRelay, 2);
		passiveRelay.simulateMessage(request(2, 'authenticate', { resource: passiveRelay.relayAuthenticationResource, token: 'tok' }));
		await passiveAuthed;

		// Token expiry followed by an update while expired, then re-authentication replays the latest value.
		activeRelay.relayAuthenticated = false;
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:after-expiry');
		const activeAfterExpiryBeforeReauth = secondaryNotifications(activeRelay);
		const activeReauthed = waitForResponse(activeRelay, 3);
		activeRelay.simulateMessage(request(3, 'authenticate', { resource: activeRelay.relayAuthenticationResource, token: 'tok-2' }));
		await activeReauthed;

		assert.deepStrictEqual({
			preAuthInitMeta: (findResponse(preAuthRelay.sent, 1) as { readonly result: InitializeResult }).result._meta?.[AgentHostSecondaryAssignmentContextMetaKey],
			preAuthNotifications: secondaryNotifications(preAuthRelay),
			activeInitMeta,
			activeBeforeAuth,
			activeAfterExpiryBeforeReauth,
			activeNotifications: secondaryNotifications(activeRelay),
			passiveInitMeta,
			passiveNotifications: secondaryNotifications(passiveRelay),
		}, {
			preAuthInitMeta: 'secondary:cached',
			preAuthNotifications: [{ assignmentContext: 'secondary:after-expiry' }],
			activeInitMeta: undefined,
			activeBeforeAuth: [],
			activeAfterExpiryBeforeReauth: [{ assignmentContext: 'secondary:cached' }],
			activeNotifications: [
				{ assignmentContext: 'secondary:cached' },
				{ assignmentContext: 'secondary:after-expiry' },
			],
			passiveInitMeta: undefined,
			passiveNotifications: [
				{ assignmentContext: 'secondary:cached' },
				{ assignmentContext: 'secondary:after-expiry' },
			],
		});
	});

	test('refreshes secondary assignment context in async initialize _meta when updated while snapshots load', async () => {
		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:1');
		const barrier = agentService.subscribeBarrier = new DeferredPromise<void>();
		const transport = disposables.add(new MockProtocolTransport());
		server.simulateConnection(transport);
		const initialized = waitForResponse(transport, 1);
		transport.simulateMessage(request(1, 'initialize', {
			clientId: 'async-secondary',
			protocolVersions: [PROTOCOL_VERSION],
			initialSubscriptions: [ROOT_STATE_URI, buildAnnotationsUri(sessionUri)],
		}));

		agentHostTelemetryService.setExperimentProperty(SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, 'secondary:2');
		barrier.complete();
		const initResponse = await initialized as { readonly result: InitializeResult };
		assert.strictEqual(initResponse.result._meta?.[AgentHostSecondaryAssignmentContextMetaKey], 'secondary:2');
	});

	test('reports client topology and attributes actions to the initiating connection', () => {
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		server.simulateConnection(transport);
		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'tunnel-client',
			clientInfo: { name: 'vscode-agents-window', version: '1.2.3', title: 'VS Code Agents Window' },
			_meta: {
				'vscode.clientConnectionKind': AgentHostClientConnectionKind.DevTunnel,
				'vscode.telemetryLevel': 'all',
				'vscode.clientMachineId': 'client-machine-id',
				'vscode.clientDevDeviceId': 'client-dev-device-id',
			},
		}));
		transport.simulateMessage(notification('dispatchAction', {
			channel: 'ahp-root://',
			clientSeq: 1,
			action: { type: ActionType.RootConfigChanged, config: {} },
		}));
		transport.simulateClose();

		const connectionEvents = telemetryService.events.map(event => {
			const data = event.data as Record<string, unknown>;
			return {
				...event,
				data: {
					...data,
					connectionDurationMs: typeof data.connectionDurationMs,
				},
			};
		});
		assert.deepStrictEqual({
			clientContext: agentService.handledClientContexts.at(-1),
			connectionEvents,
		}, {
			clientContext: {
				clientType: 'agents_window',
				connectionKind: 'dev_tunnel',
				transportKind: 'websocket',
				hostLaunchKind: 'vscode_main_process',
				machineId: 'client-machine-id',
				devDeviceId: 'client-dev-device-id',
			},
			connectionEvents: [{
				eventName: 'agentHost.clientConnection',
				data: {
					action: 'connected',
					hostLaunchKind: 'vscode_main_process',
					clientId: 'tunnel-client',
					clientType: 'agents_window',
					clientImplementationName: 'vscode-agents-window',
					clientImplementationVersion: '1.2.3',
					connectionKind: 'dev_tunnel',
					transportKind: 'websocket',
					clientMachineId: 'client-machine-id',
					clientDevDeviceId: 'client-dev-device-id',
					protocolVersion: PROTOCOL_VERSION,
					isReconnect: false,
					connectedClientCount: 1,
					connectedTransportCount: 1,
					clientTransportCount: 1,
					connectionDurationMs: 'undefined',
					subscriptionCount: undefined,
				},
			}, {
				eventName: 'agentHost.clientConnection',
				data: {
					action: 'disconnected',
					hostLaunchKind: 'vscode_main_process',
					clientId: 'tunnel-client',
					clientType: 'agents_window',
					clientImplementationName: 'vscode-agents-window',
					clientImplementationVersion: '1.2.3',
					connectionKind: 'dev_tunnel',
					transportKind: 'websocket',
					clientMachineId: 'client-machine-id',
					clientDevDeviceId: 'client-dev-device-id',
					protocolVersion: PROTOCOL_VERSION,
					isReconnect: false,
					connectedClientCount: 0,
					connectedTransportCount: 0,
					clientTransportCount: 0,
					connectionDurationMs: 'number',
					subscriptionCount: 0,
				},
			}],
		});
	});

	test('reports process-wide client counts across protocol listeners', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const tracker = localDisposables.add(new AgentHostClientConnectionService());
		const firstServer = localDisposables.add(new MockProtocolServer());
		const secondServer = localDisposables.add(new MockProtocolServer());
		const handlers: ProtocolServerHandler[] = [];
		for (const listener of [firstServer, secondServer]) {
			handlers.push(localDisposables.add(new ProtocolServerHandler(
				agentService,
				stateManager,
				listener,
				{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
				localDisposables.add(new AgentHostFileSystemProvider()),
				logService,
				telemetryService,
				managedSettingsService,
				tracker,
				localDisposables.add(new MockDevContainerService()),
				NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			)));
		}

		for (const [index, listener] of [firstServer, secondServer].entries()) {
			const transport = new MockProtocolTransport(index === 0 ? AgentHostTransportKind.MessagePort : AgentHostTransportKind.WebSocket);
			listener.simulateConnection(transport);
			transport.simulateMessage(request(index + 1, 'initialize', {
				protocolVersions: [PROTOCOL_VERSION],
				clientId: `client-${index}`,
			}));
		}
		handlers[0].dispose();

		assert.deepStrictEqual(telemetryService.events.map(event => {
			const data = event.data as { action: string; connectedClientCount: number; connectedTransportCount: number };
			return {
				action: data.action,
				connectedClientCount: data.connectedClientCount,
				connectedTransportCount: data.connectedTransportCount,
			};
		}), [
			{ action: 'connected', connectedClientCount: 1, connectedTransportCount: 1 },
			{ action: 'connected', connectedClientCount: 2, connectedTransportCount: 2 },
			{ action: 'disconnected', connectedClientCount: 1, connectedTransportCount: 1 },
		]);
	});

	test('deduplicates one client connected through multiple protocol listeners', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const tracker = localDisposables.add(new AgentHostClientConnectionService());
		const listeners = [
			localDisposables.add(new MockProtocolServer()),
			localDisposables.add(new MockProtocolServer()),
		];
		for (const listener of listeners) {
			localDisposables.add(new ProtocolServerHandler(
				agentService,
				stateManager,
				listener,
				{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
				localDisposables.add(new AgentHostFileSystemProvider()),
				logService,
				telemetryService,
				managedSettingsService,
				tracker,
				localDisposables.add(new MockDevContainerService()),
				NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const transport = new MockProtocolTransport();
			listener.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', {
				protocolVersions: [PROTOCOL_VERSION],
				clientId: 'shared-client',
			}));
		}

		assert.deepStrictEqual({ ...tracker.getConnectionCounts('shared-client'), hostConnectedClientCount: tracker.getConnectedClientCount() }, {
			connectedClientCount: 1,
			connectedTransportCount: 2,
			clientTransportCount: 2,
			hostConnectedClientCount: 1,
		});
	});

	test('counts other devices connected through relay lanes and Dev Tunnels until they disconnect', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const tracker = localDisposables.add(new AgentHostClientConnectionService());
		const counts: number[] = [];
		localDisposables.add(tracker.onDidChangeRemoteDeviceCount(count => counts.push(count)));
		const [local, relay] = [0, 1].map(() => {
			const listener = localDisposables.add(new MockProtocolServer());
			const handler = localDisposables.add(new ProtocolServerHandler(
				agentService,
				stateManager,
				listener,
				{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
				localDisposables.add(new AgentHostFileSystemProvider()),
				logService,
				telemetryService,
				managedSettingsService,
				tracker,
				localDisposables.add(new MockDevContainerService()),
				NullAgentHostOTelService,
				new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
			const connect = (clientId: string, transport: MockProtocolTransport, meta?: Record<string, unknown>) => {
				listener.simulateConnection(transport);
				transport.simulateMessage(request(1, 'initialize', { protocolVersions: [PROTOCOL_VERSION], clientId, _meta: meta }));
				return transport;
			};
			return { handler, connect };
		});
		const tunnel = (machineId?: string) => ({ 'vscode.clientConnectionKind': AgentHostClientConnectionKind.DevTunnel, ...(machineId ? { 'vscode.clientMachineId': machineId } : {}) });

		local.connect('this-window', new MockProtocolTransport(AgentHostTransportKind.MessagePort));
		local.connect('ssh-window', new MockProtocolTransport(AgentHostTransportKind.WebSocket), { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.SSH });
		local.connect('laptop-editor', new MockProtocolTransport(AgentHostTransportKind.WebSocket), tunnel('laptop'));
		local.connect('laptop-agents', new MockProtocolTransport(AgentHostTransportKind.WebSocket), tunnel('laptop'));
		const browser = local.connect('browser', new MockProtocolTransport(AgentHostTransportKind.WebSocket), tunnel());
		const phone = relay.connect('phone', new MockProtocolTransport(AgentHostTransportKind.WebSocket, undefined, undefined, AgentHostClientConnectionKind.MissionControl));
		const connected = tracker.getRemoteDeviceCount();
		phone.simulateClose();
		browser.simulateClose();
		// One client connected over a Dev Tunnel and SSH counts while the tunnel is open.
		const dualTunnel = local.connect('dual', new MockProtocolTransport(AgentHostTransportKind.WebSocket), tunnel());
		local.connect('dual', new MockProtocolTransport(AgentHostTransportKind.WebSocket), { 'vscode.clientConnectionKind': AgentHostClientConnectionKind.SSH });
		const withSsh = tracker.getRemoteDeviceCount();
		dualTunnel.simulateClose();
		local.handler.dispose();

		assert.deepStrictEqual({ connected, withSsh, counts }, { connected: 3, withSsh: 2, counts: [1, 2, 3, 2, 1, 2, 1, 0] });
	});

	test('expires disconnected client reconnect history', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const firstTransport = connectClient('client');
			firstTransport.simulateClose();
			assert.strictEqual(clientConnections.hasSeenClient('client'), true);

			await new Promise(resolve => setTimeout(resolve, AGENT_HOST_CLIENT_CONNECTION_HISTORY_RETENTION + 1));

			assert.deepStrictEqual({
				hasSeenClient: clientConnections.hasSeenClient('client'),
				isClientConnected: clientConnections.isClientConnected('client'),
			}, {
				hasSeenClient: false,
				isClientConnected: false,
			});
		});
	});

	test('does not count a client when initialization fails after negotiation', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		const localTelemetry = new TestTelemetryService();
		const localHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			localServer,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
			localDisposables.add(new FailingAgentHostFileSystemProvider()),
			logService,
			localTelemetry,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const counts: number[] = [];
		localDisposables.add(localHandler.onDidChangeConnectionCount(count => counts.push(count)));
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		localServer.simulateConnection(transport);

		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'failed-client',
		}));
		const responseCode = (findResponse(transport.sent, 1) as { error: { code: number } }).error.code;
		transport.simulateClose();

		assert.deepStrictEqual({
			counts,
			events: localTelemetry.events,
			responseCode,
			hasSeenClient: clientConnections.hasSeenClient('failed-client'),
			isClientConnected: clientConnections.isClientConnected('failed-client'),
			connectionCounts: clientConnections.getConnectionCounts('failed-client'),
		}, {
			counts: [],
			events: [],
			responseCode: JSON_RPC_INTERNAL_ERROR,
			hasSeenClient: false,
			isClientConnected: false,
			connectionCounts: {
				connectedClientCount: 0,
				connectedTransportCount: 0,
				clientTransportCount: 0,
			},
		});
	});

	test('rolls back authoritative connection state when connected telemetry throws', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		const localTelemetry = new TestTelemetryService();
		localTelemetry.throwOnClientConnection = true;
		const localHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			localServer,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
			localDisposables.add(new AgentHostFileSystemProvider()),
			logService,
			localTelemetry,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const countEvents: number[] = [];
		localDisposables.add(localHandler.onDidChangeConnectionCount(count => countEvents.push(count)));
		const transport = new MockProtocolTransport(AgentHostTransportKind.WebSocket);
		localServer.simulateConnection(transport);

		transport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'telemetry-failed-client',
		}));
		transport.simulateClose();

		assert.deepStrictEqual({
			countEvents,
			isClientConnected: clientConnections.isClientConnected('telemetry-failed-client'),
			counts: clientConnections.getConnectionCounts('telemetry-failed-client'),
		}, {
			countEvents: [],
			isClientConnected: false,
			counts: {
				connectedClientCount: 0,
				connectedTransportCount: 0,
				clientTransportCount: 0,
			},
		});
	});

	test('does not notify connection observers when reconnect telemetry throws', () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		const localTelemetry = new TestTelemetryService();
		const localHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			localServer,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
			localDisposables.add(new AgentHostFileSystemProvider()),
			logService,
			localTelemetry,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const countEvents: number[] = [];
		localDisposables.add(localHandler.onDidChangeConnectionCount(count => countEvents.push(count)));

		const initialTransport = new MockProtocolTransport();
		localServer.simulateConnection(initialTransport);
		initialTransport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'reconnect-telemetry-failed-client',
		}));
		localTelemetry.throwOnClientConnection = true;

		const failedTransport = new MockProtocolTransport();
		localServer.simulateConnection(failedTransport);
		failedTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'reconnect-telemetry-failed-client',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		failedTransport.simulateClose();
		localTelemetry.throwOnClientConnection = false;

		assert.deepStrictEqual({
			countEvents,
			counts: clientConnections.getConnectionCounts('reconnect-telemetry-failed-client'),
		}, {
			countEvents: [1],
			counts: {
				connectedClientCount: 1,
				connectedTransportCount: 1,
				clientTransportCount: 1,
			},
		});
	});

	test('rolls back reconnect when filesystem authority registration fails', async () => {
		const localDisposables = disposables.add(new DisposableStore());
		const localServer = localDisposables.add(new MockProtocolServer());
		const localTelemetry = new TestTelemetryService();
		const localHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			localServer,
			{ hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess },
			localDisposables.add(new FailingReconnectAgentHostFileSystemProvider()),
			logService,
			localTelemetry,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const counts: number[] = [];
		localDisposables.add(localHandler.onDidChangeConnectionCount(count => counts.push(count)));

		const initialTransport = new MockProtocolTransport();
		localServer.simulateConnection(initialTransport);
		initialTransport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'reconnecting-client',
		}));
		initialTransport.simulateClose();

		const failedTransport = new MockProtocolTransport();
		localServer.simulateConnection(failedTransport);
		failedTransport.simulateMessage(request(2, 'reconnect', {
			clientId: 'reconnecting-client',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		const failedResponseCode = (findResponse(failedTransport.sent, 2) as { error: { code: number } }).error.code;
		failedTransport.simulateClose();

		const retryTransport = new MockProtocolTransport();
		localServer.simulateConnection(retryTransport);
		const retryResponsePromise = waitForResponse(retryTransport, 3);
		retryTransport.simulateMessage(request(3, 'reconnect', {
			clientId: 'reconnecting-client',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		await retryResponsePromise;

		assert.deepStrictEqual({
			counts,
			connectionActions: localTelemetry.events.map(event => (event.data as { action: string }).action),
			failedResponseCode,
		}, {
			counts: [1, 0, 1],
			connectionActions: ['connected', 'disconnected', 'connected'],
			failedResponseCode: JSON_RPC_INTERNAL_ERROR,
		});
	});

	test('reconnect replays missed changeset actions to changeset subscribers', async () => {
		const changesetUri = `${sessionUri}/changeset/session`;
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		// Register the changeset before the first connection so the initial
		// subscription succeeds.
		stateManager.registerChangeset(changesetUri);

		const transport1 = connectClient('client-rc', [changesetUri]);
		const resp = await waitForResponse(transport1, 1);
		const initSeq = (resp as { result: InitializeResult }).result.serverSeq;
		transport1.simulateClose();

		// Dispatch two changeset actions while client is disconnected.
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///a.ts',
				edit: {
					after: { uri: 'file:///a.ts', content: { uri: 'file:///a.ts' } },
					diff: { added: 2, removed: 0 }
				}
			},
		});
		stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetStatusChanged,
			status: ChangesetStatus.Ready,
		});

		// Reconnect with same clientId and the changeset URI in subscriptions.
		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-rc',
			lastSeenServerSeq: initSeq,
			subscriptions: [changesetUri],
		}));

		const reconnectResp = await reconnectRespPromise;
		const result = (reconnectResp as { result: ReconnectResult }).result;
		assert.strictEqual(result.type, 'replay');
		if (result.type === 'replay') {
			const replayedTypes = result.actions.map(e => e.action.type);
			assert.ok(replayedTypes.includes(ActionType.ChangesetFileSet), 'replay should include ChangesetFileSet');
			assert.ok(replayedTypes.includes(ActionType.ChangesetStatusChanged), 'replay should include ChangesetStatusChanged');
		}
	});

	test('reconnect sends fresh snapshots when gap too large', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transport1 = connectClient('client-g', [sessionUri]);
		transport1.simulateClose();

		for (let i = 0; i < 1100; i++) {
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: `Title ${i}` });
		}

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-g',
			lastSeenServerSeq: 0,
			subscriptions: [sessionUri],
		}));

		const reconnectResp = await reconnectRespPromise;
		const result = (reconnectResp as { result: ReconnectResult }).result;
		assert.strictEqual(result.type, 'snapshot');
		if (result.type === 'snapshot') {
			assert.ok(result.snapshots.length > 0, 'should contain snapshots');
		}
	});

	test('snapshot reconnect refreshes state after a slower subscription settles', async () => {
		const slowSessionUri = URI.from({ scheme: 'copilot', path: '/slow-snapshot-session' }).toString();
		stateManager.createSession(makeSessionSummary());
		stateManager.createSession(makeSessionSummary(slowSessionUri));
		const transport1 = connectClient('client-snapshot-refresh', [sessionUri, slowSessionUri]);
		transport1.simulateClose();
		for (let i = 0; i < 1100; i++) {
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: `Title ${i}` });
		}
		const slowSubscribeBarrier = new DeferredPromise<void>();
		agentService.subscribeBarriers.set(slowSessionUri, slowSubscribeBarrier);

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const responsePromise = waitForResponse(transport2, 2);
		transport2.simulateMessage(request(2, 'reconnect', {
			clientId: 'client-snapshot-refresh',
			lastSeenServerSeq: 0,
			subscriptions: [sessionUri, slowSessionUri],
		}));
		await Promise.resolve();
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated while reconnecting' });
		await slowSubscribeBarrier.complete();
		const response = await responsePromise as { result: ReconnectResult };
		const sessionSnapshot = response.result.type === 'snapshot'
			? response.result.snapshots.find(snapshot => snapshot.resource.toString() === sessionUri)
			: undefined;

		assert.deepStrictEqual({
			type: response.result.type,
			title: sessionSnapshot && hasKey(sessionSnapshot.state, { title: true }) ? sessionSnapshot.state.title : undefined,
		}, {
			type: 'snapshot',
			title: 'Updated while reconnecting',
		});
	});

	test('reconnect rehydrates server-side state that was evicted while disconnected', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		// MockAgentService.subscribe normally just returns the existing snapshot.
		// Override it so a missing session is restored on subscribe — this is the
		// behavior the real AgentService provides and that reconnect now relies on.
		const subscribeCalls: string[] = [];
		agentService.subscribe = async (resource, _clientId) => {
			subscribeCalls.push(resource.toString());
			let snapshot = stateManager.getSnapshot(resource.toString());
			if (!snapshot) {
				stateManager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
				snapshot = stateManager.getSnapshot(resource.toString())!;
			}
			return snapshot;
		};

		const transport1 = connectClient('client-e', [sessionUri]);
		const initResp = findResponse(transport1.sent, 1);
		const initSeq = (initResp as { result: InitializeResult }).result.serverSeq;
		transport1.simulateClose();

		// Simulate the AgentService evicting the idle session while the client
		// was disconnected (this is what residency eviction does in the real service).
		stateManager.removeSession(sessionUri);
		assert.strictEqual(stateManager.getSnapshot(sessionUri), undefined, 'precondition: state evicted');

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-e',
			lastSeenServerSeq: initSeq,
			subscriptions: [sessionUri],
		}));

		await reconnectRespPromise;
		assert.deepStrictEqual(subscribeCalls, [sessionUri], 'reconnect should call subscribe to restore evicted state');
		assert.ok(stateManager.getSnapshot(sessionUri), 'state should have been re-hydrated by reconnect');
	});

	test('reconnect answers replay even when initialize gave a channel no baseline', async () => {
		// Reproduces the server half of the eternal-spinner incident. `initialize`
		// registers a state channel whose snapshot has not materialized yet
		// (`_addInitialSubscription` uses the SYNCHRONOUS `getSnapshot`, unlike
		// `subscribe`, which awaits `AgentService.subscribe` and restores evicted
		// state). The client is subscribed with no baseline from THIS process, yet
		// the next reconnect passes the purely-global `canReplay` check and is
		// answered with deltas only — which a client applies onto nothing.
		const transport1 = connectClient('client-no-baseline', [sessionUri]);
		const initResp = findResponse(transport1.sent, 1) as { result: InitializeResult };
		const initSeq = initResp.result.serverSeq;
		const sessionSnapshot = initResp.result.snapshots?.find(snapshot => snapshot.resource === sessionUri);
		transport1.simulateClose();

		// Mirror the incident's timing: the replay buffer is empty and the client
		// is level with the server, so `canReplay` is true. The session then
		// materializes DURING the async restore — exactly what happened as the
		// restarted host restored its sessions while answering the reconnect.
		agentService.subscribe = async (resource, _clientId) => {
			if (!stateManager.getSnapshot(resource.toString())) {
				stateManager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
				stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			}
			return stateManager.getSnapshot(resource.toString())!;
		};

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-no-baseline',
			lastSeenServerSeq: initSeq,
			subscriptions: [sessionUri],
		}));
		const reconnectResp = await reconnectRespPromise as { result: ReconnectResult };

		assert.deepStrictEqual({
			initializeGaveSnapshot: sessionSnapshot !== undefined,
			reconnectType: reconnectResp.result.type,
		}, {
			// The channel was subscribed without a baseline...
			initializeGaveSnapshot: false,
			// ...so the server must send a snapshot, not deltas onto nothing.
			reconnectType: 'snapshot',
		});
	});

	test('a channel reported missing does not deny replay for the client\'s other channels', async () => {
		// A terminal channel from a dead host process can never be baselined:
		// `initialize` registers it with no snapshot, and the follow-up restore
		// reports it `missing`. Its baseline debt must be released — otherwise a
		// single unrestorable channel would force full snapshots for every other
		// channel this client holds, forever. (The real incident's reconnect
		// reported 15 such terminal channels.)
		const deadTerminal = 'agenthost-terminal:/dead-from-previous-process';
		const transport1 = connectClient('client-missing-debt', [sessionUri, deadTerminal]);
		const initResp = findResponse(transport1.sent, 1) as { result: InitializeResult };
		const initSeq = initResp.result.serverSeq;
		transport1.simulateClose();

		// The session restores; the terminal cannot.
		agentService.subscribe = async (resource, _clientId) => {
			if (resource.toString() === deadTerminal) {
				throw new Error('No agent for session: ' + deadTerminal);
			}
			if (!stateManager.getSnapshot(resource.toString())) {
				stateManager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			}
			return stateManager.getSnapshot(resource.toString())!;
		};

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const firstRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-missing-debt',
			lastSeenServerSeq: initSeq,
			subscriptions: [sessionUri, deadTerminal],
		}));
		const firstResp = await firstRespPromise as { result: ReconnectResult };

		// A second reconnect, now that the session has a baseline and the dead
		// terminal has been reported missing, must be free to replay again.
		transport2.simulateClose();
		const transport3 = new MockProtocolTransport();
		server.simulateConnection(transport3);
		const secondRespPromise = waitForResponse(transport3, 1);
		transport3.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-missing-debt',
			lastSeenServerSeq: stateManager.serverSeq,
			subscriptions: [sessionUri, deadTerminal],
		}));
		const secondResp = await secondRespPromise as { result: ReconnectResult };

		assert.deepStrictEqual({
			firstType: firstResp.result.type,
			firstMissing: firstResp.result.type === 'replay' ? firstResp.result.missing : [],
			secondType: secondResp.result.type,
		}, {
			// Debt forced a snapshot the first time, as intended...
			firstType: 'snapshot',
			firstMissing: [],
			// ...and the unrestorable terminal did not poison the next reconnect.
			secondType: 'replay',
		});
	});

	test('an unanswered client resourceResolve times out without disconnecting the client or expiring a permission prompt', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const transport = connectClient('remote-client', undefined, undefined, {
			'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
		}, AgentHostTransportKind.WebSocket);
		const plugin = agentHostUri('remote-client', '/opt/plugin');
		const permission = fileSystemProvider.requestResourceAccess(plugin, { read: true });
		const lookup = fileSystemProvider.stat(plugin);
		await assert.rejects(raceTimeout(lookup, 31_000), { code: FileSystemProviderErrorCode.Unavailable, message: /resourceResolve/ });

		const first = findRequest(transport.sent, 'resourceResolve');
		const prompt = findRequest(transport.sent, 'resourceRequest');
		assert.ok(first && prompt);
		transport.simulateMessage({ jsonrpc: '2.0', id: prompt.id, result: {} });
		await permission;

		const nextRequest = Event.toPromise(Event.filter(transport.onDidSend, msg => isJsonRpcRequest(msg) && msg.method === 'resourceResolve'));
		const retry = fileSystemProvider.stat(plugin);
		const next = await nextRequest;
		assert.ok(isJsonRpcRequest(next));
		transport.simulateMessage({ jsonrpc: '2.0', id: first.id, result: { uri: 'file:///opt/plugin', type: ResourceType.File } });
		await timeout(29_999);
		transport.simulateMessage({ jsonrpc: '2.0', id: next.id, result: { uri: 'file:///opt/plugin', type: ResourceType.Directory } });
		assert.strictEqual((await retry).type, FileType.Directory);
	}));

	for (const stalledMethod of ['resourceList', 'resourceRead']) {
		test(`a plugin copy fails on an unanswered ${stalledMethod} and can retry on the same connection`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const transport = connectClient('remote-client', undefined, undefined, {
				'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
			}, AgentHostTransportKind.WebSocket);
			const source = agentHostUri('remote-client', '/opt/plugin');
			const target = URI.file('/cache/plugin');
			const files = disposables.add(new FileService(logService));
			disposables.add(files.registerProvider(source.scheme, fileSystemProvider));
			disposables.add(files.registerProvider(target.scheme, disposables.add(new InMemoryFileSystemProvider())));
			let stalled = true;
			disposables.add(transport.onDidSend(msg => {
				if (!isJsonRpcRequest(msg) || (stalled && msg.method === stalledMethod)) {
					return;
				}
				switch (msg.method) {
					case 'resourceResolve':
						transport.simulateMessage({ jsonrpc: '2.0', id: msg.id, result: { uri: 'file:///opt/plugin', type: ResourceType.Directory } });
						break;
					case 'resourceList':
						transport.simulateMessage({ jsonrpc: '2.0', id: msg.id, result: { entries: [{ name: 'plugin.json', type: ResourceType.File }] } });
						break;
					case 'resourceRead':
						transport.simulateMessage({ jsonrpc: '2.0', id: msg.id, result: { data: '{}', encoding: ContentEncoding.Utf8 } });
						break;
				}
			}));

			await assert.rejects(raceTimeout(files.copy(source, target, true), 31_000), { code: FileSystemProviderErrorCode.Unavailable, message: new RegExp(stalledMethod) });
			stalled = false;
			await files.copy(source, target, true);
			assert.strictEqual((await files.readFile(URI.joinPath(target, 'plugin.json'))).value.toString(), '{}');
		}));
	}

	test('reconnect re-registers the reverse-RPC filesystem authority', async () => {
		// The server-side filesystem provider talks back to the client via
		// reverse-RPC (e.g. `resourceList`). If the authority is not
		// re-registered on reconnect, the agent host would fail with
		// "No connection for authority: <clientId>" until the client
		// reinitialized. Verify a reverse-RPC routes through the new
		// transport after reconnect.
		const transport1 = connectClient('client-fs');
		transport1.simulateClose();

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-fs',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		await reconnectRespPromise;
		transport2.sent.length = 0;

		// Wire the test's response *before* we trigger the reverse-RPC so
		// the response is observed on the next microtask.
		disposables.add(transport2.onDidSend(msg => {
			if (isJsonRpcRequest(msg) && msg.method === 'resourceList') {
				transport2.simulateMessage({
					jsonrpc: '2.0',
					id: msg.id,
					result: { entries: [{ name: 'after-reconnect.txt', type: 'file' as const }] },
				});
			}
		}));

		const result = await fileSystemProvider.readdir(agentHostUri('client-fs', '/workspace'));
		assert.deepStrictEqual(result, [['after-reconnect.txt', FileType.File]]);
	});

	test('overlapping reconnect retries a filesystem read while the earlier reverse-RPC request remains valid', async () => {
		const transport1 = connectClient('client-fs-overlap');
		const reverseRequestPromise = Event.toPromise(Event.filter(transport1.onDidSend, msg => isJsonRpcRequest(msg) && msg.method === 'resourceList'));
		const readPromise = fileSystemProvider.readdir(agentHostUri('client-fs-overlap', '/workspace'));
		const reverseRequest = await reverseRequestPromise;
		assert.ok(isJsonRpcRequest(reverseRequest));

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const replacementRequestPromise = Event.toPromise(Event.filter(transport2.onDidSend, msg => isJsonRpcRequest(msg) && msg.method === 'resourceList'));
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-fs-overlap',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		await reconnectRespPromise;
		const replacementRequest = await replacementRequestPromise;
		assert.ok(isJsonRpcRequest(replacementRequest));

		transport1.simulateMessage({
			jsonrpc: '2.0',
			id: reverseRequest.id,
			result: { entries: [{ name: 'from-original-transport.txt', type: 'file' as const }] },
		});
		transport2.simulateMessage({
			jsonrpc: '2.0',
			id: replacementRequest.id,
			result: { entries: [{ name: 'from-replacement-transport.txt', type: 'file' as const }] },
		});

		const result = await readPromise;
		assert.deepStrictEqual(result, [['from-replacement-transport.txt', FileType.File]]);
	});

	test('closing an older overlapping transport does not fail the retried filesystem read', async () => {
		const transport1 = connectClient('client-fs-overlap-close');
		const reverseRequestPromise = Event.toPromise(Event.filter(transport1.onDidSend, msg => isJsonRpcRequest(msg) && msg.method === 'resourceList'));
		const readPromise = fileSystemProvider.readdir(agentHostUri('client-fs-overlap-close', '/workspace'));
		await reverseRequestPromise;

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const replacementRequestPromise = Event.toPromise(Event.filter(transport2.onDidSend, msg => isJsonRpcRequest(msg) && msg.method === 'resourceList'));
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-fs-overlap-close',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		await reconnectRespPromise;
		const replacementRequest = await replacementRequestPromise;
		assert.ok(isJsonRpcRequest(replacementRequest));

		transport1.simulateClose();
		transport2.simulateMessage({
			jsonrpc: '2.0',
			id: replacementRequest.id,
			result: { entries: [{ name: 'from-replacement-transport.txt', type: 'file' as const }] },
		});

		assert.deepStrictEqual(await readPromise, [['from-replacement-transport.txt', FileType.File]]);
	});

	test('client disconnect cleans up', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transport = connectClient('client-d', [sessionUri]);
		transport.sent.length = 0;

		transport.simulateClose();

		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'After Disconnect' });

		assert.strictEqual(transport.sent.length, 0);
	});

	test('client disconnect retains active client during grace, then removes it and fails owned tool calls after grace period', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

			const transport = connectClient('client-tools', [sessionUri]);
			transport.simulateClose();

			// The active client is retained during the grace window so a quick
			// reconnect can keep its slot.
			assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients.map(c => c.clientId), ['client-tools']);
			let part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Running);

			await new Promise(r => setTimeout(r, 30_001));

			// After the grace window the active client is removed and its
			// pending tool call is failed.
			assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients, []);
			part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
				error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
				error: 'Client client-tools disconnected before completing Run Task',
			});
		});
	});

	test('disconnect grace expires at 30 seconds even without a pending tool call', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: 'old-client', tools: [{ name: 'runTask' }] },
			});
			const transport = connectClient('old-client', [sessionUri]);
			transport.simulateClose();
			await new Promise(resolve => setTimeout(resolve, 29_999));
			const beforeDeadline = stateManager.getSessionState(sessionUri)?.activeClients.map(client => client.clientId);
			await new Promise(resolve => setTimeout(resolve, 1));
			assert.deepStrictEqual({
				beforeDeadline,
				atDeadline: stateManager.getSessionState(sessionUri)?.activeClients,
			}, { beforeDeadline: ['old-client'], atDeadline: [] });
		});
	});

	test('client disconnect fails owned streaming tool calls after grace period', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});

			const transport = connectClient('client-tools', [sessionUri]);
			transport.simulateClose();

			let part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

			await new Promise(r => setTimeout(r, 30_001));

			part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
				error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
				error: 'Client client-tools disconnected before completing Run Task',
			});
		});
	});

	test('owned tool call is not failed when closing the latest overlapping transport falls back to an older one', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});

			const fallbackTransport = connectClient('client-tools', [sessionUri]);
			const latestTransport = connectClient('client-tools', [sessionUri]);

			latestTransport.simulateClose();

			let part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

			await new Promise(r => setTimeout(r, 30_001));

			part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

			fallbackTransport.simulateClose();
		});
	});

	test('owned tool call is failed after the last overlapping transport closes', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});

			const fallbackTransport = connectClient('client-tools', [sessionUri]);
			const latestTransport = connectClient('client-tools', [sessionUri]);
			latestTransport.simulateClose();

			await new Promise(r => setTimeout(r, 30_001));
			let part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

			fallbackTransport.simulateClose();
			await new Promise(r => setTimeout(r, 30_001));

			part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
				error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
				error: 'Client client-tools disconnected before completing Run Task',
			});
		});
	});

	test('client reconnect without session subscription does not clear tool call disconnect timeout', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

			const transport = connectClient('client-tools', [sessionUri]);
			transport.simulateClose();

			const reconnectTransport = new MockProtocolTransport();
			server.simulateConnection(reconnectTransport);
			reconnectTransport.simulateMessage(request(1, 'reconnect', {
				clientId: 'client-tools',
				lastSeenServerSeq: stateManager.serverSeq,
				subscriptions: [],
			}));

			await new Promise(r => setTimeout(r, 30_001));

			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
			});
		});
	});

	test('client reconnect with session subscription clears tool call disconnect timeout for that session', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

			const transport = connectClient('client-tools', [sessionUri]);
			transport.simulateClose();

			const reconnectTransport = new MockProtocolTransport();
			server.simulateConnection(reconnectTransport);
			reconnectTransport.simulateMessage(request(1, 'reconnect', {
				clientId: 'client-tools',
				lastSeenServerSeq: stateManager.serverSeq,
				subscriptions: [sessionUri],
			}));

			await new Promise(r => setTimeout(r, 30_001));

			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Running);
		});
	});

	test('client tool timeout tells model it may retry when replacement active client provides the tool', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
			});
			stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

			const transport = connectClient('client-tools', [sessionUri]);
			transport.simulateClose();
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-replacement',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});

			await new Promise(r => setTimeout(r, 30_001));

			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind, ResponsePartKind.ToolCall);
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.Completed ? {
				status: part.toolCall.status,
				success: part.toolCall.success,
				content: part.toolCall.content,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
				content: [{ type: ToolResultContentType.Text, text: 'The client that was running Run Task disconnected, but another active client now provides Run Task. You may try calling the tool again.' }],
			});
		});
	});

	test('client tool call stamped for a disconnected protocol client fails after the grace period', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			const chatUri = buildDefaultChatUri(sessionUri);
			const transport = connectClient('disconnected-client', [sessionUri]);
			transport.simulateClose();
			stateManager.dispatchServerAction(chatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(chatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'disconnected-client' },
			});

			let part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

			await new Promise(r => setTimeout(r, 30_001));

			part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
				error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
			} : undefined, {
				status: ToolCallStatus.Completed,
				success: false,
				error: 'Client disconnected-client disconnected before completing Run Task',
			});
		});
	});

	test('client tool call owned by an active local IPC client is not treated as orphaned', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'local-client',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'local-client' },
			});

			await new Promise(r => setTimeout(r, 30_001));

			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);
		});
	});

	test('orphaned client tool call timeout is cleared when the owning client connects within the window', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			const transport = connectClient('late-client', [sessionUri]);
			transport.simulateClose();
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'late-client' },
			});

			// The owning client reconnects within the grace window.
			connectClient('late-client', [sessionUri]);

			await new Promise(r => setTimeout(r, 30_001));

			const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
			assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);
		});
	});

	test('a later orphaned tool call does not extend an earlier one past the grace window', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			stateManager.createSession(makeSessionSummary());
			stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
			const transport = connectClient('disconnected-client', [sessionUri]);
			transport.simulateClose();
			stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
			// First orphaned tool call arms the grace timer.
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-1',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'disconnected-client' },
			});

			// Re-arming for a later call must retain the original deadline.
			await new Promise(r => setTimeout(r, 20_000));
			stateManager.dispatchServerAction(defaultChatUri, {
				type: ActionType.ChatToolCallStart,
				turnId: 'turn-1',
				toolCallId: 'tool-2',
				toolName: 'runTask',
				displayName: 'Run Task',
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'disconnected-client' },
			});

			const statuses = () => (stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts ?? [])
				.flatMap(part => part.kind === ResponsePartKind.ToolCall ? [part.toolCall.status] : []);
			await new Promise(r => setTimeout(r, 9_999));
			const beforeDeadline = statuses();
			await new Promise(r => setTimeout(r, 1));
			assert.deepStrictEqual({ beforeDeadline, atDeadline: statuses() }, {
				beforeDeadline: [ToolCallStatus.Streaming, ToolCallStatus.Streaming],
				atDeadline: [ToolCallStatus.Completed, ToolCallStatus.Completed],
			});
		});
	});

	test('unsubscribe removes the active client and fails its owned tool calls', () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: {
				clientId: 'client-tools',
				tools: [{ name: 'runTask', description: 'Runs a task' }]
			},
		});
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatToolCallStart,
			turnId: 'turn-1',
			toolCallId: 'tool-1',
			toolName: 'runTask',
			displayName: 'Run Task',
			contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
		});
		stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

		const transport = connectClient('client-tools', [sessionUri]);
		transport.simulateMessage(notification('unsubscribe', { channel: sessionUri }));

		assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients, []);
		const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
		assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
			status: part.toolCall.status,
			success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
			error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
		} : undefined, {
			status: ToolCallStatus.Completed,
			success: false,
			error: 'Client client-tools disconnected before completing Run Task',
		});

		transport.simulateClose();
	});

	const retainedSubscriptionCases: readonly {
		readonly name: string;
		readonly subscriptions: (peerChat: string, siblingChat: string) => readonly string[];
		readonly unsubscribe: (peerChat: string) => string;
	}[] = [
			{
				name: 'parent session subscription',
				subscriptions: peerChat => [sessionUri, peerChat],
				unsubscribe: (peerChat: string) => peerChat,
			},
			{
				name: 'sibling nested session subscription',
				subscriptions: (peerChat, siblingChat) => [peerChat, siblingChat],
				unsubscribe: (peerChat: string) => peerChat,
			},
			{
				name: 'nested session subscription',
				subscriptions: peerChat => [sessionUri, peerChat],
				unsubscribe: () => sessionUri,
			},
		];
	for (const { name, subscriptions, unsubscribe } of retainedSubscriptionCases) {
		test(`unsubscribe retains active client and pending tool calls with a remaining ${name}`, async () => {
			const peerChat = buildChatUri(sessionUri, 'peer');
			const siblingChat = buildChatUri(sessionUri, 'sibling');
			stateManager.createSession(makeSessionSummary());
			stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			stateManager.addChat(sessionUri, siblingChat, creationTimeChatStorageResource(sessionUri, siblingChat, buildDefaultChatUri(sessionUri)));
			stateManager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'client-tools',
					tools: [{ name: 'runTask', description: 'Runs a task' }]
				},
			});
			startPendingClientToolCall(peerChat, 'client-tools');

			const transport = connectClient('client-tools', subscriptions(peerChat, siblingChat));
			await handler.whenIdle();
			transport.simulateMessage(notification('unsubscribe', { channel: unsubscribe(peerChat) }));

			const part = stateManager.getSessionState(peerChat)?.activeTurn?.responseParts[0];
			assert.deepStrictEqual({
				activeClients: stateManager.getSessionState(sessionUri)?.activeClients.map(client => client.clientId),
				toolCallStatus: part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined,
			}, {
				activeClients: ['client-tools'],
				toolCallStatus: ToolCallStatus.Running,
			});

			transport.simulateClose();
		});
	}

	test('unsubscribe from the last nested session removes the active client and fails owned tool calls', async () => {
		const peerChat = buildChatUri(sessionUri, 'peer');
		stateManager.createSession(makeSessionSummary());
		stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: {
				clientId: 'client-tools',
				tools: [{ name: 'runTask', description: 'Runs a task' }]
			},
		});
		startPendingClientToolCall(peerChat, 'client-tools');

		const transport = connectClient('client-tools', [peerChat]);
		await handler.whenIdle();
		transport.simulateMessage(notification('unsubscribe', { channel: peerChat }));

		const part = stateManager.getSessionState(peerChat)?.activeTurn?.responseParts[0];
		assert.deepStrictEqual({
			activeClients: stateManager.getSessionState(sessionUri)?.activeClients,
			toolCall: part?.kind === ResponsePartKind.ToolCall ? {
				status: part.toolCall.status,
				success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
				error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
			} : undefined,
		}, {
			activeClients: [],
			toolCall: {
				status: ToolCallStatus.Completed,
				success: false,
				error: 'Client client-tools disconnected before completing Run Task',
			},
		});

		transport.simulateClose();
	});

	test('malformed nested session subscription does not interrupt active-client reconciliation', async () => {
		const malformedChat = 'ahp-chat://malformed';
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: {
				clientId: 'client-tools',
				tools: [{ name: 'runTask', description: 'Runs a task' }]
			},
		});
		startPendingClientToolCall(defaultChatUri, 'client-tools');

		const transport = connectClient('client-tools', [sessionUri, malformedChat]);
		await handler.whenIdle();
		transport.simulateMessage(notification('unsubscribe', { channel: sessionUri }));

		const part = stateManager.getSessionState(defaultChatUri)?.activeTurn?.responseParts[0];
		assert.deepStrictEqual({
			activeClients: stateManager.getSessionState(sessionUri)?.activeClients,
			toolCallStatus: part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined,
		}, {
			activeClients: [],
			toolCallStatus: ToolCallStatus.Completed,
		});

		transport.simulateClose();
	});

	test('reconnect without resubscription removes the active client and fails its owned tool calls', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transport1 = connectClient('client-tools', [sessionUri]);
		const initSeq = (findResponse(transport1.sent, 1) as { result: InitializeResult }).result.serverSeq;

		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: {
				clientId: 'client-tools',
				tools: [{ name: 'runTask', description: 'Runs a task' }]
			},
		});
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatToolCallStart,
			turnId: 'turn-1',
			toolCallId: 'tool-1',
			toolName: 'runTask',
			displayName: 'Run Task',
			contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
		});
		stateManager.dispatchServerAction(defaultChatUri, chatToolCallReady('turn-1', 'tool-1', 'Run Task', { toolInput: '{}', confirmed: ToolCallConfirmationReason.NotNeeded }));

		transport1.simulateClose();

		// Reconnect, but do NOT resubscribe to the session.
		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-tools',
			lastSeenServerSeq: initSeq,
			subscriptions: [],
		}));
		await reconnectRespPromise;

		assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients, []);
		const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
		assert.deepStrictEqual(part?.kind === ResponsePartKind.ToolCall ? {
			status: part.toolCall.status,
			success: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.success : undefined,
			error: part.toolCall.status === ToolCallStatus.Completed ? part.toolCall.error?.message : undefined,
		} : undefined, {
			status: ToolCallStatus.Completed,
			success: false,
			error: 'Client client-tools disconnected before completing Run Task',
		});

		transport2.simulateClose();
	});

	test('reconnect with resubscription keeps the active client and its owned tool calls', async () => {
		stateManager.createSession(makeSessionSummary());
		stateManager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const transport1 = connectClient('client-tools', [sessionUri]);
		const initSeq = (findResponse(transport1.sent, 1) as { result: InitializeResult }).result.serverSeq;

		stateManager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionActiveClientSet,
			activeClient: {
				clientId: 'client-tools',
				tools: [{ name: 'runTask', description: 'Runs a task' }]
			},
		});
		stateManager.dispatchServerAction(defaultChatUri, chatTurnStarted('turn-1', 'run it', '2025-01-01T00:00:00.000Z'));
		stateManager.dispatchServerAction(defaultChatUri, {
			type: ActionType.ChatToolCallStart,
			turnId: 'turn-1',
			toolCallId: 'tool-1',
			toolName: 'runTask',
			displayName: 'Run Task',
			contributor: { kind: ToolCallContributorKind.Client, clientId: 'client-tools' },
		});

		transport1.simulateClose();

		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		const reconnectRespPromise = waitForResponse(transport2, 1);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-tools',
			lastSeenServerSeq: initSeq,
			subscriptions: [sessionUri],
		}));
		await reconnectRespPromise;

		assert.deepStrictEqual(stateManager.getSessionState(sessionUri)?.activeClients.map(c => c.clientId), ['client-tools']);
		const part = stateManager.getSessionState(sessionUri)?.activeTurn?.responseParts[0];
		assert.strictEqual(part?.kind === ResponsePartKind.ToolCall ? part.toolCall.status : undefined, ToolCallStatus.Streaming);

		transport2.simulateClose();
	});

	test('handshake includes defaultDirectory from side effects', () => {
		const transport = connectClient('client-home');

		const resp = findResponse(transport.sent, 1);
		assert.ok(resp);
		const result = (resp as { result: InitializeResult }).result;
		assert.strictEqual(URI.parse(result.defaultDirectory!).path, '/home/testuser');
	});

	test('resourceList routes to side effect handler', async () => {
		const transport = connectClient('client-browse');
		transport.sent.length = 0;

		const dirUri = URI.file('/home/user/project').toString();
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'resourceList', { uri: dirUri }));
		const resp = await responsePromise;

		assert.strictEqual(agentService.browsedUris.length, 1);
		assert.strictEqual(agentService.browsedUris[0].path, '/home/user/project');

		assert.ok(resp);
		const result = (resp as unknown as { result: { entries: { name: string; uri: unknown; type: string }[] } }).result;
		assert.strictEqual(result.entries.length, 2);
		assert.strictEqual(result.entries[0].name, 'src');
		assert.strictEqual(result.entries[0].type, 'directory');
		assert.strictEqual(result.entries[1].name, 'README.md');
		assert.strictEqual(result.entries[1].type, 'file');
	});

	test('resourceList returns a JSON-RPC error when the target is invalid', async () => {
		const transport = connectClient('client-browse-error');
		transport.sent.length = 0;

		const dirUri = URI.file('/missing').toString();
		agentService.browseErrors.set(URI.file('/missing').toString(), new ProtocolError(JSON_RPC_INTERNAL_ERROR, `Directory not found: ${dirUri}`));
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'resourceList', { uri: dirUri }));
		const resp = await responsePromise as { error?: { code: number; message: string } };

		assert.ok(resp?.error);
		assert.strictEqual(resp.error!.code, JSON_RPC_INTERNAL_ERROR);
		assert.match(resp.error!.message, /Directory not found/);
	});

	test('resourceRead does not log missing file reads', async () => {
		const transport = connectClient('client-read-missing-file');
		transport.sent.length = 0;

		const fileUri = URI.file('/missing').toString();
		agentService.readErrors.set(fileUri, new ProtocolError(AhpErrorCodes.NotFound, `Content not found: ${fileUri}`));
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'resourceRead', { uri: fileUri }));
		const resp = await responsePromise as { error?: { code: number; message: string } };

		assert.deepStrictEqual({
			errorCode: resp.error?.code,
			errorCount: logService.errorCount,
		}, {
			errorCode: AhpErrorCodes.NotFound,
			errorCount: 0,
		});
	});

	test('resourceRead logs missing non-file reads', async () => {
		const transport = connectClient('client-read-missing-session-db');
		transport.sent.length = 0;

		const resource = 'session-db:/missing';
		agentService.readErrors.set(resource, new ProtocolError(AhpErrorCodes.NotFound, `Content not found: ${resource}`));
		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'resourceRead', { uri: resource }));
		const resp = await responsePromise as { error?: { code: number; message: string } };

		assert.deepStrictEqual({
			errorCode: resp.error?.code,
			errorCount: logService.errorCount,
		}, {
			errorCode: AhpErrorCodes.NotFound,
			errorCount: 1,
		});
	});

	// ---- Extension methods: auth ----------------------------------------

	test('authenticate returns result via typed request', async () => {
		const transport = connectClient('client-auth');
		transport.sent.length = 0;

		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'test-token' }));
		const resp = await responsePromise as { result?: Record<string, unknown>; error?: { code: number; message: string } };

		assert.ok(!resp.error, `unexpected error: ${resp.error?.message}`);
		assert.deepStrictEqual(resp.result, {});
	});

	test('authenticate passes the connection identity separately from unverified account hints', async () => {
		const first = connectClient('first-client');
		const second = connectClient('second-client');
		const resource = 'https://other-host.example/protected-resource';
		const accountId = 'opaque-selection';
		const _meta = { 'example.other': true };
		const forwarded: { clientId: string | undefined; resource: string; accountId: string | undefined; target: AuthenticateParams['target']; _meta: Record<string, unknown> | undefined }[] = [];
		agentService.authenticate = async (params, _scope?: IAgentHostAuthenticationScope, clientId?: string) => {
			forwarded.push({ clientId, resource: params.resource, accountId: params.accountId, target: params.target, _meta: params._meta });
			return { authenticated: true };
		};
		const target = { kind: 'mcpServer', session: 'other-session:/opaque', customizationId: 'mcp-1' };
		for (const [transport, params] of [
			[first, { resource, _meta }],
			[first, { resource, accountId, _meta }],
			[second, { resource, accountId }],
			[first, { resource: `${resource}/other`, accountId }],
			[first, { resource, accountId, target }],
			[first, { resource, accountId, target: { customizationId: target.customizationId, session: target.session, kind: target.kind } }],
			[first, { resource, accountId, target: { ...target, customizationId: 'mcp-2' } }],
		] as const) {
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'authenticate', { ...params, token: 'test-token', clientId: 'untrusted-wire-client' }));
			await response;
		}
		assert.deepStrictEqual(forwarded, [
			{ clientId: 'first-client', resource, accountId: undefined, target: undefined, _meta },
			{ clientId: 'first-client', resource, accountId, target: undefined, _meta },
			{ clientId: 'second-client', resource, accountId, target: undefined, _meta: undefined },
			{ clientId: 'first-client', resource: `${resource}/other`, accountId, target: undefined, _meta: undefined },
			{ clientId: 'first-client', resource, accountId, target, _meta: undefined },
			{ clientId: 'first-client', resource, accountId, target, _meta: undefined },
			{ clientId: 'first-client', resource, accountId, target: { ...target, customizationId: 'mcp-2' }, _meta: undefined },
		]);
	});

	test('authenticate rejects invalid standard hints before they can become namespaced strings', async () => {
		const authentication = disposables.add(new AgentHostAuthenticationService(new NullLogService()));
		agentService.authenticate = params => authentication.authenticate(params, []);
		const transport = connectClient('invalid-account-client');
		const responses: ProtocolMessage[] = [];
		const accountIds = ['', null, 42, [], {}];
		for (const accountId of accountIds) {
			const response = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'authenticate', { resource: 'https://api.example.com', token: 'token', accountId }));
			responses.push(await response);
		}
		assert.deepStrictEqual(responses, accountIds.map(() => ({
			jsonrpc: '2.0', id: 2, error: { code: JsonRpcErrorCodes.InvalidParams, message: 'accountId must be a nonempty string' },
		})));
	});

	test('authenticate still in flight when its transport disconnects is delivered without transport state', async () => {
		const delivered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const started = new DeferredPromise<void>();
		const authenticate = sinon.stub(agentService, 'authenticate').callsFake(async () => {
			started.complete();
			await release.p;
			delivered.complete();
			return { authenticated: true };
		});
		disposables.add(toDisposable(() => authenticate.restore()));
		const transport = connectClient('credential-sender');
		transport.simulateMessage(request(2, 'authenticate', { resource: 'https://api.github.com', token: 'synthetic-credential' }));
		await started.p;
		transport.simulateClose();
		release.complete();
		await delivered.p;
		assert.deepStrictEqual(authenticate.firstCall.args, [{ resource: 'https://api.github.com', token: 'synthetic-credential' }, undefined, 'credential-sender']);
	});

	test('getManagedSettingsDiagnostics returns provider SDK snapshots', async () => {
		agentService.managedSettingsDiagnostics = [{
			provider: 'copilot',
			snapshot: {
				source: 'device',
				serverManaged: false,
				deviceManaged: true,
				failClosed: false,
				bypassPermissionsDisabled: false,
				managedKeys: ['permissions'],
				settings: { permissions: { allow: ['Shell(echo *)'] } },
			},
		}];
		const transport = connectClient('client-managed-settings');
		transport.sent.length = 0;

		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'getManagedSettingsDiagnostics'));
		const response = await responsePromise as { result?: unknown; error?: { message: string } };

		assert.ok(!response.error, `unexpected error: ${response.error?.message}`);
		assert.deepStrictEqual(response.result, agentService.managedSettingsDiagnostics);
	});

	test('setClientManagedSettingsPermissions validates and attributes contributions to the connected client', async () => {
		const transport = connectClient('client-managed-settings-contribution');
		transport.sent.length = 0;

		transport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { disableBypassPermissionsMode: 'disable', ask: ['Shell'] },
		}));
		transport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { allow: ['Shell'] },
		}));
		await Promise.resolve();

		assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {
			disableBypassPermissionsMode: 'disable',
			ask: ['Shell'],
		});
	});

	test('scopes managed settings contributions to each protocol handler', () => {
		const firstTransport = connectClient('shared-client-id');
		firstTransport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { ask: ['Shell'] },
		}));

		const localDisposables = disposables.add(new DisposableStore());
		const secondServer = localDisposables.add(new MockProtocolServer());
		const secondHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			secondServer,
			{ defaultDirectory: URI.file('/home/testuser').toString() },
			localDisposables.add(new AgentHostFileSystemProvider()),
			logService,
			NullTelemetryService,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const secondTransport = new MockProtocolTransport();
		secondServer.simulateConnection(secondTransport);
		secondTransport.simulateMessage(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'shared-client-id',
		}));
		secondTransport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { disableBypassPermissionsMode: 'disable' },
		}));

		assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {
			disableBypassPermissionsMode: 'disable',
			ask: ['Shell'],
		});

		secondTransport.simulateClose();
		secondHandler.dispose();

		assert.deepStrictEqual(managedSettingsService.policy.get().permissions, { ask: ['Shell'] });
	});

	test('removes managed settings contributions for active and grace clients on dispose', () => {
		const activeTransport = connectClient('client-managed-settings-active');
		activeTransport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { ask: ['Shell'] },
		}));
		const graceTransport = connectClient('client-managed-settings-grace');
		graceTransport.simulateMessage(notification('setClientManagedSettingsPermissions', {
			permissions: { disableBypassPermissionsMode: 'disable' },
		}));
		graceTransport.simulateClose();

		assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {
			disableBypassPermissionsMode: 'disable',
			ask: ['Shell'],
		});

		handler.dispose();

		assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {});
	});

	test('removes a managed settings contribution after disconnect grace expires', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const transport = connectClient('client-managed-settings-disconnect');
			transport.simulateMessage(notification('setClientManagedSettingsPermissions', {
				permissions: { ask: ['Shell'] },
			}));
			transport.simulateClose();
			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, { ask: ['Shell'] });

			await new Promise(resolve => setTimeout(resolve, 30_001));

			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {});
		});
	});

	test('disconnect expiry removes only that client managed permissions', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = connectClient('permissions-first');
			const second = connectClient('permissions-second');
			first.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: { ask: ['Shell'] } }));
			second.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: { deny: ['Write(**)'] } }));
			first.simulateClose();
			await new Promise(resolve => setTimeout(resolve, 30_001));
			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, { deny: ['Write(**)'] });
			second.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: {} }));
			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {});
		});
	});

	test('reconnecting preserves managed permissions beyond the disconnect grace period', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = connectClient('permissions-reconnect');
			first.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: { ask: ['Shell'] } }));
			first.simulateClose();
			const reconnected = new MockProtocolTransport();
			server.simulateConnection(reconnected);
			reconnected.simulateMessage(request(2, 'reconnect', {
				clientId: 'permissions-reconnect',
				lastSeenServerSeq: stateManager.serverSeq,
				subscriptions: [],
			}));
			await new Promise(resolve => setTimeout(resolve, 30_001));
			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, { ask: ['Shell'] });
			reconnected.simulateMessage(notification('setClientManagedSettingsPermissions', { permissions: {} }));
			assert.deepStrictEqual(managedSettingsService.policy.get().permissions, {});
		});
	});

	test('extension request preserves ProtocolError code and data', async () => {
		// Override authenticate to throw a ProtocolError with data
		const origHandler = agentService.authenticate;
		agentService.authenticate = async () => { throw new ProtocolError(-32007, 'Auth required', { hint: 'sign in' }); };

		const transport = connectClient('client-auth-error');
		transport.sent.length = 0;

		const responsePromise = waitForResponse(transport, 2);
		transport.simulateMessage(request(2, 'authenticate', { resource: 'test', token: 'bad' }));
		const resp = await responsePromise as { error?: { code: number; message: string; data?: unknown } };

		assert.ok(resp?.error);
		assert.strictEqual(resp.error!.code, -32007);
		assert.strictEqual(resp.error!.message, 'Auth required');
		assert.deepStrictEqual(resp.error!.data, { hint: 'sign in' });

		agentService.authenticate = origHandler;
	});

	// ---- Connection count event -----------------------------------------

	test('onDidChangeConnectionCount fires on connect and disconnect', () => {
		const counts: number[] = [];
		disposables.add(handler.onDidChangeConnectionCount(c => counts.push(c)));

		const transport = connectClient('client-count-1');
		connectClient('client-count-2');
		transport.simulateClose();

		assert.deepStrictEqual(counts, [1, 2, 1]);
	});

	test('shares connection count across MessagePort and external listeners', async () => {
		const localDisposables = disposables.add(new DisposableStore());
		const messagePortServer = new MessagePortProtocolServer<string>();
		const socketServer = new MockProtocolServer();
		const combinedServer = localDisposables.add(new CompositeProtocolServer([messagePortServer, socketServer]));
		const combinedHandler = localDisposables.add(new ProtocolServerHandler(
			agentService,
			stateManager,
			combinedServer,
			{ defaultDirectory: URI.file('/home/testuser').toString() },
			localDisposables.add(new AgentHostFileSystemProvider()),
			logService,
			NullTelemetryService,
			managedSettingsService,
			clientConnections,
			localDisposables.add(new MockDevContainerService()),
			NullAgentHostOTelService,
			new TestHandlerChatOwnership(stateManager, agentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
		));
		const counts: number[] = [];
		localDisposables.add(combinedHandler.onDidChangeConnectionCount(count => counts.push(count)));

		await messagePortServer.call<void>('message-port-client', 'connect');
		await messagePortServer.call<void>('message-port-client', 'send', JSON.stringify(request(1, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'message-port-client',
		})));

		const socketTransport = new MockProtocolTransport();
		socketServer.simulateConnection(socketTransport);
		socketTransport.simulateMessage(request(2, 'initialize', {
			protocolVersions: [PROTOCOL_VERSION],
			clientId: 'socket-client',
		}));

		messagePortServer.closeClient('message-port-client');
		socketTransport.simulateClose();

		assert.deepStrictEqual(counts, [1, 2, 1, 0]);
	});

	test('onDidChangeConnectionCount is not decremented by stale reconnect close', () => {
		const counts: number[] = [];
		disposables.add(handler.onDidChangeConnectionCount(c => counts.push(c)));

		// Connect
		const transport1 = connectClient('client-rc');
		assert.deepStrictEqual(counts, [1]);

		// Reconnect with same clientId (new active transport)
		const transport2 = new MockProtocolTransport();
		server.simulateConnection(transport2);
		transport2.simulateMessage(request(1, 'reconnect', {
			clientId: 'client-rc',
			lastSeenServerSeq: 0,
			subscriptions: [],
		}));
		// Count is unchanged because the logical clientId is already connected.
		assert.deepStrictEqual(counts, [1, 1]);

		// Old transport closes - should NOT decrement because the newer
		// transport is still connected.
		transport1.simulateClose();
		assert.deepStrictEqual(counts, [1, 1]);

		// New transport closes - should decrement
		transport2.simulateClose();
		assert.deepStrictEqual(counts, [1, 1, 0]);
	});

	// ---- createSession activeClient -------------------------------------

	suite('createSession activeClient', () => {

		test('forwards activeClient to the agent service', async () => {
			const newSession = URI.parse('copilot:///eager-session').toString();

			const transport = connectClient('client-1');
			transport.sent.length = 0;

			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createSession', {
				session: newSession,
				provider: 'copilot',
				activeClient: {
					clientId: 'client-1',
					tools: [{ name: 't1', description: 'd', inputSchema: { type: 'object' } }],
					customizations: [{ uri: 'file:///plugin-a', displayName: 'A' }],
				},
			}));
			const resp = await responsePromise as { result?: unknown; error?: unknown };

			assert.strictEqual(resp.error, undefined, 'createSession should succeed');
			const config = agentService.createSessionConfigs.at(-1);
			assert.deepStrictEqual({
				clientId: config?.activeClient?.clientId,
				toolName: config?.activeClient?.tools[0]?.name,
				customizationUri: config?.activeClient?.customizations?.[0].uri,
			}, {
				clientId: 'client-1',
				toolName: 't1',
				customizationUri: 'file:///plugin-a',
			});
		});

		test('rejects createSession when activeClient.clientId mismatches', async () => {
			const newSession = URI.parse('copilot:///mismatch-session').toString();

			const transport = connectClient('client-1');
			transport.sent.length = 0;

			const responsePromise = waitForResponse(transport, 2);
			transport.simulateMessage(request(2, 'createSession', {
				session: newSession,
				provider: 'copilot',
				activeClient: {
					clientId: 'other-client',
					tools: [],
				},
			}));
			const resp = await responsePromise as { result?: unknown; error?: { code: number; message: string } };

			assert.ok(resp.error, 'response should be an error');
			assert.strictEqual(resp.result, undefined);
			assert.strictEqual(agentService.createSessionConfigs.length, 0, 'agent service should not have been called');
		});
	});

	suite('MCP server logs channels', () => {
		const records: readonly IOtlpLogRecord[] = [{ timeUnixNano: '1000', severityNumber: 5, severityText: 'debug', body: 'MCP frame' }];
		// Clients normalize the expanded template through `URI`, which must not break the encoded segments.
		const channel = URI.parse(buildMcpServerLogsChannelTemplate(sessionUri, 'plugin/server').replace('{level}', 'DEBUG')).toString();
		const logs = (transport: MockProtocolTransport) => transport.sent.filter(isJsonRpcNotification).filter(message => message.method === 'otlp/exportLogs');

		test('routes stateless logs only to the subscriber without a host OTLP emitter', async () => {
			const a = connectClient('mcp-logs-a');
			const b = connectClient('mcp-logs-b');
			a.simulateMessage(request(2, 'subscribe', { channel }));
			const response = await waitForResponse(a, 2);
			const subscription = agentService.mcpLogSubscriptions[0];
			subscription.onRecords(records);
			assert.deepStrictEqual({
				result: (response as { result: unknown }).result,
				route: { session: subscription.session.toString(), serverName: subscription.serverName, level: subscription.level },
				a: logs(a).map(message => message.method === 'otlp/exportLogs' ? { channel: message.params.channel, records: [...iterateOtlpLogRecords(message.params.payload)] } : undefined),
				b: logs(b),
			}, {
				result: {}, route: { session: sessionUri, serverName: 'plugin/server', level: 'debug' },
				a: [{ channel, records }], b: [],
			});
			a.simulateMessage(notification('unsubscribe', { channel }));
			subscription.onRecords(records);
			assert.deepStrictEqual({ disposed: subscription.disposed, count: logs(a).length }, { disposed: true, count: 1 });
		});

		test('restores initial subscriptions and disposes them on disconnect', () => {
			const transport = connectClient('mcp-logs-initial', [channel]);
			const subscription = agentService.mcpLogSubscriptions[0];
			subscription.onRecords(records);
			transport.simulateClose();
			subscription.onRecords(records);
			assert.deepStrictEqual({ disposed: subscription.disposed, count: logs(transport).length }, { disposed: true, count: 1 });
		});

		test('restores stateless log subscriptions on reconnect', async () => {
			const original = connectClient('mcp-logs-reconnect', [channel]);
			original.simulateClose();
			const transport = new MockProtocolTransport();
			server.simulateConnection(transport);
			transport.simulateMessage(request(2, 'reconnect', { clientId: 'mcp-logs-reconnect', lastSeenServerSeq: -1, subscriptions: [channel] }));
			await waitForResponse(transport, 2);
			agentService.mcpLogSubscriptions[1].onRecords(records);
			assert.deepStrictEqual({ disposed: agentService.mcpLogSubscriptions.map(subscription => subscription.disposed), count: logs(transport).length }, { disposed: [true, false], count: 1 });
		});
	});

	suite('OTLP logs channel', () => {
		// We need a separate handler instance that has an OtlpLogEmitter
		// attached, so spin one up per-test using a private state manager.
		// The outer-suite handler is left alone and continues to test the
		// "no OTLP" code path implicitly.
		let otlpEmitter: OtlpLogEmitter;
		let otlpStateManager: AgentHostStateManager;
		let otlpServer: MockProtocolServer;
		let otlpAgentService: MockAgentService;
		let localDisposables: DisposableStore;

		setup(() => {
			localDisposables = new DisposableStore();
			otlpEmitter = localDisposables.add(new OtlpLogEmitter());
			otlpStateManager = localDisposables.add(new AgentHostStateManager(new NullLogService()));
			otlpServer = localDisposables.add(new MockProtocolServer());
			otlpAgentService = new MockAgentService();
			otlpAgentService.setStateManager(otlpStateManager);
			localDisposables.add(otlpAgentService);
			localDisposables.add(new ProtocolServerHandler(
				otlpAgentService,
				otlpStateManager,
				otlpServer,
				{ defaultDirectory: URI.file('/home/testuser').toString(), otlpLogEmitter: otlpEmitter },
				localDisposables.add(new AgentHostFileSystemProvider()),
				new NullLogService(),
				NullTelemetryService,
				managedSettingsService,
				clientConnections,
				localDisposables.add(new MockDevContainerService()),
				NullAgentHostOTelService,
				new TestHandlerChatOwnership(otlpStateManager, otlpAgentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
		});

		teardown(() => {
			localDisposables.dispose();
		});

		function connectOtlpClient(clientId: string, initialSubscriptions?: readonly string[]): MockProtocolTransport {
			const transport = new MockProtocolTransport();
			otlpServer.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', {
				protocolVersions: [PROTOCOL_VERSION],
				clientId,
				initialSubscriptions,
			}));
			return transport;
		}

		function findOtlpLogs(sent: ProtocolMessage[]): { channel: string; payload: unknown }[] {
			return sent
				.filter(isJsonRpcNotification)
				.filter((m): m is AhpNotification & { method: 'otlp/exportLogs'; params: { channel: string; payload: unknown } } => m.method === 'otlp/exportLogs')
				.map(m => ({ channel: m.params.channel, payload: m.params.payload }));
		}

		test('handshake advertises the logs channel template', () => {
			const transport = connectOtlpClient('client-otlp-1');
			const resp = findResponse(transport.sent, 1) as { result: InitializeResult & { telemetry?: { logs?: string } } };
			assert.deepStrictEqual(resp.result.telemetry, { logs: 'ahp-otlp://logs/{level}' });
		});

		test('subscribe to logs channel returns an empty stateless result and starts forwarding records at-or-above the requested level', async () => {
			const transport = connectOtlpClient('client-otlp-2');
			transport.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/warn' }));
			const resp = await waitForResponse(transport, 2);
			assert.deepStrictEqual((resp as { result: unknown }).result, {});

			otlpEmitter.emit({ timeUnixNano: '1000', severityNumber: 9, severityText: 'info', body: 'info-msg' });
			otlpEmitter.emit({ timeUnixNano: '1001', severityNumber: 13, severityText: 'warn', body: 'warn-msg' });
			otlpEmitter.emit({ timeUnixNano: '1002', severityNumber: 17, severityText: 'error', body: 'error-msg' });

			const logs = findOtlpLogs(transport.sent);
			const bodies = logs.flatMap(({ payload }) => [...iterateOtlpLogRecords(payload)].map(r => r.body));
			assert.deepStrictEqual(bodies, ['warn-msg', 'error-msg']);
			for (const { channel } of logs) {
				assert.strictEqual(channel, 'ahp-otlp://logs/warn');
			}
		});

		test('unsubscribe stops forwarding without affecting other subscribers', async () => {
			const a = connectOtlpClient('client-otlp-a');
			const b = connectOtlpClient('client-otlp-b');

			const aSubscribed = waitForResponse(a, 2);
			const bSubscribed = waitForResponse(b, 2);
			a.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/trace' }));
			b.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/trace' }));
			await aSubscribed;
			await bSubscribed;

			otlpEmitter.emit({ timeUnixNano: '1', severityNumber: 9, severityText: 'info', body: 'first' });

			a.simulateMessage(notification('unsubscribe', { channel: 'ahp-otlp://logs/trace' }));
			otlpEmitter.emit({ timeUnixNano: '2', severityNumber: 9, severityText: 'info', body: 'second' });

			const aBodies = findOtlpLogs(a.sent).flatMap(({ payload }) => [...iterateOtlpLogRecords(payload)].map(r => r.body));
			const bBodies = findOtlpLogs(b.sent).flatMap(({ payload }) => [...iterateOtlpLogRecords(payload)].map(r => r.body));
			assert.deepStrictEqual({ a: aBodies, b: bBodies }, { a: ['first'], b: ['first', 'second'] });
		});

		test('multiple subscriptions to different levels each receive their own band', async () => {
			const transport = connectOtlpClient('client-otlp-multi');
			const subscribed2 = waitForResponse(transport, 2);
			const subscribed3 = waitForResponse(transport, 3);
			transport.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/info' }));
			transport.simulateMessage(request(3, 'subscribe', { channel: 'ahp-otlp://logs/error' }));
			await subscribed2;
			await subscribed3;

			otlpEmitter.emit({ timeUnixNano: '1', severityNumber: 9, severityText: 'info', body: 'info-only' });
			otlpEmitter.emit({ timeUnixNano: '2', severityNumber: 17, severityText: 'error', body: 'both' });

			const byChannel = new Map<string, string[]>();
			for (const { channel, payload } of findOtlpLogs(transport.sent)) {
				const bodies = [...iterateOtlpLogRecords(payload)].map(r => r.body);
				byChannel.set(channel, [...(byChannel.get(channel) ?? []), ...bodies]);
			}
			assert.deepStrictEqual(Object.fromEntries(byChannel), {
				'ahp-otlp://logs/info': ['info-only', 'both'],
				'ahp-otlp://logs/error': ['both'],
			});
		});

		test('client disconnect drops its OTLP subscriptions', async () => {
			const transport = connectOtlpClient('client-otlp-disconnect');
			transport.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/trace' }));
			await waitForResponse(transport, 2);

			transport.simulateClose();
			otlpEmitter.emit({ timeUnixNano: '1', severityNumber: 9, severityText: 'info', body: 'after-close' });

			// After close, no further notifications should land on the
			// disconnected transport. (Sanity: the only message we expect
			// was the subscribe response we already consumed.)
			const logs = findOtlpLogs(transport.sent);
			assert.deepStrictEqual(logs, []);
		});

		test('unrecognised ahp-otlp URIs do not crash subscribe', async () => {
			const transport = connectOtlpClient('client-otlp-bad');
			transport.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/verbose' }));
			const resp = await waitForResponse(transport, 2);
			assert.deepStrictEqual((resp as { result: unknown }).result, {}, 'unknown level should be acknowledged as stateless');

			otlpEmitter.emit({ timeUnixNano: '1', severityNumber: 9, severityText: 'info', body: 'whatever' });
			assert.deepStrictEqual(findOtlpLogs(transport.sent), [], 'no records should leak to an invalid level');
		});

		test('URI variants that parse to the same level collapse to one canonical subscription', async () => {
			const transport = connectOtlpClient('client-otlp-canonical');
			const r2 = waitForResponse(transport, 2);
			const r3 = waitForResponse(transport, 3);
			const r4 = waitForResponse(transport, 4);
			transport.simulateMessage(request(2, 'subscribe', { channel: 'ahp-otlp://logs/info' }));
			transport.simulateMessage(request(3, 'subscribe', { channel: 'ahp-otlp://logs/info?dup=1' }));
			transport.simulateMessage(request(4, 'subscribe', { channel: 'ahp-otlp://logs/info#frag' }));
			await r2; await r3; await r4;

			otlpEmitter.emit({ timeUnixNano: '1', severityNumber: 9, severityText: 'info', body: 'once' });

			const logs = findOtlpLogs(transport.sent);
			assert.strictEqual(logs.length, 1, 'one record should produce exactly one notification');
			assert.strictEqual(logs[0].channel, 'ahp-otlp://logs/info', 'channel should be canonicalised');

			// Unsubscribe should remove the canonical entry regardless of
			// which URI variant the client uses to unsubscribe.
			transport.simulateMessage(notification('unsubscribe', { channel: 'ahp-otlp://logs/info?dup=1' }));
			otlpEmitter.emit({ timeUnixNano: '2', severityNumber: 9, severityText: 'info', body: 'after-unsub' });

			assert.strictEqual(findOtlpLogs(transport.sent).length, 1, 'no further notifications after unsubscribe');
		});
	});

	suite('download progress channel', () => {
		// Progress is emitted on the state manager (so it reaches both local
		// IPC and remote WebSocket renderers through the same path as session
		// notifications). This suite verifies the handler forwards each frame to
		// connected clients as a `progress` notification on the root channel.
		// Spun up per-test with a private state manager so the outer suite is
		// unaffected.
		let dlStateManager: AgentHostStateManager;
		let dlServer: MockProtocolServer;
		let dlAgentService: MockAgentService;
		let localDisposables: DisposableStore;

		setup(() => {
			localDisposables = new DisposableStore();
			dlStateManager = localDisposables.add(new AgentHostStateManager(new NullLogService()));
			dlServer = localDisposables.add(new MockProtocolServer());
			dlAgentService = new MockAgentService();
			dlAgentService.setStateManager(dlStateManager);
			localDisposables.add(dlAgentService);
			localDisposables.add(new ProtocolServerHandler(
				dlAgentService,
				dlStateManager,
				dlServer,
				{ defaultDirectory: URI.file('/home/testuser').toString() },
				localDisposables.add(new AgentHostFileSystemProvider()),
				new NullLogService(),
				NullTelemetryService,
				managedSettingsService,
				clientConnections,
				localDisposables.add(new MockDevContainerService()),
				NullAgentHostOTelService,
				new TestHandlerChatOwnership(dlStateManager, dlAgentService.chatOwners), proxyResolver, NullAgentHostClientForwardingService,
			));
		});

		teardown(() => {
			localDisposables.dispose();
		});

		function connectDownloadClient(clientId: string): MockProtocolTransport {
			const transport = new MockProtocolTransport();
			dlServer.simulateConnection(transport);
			transport.simulateMessage(request(1, 'initialize', {
				protocolVersions: [PROTOCOL_VERSION],
				clientId,
			}));
			return transport;
		}

		function findProgress(sent: ProtocolMessage[]): ProgressParams[] {
			return sent
				.filter(isJsonRpcNotification)
				.filter((m): m is AhpNotification & { method: 'root/progress'; params: ProgressParams } => m.method === 'root/progress')
				.map(m => m.params);
		}

		test('forwards each progress frame to connected clients on the root channel', () => {
			const transport = connectDownloadClient('client-dl-1');

			dlStateManager.emitProgress({ progressToken: 't1', progress: 0, total: 1000, message: 'Claude' });
			dlStateManager.emitProgress({ progressToken: 't1', progress: 500, total: 1000, message: 'Claude' });
			dlStateManager.emitProgress({ progressToken: 't1', progress: 1000, total: 1000, message: 'Claude' });

			const frames = findProgress(transport.sent);
			assert.deepStrictEqual(frames.map(f => f.progress), [0, 500, 1000]);
			assert.ok(frames.every(f => f.progressToken === 't1' && f.message === 'Claude' && f.total === 1000));
			assert.ok(frames.every(f => (f as ProgressParams & { channel: string }).channel === 'ahp-root://'), 'frames are broadcast on the root channel');
		});
	});

	suite('resource watches', () => {

		test('subscribe to a resource-watch channel returns the descriptor + bumps refcount; envelopes are routed', async () => {
			// Pre-populate the mock so `onResourceWatchSubscribed` returns
			// a descriptor — this is the role the production `AgentService`
			// plays after it parses the channel URI.
			const watchChannel = 'ahp-resource-watch:/mock-watch';
			const descriptor = { root: 'file:///workspace', recursive: false };
			agentService.liveWatchDescriptors.set(watchChannel, descriptor);

			const transport = connectClient('client-watch');
			transport.sent.length = 0;

			const subPromise = waitForResponse(transport, 101);
			transport.simulateMessage(request(101, 'subscribe', { channel: watchChannel }));
			const resp = await subPromise;
			const result = (resp as { result: { snapshot: IStateSnapshot } }).result;
			assert.strictEqual(result.snapshot.resource, watchChannel);
			assert.deepStrictEqual(result.snapshot.state, descriptor);
			assert.deepStrictEqual(agentService.watchSubscribeCalls, [watchChannel]);

			transport.sent.length = 0;
			stateManager.dispatchServerAction(watchChannel, {
				type: ActionType.ResourceWatchChanged,
				changes: { items: [{ uri: 'file:///workspace/a.txt', type: 'updated' as never }] },
			} as unknown as Parameters<typeof stateManager.dispatchServerAction>[1]);

			const actionMsgs = findNotifications(transport.sent, 'action');
			assert.strictEqual(actionMsgs.length, 1, 'subscriber should receive the change envelope');
			const env = actionMsgs[0].params as unknown as { channel: string; action: { type: string } };
			assert.strictEqual(env.channel, watchChannel);
			assert.strictEqual(env.action.type, ActionType.ResourceWatchChanged);

			// Explicit unsubscribe drops the refcount through the agent service.
			transport.simulateMessage(notification('unsubscribe', { channel: watchChannel }));
			assert.deepStrictEqual(agentService.watchUnsubscribeCalls, [watchChannel]);
		});

		test('subscribe to an unknown resource-watch channel surfaces a JSON-RPC error', async () => {
			const transport = connectClient('client-watch-bad');
			transport.sent.length = 0;
			const respPromise = waitForResponse(transport, 102);
			transport.simulateMessage(request(102, 'subscribe', { channel: 'ahp-resource-watch:/bogus' }));
			const resp = await respPromise;
			const error = (resp as unknown as { error?: { code: number } }).error;
			assert.ok(error, `expected an error response, got ${JSON.stringify(resp)}`);
		});

		test('client disconnect releases the watch refcount', async () => {
			const watchChannel = 'ahp-resource-watch:/mock-watch-disconnect';
			agentService.liveWatchDescriptors.set(watchChannel, { root: 'file:///root', recursive: false });

			const transport = connectClient('client-watch-2');
			const subPromise = waitForResponse(transport, 200);
			transport.simulateMessage(request(200, 'subscribe', { channel: watchChannel }));
			await subPromise;
			assert.deepStrictEqual(agentService.watchSubscribeCalls, [watchChannel]);

			transport.simulateClose();
			assert.deepStrictEqual(agentService.watchUnsubscribeCalls, [watchChannel]);
		});

		test('overlapping transports release each resource-watch subscription', async () => {
			const watchChannel = 'ahp-resource-watch:/mock-watch-overlap';
			agentService.liveWatchDescriptors.set(watchChannel, { root: 'file:///root', recursive: false });

			const transport1 = connectClient('client-watch-overlap');
			const subPromise1 = waitForResponse(transport1, 200);
			transport1.simulateMessage(request(200, 'subscribe', { channel: watchChannel }));
			await subPromise1;

			const transport2 = connectClient('client-watch-overlap');
			const subPromise2 = waitForResponse(transport2, 201);
			transport2.simulateMessage(request(201, 'subscribe', { channel: watchChannel }));
			await subPromise2;

			transport2.simulateClose();
			transport1.simulateClose();

			assert.deepStrictEqual({
				subscribes: agentService.watchSubscribeCalls,
				unsubscribes: agentService.watchUnsubscribeCalls,
			}, {
				subscribes: [watchChannel, watchChannel],
				unsubscribes: [watchChannel, watchChannel],
			});
		});
	});
});
