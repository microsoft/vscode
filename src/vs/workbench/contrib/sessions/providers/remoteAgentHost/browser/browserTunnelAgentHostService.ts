/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { derived, IObservable, observableSignalFromEvent } from '../../../../../../base/common/observable.js';
import { localize } from '../../../../../../nls.js';
import { AgentHostProtocolClient } from '../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { agentsWindowAgentHostClientInfo } from '../../../../../../platform/agentHost/common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, getEntryAddress, type IRemoteAgentHostConnectOptions, type IRemoteAgentHostConnectionFactory, type IRemoteAgentHostCreatedConnection, type IRemoteAgentHostEntry } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ReconnectingTransport, type IEstablishedTransport } from '../../../../../../platform/agentHost/common/reconnectingTransport.js';
import type { AhpServerNotification, JsonRpcResponse, ProtocolMessage } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { NonReconnectableTransportError, parseProtocolMessage, type IProtocolTransport } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import {
	TunnelAgentHostConnector,
	parseTunnelInfo,
	type ITunnelRelayClient,
	type ITunnelRelayClientFactory,
	type ITunnelRelayClientSession,
	type ITunnelSocketFactory,
} from '../../../../../../platform/agentHost/common/tunnelAgentHostConnector.js';
import {
	isTunnelGatewaySelectionRejectedError,
	isTunnelNotFoundError,
	TUNNEL_ADDRESS_PREFIX,
	TUNNEL_DISCOVERY_LIMIT,
	TUNNEL_GATEWAY_MIN_PROTOCOL_VERSION,
	TUNNEL_LAUNCHER_LABEL,
	TUNNEL_MIN_PROTOCOL_VERSION,
	type ICachedTunnel,
	type ITunnelConnectResult,
	type ITunnelGatewaySelection,
	type ITunnelGatewaySelectionSession,
	type ITunnelInfo,
	type ITunnelDiscoveryOptions,
	type ITunnelVisibility,
	ITunnelAgentHostService,
	type TunnelAutoConnectMode,
	type TunnelGatewayServerType,
} from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import type { ITunnelDuplexStream, ITunnelMessageSocket } from '../../../../../../platform/agentHost/common/tunnelMessageSocket.js';
import { connectWebSocketOverDuplex } from '../../../../../../platform/agentHost/common/webSocketOverDuplex.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { resolveGatewaySelection, selectGatewayFallbackAfterRejection } from '../../../../../../platform/agentHost/common/tunnelGatewaySelection.js';
import { type IDevTunnelsWeb, type IDevTunnelsWebManagementClient, type IDevTunnelsWebRelayClient, type IDevTunnelsWebTunnel, loadDevTunnelsWeb } from './devTunnelsWebLoader.js';
import { TunnelAgentHostStorage } from './tunnelAgentHostStorage.js';
import { MALFORMED_FRAMES_FORCE_CLOSE_THRESHOLD, MALFORMED_FRAMES_LOG_CAP } from '../../../../../../platform/agentHost/common/transportConstants.js';
import { traceConnectionOperation, type ConnectionDiagnosticObserver } from '../../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { createTunnelServiceCorrelation, tunnelServiceHeaders } from '../../../../../../platform/remoteTunnel/common/tunnelServiceHeaders.js';

const LOG_PREFIX = '[BrowserTunnelAgentHost]';

class BrowserTunnelConnectionFactory extends Disposable implements IRemoteAgentHostConnectionFactory {
	readonly kind = RemoteAgentHostEntryType.Tunnel;
	readonly entries: IObservable<readonly IRemoteAgentHostEntry[]>;
	readonly knownEntries: IObservable<readonly IRemoteAgentHostEntry[]>;

