/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { autorun, constObservable, waitForState } from '../../../../../../../base/common/observable.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { StringSHA1 } from '../../../../../../../base/common/hash.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { getComparisonKey } from '../../../../../../../base/common/resources.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { devContainerSamples, devContainerSampleUri } from '../../../../../../../platform/agentHost/common/devContainerSamples.js';
import { findDevContainerEnvironment } from '../../../../../../../platform/agentHost/common/devContainerEnvironments.js';
import { getAgentHostExtensionInitializeResultMeta } from '../../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { DevContainerFolderContainersError, IDevContainerAgentHostMainService, IDevContainerEngines, IDevContainerHostFolderContainer } from '../../../../../../../platform/agentHost/common/devContainerAgentHost.js';
import { resolveDevContainerSourceWorkspace } from '../../../../browser/openInVSCodeUtils.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostProtocolClient } from '../../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { AgentHostTransportFailureReason } from '../../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, toAgentHostUri } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { agentHostUri } from '../../../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { getEntryAddress, IRemoteAgentHostConnectionFactory, IRemoteAgentHostConnectionInfo, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { ITelemetryData, ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, ResourceTrustRequestOptions } from '../../../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { ISessionsProvidersService } from '../../../../browser/sessionsProvidersService.js';
import { ISession } from '../../../../../../services/sessions/common/session.js';
import { ISessionChangeEvent, ISessionsProvider } from '../../../../common/sessionsProvider.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerDiscoveryEnabledSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerIdleTimeoutSettingId, DevContainerWslcEnabledSettingId, IDevContainerAgentHostConnection, IDevContainerAgentHostConnector, LocalDevContainerEnvironmentHost } from '../../../../common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../browser/devContainerAgentHostService.js';
import { DevContainerFolderDiscovery } from '../../browser/devContainerFolderDiscovery.js';
import { IRemoteAgentHostSessionsProviderConfig, RemoteAgentHostSessionsProvider } from '../../browser/remoteAgentHostSessionsProvider.js';

/** Stands in for the protocol client the factory hands back to the service. */
class TestAgentConnection extends mock<AgentHostProtocolClient>() implements IDisposable {
	override get clientId(): string { return 'dev-container-client'; }
	disposed = false;

	override dispose(): void {
		this.disposed = true;
	}
}

function devContainerAddress(workspaceUri: URI): string {
	const sha = new StringSHA1();
	sha.update(getComparisonKey(workspaceUri));
	return `devcontainer:${sha.digest()}`;
}

class TestRemoteAgentHostService extends mock<IRemoteAgentHostService>() implements IDisposable {
	override configuredEntries: readonly IRemoteAgentHostEntry[] = [];
	private readonly _onDidChangeConnections = new Emitter<void>();
	override readonly onDidChangeConnections = this._onDidChangeConnections.event;
	private readonly _onDidChangeConfiguredEntries = new Emitter<void>();
	override readonly onDidChangeConfiguredEntries = this._onDidChangeConfiguredEntries.event;
	private readonly _onDidChangeDisplayName = new Emitter<string>();
	override readonly onDidChangeDisplayName = this._onDidChangeDisplayName.event;
	private readonly _displayNames = new Map<string, string>();
	private _connections: IRemoteAgentHostConnectionInfo[] = [];
	private readonly _hostConnections = new Map<string, IAgentConnection>();
	private _factory: IRemoteAgentHostConnectionFactory | undefined;
	private _pendingConnect: Promise<void> | undefined;

	stagedEntry: IRemoteAgentHostEntry | undefined;
	removedAddress: string | undefined;
	connection: (IAgentConnection & IDisposable) | undefined;
	transportDisposable: IDisposable | undefined;

	override get connections(): readonly IRemoteAgentHostConnectionInfo[] {
		return [
			...[...this._hostConnections.keys()].map(address => ({ address, name: address, clientId: `${address}-client`, status: RemoteAgentHostConnectionStatus.connected })),
			...this._connections,
		];
	}

	/** Connects or disconnects an SSH, Tunnel, or WSL source host. */
	setHostConnection(address: string, connection: IAgentConnection | undefined): void {
		if (connection) {
			this._hostConnections.set(address, connection);
		} else {
			this._hostConnections.delete(address);
		}
		this._onDidChangeConnections.fire();
	}

	setConfiguredEntries(entries: readonly IRemoteAgentHostEntry[]): void {
		this.configuredEntries = entries;
		this._onDidChangeConfiguredEntries.fire();
	}

	override getDisplayNameOverride(address: string): string | undefined {
		return this._displayNames.get(address);
	}

	override setDisplayName(address: string, name: string | undefined): void {
		if (name === undefined) {
			this._displayNames.delete(address);
		} else {
			this._displayNames.set(address, name);
		}
		this._onDidChangeDisplayName.fire(address);
	}

	override getConnection(address: string): IAgentConnection | undefined {
		const hostConnection = this._hostConnections.get(address);
		if (hostConnection) {
			return hostConnection;
		}
		return this._connections.some(connection => connection.address === address && RemoteAgentHostConnectionStatus.isConnected(connection.status))
			? this.connection
			: undefined;
	}

	override registerConnectionFactory(factory: IRemoteAgentHostConnectionFactory): IDisposable {
		this._factory = factory;
		return toDisposable(() => {
			if (this._factory === factory) {
				this._factory = undefined;
			}
		});
	}

	override reconnect(address: string, userInitiated = true): void {
		const entry = this._factory?.entries.get().find(entry => getEntryAddress(entry) === address);
		if (!entry || !this._factory) {
			return;
		}
		this.stagedEntry = entry;
		this._pendingConnect = this._factory.createConnection(entry, { userInitiated }).then(createdConnection => {
			this.connection = createdConnection.connection;
			this.transportDisposable = createdConnection.transportDisposable;
			this._connections = [{
				address,
				name: entry.name,
				clientId: createdConnection.connection.clientId,
				defaultDirectory: '/workspace',
				status: RemoteAgentHostConnectionStatus.connected,
			}];
			this._onDidChangeConnections.fire();
		});
	}

	override async waitForConnection(address: string): Promise<IRemoteAgentHostConnectionInfo> {
		await this._pendingConnect;
		const connection = this._connections.find(candidate => candidate.address === address);
		if (!connection) {
			throw new Error(`No connection for ${address}`);
		}
		return connection;
	}

	override async removeRemoteAgentHost(address: string): Promise<void> {
		this.removedAddress = address;
		this.dropConnection();
	}

	dropConnection(): void {
		this._connections = [];
		this._onDidChangeConnections.fire();
		this.transportDisposable?.dispose();
		this.connection?.dispose();
	}

	setConnectionStatus(status: RemoteAgentHostConnectionStatus): void {
		this._connections = this._connections.map(connection => ({ ...connection, status }));
		this._onDidChangeConnections.fire();
	}

	dispose(): void {
		this._onDidChangeConnections.dispose();
		this._onDidChangeConfiguredEntries.dispose();
		this._onDidChangeDisplayName.dispose();
	}
}

class TestSessionsProvidersService extends Disposable implements ISessionsProvidersService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChangeProviders = Event.None;
	readonly providers = new Map<string, ISessionsProvider>();

	batchProviderChanges<T>(fn: () => T): T {
		return fn();
	}

	registerProvider(provider: ISessionsProvider): IDisposable {
		this.providers.set(provider.id, provider);
		return toDisposable(() => this.providers.delete(provider.id));
	}

	registerSessionBackend(): IDisposable {
		throw new Error('Unexpected internal session backend');
	}

	getProviders(): ISessionsProvider[] {
		return Array.from(this.providers.values());
	}

	getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
		return this.providers.get(providerId) as T | undefined;
	}
}

class TestProvider extends mock<RemoteAgentHostSessionsProvider>() {
	override readonly id: string;
	override get devContainerSourceWorkspace(): URI | undefined { return this.config.devContainerSourceWorkspaceUri; }
	readonly sessionsChangedEmitter = new Emitter<ISessionChangeEvent>();
	override readonly onDidChangeSessions = this.sessionsChangedEmitter.event;
	readonly testSession = new class extends mock<ISession>() { }();
	sessionPublished = false;
	wiredConnection: IAgentConnection | undefined;
	defaultDirectory: string | undefined;
	status = RemoteAgentHostConnectionStatus.disconnected;
	disposed = false;
	clearConnectionCalls = 0;
	sandboxSupported: boolean | undefined;
	readonly labels: string[] = [];
	readonly forgotten: string[] = [];

	constructor(readonly config: IRemoteAgentHostSessionsProviderConfig) {
		super();
		this.id = `agenthost-${agentHostAuthority(config.address)}`;
	}

	override get label(): string { return this.config.name; }

	override setConnection(connection: IAgentConnection, defaultDirectory?: string): void {
		this.wiredConnection = connection;
		this.defaultDirectory = defaultDirectory;
	}

	override setConnectionStatus(status: RemoteAgentHostConnectionStatus): void {
		this.status = status;
	}

	override setLabel(name: string): void {
		this.labels.push(name);
	}

	override setDevContainerSandboxSupported(supported: boolean | undefined): void {
		this.sandboxSupported = supported;
	}

	override clearConnection(): void {
		this.clearConnectionCalls++;
		this.wiredConnection = undefined;
		this.defaultDirectory = undefined;
	}

	override forgetSessions(): void {
		this.forgotten.push(this.disposed ? 'after disposal' : 'before disposal');
	}

	override getSessions(): ISession[] {
		return this.sessionPublished ? [this.testSession] : [];
	}

	publishSession(): void {
		this.sessionPublished = true;
		this.sessionsChangedEmitter.fire({ added: [this.testSession], removed: [], changed: [] });
	}

	removeSession(): void {
		this.sessionPublished = false;
		this.sessionsChangedEmitter.fire({ added: [], removed: [this.testSession], changed: [] });
	}

	override dispose(): void {
		this.disposed = true;
		this.sessionsChangedEmitter.dispose();
	}
}

/** Records the telemetry events of the service, which the Agents window reports. */
class TestTelemetryService extends mock<ITelemetryService>() {
	readonly events: { readonly eventName: string; readonly data: unknown }[] = [];
	override publicLog2(eventName: string, data?: ITelemetryData): void {
		this.events.push({ eventName, data });
	}
}

class TestDevContainerAgentHostService extends DevContainerAgentHostService {
	provider: TestProvider | undefined;
	publishSessionOnCreate = false;

	constructor(...args: [IInstantiationService, IRemoteAgentHostService, ISessionsProvidersService, IStorageService, IConfigurationService?, { readonly trusted?: (uri: URI) => boolean; readonly requestTrust?: (uri: URI) => Promise<boolean> }?, ITelemetryService?, ILogService?]) {
		const [instantiationService, remoteService, providersService, storageService, configurationService, trust, telemetryService, logService] = args;
		super(
			instantiationService, remoteService, providersService, storageService,
			new class extends mock<IWorkspaceTrustRequestService>() {
				override async requestResourcesTrust(options: ResourceTrustRequestOptions) { return trust?.requestTrust ? trust.requestTrust(options.uri) : true; }
			}(),
			new class extends mock<IWorkspaceTrustManagementService>() {
				override async getUriTrustInfo(uri: URI) { return { uri, trusted: trust?.trusted?.(uri) ?? true }; }
			}(),
			configurationService ?? new TestConfigurationService(), logService ?? new NullLogService(),
			telemetryService ?? NullTelemetryService,
			new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = true; }(),
		);
	}

	protected override _createProvider(config: IRemoteAgentHostSessionsProviderConfig): RemoteAgentHostSessionsProvider {
		this.provider = new TestProvider(config);
		this.provider.sessionPublished = this.publishSessionOnCreate;
		return this.provider as unknown as RemoteAgentHostSessionsProvider;
	}

	protected override async _waitForSessionTypes(): Promise<void> { }
}

