/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout, timeout } from '../../../base/common/async.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from '../common/agentDecisions.js';
import { Emitter, Event, Relay } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, IReference, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { autorun, constObservable, derived, IObservable, ISettableObservable, observableValue, observableFromEvent, runOnChange } from '../../../base/common/observable.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { mark } from '../../../base/common/performance.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { assertType } from '../../../base/common/types.js';
import { Schemas } from '../../../base/common/network.js';
import { URI } from '../../../base/common/uri.js';
import { ArtifactIntegrationRequest, ArtifactIntegrationUpdate, IArtifactIntegrationTransport } from '../../artifactIntegrations/common/artifactIntegrationProtocol.js';
import type { ArtifactIntegrationDescriptor } from '../../artifactIntegrations/common/artifactIntegration.js';
import { ArtifactChatAction } from '../common/artifactIntegrationChat.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { getDelayedChannel, IChannelClient, IChannelServer, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Client as MessagePortClient } from '../../../base/parts/ipc/common/ipc.mp.js';
import { acquirePort, MessagePortAcquisitionError } from '../../../base/parts/ipc/electron-browser/ipc.mp.js';
import { ipcRenderer } from '../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentService } from '../../environment/common/environment.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { INotificationService } from '../../notification/common/notification.js';
import { IWorkspaceContextService } from '../../workspace/common/workspace.js';
import type { IMcpServerConfiguration } from '../../mcp/common/mcpPlatformTypes.js';
import { AgentHostIpcChannelTransport } from '../browser/agentHostIpcChannelTransport.js';
import { AgentHostClientState, AgentHostProtocolClient } from '../browser/agentHostProtocolClient.js';
import { AhpJsonlLogger } from '../common/ahpJsonlLogger.js';
import { AGENT_HOST_CLIENT_COMMANDS_CHANNEL, AgentHostClientCommandsChannel } from '../common/agentHostClientCommandsChannel.js';
import { AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, AgentHostClientByokLmChannel, NullAgentHostClientByokLmChannel } from '../common/agentHostClientByokLmChannel.js';
import { AgentHostClientType, getAgentHostClientType } from '../common/agentHostClientInfo.js';
import { IAgentHostEnablementService } from '../common/agentHostEnablementService.js';
import { newAgentHostSessionUri } from '../common/agentHostSessionIdentity.js';
import { AGENT_HOST_CLIENT_PROXY_CHANNEL, AgentHostClientProxyChannel } from '../common/agentHostClientProxyChannel.js';
import { LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../common/agentHostResourceService.js';
import { identityAgentHostResourceUriMapper } from '../common/agentHostUri.js';
import { supportsAgentHostPluginManagement, supportsAgentHostCatalogManagement } from '../common/meta/agentHostCustomizationManagementMeta.js';
import type { OtlpExportLogsParams } from '../common/state/protocol/channels-otlp/notifications.js';
import { AgentHostStartupTelemetry } from '../common/agentHostStartupTelemetry.js';
import { getConnectionDiagnosticError, reviveConnectionDiagnosticError } from '../common/connectionDiagnostics.js';
import type { IAgentHostMcpAuthenticationRequest } from '../common/agentHostExtensionProtocol.js';
import type { IAgentHostDevTunnelStatus } from '../common/meta/agentHostDevTunnelMeta.js';
import type { IAgentHostSavedChat, IAgentHostSavedChatContinuation, IAgentHostSavedChatContinuationResult } from '../common/agentHostSavedChat.js';
import type { AgentCanvasOpenAnswer, AgentCanvasOpenResult, AgentProvider, AgentSandboxCertificateOperation, IAgentCustomizationInstallationApplyRequest, IAgentCustomizationInstallationPreparation, IAgentSandboxRequirementsReport, IAgentSandboxRequirementsVerification } from '../common/agent.js';
import { AgentHostClientConnectionKind } from '../common/agentHostTelemetry.js';
import type { IAgentHostFirstResponseDiagnostic } from '../common/otel/agentHostTiming.js';
import type { IChatUserInteractionTiming } from '../../otel/common/chatUserInteraction.js';
import {
	AgentHostAhpJsonlLoggingSettingId,
	type AgentHostDebugLogsArtifactKind,
	AgentHostGetMissionControlEnvironmentIdIpcChannel,
	AgentHostIpcChannels,
	AgentHostOTelPolicyIpcChannel,
	AgentHostRestartIpcChannel,
	AgentHostWillRestartIpcChannel,
	AgentHostWithdrawMissionControlIpcChannel,
	type AgentCanvasDefinitionSnapshot,
	type IAgentCanvasCloseRequest,
	type IAgentCanvasOpenRequest,
	IAgentCreateChatRequestOptions,
	IAgentCreateChatWorkspace,
	IAgentCreateSessionConfig,
	IAgentCustomizationInstallation,
	IAgentCustomizationInstallationApplyResult,
	IAgentCustomizationInstallationRequest,
	IAgentCustomizationMarketplaceSearchRequest,
	IAgentCustomizationMarketplaceSearchResult,
	type IAgentExtensionInventory,
	IAgentHostInspectInfo,
	type IAgentHostDebugLogsArtifact,
	type AgentHostDevTunnelResponse,
	AgentHostDevTunnelError,
	type IAgentHostDevTunnelRequest,
	type IAgentHostDevTunnelSharingHandler,
	IAgentHostManagementService,
	IAgentHostManagedSettingsDiagnostics,
	IAgentHostNetworkDiagnosticsInfo,
	IAgentHostNetworkFetchResult,
	type IAgentHostProviderSessionActivity,
	IAgentHostService,
	IAgentHostSocketInfo,
	type IAgentHostOTelSettings,
	type IAgentHostOTelPolicyReadiness,
	IAgentPluginInstallRequest,
	IAgentManagedPluginRetryEntry,
	IAgentPluginUninstallRequest,
	type IMissionControlOptions,
	type IMissionControlCredentialSealingRequest,
	IAgentResolveSessionConfigParams,
	IAgentSessionConfigCompletionsParams,
	IAgentSessionMetadata,
	AuthenticateParams,
	AuthenticateResult,
	IMcpNotification,
	readAgentHostOTelPolicySettings,
	type IAgentHostDebugLogsChunk,
	type IAgentImportSessionOptions,
	type IAgentModelResponseParams,
} from '../common/agentService.js';
import type { AgentChatMoveDestination } from '../common/agentHostChatMove.js';
import type { IRemoteWatchHandle } from '../common/agentHostFileSystemProvider.js';
import type { IActiveSubscriptionInfo, IAgentSubscription } from '../common/state/agentSubscription.js';
import type { CompletionsParams, CompletionsResult, ContentEncoding, CreateTerminalParams, ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../common/state/protocol/commands.js';
import type { Implementation, InitializeResult } from '../common/state/protocol/common/commands.js';
import { NonReconnectableTransportError } from '../common/state/sessionTransport.js';
import type { IRemoteAgentHostReconnectPolicy } from '../common/reconnectPolicy.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../common/state/protocol/channels-changeset/commands.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from '../common/state/protocol/channels-automation/commands.js';
import type { CreateSearchParams, CreateSearchResult } from '../common/state/protocol/channels-search/commands.js';
import type { CreateResourceWatchParams, CreateResourceWatchResult, ResourceCopyParams, ResourceCopyResult, ResourceDeleteParams, ResourceDeleteResult, ResourceListResult, ResourceMkdirParams, ResourceMkdirResult, ResourceMoveParams, ResourceMoveResult, ResourceReadResult, ResourceResolveParams, ResourceResolveResult, ResourceWriteParams, ResourceWriteResult } from '../common/state/sessionProtocol.js';
import type { ActionEnvelope, ChatAction, ClientAnnotationsAction, ClientAutomationAction, ClientAutomationRunAction, ClientChangesetAction, ClientModelSourceAction, INotification, IRootConfigChangedAction, SessionAction, TerminalAction } from '../common/state/sessionActions.js';
import { readSessionMultiRootMetadata, type ComponentToState, type ModelResponseState, type RootState, type StateComponents } from '../common/state/sessionState.js';

const LOG_PREFIX = '[AgentHost:renderer]';

/**
 * Until a slowly starting host registers its protocol channel, each attempt fails after the
 * host's one-second unknown-channel timeout. Retrying a local utility process is cheap, so retry
 * every second rather than backing off to 30 seconds, which would leave the window disconnected
 * long after the host is ready. A failed attempt takes about two seconds, so 75 attempts keep
 * roughly the default policy's two-and-a-half-minute budget before reporting a failed start.
 */
const LOCAL_RECONNECT_POLICY: IRemoteAgentHostReconnectPolicy = {
	autoRestore: true,
	initialDelayMs: 1000,
	maxDelayMs: 1000,
	maxAttempts: 75,
};

/**
 * How long a window that doesn't ask its user to sign in to Dev Tunnels waits before it claims a request to ask, so
 * that a window that already asks claims it, and the user isn't asked in two windows. The agent host gives windows
 * ten seconds to claim a request.
 */
const DEV_TUNNEL_SIGN_IN_CLAIM_DELAY = 1000;

function notifyOnFatalAgentHostStartError(notificationService: INotificationService): void {
	notificationService.error(localize(
		'agentHost.startFailed',
		"The Agent Host failed to start. Restart the application to try again. See the logs for details."
	));
}

/**
 * Keeps management-channel calls on the same MessagePort generation as the
 * connected AHP transport.
 */
export class LocalAgentHostManagementConnection extends Disposable {

	private _generation = this._createGeneration();
	private _pending: { readonly generation: DeferredPromise<IChannelClient>; readonly client: IChannelClient } | undefined;

	constructor() {
		super();
		this._register(toDisposable(() => this.closed('Local agent host service was disposed.')));
	}

	client(): Promise<IChannelClient> {
		return this._generation.p;
	}

	acquire<T extends IChannelClient>(client: Promise<T>): Promise<T> {
		const generation = this._generation;
		return client.then(value => {
			if (this._generation === generation) {
				this._pending = { generation, client: value };
			}
			return value;
		});
	}

	connected(): void {
		const pending = this._pending;
		this._pending = undefined;
		if (pending?.generation === this._generation) {
			void this._generation.complete(pending.client);
		}
	}

	reconnecting(): void {
		this._pending = undefined;
		const previous = this._generation;
		this._generation = this._createGeneration();
		void previous.error(new Error('Local agent host connection is reconnecting.'));
	}

	closed(message = 'Local agent host connection closed.'): void {
		this._pending = undefined;
		if (this._generation.isSettled) {
			this._generation = this._createGeneration();
		}
		void this._generation.error(new Error(message));
	}

	private _createGeneration(): DeferredPromise<IChannelClient> {
		const generation = new DeferredPromise<IChannelClient>();
		generation.p.then(undefined, () => { });
		return generation;
	}
}

/**
 * Renderer-side implementation of {@link IAgentHostService} for the local
 * agent host. State and request traffic use AHP over the Protocol channel;
 * management remains on the narrow Management IPC channel.
 */
export class LocalAgentHostServiceClient extends Disposable implements IAgentHostService {
	declare readonly _serviceBrand: undefined;

	readonly clientId = generateUuid();
	readonly clientConnectionKind = AgentHostClientConnectionKind.Local;
	readonly supportsConversationImport = true;
	get resourceUris() { return this._protocolClient?.resourceUris ?? identityAgentHostResourceUriMapper; }

	private readonly _clientStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly _managementConnection = this._register(new LocalAgentHostManagementConnection());
	private readonly _ahpLogger: AhpJsonlLogger | undefined;
	private _protocolClient: AgentHostProtocolClient | undefined;
	private _mcpAuthenticationHandler: ((request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>) | undefined;
	private readonly _recentFoldersProviders = new Set<() => readonly URI[]>();
	private readonly _devTunnelSharingHandler = observableValue<IAgentHostDevTunnelSharingHandler | undefined>(this, undefined);
	private _devTunnelSharingStatus: IAgentHostDevTunnelStatus | undefined;
	private _connectStarted = false;
	private _didAcquireInitialMessagePort = false;
	private _didConnectInitially = false;
	private _didStartInitialSessionList = false;
	private _didCompleteInitialSessionList = false;
	private _lastForwardedOTelPolicy: IAgentHostOTelSettings | undefined;
	private _lastForwardedOTelPolicyReady: boolean | undefined;
	private _startupTelemetry: AgentHostStartupTelemetry | undefined;

	private readonly _onAgentHostExit = this._register(new Emitter<number>());
	readonly onAgentHostExit = this._onAgentHostExit.event;
	private readonly _onAgentHostStart = this._register(new Emitter<void>());
	readonly onAgentHostStart = this._onAgentHostStart.event;

	/** Keeps early subscribers connected to the lazily created protocol client. */
	readonly connectionAvailable = observableFromEvent(this, Event.any(this.onAgentHostStart, this.onAgentHostExit),
		() => this._protocolClient?.connectionAvailable.get() ?? false);

	// Consumers can subscribe before prewarming creates the protocol client.
	private readonly _onDidAction = this._register(new Relay<ActionEnvelope>());
	readonly onDidAction = this._onDidAction.event;
	private readonly _onDidNotification = this._register(new Relay<INotification>());
	readonly onDidNotification = this._onDidNotification.event;
	private readonly _onMcpNotification = this._register(new Relay<IMcpNotification>());
	readonly onMcpNotification = this._onMcpNotification.event;
	private readonly _onDidReceiveOtlpLogs = this._register(new Relay<OtlpExportLogsParams>());
	readonly onDidReceiveOtlpLogs = this._onDidReceiveOtlpLogs.event;
	private readonly _artifactIntegrationUpdates = this._register(new Relay<ArtifactIntegrationUpdate>());
	private readonly _artifactIntegrationReset = this._register(new Relay<void>());
	readonly artifactIntegrationTransport = {
		onDidUpdate: this._artifactIntegrationUpdates.event,
		onDidReset: this._artifactIntegrationReset.event,
		available: this.connectionAvailable,
		request: (request: ArtifactIntegrationRequest) => this._requireClient().artifactIntegrationTransport.request(request),
	};

	private readonly _authenticationPending: ISettableObservable<boolean> = observableValue('authenticationPending', true);
	readonly authenticationPending: IObservable<boolean> = this._authenticationPending;
	private _connectionGeneration = 0;
	/** Increments with each established connection; `undefined` while not connected. */
	private readonly _connection = observableValue<number | undefined>(this, undefined);
	/** Follows the count over the management channel of the current connection while observed. */
	private readonly _remoteDeviceCountWatch = derived(this, reader => {
		if (this._connection.read(reader) === undefined) {
			return undefined;
		}
		const watch = reader.store.add(new DisposableStore());
		const count = observableValue<number>(this, 0);
		const management = this._getManagementService();
		// Listening first lets the initial count be followed by every later change.
		watch.add(management.onDidChangeRemoteDeviceCount(value => count.set(value, undefined)));
		management.getRemoteDeviceCount().then(value => {
			if (!watch.isDisposed) {
				count.set(value, undefined);
			}
		}, error => {
			if (!watch.isDisposed) {
				this._logService.warn(`${LOG_PREFIX} Failed to read the number of connected devices`, error);
			}
		});
		return count;
	});
	readonly remoteDeviceCount: IObservable<number> = derived(this, reader => this._remoteDeviceCountWatch.read(reader)?.read(reader) ?? 0);
	private _authenticationSettled = false;
	private readonly _noopRootState: IAgentSubscription<RootState> = {
		value: undefined,
		verifiedValue: undefined,
		onDidChange: Event.None,
		onWillApplyAction: Event.None,
		onDidApplyAction: Event.None,
	};

	constructor(
		private readonly _clientInfo: Implementation,
		private readonly _otelPolicyReadiness: IAgentHostOTelPolicyReadiness,
		private readonly _ipcRenderer: typeof ipcRenderer = ipcRenderer,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostEnablementService private readonly _enablementService: IAgentHostEnablementService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();
		this._ahpLogger = this._configurationService.getValue<boolean>(AgentHostAhpJsonlLoggingSettingId)
			? this._register(this._instantiationService.createInstance(AhpJsonlLogger, {
				logsHome: environmentService.logsHome,
				logId: this.clientId,
				connectionId: this.clientId,
				transport: 'local',
			}))
			: undefined;

		this._register(runOnChange(this._enablementService.enabled, enabled => {
			if (enabled) {
				this._protocolClient?.reconnectFromClosed();
			} else {
				this._protocolClient?.disconnect();
			}
		}));

		// The main process tears the agent host down before restarting it; drop the
		// current transport eagerly so the protocol client reconnects instead of
		// treating the port going away as an unexpected failure.
		const onWillRestart = () => {
			if (!this._enablementService.enabled.get()) {
				return;
			}
			if (!this._protocolClient?.reconnectFromClosed()) {
				this._protocolClient?.notifyTransportClosed();
			}
		};
		this._ipcRenderer.on(AgentHostWillRestartIpcChannel, onWillRestart);
		this._register(toDisposable(() => this._ipcRenderer.removeListener(AgentHostWillRestartIpcChannel, onWillRestart)));
		this._register(this._configurationService.onDidChangeConfiguration(() => this._forwardOTelPolicy()));
		this._register(this._otelPolicyReadiness.onDidChange(() => this._forwardOTelPolicy()));
		this._register(autorun(reader => {
			// Only the window contribution that shares this computer's Dev Tunnel reports it, so other windows leave management alone.
			const handler = this._devTunnelSharingHandler.read(reader);
			if (!handler || this._connection.read(reader) === undefined) {
				return;
			}
			const management = this._getManagementService();
			// A restarted agent host has to learn the status again.
			if (this._devTunnelSharingStatus) {
				management.setDevTunnelStatus(this._devTunnelSharingStatus).catch(error => this._logService.warn(`${LOG_PREFIX} Failed to report the Dev Tunnel status`, error));
			}
			reader.store.add(management.onDidRequestDevTunnel(request => void this._handleDevTunnelRequest(management, handler, request)));
		}));
	}

	/** Handles the request if this window claims it first, as each window receives it. */
	private async _handleDevTunnelRequest(management: IAgentHostManagementService, handler: IAgentHostDevTunnelSharingHandler, request: IAgentHostDevTunnelRequest): Promise<void> {
		try {
			if (request.action === 'signIn' && !handler.isRequestingSignIn()) {
				await timeout(DEV_TUNNEL_SIGN_IN_CLAIM_DELAY);
				if (this._devTunnelSharingHandler.get() !== handler) {
					return;
				}
			}
			if (!await management.claimDevTunnelRequest(request.id)) {
				return;
			}
			let response: AgentHostDevTunnelResponse;
			try {
				if (request.action === 'stop') {
					await handler.stop();
					response = {};
				} else {
					if (!request.accountId) {
						throw new Error('The GitHub environment has no account.');
					}
					if (request.action === 'share') {
						response = { tunnel: await handler.share(request.accountId) };
					} else {
						await handler.requestSignIn(request.accountId);
						response = {};
					}
				}
			} catch (error) {
				response = { error: toErrorMessage(error), ...(error instanceof AgentHostDevTunnelError ? { reason: error.reason } : {}) };
			}
			await management.completeDevTunnelRequest(request.id, response);
		} catch (error) {
			this._logService.error(`${LOG_PREFIX} Failed to handle a Dev Tunnel request`, error);
		}
	}

	startAgentHost(): void {
		if (!this._enablementService.enabled.get()) {
			this._logService.debug(`${LOG_PREFIX} Not starting the agent host because it is disabled.`);
			return;
		}

		if (!this._protocolClient) {
			mark('code/agentHost/willStart');
			this._startupTelemetry = this._register(this._instantiationService.createInstance(
				AgentHostStartupTelemetry,
				getAgentHostClientType(this._clientInfo),
				this.clientConnectionKind,
				() => StopWatch.create(true),
				(callback, timeoutMs) => disposableTimeout(callback, timeoutMs),
			));
			this._protocolClient = this._register(this._instantiationService.createInstance(
				AgentHostProtocolClient,
				LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				() => this._createTransport(),
				{ clientId: this.clientId, clientInfo: this._clientInfo, reconnectPolicy: LOCAL_RECONNECT_POLICY },
			));
			this._register(this._protocolClient.registerMcpAuthenticationHandler(async request => this._mcpAuthenticationHandler?.(request) ?? false));
			this._register(this._protocolClient.registerRecentFoldersProvider(() => [...this._recentFoldersProviders].flatMap(provider => provider())));
			this._onDidAction.input = this._protocolClient.onDidAction;
			this._onDidNotification.input = this._protocolClient.onDidNotification;
			this._onMcpNotification.input = this._protocolClient.onMcpNotification;
			this._onDidReceiveOtlpLogs.input = this._protocolClient.onDidReceiveOtlpLogs;
			this._artifactIntegrationUpdates.input = this._protocolClient.artifactIntegrationTransport.onDidUpdate;
			this._artifactIntegrationReset.input = this._protocolClient.artifactIntegrationTransport.onDidReset;
			this._register(this._protocolClient.onDidChangeConnectionState(state => this._handleConnectionState(state)));
			this._register(this._protocolClient.onDidFatalClose(() => {
				if (!this._didConnectInitially) {
					notifyOnFatalAgentHostStartError(this._notificationService);
				}
			}));
		}

		void this._connect().catch(error => {
			this._logService.error(`${LOG_PREFIX} Protocol connection failed`, error);
		});
	}

	private async _connect(): Promise<void> {
		if (this._connectStarted) {
			return;
		}
		this._connectStarted = true;
		await this._requireClient().connect();
	}

	private _createTransport(): AgentHostIpcChannelTransport {
		const clientPromise = this._acquireClient();
		return new AgentHostIpcChannelTransport(
			getDelayedChannel(clientPromise.then(client => client.getChannel(AgentHostIpcChannels.Protocol))),
			this._ahpLogger,
			this.clientConnectionKind,
		);
	}

	private _acquireClient(): Promise<MessagePortClient> {
		return this._managementConnection.acquire(this._doAcquireClient());
	}

	private async _doAcquireClient(): Promise<MessagePortClient> {
		this._throwIfDisabled();
		const store = this._clientStore.value = new DisposableStore();
		this._logService.info(`${LOG_PREFIX} Acquiring MessagePort to agent host...`);
		this._forwardOTelPolicy();
		let port: MessagePort;
		try {
			port = await acquirePort('vscode:createAgentHostMessageChannel', 'vscode:createAgentHostMessageChannelResult');
		} catch (error) {
			if (error instanceof MessagePortAcquisitionError && error.fatal) {
				throw new NonReconnectableTransportError(error.message);
			}
			throw error;
		}
		if (store.isDisposed || !this._enablementService.enabled.get()) {
			port.close();
			this._throwIfDisabled();
			throw new Error('Local agent host connection was closed during startup.');
		}
		if (!this._didAcquireInitialMessagePort) {
			this._didAcquireInitialMessagePort = true;
			this._startupTelemetry?.messagePortAcquired();
			mark('code/agentHost/didAcquireMessagePort');
		}
		this._logService.info(`${LOG_PREFIX} MessagePort acquired, creating client...`);

		try {
			const client = store.add(new MessagePortClient(port, this.clientId));
			registerAgentHostClientChannels(
				client,
				this._instantiationService,
				this._logService,
			);
			return client;
		} catch (error) {
			store.dispose();
			throw error;
		}
	}

	private _forwardOTelPolicy(): void {
		const policy = readAgentHostOTelPolicySettings(this._configurationService);
		const ready = this._otelPolicyReadiness.isReady();
		if (equals(this._lastForwardedOTelPolicy, policy) && this._lastForwardedOTelPolicyReady === ready) {
			return;
		}
		this._lastForwardedOTelPolicy = policy;
		this._lastForwardedOTelPolicyReady = ready;
		this._ipcRenderer.send(AgentHostOTelPolicyIpcChannel, policy, ready);
	}

	private _handleConnectionState(state: AgentHostClientState): void {
		if (this._store.isDisposed) {
			return;
		}
		if (state === AgentHostClientState.Connected) {
			this._managementConnection.connected();
			this._connection.set(++this._connectionGeneration, undefined);
			this._startupTelemetry?.protocolConnected();
			if (!this._didConnectInitially) {
				this._didConnectInitially = true;
				mark('code/agentHost/didConnect');
			}
			this._logService.info(`${LOG_PREFIX} Protocol connection established; clientId=${this._requireClient().clientId}`);
			this._onAgentHostStart.fire();
		} else if (state === AgentHostClientState.Reconnecting || state === AgentHostClientState.Incompatible || state === AgentHostClientState.Closed) {
			this._clientStore.clear();
			this._connection.set(undefined, undefined);
			if (state === AgentHostClientState.Reconnecting) {
				this._managementConnection.reconnecting();
			} else {
				if (this._enablementService.enabled.get()) {
					this._startupTelemetry?.connectionFailed();
				}
				this._managementConnection.closed(state === AgentHostClientState.Incompatible
					? 'Local agent host protocol is incompatible.'
					: 'Local agent host connection closed.');
			}
			this._onAgentHostExit.fire(0);
		}
	}

	private _requireClient(): AgentHostProtocolClient {
		if (!this._protocolClient) {
			throw new Error('Local agent host is not connected.');
		}
		return this._protocolClient;
	}

	openTcpConnection(target: { host: string; port: number }) {
		return this._requireClient().openTcpConnection(target);
	}

	createModelResponse(params: IAgentModelResponseParams, token: CancellationToken, onDidChange?: (state: ModelResponseState) => void): Promise<ModelResponseState> {
		return this._requireClient().createModelResponse(params, token, onDidChange);
	}

	setAuthenticationPending(pending: boolean): void {
		if (this._authenticationSettled) {
			return;
		}
		if (!pending) {
			this._authenticationSettled = true;
			this._startupTelemetry?.authenticationSettled();
		}
		this._authenticationPending.set(pending, undefined);
	}

	get initializeResult(): IObservable<InitializeResult | undefined> {
		return this._protocolClient?.initializeResult ?? constObservable(undefined);
	}

	get rootState(): IAgentSubscription<RootState> {
		return this._protocolClient?.rootState ?? this._noopRootState;
	}

	getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
		return this._requireClient().getSubscription<ComponentToState[T]>(kind, resource, owner);
	}

	getSubscriptionUnmanaged<T extends StateComponents>(kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		return this._protocolClient?.getSubscriptionUnmanaged<ComponentToState[T]>(kind, resource);
	}

	getInflightSessionCreate(resource: URI): Promise<unknown> | undefined {
		return this._protocolClient?.getInflightSessionCreate(resource);
	}

	async subscribeStateless(resource: URI): Promise<void> {
		await this._requireClient().subscribeStateless(resource);
	}

	unsubscribe(resource: URI): void {
		this._protocolClient?.unsubscribe(resource);
	}

	subscribeConnectionChannel(channel: string) {
		return this._requireClient().subscribeConnectionChannel(channel);
	}

	createSearch(params: CreateSearchParams): Promise<CreateSearchResult> {
		return this._requireClient().createSearch(params);
	}

	getActiveSubscriptions(): readonly IActiveSubscriptionInfo[] {
		return this._protocolClient?.getActiveSubscriptions() ?? [];
	}

	dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction): void {
		this._requireClient().dispatch(channel, action);
	}

	dispatchConfirmed<T>(channel: string, subscription: IAgentSubscription<T>, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction, token: CancellationToken): Promise<ActionEnvelope> {
		return this._requireClient().dispatchConfirmed(channel, subscription, action, token);
	}

	authenticate(params: AuthenticateParams): Promise<AuthenticateResult> {
		return this._requireClient().authenticate(params);
	}

	/** Registers silent MCP authentication even before the local protocol client is created. */
	registerMcpAuthenticationHandler(handler: (request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>): IDisposable {
		if (this._mcpAuthenticationHandler) {
			throw new Error('MCP authentication handler is already registered');
		}
		this._mcpAuthenticationHandler = handler;
		return toDisposable(() => {
			this._mcpAuthenticationHandler = undefined;
		});
	}

	/** Registers recent folders even before the local protocol client is created. */
	registerRecentFoldersProvider(provider: () => readonly URI[]): IDisposable {
		this._recentFoldersProviders.add(provider);
		return toDisposable(() => {
			this._recentFoldersProviders.delete(provider);
		});
	}

	registerDevTunnelSharingHandler(handler: IAgentHostDevTunnelSharingHandler): IDisposable {
		if (this._devTunnelSharingHandler.get()) {
			throw new Error('Dev Tunnel sharing handler is already registered');
		}
		this._devTunnelSharingHandler.set(handler, undefined);
		return toDisposable(() => {
			if (this._devTunnelSharingHandler.get() === handler) {
				this._devTunnelSharingHandler.set(undefined, undefined);
			}
		});
	}

	setDevTunnelSharingStatus(status: IAgentHostDevTunnelStatus): void {
		if (equals(this._devTunnelSharingStatus, status)) {
			return;
		}
		this._devTunnelSharingStatus = status;
		if (this._connection.get() !== undefined) {
			this._getManagementService().setDevTunnelStatus(status).catch(error => this._logService.warn(`${LOG_PREFIX} Failed to report the Dev Tunnel status`, error));
		}
	}

	listSessions(): Promise<IAgentSessionMetadata[]> {
		this._startupTelemetry?.sessionListRequested();
		if (!this._didStartInitialSessionList) {
			this._didStartInitialSessionList = true;
			mark('code/agentHost/willListSessions');
		}
		return this._requireClient().listSessions().then(
			sessions => {
				this._startupTelemetry?.sessionListSucceeded();
				if (!this._didCompleteInitialSessionList) {
					this._didCompleteInitialSessionList = true;
					mark('code/agentHost/didListSessions');
				}
				return sessions;
			},
			error => {
				this._startupTelemetry?.sessionListFailed();
				throw error;
			},
		);
	}

	createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		if (config?.provider === 'copilotcli' && !config.workingDirectories?.length) {
			config = { ...config, sessionSyncWorkspace: { kind: 'workspaceless' } };
		} else if (config?.provider === 'copilotcli' && config.workingDirectories?.length === 1 && config.workingDirectories[0].scheme === Schemas.file) {
			const directory = config.workingDirectories[0];
			const explicitWorkspace = readSessionMultiRootMetadata(config._meta);
			const editorFolder = getAgentHostClientType(this._clientInfo) === AgentHostClientType.EditorWindow
				? this._workspaceContextService.getWorkspaceFolder(directory) : null;
			const workspaceFile = explicitWorkspace ? URI.parse(explicitWorkspace.workspaceFile)
				: editorFolder ? this._workspaceContextService.getWorkspace().configuration : undefined;
			config = {
				...config,
				sessionSyncWorkspace: workspaceFile
					? { kind: 'workspace', uri: workspaceFile }
					: { kind: 'folder', uri: editorFolder?.uri ?? directory },
			};
		}
		if (config && hasSessionExtensions(config)) {
			if (!config.provider) {
				throw new Error('Cannot create local agent host session without a provider.');
			}
			const client = this._requireClient();
			const root = client.rootState.value;
			const session = config.session ?? newAgentHostSessionUri(config.provider, generateUuid(), client.initializeResult.get(), root instanceof Error ? undefined : root);
			if (config.activeClient?.customizations) {
				client.retainManagementCustomizations(config.activeClient.customizations);
			}
			const promise = this._getManagementService().createSessionWithExtensions({ ...config, session });
			client.trackSessionCreate(session, promise);
			return promise;
		}
		return this._requireClient().createSession(config);
	}

	createDetachedWorktree(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }> {
		return this._getManagementService().createDetachedWorktree(session, prompt);
	}

	async reportFirstResponse(diagnostic: IAgentHostFirstResponseDiagnostic): Promise<void> {
		await this._protocolClient?.reportFirstResponse(diagnostic);
	}

	refreshSubscription(resource: URI): Promise<void> {
		return this._requireClient().refreshSubscription(resource);
	}

	async reportUserInteraction(timing: IChatUserInteractionTiming): Promise<void> {
		if (!this._protocolClient) {
			throw new Error('Agent Host is not connected; user interaction telemetry was not exported');
		}
		await this._protocolClient.reportUserInteraction(timing);
	}

	removeSessionArtifact(session: URI, artifactId: string): Promise<void> {
		return this._requireClient().removeSessionArtifact(session, artifactId);
	}

	stopBackgroundWork(chat: URI, id: string): Promise<boolean> {
		return this._requireClient().stopBackgroundWork(chat, id);
	}

	detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<readonly URI[]> {
		return this._requireClient().detachSessionsFromWorkspace(workspaceFiles);
	}

	answerShellAuthentication(chat: URI, requestId: string, answer: string | undefined): Promise<boolean> {
		return this._requireClient().answerShellAuthentication(chat, requestId, answer);
	}

	askDecisions(request: IAgentDecisionsRequest, token: CancellationToken): Promise<IAgentDecisionsResult> {
		return this._requireClient().askDecisions(request, token);
	}

	readonly sandboxCertificateInstallationSupported = constObservable(true);
	readonly sandboxCertificateRotationSupported = constObservable(true);
	readonly sandboxCertificateRemovalSupported = constObservable(true);
	readonly sandboxCertificateRefreshSupported = constObservable(true);
	readonly sandboxRequirementsSupported = constObservable(true);

	manageHostSandboxCertificate(provider: AgentProvider, operation: AgentSandboxCertificateOperation): Promise<void> {
		return this._getManagementService().manageHostSandboxCertificate(provider, operation);
	}

	checkSandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport> {
		return this._getManagementService().checkSandboxRequirements(provider);
	}

	verifySandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification> {
		return this._getManagementService().verifySandboxRequirements(provider);
	}

	installSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._getManagementService().installSandboxCertificate(chat, scopeId);
	}

	rotateSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._getManagementService().rotateSandboxCertificate(chat, scopeId);
	}

	removeSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._getManagementService().removeSandboxCertificate(chat, scopeId);
	}

	refreshSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._getManagementService().refreshSandboxCertificate(chat, scopeId);
	}

	importSession(session: URI, options?: IAgentImportSessionOptions): Promise<URI | void> {
		return this._requireClient().importSession(session, options);
	}

	dispatchBackgroundChatAction(chat: string, action: ArtifactChatAction): Promise<void> {
		return this._requireClient().dispatchBackgroundChatAction(chat, action);
	}

	serveArtifactIntegrations(createServer: () => IArtifactIntegrationTransport & IDisposable, integrations: IObservable<readonly ArtifactIntegrationDescriptor[]>): IDisposable {
		return this._requireClient().serveArtifactIntegrations(createServer, integrations);
	}

	moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI> {
		return this._requireClient().moveSession(session, destination, after);
	}

	moveChat(chat: URI, destination: AgentChatMoveDestination): Promise<URI> {
		return this._requireClient().moveChat(chat, destination);
	}

	readSavedChat(session: URI, chat?: URI): Promise<IAgentHostSavedChat> {
		return this._requireClient().readSavedChat(session, chat);
	}

	completeSavedChatContinuation(request: IAgentHostSavedChatContinuation): Promise<IAgentHostSavedChatContinuationResult> {
		return this._requireClient().completeSavedChatContinuation(request);
	}

	setDetachedWorktreeArchived(handle: string, archived: boolean): Promise<void> {
		return this._getManagementService().setDetachedWorktreeArchived(handle, archived);
	}

	claimDetachedWorktree(handle: string): Promise<void> {
		return this._getManagementService().claimDetachedWorktree(handle);
	}

	deleteDetachedWorktree(handle: string): Promise<void> {
		return this._getManagementService().deleteDetachedWorktree(handle);
	}

	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
		return this._getManagementService().reconcileDetachedWorktrees(scope, activeHandles);
	}

	refreshCopilotConnectorSessions(forceConnectorName?: string): Promise<void> {
		return this._getManagementService().refreshCopilotConnectorSessions(forceConnectorName);
	}

	willResumeWorkingChatsAfterShutdown(turnIds: readonly string[], restart: boolean): Promise<boolean> {
		return this._getManagementService().willResumeWorkingChatsAfterShutdown(turnIds, restart);
	}

	private async _getPluginManagementClient(catalog = false): Promise<AgentHostProtocolClient> {
		this._throwIfDisabled();
		this.startAgentHost();
		const client = this._requireClient();
		while (client.connectionState !== AgentHostClientState.Connected) {
			if (client.connectionState === AgentHostClientState.Closed || client.connectionState === AgentHostClientState.Incompatible) {
				throw new Error('Local agent host plugin management is unavailable because the connection is closed or incompatible.');
			}
			const store = new DisposableStore();
			try {
				await Event.toPromise(client.onDidChangeConnectionState, store);
				this._throwIfDisabled();
			} finally {
				store.dispose();
			}
		}
		if (!(catalog ? supportsAgentHostCatalogManagement(client.initializeResult.get()) : supportsAgentHostPluginManagement(client.initializeResult.get()))) {
			throw new Error(catalog ? 'Local agent host does not support customization catalog management.' : 'Local agent host does not support plugin management.');
		}
		return client;
	}

	getPolicyHelperState(provider: string, session: URI) {
		return this._getManagementService().getPolicyHelperState(provider, session);
	}

	recheckPolicyHelper(provider: string, session: URI) {
		return this._getManagementService().recheckPolicyHelper(provider, session);
	}

	async uninstallPlugin(provider: string, request: IAgentPluginUninstallRequest, session?: URI, chat?: URI): Promise<void> {
		const client = await this._getPluginManagementClient();
		return client.uninstallPlugin!(provider, request, session, chat);
	}

	async listPluginInstallations(provider: string, session?: URI, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.listPluginInstallations!(provider, session, chat);
	}

	async setPluginEnabled(provider: string, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void> {
		const client = await this._getPluginManagementClient();
		return client.setPluginEnabled!(provider, plugin, enabled, scope, session, chat);
	}

	get setSessionMcpServerEnabled() { return this._protocolClient?.setSessionMcpServerEnabled; }

	listAgentExtensions(session?: URI, chat?: URI): Promise<IAgentExtensionInventory> {
		return this._getManagementService().listAgentExtensions(session, chat);
	}

	setAgentExtensionEnabled(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void> {
		return this._getManagementService().setAgentExtensionEnabled(extensionId, enabled, session, chat);
	}

	listSessionCanvases(session: URI, chat: URI): Promise<AgentCanvasDefinitionSnapshot> {
		return this._getManagementService().listSessionCanvases(session, chat);
	}

	openSessionCanvas(session: URI, request: IAgentCanvasOpenRequest, chat: URI, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult> {
		return this._getManagementService().openSessionCanvas(session, request, chat, answer);
	}

	closeSessionCanvas(session: URI, request: IAgentCanvasCloseRequest, chat: URI): Promise<void> {
		return this._getManagementService().closeSessionCanvas(session, request, chat);
	}

	async installPlugin(provider: string, request: IAgentPluginInstallRequest, session?: URI, chat?: URI): Promise<void> {
		const client = await this._getPluginManagementClient();
		return client.installPlugin!(provider, request, session, chat);
	}

	retryManagedPlugins(provider: string, session: URI, chat?: URI): Promise<readonly IAgentManagedPluginRetryEntry[]> {
		return this._getManagementService().retryManagedPlugins(provider, session, chat);
	}

	async listPluginMarketplaces(provider: string, session?: URI, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.listPluginMarketplaces!(provider, session, chat);
	}

	async addPluginMarketplace(provider: string, session: URI | undefined, source: string, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.addPluginMarketplace!(provider, session, source, chat);
	}

	async browsePluginMarketplace(provider: string, session: URI | undefined, name: string, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.browsePluginMarketplace!(provider, session, name, chat);
	}

	async removePluginMarketplace(provider: string, session: URI, name: string, force?: boolean, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.removePluginMarketplace!(provider, session, name, force, chat);
	}

	async refreshPluginMarketplaces(provider: string, session: URI, name?: string, chat?: URI) {
		const client = await this._getPluginManagementClient();
		return client.refreshPluginMarketplaces!(provider, session, name, chat);
	}

	checkPluginUpdates(provider: string, session: URI, chat?: URI) {
		return this._getManagementService().checkPluginUpdates(provider, session, chat);
	}

	updatePlugins(provider: string, plugins?: readonly string[], session?: URI, chat?: URI) {
		return this._getManagementService().updatePlugins(provider, plugins, session, chat);
	}

	setPluginMarketplaceAutoUpdate(provider: string, name: string, enabled: boolean) {
		return this._getManagementService().setPluginMarketplaceAutoUpdate(provider, name, enabled);
	}

	async searchCustomizationMarketplace(provider: string, session: URI, request: IAgentCustomizationMarketplaceSearchRequest): Promise<IAgentCustomizationMarketplaceSearchResult> {
		return (await this._getPluginManagementClient(true)).searchCustomizationMarketplace!(provider, session, request);
	}

	async listCustomizationInstallations(provider: string, session: URI): Promise<readonly IAgentCustomizationInstallation[]> {
		return (await this._getPluginManagementClient(true)).listCustomizationInstallations!(provider, session);
	}

	async prepareCustomizationInstallation(provider: string, session: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }): Promise<IAgentCustomizationInstallationPreparation> {
		return (await this._getPluginManagementClient(true)).prepareCustomizationInstallation!(provider, session, request);
	}

	async applyCustomizationInstallation(provider: string, request: IAgentCustomizationInstallationApplyRequest): Promise<IAgentCustomizationInstallationApplyResult | undefined> {
		return (await this._getPluginManagementClient(true)).applyCustomizationInstallation!(provider, request);
	}

	async recoverCustomizationInstallations(provider: string, session: URI): Promise<readonly IAgentCustomizationInstallation[]> {
		return (await this._getPluginManagementClient(true)).recoverCustomizationInstallations!(provider, session);
	}

	async addMcpServerConfiguration(provider: string, name: string, config: IMcpServerConfiguration): Promise<void> {
		return (await this._getPluginManagementClient(true)).addMcpServerConfiguration!(provider, name, config);
	}

	resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> {
		return this._requireClient().resolveSessionConfig(params);
	}

	sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		return this._requireClient().sessionConfigCompletions(params);
	}

	completions(chat: URI, params: Omit<CompletionsParams, 'channel'>): Promise<CompletionsResult> {
		return this._requireClient().completions(chat, params);
	}

	listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult> {
		return this._requireClient().listAutomationTriggerDefinitions(params);
	}

	runAutomation(params: RunAutomationParams): Promise<RunAutomationResult> {
		return this._requireClient().runAutomation(params);
	}

	deleteAutomation(resource: string, deleteHistory: boolean, legacySessions?: readonly URI[], requestId?: string): Promise<readonly string[]> {
		return this._requireClient().deleteAutomation(resource, deleteHistory, legacySessions, requestId);
	}

	acknowledgeAutomationDeletion(requestId: string): Promise<void> {
		return this._requireClient().acknowledgeAutomationDeletion(requestId);
	}

	fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult> {
		return this._requireClient().fetchAutomationRuns(params);
	}

	getCompletionTriggerCharacters(): Promise<readonly string[]> {
		return this._requireClient().getCompletionTriggerCharacters();
	}

	disposeSession(session: URI): Promise<void> {
		return this._requireClient().disposeSession(session);
	}

	createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions): Promise<void> {
		if (options && hasChatExtensions(options)) {
			if (options.activeClient?.customizations) {
				this._requireClient().retainManagementCustomizations(options.activeClient.customizations);
			}
			return this._getManagementService().createChatWithExtensions(session, chat, options);
		}
		return this._requireClient().createChat(session, chat, options);
	}

	setChatWorkspace(chat: URI, workspace: IAgentCreateChatWorkspace): Promise<void> {
		return this._requireClient().setChatWorkspace(chat, workspace);
	}

	disposeChat(chat: URI): Promise<void> {
		return this._requireClient().disposeChat(chat);
	}

	createTerminal(params: CreateTerminalParams): Promise<void> {
		return this._requireClient().createTerminal(params);
	}

	disposeTerminal(terminal: URI): Promise<void> {
		return this._requireClient().disposeTerminal(terminal);
	}

	invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
		return this._requireClient().invokeChangesetOperation(params);
	}

	handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		return this._requireClient().handleMcpRequest(channel, method, params);
	}

	resourceList(uri: URI): Promise<ResourceListResult> {
		return this._requireClient().resourceList(uri);
	}

	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult> {
		return this._requireClient().resourceRead(uri, encoding);
	}

	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult> {
		return this._requireClient().resourceWrite(params);
	}

	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult> {
		return this._requireClient().resourceCopy(params);
	}

	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult> {
		return this._requireClient().resourceDelete(params);
	}

	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult> {
		return this._requireClient().resourceMove(params);
	}

	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
		return this._requireClient().resourceResolve(params);
	}

	measureWorktreeDiskUsage(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined> {
		return this._requireClient().measureWorktreeDiskUsage(root, token, session);
	}

	prepareSessionWorktreeCleanup(session: URI): Promise<void> {
		return this._requireClient().prepareSessionWorktreeCleanup(session);
	}

	sessionWorktreeCleanup(session: URI, retry: boolean, force?: boolean) {
		return this._requireClient().sessionWorktreeCleanup(session, retry, force);
	}

	listManagedWorktrees(repositories: readonly URI[]) {
		return this._requireClient().listManagedWorktrees(repositories);
	}

	cleanupManagedWorktree(repository: URI, worktree: URI, branch: string, force?: boolean) {
		return this._requireClient().cleanupManagedWorktree(repository, worktree, branch, force);
	}

	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult> {
		return this._requireClient().resourceMkdir(params);
	}

	createResourceWatch(params: CreateResourceWatchParams): Promise<CreateResourceWatchResult> {
		return this._requireClient().createResourceWatch(params);
	}

	watchResource(params: CreateResourceWatchParams): Promise<IRemoteWatchHandle> {
		return this._requireClient().watchResource(params);
	}

	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
		return this._getManagementService().getNetworkDiagnosticsInfo();
	}

	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]> {
		return this._getManagementService().getManagedSettingsDiagnostics();
	}

	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult> {
		return this._getManagementService().diagnosticsFetch(url);
	}

	getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		return this._getManagementService().getSessionStateFile(session, chat);
	}

	getSessionActivity(since?: number): Promise<readonly IAgentHostProviderSessionActivity[]> {
		return this._getManagementService().getSessionActivity(since);
	}

	collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact> {
		return this._getManagementService().collectDebugLogs(session, kind, chat, progressToken);
	}

	async cancelDebugLogs(progressToken: string): Promise<void> {
		await this._getManagementService().cancelDebugLogs?.(progressToken);
	}

	readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk> {
		return this._getManagementService().readDebugLogsChunk(resource, position);
	}

	async restartAgentHost(): Promise<void> {
		this._throwIfDisabled();
		this._forwardOTelPolicy();
		this._ipcRenderer.send(AgentHostRestartIpcChannel);
	}

	private _throwIfDisabled(): void {
		if (!this._enablementService.enabled.get()) {
			throw new Error(localize('localAgentHostDisabled', "The local agent host is disabled."));
		}
	}

	startWebSocketServer(): Promise<IAgentHostSocketInfo> {
		return this._getManagementService().startWebSocketServer();
	}

	getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined> {
		return this._getManagementService().getInspectInfo(tryEnable);
	}

	private _getManagementService(): IAgentHostManagementService {
		return ProxyChannel.toService<IAgentHostManagementService>(
			getDelayedChannel(this._managementConnection.client().then(client => client.getChannel(AgentHostIpcChannels.Management)))
		);
	}

	async configureMissionControl(options: IMissionControlOptions | undefined, withdrawingAccountId?: string): Promise<void> {
		if (!options && withdrawingAccountId && !this._enablementService.enabled.get()) {
			const error = await this._ipcRenderer.invoke(AgentHostWithdrawMissionControlIpcChannel, withdrawingAccountId);
			if (error !== undefined) {
				throw reviveConnectionDiagnosticError(getConnectionDiagnosticError(error));
			}
			return;
		}
		this._throwIfDisabled();
		const result = await this._getManagementService().configureMissionControl(options, withdrawingAccountId);
		if (result) {
			throw reviveConnectionDiagnosticError(result.error);
		}
	}

	sealMissionControlCredential(request: IMissionControlCredentialSealingRequest): Promise<string> {
		return this._getManagementService().sealMissionControlCredential(request);
	}

	async getMissionControlEnvironmentId(): Promise<string | undefined> {
		if (!this._enablementService.enabled.get()) {
			const id = await this._ipcRenderer.invoke(AgentHostGetMissionControlEnvironmentIdIpcChannel);
			assertType(id === undefined || typeof id === 'string');
			return id;
		}
		return this._getManagementService().getMissionControlEnvironmentId();
	}

	getMissionControlEnvironmentName(): Promise<string | undefined> {
		return this._getManagementService().getMissionControlEnvironmentName();
	}

}