	private readonly _onDidStageTunnel = this._register(new Emitter<void>());
	private readonly _stagedAuthProviders = new Map<string, 'github' | 'microsoft' | undefined>();
	/**
	 * Initiation mode for a staged tunnel, consumed by the first
	 * {@link createConnection} for that address. Staging publishes the entry
	 * synchronously, so the service's reconciliation can begin dialing before
	 * the caller's explicit `reconnect` runs — and that dial would otherwise be
	 * treated as background, suppressing interactive auth and gateway
	 * selection for the user's own first connect.
	 */
	private readonly _stagedUserInitiated = new Map<string, boolean>();
	private readonly _onDidStageTunnelSignal = observableSignalFromEvent(this, this._onDidStageTunnel.event);

	constructor(
		private readonly _storage: TunnelAgentHostStorage,
		private readonly _createConnection: (entry: IRemoteAgentHostEntry, authProvider: 'github' | 'microsoft' | undefined, options: IRemoteAgentHostConnectOptions) => Promise<IRemoteAgentHostCreatedConnection>,
	) {
		super();
		this.knownEntries = derived(this, reader => {
			this._onDidStageTunnelSignal.read(reader);
			return this._storage.cachedTunnels.read(reader)
				.map(tunnel => this._entryForTunnel(tunnel, tunnel.authProvider));
		});
		this.entries = derived(this, reader => {
			this._onDidStageTunnelSignal.read(reader);
			const autoConnectSuppressedTunnels = this._storage.autoConnectSuppressedTunnels.read(reader);
			return this._storage.cachedTunnels.read(reader)
				.filter(tunnel => !autoConnectSuppressedTunnels.includes(tunnel.tunnelId))
				.map(tunnel => this._entryForTunnel(tunnel, tunnel.authProvider));
		});
	}

	stageTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft', userInitiated = true): IRemoteAgentHostEntry {
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
		this._stagedAuthProviders.set(address, authProvider);
		this._stagedUserInitiated.set(address, userInitiated);
		this._storage.cacheTunnel({ tunnelId: tunnel.tunnelId, clusterId: tunnel.clusterId, name: tunnel.name, protocolVersion: tunnel.protocolVersion, authProvider });
		this._onDidStageTunnel.fire();
		return this._entryForTunnel(tunnel, authProvider);
	}

	unstageTunnel(address: string): void {
		this._stagedUserInitiated.delete(address);
		if (this._stagedAuthProviders.delete(address)) {
			this._onDidStageTunnel.fire();
		}
	}

	getPendingConnectionInitiation(entry: IRemoteAgentHostEntry): boolean | undefined {
		return this._stagedUserInitiated.get(getEntryAddress(entry));
	}

	createConnection(entry: IRemoteAgentHostEntry, options: IRemoteAgentHostConnectOptions): Promise<IRemoteAgentHostCreatedConnection> {
		if (entry.connection.type !== RemoteAgentHostEntryType.Tunnel) {
			throw new Error(`Tunnel factory cannot create a ${entry.connection.type} connection.`);
		}
		const address = getEntryAddress(entry);
		const stagedUserInitiated = this._stagedUserInitiated.get(address);
		// Consume it: only the connect this staging was for is user-initiated,
		// and a later automatic reconnect must not prompt.
		this._stagedUserInitiated.delete(address);
		const connectOptions = stagedUserInitiated === undefined
			? options
			: { ...options, userInitiated: stagedUserInitiated };
		return this._createConnection(entry, this._stagedAuthProviders.has(address) ? this._stagedAuthProviders.get(address) : entry.connection.authProvider, connectOptions);
	}

	private _entryForTunnel(tunnel: Pick<ITunnelInfo, 'tunnelId' | 'clusterId' | 'name'>, authProvider?: 'github' | 'microsoft'): IRemoteAgentHostEntry {
		return {
			name: tunnel.name,
			connection: {
				type: RemoteAgentHostEntryType.Tunnel,
				tunnelId: tunnel.tunnelId,
				clusterId: tunnel.clusterId,
				label: tunnel.name,
				authProvider,
			},
		};
	}
}

