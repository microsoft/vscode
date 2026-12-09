/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IGitHubEnvironmentDevTunnelService } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { NullGitHubEnvironmentDevTunnelService } from '../../../../../../platform/agentHost/test/common/testGitHubEnvironmentDevTunnelService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import {
	IRemoteAgentHostConnectionInfo,
	IRemoteAgentHostService,
	RemoteAgentHostConnectionStatus,
	RemoteAgentHostsEnabledSettingId,
} from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import {
	ICachedTunnel,
	ITunnelAgentHostService,
	TUNNEL_ADDRESS_PREFIX,
	type ITunnelInfo,
	type TunnelAutoConnectMode,
} from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { ActiveTunnelMode, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IAuthenticationService } from '../../../../../../workbench/services/authentication/common/authentication.js';
import { IHostService } from '../../../../../../workbench/services/host/browser/host.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostFilterService } from '../../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { IConnectionDiagnosticsService } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/connectionDiagnostics.js';
import { IRemoteAgentHostSessionsProviderConfig, RemoteAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { TunnelAgentHostContribution } from '../../browser/tunnelAgentHost.contribution.js';

class StubProvider extends mock<RemoteAgentHostSessionsProvider>() {
	readonly setConnectionCalls: Array<{ connection: IAgentConnection; defaultDirectory: string | undefined }> = [];
	readonly clearConnectionCalls: undefined[] = [];
	published = true;

	override readonly id: string;
	override readonly remoteAddress: string;
	private _stubLabel: string;
	override get label(): string { return this._stubLabel; }

	private readonly _status = observableValue<RemoteAgentHostConnectionStatus>('status', RemoteAgentHostConnectionStatus.connecting);
	override readonly connectionStatus = this._status;

	constructor(address: string, name: string) {
		super();
		this.id = `agenthost-${address}`;
		this.remoteAddress = address;
		this._stubLabel = name;
	}

	override setLabel(name: string): void {
		this._stubLabel = name;
	}

	override setConnectionStatus(status: RemoteAgentHostConnectionStatus): void {
		this._status.set(status, undefined);
	}

	override setConnection(connection: IAgentConnection, defaultDirectory?: string): void {
		this.setConnectionCalls.push({ connection, defaultDirectory });
		this.published = true;
	}

	override unpublishCachedSessions(): void { this.published = false; }
	override clearConnection(): void { this.clearConnectionCalls.push(undefined); }

	override dispose(): void { /* noop */ }
}

class StubTunnelService extends Disposable implements ITunnelAgentHostService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeTunnels = this._register(new Emitter<void>());
	readonly onDidChangeTunnels = this._onDidChangeTunnels.event;

	private _cached: ICachedTunnel[] = [];
	private _listed: ITunnelInfo[] | undefined;
	private _listError: Error | undefined;
	private readonly _dismissed = new Set<string>();
	private readonly _suppressed = new Set<string>();
	autoConnectMode: TunnelAutoConnectMode = 'background';

	/** Records every `connect()` call for assertions on the `userInitiated` threading. */
	readonly connectCalls: Array<{ tunnel: ITunnelInfo; authProvider: string | undefined; options: { readonly userInitiated?: boolean } | undefined }> = [];
	readonly disconnectCalls: string[] = [];

	setCached(tunnels: ICachedTunnel[]): void {
		this._cached = tunnels;
		this._onDidChangeTunnels.fire();
	}

	getCachedTunnels(): ICachedTunnel[] { return this._cached; }
	setListed(tunnels: ITunnelInfo[] | undefined): void {
		this._listed = tunnels;
		this._listError = undefined;
	}
	setListError(error: Error): void { this._listError = error; }
	async listTunnels(_options?: { silent?: boolean }): Promise<ITunnelInfo[]> {
		if (this._listError) {
			throw this._listError;
		}
		return this._listed ?? [];
	}
	getAutoConnectMode(_tunnel: ITunnelInfo): TunnelAutoConnectMode { return this.autoConnectMode; }
	readonly canDeleteTunnels = true;
	async deleteTunnel(tunnel: ITunnelInfo): Promise<void> { this.removeCachedTunnel(tunnel.tunnelId); }
	cacheTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): void {
		this._cached = [{ tunnelId: tunnel.tunnelId, clusterId: tunnel.clusterId, name: tunnel.name, authProvider }, ...this._cached.filter(cached => cached.tunnelId !== tunnel.tunnelId)];
		this._onDidChangeTunnels.fire();
	}
	updateCachedTunnel(tunnel: ITunnelInfo): void {
		this._cached = this._cached.map(cached => cached.tunnelId === tunnel.tunnelId ? { ...cached, clusterId: tunnel.clusterId, name: tunnel.name, protocolVersion: tunnel.protocolVersion } : cached);
		this._onDidChangeTunnels.fire();
	}
	removeCachedTunnel(tunnelId: string): void {
		this._cached = this._cached.filter(tunnel => tunnel.tunnelId !== tunnelId);
		this._onDidChangeTunnels.fire();
	}
	isTunnelDismissed(id: string): boolean { return this._dismissed.has(id); }
	getTunnelVisibility() { return { dismissed: [...this._dismissed], autoConnectSuppressed: [...this._suppressed] }; }
	dismissTunnel(id: string): void {
		this._dismissed.add(id);
		this._onDidChangeTunnels.fire();
	}
	clearTunnelDismissal(id: string): void {
		if (this._dismissed.delete(id)) {
			this._onDidChangeTunnels.fire();
		}
	}
	isAutoConnectSuppressed(id: string): boolean { return this._suppressed.has(id); }
	suppressAutoConnect(id: string): void { this._suppressed.add(id); }
	clearAutoConnectSuppression(id: string): void { this._suppressed.delete(id); }
	async getAuthProvider(_options?: { silent?: boolean }): Promise<'github' | 'microsoft' | undefined> { return undefined; }

	getSelectedServerType(_address: string): undefined { return undefined; }

	async connect(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft', options?: { readonly userInitiated?: boolean }): Promise<void> {
		this.connectCalls.push({ tunnel, authProvider, options });
	}

	async disconnect(address: string): Promise<void> { this.disconnectCalls.push(address); }
}