function hasSessionExtensions(config: IAgentCreateSessionConfig): boolean {
	return config.model !== undefined || config.agent !== undefined || config.importConversation !== undefined || config.sessionSyncWorkspace !== undefined;
}

function hasChatExtensions(options: IAgentCreateChatRequestOptions): boolean {
	// AHP carries the first message's model/agent selection and client identity.
	// The management channel cannot preserve that admission path.
	return options.model !== undefined && options.initialMessage === undefined;
}

/**
 * Registers local-only IPC reverse channels for one renderer connection.
 */
export function registerAgentHostClientChannels(
	client: IChannelServer,
	instantiationService: IInstantiationService,
	logService: ILogService,
): void {
	client.registerChannel(AGENT_HOST_CLIENT_PROXY_CHANNEL, instantiationService.createInstance(AgentHostClientProxyChannel));
	client.registerChannel(AGENT_HOST_CLIENT_COMMANDS_CHANNEL, instantiationService.createInstance(AgentHostClientCommandsChannel));

	try {
		client.registerChannel(AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, instantiationService.createInstance(AgentHostClientByokLmChannel));
	} catch (error) {
		logService.warn(`${LOG_PREFIX} BYOK language-model bridge not registered for this window. ${error instanceof Error ? error.message : String(error)}`);
		client.registerChannel(AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, new NullAgentHostClientByokLmChannel());
	}
}