/** Creates relay clients directly from the lazily-loaded Dev Tunnels browser SDK. */
export class BrowserTunnelRelayClientFactory implements ITunnelRelayClientFactory {
	constructor(
		private readonly _loadDevTunnelsWeb: () => Promise<IDevTunnelsWeb>,
		private readonly _createHeaders: () => Record<string, string>,
	) {
	}

	async getTunnel(tunnelId: string, clusterId: string, authProvider: 'github' | 'microsoft', token: string): Promise<ITunnelRelayClientSession | undefined> {
		const devTunnels = await this._loadDevTunnelsWeb();
		const managementClient = createManagementClient(devTunnels, token, authProvider, this._createHeaders());
		const tunnel = await managementClient.getTunnel({ tunnelId, clusterId }, {
			includePorts: true,
			tokenScopes: ['connect'],
		});
		if (!tunnel) {
			return undefined;
		}

		return {
			tunnel,
			createRelayClient: async () => {
				const relayClient = new devTunnels.TunnelRelayTunnelClient(managementClient);
				relayClient.acceptLocalConnectionsForForwardedPorts = false;
				if (tunnel.endpoints) {
					relayClient.endpoints = tunnel.endpoints;
				}
				return new BrowserTunnelRelayClient(relayClient, tunnel);
			},
		};
	}
}

class BrowserTunnelRelayClient implements ITunnelRelayClient {
	constructor(
		private readonly _relayClient: IDevTunnelsWebRelayClient,
		private readonly _tunnel: IDevTunnelsWebTunnel,
	) {
	}

	connect(): Promise<void> {
		return this._relayClient.connect(this._tunnel);
	}

	waitForForwardedPort(port: number): Promise<void> {
		return this._relayClient.waitForForwardedPort(port);
	}

	async connectToForwardedPort(port: number): Promise<ITunnelDuplexStream> {
		return await this._relayClient.connectToForwardedPort(port);
	}

	dispose(): void {
		this._relayClient.dispose();
	}
}

/** Opens framed WebSockets directly over browser tunnel relay streams. */
export class BrowserTunnelSocketFactory implements ITunnelSocketFactory {
	async open(stream: ITunnelDuplexStream, path: string): Promise<ITunnelMessageSocket> {
		return await connectWebSocketOverDuplex(stream, { path });
	}
}

/** Browser service view of the transport-agnostic tunnel connector. */
export interface ITunnelAgentHostConnector {
	readonly onDidRelayMessage: Event<{ readonly connectionId: string; readonly data: string }>;
	/** Fires with a connection ID while that relay receives part of a message. */
	readonly onDidRelayActivity: Event<string>;
	readonly onDidRelayClose: Event<string>;
	connect(token: string, authProvider: 'github' | 'microsoft', tunnelId: string, clusterId: string, onDiagnostic?: ConnectionDiagnosticObserver): Promise<ITunnelConnectResult>;
	prepareSelection(token: string, authProvider: 'github' | 'microsoft', tunnelId: string, clusterId: string, onDiagnostic?: ConnectionDiagnosticObserver): Promise<ITunnelGatewaySelectionSession | undefined>;
	completeSelection(selectionId: string, selection: ITunnelGatewaySelection): Promise<ITunnelConnectResult>;
	cancelSelection(selectionId: string): Promise<void>;
	relaySend(connectionId: string, message: string): Promise<void>;
	disconnect(connectionId: string): Promise<void>;
}

/** Construction options for injecting browser tunnel transports. */
export interface IBrowserTunnelAgentHostServiceOptions {
	readonly connector?: ITunnelAgentHostConnector;
	readonly loadDevTunnelsWeb?: () => Promise<IDevTunnelsWeb>;
	readonly resolveGatewaySelection?: typeof resolveGatewaySelection;
}

/**
 * Connects browser Agents windows to Dev Tunnels without an embedder proxy.
 */
export class BrowserTunnelAgentHostService extends Disposable implements ITunnelAgentHostService {
	declare readonly _serviceBrand: undefined;