suite('Dev Container Agent Host Service', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setupEnvironments(removeContainer: (workspaceUri: URI) => Promise<boolean> = async () => true, options: { readonly localDocker?: boolean; readonly stored?: readonly unknown[]; readonly beforeConnect?: () => Promise<void> } = {}) {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		const remoteService = store.add(new TestRemoteAgentHostService());
		remoteService.configuredEntries = [{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }];
		const storage = store.add(new InMemoryStorageService());
		if (options.stored) {
			storage.store('devContainerAgentHost.environments', JSON.stringify(options.stored), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		const configurationService = new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [DevContainerEnvironmentsEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true });
		const providersService = store.add(new TestSessionsProvidersService());
		const telemetry = new TestTelemetryService();
		const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, storage, configurationService, undefined, telemetry));
		const createdUris: URI[] = [];
		const removedUris: URI[] = [];
		const requestedNames: (string | undefined)[] = [];
		const requestedEngines: { readonly engine?: string; readonly promptForEngine?: boolean }[] = [];
		const automatic: boolean[] = [];
		store.add(service.registerConnector({
			isAvailable: async () => true,
			isLocalContainerEngineAvailable: async () => !!options.localDocker,
			showLog: async () => { },
			createConnection: async (workspaceUri, address, _token, requested) => {
				createdUris.push(workspaceUri);
				requestedNames.push(requested?.name);
				requestedEngines.push({ engine: requested?.engine, promptForEngine: requested?.promptForEngine });
				automatic.push(!!requested?.automatic);
				await options.beforeConnect?.();
				// The host names the connection as requested, as the real connector does, and reports the engine it chose.
				return { address, name: requested?.name ?? 'Dev Container on Build', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/ubuntu-2' }), transportFactory: () => undefined as never, defaultDirectory: '/workspaces/ubuntu-2', engine: requested?.engine ?? 'docker' };
			},
			removeContainer: async workspaceUri => {
				removedUris.push(workspaceUri);
				return removeContainer(workspaceUri);
			},
		}));
		const dockerChecks: string[] = [];
		const createHostConnection = () => new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: getAgentHostExtensionInitializeResultMeta(true, true) });
			override readonly devContainerService = new class extends mock<IDevContainerAgentHostMainService>() {
				override async isDockerAvailable() { dockerChecks.push('checked'); return true; }
			}();
		}();
		return { service, remoteService, storage, createdUris, removedUris, requestedNames, requestedEngines, automatic, createHostConnection, providersService, dockerChecks, configurationService, telemetry };
	}

	test('passes the engine choice only to the connection that creates an environment, which then keeps and remembers its engine', async () => {
		const { service, requestedEngines, storage } = setupEnvironments(undefined, { localDocker: true });
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		const created = await service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'agentTool', engine: 'wslc', promptForEngine: false });
		const stored = JSON.parse(storage.get('devContainerAgentHost.environments', StorageScope.APPLICATION)!);
		const provider = service.provider!;
		await provider.config.disconnectOnDemand!();
		await provider.config.connectOnDemand!();
		await service.deleteEnvironment(created.address);
		assert.deepStrictEqual({ createdEngine: created.engine, storedEngines: stored.map((environment: { engine?: string }) => environment.engine), requestedEngines }, {
			createdEngine: 'wslc',
			storedEngines: ['wslc'],
			// Later connections request the remembered engine without asking, so a failed lookup cannot recreate the environment in Docker.
			requestedEngines: [{ engine: 'wslc', promptForEngine: false }, { engine: 'wslc', promptForEngine: undefined }],
		});
	});

	test('connects restored environments with their remembered engine, and others with the engine their lookup finds', async () => {
		const { service, providersService, requestedEngines } = setupEnvironments(undefined, {
			localDocker: true,
			stored: [
				{ id: 'wslc', sourceAddress: LocalDevContainerEnvironmentHost, name: 'WSLc Dev Container', engine: 'wslc' },
				{ id: 'unknown', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Dev Container', engine: 'podman' },
			],
		});
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		for (const provider of providersService.getProviders().filter((provider): provider is TestProvider => provider instanceof TestProvider)) {
			await provider.config.connectOnDemand!();
		}
		assert.deepStrictEqual(requestedEngines, [{ engine: 'wslc', promptForEngine: undefined }, { engine: undefined, promptForEngine: undefined }]);
	});

	test('checks Docker again on a host that was removed and configured again', async () => {
		const { service, remoteService, createHostConnection, dockerChecks } = setupEnvironments();
		const entries = remoteService.configuredEntries;
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));
		remoteService.setConfiguredEntries([]);
		const removed = [...service.environmentHosts.get()];
		remoteService.setConfiguredEntries(entries);
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));
		assert.deepStrictEqual({ removed, dockerChecks: dockerChecks.length }, { removed: [], dockerChecks: 2 });
	});

	test('discovers local container environments after the Docker executable setting changes', async () => {
		const options = { localDocker: false };
		const { service, configurationService } = setupEnvironments(undefined, options);
		await timeout(0);
		const unavailable = [...service.environmentHosts.get()];

		options.localDocker = true;
		await configurationService.setUserConfiguration('dev.containers.dockerPath', 'podman');
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === 'dev.containers.dockerPath' }));
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));

		assert.deepStrictEqual({ unavailable, available: [...service.environmentHosts.get()] }, {
			unavailable: [],
			available: [LocalDevContainerEnvironmentHost],
		});
	});

	test('offers a host with only WSLc for new environments only while WSLc is on', async () => {
		const { service, remoteService, configurationService } = setupEnvironments();
		await configurationService.setUserConfiguration(DevContainerWslcEnabledSettingId, false);
		remoteService.setHostConnection('ssh:build', new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: getAgentHostExtensionInitializeResultMeta(true, true) });
			override readonly devContainerService = new class extends mock<IDevContainerAgentHostMainService>() {
				override async getEngines(): Promise<IDevContainerEngines> { return { available: ['wslc'] }; }
			}();
		}());
		await timeout(0);
		const off = [...service.environmentHosts.get()];
		const created = await service.createEnvironment('ssh:build', { origin: 'remoteEnvironments' }).then(() => 'created', error => (error as Error).message);

		await configurationService.setUserConfiguration(DevContainerWslcEnabledSettingId, true);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === DevContainerWslcEnabledSettingId }));
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));

		assert.deepStrictEqual({ off, created, on: [...service.environmentHosts.get()] }, {
			off: [],
			created: 'Dev Container environments are not available on this host. Connect to it and make sure Docker is installed.',
			on: ['ssh:build'],
		});
	});

	test('creates environments on Docker hosts that connect and disconnect with the host until deleted', async () => {
		const { service, remoteService, storage, createdUris, removedUris, createHostConnection } = setupEnvironments();
		const hostsWhileDisconnected = [...service.environmentHosts.get()];
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));

		const environment = await service.createEnvironment('ssh:build', { origin: 'remoteEnvironments' });
		const provider = service.provider!;
		const snapshot = () => ({ status: provider.status.kind, connected: !!provider.wiredConnection, defaultDirectory: provider.defaultDirectory });
		const created = snapshot();
		remoteService.setHostConnection('ssh:build', undefined);
		await timeout(0);
		const hostDisconnected = snapshot();
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await timeout(0);
		const hostReconnected = snapshot();
		await service.deleteEnvironment(environment.address);

		assert.deepStrictEqual({
			hostsWhileDisconnected,
			environment: { sourceAddress: environment.sourceAddress, providerId: environment.providerId, workspaceUri: environment.workspaceUri?.toString() },
			providerConfig: { name: provider.config.name, host: provider.config.devContainerEnvironmentHost, canRemove: provider.config.canRemove, sourceWorkspace: provider.config.devContainerSourceWorkspaceUri },
			stagedEntry: remoteService.stagedEntry?.connection,
			sources: [...createdUris, ...removedUris].map(uri => findDevContainerEnvironment(uri)?.sourceAuthority),
			created, hostDisconnected, hostReconnected,
			deleted: { environments: service.environments.get(), providerDisposed: provider.disposed, stored: storage.get('devContainerAgentHost.environments', StorageScope.APPLICATION) },
		}, {
			hostsWhileDisconnected: [],
			environment: { sourceAddress: 'ssh:build', providerId: provider.id, workspaceUri: agentHostUri(agentHostAuthority(environment.address), '/workspaces/ubuntu-2').toString() },
			providerConfig: { name: 'Dev Container', host: 'ssh:build', canRemove: false, sourceWorkspace: undefined },
			// Open in VS Code identifies the container by the volume and folder of its workspace.
			stagedEntry: { type: RemoteAgentHostEntryType.DevContainer, address: environment.address, environmentId: findDevContainerEnvironment(createdUris[0])?.environmentId, volume: { volumeName: 'ubuntu-2', folder: 'ubuntu-2' }, hostAuthority: 'ssh-remote+build' },
			sources: [agentHostAuthority('ssh:build'), agentHostAuthority('ssh:build'), agentHostAuthority('ssh:build')],
			created: { status: 'connected', connected: true, defaultDirectory: '/workspaces/ubuntu-2' },
			hostDisconnected: { status: 'disconnected', connected: false, defaultDirectory: undefined },
			hostReconnected: { status: 'connected', connected: true, defaultDirectory: '/workspaces/ubuntu-2' },
			deleted: { environments: [], providerDisposed: true, stored: undefined },
		});
	});

	test('environments on this computer need no source host and connect when created or first used, not when restored', async () => {
		const { service, createdUris, removedUris, providersService } = setupEnvironments(undefined, {
			localDocker: true,
			stored: [{ id: 'restored', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Dev Container' }],
		});
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		const restored = providersService.getProviders().find((provider): provider is TestProvider => provider instanceof TestProvider)!;
		await timeout(0);
		const afterRestore = { status: restored.status.kind, connections: createdUris.length };
		await restored.config.connectOnDemand!();
		const afterFirstUse = { status: restored.status.kind, connections: createdUris.length };
		let announced: { readonly providerId: string; readonly connections: number } | undefined;
		const created = await service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'remoteEnvironments', onWillConnect: environment => announced = { providerId: environment.providerId, connections: createdUris.length } });
		const afterCreate = { status: service.provider!.status.kind, host: service.provider!.config.devContainerEnvironmentHost, connections: createdUris.length, announcedBeforeConnecting: announced?.providerId === created.providerId && announced.connections === 1 };
		await service.deleteEnvironment(created.address);
		assert.deepStrictEqual({
			hosts: [...service.environmentHosts.get()],
			afterRestore, afterFirstUse, afterCreate,
			sources: [...createdUris, ...removedUris].map(uri => findDevContainerEnvironment(uri)?.sourceAuthority),
			environments: service.environments.get().map(environment => environment.sourceAddress),
		}, {
			hosts: [LocalDevContainerEnvironmentHost],
			afterRestore: { status: 'disconnected', connections: 0 },
			afterFirstUse: { status: 'connected', connections: 1 },
			afterCreate: { status: 'connected', host: LocalDevContainerEnvironmentHost, connections: 2, announcedBeforeConnecting: true },
			sources: ['local', 'local', 'local'],
			environments: [LocalDevContainerEnvironmentHost],
		});
	});

	test('names the connection of each environment after the environment, so environments on the same host differ', async () => {
		const { service, remoteService, requestedNames } = setupEnvironments(undefined, { localDocker: true });
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		const connectionNames: (string | undefined)[] = [];
		let address = '';
		for (let index = 0; index < 2; index++) {
			address = (await service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'remoteEnvironments' })).address;
			connectionNames.push(remoteService.stagedEntry?.name);
		}
		// The connection factory rebuilds a connection, e.g., after its relay closed, with the same name.
		remoteService.reconnect(address, false);
		await remoteService.waitForConnection(address);
		assert.deepStrictEqual({ connectionNames, requestedNames }, {
			connectionNames: ['Dev Container', 'Dev Container 2'],
			requestedNames: ['Dev Container', 'Dev Container 2', 'Dev Container 2'],
		});
	});

	test('drops the disposed client of an environment whose relay closed for good, so first use connects again', async () => {
		const { service, remoteService, createdUris } = setupEnvironments(undefined, { localDocker: true });
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		await service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'remoteEnvironments' });
		const provider = service.provider!;
		remoteService.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		const closed = { status: provider.status.kind, connected: !!provider.wiredConnection };
		await provider.config.connectOnDemand!();
		assert.deepStrictEqual({ closed, reopened: { status: provider.status.kind, connected: !!provider.wiredConnection, connections: createdUris.length } }, {
			closed: { status: 'disconnected', connected: false },
			reopened: { status: 'connected', connected: true, connections: 2 },
		});
	});

	test('keeps an environment whose creation was cancelled by disconnecting its host, without connecting the host to remove it', async () => {
		const host: { disconnect?: () => void } = {};
		const { service, remoteService, removedUris, createHostConnection } = setupEnvironments(undefined, {
			beforeConnect: async () => {
				host.disconnect?.();
				throw new CancellationError();
			},
		});
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));
		host.disconnect = () => remoteService.setHostConnection('ssh:build', undefined);
		await assert.rejects(service.createEnvironment('ssh:build', { origin: 'remoteEnvironments' }), /Canceled/);
		assert.deepStrictEqual({ environments: service.environments.get().map(environment => environment.sourceAddress), removals: removedUris.length }, { environments: ['ssh:build'], removals: 0 });
	});

	test('removes the sessions of an environment deleted here or in another window, not of one hidden by disabling environments', async () => {
		const stored = [
			{ id: 'deleted-here', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Dev Container' },
			{ id: 'deleted-elsewhere', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Dev Container 2' },
			{ id: 'hidden', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Dev Container 3' },
		];
		const { service, storage, providersService, configurationService } = setupEnvironments(undefined, { localDocker: true, stored });
		await waitForState(service.environmentHosts, hosts => hosts.has(LocalDevContainerEnvironmentHost));
		const providers = providersService.getProviders().filter((provider): provider is TestProvider => provider instanceof TestProvider);
		await service.deleteEnvironment(service.environments.get().find(environment => environment.providerId === providers[0].id)!.address);
		storage.store('devContainerAgentHost.environments', JSON.stringify(stored.slice(2)), StorageScope.APPLICATION, StorageTarget.MACHINE);
		await configurationService.setUserConfiguration(DevContainerEnvironmentsEnabledSettingId, false);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === DevContainerEnvironmentsEnabledSettingId }));
		await timeout(0);
		assert.deepStrictEqual(providers.map(provider => ({ name: provider.config.name, forgotten: provider.forgotten, disposed: provider.disposed })), [
			{ name: 'Dev Container', forgotten: ['before disposal'], disposed: true },
			{ name: 'Dev Container 2', forgotten: ['before disposal'], disposed: true },
			{ name: 'Dev Container 3', forgotten: [], disposed: true },
		]);
	});

	test('does not reconnect an environment whose deletion connects its host', async () => {
		const host = { connect: () => { } };
		const { service, remoteService, createdUris, createHostConnection } = setupEnvironments(async () => {
			// The connector connects a disconnected host to remove the container there.
			host.connect();
			await timeout(0);
			return true;
		});
		host.connect = () => remoteService.setHostConnection('ssh:build', createHostConnection());
		host.connect();
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));
		const environment = await service.createEnvironment('ssh:build', { origin: 'remoteEnvironments' });
		remoteService.setHostConnection('ssh:build', undefined);
		await timeout(0);
		await service.deleteEnvironment(environment.address);
		await timeout(0);
		assert.deepStrictEqual({ connections: createdUris.length, environments: service.environments.get() }, { connections: 1, environments: [] });
	});

	test('reports creating environments and deleting them with their age and whether they had sessions, but not removing one whose creation failed', async () => {
		const day = 24 * 60 * 60 * 1000;
		const connect: { failure?: Error } = {};
		const { service, remoteService, createHostConnection, providersService, configurationService, telemetry } = setupEnvironments(undefined, {
			localDocker: true,
			stored: [
				{ id: 'legacy', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Legacy', engine: 'docker' },
				{ id: 'aged', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Aged', created: Date.now() - 3.5 * day },
				{ id: 'coalesced', sourceAddress: LocalDevContainerEnvironmentHost, name: 'Coalesced' },
			],
			beforeConnect: async () => {
				const failure = connect.failure;
				connect.failure = undefined;
				if (failure) {
					throw failure;
				}
			},
		});
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build') && hosts.has(LocalDevContainerEnvironmentHost));
		const provider = (name: string) => providersService.getProviders().find((provider): provider is TestProvider => provider instanceof TestProvider && provider.config.name === name)!;
		// A restored provider can list its cached sessions without announcing them, which restoring the environments again notices.
		provider('Legacy').sessionPublished = true;
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === DevContainerEnvironmentsEnabledSettingId }));
		provider('Legacy').removeSession();
		// A session that was added and removed within one notification is only reported as removed.
		provider('Coalesced').sessionsChangedEmitter.fire({ added: [], removed: [provider('Coalesced').testSession], changed: [] });
		const created = await service.createEnvironment('ssh:build', { origin: 'agentTool', engine: 'wslc', promptForEngine: false });
		// It counts as having had sessions after its last one was removed.
		service.provider!.publishSession();
		service.provider!.removeSession();
		connect.failure = new Error('Docker failed');
		await assert.rejects(service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'remoteEnvironments' }), /Docker failed/);
		connect.failure = new CancellationError();
		await assert.rejects(service.createEnvironment(LocalDevContainerEnvironmentHost, { origin: 'remoteEnvironments' }), /Canceled/);
		const named = (name: string) => service.environments.get().find(environment => environment.providerId === provider(name).id)!.address;
		await service.deleteEnvironment(created.address);
		await service.deleteEnvironment(named('Legacy'));
		await service.deleteEnvironment(named('Aged'));
		await service.deleteEnvironment(named('Coalesced'));
		const create = { action: 'create', ageDays: undefined, hadSessions: undefined };
		const deleted = { action: 'delete', outcome: 'deleted', origin: undefined };
		assert.deepStrictEqual(telemetry.events.filter(event => event.eventName === 'vscodeAgents.devContainer/environmentLifecycle').map(event => event.data), [
			{ ...create, outcome: 'created', origin: 'agentTool', hostKind: 'ssh', engine: 'wslc' },
			{ ...create, outcome: 'failed', origin: 'remoteEnvironments', hostKind: 'local', engine: undefined },
			{ ...create, outcome: 'cancelled', origin: 'remoteEnvironments', hostKind: 'local', engine: undefined },
			{ ...deleted, hostKind: 'ssh', engine: 'wslc', ageDays: 0, hadSessions: true },
			// Environments created before their creation time was stored have no age.
			{ ...deleted, hostKind: 'local', engine: 'docker', ageDays: undefined, hadSessions: true },
			{ ...deleted, hostKind: 'local', engine: undefined, ageDays: 3, hadSessions: false },
			{ ...deleted, hostKind: 'local', engine: undefined, ageDays: undefined, hadSessions: true },
		]);
	});

	test('tells the connector which connections of environments are made without user action', async () => {
		const { service, remoteService, createHostConnection, automatic } = setupEnvironments();
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await waitForState(service.environmentHosts, hosts => hosts.has('ssh:build'));
		const environment = await service.createEnvironment('ssh:build', { origin: 'remoteEnvironments' });
		// Reconnecting the host connects its environments.
		remoteService.setHostConnection('ssh:build', undefined);
		await timeout(0);
		remoteService.setHostConnection('ssh:build', createHostConnection());
		await timeout(0);
		// The connection factory rebuilds a connection, e.g., after its relay closed, or as the user reconnects it.
		remoteService.reconnect(environment.address, false);
		await remoteService.waitForConnection(environment.address);
		remoteService.reconnect(environment.address, true);
		await remoteService.waitForConnection(environment.address);
		assert.deepStrictEqual(automatic, [false, true, true, false]);
	});

	test('publishes inspected sandbox support even when the first connection fails', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService, store.add(new TestRemoteAgentHostService()), store.add(new TestSessionsProvidersService()), store.add(new InMemoryStorageService()),
		));
		const source = URI.file('/unsupported-project');
		const changes = store.add(new Emitter<{ workspaceUri: URI; supported: boolean }>());
		const observed: (boolean | undefined)[] = [];
		store.add(service.onDidChangeAvailability(() => observed.push(service.getSandboxSupported(source))));
		const connector = {
			isAvailable: async () => true,
			showLog: async () => { },
			onDidChangeSandboxSupport: changes.event,
			createConnection: async () => {
				changes.fire({ workspaceUri: source, supported: false });
				throw new Error('Unsupported sandbox startup');
			},
		};
		store.add(service.registerConnector(connector));
		observed.length = 0;
		await assert.rejects(service.connect(source, CancellationToken.None, { sandboxEnabled: true }), /Unsupported sandbox startup/);
		assert.deepStrictEqual({ support: service.getSandboxSupported(source), observed }, { support: false, observed: [false] });
	});

	for (const supported of [false, true]) {
		test(`preserves inspection notifications when the connection result omits support (supported: ${supported})`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			const providersService = store.add(new TestSessionsProvidersService());
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
			const source = URI.file('/notified-project');
			const changes = store.add(new Emitter<{ workspaceUri: URI; supported: boolean }>());
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				onDidChangeSandboxSupport: changes.event,
				createConnection: async (_workspace, address) => {
					changes.fire({ workspaceUri: source, supported });
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker' };
				},
				stopContainer: async () => true,
			}));
			const target = await service.connect(source, CancellationToken.None);
			assert.deepStrictEqual({ knownSupport: service.getSandboxSupported(source), providerSupport: service.provider?.sandboxSupported }, { knownSupport: supported, providerSupport: supported });
			await target.release();
		});
	}

	for (const initialSupport of [false, true]) {
		test(`keeps soft reconnect inspection authoritative (initial support: ${initialSupport})`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			const providersService = store.add(new TestSessionsProvidersService());
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
			const source = URI.file('/soft-reconnect-project');
			const changes = store.add(new Emitter<{ workspaceUri: URI; supported: boolean }>());
			let connectorCalls = 0;
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				onDidChangeSandboxSupport: changes.event,
				createConnection: async (_workspace, address) => {
					connectorCalls++;
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: initialSupport };
				},
				stopContainer: async () => true,
			}));
			const target = await service.connect(source, CancellationToken.None);
			remoteService.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
			changes.fire({ workspaceUri: source, supported: !initialSupport });
			remoteService.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
			assert.deepStrictEqual({
				knownSupport: service.getSandboxSupported(source),
				providerSupport: service.provider?.sandboxSupported,
				connectorCalls,
			}, { knownSupport: !initialSupport, providerSupport: !initialSupport, connectorCalls: 1 });
			await target.release();
		});
	}

	for (const sandboxEnabled of [false, true]) {
		test(`restores the requested sandbox startup choice after archival and window restoration (requested: ${sandboxEnabled})`, async () => {
			const storage = store.add(new InMemoryStorageService());
			const source = URI.file('/restored-sandbox-project');
			const firstInstantiation = store.add(new TestInstantiationService());
			const firstService = store.add(new TestDevContainerAgentHostService(firstInstantiation, store.add(new TestRemoteAgentHostService()), store.add(new TestSessionsProvidersService()), storage));
			firstInstantiation.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(firstService.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspace, address) => ({
					address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }),
					transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: !sandboxEnabled,
				}),
				stopContainer: async () => true,
				removeContainer: async () => true,
			}));
			const target = await firstService.connect(source, CancellationToken.None, { sandboxEnabled });
			firstService.provider!.publishSession();
			await target.release();
			assert.strictEqual(await firstService.provider!.config.devContainerLifecycle!.remove('delete'), true);
			firstService.dispose();

			const restoredInstantiation = store.add(new TestInstantiationService());
			const restoredService = store.add(new TestDevContainerAgentHostService(restoredInstantiation, store.add(new TestRemoteAgentHostService()), store.add(new TestSessionsProvidersService()), storage));
			const options: { readonly resume: boolean; readonly sandboxEnabled?: boolean }[] = [];
			restoredInstantiation.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(restoredService.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspace, address, _token, requested) => {
					options.push(requested!);
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: sandboxEnabled };
				},
				stopContainer: async () => true,
			}));
			assert.ok(restoredService.provider);
			await restoredService.provider.config.connectOnDemand!();
			assert.deepStrictEqual(options, [{ resume: true, sandboxEnabled }]);
		});
	}

	for (const sandboxEnabled of [false, true]) {
		test(`retains requested sandbox startup on lifecycle recreation (requested: ${sandboxEnabled})`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			const providersService = store.add(new TestSessionsProvidersService());
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
			const source = URI.file('/recreated-project');
			const options: { readonly resume: boolean; readonly sandboxEnabled?: boolean }[] = [];
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspace, address, _token, requested) => {
					options.push(requested!);
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: options.length === 1 ? !sandboxEnabled : sandboxEnabled };
				},
				stopContainer: async () => true,
				removeContainer: async () => true,
			}));
			const target = await service.connect(source, CancellationToken.None, { sandboxEnabled });
			const lifecycle = service.provider!.config.devContainerLifecycle!;
			await target.release();
			assert.strictEqual(await lifecycle.remove('delete'), true);
			assert.strictEqual(service.getSandboxSupported(source), undefined);
			await lifecycle.connect();
			assert.deepStrictEqual(options, [{ resume: true, sandboxEnabled }, { resume: true, sandboxEnabled }]);
			assert.strictEqual(service.getSandboxSupported(source), sandboxEnabled);
		});

		test(`factory reconnect keeps the request separate from support (requested: ${sandboxEnabled})`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			const providersService = store.add(new TestSessionsProvidersService());
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
			const source = URI.file('/factory-reconnect-project');
			const options: { readonly resume: boolean; readonly sandboxEnabled?: boolean }[] = [];
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspace, address, _token, requested) => {
					options.push(requested!);
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: options.length === 1 ? !sandboxEnabled : sandboxEnabled };
				},
				stopContainer: async () => true,
			}));
			const target = await service.connect(source, CancellationToken.None, { sandboxEnabled });
			remoteService.reconnect(devContainerAddress(source));
			await remoteService.waitForConnection(devContainerAddress(source));
			// The rebuilt connection requests the engine of the first.
			assert.deepStrictEqual(options, [{ resume: true, sandboxEnabled }, { resume: true, sandboxEnabled, engine: 'docker' }]);
			assert.strictEqual(service.getSandboxSupported(source), sandboxEnabled);
			await target.release();
		});
	}

	test('preserves unknown support on a factory reconnect without an inspection result', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteService = store.add(new TestRemoteAgentHostService());
		const providersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
		const source = URI.file('/older-host-project');
		let calls = 0;
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspace, address) => ({
				address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }),
				transportFactory: () => undefined as never, engine: 'docker', sandboxSupported: ++calls === 1 ? true : undefined,
			}),
			stopContainer: async () => true,
		}));
		const target = await service.connect(source, CancellationToken.None);
		remoteService.reconnect(devContainerAddress(source));
		await remoteService.waitForConnection(devContainerAddress(source));
		assert.deepStrictEqual({ knownSupport: service.getSandboxSupported(source), providerSupport: service.provider?.sandboxSupported }, { knownSupport: undefined, providerSupport: undefined });
		await target.release();
	});

	for (const sandboxSupported of [undefined, false, true]) {
		test(`preserves sandbox startup options and permits reuse while reporting support (supported: ${sandboxSupported})`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			const providersService = store.add(new TestSessionsProvidersService());
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService())));
			const source = URI.file('/sandbox-project');
			const options: { readonly resume: boolean; readonly sandboxEnabled?: boolean }[] = [];
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspace, address, _token, requested) => {
					options.push(requested!);
					return { address, name: 'Project', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }), transportFactory: () => undefined as never, engine: 'docker', sandboxSupported };
				},
				stopContainer: async () => true,
			}));
			const first = await service.connect(source, CancellationToken.None, { sandboxEnabled: true });
			const reused = await service.connect(source, CancellationToken.None, { sandboxEnabled: true });
			await reused.release();
			assert.deepStrictEqual({
				options,
				knownSupport: service.getSandboxSupported(source),
				providerSupport: service.provider?.sandboxSupported,
			}, { options: [{ resume: true, sandboxEnabled: true }], knownSupport: sandboxSupported, providerSupport: sandboxSupported });
			await first.release();
		});
	}

	test('registers a runtime provider around a factory-owned Agent Host connection', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const remoteWorkspace = URI.from({
			scheme: AGENT_HOST_SCHEME,
			authority: agentHostAuthority(address),
			path: '/workspaces/source',
		});
		const connection = new TestAgentConnection();
		let transportDisposed = false;
		let connectorCalls = 0;
		const connector: IDevContainerAgentHostConnector = {
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, address) => {
				connectorCalls++;
				return {
					address,
					name: 'Source Dev Container',
					transportFactory: () => undefined as never,
					engine: 'docker',
					transportDisposable: toDisposable(() => transportDisposed = true),
					workspaceUri: remoteWorkspace,
				};
			},
		};
		store.add(service.registerConnector(connector));
		instantiationService.stubInstance(AgentHostProtocolClient, connection);

		const first = await service.connect(sourceWorkspace, CancellationToken.None);
		const second = await service.connect(sourceWorkspace, CancellationToken.None);
		const lifecycle = service.provider!.config.devContainerLifecycle!;
		const stopped = await lifecycle.stop('idle');
		const removed = await lifecycle.remove('delete');
		await first.release();
		await first.release();
		const afterFirstRelease = {
			removedAddress: remoteAgentHostService.removedAddress,
			connectionDisposed: connection.disposed,
			transportDisposed,
		};
		await second.release();

		assert.deepStrictEqual({
			target: { providerId: first.providerId, workspaceUri: first.workspaceUri },
			reusedConnection: second.providerId === first.providerId && second.workspaceUri.toString() === first.workspaceUri.toString(),
			stopped,
			removed,
			afterFirstRelease,
			connectorCalls,
			entry: remoteAgentHostService.stagedEntry,
			provider: service.provider && {
				config: {
					address: service.provider.config.address,
					name: service.provider.config.name,
					devContainerWorktreeScope: service.provider.config.devContainerWorktreeScope,
					workspaceHostLabel: service.provider.config.workspaceHostLabel?.get(),
					connectOnDemand: !!service.provider.config.connectOnDemand,
					disconnectOnDemand: !!service.provider.config.disconnectOnDemand,
				},
				connected: service.provider.wiredConnection === connection,
				defaultDirectory: service.provider.defaultDirectory,
				status: service.provider.status,
				disposed: service.provider.disposed,
			},
			registeredProviders: sessionsProvidersService.getProviders().map(provider => provider.id),
			removedAddress: remoteAgentHostService.removedAddress,
			connectionDisposed: connection.disposed,
			transportDisposed,
		}, {
			target: {
				providerId: `agenthost-${agentHostAuthority(address)}`,
				workspaceUri: remoteWorkspace,
			},
			reusedConnection: true,
			stopped: false,
			removed: false,
			afterFirstRelease: {
				removedAddress: undefined,
				connectionDisposed: false,
				transportDisposed: false,
			},
			connectorCalls: 1,
			entry: {
				name: 'Source Dev Container',
				connection: {
					type: RemoteAgentHostEntryType.DevContainer,
					address,
					hostPath: sourceWorkspace.fsPath,
				},
			},
			provider: {
				config: {
					address,
					name: 'source [Dev Container]',
					devContainerWorktreeScope: getComparisonKey(sourceWorkspace),
					workspaceHostLabel: 'Dev Container',
					connectOnDemand: true,
					disconnectOnDemand: true,
				},
				connected: false,
				defaultDirectory: undefined,
				status: RemoteAgentHostConnectionStatus.disconnected,
				disposed: true,
			},
			registeredProviders: [],
			removedAddress: address,
			connectionDisposed: true,
			transportDisposed: true,
		});
	});

	test('restores a disconnected provider and reconnects it on demand', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const remoteWorkspace = URI.from({
			scheme: AGENT_HOST_SCHEME,
			authority: agentHostAuthority(address),
			path: '/workspaces/source',
		});

		const firstInstantiationService = store.add(new TestInstantiationService());
		const firstRemoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const firstSessionsProvidersService = store.add(new TestSessionsProvidersService());
		const firstService = store.add(new TestDevContainerAgentHostService(
			firstInstantiationService,
			firstRemoteAgentHostService,
			firstSessionsProvidersService,
			storageService,
		));
		firstInstantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		store.add(firstService.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => ({
				address: stagedAddress,
				name: 'Source Dev Container',
				transportFactory: () => undefined as never,
				engine: 'docker',
				workspaceUri: remoteWorkspace,
			}),
		}));
		const target = await firstService.connect(sourceWorkspace, CancellationToken.None);
		firstService.provider?.publishSession();
		await target.release();
		const disconnectedSource = resolveDevContainerSourceWorkspace(firstService.provider);
		firstService.dispose();

		const secondInstantiationService = store.add(new TestInstantiationService());
		const secondRemoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const secondSessionsProvidersService = store.add(new TestSessionsProvidersService());
		const secondService = store.add(new TestDevContainerAgentHostService(
			secondInstantiationService,
			secondRemoteAgentHostService,
			secondSessionsProvidersService,
			storageService,
		));
		const restoredProvider = secondService.provider;
		const restoredSource = resolveDevContainerSourceWorkspace(restoredProvider);
		let connectorCalls = 0;
		const logWorkspaces: URI[] = [];
		secondInstantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		const reconnect = restoredProvider?.config.connectOnDemand?.();
		const showLog = restoredProvider?.config.showConnectionLog?.();
		// Connecting starts once the folder's trust is checked.
		await timeout(0);
		const statusBeforeConnector = restoredProvider?.status;
		store.add(secondService.registerConnector({
			isAvailable: async () => true,
			showLog: async workspace => { logWorkspaces.push(workspace); },
			createConnection: async (_workspaceUri, stagedAddress) => {
				connectorCalls++;
				return {
					address: stagedAddress,
					name: 'Source Dev Container',
					transportFactory: () => undefined as never,
					engine: 'docker',
					workspaceUri: remoteWorkspace,
				};
			},
		}));
		await reconnect;
		await showLog;

		assert.deepStrictEqual({
			restoredProvider: restoredProvider && {
				id: restoredProvider.id,
				status: restoredProvider.status,
				connectOnDemand: !!restoredProvider.config.connectOnDemand,
			},
			registeredProviders: secondSessionsProvidersService.getProviders().map(provider => provider.id),
			reusedProvider: secondService.provider === restoredProvider,
			disconnectedSource: disconnectedSource?.folderUri.toString(),
			restoredSource: restoredSource?.folderUri.toString(),
			connectorCalls,
			connected: restoredProvider?.wiredConnection !== undefined,
			statusBeforeConnector,
			logWorkspaces,
			storageTargets: {
				machine: storageService.keys(StorageScope.APPLICATION, StorageTarget.MACHINE),
				user: storageService.keys(StorageScope.APPLICATION, StorageTarget.USER),
			},
		}, {
			restoredProvider: {
				id: `agenthost-${agentHostAuthority(address)}`,
				status: RemoteAgentHostConnectionStatus.connected,
				connectOnDemand: true,
			},
			registeredProviders: [`agenthost-${agentHostAuthority(address)}`],
			reusedProvider: true,
			disconnectedSource: sourceWorkspace.toString(),
			restoredSource: sourceWorkspace.toString(),
			connectorCalls: 1,
			connected: true,
			statusBeforeConnector: RemoteAgentHostConnectionStatus.connecting,
			logWorkspaces: [sourceWorkspace],
			storageTargets: {
				machine: ['devContainerAgentHost.connections'],
				user: [],
			},
		});
	});

	test('asks again for trust of a restored folder before connecting it', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		storageService.store('devContainerAgentHost.connections', JSON.stringify([{
			workspaceUri: sourceWorkspace.toString(),
			name: 'Source Dev Container',
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		const trustRequests: string[] = [];
		// Its trust was revoked after its sessions started.
		let grantTrust = false;
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			store.add(new TestRemoteAgentHostService()),
			store.add(new TestSessionsProvidersService()),
			storageService,
			undefined,
			{ requestTrust: async uri => { trustRequests.push(uri.toString()); return grantTrust; } },
		));
		const connections: string[] = [];
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (workspaceUri, address) => {
				connections.push(workspaceUri.toString());
				return { address, name: 'Source Dev Container', transportFactory: () => undefined as never, engine: 'docker', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }) };
			},
		}));
		const connect = () => service.provider!.config.connectOnDemand!().then(() => 'connected', (error: Error) => error.name);
		const declined = await connect();
		const connectionsAfterDeclining = [...connections];
		grantTrust = true;
		const granted = await connect();
		assert.deepStrictEqual({ trustRequests, declined, connectionsAfterDeclining, granted, connections }, {
			trustRequests: [sourceWorkspace.toString(), sourceWorkspace.toString()],
			declined: 'Canceled',
			connectionsAfterDeclining: [],
			granted: 'connected',
			connections: [sourceWorkspace.toString()],
		});
	});

	test('restored providers retain container lifecycle operations across reconnects', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		storageService.store('devContainerAgentHost.connections', JSON.stringify([{
			workspaceUri: sourceWorkspace.toString(),
			name: 'Source Dev Container',
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const instantiationService = store.add(new TestInstantiationService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			store.add(new TestRemoteAgentHostService()),
			sessionsProvidersService,
			storageService,
		));
		const provider = service.provider!;
		const lifecycle = provider.config.devContainerLifecycle!;
		const operations: string[] = [];
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());

		const connect = lifecycle.connect();
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => {
				operations.push('connect');
				return {
					address: stagedAddress,
					name: 'Source Dev Container',
					transportFactory: () => undefined as never,
					engine: 'docker',
					workspaceUri: URI.from({
						scheme: AGENT_HOST_SCHEME,
						authority: agentHostAuthority(address),
						path: '/workspaces/source',
					}),
				};
			},
			stopContainer: async () => { operations.push('stop'); return true; },
			removeContainer: async () => { operations.push('remove'); return true; },
		}));
		await connect;
		provider.publishSession();
		await lifecycle.stop('idle');
		const stoppedStatus = provider.status;
		await lifecycle.connect();
		await lifecycle.remove('delete');

		assert.deepStrictEqual({
			operations,
			stoppedStatus,
			finalStatus: provider.status,
			reusedProvider: service.provider === provider,
			providerDisposed: provider.disposed,
			registeredProviders: sessionsProvidersService.getProviders().map(provider => provider.id),
		}, {
			operations: ['connect', 'stop', 'connect', 'remove'],
			stoppedStatus: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning),
			finalStatus: RemoteAgentHostConnectionStatus.disconnected,
			reusedProvider: true,
			providerDisposed: false,
			registeredProviders: [`agenthost-${agentHostAuthority(address)}`],
		});
	});

	test('remembers a container stopped after inactivity, and the timeout that stopped it, across reloads until it starts again', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const configurationService = new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 900 });
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		storageService.store('devContainerAgentHost.connections', JSON.stringify([{
			workspaceUri: sourceWorkspace.toString(),
			name: 'Source Dev Container',
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		const startService = () => {
			const service = store.add(new TestDevContainerAgentHostService(
				instantiationService,
				store.add(new TestRemoteAgentHostService()),
				store.add(new TestSessionsProvidersService()),
				storageService,
				configurationService,
			));
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspaceUri, stagedAddress) => ({
					address: stagedAddress,
					name: 'Source Dev Container',
					transportFactory: () => undefined as never,
					engine: 'docker',
					workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }),
				}),
				stopContainer: async () => true,
				removeContainer: async () => true,
			}));
			return service.provider!;
		};
		const describe = (provider: TestProvider) => {
			const stoppedState = provider.config.stoppedState?.get();
			return {
				status: provider.status,
				idleStopped: provider.config.devContainerLifecycle!.idleStopped?.get(),
				stoppedState: stoppedState && { title: stoppedState.title, description: stoppedState.description, message: stoppedState.message },
				storedStops: JSON.parse(storageService.get('devContainerAgentHost.connections', StorageScope.APPLICATION)!).map((stored: { lastStopReason?: string; idleTimeoutSeconds?: number }) => ({ lastStopReason: stored.lastStopReason, idleTimeoutSeconds: stored.idleTimeoutSeconds })),
			};
		};

		const provider = startService();
		await provider.config.devContainerLifecycle!.connect();
		provider.publishSession();
		await provider.config.devContainerLifecycle!.stop('idle');
		const stopped = describe(provider);
		// A shorter timeout set after the stop doesn't change the copy of the stop it didn't cause.
		await configurationService.setUserConfiguration(DevContainerIdleTimeoutSettingId, 60);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === DevContainerIdleTimeoutSettingId }));
		const afterSettingChange = provider.config.stoppedState?.get()?.description;
		const reloaded = startService();
		const restored = describe(reloaded);
		await reloaded.config.devContainerLifecycle!.connect();

		const stoppedAfter15Minutes = {
			status: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning),
			idleStopped: true,
			stoppedState: {
				title: 'source [Dev Container] Stopped',
				description: 'Stopped after 15 minutes of inactivity. Start it to continue.',
				message: 'source [Dev Container] stopped after 15 minutes of inactivity. Start it to continue.',
			},
			storedStops: [{ lastStopReason: 'idle', idleTimeoutSeconds: 900 }],
		};
		assert.deepStrictEqual({ stopped, afterSettingChange, restored, resumed: describe(reloaded) }, {
			stopped: stoppedAfter15Minutes,
			afterSettingChange: 'Stopped after 15 minutes of inactivity. Start it to continue.',
			restored: stoppedAfter15Minutes,
			resumed: {
				status: RemoteAgentHostConnectionStatus.connected,
				idleStopped: false,
				stoppedState: undefined,
				storedStops: [{ lastStopReason: undefined, idleTimeoutSeconds: undefined }],
			},
		});
	});

	test('names no duration for a container stopped by a short or unknown idle timeout', () => {
		const stoppedState = (stop: object) => {
			const storageService = store.add(new InMemoryStorageService());
			storageService.store('devContainerAgentHost.connections', JSON.stringify([{ workspaceUri: URI.file('/source').toString(), name: 'Source Dev Container', lastStopReason: 'idle', ...stop }]), StorageScope.APPLICATION, StorageTarget.MACHINE);
			const service = store.add(new TestDevContainerAgentHostService(
				store.add(new TestInstantiationService()),
				store.add(new TestRemoteAgentHostService()),
				store.add(new TestSessionsProvidersService()),
				storageService,
			));
			const state = service.provider!.config.stoppedState?.get();
			return state && { description: state.description, message: state.message };
		};
		const durationFree = {
			description: 'Stopped after a period of inactivity. Start it to continue.',
			message: 'source [Dev Container] stopped after a period of inactivity. Start it to continue.',
		};

		assert.deepStrictEqual({ short: stoppedState({ idleTimeoutSeconds: 60 }), unknown: stoppedState({}) }, { short: durationFree, unknown: durationFree });
	});

	test('connects a restored workspace, and rebuilds its connection, with its remembered engine until its container is removed', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		storageService.store('devContainerAgentHost.connections', JSON.stringify([{ workspaceUri: sourceWorkspace.toString(), name: 'Source Dev Container', engine: 'wslc' }]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const instantiationService = store.add(new TestInstantiationService());
		const remoteService = store.add(new TestRemoteAgentHostService());
		const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, store.add(new TestSessionsProvidersService()), storageService));
		const provider = service.provider!;
		const lifecycle = provider.config.devContainerLifecycle!;
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		const requestedEngines: (string | undefined)[] = [];
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress, _token, options) => {
				requestedEngines.push(options?.engine);
				return { address: stagedAddress, name: 'Source Dev Container', transportFactory: () => undefined as never, workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }), engine: options?.engine ?? 'docker' };
			},
			removeContainer: async () => true,
		}));
		await lifecycle.connect();
		provider.publishSession();
		// The connection factory rebuilds the connection without user action, e.g., after the source host restarted.
		remoteService.reconnect(address, false);
		await remoteService.waitForConnection(address);
		await lifecycle.remove('delete');
		const storedAfterRemoval = JSON.parse(storageService.get('devContainerAgentHost.connections', StorageScope.APPLICATION)!);
		await lifecycle.connect();
		assert.deepStrictEqual({ requestedEngines, storedAfterRemoval }, {
			// A failed lookup of the WSLc container can neither pick Docker nor ask; a new container gets the setting's engine.
			requestedEngines: ['wslc', 'wslc', undefined],
			storedAfterRemoval: [{ workspaceUri: sourceWorkspace.toString(), name: 'Source Dev Container' }],
		});
	});

	test('remembers the engine of a new workspace whose first session appears after it connected', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const instantiationService = store.add(new TestInstantiationService());
		const service = store.add(new TestDevContainerAgentHostService(instantiationService, store.add(new TestRemoteAgentHostService()), store.add(new TestSessionsProvidersService()), storageService));
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => ({ address: stagedAddress, name: 'Source Dev Container', transportFactory: () => undefined as never, workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }), engine: 'wslc' }),
		}));
		const target = await service.connect(sourceWorkspace, CancellationToken.None);
		const storedWithoutSessions = storageService.get('devContainerAgentHost.connections', StorageScope.APPLICATION);
		service.provider!.publishSession();
		const stored = JSON.parse(storageService.get('devContainerAgentHost.connections', StorageScope.APPLICATION)!);
		await target.release();
		assert.deepStrictEqual({ storedWithoutSessions, stored }, {
			storedWithoutSessions: undefined,
			// So that after a restart, a failed lookup of the WSLc container can neither pick Docker nor ask.
			stored: [{ workspaceUri: sourceWorkspace.toString(), name: 'Source Dev Container', engine: 'wslc' }],
		});
	});

	test('persists a provider whose sessions were already cached', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const remoteWorkspace = URI.from({
			scheme: AGENT_HOST_SCHEME,
			authority: agentHostAuthority(address),
			path: '/workspaces/source',
		});

		const firstInstantiationService = store.add(new TestInstantiationService());
		const firstRemoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const firstService = store.add(new TestDevContainerAgentHostService(
			firstInstantiationService,
			firstRemoteAgentHostService,
			store.add(new TestSessionsProvidersService()),
			storageService,
		));
		firstService.publishSessionOnCreate = true;
		firstInstantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		store.add(firstService.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => ({
				address: stagedAddress,
				name: 'Source Dev Container',
				transportFactory: () => undefined as never,
				engine: 'docker',
				workspaceUri: remoteWorkspace,
			}),
		}));
		const target = await firstService.connect(sourceWorkspace, CancellationToken.None);
		await target.release();
		firstService.dispose();

		const secondSessionsProvidersService = store.add(new TestSessionsProvidersService());
		const secondService = store.add(new TestDevContainerAgentHostService(
			store.add(new TestInstantiationService()),
			store.add(new TestRemoteAgentHostService()),
			secondSessionsProvidersService,
			storageService,
		));

		assert.deepStrictEqual({
			providerId: secondService.provider?.id,
			status: secondService.provider?.status,
			registeredProviders: secondSessionsProvidersService.getProviders().map(provider => provider.id),
		}, {
			providerId: `agenthost-${agentHostAuthority(address)}`,
			status: RemoteAgentHostConnectionStatus.disconnected,
			registeredProviders: [`agenthost-${agentHostAuthority(address)}`],
		});
	});

	test('restores sample providers lazily without a host worktree scope', () => {
		const storageService = store.add(new InMemoryStorageService());
		const source = devContainerSampleUri(devContainerSamples[0]);
		storageService.store('devContainerAgentHost.connections', JSON.stringify([{ workspaceUri: source.toString(), name: 'Go Sample' }]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const providersService = store.add(new TestSessionsProvidersService());
		store.add(new TestDevContainerAgentHostService(
			store.add(new TestInstantiationService()),
			store.add(new TestRemoteAgentHostService()),
			providersService,
			storageService,
		));
		assert.deepStrictEqual(providersService.getProviders().map(provider => ({
			status: provider instanceof TestProvider ? provider.status : undefined,
			source: resolveDevContainerSourceWorkspace(provider)?.folderUri.toString(),
			scope: provider instanceof TestProvider ? provider.config.devContainerWorktreeScope : undefined,
		})), [{ status: RemoteAgentHostConnectionStatus.disconnected, source: source.toString(), scope: undefined }]);
	});

	test('restores remote container source identities without merging identical paths on different hosts', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const sources = ['ssh:first', 'ssh:second', 'tunnel:first', 'wsl:Ubuntu', 'wsl:Fedora'].map(address => URI.from({
			scheme: AGENT_HOST_SCHEME,
			authority: agentHostAuthority(address),
			path: '/source',
		}));
		storageService.store('devContainerAgentHost.connections', JSON.stringify(sources.map(workspace => ({
			workspaceUri: workspace.toString(),
			name: 'Remote Dev Container',
		}))), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const providersService = store.add(new TestSessionsProvidersService());
		store.add(new TestDevContainerAgentHostService(
			store.add(new TestInstantiationService()),
			store.add(new TestRemoteAgentHostService()),
			providersService,
			storageService,
		));

		assert.deepStrictEqual(providersService.getProviders().map(provider => ({
			id: provider.id,
			status: provider instanceof TestProvider ? provider.status : undefined,
			remoteWorktree: provider instanceof TestProvider && !!provider.config.resolveDevContainerWorktreeConnection,
			worktreeScope: provider instanceof TestProvider ? provider.config.devContainerWorktreeScope : undefined,
			sourceWorkspace: resolveDevContainerSourceWorkspace(provider)?.folderUri.toString(),
		})), sources.map(source => ({
			id: `agenthost-${agentHostAuthority(devContainerAddress(source))}`,
			status: RemoteAgentHostConnectionStatus.disconnected,
			remoteWorktree: true,
			worktreeScope: getComparisonKey(URI.file('/source')),
			sourceWorkspace: source.toString(),
		})));
	});

	test('restores host-native worktree scopes without losing Windows or UNC URI identity', () => {
		const storageService = store.add(new InMemoryStorageService());
		const nativeWorkspaces = [
			URI.from({ scheme: Schemas.file, path: '/c:/Worktrees/project' }),
			URI.from({ scheme: Schemas.file, authority: 'server', path: '/share/project' }),
		];
		const sources = nativeWorkspaces.map(workspace => toAgentHostUri(workspace, agentHostAuthority('ssh:windows')));
		storageService.store('devContainerAgentHost.connections', JSON.stringify(sources.map(workspace => ({
			workspaceUri: workspace.toString(),
			name: 'Windows Dev Container',
		}))), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const providersService = store.add(new TestSessionsProvidersService());
		store.add(new TestDevContainerAgentHostService(
			store.add(new TestInstantiationService()),
			store.add(new TestRemoteAgentHostService()),
			providersService,
			storageService,
		));
		assert.deepStrictEqual(providersService.getProviders().map(provider => provider instanceof TestProvider ? {
			id: provider.id,
			scope: provider.config.devContainerWorktreeScope,
		} : undefined), nativeWorkspaces.map((workspace, index) => ({
			id: `agenthost-${agentHostAuthority(devContainerAddress(sources[index]))}`,
			scope: getComparisonKey(workspace),
		})));
	});

	for (const { entry, hostAuthority } of [
		{ entry: { name: 'Server', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:server', hostName: 'server', sshConfigHost: 'server' } }, hostAuthority: 'ssh-remote+server' },
		{ entry: { name: 'Ubuntu', connection: { type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' } }, hostAuthority: 'wsl+Ubuntu' },
	] satisfies { entry: IRemoteAgentHostEntry; hostAuthority: string }[]) {
		test(`stages the source host authority and worktree owner for ${entry.connection.type} containers`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteService = store.add(new TestRemoteAgentHostService());
			remoteService.configuredEntries = [entry];
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, store.add(new TestSessionsProvidersService()), store.add(new InMemoryStorageService())));
			const source = URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(getEntryAddress(entry)), path: '/project' });
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				createConnection: async (_workspaceUri, address) => ({
					address,
					name: 'Project Dev Container',
					hostWorkspaceFolder: '/native/project',
					transportFactory: () => undefined as never,
					engine: 'docker',
					workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/project' }),
				}),
			}));
			const target = await service.connect(source, CancellationToken.None);
			const workspaceHostLabels: string[] = [];
			store.add(autorun(reader => {
				const label = service.provider?.config.workspaceHostLabel?.read(reader);
				if (label) {
					workspaceHostLabels.push(label);
				}
			}));
			remoteService.setDisplayName(getEntryAddress(entry), 'Renamed');
			assert.deepStrictEqual({
				connection: remoteService.stagedEntry?.connection,
				remoteWorktree: !!service.provider?.config.resolveDevContainerWorktreeConnection,
				worktreeScope: service.provider?.config.devContainerWorktreeScope,
				workspaceHostLabels,
				providerLabels: [service.provider?.config.name, ...service.provider?.labels ?? []],
				workspaceLabel: service.getWorkspaceLabel(source),
			}, {
				connection: { type: RemoteAgentHostEntryType.DevContainer, address: devContainerAddress(source), hostPath: '/native/project', hostAuthority },
				remoteWorktree: true,
				worktreeScope: getComparisonKey(URI.file('/project')),
				workspaceHostLabels: [`Dev Container on ${entry.name}`, 'Dev Container on Renamed'],
				providerLabels: [`project [Dev Container on ${entry.name}]`, 'project [Dev Container on Renamed]'],
				workspaceLabel: 'project [Dev Container on Renamed]',
			});
			await target.release();
		});
	}

	test('disconnect forces teardown while a connection lease is held', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override info(message: string): void { logs.push(message); }
		}();
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
			undefined,
			undefined,
			undefined,
			logService,
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const connection = new TestAgentConnection();
		let transportDisposed = false;
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => ({
				address: stagedAddress,
				name: 'Source Dev Container',
				transportFactory: () => undefined as never,
				engine: 'docker',
				transportDisposable: toDisposable(() => transportDisposed = true),
				workspaceUri: URI.from({
					scheme: AGENT_HOST_SCHEME,
					authority: agentHostAuthority(address),
					path: '/workspaces/source',
				}),
			}),
		}));
		instantiationService.stubInstance(AgentHostProtocolClient, connection);

		const target = await service.connect(sourceWorkspace, CancellationToken.None);
		await service.disconnect(sourceWorkspace);
		await target.release();

		assert.deepStrictEqual({
			removedAddress: remoteAgentHostService.removedAddress,
			providerDisposed: service.provider?.disposed,
			registeredProviders: sessionsProvidersService.getProviders(),
			connectionDisposed: connection.disposed,
			transportDisposed,
			disconnectLogs: logs.filter(line => line.includes('Disconnecting')),
		}, {
			removedAddress: address,
			providerDisposed: true,
			registeredProviders: [],
			connectionDisposed: true,
			transportDisposed: true,
			disconnectLogs: [`[DevContainerAgentHost] Disconnecting from the Dev Container of source (${address}, docker) at the user's request.`],
		});
	});

	test('stops an idle container, reconnects it on demand, and removes it without disposing the provider', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override info(message: string): void { logs.push(message); }
		}();
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
			undefined,
			undefined,
			undefined,
			logService,
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const connection = new TestAgentConnection();
		let connectorCalls = 0;
		let failReconnect = false;
		const containerOperations: string[] = [];
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => {
				connectorCalls++;
				if (failReconnect) {
					throw new CancellationError();
				}
				return {
					address: stagedAddress,
					name: 'Source Dev Container',
					transportFactory: () => undefined as never,
					engine: 'docker',
					workspaceUri: URI.from({
						scheme: AGENT_HOST_SCHEME,
						authority: agentHostAuthority(address),
						path: '/workspaces/source',
					}),
				};
			},
			stopContainer: async workspaceUri => { containerOperations.push(`stop:${workspaceUri.toString()}`); return true; },
			removeContainer: async workspaceUri => { containerOperations.push(`remove:${workspaceUri.toString()}`); return true; },
		}));
		instantiationService.stubInstance(AgentHostProtocolClient, connection);

		await service.connect(sourceWorkspace, CancellationToken.None);
		const provider = service.provider!;
		await provider.config.devContainerLifecycle!.stop('idle');
		const afterStop = {
			providerDisposed: provider.disposed,
			registeredProviders: sessionsProvidersService.getProviders().length,
			status: provider.status,
			clearConnectionCalls: provider.clearConnectionCalls,
		};
		failReconnect = true;
		await assert.rejects(provider.config.devContainerLifecycle!.connect(), CancellationError);
		const afterFailedResume = provider.status;
		failReconnect = false;
		await provider.config.devContainerLifecycle!.connect();
		await provider.config.devContainerLifecycle!.remove('delete');

		assert.deepStrictEqual({
			afterStop,
			afterFailedResume,
			connectorCalls,
			containerOperations,
			providerDisposed: provider.disposed,
			registeredProviders: sessionsProvidersService.getProviders().length,
			status: provider.status,
			reasonLogs: logs.filter(line => line.includes('(reason: ')),
		}, {
			afterStop: {
				providerDisposed: false,
				status: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning),
				registeredProviders: 1,
				clearConnectionCalls: 1,
			},
			afterFailedResume: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning),
			connectorCalls: 3,
			containerOperations: [
				`stop:${sourceWorkspace.toString()}`,
				`remove:${sourceWorkspace.toString()}`,
			],
			providerDisposed: false,
			registeredProviders: 1,
			status: RemoteAgentHostConnectionStatus.disconnected,
			reasonLogs: [
				`[DevContainerAgentHost] Stopping the Dev Container of source (${address}, docker) (reason: idle).`,
				`[DevContainerAgentHost] Stopped the Dev Container of source (${address}, docker) (reason: idle).`,
				`[DevContainerAgentHost] Removing the Dev Container of source (${address}, docker) (reason: delete).`,
				`[DevContainerAgentHost] Removed the Dev Container of source (${address}, docker) (reason: delete).`,
			],
		});
	});

	test('keeps a container that is starting again reported as connecting while other connections change', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			store.add(new TestSessionsProvidersService()),
			store.add(new InMemoryStorageService()),
		));
		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const connected = (): IDevContainerAgentHostConnection => ({
			address,
			name: 'Source Dev Container',
			transportFactory: () => undefined as never,
			engine: 'docker',
			workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }),
		});
		let resuming = false;
		const resumed = new DeferredPromise<IDevContainerAgentHostConnection>();
		const resumeStarted = new DeferredPromise<void>();
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async () => {
				if (!resuming) {
					return connected();
				}
				resumeStarted.complete();
				return resumed.p;
			},
			stopContainer: async () => true,
			removeContainer: async () => true,
		}));
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());

		await service.connect(sourceWorkspace, CancellationToken.None);
		const provider = service.provider!;
		await provider.config.devContainerLifecycle!.stop('idle');
		resuming = true;
		const resume = provider.config.devContainerLifecycle!.connect();
		await resumeStarted.p;
		remoteAgentHostService.setHostConnection('ssh:other', undefined);
		const whileStarting = provider.status;
		resumed.complete(connected());
		await resume;

		assert.deepStrictEqual({ whileStarting, afterStart: provider.status }, {
			whileStarting: RemoteAgentHostConnectionStatus.connecting,
			afterStart: RemoteAgentHostConnectionStatus.connected,
		});
	});

	test('a canceled caller stops waiting without canceling a shared connection', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const connection = new TestAgentConnection();
		let connectorCalls = 0;
		let connectorToken = CancellationToken.None;
		const result = new DeferredPromise<IDevContainerAgentHostConnection>();
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, _address, token) => {
				connectorCalls++;
				connectorToken = token;
				return result.p;
			},
		}));

		const first = service.connect(sourceWorkspace, CancellationToken.None);
		const secondTokenSource = store.add(new CancellationTokenSource());
		const second = service.connect(sourceWorkspace, secondTokenSource.token);
		secondTokenSource.cancel();
		await assert.rejects(second, CancellationError);
		result.complete({
			address,
			name: 'Source Dev Container',
			transportFactory: () => undefined as never,
			engine: 'docker',
			workspaceUri: URI.from({
				scheme: AGENT_HOST_SCHEME,
				authority: agentHostAuthority(address),
				path: '/workspaces/source',
			}),
		});
		instantiationService.stubInstance(AgentHostProtocolClient, connection);
		const target = await first;
		await target.release();

		assert.deepStrictEqual({
			connectorCalls,
			underlyingConnectionCanceled: connectorToken.isCancellationRequested,
			removedAddress: remoteAgentHostService.removedAddress,
			connectionDisposed: connection.disposed,
		}, {
			connectorCalls: 1,
			underlyingConnectionCanceled: false,
			removedAddress: address,
			connectionDisposed: true,
		});
	});

	test('retains an empty provider until idle teardown succeeds', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteService = store.add(new TestRemoteAgentHostService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService, remoteService, store.add(new TestSessionsProvidersService()), store.add(new InMemoryStorageService()),
		));
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		let canStop = false;
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspace, address) => ({
				address, name: 'Container', transportFactory: () => undefined as never, engine: 'docker',
				workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }),
			}),
			stopContainer: async () => canStop,
			removeContainer: async () => false,
		}));
		const target = await service.connect(URI.file('/source'), CancellationToken.None);
		const provider = service.provider!;
		await target.release();
		const lifecycle = provider.config.devContainerLifecycle!;
		const stopped = await lifecycle.stop('idle');
		const removed = await lifecycle.remove('delete');
		const afterRefusal = { disposed: provider.disposed, connected: !!provider.wiredConnection, removedAddress: remoteService.removedAddress };
		canStop = true;
		await lifecycle.stop('idle');
		assert.deepStrictEqual({ stopped, removed, afterRefusal, disposed: provider.disposed }, {
			stopped: false, removed: false,
			afterRefusal: { disposed: false, connected: true, removedAddress: undefined },
			disposed: true,
		});
	});

	test('reserves a connection lease while waiting for an automatic reconnect', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteService = store.add(new TestRemoteAgentHostService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService, remoteService, store.add(new TestSessionsProvidersService()), store.add(new InMemoryStorageService()),
		));
		instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspace, address) => ({
				address, name: 'Container', transportFactory: () => undefined as never, engine: 'docker',
				workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspace' }),
			}),
		}));
		const workspace = URI.file('/source');
		const first = await service.connect(workspace, CancellationToken.None);
		const provider = service.provider!;
		remoteService.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		const joining = service.connect(workspace, CancellationToken.None);
		await first.release();
		const disposedWhileConnecting = provider.disposed;
		remoteService.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		const second = await joining;
		const disposedWhileAcquired = provider.disposed;
		await second.release();
		assert.deepStrictEqual({ disposedWhileConnecting, disposedWhileAcquired, disposed: provider.disposed }, {
			disposedWhileConnecting: false, disposedWhileAcquired: false, disposed: true,
		});
	});

	for (const outcome of ['connected', 'canceled', 'disconnected'] as const) {
		test(`a new session waits for an automatic reconnect until ${outcome}`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
			const service = store.add(new TestDevContainerAgentHostService(
				instantiationService,
				remoteAgentHostService,
				store.add(new TestSessionsProvidersService()),
				store.add(new InMemoryStorageService()),
			));
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			const workspace = URI.file('/source');
			const logWorkspaces: URI[] = [];
			let connectorCalls = 0;
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async workspace => { logWorkspaces.push(workspace); },
				createConnection: async (_workspace, address) => {
					connectorCalls++;
					return {
						address,
						name: 'Dev Container',
						workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/source' }),
						transportFactory: () => undefined as never,
						engine: 'docker',
					};
				},
			}));
			const original = await service.connect(workspace, CancellationToken.None);
			remoteAgentHostService.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
			const tokenSource = store.add(new CancellationTokenSource());
			let settled = false;
			const joining = service.connect(workspace, tokenSource.token);
			void joining.then(() => settled = true, () => settled = true);
			await service.showLog(workspace);
			const settledBeforeReconnection = settled;
			if (outcome === 'connected') {
				remoteAgentHostService.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
				await (await joining).release();
			} else if (outcome === 'canceled') {
				tokenSource.cancel();
				await assert.rejects(joining, CancellationError);
				remoteAgentHostService.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
			} else {
				remoteAgentHostService.dropConnection();
				await assert.rejects(joining, /disconnected while reconnecting/);
			}
			const removedBeforeOriginalRelease = remoteAgentHostService.removedAddress;
			await original.release();
			assert.deepStrictEqual({ connectorCalls, settledBeforeReconnection, removedBeforeOriginalRelease, logWorkspaces }, {
				connectorCalls: 1, settledBeforeReconnection: false, removedBeforeOriginalRelease: undefined, logWorkspaces: [workspace],
			});
		});
	}

	test('disconnect cancels an in-flight container connection', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		let transportDisposed = false;
		let connectorToken = CancellationToken.None;
		const result = new DeferredPromise<IDevContainerAgentHostConnection>();
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, _address, token) => {
				connectorToken = token;
				return result.p;
			},
		}));

		const connect = service.connect(sourceWorkspace, CancellationToken.None);
		const disconnect = service.disconnect(sourceWorkspace);
		assert.strictEqual(connectorToken.isCancellationRequested, true);
		result.complete({
			address,
			name: 'Source Dev Container',
			transportFactory: () => undefined as never,
			engine: 'docker',
			transportDisposable: toDisposable(() => transportDisposed = true),
			workspaceUri: URI.from({
				scheme: AGENT_HOST_SCHEME,
				authority: agentHostAuthority(address),
				path: '/workspaces/source',
			}),
		});
		await assert.rejects(connect);
		await disconnect;
		assert.deepStrictEqual({
			stagedEntry: remoteAgentHostService.stagedEntry,
			provider: service.provider,
			registeredProviders: sessionsProvidersService.getProviders(),
			transportDisposed,
		}, {
			stagedEntry: undefined,
			provider: undefined,
			registeredProviders: [],
			transportDisposed: true,
		});
	});

	test('removes the provider when the managed connection disappears', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const remoteAgentHostService = store.add(new TestRemoteAgentHostService());
		const sessionsProvidersService = store.add(new TestSessionsProvidersService());
		const service = store.add(new TestDevContainerAgentHostService(
			instantiationService,
			remoteAgentHostService,
			sessionsProvidersService,
			store.add(new InMemoryStorageService()),
		));

		const sourceWorkspace = URI.file('/source');
		const address = devContainerAddress(sourceWorkspace);
		const connection = new TestAgentConnection();
		let transportDisposed = false;
		store.add(service.registerConnector({
			isAvailable: async () => true,
			showLog: async () => { },
			createConnection: async (_workspaceUri, stagedAddress) => ({
				address: stagedAddress,
				name: 'Source Dev Container',
				transportFactory: () => undefined as never,
				engine: 'docker',
				transportDisposable: toDisposable(() => transportDisposed = true),
				workspaceUri: URI.from({
					scheme: AGENT_HOST_SCHEME,
					authority: agentHostAuthority(address),
					path: '/workspaces/source',
				}),
			}),
		}));
		instantiationService.stubInstance(AgentHostProtocolClient, connection);

		await service.connect(sourceWorkspace, CancellationToken.None);
		const provider = service.provider;
		remoteAgentHostService.dropConnection();

		assert.deepStrictEqual({
			providerDisposed: provider?.disposed,
			registeredProviders: sessionsProvidersService.getProviders(),
			connectionDisposed: connection.disposed,
			transportDisposed,
		}, {
			providerDisposed: true,
			registeredProviders: [],
			connectionDisposed: true,
			transportDisposed: true,
		});
	});

	suite('folder Dev Containers', () => {
		const project = URI.file('/project');
		const untrusted = URI.file('/untrusted');
		const stopped = URI.file('/stopped');

		function setupFolders(containers: { folder: URI; running: boolean }[], hostConnection?: IAgentConnection, onTrustLookup?: () => void) {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stubInstance(AgentHostProtocolClient, new TestAgentConnection());
			const remoteService = store.add(new TestRemoteAgentHostService());
			remoteService.configuredEntries = [{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }];
			const providersService = store.add(new TestSessionsProvidersService());
			const configurationService = new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerDiscoveryEnabledSettingId]: true });
			store.add(configurationService.onDidChangeConfigurationEmitter);
			const trusted = (uri: URI) => {
				onTrustLookup?.();
				return uri.path !== untrusted.path;
			};
			const service = store.add(new TestDevContainerAgentHostService(instantiationService, remoteService, providersService, store.add(new InMemoryStorageService()), configurationService, { trusted, requestTrust: async uri => trusted(uri) }));
			const connections: { readonly workspaceUri: string; readonly requireRunning: boolean | undefined }[] = [];
			const automatic: boolean[] = [];
			const local: { containers: { folder: URI; running: boolean }[]; failListing: boolean; failStop?: boolean; beforeConnect?: () => Promise<void> } = { containers, failListing: false };
			store.add(service.registerConnector({
				isAvailable: async () => true,
				showLog: async () => { },
				listLocalFolderContainers: async () => {
					if (local.failListing) {
						throw new Error('Docker did not answer.');
					}
					return local.containers.map(({ folder, running }) => ({ folder: folder.toString(), running }));
				},
				createConnection: async (workspaceUri, address, _token, options) => {
					connections.push({ workspaceUri: workspaceUri.toString(), requireRunning: options?.requireRunning });
					automatic.push(!!options?.automatic);
					await local.beforeConnect?.();
					return { address, name: 'Project Dev Container', workspaceUri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: agentHostAuthority(address), path: '/workspaces/project' }), transportFactory: () => undefined as never, engine: 'docker' };
				},
				stopContainer: async () => {
					if (local.failStop) {
						throw new Error('Docker did not answer.');
					}
					return true;
				},
			}));
			if (hostConnection) {
				remoteService.setHostConnection('ssh:build', hostConnection);
			}
			const provider = (workspaceUri: URI) => providersService.providers.get(`agenthost-${agentHostAuthority(devContainerAddress(workspaceUri))}`) as unknown as TestProvider | undefined;
			const refresh = async () => {
				await service.refreshFolderContainers();
				await timeout(0);
			};
			const rows = () => service.folderContainers.get().map(({ workspaceUri, sourceAddress, running, providerId }) => ({ folder: workspaceUri.toString(), sourceAddress, running, provider: providerId === provider(workspaceUri)?.id }));
			return { service, local, connections, automatic, provider, refresh, rows, configurationService, remoteService };
		}

		test('lists running ones and connects those of trusted folders without user action until this window disconnects them while they run', async () => {
			const { service, local, connections, provider, refresh, rows } = setupFolders([{ folder: project, running: true }, { folder: untrusted, running: true }, { folder: stopped, running: false }]);
			await refresh();
			const listed = rows();
			const connected = [...connections];
			const connectUntrusted = await provider(untrusted)!.config.connectOnDemand!().then(() => 'connected', (error: Error) => error.name);
			await service.disconnect(project);
			await refresh();
			const afterDisconnect = { rows: rows().map(row => row.folder), connections: connections.length };
			local.containers = [{ folder: project, running: false }, { folder: untrusted, running: true }];
			await refresh();
			const afterStop = rows().map(row => row.folder);
			local.containers = [{ folder: project, running: true }, { folder: untrusted, running: true }];
			await refresh();
			assert.deepStrictEqual({ listed, connected, connectUntrusted, afterDisconnect, afterStop, afterRestart: connections }, {
				listed: [
					{ folder: project.toString(), sourceAddress: LocalDevContainerEnvironmentHost, running: true, provider: true },
					{ folder: untrusted.toString(), sourceAddress: LocalDevContainerEnvironmentHost, running: true, provider: true },
				],
				// Never without the container running, nor for a folder this window doesn't trust.
				connected: [{ workspaceUri: project.toString(), requireRunning: true }],
				connectUntrusted: 'Canceled',
				afterDisconnect: { rows: [project.toString(), untrusted.toString()], connections: 1 },
				afterStop: [untrusted.toString()],
				afterRestart: [{ workspaceUri: project.toString(), requireRunning: true }, { workspaceUri: project.toString(), requireRunning: true }],
			});
		});

		test('keeps one this window disconnected from disconnected while listing its host fails', async () => {
			const { service, local, connections, refresh } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await service.disconnect(project);
			local.failListing = true;
			await refresh();
			local.failListing = false;
			await refresh();
			assert.deepStrictEqual(connections, [{ workspaceUri: project.toString(), requireRunning: true }]);
		});

		test('keeps one disconnected that this window disconnected from after listing its host failed', async () => {
			const { service, local, connections, refresh } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			local.failListing = true;
			await refresh();
			await service.disconnect(project);
			local.failListing = false;
			await refresh();
			assert.deepStrictEqual(connections, [{ workspaceUri: project.toString(), requireRunning: true }]);
		});

		test('does not retry one without user action whose connection failed while listing its host failed', async () => {
			const attempt = new DeferredPromise<void>();
			const { local, connections, refresh } = setupFolders([{ folder: project, running: true }]);
			local.beforeConnect = () => attempt.p;
			await refresh();
			local.failListing = true;
			await refresh();
			attempt.error(new Error('The container stopped.'));
			await timeout(0);
			local.failListing = false;
			local.beforeConnect = undefined;
			await refresh();
			assert.deepStrictEqual(connections.length, 1);
		});

		test('retries a stopped connection without user action only once while the first attempt is pending', async () => {
			const { service, local, connections, provider, refresh } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await (await service.connect(project, CancellationToken.None)).release();
			provider(project)!.publishSession();
			await provider(project)!.config.devContainerLifecycle!.stop('idle');
			const attempt = new DeferredPromise<void>();
			local.beforeConnect = () => attempt.p;
			await refresh();
			await refresh();
			attempt.error(new Error('The container stopped.'));
			await timeout(0);
			await refresh();
			assert.deepStrictEqual(connections.length, 2);
		});

		test('drops an automatic reconnect of a stopped connection that completes after this window disconnected', async () => {
			const { service, local, provider, refresh } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await (await service.connect(project, CancellationToken.None)).release();
			provider(project)!.publishSession();
			await provider(project)!.config.devContainerLifecycle!.stop('idle');
			const attempt = new DeferredPromise<void>();
			local.beforeConnect = () => attempt.p;
			await refresh();
			const disconnected = service.disconnect(project);
			attempt.complete();
			await disconnected;
			await timeout(0);
			assert.deepStrictEqual({ connected: !!provider(project)!.wiredConnection, status: provider(project)!.status }, { connected: false, status: RemoteAgentHostConnectionStatus.disconnected });
		});

		test('keeps the connection made after disconnecting when a stale automatic reconnect settles', async () => {
			const { service, local, provider, refresh, remoteService } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await (await service.connect(project, CancellationToken.None)).release();
			provider(project)!.publishSession();
			await provider(project)!.config.devContainerLifecycle!.stop('idle');
			const attempt = new DeferredPromise<void>();
			local.beforeConnect = () => attempt.p;
			await refresh();
			await service.disconnect(project);
			local.beforeConnect = undefined;
			await (await service.connect(project, CancellationToken.None)).release();
			attempt.complete();
			await timeout(0);
			assert.deepStrictEqual(remoteService.connections.map(connection => ({ address: connection.address, status: connection.status })), [
				{ address: devContainerAddress(project), status: RemoteAgentHostConnectionStatus.connected },
			]);
		});

		test('lists one with sessions as stopped right after this window stopped it', async () => {
			const { service, local, provider, refresh, rows } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await (await service.connect(project, CancellationToken.None)).release();
			provider(project)!.publishSession();
			local.containers = [{ folder: project, running: false }];
			await provider(project)!.config.devContainerLifecycle!.stop('idle');
			await timeout(0);
			await timeout(0);
			assert.deepStrictEqual(rows().map(row => row.running), [false]);
		});

		test('removes the provider of one without sessions once this window stopped it while idle', async () => {
			const { service, local, provider, refresh, rows } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await (await service.connect(project, CancellationToken.None)).release();
			const listedProvider = provider(project)!;
			local.containers = [{ folder: project, running: false }];
			await listedProvider.config.devContainerLifecycle!.stop('idle');
			const afterStop = { disposed: listedProvider.disposed, rows: rows().length };
			await refresh();
			assert.deepStrictEqual({ afterStop, afterRefresh: { provider: !!provider(project), rows: rows().length } }, {
				afterStop: { disposed: true, rows: 0 },
				afterRefresh: { provider: false, rows: 0 },
			});
		});

		test('does not connect one without user action once discovery is disabled while checking its folder\'s trust', async () => {
			let onTrustLookup = () => { };
			const { connections, refresh, configurationService } = setupFolders([{ folder: project, running: true }], undefined, () => onTrustLookup());
			onTrustLookup = () => { void configurationService.setUserConfiguration(DevContainerDiscoveryEnabledSettingId, false); };
			await refresh();
			assert.deepStrictEqual(connections, []);
		});

		test('keeps listing one whose provider has sessions while it is stopped, until its last session is removed, and none while disabled', async () => {
			const { local, provider, refresh, rows, configurationService } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			provider(project)!.publishSession();
			local.containers = [{ folder: project, running: false }];
			await refresh();
			const stoppedRows = rows();
			provider(project)!.removeSession();
			const withoutSessions = rows();
			provider(project)!.publishSession();
			await configurationService.setUserConfiguration(DevContainerDiscoveryEnabledSettingId, false);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([DevContainerDiscoveryEnabledSettingId]),
				change: { keys: [DevContainerDiscoveryEnabledSettingId], overrides: [] }, affectsConfiguration: key => key === DevContainerDiscoveryEnabledSettingId,
			});
			await refresh();
			assert.deepStrictEqual({ stoppedRows, withoutSessions, disabled: rows() }, {
				stoppedRows: [{ folder: project.toString(), sourceAddress: LocalDevContainerEnvironmentHost, running: false, provider: true }],
				withoutSessions: [],
				disabled: [],
			});
		});

		test('lists those of connected hosts that support it, in the folder URIs of their connection', async () => {
			const listing = (meta: Record<string, unknown>) => new class extends mock<IAgentConnection>() {
				override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: meta });
				override readonly devContainerService = new class extends mock<IDevContainerAgentHostMainService>() {
					override async isDockerAvailable() { return true; }
					override async listFolderContainers() { return [{ folder: URI.file('/home/me/project').toString(), running: true }]; }
				}();
			}();
			const supported = setupFolders([], listing(getAgentHostExtensionInitializeResultMeta(true, true)));
			await supported.refresh();
			const older = setupFolders([], listing({ 'vscode.devContainers': true }));
			await older.refresh();
			const folder = toAgentHostUri(URI.file('/home/me/project'), agentHostAuthority('ssh:build')).toString();
			assert.deepStrictEqual({ supported: supported.rows(), connections: supported.connections, older: older.rows() }, {
				supported: [{ folder, sourceAddress: 'ssh:build', running: true, provider: true }],
				connections: [{ workspaceUri: folder, requireRunning: true }],
				older: [],
			});
		});

		test('tells the connector which folder connections are made without user action', async () => {
			const { service, local, automatic, provider, refresh, remoteService } = setupFolders([{ folder: project, running: true }]);
			await refresh();
			await service.disconnect(project);
			await (await service.connect(project, CancellationToken.None)).release();
			// The connection factory rebuilds the connection, e.g., after its relay closed.
			remoteService.reconnect(devContainerAddress(project), false);
			await remoteService.waitForConnection(devContainerAddress(project));
			// Stopping the container, e.g., after the idle timeout, fails and restores the connection.
			local.failStop = true;
			await assert.rejects(provider(project)!.config.devContainerLifecycle!.stop('idle'), /Docker did not answer/);
			assert.deepStrictEqual(automatic, [true, false, true, true]);
		});

		test('reports the first listing of this computer once per window, and of each host connection', async () => {
			const remoteService = store.add(new TestRemoteAgentHostService());
			remoteService.configuredEntries = [{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }];
			const telemetry = new TestTelemetryService();
			// Listing this computer fails with a cancellation when every container engine stalled.
			let listLocal: () => Promise<IDevContainerHostFolderContainer[]> = () => Promise.reject(new CancellationError());
			const discovery = store.add(new DevContainerFolderDiscovery(
				() => upcastPartial<IDevContainerAgentHostConnector>({ listLocalFolderContainers: () => listLocal() }),
				remoteService,
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerDiscoveryEnabledSettingId]: true }),
				new NullLogService(),
				telemetry,
			));
			const hostConnection = (listFolderContainers: () => Promise<IDevContainerHostFolderContainer[]>) => new class extends mock<IAgentConnection>() {
				override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: getAgentHostExtensionInitializeResultMeta(true, true) });
				override readonly devContainerService = upcastPartial<IDevContainerAgentHostMainService>({ listFolderContainers });
			}();
			await discovery.refresh();
			listLocal = async () => [];
			await discovery.refresh();
			// Hosts that predate other engines list Docker's containers without an engine.
			remoteService.setHostConnection('ssh:build', hostConnection(async () => [
				{ folder: project.toString(), running: true },
				{ folder: stopped.toString(), running: false, engine: 'docker' },
				{ folder: untrusted.toString(), running: true, engine: 'wslc' },
			]));
			await timeout(0);
			await discovery.refresh();
			// A host's connection, unlike this computer's engines, can cancel its listing, which a later listing must not mask.
			const firstListing = new DeferredPromise<IDevContainerHostFolderContainer[]>();
			let listings = 0;
			remoteService.setHostConnection('ssh:build', hostConnection(() => listings++ === 0 ? firstListing.p : Promise.resolve([])));
			await discovery.refresh();
			firstListing.error(new CancellationError());
			await timeout(0);
			const failed = { runningCount: undefined, stoppedCount: undefined, dockerCount: undefined, wslcCount: undefined };
			assert.deepStrictEqual(telemetry.events, [
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'local', outcome: 'timedOut', failureCause: 'timeout', ...failed } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'listed', failureCause: undefined, runningCount: 2, stoppedCount: 1, dockerCount: 2, wslcCount: 1 } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'failed', failureCause: 'hostConnection', ...failed } },
			]);
		});

		test('reports why a listing failed, as classified where it failed', async () => {
			const remoteService = store.add(new TestRemoteAgentHostService());
			remoteService.configuredEntries = [{ name: 'Build', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build', hostName: 'build' } }];
			const telemetry = new TestTelemetryService();
			// Shared-process IPC delivers this computer's error with its name and message only.
			const localError = Object.assign(new Error('Cannot list Docker containers (exit 1)'), { name: new DevContainerFolderContainersError('daemon', '').name });
			const discovery = store.add(new DevContainerFolderDiscovery(
				() => upcastPartial<IDevContainerAgentHostConnector>({ listLocalFolderContainers: () => Promise.reject(localError) }),
				remoteService,
				new TestConfigurationService({ [DevContainerAgentHostEnabledSettingId]: true, [RemoteAgentHostsEnabledSettingId]: true, [DevContainerDiscoveryEnabledSettingId]: true }),
				new NullLogService(),
				telemetry,
			));
			await discovery.refresh();
			// The protocol client rejects with the cause its host sent, `timeout` when every engine stalled, or `hostOutdated` when the host sent none.
			for (const error of [new DevContainerFolderContainersError('daemon', 'Failed'), new DevContainerFolderContainersError('timeout', 'Failed'), new DevContainerFolderContainersError('hostOutdated', 'Failed'), new Error('Unexpected')]) {
				remoteService.setHostConnection('ssh:build', new class extends mock<IAgentConnection>() {
					override readonly initializeResult = constObservable({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: getAgentHostExtensionInitializeResultMeta(true, true) });
					override readonly devContainerService = upcastPartial<IDevContainerAgentHostMainService>({ listFolderContainers: () => Promise.reject(error) });
				}());
				await timeout(0);
			}
			const failed = { runningCount: undefined, stoppedCount: undefined, dockerCount: undefined, wslcCount: undefined };
			assert.deepStrictEqual(telemetry.events, [
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'local', outcome: 'failed', failureCause: 'daemon', ...failed } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'failed', failureCause: 'daemon', ...failed } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'timedOut', failureCause: 'timeout', ...failed } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'failed', failureCause: 'hostOutdated', ...failed } },
				{ eventName: 'vscodeAgents.devContainer/folderDiscovery', data: { hostKind: 'ssh', outcome: 'failed', failureCause: 'other', ...failed } },
			]);
		});
	});
});
