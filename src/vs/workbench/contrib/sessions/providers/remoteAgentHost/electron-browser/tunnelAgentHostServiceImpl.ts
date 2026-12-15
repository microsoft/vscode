/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { derived, IObservable, observableSignalFromEvent } from '../../../../../../base/common/observable.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { ProxyChannel } from '../../../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../../../nls.js';
import { IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, getEntryAddress, type IRemoteAgentHostConnectOptions, type IRemoteAgentHostConnectionFactory, type IRemoteAgentHostCreatedConnection, type IRemoteAgentHostEntry } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import {
	isTunnelGatewaySelectionRejectedError,
	isTunnelNotFoundError,
	ITunnelAgentHostService,
	TUNNEL_ADDRESS_PREFIX,
	TUNNEL_AGENT_HOST_CHANNEL,
	TUNNEL_GATEWAY_MIN_PROTOCOL_VERSION,
	TUNNEL_MIN_PROTOCOL_VERSION,
	TunnelAgentHostsSettingId,
	TunnelAuthenticationRequiredError,
	type ICachedTunnel,
	type ITunnelAgentHostMainService,
	type ITunnelConnectResult,
	type ITunnelGatewayInventory,
	type ITunnelGatewaySelection,
	type ITunnelGatewaySelectionSession,
	type ITunnelInfo,
	type ITunnelDiscoveryOptions,
	type ITunnelVisibility,
	type TunnelAutoConnectMode,
	type TunnelGatewayServerType,
	TUNNEL_DISCOVERY_UNAUTHORIZED,
} from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { AhpJsonlLogger } from '../../../../../../platform/agentHost/common/ahpJsonlLogger.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { traceConnectionOperation } from '../../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { AgentHostAhpJsonlLoggingSettingId } from '../../../../../../platform/agentHost/common/agentService.js';
import {
	resolveGatewaySelection,
	selectGatewayFallbackAfterRejection,
	TunnelFailoverTracker,
} from '../../../../../../platform/agentHost/common/tunnelGatewaySelection.js';
import { AgentHostProtocolClient } from '../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { agentsWindowAgentHostClientInfo } from '../../../../../../platform/agentHost/common/agentHostClientInfo.js';
import { ReconnectingRelayTransport, type IRelayConnectionHandle } from '../../../../../../platform/agentHost/common/relayTransport.js';
import { NonReconnectableTransportError } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { TunnelAgentHostStorage } from '../browser/tunnelAgentHostStorage.js';

export {
	type IGatewaySelectionRequest,
	resolveGatewaySelection,
	selectDedicatedGatewayFallback,
	selectEditorGatewayEndpoint,
	selectGatewayFallbackAfterRejection,
	shouldNotifyTunnelFailover,
	TunnelFailoverTracker,
} from '../../../../../../platform/agentHost/common/tunnelGatewaySelection.js';

const LOG_PREFIX = '[TunnelAgentHost]';

/** A tunnel access token and the account it belongs to. */
interface ITunnelAuth {
	readonly token: string;
	readonly provider: 'github' | 'microsoft';
	readonly accountId: string;
}

/** Whether `selection` picked a live `editor` endpoint out of `inventory`. */
function isEditorGatewaySelection(selection: ITunnelGatewaySelection, inventory: ITunnelGatewayInventory): boolean {
	return hasKey(selection, { instanceId: true })
		&& inventory.endpoints.some(endpoint => endpoint.instanceId === selection.instanceId && endpoint.type === 'editor');
}

class TunnelConnectionFactory extends Disposable implements IRemoteAgentHostConnectionFactory {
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

/**
 * Renderer-side implementation of {@link ITunnelAgentHostService} that
 * delegates tunnel SDK operations to the shared process via IPC, then
 * registers connections with the renderer-local {@link IRemoteAgentHostService}.
 */
export class TunnelAgentHostService extends Disposable implements ITunnelAgentHostService {
	declare readonly _serviceBrand: undefined;

	private readonly _mainService: ITunnelAgentHostMainService;
	private readonly _storage: TunnelAgentHostStorage;
	private readonly _connectionFactory: TunnelConnectionFactory;

	readonly onDidChangeTunnels: Event<void>;

	/** Tracks which auth provider was last used successfully. */
	private _lastAuthProvider: 'github' | 'microsoft' | undefined;

	/**
	 * The account that {@link signIn} last created a session for, by provider. Its session takes
	 * precedence over other accounts' sessions with the tunnel scopes, which the service may reject.
	 * Relay reconnects keep the account that their connection was established with.
	 */
	private readonly _signedInAccounts = new Map<'github' | 'microsoft', string>();