	private readonly _storage: TunnelAgentHostStorage;
	private readonly _connectionFactory: BrowserTunnelConnectionFactory;
	readonly onDidChangeTunnels: Event<void>;

	private readonly _connector: ITunnelAgentHostConnector;
	private readonly _resolveGatewaySelection: typeof resolveGatewaySelection;
	private readonly _loadDevTunnelsWeb: () => Promise<IDevTunnelsWeb>;
	private _lastAuthProvider: 'github' | 'microsoft' | undefined;

	/** The server type of each tunnel's latest gateway selection, including reconnects. */
	private readonly _selectedServerTypes = new Map<string, TunnelGatewayServerType | 'unknown'>();

	constructor(
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IProductService private readonly _productService: IProductService,
		@IStorageService private readonly _storageService: IStorageService,
		@IRemoteAgentHostLocationPreferenceService private readonly _locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
		@IDialogService private readonly _dialogService: IDialogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		options: IBrowserTunnelAgentHostServiceOptions = {},
	) {
		super();
		this._storage = this._register(new TunnelAgentHostStorage(this._storageService));
		this.onDidChangeTunnels = this._storage.onDidChangeTunnels;
		this._connectionFactory = this._register(new BrowserTunnelConnectionFactory(
			this._storage,
			(entry, authProvider, connectOptions) => this._createConnection(entry, authProvider, connectOptions),
		));
		this._register(this._remoteAgentHostService.registerConnectionFactory(this._connectionFactory));
		const load = options.loadDevTunnelsWeb ?? loadDevTunnelsWeb;
		this._loadDevTunnelsWeb = load;
		this._connector = options.connector ?? this._register(new TunnelAgentHostConnector(
			new BrowserTunnelRelayClientFactory(load, () => tunnelServiceHeaders(createTunnelServiceCorrelation(this._telemetryService, 'connect'))),
			new BrowserTunnelSocketFactory(),
			this._logService,
		));
		this._resolveGatewaySelection = options.resolveGatewaySelection ?? resolveGatewaySelection;
	}

	async listTunnels(options?: ITunnelDiscoveryOptions): Promise<ITunnelInfo[]> {
		if (!this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)) {
			return [];
		}

		const silent = options?.silent ?? false;
		const auth = await traceConnectionOperation(options?.onDiagnostic, 'discovery.authentication', async () => {
			const auth = options?.authProvider
				? await this._getTokenForProvider(options.authProvider, silent, options.onDiagnostic)
				: await this._getToken(silent, options?.onDiagnostic);
			if (!auth) {
				throw new Error(localize('browserTunnelAgentHost.noAuthentication', "No authentication is available to enumerate tunnels."));
			}
			return auth;
		});