class StubRemoteAgentHostService extends Disposable {
	declare readonly _serviceBrand: undefined;
	readonly pendingConnections: { address: string; startedAt: number; userInitiated: boolean }[] = [];
	private readonly _onDidChangePendingConnections = this._register(new Emitter<void>());
	readonly onDidChangePendingConnections = this._onDidChangePendingConnections.event;

	firePendingChange(): void { this._onDidChangePendingConnections.fire(); }

	private readonly _onDidChangeConnections = this._register(new Emitter<void>());
	readonly onDidChangeConnections = this._onDidChangeConnections.event;

	private readonly _connections: IRemoteAgentHostConnectionInfo[] = [];
	private readonly _agentConnections = new Map<string, IAgentConnection>();

	get connections(): readonly IRemoteAgentHostConnectionInfo[] { return this._connections; }

	getConnection(address: string): IAgentConnection | undefined {
		return this._agentConnections.get(address);
	}

	addConnection(info: IRemoteAgentHostConnectionInfo, connection: IAgentConnection): void {
		this._connections.push(info);
		this._agentConnections.set(info.address, connection);
		this._onDidChangeConnections.fire();
	}

	setConnectionStatus(address: string, status: RemoteAgentHostConnectionStatus, lastConnectionError?: string): void {
		const index = this._connections.findIndex(connection => connection.address === address);
		if (index >= 0) {
			this._connections[index] = { ...this._connections[index], status, lastConnectionError };
			this._onDidChangeConnections.fire();
		}
	}

	fireConnectionChange(): void {
		this._onDidChangeConnections.fire();
	}
}

class StubHostService extends mock<IHostService>() {
	private readonly _onDidChangeFocus = new Emitter<boolean>();
	override readonly onDidChangeFocus = this._onDidChangeFocus.event;

	fireFocus(focused: boolean): void {
		this._onDidChangeFocus.fire(focused);
	}
}

class StubRemoteTunnelService extends Disposable implements IRemoteTunnelService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeStatus = this._register(new Emitter<TunnelStatus>());
	readonly onDidChangeTunnelStatus = this._onDidChangeStatus.event;
	readonly onDidChangeMode = Event.None;
	readonly onDidTokenFailed = Event.None;

	private _status: TunnelStatus = { type: 'uninitialized' };

	getTunnelStatus(): Promise<TunnelStatus> {
		return Promise.resolve(this._status);
	}

	getMode(): Promise<TunnelMode> {
		return Promise.resolve(INACTIVE_TUNNEL_MODE);
	}

	initialize(_mode: TunnelMode): Promise<TunnelStatus> {
		return this.getTunnelStatus();
	}

	startTunnel(_mode: ActiveTunnelMode): Promise<TunnelStatus> {
		return this.getTunnelStatus();
	}

	async stopTunnel(): Promise<void> { }

	async getTunnelName(): Promise<string | undefined> {
		return this._status.type === 'connected' ? this._status.info.tunnelName : undefined;
	}

	setStatus(status: TunnelStatus): void {
		this._status = status;
		this._onDidChangeStatus.fire(status);
	}
}

class StubSessionsProvidersService extends Disposable {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<ISessionsProvidersChangeEvent>());
	readonly onDidChangeProviders = this._onDidChange.event;

	private readonly _providers = new Map<string, ISessionsProvider>();

	registerProvider(provider: ISessionsProvider): IDisposable {
		this._providers.set(provider.id, provider);
		this._onDidChange.fire({ added: [provider], removed: [] });
		return toDisposable(() => {
			if (this._providers.delete(provider.id)) {
				this._onDidChange.fire({ added: [], removed: [provider] });
			}
		});
	}

	getProviders(): ISessionsProvider[] {
		return [...this._providers.values()];
	}
}

class StubFilterService {
	declare readonly _serviceBrand: undefined;
	registerDiscoveryHandler(_handler: Parameters<IAgentHostFilterService['registerDiscoveryHandler']>[0]): IDisposable { return toDisposable(() => { }); }
	async rediscover(): Promise<boolean> { return true; }
}

class TestTunnelContribution extends TunnelAgentHostContribution {
	protected override get isWebPlatform(): boolean { return true; }
	// Created lazily: the base constructor creates providers for already cached tunnels before field initializers run.
	private _stubProviders: Map<string, StubProvider> | undefined;
	private _providerConfigs: Map<string, IRemoteAgentHostSessionsProviderConfig> | undefined;
	get stubProviders(): Map<string, StubProvider> { return this._stubProviders ??= new Map(); }
	get providerConfigs(): Map<string, IRemoteAgentHostSessionsProviderConfig> { return this._providerConfigs ??= new Map(); }

	protected override _instantiateProvider(config: IRemoteAgentHostSessionsProviderConfig): RemoteAgentHostSessionsProvider {
		const stub = new StubProvider(config.address, config.name);
		this.stubProviders.set(config.address, stub);
		this.providerConfigs.set(config.address, config);
		return stub as unknown as RemoteAgentHostSessionsProvider;
	}
}