	/** See {@link TunnelFailoverTracker}. */
	private readonly _failoverTracker = new TunnelFailoverTracker();

	/** The server type of each tunnel's latest gateway selection, including relay reconnects. */
	private readonly _selectedServerTypes = new Map<string, TunnelGatewayServerType | 'unknown'>();

	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IProductService private readonly _productService: IProductService,
		@IStorageService private readonly _storageService: IStorageService,
		@IEnvironmentService private readonly _environmentService: IEnvironmentService,
		@IRemoteAgentHostLocationPreferenceService private readonly _locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
	) {
		super();

		this._mainService = ProxyChannel.toService<ITunnelAgentHostMainService>(
			sharedProcessService.getChannel(TUNNEL_AGENT_HOST_CHANNEL),
		);
		this._storage = this._register(new TunnelAgentHostStorage(this._storageService));
		this.onDidChangeTunnels = this._storage.onDidChangeTunnels;
		this._connectionFactory = this._register(new TunnelConnectionFactory(
			this._storage,
			(entry, authProvider, options) => this._createConnection(entry, authProvider, options),
		));
		this._register(this._remoteAgentHostService.registerConnectionFactory(this._connectionFactory));
	}

	async listTunnels(options?: ITunnelDiscoveryOptions): Promise<ITunnelInfo[]> {
		if (!this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)) {
			return [];
		}

		const silent = options?.silent ?? false;
		const auth = await traceConnectionOperation(options?.onDiagnostic, 'discovery.authentication', async () => {
			const auth = options?.authProvider
				? await this._getTokenForProvider(options.authProvider, silent)
				: await this._getToken(silent);
			if (!auth) {
				if (silent) {
					this._logService.debug(`${LOG_PREFIX} No cached token available for silent tunnel enumeration`);
				} else {
					this._logService.warn(`${LOG_PREFIX} No auth token available for tunnel enumeration`);
				}
				const authProvider = options?.authProvider ?? this._lastAuthProvider
					?? (['github', 'microsoft'] as const).find(provider => this._getScopesForProvider(provider).length > 0);
				if (authProvider && this._getScopesForProvider(authProvider).length > 0) {
					throw new TunnelAuthenticationRequiredError(authProvider);
				}
				throw new Error(localize('tunnelAgentHost.noAuthentication', "No authentication is available to enumerate tunnels."));
			}
			return auth;
		});

		const additionalNames = this._configurationService.getValue<string[]>(TunnelAgentHostsSettingId) ?? [];
		return traceConnectionOperation(options?.onDiagnostic, 'discovery.enumeration', async () => {
			try {
				return await this._mainService.listTunnels(auth.token, auth.provider, additionalNames.length > 0 ? additionalNames : undefined);
			} catch (error) {
				if (error instanceof Error && error.name === TUNNEL_DISCOVERY_UNAUTHORIZED) {
					throw new TunnelAuthenticationRequiredError(auth.provider);
				}
				throw error;
			}
		});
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
		const address = getEntryAddress(entry);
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
		const auth = authProvider
			? await this._getTokenForProvider(authProvider, !options.userInitiated)
			: await this._getToken(!options.userInitiated);
		if (!auth) {
			throw new NonReconnectableTransportError('No cached authentication available to connect the tunnel.');
		}