		try {
			const sdk = await traceConnectionOperation(options?.onDiagnostic, 'discovery.sdk', () => this._loadDevTunnelsWeb());
			const managementClient = createManagementClient(sdk, auth.token, auth.provider, tunnelServiceHeaders(createTunnelServiceCorrelation(this._telemetryService, 'list')));
			const tunnels = await traceConnectionOperation(options?.onDiagnostic, 'discovery.enumeration', () => managementClient.listTunnels(undefined, undefined, {
				labels: [TUNNEL_LAUNCHER_LABEL],
				requireAllLabels: true,
				includePorts: true,
				tokenScopes: ['connect'],
				limit: TUNNEL_DISCOVERY_LIMIT,
			}));
			const results = filterBrowserTunnelInfos(tunnels);
			this._logService.info(`${LOG_PREFIX} Found ${results.length} tunnel(s) with agent host support`);
			return results;
		} catch (error) {
			this._logService.error(`${LOG_PREFIX} Failed to enumerate tunnels`, error);
			throw error;
		}
	}

	getAutoConnectMode(tunnel: ITunnelInfo): TunnelAutoConnectMode {
		const hostKey = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
		// An editor-bound tunnel selects its editor without asking.
		return tunnel.protocolVersion >= TUNNEL_GATEWAY_MIN_PROTOCOL_VERSION
			&& this._locationPreferenceService.getPreference(hostKey) === undefined
			&& !this._locationPreferenceService.isEditorBound(hostKey)
			? 'prompt'
			: 'background';
	}

	async connect(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft', options?: { readonly userInitiated?: boolean }): Promise<void> {
		if (!this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)) {
			throw new Error('Remote agent host connections are not enabled.');
		}

		const entry = this._connectionFactory.stageTunnel(tunnel, authProvider, options?.userInitiated ?? true);
		const address = getEntryAddress(entry);
		this._remoteAgentHostService.reconnect(address, options?.userInitiated ?? true);
		await this._remoteAgentHostService.waitForConnection(address);
	}

	private async _createConnection(entry: IRemoteAgentHostEntry, authProvider: 'github' | 'microsoft' | undefined, options: IRemoteAgentHostConnectOptions): Promise<IRemoteAgentHostCreatedConnection> {
		if (entry.connection.type !== RemoteAgentHostEntryType.Tunnel) {
			throw new Error(`Tunnel factory cannot create a ${entry.connection.type} connection.`);
		}
		// Bind the narrowed connection before the closure: TypeScript does not
		// carry the discriminant narrowing into the `find` callback below.
		const connection = entry.connection;
		const cachedTunnel = this._storage.getCachedTunnels().find(cached => cached.tunnelId === connection.tunnelId);
		const tunnel: ITunnelInfo = {
			tunnelId: connection.tunnelId,
			clusterId: connection.clusterId,
			name: connection.label ?? entry.name,
			tags: [],
			// Legacy cache fallback, not a real capability claim.
			protocolVersion: cachedTunnel?.protocolVersion ?? TUNNEL_MIN_PROTOCOL_VERSION,
			hostConnectionCount: 0,
		};
		const auth = await traceConnectionOperation(options.onDiagnostic, 'tunnel.authentication', async () => {
			const auth = authProvider
				? await this._getTokenForProvider(authProvider, !options.userInitiated, options.onDiagnostic)
				: await this._getToken(!options.userInitiated, options.onDiagnostic);
			if (!auth) {
				throw new NonReconnectableTransportError('No cached authentication available to connect the tunnel.');
			}
			return auth;
		});

		let result: ITunnelConnectResult;
		try {
			const connected = await traceConnectionOperation(options.onDiagnostic, 'tunnel.gateway', () => connectThroughTunnelGateway(
				this._connector,
				this._resolveGatewaySelection,
				this._locationPreferenceService,
				this._dialogService,
				this._productService.nameShort,
				auth,
				tunnel,
				options.userInitiated || this.getAutoConnectMode(tunnel) === 'prompt',
				options.onDiagnostic,
			));
			if (!connected) {
				throw new NonReconnectableTransportError('Tunnel agent host selection requires user interaction.');
			}
			result = connected;
			this._selectedServerTypes.set(result.address, result.selected.serverType);
		} catch (error) {
			if (isTunnelNotFoundError(error)) {
				throw new NonReconnectableTransportError(error.message);
			}
			throw error;
		}
		let useSeedConnection = true;
		const establish = async (): Promise<IEstablishedTransport> => {
			if (useSeedConnection) {
				useSeedConnection = false;
				// The initial relay is already owned by the transport established for this managed connection.
				return { transport: new BrowserTunnelConnectionTransport(result.connectionId, this._connector, this._logService) };
			}

			const authForReconnect = await traceConnectionOperation(options.onDiagnostic, 'tunnel.authentication', async () => {
				const refreshed = await this._getTokenForProvider(auth.provider, true, options.onDiagnostic);
				if (!refreshed) {
					throw new NonReconnectableTransportError('No cached authentication available to reconnect the tunnel.');
				}
				return refreshed;
			});

			try {
				const reconnected = await traceConnectionOperation(options.onDiagnostic, 'tunnel.gateway', () => connectThroughTunnelGateway(
					this._connector,
					this._resolveGatewaySelection,
					this._locationPreferenceService,
					this._dialogService,
					this._productService.nameShort,
					authForReconnect,
					tunnel,
					false,
					options.onDiagnostic,
				));
				if (!reconnected) {
					throw new NonReconnectableTransportError('Tunnel agent host selection requires user interaction.');
				}
				this._selectedServerTypes.set(reconnected.address, reconnected.selected.serverType);
				try {
					return {
						transport: new BrowserTunnelConnectionTransport(reconnected.connectionId, this._connector, this._logService),
						close: () => this._connector.disconnect(reconnected.connectionId),
					};
				} catch (error) {
					await this._connector.disconnect(reconnected.connectionId);
					throw error;
				}
			} catch (error) {
				if (isTunnelNotFoundError(error)) {
					throw new NonReconnectableTransportError(error.message);
				}
				throw error;
			}
		};
		const transportFactory = () => new ReconnectingTransport(
			establish,
			this._logService,
			LOG_PREFIX,
			AgentHostClientConnectionKind.DevTunnel,
		);
		return {
			connection: this._instantiationService.createInstance(
				AgentHostProtocolClient, result.address, transportFactory, { clientInfo: agentsWindowAgentHostClientInfo },
			),
		};
	}

	readonly canDeleteTunnels = true;

	async deleteTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): Promise<void> {
		const auth = authProvider ? await this._getTokenForProvider(authProvider, false) : await this._getToken(false);
		if (!auth) {
			throw new Error('No authentication available');
		}
		const managementClient = createManagementClient(await this._loadDevTunnelsWeb(), auth.token, auth.provider, tunnelServiceHeaders(createTunnelServiceCorrelation(this._telemetryService, 'delete')));
		await managementClient.deleteTunnel(tunnel);
		this.removeCachedTunnel(tunnel.tunnelId);
	}

	async disconnect(address: string): Promise<void> {
		this._connectionFactory.unstageTunnel(address);
		await this._remoteAgentHostService.removeRemoteAgentHost(address);
	}

	getSelectedServerType(address: string): TunnelGatewayServerType | 'unknown' | undefined {
		return this._selectedServerTypes.get(address);
	}

	async getAuthProvider(options?: { silent?: boolean }): Promise<'github' | 'microsoft' | undefined> {
		return (await this._getToken(options?.silent ?? true))?.provider;
	}

	getCachedTunnels(): ICachedTunnel[] {
		return this._storage.getCachedTunnels();
	}

	cacheTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): void {
		this._storage.cacheTunnel({
			tunnelId: tunnel.tunnelId,
			clusterId: tunnel.clusterId,
			name: tunnel.name,
			protocolVersion: tunnel.protocolVersion,
			authProvider,
		});
	}

	updateCachedTunnel(tunnel: ITunnelInfo): void {
		this._storage.updateCachedTunnel(tunnel);
	}

	removeCachedTunnel(tunnelId: string): void {
		this._connectionFactory.unstageTunnel(`${TUNNEL_ADDRESS_PREFIX}${tunnelId}`);
		this._storage.removeCachedTunnel(tunnelId);
	}

	isTunnelDismissed(tunnelId: string): boolean {
		return this._storage.isTunnelDismissed(tunnelId);
	}

	getTunnelVisibility(): ITunnelVisibility {
		return this._storage.getTunnelVisibility();
	}

	dismissTunnel(tunnelId: string): void {
		this._storage.dismissTunnel(tunnelId);
	}

	clearTunnelDismissal(tunnelId: string): void {
		this._storage.clearTunnelDismissal(tunnelId);
	}

	isAutoConnectSuppressed(tunnelId: string): boolean {
		return this._storage.isAutoConnectSuppressed(tunnelId);
	}

	suppressAutoConnect(tunnelId: string): void {
		this._storage.suppressAutoConnect(tunnelId);
	}

	clearAutoConnectSuppression(tunnelId: string): void {
		this._storage.clearAutoConnectSuppression(tunnelId);
	}

	private async _getToken(silent: boolean, onDiagnostic?: ConnectionDiagnosticObserver): Promise<{ readonly token: string; readonly provider: 'github' | 'microsoft' } | undefined> {
		if (this._lastAuthProvider) {
			const token = await this._getTokenForProvider(this._lastAuthProvider, silent, onDiagnostic);
			if (token) {
				return token;
			}
		}

		for (const provider of ['github', 'microsoft'] as const) {
			if (provider === this._lastAuthProvider) {
				continue;
			}
			const token = await this._getTokenForProvider(provider, true, onDiagnostic);
			if (token) {
				return token;
			}
		}
		return undefined;
	}

	private async _getTokenForProvider(provider: 'github' | 'microsoft', silent: boolean, onDiagnostic?: ConnectionDiagnosticObserver): Promise<{ readonly token: string; readonly provider: 'github' | 'microsoft' } | undefined> {
		const scopes = this._productService.tunnelApplicationConfig?.authenticationProviders?.[provider]?.scopes ?? [];
		if (scopes.length === 0) {
			this._logService.debug(`${LOG_PREFIX} No ${provider} tunnel authentication scopes are configured.`);
			return undefined;
		}

		try {
			let sessions = await traceConnectionOperation(onDiagnostic, `authentication.${provider}.sessions`, () => this._authenticationService.getSessions(provider, scopes, {}, true));
			if (sessions.length === 0) {
				const requestedScopes = new Set(scopes);
				const allSessions = await traceConnectionOperation(onDiagnostic, `authentication.${provider}.sessions`, () => this._authenticationService.getSessions(provider, undefined, {}, true));
				let bestSession: typeof allSessions[number] | undefined;
				let bestExtraScopes = Infinity;
				for (const candidate of allSessions) {
					const candidateScopes = new Set(candidate.scopes);
					if (![...requestedScopes].every(scope => candidateScopes.has(scope))) {
						continue;
					}
					const extraScopes = candidateScopes.size - requestedScopes.size;
					if (extraScopes < bestExtraScopes) {
						bestSession = candidate;
						bestExtraScopes = extraScopes;
					}
				}
				if (bestSession) {
					sessions = [bestSession];
				}
			}
			if (sessions.length === 0 && !silent) {
				sessions = [await traceConnectionOperation(onDiagnostic, `authentication.${provider}.interactive`, () => this._authenticationService.createSession(provider, scopes, { activateImmediate: true }))];
			}
			const token = sessions[0]?.accessToken;
			if (token) {
				this._lastAuthProvider = provider;
				return { token, provider };
			}
		} catch (error) {
			this._logService.debug(`${LOG_PREFIX} Failed to get ${provider} token: ${error}`);
		}
		return undefined;
	}
}

