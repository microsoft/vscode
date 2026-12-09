/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import * as nls from '../../../../../nls.js';
import { IRemoteAgentHostService, RemoteAgentHostAutoConnectSettingId, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IGitHubEnvironmentDevTunnelService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { isTunnelHosted, ITunnelAgentHostService, TUNNEL_ADDRESS_PREFIX, TUNNEL_MIN_PROTOCOL_VERSION, type ITunnelInfo } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IRemoteTunnelService, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { AuthenticationSessionsChangeEvent, IAuthenticationService } from '../../../../../workbench/services/authentication/common/authentication.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { logTunnelConnectAttempt, logTunnelConnectResolved, logTunnelDiscoveryResult, TunnelDiscoveryTrigger } from '../../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { IConnectionDiagnosticsService } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/connectionDiagnostics.js';
import { IRemoteAgentHostSessionsProviderConfig, RemoteAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { watchForIncompatibleNotifications } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteHostOptions.js';

/** Minimum interval between silent status checks (5 minutes). */
const STATUS_CHECK_INTERVAL = 5 * 60 * 1000;
/** The tunnel this computer last hosted, so it stays identifiable while remote connections are off. */
const LOCAL_TUNNEL_ID_KEY = 'tunnelAgentHost.localTunnelId';
/** Tunnels kept from connecting automatically because they are shared next to GitHub environments. */
const PAIRED_TUNNEL_SUPPRESSIONS_KEY = 'tunnelAgentHost.pairedTunnelSuppressions';

export class TunnelAgentHostContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.tunnelAgentHostContribution';

	protected get isWebPlatform(): boolean { return isWeb; }

	private readonly _providerStores = this._register(new DisposableMap<string /* address */, DisposableStore>());
	private readonly _providerInstances = new Map<string, RemoteAgentHostSessionsProvider>();
	private readonly _pendingConnects = new Map<string, Promise<void>>();
	private _lastStatusCheck = 0;
	/** Sequence number of the latest started discovery. */
	private _lastStartedDiscovery = 0;
	/** Sequence number of the newest discovery whose result was applied. */
	private _lastAppliedDiscovery = 0;
	private readonly _hostedTunnelSuppressions = new Set<string>();
	private _remoteTunnelStatus: TunnelStatus = { type: 'uninitialized' };
	private _hasReceivedRemoteTunnelStatus = false;
	private _remoteTunnelStatusVersion = 0;
	private readonly _localTunnelId = observableValue<string | undefined>(this, undefined);
	/**
	 * `false` until the first {@link _silentStatusCheck} resolves. Until then
	 * we keep newly-created providers in the `Connecting` state so the picker
	 * doesn't briefly show every cached tunnel as "Offline" on startup.
	 */
	private _initialStatusChecked = false;

	private readonly _wiredAddresses = new Set<string>();

	constructor(
		@ITunnelAgentHostService private readonly _tunnelService: ITunnelAgentHostService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ILogService private readonly _logService: ILogService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IHostService private readonly _hostService: IHostService,
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
		@IStorageService private readonly _storageService: IStorageService,
		@IAgentHostFilterService agentHostFilterService: IAgentHostFilterService,
		@IConnectionDiagnosticsService private readonly _diagnosticsService: IConnectionDiagnosticsService,
		@IGitHubEnvironmentDevTunnelService private readonly _devTunnelSharing: IGitHubEnvironmentDevTunnelService,
	) {
		super();

		this._localTunnelId.set(this._storageService.get(LOCAL_TUNNEL_ID_KEY, StorageScope.APPLICATION), undefined);
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, LOCAL_TUNNEL_ID_KEY, this._store)(() => {
			this._localTunnelId.set(this._storageService.get(LOCAL_TUNNEL_ID_KEY, StorageScope.APPLICATION), undefined);
			this._syncHostedTunnelSuppression();
		}));
		this._syncHostedTunnelSuppression();
		// Create providers for cached tunnels
		this._reconcileProviders();
		this._register(autorun(reader => this._syncPairedTunnelSuppression(this._devTunnelSharing.pairedTunnelIds.read(reader), this._devTunnelSharing.tunnelIds.read(reader))));
		// A paired tunnel the user connects stays connected until it disconnects.
		this._register(Event.any(this._remoteAgentHostService.onDidChangeConnections, this._remoteAgentHostService.onDidChangePendingConnections)(() => {
			this._syncPairedTunnelSuppression(this._devTunnelSharing.pairedTunnelIds.get(), this._devTunnelSharing.tunnelIds.get());
		}));
		this._register(this._devTunnelSharing.registerKeepTunnelHandler((_address, tunnelId) => void this._connectKeptTunnel(tunnelId)));

		// Plug our silent status check into the shared host picker UX so
		// the user-triggered "Re-discover hosts" action runs the same
		// discovery routine.
		this._register(agentHostFilterService.registerDiscoveryHandler(() => this._silentStatusCheck()));

		// Update connection statuses when connections change
		this._register(this._remoteAgentHostService.onDidChangeConnections(() => {
			this._updateConnectionStatuses();
			this._wireConnections();
		}));
		if (this.isWebPlatform) {
			this._register(this._remoteAgentHostService.onDidChangePendingConnections(() => this._updateConnectionStatuses()));
		}

		// Reconcile providers when the tunnel cache changes
		this._register(this._tunnelService.onDidChangeTunnels(() => {
			this._syncHostedTunnelSuppression();
			this._reconcileProviders();
		}));

		this._register(this._remoteTunnelService.onDidChangeTunnelStatus(status => {
			this._hasReceivedRemoteTunnelStatus = true;
			this._remoteTunnelStatus = status;
			this._remoteTunnelStatusVersion++;
			this._rememberLocalTunnel(status);
			this._syncHostedTunnelSuppression();
			void this._silentStatusCheck();
		}));
		void this._loadRemoteTunnelStatus();

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(RemoteAgentHostsEnabledSettingId)) {
				this._reconcileProviders();
			}
		}));

		// Re-run discovery when a GitHub session becomes available,
		// and tear down tunnel state bound to that provider if its session
		// is removed.
		this._register(this._authenticationService.onDidChangeSessions(e => {
			if (e.providerId !== 'github') {
				return;
			}
			this._handleSessionsChange(e);
		}));

		this._register(this._hostService.onDidChangeFocus(focused => {
			if (focused) {
				void this._silentStatusCheck();
				this._requestServiceReconnects();
			}
		}));

		// Silently check status of cached tunnels on startup. Routed
		// through the filter service's `rediscover` so the host pill
		// pulses while the initial automatic discovery is in flight,
		// then switches to a static label once we know what hosts exist.
		agentHostFilterService.rediscover('automatic');
	}

	/**
	 * Called by the workspace picker when it opens. Silently re-checks
	 * tunnel statuses if more than 5 minutes have elapsed since the last check.
	 */
	async checkTunnelStatuses(): Promise<void> {
		if (Date.now() - this._lastStatusCheck < STATUS_CHECK_INTERVAL) {
			return;
		}
		await this._silentStatusCheck();
	}

	// -- Provider management --

	private _reconcileProviders(): void {
		const enabled = this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId);
		const cached = enabled ? this._getProviderTunnels() : [];
		const desiredAddresses = new Set(cached.map(t => `${TUNNEL_ADDRESS_PREFIX}${t.tunnelId}`));

		// Remove providers no longer cached
		for (const [address] of this._providerStores) {
			if (!desiredAddresses.has(address)) {
				this._providerStores.deleteAndDispose(address);
				this._providerInstances.delete(address);
			}
		}

		// Add providers for cached tunnels
		for (const tunnel of cached) {
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			if (!this._providerStores.has(address)) {
				this._createProvider(address, tunnel.name);
			} else {
				// Discovery can rename a cached tunnel; workspace labels come from the provider label.
				this._providerInstances.get(address)?.setLabel(tunnel.name);
			}
		}
	}

	private _getProviderTunnels() {
		return this._tunnelService.getCachedTunnels().filter(tunnel => !this._tunnelService.isTunnelDismissed(tunnel.tunnelId));
	}

	private _isHostedTunnel(tunnel: Pick<ITunnelInfo, 'tunnelId' | 'name'>): boolean {
		const info = this._remoteTunnelStatus.type === 'connected' ? this._remoteTunnelStatus.info : undefined;
		return !!info && (info.tunnelId ? isTunnelHosted(info, tunnel) : tunnel.tunnelId === this._localTunnelId.get());
	}

	/** Whether the tunnel belongs to this computer, either hosted now or remembered from earlier sharing. */
	private _isLocalTunnel(tunnel: Pick<ITunnelInfo, 'tunnelId' | 'name'>): boolean {
		return this._isHostedTunnel(tunnel) || tunnel.tunnelId === this._localTunnelId.get();
	}

	private async _loadRemoteTunnelStatus(): Promise<void> {
		const status = await this._remoteTunnelService.getTunnelStatus();
		if (!this._hasReceivedRemoteTunnelStatus) {
			this._remoteTunnelStatus = status;
			this._remoteTunnelStatusVersion++;
		}
		this._rememberLocalTunnel(this._remoteTunnelStatus);
		this._syncHostedTunnelSuppression();
		if (this._remoteTunnelStatus.type === 'connected' && !this._remoteTunnelStatus.info.tunnelId) {
			void this._silentStatusCheck();
		}
	}

	/** Remember the hosted tunnel across sharing restarts. */
	private _rememberLocalTunnel(status: TunnelStatus, discovered?: readonly ITunnelInfo[]): void {
		if (status.type !== 'connected') {
			return;
		}
		let tunnelId = status.info.tunnelId;
		if (!tunnelId && discovered) {
			const matches = discovered.filter(tunnel => isTunnelHosted(status.info, tunnel));
			if (matches.length === 1) {
				tunnelId = matches[0].tunnelId;
			}
		}
		if (tunnelId && tunnelId !== this._localTunnelId.get()) {
			this._storageService.store(LOCAL_TUNNEL_ID_KEY, tunnelId, StorageScope.APPLICATION, StorageTarget.MACHINE);
			this._localTunnelId.set(tunnelId, undefined);
		}
	}

	/** Keeps this computer's own tunnels from auto-connecting, also after sharing stops. */
	private _syncHostedTunnelSuppression(): void {
		const hostedTunnelIds = new Set<string>();
		for (const tunnel of this._tunnelService.getCachedTunnels()) {
			if (!this._isLocalTunnel(tunnel)) {
				continue;
			}
			hostedTunnelIds.add(tunnel.tunnelId);
			if (!this._tunnelService.isAutoConnectSuppressed(tunnel.tunnelId)) {
				this._hostedTunnelSuppressions.add(tunnel.tunnelId);
				this._tunnelService.suppressAutoConnect(tunnel.tunnelId);
			}
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			const provider = this._providerInstances.get(address);
			if (provider) {
				this._unpublishLocalTunnel(address, provider);
			}
			if (this._remoteAgentHostService.connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status))) {
				void this._tunnelService.disconnect(address);
			}
		}
		for (const tunnelId of this._hostedTunnelSuppressions) {
			if (!hostedTunnelIds.has(tunnelId)) {
				this._hostedTunnelSuppressions.delete(tunnelId);
				this._tunnelService.clearAutoConnectSuppression(tunnelId);
			}
		}
	}

	/**
	 * Keeps tunnels shared next to GitHub environments from connecting automatically, and hidden ones from listing their
	 * cached sessions, since their environments list them, until the user keeps a tunnel when disconnecting its environment.
	 * Suppression removes a tunnel's connection, so a tunnel the user connects is suppressed only once it disconnects.
	 */
	private _syncPairedTunnelSuppression(pairedTunnelIds: ReadonlySet<string>, hiddenTunnelIds: ReadonlySet<string>): void {
		// Persisted with the suppressions themselves, so a decision made after a reload still clears them.
		const stored = this._storageService.getObject<unknown[]>(PAIRED_TUNNEL_SUPPRESSIONS_KEY, StorageScope.APPLICATION, []);
		const suppressions = new Set(Array.isArray(stored) ? stored.filter((tunnelId): tunnelId is string => typeof tunnelId === 'string') : []);
		let changed = false;
		for (const tunnelId of pairedTunnelIds) {
			if (!this._tunnelService.isAutoConnectSuppressed(tunnelId) && !this._isConnectedOrConnectingByUser(`${TUNNEL_ADDRESS_PREFIX}${tunnelId}`)) {
				if (!suppressions.has(tunnelId)) {
					suppressions.add(tunnelId);
					changed = true;
				}
				this._tunnelService.suppressAutoConnect(tunnelId);
			}
		}
		for (const tunnelId of hiddenTunnelIds) {
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnelId}`;
			if (!this._remoteAgentHostService.connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status))) {
				this._providerInstances.get(address)?.unpublishCachedSessions();
			}
		}
		for (const tunnelId of [...suppressions]) {
			if (!pairedTunnelIds.has(tunnelId)) {
				suppressions.delete(tunnelId);
				changed = true;
				if (!this._hostedTunnelSuppressions.has(tunnelId)) {
					this._tunnelService.clearAutoConnectSuppression(tunnelId);
				}
			}
		}
		if (changed) {
			if (suppressions.size) {
				this._storageService.store(PAIRED_TUNNEL_SUPPRESSIONS_KEY, [...suppressions], StorageScope.APPLICATION, StorageTarget.MACHINE);
			} else {
				this._storageService.remove(PAIRED_TUNNEL_SUPPRESSIONS_KEY, StorageScope.APPLICATION);
			}
		}
	}

	private _isConnectedOrConnectingByUser(address: string): boolean {
		return this._remoteAgentHostService.connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status))
			|| this._remoteAgentHostService.pendingConnections.some(pending => pending.address === address && pending.userInitiated);
	}

	/** Connects a tunnel the user kept when disconnecting the GitHub environment it was shared next to. */
	private async _connectKeptTunnel(tunnelId: string): Promise<void> {
		try {
			if (!this._tunnelService.getCachedTunnels().some(tunnel => tunnel.tunnelId === tunnelId)) {
				// Discovery may not have seen the tunnel yet. It is shared with the GitHub account of the environment.
				const tunnel = (await this._tunnelService.listTunnels({ authProvider: 'github', silent: true })).find(tunnel => tunnel.tunnelId === tunnelId);
				if (!tunnel) {
					this._logService.warn(`[TunnelAgentHost] The kept Dev Tunnel ${tunnelId} was not found`);
					return;
				}
				this._tunnelService.cacheTunnel(tunnel, 'github');
			}
			await this._connectTunnel(`${TUNNEL_ADDRESS_PREFIX}${tunnelId}`, { userInitiated: true });
		} catch (error) {
			this._logService.warn(`[TunnelAgentHost] Failed to connect the kept Dev Tunnel ${tunnelId}`, error);
		}
	}

	private _createProvider(address: string, name: string): void {
		const store = new DisposableStore();
		const tunnelId = address.slice(TUNNEL_ADDRESS_PREFIX.length);
		const isLocal = derived(this, reader => this._localTunnelId.read(reader) === tunnelId);
		const provider = this._instantiateProvider({
			address,
			name,
			localRegistration: derived(this, reader => isLocal.read(reader) ? 'devTunnel' : undefined),
			// This computer's own tunnel runs sessions directly as This Computer, and a tunnel shared next to a GitHub environment is listed by the environment.
			isVisibleInEnvironmentPicker: derived(this, reader => !isLocal.read(reader) && !this._devTunnelSharing.tunnelIds.read(reader).has(tunnelId)),
			connectOnDemand: () => this._connectTunnel(address, { userInitiated: true }),
			disconnectOnDemand: () => this._disconnectTunnel(address),
			removeOnDemand: () => this._removeTunnel(address),
		});
		if (this._isLocalTunnel({ tunnelId, name })) {
			provider.unpublishCachedSessions();
		}
		// Surface as "Connecting" until the first silent status check determines
		// the real state; otherwise the picker
		// flashes "Offline" for every cached tunnel on startup.
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
		store.add(provider);
		store.add(this._sessionsProvidersService.registerProvider(provider));
		store.add(watchForIncompatibleNotifications(provider, this._instantiationService, this._notificationService));
		this._providerInstances.set(address, provider);
		store.add(toDisposable(() => {
			this._providerInstances.delete(address);
			this._wiredAddresses.delete(address);
		}));
		this._providerStores.set(address, store);
	}

	protected _instantiateProvider(config: IRemoteAgentHostSessionsProviderConfig): RemoteAgentHostSessionsProvider {
		return this._instantiationService.createInstance(RemoteAgentHostSessionsProvider, config);
	}

	// -- Connection status --

	private _updateConnectionStatuses(): void {
		const pending = new Set(this.isWebPlatform ? this._remoteAgentHostService.pendingConnections.map(attempt => attempt.address) : []);
		for (const [address, provider] of this._providerInstances) {
			const connectionInfo = this._remoteAgentHostService.connections.find(c => c.address === address);
			if (pending.has(address) && (!connectionInfo || RemoteAgentHostConnectionStatus.isDisconnected(connectionInfo.status))) {
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
				continue;
			}
			if (connectionInfo) {
				// Service has an entry — its status is authoritative
				// (including incompatible from the WebSocket connect
				// failure path, and connecting/reconnecting/connected from a
				// fresh reconnect after an upgrade).
				provider.setConnectionStatus(connectionInfo.status);
				continue;
			}
			// The service retains incompatible connections for upgrade support.
			if (RemoteAgentHostConnectionStatus.isIncompatible(provider.connectionStatus.get())) {
				continue;
			}
			if (this._pendingConnects.has(address)) {
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
			} else if (!this._initialStatusChecked) {
				// Keep the initial "Connecting" state so the picker doesn't
				// flash "Offline" before the first silent status check runs.
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
			} else {
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
			}
		}
	}

	/**
	 * Wire live connections to their providers so session operations work, and
	 * drop a provider's connection once its transport is gone.
	 */
	private _wireConnections(): void {
		for (const [address, provider] of this._providerInstances) {
			const connectionInfo = this._remoteAgentHostService.connections.find(c => c.address === address);
			const tunnel = this._tunnelService.getCachedTunnels().find(tunnel => `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}` === address);
			if (tunnel && this._isLocalTunnel(tunnel)) {
				this._unpublishLocalTunnel(address, provider);
				if (connectionInfo && RemoteAgentHostConnectionStatus.isConnected(connectionInfo.status)) {
					void this._tunnelService.disconnect(address);
				}
				continue;
			}
			if (connectionInfo && RemoteAgentHostConnectionStatus.isConnected(connectionInfo.status)) {
				const connection = this._remoteAgentHostService.getConnection(address);
				if (connection) {
					provider.setConnection(connection, connectionInfo.defaultDirectory);
					this._wiredAddresses.add(address);
				}
			} else if (this._wiredAddresses.has(address)
				&& !RemoteAgentHostConnectionStatus.isConnecting(connectionInfo?.status)
				&& !RemoteAgentHostConnectionStatus.isReconnecting(connectionInfo?.status)) {
				// Keep the provider live while a replacement transport is connecting or reconnecting.
				this._wiredAddresses.delete(address);
				provider.clearConnection();
			}
		}
	}

	private _unpublishLocalTunnel(address: string, provider: RemoteAgentHostSessionsProvider): void {
		provider.unpublishCachedSessions();
		if (this._wiredAddresses.delete(address)) {
			provider.clearConnection();
		}
	}

	// -- On-demand connection --

	/**
	 * Establish a relay connection to a cached tunnel. Called on demand
	 * when the user invokes the browse action on an online-but-not-connected tunnel.
	 */
	private _connectTunnel(address: string, options: { readonly userInitiated: boolean }): Promise<void> {
		const existing = this._pendingConnects.get(address);
		if (existing) {
			return existing;
		}
		this._diagnosticsService.recordHostAction(address, 'connect', options.userInitiated);

		const tunnelId = address.slice(TUNNEL_ADDRESS_PREFIX.length);
		if (options.userInitiated) {
			this._tunnelService.clearTunnelDismissal(tunnelId);
		}
		const cached = this._tunnelService.getCachedTunnels().find(t => t.tunnelId === tunnelId);
		const attemptStart = Date.now();
		const promise = (async () => {
			let handle: { close(): void } | undefined;
			const timer = options.userInitiated && cached ? setTimeout(() => {
				handle = this._notificationService.notify({
					severity: Severity.Info,
					message: nls.localize('tunnelConnecting', "Connecting to tunnel '{0}'...", cached.name),
					progress: { infinite: true },
				});
			}, 1000) : undefined;

			try {
				if (!cached || this._isHostedTunnel(cached)) {
					return;
				}
				const tunnelInfo: ITunnelInfo = {
					tunnelId: cached.tunnelId,
					clusterId: cached.clusterId,
					name: cached.name,
					tags: [],
					// Legacy cache fallback, not a real capability claim.
					protocolVersion: cached.protocolVersion ?? TUNNEL_MIN_PROTOCOL_VERSION,
					hostConnectionCount: 0,
				};
				await this._tunnelService.connect(tunnelInfo, cached.authProvider, { userInitiated: options.userInitiated });
				logTunnelConnectAttempt(this._telemetryService, { isReconnect: false, attempt: 1, durationMs: Date.now() - attemptStart, success: true });
				logTunnelConnectResolved(this._telemetryService, { isReconnect: false, totalAttempts: 1, totalDurationMs: Date.now() - attemptStart, success: true });
			} catch (err) {
				this._logService.warn(`[TunnelAgentHost] Connect to ${cached?.name ?? address} failed:`, err);
				logTunnelConnectAttempt(this._telemetryService, { isReconnect: false, attempt: 1, durationMs: Date.now() - attemptStart, success: false, errorCategory: 'other' });
				logTunnelConnectResolved(this._telemetryService, { isReconnect: false, totalAttempts: 1, totalDurationMs: Date.now() - attemptStart, success: false });
				throw err;
			} finally {
				if (timer !== undefined) {
					clearTimeout(timer);
				}
				handle?.close();
				this._pendingConnects.delete(address);
				this._updateConnectionStatuses();
			}
		})();

		this._pendingConnects.set(address, promise);
		return promise;
	}

	private async _disconnectTunnel(address: string): Promise<void> {
		this._diagnosticsService.recordHostAction(address, 'disconnect', true);
		if (!this.isWebPlatform) {
			await this._removeTunnel(address);
			return;
		}
		const tunnelId = address.slice(TUNNEL_ADDRESS_PREFIX.length);
		this._tunnelService.suppressAutoConnect(tunnelId);
		await this._tunnelService.disconnect(address);
	}

	private async _removeTunnel(address: string): Promise<void> {
		const tunnelId = address.slice(TUNNEL_ADDRESS_PREFIX.length);
		this._tunnelService.dismissTunnel(tunnelId);
		this._tunnelService.removeCachedTunnel(tunnelId);
		await this._tunnelService.disconnect(address);
	}

	private _requestServiceReconnects(): void {
		if (!this._configurationService.getValue<boolean>(RemoteAgentHostAutoConnectSettingId)) {
			return;
		}
		for (const tunnel of this._tunnelService.getCachedTunnels()) {
			if (this._isLocalTunnel(tunnel) || this._tunnelService.isAutoConnectSuppressed(tunnel.tunnelId)) {
				continue;
			}
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			const status = this._remoteAgentHostService.connections.find(connection => connection.address === address)?.status;
			if (RemoteAgentHostConnectionStatus.isConnected(status)
				|| RemoteAgentHostConnectionStatus.isConnecting(status)
				|| RemoteAgentHostConnectionStatus.isReconnecting(status)
				|| RemoteAgentHostConnectionStatus.isIncompatible(status)) {
				continue;
			}
			this._remoteAgentHostService.reconnect(address, false);
		}
	}

	private _handleSessionsChange(e: { providerId: string; label: string; event: AuthenticationSessionsChangeEvent }): void {
		if ((e.event.removed?.length ?? 0) > 0) {
			for (const tunnel of this._tunnelService.getCachedTunnels()) {
				if (tunnel.authProvider === e.providerId) {
					void this._tunnelService.disconnect(`${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`);
				}
			}
		}
		if ((e.event.added?.length ?? 0) > 0) {
			void this._silentStatusCheck('sessionChange');
		}
	}

	// -- Silent status check --

	private async _silentStatusCheck(trigger?: TunnelDiscoveryTrigger): Promise<void> {
		const resolvedTrigger: TunnelDiscoveryTrigger = trigger ?? (this._initialStatusChecked ? 'rediscover' : 'startup');
		const hostsEnabled = this._configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId);
		const autoConnectEnabled = this._configurationService.getValue<boolean>(RemoteAgentHostAutoConnectSettingId);
		if (!hostsEnabled) {
			this._initialStatusChecked = true;
			this._updateConnectionStatuses();
			logTunnelDiscoveryResult(this._telemetryService, {
				trigger: resolvedTrigger,
				totalFound: 0,
				withActiveHost: 0,
				cachedBefore: this._tunnelService.getCachedTunnels().length,
				autoConnectEnabled,
				hostsEnabled,
				success: true,
			});
			return;
		}

		this._lastStatusCheck = Date.now();
		const cachedBefore = this._tunnelService.getCachedTunnels().length;
		const discoveryId = ++this._lastStartedDiscovery;
		const statusVersion = this._remoteTunnelStatusVersion;

		// Fetch tunnel list silently to check online status
		let onlineTunnels: ITunnelInfo[] | undefined;
		try {
			onlineTunnels = await this._diagnosticsService.trackDiscovery(resolvedTrigger, onDiagnostic => this._tunnelService.listTunnels({ silent: true, onDiagnostic }));
		} catch (error) {
			// No cached token or network error — leave statuses as-is
			this._logService.warn(`[TunnelAgentHost] Discovery failed for trigger '${resolvedTrigger}'; preserving ${cachedBefore} cached tunnel(s): ${error instanceof Error ? error.message : String(error)}`);
			this._initialStatusChecked = true;
			this._updateConnectionStatuses();
			logTunnelDiscoveryResult(this._telemetryService, {
				trigger: resolvedTrigger,
				totalFound: 0,
				withActiveHost: 0,
				cachedBefore,
				autoConnectEnabled,
				hostsEnabled,
				success: false,
			});
			return;
		}

		const cached = this._tunnelService.getCachedTunnels();
		// Discoveries can overlap (focus, sharing status, rediscovery, sign-in). A
		// slower, older result must not undo a newer one's names, removals, or statuses.
		if (onlineTunnels && discoveryId > this._lastAppliedDiscovery) {
			this._lastAppliedDiscovery = discoveryId;
			// A name-only identity needs a complete snapshot started after the current status.
			if (statusVersion === this._remoteTunnelStatusVersion) {
				this._rememberLocalTunnel(this._remoteTunnelStatus, onlineTunnels);
			}
			this._syncHostedTunnelSuppression();
			const onlineIds = new Set(onlineTunnels.map(t => t.tunnelId));
			// Remove cached tunnels that no longer exist on the account
			for (const tunnel of cached) {
				if (!onlineIds.has(tunnel.tunnelId)) {
					this._tunnelService.removeCachedTunnel(tunnel.tunnelId);
				}
			}

			// Auto-cache every discovered tunnel that isn't cached yet so
			// it appears in the picker on first discovery (e.g. fresh web
			// session), including tunnels whose host process is currently
			// offline — those render grayed-out via the status-update loop
			// below. Pass 'github' as authProvider so _handleSessionsChange
			// can match these tunnels for teardown on session removal.
			// Refresh already-cached tunnels in place so a renamed tunnel
			// picks up its new name without losing its auth provider, order,
			// or auto-connect suppression.
			const cachedIds = new Set(cached.map(t => t.tunnelId));
			// Caching a tunnel would let it connect automatically, and its GitHub environment lists it instead.
			const hiddenIds = this._devTunnelSharing.tunnelIds.get();
			for (const tunnel of onlineTunnels) {
				if (cachedIds.has(tunnel.tunnelId)) {
					this._tunnelService.updateCachedTunnel(tunnel);
				} else if (!this._tunnelService.isTunnelDismissed(tunnel.tunnelId) && !hiddenIds.has(tunnel.tunnelId)) {
					this._tunnelService.cacheTunnel(tunnel, 'github');
				}
			}
			// Update online/offline status based on hostConnectionCount for
			// tunnels that do not currently have a service-owned connection.
			const onlineTunnelMap = new Map(onlineTunnels.map(t => [t.tunnelId, t]));
			for (const [address, provider] of this._providerInstances) {
				// Discovery must not override a service-owned connection's status.
				const hasConnection = this._remoteAgentHostService.connections.some(c => c.address === address);
				if (hasConnection) {
					continue;
				}

				const tunnelId = address.slice(TUNNEL_ADDRESS_PREFIX.length);
				const info = onlineTunnelMap.get(tunnelId);
				if (info && info.hostConnectionCount !== undefined && info.hostConnectionCount > 0) {
					provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);

				} else {
					provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
					// Host is not online — drop any cached sessions we were
					// showing for it so the UI doesn't list stale entries.
					if (!info || info.hostConnectionCount === 0) {
						provider.unpublishCachedSessions();
					}
				}
			}

		}

		this._initialStatusChecked = true;
		this._updateConnectionStatuses();

		const totalFound = onlineTunnels?.length ?? 0;
		const withActiveHost = onlineTunnels?.filter(t => t.hostConnectionCount !== undefined && t.hostConnectionCount > 0).length ?? 0;
		this._logService.info(
			`[TunnelAgentHost] Silent status check (${resolvedTrigger}): totalFound=${totalFound}, withActiveHost=${withActiveHost}, cachedBefore=${cachedBefore}, autoConnect=${autoConnectEnabled}`
		);
		logTunnelDiscoveryResult(this._telemetryService, {
			trigger: resolvedTrigger,
			totalFound,
			withActiveHost,
			cachedBefore,
			autoConnectEnabled,
			hostsEnabled,
			success: true,
		});
	}
}

registerWorkbenchContribution2(TunnelAgentHostContribution.ID, TunnelAgentHostContribution, WorkbenchPhase.AfterRestored);