		let result: ITunnelConnectResult;
		let editorFallback = false;
		try {
			const session = await this._mainService.prepareSelection(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
			if (session) {
				const selection = await resolveGatewaySelection(this._locationPreferenceService, this._dialogService, {
					hostKey: getEntryAddress(entry),
					hostLabel: tunnel.name,
					productName: this._productService.nameShort,
					inventory: session.inventory,
					userInitiated: options.userInitiated || this.getAutoConnectMode(tunnel) === 'prompt',
				});
				if (!selection) {
					await this._mainService.cancelSelection(session.selectionId);
					throw new NonReconnectableTransportError('Tunnel agent host selection requires user interaction.');
				}
				const completed = await this._completeSelectionWithFallback(auth, tunnel, session, selection);
				result = completed.result;
				editorFallback = completed.editorFallback;
			} else {
				result = await this._mainService.connect(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
			}
		} catch (err) {
			if (isTunnelNotFoundError(err)) {
				throw new NonReconnectableTransportError(err.message);
			}
			throw err;
		}
		this._selectedServerTypes.set(result.address, result.selected.serverType);

		try {
			const ahpLoggingEnabled = !!this._configurationService.getValue<boolean>(AgentHostAhpJsonlLoggingSettingId);
			let useSeedConnection = true;
			const establish = async (): Promise<IRelayConnectionHandle> => {
				if (useSeedConnection) {
					useSeedConnection = false;
					return { connectionId: result.connectionId };
				}
				return this._establishBackgroundRelay(tunnel, auth.provider, auth.accountId);
			};
			const connection = this._instantiationService.createInstance(
				AgentHostProtocolClient,
				result.address,
				() => new ReconnectingRelayTransport(
					establish,
					this._mainService,
					activeConnectionId => ahpLoggingEnabled ? this._instantiationService.createInstance(
						AhpJsonlLogger,
						{ logsHome: this._environmentService.logsHome, logId: address, connectionId: activeConnectionId, transport: 'tunnel' },
					) : undefined,
					this._logService,
					LOG_PREFIX,
					AgentHostClientConnectionKind.DevTunnel,
				),
				{ clientInfo: agentsWindowAgentHostClientInfo, acceptSecondaryAssignmentContext: true },
			);
			return {
				connection,
				transportDisposable: this._createTransportDisposable(result, options.userInitiated, editorFallback),
			};
		} catch (err) {
			this._mainService.disconnect(result.connectionId).catch(() => { /* best effort */ });
			throw err;
		}
	}

	private _createTransportDisposable(result: ITunnelConnectResult, userInitiated: boolean, editorFallback: boolean): IDisposable {
		const listener = this._remoteAgentHostService.onDidChangeConnections(() => {
			const status = this._remoteAgentHostService.connections.find(connection => connection.address === result.address)?.status;
			if (RemoteAgentHostConnectionStatus.isConnected(status)) {
				listener.dispose();
				this._notifyIfTunnelFailover(result, { userInitiated }, editorFallback);
			} else if (!status || RemoteAgentHostConnectionStatus.isIncompatible(status)) {
				listener.dispose();
			}
		});
		return toDisposable(() => {
			listener.dispose();
			this._mainService.disconnect(result.connectionId).catch(() => { /* best effort */ });
		});
	}

	private async _establishBackgroundRelay(tunnel: ITunnelInfo, authProvider: 'github' | 'microsoft', accountId: string): Promise<IRelayConnectionHandle> {
		// Resolve a current cached token per attempt; reconnects must never prompt.
		const auth = await this._getTokenForProvider(authProvider, true, accountId);
		if (!auth) {
			throw new NonReconnectableTransportError('No cached authentication available to reconnect the tunnel.');
		}

		try {
			const session = await this._mainService.prepareSelection(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
			let result: ITunnelConnectResult;
			if (session) {
				const selection = await resolveGatewaySelection(this._locationPreferenceService, this._dialogService, {
					hostKey: `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`,
					hostLabel: tunnel.name,
					productName: this._productService.nameShort,
					inventory: session.inventory,
					userInitiated: false,
				});
				if (!selection) {
					await this._mainService.cancelSelection(session.selectionId);
					throw new NonReconnectableTransportError('Tunnel agent host selection requires user interaction.');
				}
				result = (await this._completeSelectionWithFallback(auth, tunnel, session, selection)).result;
			} else {
				result = await this._mainService.connect(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
			}
			this._selectedServerTypes.set(result.address, result.selected.serverType);

			const connectionId = result.connectionId;
			return {
				connectionId,
				close: () => this._mainService.disconnect(connectionId),
			};
		} catch (err) {
			if (isTunnelNotFoundError(err)) {
				throw new NonReconnectableTransportError(err.message);
			}
			throw err;
		}
	}

	/**
	 * Send `selection` over the prepared gateway session and, if the gateway
	 * *rejects* it, transparently retry once using a fresh inventory.
	 *
	 * A rejection (see {@link isTunnelGatewaySelectionRejectedError}) is the
	 * one failure that proves the tunnel itself is healthy: the CLI answered,
	 * it simply could not hand us the endpoint we asked for because that
	 * agent host is no longer alive. Its registry entry can outlive it (the
	 * entry is only pruned once the owning PID dies, which a crashed or
	 * detached editor agent host may not do promptly), so the inventory keeps
	 * advertising it and every reconnect would otherwise pick it again and
	 * fail — the connection stays down for the whole backoff window instead
	 * of failing over. Undelegated tunnels can fail over to a dedicated host
	 * within the same attempt; delegated tunnels retry only their bound editor
	 * host, which prevents creating an orphaned dedicated host.
	 *
	 * Every other failure means the tunnel is unreachable, and is rethrown so
	 * the caller keeps retrying the same destination and selection unchanged.
	 * The stored location preference is never mutated by a fallback, so the
	 * editor host is preferred again as soon as it is back.
	 */
	private async _completeSelectionWithFallback(
		auth: { readonly token: string; readonly provider: 'github' | 'microsoft' },
		tunnel: ITunnelInfo,
		session: ITunnelGatewaySelectionSession,
		selection: ITunnelGatewaySelection,
	): Promise<{ readonly result: ITunnelConnectResult; readonly editorFallback: boolean }> {
		try {
			return { result: await this._mainService.completeSelection(session.selectionId, selection), editorFallback: false };
		} catch (err) {
			if (!isTunnelGatewaySelectionRejectedError(err)) {
				throw err;
			}
			const wasEditor = isEditorGatewaySelection(selection, session.inventory);
			this._logService.warn(`${LOG_PREFIX} Gateway rejected the selected agent host for tunnel '${tunnel.name}', retrying an allowed agent host: ${err instanceof Error ? err.message : String(err)}`);

			// The rejected attempt consumed the gateway socket, so a fresh
			// session is needed — which also yields a fresh inventory to pick
			// the fallback from.
			const retry = await this._mainService.prepareSelection(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
			if (!retry) {
				throw err;
			}
			const fallback = selectGatewayFallbackAfterRejection(selection, retry.inventory);
			if (!fallback) {
				await this._mainService.cancelSelection(retry.selectionId);
				throw err;
			}
			const result = await this._mainService.completeSelection(retry.selectionId, fallback);
			return { result, editorFallback: wasEditor && result.selected.serverType === 'standalone' };
		}
	}

	/**
	 * After the service reports a successful connection, compare
	 * the newly selected endpoint's server type against the last one
	 * successfully registered for this tunnel's stable address and, if this
	 * was a silent editor → standalone failover, show a single informational
	 * notification. Delegates the retention + decision to
	 * {@link TunnelFailoverTracker}, which always records this connection
	 * for future comparisons regardless of whether a notification was shown.
	 *
	 * `editorFallback` reports that {@link _completeSelectionWithFallback}
	 * already performed the substitution within this very attempt, which
	 * notifies on its own — see {@link shouldNotifyTunnelFailover}.
	 */
	private _notifyIfTunnelFailover(result: ITunnelConnectResult, options: { readonly userInitiated?: boolean } | undefined, editorFallback: boolean): void {
		const userInitiated = options?.userInitiated ?? true;
		const shouldNotify = this._failoverTracker.recordAndShouldNotify(result.address, result.selected.serverType, userInitiated, editorFallback);
		if (shouldNotify) {
			this._notificationService.notify({
				severity: Severity.Info,
				// The in-attempt fallback can happen on a first connect too,
				// where nothing was interrupted and nothing was reconnected.
				message: editorFallback
					? localize(
						'tunnelAgentHostRejectedEditorNotification',
						"The editor agent host is no longer running. Connected to a dedicated agent host instead.",
					)
					: localize(
						'tunnelAgentHostFailoverNotification',
						"The editor agent host exited. Reconnected to a dedicated agent host. In-progress work may have been interrupted.",
					),
			});
		}
	}

	readonly canDeleteTunnels = true;

	async deleteTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): Promise<void> {
		const auth = authProvider ? await this._getTokenForProvider(authProvider, false) : await this._getToken(false);
		if (!auth) {
			throw new Error('No authentication available');
		}

		this._logService.info(`${LOG_PREFIX} Deleting tunnel '${tunnel.name}' (${tunnel.tunnelId})`);
		await this._mainService.deleteTunnel(auth.token, auth.provider, tunnel.tunnelId, tunnel.clusterId);
		this.removeCachedTunnel(tunnel.tunnelId);
	}

	async disconnect(address: string): Promise<void> {
		this._connectionFactory.unstageTunnel(address);
		await this._remoteAgentHostService.removeRemoteAgentHost(address);
	}

	getSelectedServerType(address: string): TunnelGatewayServerType | 'unknown' | undefined {
		return this._selectedServerTypes.get(address);
	}

	/**
	 * Get an auth token, trying cached sessions first (silent),
	 * then prompting interactively if `silent` is false.
	 */
	private async _getToken(silent: boolean): Promise<ITunnelAuth | undefined> {
		// Try the last known provider first
		if (this._lastAuthProvider) {
			const result = await this._getTokenForProvider(this._lastAuthProvider, silent);
			if (result) {
				return result;
			}
		}

		// Try both providers silently
		for (const provider of ['github', 'microsoft'] as const) {
			if (provider === this._lastAuthProvider) {
				continue; // Already tried above
			}
			const result = await this._getTokenForProvider(provider, true);
			if (result) {
				return result;
			}
		}

		// If not silent, we would need the caller to prompt for provider selection.
		// Return undefined — the caller (promptToConnectViaTunnel) handles the interactive flow.
		return undefined;
	}

	private _getScopesForProvider(provider: 'github' | 'microsoft'): string[] {
		const config = this._productService.tunnelApplicationConfig?.authenticationProviders;
		return config?.[provider]?.scopes ?? [];
	}

	/**
	 * Get a token for a specific auth provider.
	 * @param provider The auth provider to use.
	 * @param silent If true, only try cached sessions. If false, prompt the user.
	 * @param accountId The account whose session to prefer, such as the one a connection was established with.
	 */
	private async _getTokenForProvider(
		provider: 'github' | 'microsoft',
		silent: boolean,
		accountId?: string,
	): Promise<ITunnelAuth | undefined> {
		const providerId = provider;
		const scopes = this._getScopesForProvider(provider);
		if (scopes.length === 0) {
			return undefined;
		}

		try {
			// Fall back to the session whose scopes are the smallest superset of the requested ones
			const findSupersetSession = async (account?: string) => {
				const allSessions = await this._authenticationService.getSessions(providerId, undefined, {}, true);
				const requestedSet = new Set(scopes);
				let bestSession: typeof allSessions[number] | undefined;
				let bestExtra = Infinity;
				for (const session of allSessions) {
					if (account !== undefined && session.account.id !== account) {
						continue;
					}
					const sessionScopes = new Set(session.scopes);
					let isSuperset = true;
					for (const scope of requestedSet) {
						if (!sessionScopes.has(scope)) {
							isSuperset = false;
							break;
						}
					}
					if (isSuperset) {
						const extra = sessionScopes.size - requestedSet.size;
						if (extra < bestExtra) {
							bestExtra = extra;
							bestSession = session;
						}
					}
				}
				return bestSession;
			};

			// Try exact scope match first
			let sessions = await this._authenticationService.getSessions(providerId, scopes, {}, true);
			const preferredSession = sessions.find(session => session.account.id === accountId)
				?? (accountId !== undefined ? await findSupersetSession(accountId) : undefined)
				?? sessions.find(session => session.account.id === this._signedInAccounts.get(provider));
			if (preferredSession) {
				sessions = [preferredSession];
			}

			if (sessions.length === 0) {
				const bestSession = await findSupersetSession();
				if (bestSession) {
					sessions = [bestSession];
				}
			}

			// Interactive fallback: create a new session
			if (sessions.length === 0 && !silent) {
				const session = await this._authenticationService.createSession(providerId, scopes, { activateImmediate: true });
				sessions = [session];
			}

			if (sessions.length > 0) {
				const token = sessions[0].accessToken;
				if (token) {
					this._lastAuthProvider = provider;
					return { token, provider, accountId: sessions[0].account.id };
				}
			}
		} catch (err) {
			this._logService.debug(`${LOG_PREFIX} Failed to get ${provider} token: ${err}`);
		}
		return undefined;
	}

	async getAuthProvider(options?: { silent?: boolean }): Promise<'github' | 'microsoft' | undefined> {
		const result = await this._getToken(options?.silent ?? true);
		return result?.provider;
	}

	async signIn(authProvider: 'github' | 'microsoft'): Promise<void> {
		if (!this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)
			|| this._configurationService.getValue<boolean>('chat.disableAIFeatures')) {
			throw new Error(localize('tunnelAgentHost.disabled', "Remote agent hosts are disabled."));
		}
		const scopes = this._getScopesForProvider(authProvider);
		if (!scopes.length) {
			throw new Error(localize('tunnelAgentHost.authenticationUnsupported', "Tunnel sign-in is not supported by this application."));
		}
		try {
			const session = await this._authenticationService.createSession(authProvider, scopes, { activateImmediate: true });
			this._signedInAccounts.set(authProvider, session.account.id);
			this._lastAuthProvider = authProvider;
		} catch (error) {
			// GitHub Authentication documents this cancellation shape across the extension-host boundary.
			if (authProvider === 'github' && (error === 'Cancelled' || error instanceof Error && error.message === 'Cancelled')) {
				throw new CancellationError();
			}
			throw error;
		}
	}

	getCachedTunnels(): ICachedTunnel[] {
		return this._storage.getCachedTunnels();
	}

	cacheTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): void {
		this._storage.cacheTunnel({ tunnelId: tunnel.tunnelId, clusterId: tunnel.clusterId, name: tunnel.name, protocolVersion: tunnel.protocolVersion, authProvider });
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
}