/** Connects through the versioned gateway when a tunnel advertises one. */
export async function connectThroughTunnelGateway(
	connector: ITunnelAgentHostConnector,
	resolveSelection: typeof resolveGatewaySelection,
	locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
	dialogService: IDialogService,
	productName: string,
	auth: { readonly token: string; readonly provider: 'github' | 'microsoft' },
	tunnel: ITunnelInfo,
	userInitiated: boolean,
	onDiagnostic?: ConnectionDiagnosticObserver,
): Promise<ITunnelConnectResult | undefined> {
	const session = await connector.prepareSelection(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId, onDiagnostic);
	if (!session) {
		return await connector.connect(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId, onDiagnostic);
	}

	let selection: ITunnelGatewaySelection | undefined;
	try {
		selection = await traceConnectionOperation(onDiagnostic, 'gateway.selection', () => resolveSelection(locationPreferenceService, dialogService, {
			hostKey: `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`,
			hostLabel: tunnel.name,
			productName,
			inventory: session.inventory,
			userInitiated,
		}));
	} catch (error) {
		await connector.cancelSelection(session.selectionId);
		throw error;
	}
	if (!selection) {
		await connector.cancelSelection(session.selectionId);
		return undefined;
	}

	try {
		const selected = selection;
		return await traceConnectionOperation(onDiagnostic, 'gateway.connect', () => connector.completeSelection(session.selectionId, selected));
	} catch (error) {
		if (!isTunnelGatewaySelectionRejectedError(error)) {
			throw error;
		}
		const retry = await connector.prepareSelection(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId, onDiagnostic);
		if (!retry) {
			throw error;
		}
		const fallback = selectGatewayFallbackAfterRejection(selection, retry.inventory);
		if (!fallback) {
			await connector.cancelSelection(retry.selectionId);
			throw error;
		}
		return await traceConnectionOperation(onDiagnostic, 'gateway.fallback', () => connector.completeSelection(retry.selectionId, fallback));
	}
}