suite('TunnelAgentHostContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createInstantiationService(): TestInstantiationService {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IConnectionDiagnosticsService, {
			trackDiscovery: (_trigger, discover) => discover(() => { }),
			recordHostAction: () => { },
		});
		instantiationService.stub(IGitHubEnvironmentDevTunnelService, new NullGitHubEnvironmentDevTunnelService());
		return instantiationService;
	}

	for (const web of [false, true]) {
		test(`discovery and pending status retain a tunnel warning until retry completion (web=${web})`, async () => {
			const tunnelService = store.add(new StubTunnelService());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const instantiationService = createInstantiationService();
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService);
			instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()));
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
			instantiationService.stub(INotificationService, new TestNotificationService());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } });
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
			let discover: Parameters<IAgentHostFilterService['registerDiscoveryHandler']>[0] | undefined;
			instantiationService.stub(IAgentHostFilterService, {
				registerDiscoveryHandler: handler => {
					discover = handler;
					return toDisposable(() => { discover = undefined; });
				},
				rediscover: async () => true,
			});
			const contribution = store.add(instantiationService.createInstance(class extends TestTunnelContribution {
				protected override get isWebPlatform(): boolean { return web; }
			}));
			const tunnel = { tunnelId: 'retained', clusterId: 'use', name: 'Retained warning', hostConnectionCount: 0, protocolVersion: 6, tags: [] };
			tunnelService.setCached([tunnel]);
			tunnelService.setListed([tunnel]);
			assert.ok(discover);
			await discover('manual');
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			remoteService.addConnection({
				address, name: tunnel.name, clientId: undefined,
				status: RemoteAgentHostConnectionStatus.disconnected, lastConnectionError: 'First failure',
			}, new class extends mock<IAgentConnection>() { }());
			const provider = contribution.stubProviders.get(address)!;
			const warnings: (string | undefined)[] = [];
			const lastError = () => remoteService.connections.find(connection => connection.address === address)?.lastConnectionError;
			const listener = store.add(autorun(reader => {
				provider.connectionStatus.read(reader);
				warnings.push(lastError());
			}));
			remoteService.pendingConnections.push({ address, startedAt: Date.now(), userInitiated: false });
			remoteService.firePendingChange();
			await discover('manual');
			remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connecting, 'First failure');
			await discover('manual');
			listener.dispose();
			remoteService.pendingConnections.length = 0;
			remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.disconnected, 'Retry failed');
			const afterFailure = lastError();
			remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connected);
			assert.deepStrictEqual({
				retained: warnings.length > 0 && warnings.every(warning => warning === 'First failure'),
				afterFailure, afterSuccess: lastError(),
			}, { retained: true, afterFailure: 'Retry failed', afterSuccess: undefined });
		});
	}

	test('newly-cached tunnel binds to subsequent live connection', async () => {
		// Tunnel connection staging caches the tunnel before the remote service
		// announces its live connection. That ordering lets the cache-change
		// handler create the provider first, so the connection-change handler
		// can wire it.
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const hostService = new StubHostService();

		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, hostService);
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);

		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));

		const tunnelId = 'tunnel-abc';
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnelId}`;
		const fakeConnection = {} as IAgentConnection;

		// Step 1: cache the tunnel — creates the provider via `_reconcileProviders`.
		tunnelService.setCached([{ tunnelId, clusterId: 'use', name: 'My Tunnel' }]);
		const provider = contribution.stubProviders.get(address);
		assert.ok(provider, 'provider should be created for the cached tunnel');
		assert.strictEqual(provider!.setConnectionCalls.length, 0, 'no live connection yet — wire-up must wait');

		remoteService.pendingConnections.push({ address, startedAt: Date.now(), userInitiated: false });
		remoteService.firePendingChange();
		tunnelService.setListed([{ tunnelId, clusterId: 'use', name: 'My Tunnel', hostConnectionCount: 1, protocolVersion: 6, tags: [] }]);
		await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();
		assert.deepStrictEqual({
			status: provider!.connectionStatus.get().kind,
			connectionEntries: remoteService.connections.length,
		}, { status: 'connecting', connectionEntries: 0 });

		remoteService.pendingConnections.length = 0;
		remoteService.firePendingChange();
		assert.strictEqual(provider!.connectionStatus.get().kind, 'disconnected');

		// Step 2: announce the live connection — `_wireConnections` should bind it.
		remoteService.addConnection({
			address,
			name: 'My Tunnel',
			clientId: 'client-1',
			status: RemoteAgentHostConnectionStatus.connected,
		}, fakeConnection);

		assert.deepStrictEqual(provider!.setConnectionCalls.map(c => c.connection), [fakeConnection]);

		await configurationService.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === RemoteAgentHostsEnabledSettingId,
			affectedKeys: new Set([RemoteAgentHostsEnabledSettingId]),
			change: { keys: [RemoteAgentHostsEnabledSettingId], overrides: [] },
			source: ConfigurationTarget.USER,
		});

		assert.deepStrictEqual(providersService.getProviders(), []);
	});

	for (const web of [false, true]) {
		test(`on-demand ${web ? 'web' : 'native'} connect leaves suppression clearing to connection staging`, async () => {
			const tunnelService = store.add(new StubTunnelService());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const providersService = store.add(new StubSessionsProvidersService());
			const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
			const hostService = new StubHostService();

			const instantiationService = createInstantiationService();
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
			instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
			instantiationService.stub(IHostService, hostService);
			instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
			instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);

			const contribution = store.add(instantiationService.createInstance(class extends TestTunnelContribution {
				protected override get isWebPlatform(): boolean { return web; }
			}));

			const tunnelId = 'tunnel-bg';
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnelId}`;
			tunnelService.setCached([{ tunnelId, clusterId: 'use', name: 'Background Tunnel' }]);

			// Access the private on-demand orchestration method via a typed seam.
			const testable = contribution as unknown as {
				_connectTunnel(address: string, options: { readonly userInitiated: boolean }): Promise<void>;
			};

			tunnelService.dismissTunnel(tunnelId);
			tunnelService.suppressAutoConnect(tunnelId);
			await testable._connectTunnel(address, { userInitiated: true });
			assert.deepStrictEqual({
				dismissed: tunnelService.isTunnelDismissed(tunnelId),
				suppressed: tunnelService.isAutoConnectSuppressed(tunnelId),
				connectCalls: tunnelService.connectCalls.map(call => call.options?.userInitiated),
				providers: providersService.getProviders().map(provider => provider.id),
			}, {
				dismissed: false,
				suppressed: true,
				connectCalls: [true],
				providers: [`agenthost-${address}`],
			});
		});
	}

	test('discovery refreshes a renamed cached tunnel and its provider label', async () => {
		const tunnelService = store.add(new StubTunnelService());
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, store.add(new StubRemoteAgentHostService()) as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()) as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const renamed: ITunnelInfo = { tunnelId: 'tunnel-renamed', clusterId: 'use', name: 'New Name', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
		const other: ITunnelInfo = { tunnelId: 'tunnel-other', clusterId: 'use', name: 'Other', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
		const address = `${TUNNEL_ADDRESS_PREFIX}${renamed.tunnelId}`;
		tunnelService.setCached([
			{ tunnelId: other.tunnelId, clusterId: other.clusterId, name: other.name, protocolVersion: 6, authProvider: 'github' },
			{ tunnelId: renamed.tunnelId, clusterId: renamed.clusterId, name: 'Old Name', authProvider: 'microsoft' },
		]);
		const provider = contribution.stubProviders.get(address)!;
		const before = provider.label;
		tunnelService.setListed([other, renamed]);
		const testable = contribution as unknown as {
			_silentStatusCheck(): Promise<void>;
			_connectTunnel(address: string, options: { readonly userInitiated: boolean }): Promise<void>;
		};

		await testable._silentStatusCheck();
		await testable._connectTunnel(address, { userInitiated: false });

		assert.deepStrictEqual({
			before,
			after: provider.label,
			sameProvider: contribution.stubProviders.get(address) === provider,
			cached: tunnelService.getCachedTunnels(),
			connected: tunnelService.connectCalls.map(call => ({ name: call.tunnel.name, authProvider: call.authProvider })),
		}, {
			before: 'Old Name',
			after: 'New Name',
			sameProvider: true,
			cached: [
				{ tunnelId: other.tunnelId, clusterId: other.clusterId, name: other.name, protocolVersion: 6, authProvider: 'github' },
				{ tunnelId: renamed.tunnelId, clusterId: renamed.clusterId, name: 'New Name', protocolVersion: 6, authProvider: 'microsoft' },
			],
			connected: [{ name: 'New Name', authProvider: 'microsoft' }],
		});
	});

	test('an older discovery that completes last does not undo a newer rename', async () => {
		const pendingDiscoveries: DeferredPromise<ITunnelInfo[]>[] = [];
		const tunnelService = store.add(new class extends StubTunnelService {
			override listTunnels(): Promise<ITunnelInfo[]> {
				const discovery = new DeferredPromise<ITunnelInfo[]>();
				pendingDiscoveries.push(discovery);
				return discovery.p;
			}
		}());
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, store.add(new StubRemoteAgentHostService()) as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()) as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const tunnel: ITunnelInfo = { tunnelId: 'tunnel-renamed', clusterId: 'use', name: 'New Name', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
		tunnelService.setCached([{ tunnelId: tunnel.tunnelId, clusterId: tunnel.clusterId, name: 'Old Name', protocolVersion: 6, authProvider: 'github' }]);
		const testable = contribution as unknown as { _silentStatusCheck(): Promise<void> };

		const older = testable._silentStatusCheck();
		const newer = testable._silentStatusCheck();
		pendingDiscoveries[1].complete([tunnel]);
		await newer;
		pendingDiscoveries[0].complete([{ ...tunnel, name: 'Old Name' }]);
		await older;

		assert.deepStrictEqual({
			discoveries: pendingDiscoveries.length,
			label: contribution.stubProviders.get(address)!.label,
			cached: tunnelService.getCachedTunnels().map(cached => cached.name),
		}, {
			discoveries: 2,
			label: 'New Name',
			cached: ['New Name'],
		});
	});

	test('failed discovery preserves cached tunnels and providers', async () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const instantiationService = createInstantiationService();
		const recorded: string[] = [];
		instantiationService.stub(IConnectionDiagnosticsService, {
			trackDiscovery: async (trigger, discover) => {
				recorded.push(trigger);
				return discover(() => { });
			},
		});
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);

		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const cachedTunnel = { tunnelId: 'tunnel-preserved', clusterId: 'use', name: 'Preserved Tunnel' };
		tunnelService.setCached([cachedTunnel]);
		tunnelService.setListError(new Error('temporarily unavailable'));

		await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();

		assert.deepStrictEqual({
			cached: tunnelService.getCachedTunnels(),
			providers: providersService.getProviders().map(provider => provider.id),
			recorded,
		}, {
			cached: [cachedTunnel],
			providers: [`agenthost-${TUNNEL_ADDRESS_PREFIX}${cachedTunnel.tunnelId}`],
			recorded: ['startup'],
		});
	});

	test('remembers this computer\'s tunnel across an empty discovery result while sharing is off', async () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const remoteTunnelService = store.add(new StubRemoteTunnelService());
		const storageService = store.add(new InMemoryStorageService());
		const instantiationService = createInstantiationService();
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const localTunnelId = () => storageService.get('tunnelAgentHost.localTunnelId', StorageScope.APPLICATION);

		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'This Computer', tunnelId: 'tunnel-local', isAttached: false }, serviceInstallFailed: false });
		const remembered = localTunnelId();
		remoteTunnelService.setStatus({ type: 'disconnected' });
		// Tunnel listing reports failures as an empty list.
		tunnelService.setListed([]);
		await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();
		const afterEmptyDiscovery = localTunnelId();
		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'This Computer', tunnelId: 'tunnel-replaced', isAttached: false }, serviceInstallFailed: false });

		assert.deepStrictEqual({ remembered, afterEmptyDiscovery, afterHostingAnotherTunnel: localTunnelId() }, {
			remembered: 'tunnel-local',
			afterEmptyDiscovery: 'tunnel-local',
			afterHostingAnotherTunnel: 'tunnel-replaced',
		});
	});

	test('keeps this computer\'s own tunnel out of the environment pickers', () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const remoteTunnelService = store.add(new StubRemoteTunnelService());
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		tunnelService.setCached([
			{ tunnelId: 'tunnel-local', clusterId: 'use', name: 'This Computer' },
			{ tunnelId: 'tunnel-other', clusterId: 'use', name: 'Other Computer' },
		]);
		const read = () => [...contribution.providerConfigs.values()].map(config => ({
			name: config.name,
			localRegistration: config.localRegistration?.get(),
			pickerVisible: config.isVisibleInEnvironmentPicker?.get(),
		}));
		const before = read();
		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'This Computer', tunnelId: 'tunnel-local', isAttached: false }, serviceInstallFailed: false });

		assert.deepStrictEqual({ before, after: read() }, {
			before: [
				{ name: 'This Computer', localRegistration: undefined, pickerVisible: true },
				{ name: 'Other Computer', localRegistration: undefined, pickerVisible: true },
			],
			after: [
				{ name: 'This Computer', localRegistration: 'devTunnel', pickerVisible: false },
				{ name: 'Other Computer', localRegistration: undefined, pickerVisible: true },
			],
		});
	});

	test('suppresses this computer\'s tunnel without removing its provider, also after sharing stops', () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const remoteTunnelService = store.add(new StubRemoteTunnelService());
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const tunnelId = 'tunnel-hosted';
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnelId}`;

		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'Hosted Tunnel', tunnelId, isAttached: false }, serviceInstallFailed: false });
		tunnelService.setCached([{ tunnelId, clusterId: 'use', name: 'Hosted Tunnel' }]);

		assert.deepStrictEqual({
			isSuppressed: tunnelService.isAutoConnectSuppressed(tunnelId),
			isDismissed: tunnelService.isTunnelDismissed(tunnelId),
			hasProvider: contribution.stubProviders.has(address),
		}, {
			isSuppressed: true,
			isDismissed: false,
			hasProvider: true,
		});

		remoteTunnelService.setStatus({ type: 'disconnected' });
		const afterSharingStops = tunnelService.isAutoConnectSuppressed(tunnelId);
		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'Replacement Tunnel', tunnelId: 'tunnel-replacement', isAttached: false }, serviceInstallFailed: false });
		assert.deepStrictEqual({ afterSharingStops, afterHostingAnotherTunnel: tunnelService.isAutoConnectSuppressed(tunnelId) }, {
			afterSharingStops: true,
			afterHostingAnotherTunnel: false,
		});
	});

	test('discovery leaves a Dev Tunnel to the GitHub environment listing it, and connects it with GitHub once the user keeps it', async () => {
		const tunnelService = store.add(new class extends StubTunnelService {
			readonly listOptions: unknown[] = [];
			override listTunnels(options?: { silent?: boolean }): Promise<ITunnelInfo[]> {
				this.listOptions.push(options);
				return super.listTunnels(options);
			}
		}());
		const hidden: ITunnelInfo = { tunnelId: 'tunnel-hidden', clusterId: 'use', name: 'Laptop', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
		const other: ITunnelInfo = { tunnelId: 'tunnel-other', clusterId: 'use', name: 'Other', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
		let keepTunnel: ((address: string, tunnelId: string) => void) | undefined;
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, store.add(new StubRemoteAgentHostService()) as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()) as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		instantiationService.stub(IGitHubEnvironmentDevTunnelService, new class extends NullGitHubEnvironmentDevTunnelService {
			override readonly tunnelIds = constObservable(new Set([hidden.tunnelId]));
			override registerKeepTunnelHandler(handler: (address: string, tunnelId: string) => void): IDisposable {
				keepTunnel = handler;
				return Disposable.None;
			}
		}());
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		tunnelService.setListed([hidden, other]);

		await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();
		const discovered = tunnelService.getCachedTunnels().map(tunnel => tunnel.tunnelId);
		tunnelService.listOptions.length = 0;
		keepTunnel!('cloudsandbox:environment', hidden.tunnelId);
		await timeout(0);

		assert.deepStrictEqual({
			discovered,
			keptListOptions: tunnelService.listOptions,
			connected: tunnelService.connectCalls.map(call => ({ tunnelId: call.tunnel.tunnelId, authProvider: call.authProvider, userInitiated: call.options?.userInitiated })),
		}, {
			discovered: [other.tunnelId],
			keptListOptions: [{ authProvider: 'github', silent: true }],
			connected: [{ tunnelId: hidden.tunnelId, authProvider: 'github', userInitiated: true }],
		});
	});

	test('keeps a GitHub environment\'s Dev Tunnel from connecting automatically but not from the user, and clears that after a reload once they are no longer paired', () => {
		// Like the real storage, caching a tunnel clears its auto-connect suppression.
		const tunnelService = store.add(new class extends StubTunnelService {
			override cacheTunnel(tunnel: ITunnelInfo, authProvider?: 'github' | 'microsoft'): void {
				this.clearAutoConnectSuppression(tunnel.tunnelId);
				super.cacheTunnel(tunnel, authProvider);
			}
		}());
		const storageService = store.add(new InMemoryStorageService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const tunnel: ITunnelInfo = { tunnelId: 'tunnel-paired', clusterId: 'use', name: 'Paired Tunnel', tags: [], protocolVersion: 5, hostConnectionCount: 1 };
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
		const createContribution = (paired: boolean) => {
			const instantiationService = createInstantiationService();
			instantiationService.stub(IStorageService, storageService);
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
			instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()) as unknown as ISessionsProvidersService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
			instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
			instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
			instantiationService.stub(IGitHubEnvironmentDevTunnelService, new class extends NullGitHubEnvironmentDevTunnelService {
				override readonly pairedTunnelIds = constObservable(new Set(paired ? [tunnel.tunnelId] : []));
			}());
			return instantiationService.createInstance(TestTunnelContribution);
		};
		const suppressed = () => tunnelService.isAutoConnectSuppressed(tunnel.tunnelId);
		// Connecting caches the tunnel, then dials it.
		const startConnecting = (userInitiated: boolean) => {
			tunnelService.cacheTunnel(tunnel, 'github');
			remoteService.pendingConnections.splice(0, Infinity, { address, startedAt: 0, userInitiated });
			remoteService.firePendingChange();
		};

		const beforeReload = createContribution(true);
		const whilePaired = suppressed();
		startConnecting(false);
		const connectingInBackground = suppressed();
		startConnecting(true);
		const connectingByUser = suppressed();
		remoteService.pendingConnections.length = 0;
		remoteService.addConnection({ address, name: tunnel.name, clientId: 'paired', status: RemoteAgentHostConnectionStatus.connected }, new class extends mock<IAgentConnection>() { }());
		const whileConnected = suppressed();
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.disconnected);
		const afterDisconnecting = suppressed();
		beforeReload.dispose();
		store.add(createContribution(false));

		assert.deepStrictEqual({ whilePaired, connectingInBackground, connectingByUser, whileConnected, afterDisconnecting, afterUnpairing: suppressed() }, {
			whilePaired: true,
			connectingInBackground: true,
			connectingByUser: false,
			whileConnected: false,
			afterDisconnecting: true,
			afterUnpairing: false,
		});
	});

	test('hides this computer\'s cached sessions and does not republish them on late connections', () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const remoteTunnelService = store.add(new StubRemoteTunnelService());
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService);
		instantiationService.stub(IRemoteAgentHostService, remoteService);
		instantiationService.stub(ISessionsProvidersService, providersService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } });
		instantiationService.stub(IHostService, new StubHostService());
		instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
		instantiationService.stub(IAgentHostFilterService, new StubFilterService());
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const localAddress = `${TUNNEL_ADDRESS_PREFIX}local`;
		const remoteAddress = `${TUNNEL_ADDRESS_PREFIX}remote`;
		tunnelService.setCached([
			{ tunnelId: 'local', clusterId: 'use', name: 'This Computer' },
			{ tunnelId: 'remote', clusterId: 'use', name: 'Other Computer' },
		]);
		const local = contribution.stubProviders.get(localAddress)!;
		const remote = contribution.stubProviders.get(remoteAddress)!;
		const connection = new class extends mock<IAgentConnection>() { }();
		remoteService.addConnection({ address: localAddress, name: 'This Computer', clientId: 'local', status: RemoteAgentHostConnectionStatus.connected }, connection);
		remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'This Computer', tunnelId: 'local', isAttached: false }, serviceInstallFailed: false });
		const afterIdentification = { local: local.published, remote: remote.published, cleared: local.clearConnectionCalls.length };
		remoteService.fireConnectionChange();
		remoteTunnelService.setStatus({ type: 'disconnected' });

		assert.deepStrictEqual({
			afterIdentification,
			afterLateConnection: { local: local.published, remote: remote.published, wired: local.setConnectionCalls.length },
			providers: providersService.getProviders().map(provider => provider.id),
		}, {
			afterIdentification: { local: false, remote: true, cleared: 1 },
			afterLateConnection: { local: false, remote: true, wired: 1 },
			providers: [`agenthost-${localAddress}`, `agenthost-${remoteAddress}`],
		});
	});

	for (const cachedFirst of [true, false]) {
		test(`keeps a name-identified local tunnel hidden after sharing stops (cached first: ${cachedFirst})`, async () => {
			const tunnelService = store.add(new StubTunnelService());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const remoteTunnelService = store.add(new StubRemoteTunnelService());
			const instantiationService = createInstantiationService();
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService);
			instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()));
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
			instantiationService.stub(INotificationService, new TestNotificationService());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } });
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
			instantiationService.stub(IAgentHostFilterService, new StubFilterService());
			const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
			const tunnel = { tunnelId: 'local', clusterId: 'use', name: 'This Computer' };
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			tunnelService.setListed([{ ...tunnel, tags: [], protocolVersion: 6, hostConnectionCount: 1 }]);
			if (cachedFirst) {
				tunnelService.setCached([tunnel]);
			}
			remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: tunnel.name, isAttached: false }, serviceInstallFailed: false });
			if (!cachedFirst) {
				tunnelService.setCached([tunnel]);
			}
			await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();
			const provider = contribution.stubProviders.get(address)!;
			const hiddenWhileSharing = !provider.published;
			remoteTunnelService.setStatus({ type: 'disconnected' });
			remoteService.addConnection(
				{ address, name: tunnel.name, clientId: 'local', status: RemoteAgentHostConnectionStatus.connected },
				new class extends mock<IAgentConnection>() { }(),
			);
			const afterSharingStops = { published: provider.published, wired: provider.setConnectionCalls.length };
			remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: 'Replacement', tunnelId: 'replacement', isAttached: false }, serviceInstallFailed: false });
			remoteService.fireConnectionChange();

			assert.deepStrictEqual({
				hiddenWhileSharing,
				afterSharingStops,
				afterReplacement: { published: provider.published, wired: provider.setConnectionCalls.length },
			}, {
				hiddenWhileSharing: true,
				afterSharingStops: { published: false, wired: 0 },
				afterReplacement: { published: true, wired: 1 },
			});
		});
	}

	for (const { remoteFirst, previouslyRemembered } of [
		{ remoteFirst: true, previouslyRemembered: true },
		{ remoteFirst: true, previouslyRemembered: false },
		{ remoteFirst: false, previouslyRemembered: true },
		{ remoteFirst: false, previouslyRemembered: false },
	]) {
		test(`does not remember an ambiguous name during discovery (remote first: ${remoteFirst}, remembered: ${previouslyRemembered})`, async () => {
			const tunnelService = store.add(new StubTunnelService());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const remoteTunnelService = store.add(new StubRemoteTunnelService());
			const storageService = store.add(new InMemoryStorageService());
			if (previouslyRemembered) {
				storageService.store('tunnelAgentHost.localTunnelId', 'local', StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
			const instantiationService = createInstantiationService();
			instantiationService.stub(IStorageService, storageService);
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService);
			instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()));
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
			instantiationService.stub(INotificationService, new TestNotificationService());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } });
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
			instantiationService.stub(IAgentHostFilterService, new StubFilterService());
			const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
			const tunnel = (tunnelId: string): ITunnelInfo => ({ tunnelId, clusterId: 'use', name: 'Same Name', tags: [], protocolVersion: 6, hostConnectionCount: 1 });
			const remote = tunnel('remote');
			const local = tunnel('local');
			const address = `${TUNNEL_ADDRESS_PREFIX}remote`;
			tunnelService.setListed(remoteFirst ? [remote, local] : [local, remote]);
			remoteService.addConnection(
				{ address, name: remote.name, clientId: 'remote', status: RemoteAgentHostConnectionStatus.connected },
				new class extends mock<IAgentConnection>() { }(),
			);
			remoteTunnelService.setStatus({ type: 'connected', info: { tunnelName: remote.name, isAttached: false }, serviceInstallFailed: false });
			await (contribution as unknown as { _silentStatusCheck(): Promise<void> })._silentStatusCheck();
			remoteService.fireConnectionChange();
			const provider = contribution.stubProviders.get(address)!;
			const sharing = { remembered: storageService.get('tunnelAgentHost.localTunnelId', StorageScope.APPLICATION), published: provider.published, disconnects: [...tunnelService.disconnectCalls] };
			remoteTunnelService.setStatus({ type: 'disconnected' });
			remoteService.fireConnectionChange();
			const stopped = { published: provider.published, suppressed: tunnelService.isAutoConnectSuppressed('remote') };
			contribution.dispose();
			const cached = tunnelService.getCachedTunnels();
			tunnelService.setCached([]);
			const reloaded = store.add(instantiationService.createInstance(TestTunnelContribution));
			tunnelService.setCached(cached);

			assert.deepStrictEqual({ sharing, stopped, reloaded: reloaded.stubProviders.get(address)!.published }, {
				sharing: { remembered: previouslyRemembered ? 'local' : undefined, published: true, disconnects: [] },
				stopped: { published: true, suppressed: false },
				reloaded: true,
			});
		});
	}

	for (const statusFromEvent of [false, true]) {
		test(`does not identify a legacy tunnel from discovery started before ${statusFromEvent ? 'a status event' : 'the initial status'}`, async () => {
			const pendingDiscoveries: DeferredPromise<ITunnelInfo[]>[] = [];
			const tunnelService = store.add(new class extends StubTunnelService {
				override listTunnels(): Promise<ITunnelInfo[]> {
					const discovery = new DeferredPromise<ITunnelInfo[]>();
					pendingDiscoveries.push(discovery);
					return discovery.p;
				}
			}());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const remoteTunnelService = store.add(new StubRemoteTunnelService());
			const storageService = store.add(new InMemoryStorageService());
			const instantiationService = createInstantiationService();
			instantiationService.stub(IStorageService, storageService);
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService);
			instantiationService.stub(ISessionsProvidersService, store.add(new StubSessionsProvidersService()));
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
			instantiationService.stub(INotificationService, new TestNotificationService());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None });
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } });
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, remoteTunnelService);
			instantiationService.stub(IAgentHostFilterService, new StubFilterService());
			const other: ITunnelInfo = { tunnelId: 'other', clusterId: 'use', name: 'Shared Name', tags: [], protocolVersion: 6, hostConnectionCount: 1 };
			const local: ITunnelInfo = { ...other, tunnelId: 'local' };
			const status: TunnelStatus = { type: 'connected', info: { tunnelName: other.name, isAttached: false }, serviceInstallFailed: false };
			const address = `${TUNNEL_ADDRESS_PREFIX}${other.tunnelId}`;
			if (!statusFromEvent) {
				remoteTunnelService.setStatus(status);
			}
			const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
			const testable = contribution as unknown as { _silentStatusCheck(): Promise<void> };
			remoteService.addConnection(
				{ address, name: other.name, clientId: 'other', status: RemoteAgentHostConnectionStatus.connected },
				new class extends mock<IAgentConnection>() { }(),
			);
			const snapshot = () => ({
				remembered: storageService.get('tunnelAgentHost.localTunnelId', StorageScope.APPLICATION),
				suppressed: tunnelService.isAutoConnectSuppressed(other.tunnelId),
				published: contribution.stubProviders.get(address)?.published,
				wired: (contribution.stubProviders.get(address)?.setConnectionCalls.length ?? 0) > 0,
				disconnected: [...tunnelService.disconnectCalls],
			});
			const stale = testable._silentStatusCheck();
			if (statusFromEvent) {
				remoteTunnelService.setStatus(status);
			}
			await timeout(0);
			assert.ok(pendingDiscoveries.length > 1, 'the current status should start a fresh discovery');
			pendingDiscoveries[0].complete([other]);
			await stale;
			remoteService.fireConnectionChange();
			const afterStale = snapshot();
			const fresh = testable._silentStatusCheck();
			for (const discovery of pendingDiscoveries.slice(1)) {
				discovery.complete([other, local]);
			}
			await fresh;
			remoteService.fireConnectionChange();
			const afterFresh = snapshot();
			const pendingBeforeStop = pendingDiscoveries.length;
			remoteTunnelService.setStatus({ type: 'disconnected' });
			const stopped = testable._silentStatusCheck();
			for (const discovery of pendingDiscoveries.slice(pendingBeforeStop)) {
				discovery.complete([other, local]);
			}
			await stopped;
			remoteService.fireConnectionChange();
			const expected = { remembered: undefined, suppressed: false, published: true, wired: true, disconnected: [] };
			assert.deepStrictEqual([afterStale, afterFresh, snapshot()], [expected, expected, expected]);
		});
	}

	for (const web of [false, true]) {
		test(`intentional disconnect ${web ? 'keeps the web tunnel selectable' : 'preserves native persistent removal'}`, async () => {
			const tunnelService = store.add(new StubTunnelService());
			const remoteService = store.add(new StubRemoteAgentHostService());
			const providersService = store.add(new StubSessionsProvidersService());
			const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
			const instantiationService = createInstantiationService();
			instantiationService.stub(ITunnelAgentHostService, tunnelService);
			instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
			instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
			instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
			instantiationService.stub(IHostService, new StubHostService());
			instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
			instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
			const contribution = store.add(instantiationService.createInstance(class extends TestTunnelContribution {
				protected override get isWebPlatform(): boolean { return web; }
			}));
			const tunnel: ITunnelInfo = {
				tunnelId: 'tunnel-dismissed',
				clusterId: 'use',
				name: 'Dismissed Tunnel',
				tags: [],
				protocolVersion: 5,
				hostConnectionCount: 1,
			};
			const address = `${TUNNEL_ADDRESS_PREFIX}${tunnel.tunnelId}`;
			tunnelService.setCached([{ tunnelId: tunnel.tunnelId, clusterId: tunnel.clusterId, name: tunnel.name }]);
			tunnelService.setListed([tunnel]);
			const testable = contribution as unknown as {
				_disconnectTunnel(address: string): Promise<void>;
				_removeTunnel(address: string): Promise<void>;
				_silentStatusCheck(): Promise<void>;
			};

			await testable._disconnectTunnel(address);
			const afterDisconnect = {
				cached: tunnelService.getCachedTunnels().map(cached => cached.tunnelId),
				dismissed: tunnelService.isTunnelDismissed(tunnel.tunnelId),
				autoConnectSuppressed: tunnelService.isAutoConnectSuppressed(tunnel.tunnelId),
				disconnectCalls: [...tunnelService.disconnectCalls],
				providers: providersService.getProviders().map(provider => provider.id),
			};
			await testable._silentStatusCheck();
			const afterDiscovery = {
				cached: tunnelService.getCachedTunnels().map(cached => cached.tunnelId),
				dismissed: tunnelService.isTunnelDismissed(tunnel.tunnelId),
				autoConnectSuppressed: tunnelService.isAutoConnectSuppressed(tunnel.tunnelId),
				providers: providersService.getProviders().map(provider => provider.id),
			};
			await testable._removeTunnel(address);
			const afterRemove = {
				cached: tunnelService.getCachedTunnels().map(cached => cached.tunnelId),
				dismissed: tunnelService.isTunnelDismissed(tunnel.tunnelId),
				providers: providersService.getProviders().map(provider => provider.id),
			};

			assert.deepStrictEqual({
				afterDisconnect,
				afterDiscovery,
				afterRemove,
			}, {
				afterDisconnect: {
					cached: web ? [tunnel.tunnelId] : [],
					dismissed: !web,
					autoConnectSuppressed: web,
					disconnectCalls: [address],
					providers: web ? [`agenthost-${address}`] : [],
				},
				afterDiscovery: {
					cached: web ? [tunnel.tunnelId] : [],
					dismissed: !web,
					autoConnectSuppressed: web,
					providers: web ? [`agenthost-${address}`] : [],
				},
				afterRemove: {
					cached: [],
					dismissed: true,
					providers: [],
				},
			});
		});
	}

	test('clears the provider connection only after a connected transport disconnects', () => {
		const tunnelService = store.add(new StubTunnelService());
		const remoteService = store.add(new StubRemoteAgentHostService());
		const providersService = store.add(new StubSessionsProvidersService());
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		const hostService = new StubHostService();
		const instantiationService = createInstantiationService();
		instantiationService.stub(ITunnelAgentHostService, tunnelService as unknown as ITunnelAgentHostService);
		instantiationService.stub(IRemoteAgentHostService, remoteService as unknown as IRemoteAgentHostService);
		instantiationService.stub(ISessionsProvidersService, providersService as unknown as ISessionsProvidersService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, { notify: () => ({ close() { } }) } as unknown as INotificationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAuthenticationService, { onDidChangeSessions: Event.None } as unknown as IAuthenticationService);
		instantiationService.stub(ITelemetryService, { publicLog2: () => { } } as unknown as ITelemetryService);
		instantiationService.stub(IHostService, hostService);
		instantiationService.stub(IRemoteTunnelService, store.add(new StubRemoteTunnelService()));
		instantiationService.stub(IAgentHostFilterService, new StubFilterService() as unknown as IAgentHostFilterService);
		const contribution = store.add(instantiationService.createInstance(TestTunnelContribution));
		const tunnelId = 'tunnel-disconnect';
		const address = `${TUNNEL_ADDRESS_PREFIX}${tunnelId}`;
		tunnelService.setCached([{ tunnelId, clusterId: 'use', name: 'Disconnect Tunnel' }]);
		remoteService.addConnection({ address, name: 'Disconnect Tunnel', clientId: 'client', status: RemoteAgentHostConnectionStatus.connected }, {} as IAgentConnection);
		const provider = contribution.stubProviders.get(address)!;

		remoteService.fireConnectionChange();
		const whileConnected = provider.clearConnectionCalls.length;
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connecting);
		const whileConnecting = provider.clearConnectionCalls.length;
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connected);
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.disconnected);
		const afterDisconnect = provider.clearConnectionCalls.length;
		remoteService.fireConnectionChange();
		const afterRepeatDisconnect = provider.clearConnectionCalls.length;

		// A transport that drops via an intermediate `connecting` state must
		// still clear: the wired-provider bookkeeping has to survive statuses
		// that are neither connected nor disconnected.
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connected);
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.connecting);
		remoteService.setConnectionStatus(address, RemoteAgentHostConnectionStatus.disconnected);

		assert.deepStrictEqual(
			{ whileConnected, whileConnecting, afterDisconnect, afterRepeatDisconnect, afterConnectingDisconnect: provider.clearConnectionCalls.length },
			{ whileConnected: 0, whileConnecting: 0, afterDisconnect: 1, afterRepeatDisconnect: 1, afterConnectingDisconnect: 2 },
		);
	});
});