/** Maps Dev Tunnels SDK descriptors to supported agent-host tunnels. */
export function filterBrowserTunnelInfos(
	tunnels: readonly IDevTunnelsWebTunnel[],
): ITunnelInfo[] {
	return tunnels
		.map(tunnel => parseTunnelInfo(tunnel))
		.filter((tunnel): tunnel is ITunnelInfo => !!tunnel && tunnel.protocolVersion >= TUNNEL_MIN_PROTOCOL_VERSION);
}

/** Adapts one connector relay connection to the protocol client. Exported for tests. */
export class BrowserTunnelConnectionTransport extends Disposable implements IProtocolTransport {
	readonly clientConnectionKind = AgentHostClientConnectionKind.DevTunnel;

	private readonly _onMessage = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._onMessage.event;

	private readonly _onDidReceiveData = this._register(new Emitter<void>());
	readonly onDidReceiveData = this._onDidReceiveData.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;
	private _malformedFrames = 0;

	constructor(
		private readonly _connectionId: string,
		private readonly _connector: ITunnelAgentHostConnector,
		private readonly _logService: ILogService,
	) {
		super();
		this._register(this._connector.onDidRelayMessage(message => {
			if (message.connectionId === this._connectionId) {
				try {
					this._onMessage.fire(parseProtocolMessage(message.data));
				} catch (error) {
					this._malformedFrames++;
					if (this._malformedFrames <= MALFORMED_FRAMES_LOG_CAP) {
						const preview = message.data.length > 80 ? `${message.data.slice(0, 80)}…` : message.data;
						this._logService.warn(`${LOG_PREFIX} Malformed relay frame #${this._malformedFrames} (len=${message.data.length}): ${preview}`, error);
					}
					if (this._malformedFrames > MALFORMED_FRAMES_FORCE_CLOSE_THRESHOLD) {
						void this._connector.disconnect(this._connectionId);
					}
				}
			}
		}));
		this._register(this._connector.onDidRelayActivity(connectionId => {
			if (connectionId === this._connectionId) {
				this._onDidReceiveData.fire();
			}
		}));
		this._register(this._connector.onDidRelayClose(connectionId => {
			if (connectionId === this._connectionId) {
				this._onClose.fire();
			}
		}));
	}

	send(message: ProtocolMessage | AhpServerNotification | JsonRpcResponse): void {
		void this._connector.relaySend(this._connectionId, JSON.stringify(message));
	}

	override dispose(): void {
		void this._connector.disconnect(this._connectionId);
		super.dispose();
	}
}

function createManagementClient(
	devTunnels: IDevTunnelsWeb,
	token: string,
	authProvider: 'github' | 'microsoft',
	headers: Record<string, string>,
): IDevTunnelsWebManagementClient {
	const authorization = authProvider === 'github' ? `github ${token}` : `Bearer ${token}`;
	const client = new devTunnels.TunnelManagementHttpClient(
		'vscode-sessions',
		devTunnels.ManagementApiVersions.Version20230927preview,
		async () => authorization,
	);
	client.additionalRequestHeaders = headers;
	return client;
}
