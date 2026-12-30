/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, observableSignalFromEvent, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, GitHubEnvironmentWorkspaceProjectsSettingId, IGitHubEnvironmentDevTunnelService, IMissionControlEnvironmentService, IMissionControlHost, IMissionControlSharingService, IMissionControlWorkspaceProject, IRemoteGitHubEnvironmentShare, IRemoteGitHubEnvironmentSharingService } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { NullGitHubEnvironmentDevTunnelService } from '../../../../../../platform/agentHost/test/common/testGitHubEnvironmentDevTunnelService.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { agentHostAuthority, toAgentHostContentUri, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostAutoConnectSettingId, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { Context } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsDevelopmentContext, ProductQualityContext } from '../../../../../../platform/contextkey/common/contextkeys.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IAgentHostFilterService } from '../../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { TestLifecycleService } from '../../../../../../workbench/test/common/workbenchTestServices.js';
import { IEntryDrivenProviderOptions } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/entryDrivenProviderContribution.js';
import { MissionControlAgentHostContribution } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/missionControlAgentHostContribution.js';
import '../../browser/missionControlAgentHost.contribution.js';
import { RemoteAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { IUserDataProfileService } from '../../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IUserDataProfile } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ChatContextKeys } from '../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ConnectMissionControlEnvironmentCommand } from '../../../../../../workbench/contrib/chat/browser/remoteAgentHost/missionControlEnvironmentActions.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import { RemoteAgentHostCommandIds } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostCommandIds.js';
import { IRecentWorkspace, ISessionsRecentWorkspacesService } from '../../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { IChat, ISession, ISessionWorkspace } from '../../../../../../workbench/services/sessions/common/session.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { ISessionChangeEvent } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { getRemoteAgentHostPickerKey } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostPickerVisibility.js';

class TestProvider extends mock<RemoteAgentHostSessionsProvider>() {
	override readonly id: string;
	override get order(): number { return 0; }
	override readonly connectionStatus = observableValue<RemoteAgentHostConnectionStatus>(this, RemoteAgentHostConnectionStatus.disconnected);
	cachedSessionsVisible = true;
	disposed = false;
	private readonly sessionChanges = new Emitter<ISessionChangeEvent>();
	override readonly onDidChangeSessions = this.sessionChanges.event;
	private listedSessions: readonly ISession[] = [];
	/** Sessions continued from other providers, as `<from provider> <backend session>`. */
	readonly adoptions: string[] = [];
	constructor(override readonly remoteAddress: string, private name: string, private readonly options: IEntryDrivenProviderOptions) {
		super();
		this.id = `agenthost-${agentHostAuthority(remoteAddress)}`;
	}
	listSessions(...sessionIds: string[]): void {
		this.listedSessions = sessionIds.map(sessionId => upcastPartial<ISession>({
			sessionId, providerId: this.id,
			chats: constObservable([upcastPartial<IChat>({ resource: URI.from({ scheme: 'test-chat', path: `/${this.id}/${sessionId}` }) })]),
		}));
		this.sessionChanges.fire({ added: this.listedSessions, removed: [], changed: [] });
	}
	override getSessions(): ISession[] { return this.cachedSessionsVisible ? [...this.listedSessions] : []; }
	override getBackendSessionResource(sessionId: string): URI { return URI.from({ scheme: 'agent-host', path: `/${sessionId}` }); }
	override getBackendChatResource(chatResource: URI): URI { return URI.from({ scheme: 'agent-host', path: `${chatResource.path.substring(chatResource.path.lastIndexOf('/'))}/chat` }); }
	override adoptSession(from: ISession, backendSession: URI, backendChats?: ResourceMap<URI>): boolean {
		if (!this.getSessions().some(session => this.getBackendSessionResource(session.sessionId).toString() === backendSession.toString())) {
			return false;
		}
		this.adoptions.push(`${from.providerId} ${backendSession.path} ${[...backendChats ?? []].map(([chat, backendChat]) => `${chat.path}->${backendChat.path}`).join(',')}`);
		return true;
	}
	override get defaultLabel(): string { return this.name; }
	override get label(): string { return this.name; }
	override setLabel(name: string): void { this.name = name; }
	override setConnectionStatus(status: RemoteAgentHostConnectionStatus): void { this.connectionStatus.set(status, undefined); }
	override setConnection(): void { this.cachedSessionsVisible = true; }
	override clearConnection(): void { }
	override unpublishCachedSessions(): void { this.cachedSessionsVisible = false; }
	override async connect(): Promise<void> { await this.options.connectOnDemand?.(); }
	override async disconnect(): Promise<void> { await this.options.disconnectOnDemand?.(); }
	override dispose(): void {
		this.disposed = true;
		this.sessionChanges.dispose();
	}
}

suite('Mission Control native provider inventory', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('labels the remote picker entry as GitHub Environments and retains the connect command title', () => {
		const labels = [
			{ menu: Menus.SessionWorkspaceManage, command: RemoteAgentHostCommandIds.connectViaMissionControl },
			{ menu: MenuId.CommandPalette, command: ConnectMissionControlEnvironmentCommand },
		].map(({ menu, command }) => {
			const item = MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === command);
			assert.ok(item);
			return typeof item.command.title === 'string' ? item.command.title : item.command.title.value;
		});
		assert.deepStrictEqual(labels, ['GitHub Environments...', 'Connect to Environment...']);
	});

	for (const { name, quality, development, hostsEnabled, environmentsEnabled = true, chatEnabled, aiDisabled, available } of [
		{ name: 'source', quality: '', development: true, hostsEnabled: true, chatEnabled: true, aiDisabled: false, available: true },
		{ name: 'built OSS', quality: '', development: false, hostsEnabled: true, chatEnabled: true, aiDisabled: false, available: true },
		{ name: 'Insiders', quality: 'insider', development: false, hostsEnabled: true, chatEnabled: true, aiDisabled: false, available: true },
		{ name: 'Stable', quality: 'stable', development: false, hostsEnabled: true, chatEnabled: true, aiDisabled: false, available: true },
		{ name: 'Stable in development mode', quality: 'stable', development: true, hostsEnabled: true, chatEnabled: true, aiDisabled: false, available: true },
		{ name: 'remote hosts disabled', quality: 'insider', development: false, hostsEnabled: false, chatEnabled: true, aiDisabled: false, available: false },
		{ name: 'GitHub Environments disabled', quality: 'stable', development: false, hostsEnabled: true, environmentsEnabled: false, chatEnabled: true, aiDisabled: false, available: false },
		{ name: 'chat disabled', quality: 'insider', development: false, hostsEnabled: true, chatEnabled: false, aiDisabled: false, available: false },
		{ name: 'AI master setting disabled', quality: 'insider', development: false, hostsEnabled: true, chatEnabled: true, aiDisabled: true, available: false },
	]) {
		test(`command and workspace picker availability: ${name}`, () => {
			const context = new Context(0, null);
			context.setValue(IsDevelopmentContext.key, development);
			context.setValue(ProductQualityContext.key, quality);
			context.setValue(ChatContextKeys.enabled.key, chatEnabled);
			context.setValue(`config.${RemoteAgentHostsEnabledSettingId}`, hostsEnabled);
			context.setValue(`config.${GitHubEnvironmentsEnabledSettingId}`, environmentsEnabled);
			context.setValue(GitHubEnvironmentsAvailableContext.key, true);
			context.setValue('config.chat.disableAIFeatures', aiDisabled);
			const availability = [
				{ menu: MenuId.CommandPalette, command: ConnectMissionControlEnvironmentCommand },
				{ menu: Menus.SessionWorkspaceManage, command: RemoteAgentHostCommandIds.connectViaMissionControl },
			].map(({ menu, command }) => {
				const item = MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === command);
				assert.ok(item);
				return (item.when?.evaluate(context) ?? true) && (item.command.precondition?.evaluate(context) ?? true);
			});
			assert.deepStrictEqual(availability, [available, available]);
		});
	}

	function fixture(profileId = 'profile', options: {
		web?: boolean;
		autoConnect?: boolean;
		storage?: InMemoryStorageService;
		connect?: () => Promise<void>;
		refresh?: () => Promise<void>;
		discoveredOnlineHostIds?: IObservable<ReadonlySet<string>>;
		sharedStartupFirst?: boolean;
	} = {}) {
		const instantiation = store.add(new TestInstantiationService());
		const hosts = observableValue<readonly IMissionControlHost[]>('hosts', []);
		const ownEnvironmentId = observableValue<string | undefined>('ownEnvironmentId', undefined);
		const sharedRemoteEnvironmentIds = observableValue<ReadonlySet<string>>('sharedRemoteEnvironmentIds', new Set());
		const shares = observableValue<ReadonlyMap<string, IRemoteGitHubEnvironmentShare>>('shares', new Map());
		const keepSharingHandlers = new Set<(address: string, environmentId: string) => void>();
		instantiation.stub(IRemoteGitHubEnvironmentSharingService, new class extends mock<IRemoteGitHubEnvironmentSharingService>() {
			override readonly environmentIds = sharedRemoteEnvironmentIds;
			override readonly shares = shares;
			override registerKeepSharingHandler(handler: (address: string, environmentId: string) => void) {
				keepSharingHandlers.add(handler);
				return toDisposable(() => keepSharingHandlers.delete(handler));
			}
		}());
		instantiation.stub(IGitHubEnvironmentDevTunnelService, new NullGitHubEnvironmentDevTunnelService());
		let account = 'first';
		const created: { provider: TestProvider; options: IEntryDrivenProviderOptions }[] = [];
		const actions: string[] = [];
		const recentChanges = store.add(new Emitter<void>());
		const providerChanges = store.add(new Emitter<{ added: []; removed: [] }>());
		let recentFolders: readonly URI[] = [];
		const sharedProjects: string[][] = [];
		const recentQueries: { includeVSCode: boolean | undefined; collapseWorktrees: boolean | undefined }[] = [];
		instantiation.stub(ISessionsRecentWorkspacesService, {
			onDidChangeRecentWorkspaces: recentChanges.event,
			getRecentWorkspaces: (includeVSCode, collapseWorktrees) => {
				recentQueries.push({ includeVSCode, collapseWorktrees });
				return recentFolders.map(root => upcastPartial<IRecentWorkspace>({
					workspace: upcastPartial<ISessionWorkspace>({ folders: [{ root, workingDirectory: root, name: 'Folder', description: undefined }] }),
				}));
			},
		});
		const managedWorkspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', []);
		const workspaceProjects: (readonly IMissionControlWorkspaceProject[])[] = [];
		instantiation.stub(ISessionWorkspacesService, { enabled: constObservable(true), managedWorkspaces });
		instantiation.stub(IMissionControlSharingService, {
			setProjectFolders: (folders, workspaces) => {
				sharedProjects.push(folders.map(folder => folder.toString()));
				workspaceProjects.push(workspaces ?? []);
			}
		});
		const connections = new Map<string, IRemoteAgentHostConnectionInfo>();
		const connectionsChanged = store.add(new Emitter<void>());
		const connectionListeners = store.add(new DisposableStore());
		const agentConnection = new class extends mock<IAgentConnection>() { }();
		const setAddressStatus = (address: string, status: RemoteAgentHostConnectionStatus | undefined, name = address) => {
			if (status) {
				connections.set(address, { address, name, status });
			} else {
				connections.delete(address);
			}
			connectionsChanged.fire();
		};
		const setConnectionStatus = (id: string, status: RemoteAgentHostConnectionStatus | undefined) => setAddressStatus(`cloudsandbox:${id}`, status, id);
		let sharedDiscoveries = 0;
		let tunnelDiscoveries = 0;
		const discoveryHandlers = new Set<Parameters<IAgentHostFilterService['registerDiscoveryHandler']>[0]>([async () => { tunnelDiscoveries++; }]);
		const rediscover = async () => {
			sharedDiscoveries++;
			const results = await Promise.allSettled([...discoveryHandlers].map(handler => handler('manual')));
			return results.every(result => result.status === 'fulfilled');
		};
		const sharedStartup = options.sharedStartupFirst ? rediscover() : undefined;
		instantiation.stub(IStorageService, options.storage ?? store.add(new InMemoryStorageService()));
		instantiation.stub(IUserDataProfileService, new class extends mock<IUserDataProfileService>() {
			override readonly currentProfile = new class extends mock<IUserDataProfile>() {
				override readonly id = profileId;
			}();
		}());
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConfiguredEntries = Event.None;
			override readonly onDidChangeConnections = connectionsChanged.event;
			override get connections() { return [...connections.values()]; }
			override getConnection(address: string) { return connections.has(address) ? agentConnection : undefined; }
		}());
		const configuration = new TestConfigurationService({
			[RemoteAgentHostsEnabledSettingId]: true,
			[RemoteAgentHostAutoConnectSettingId]: options.autoConnect ?? true,
		});
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		const providersService = store.add(new SessionsProvidersService(store.add(new TestLifecycleService())));
		instantiation.stub(ISessionsProvidersService, {
			onDidChangeProviders: Event.any(providerChanges.event, providersService.onDidChangeProviders),
			batchProviderChanges: fn => providersService.batchProviderChanges(fn),
			getProviders: options => providersService.getProviders(options),
		});
		const resolutionService = store.add(new AgentHostConnectionsService(
			upcastPartial<IAgentHostService>({ onAgentHostStart: Event.None, onAgentHostExit: Event.None }),
			instantiation.get(IRemoteAgentHostService),
			upcastPartial<IPathService>({ registerPathProvider: () => Disposable.None }),
			upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None }),
		));
		instantiation.stub(IAgentHostConnectionsService, resolutionService);
		instantiation.stub(INotificationService, new TestNotificationService());
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(IAgentHostFilterService, new class extends mock<IAgentHostFilterService>() {
			override registerDiscoveryHandler(handler: Parameters<IAgentHostFilterService['registerDiscoveryHandler']>[0]) {
				discoveryHandlers.add(handler);
				return toDisposable(() => discoveryHandlers.delete(handler));
			}
			override rediscover() { return rediscover(); }
		}());
		instantiation.stub(IMissionControlEnvironmentService, new class extends mock<IMissionControlEnvironmentService>() {
			override readonly hosts = hosts;
			override readonly discoveredOnlineHostIds = options.discoveredOnlineHostIds ?? derived(this, reader =>
				new Set(hosts.read(reader).filter(host => host.status === 'online').map(host => host.id)));
			override readonly ownEnvironmentId = ownEnvironmentId;
			override readonly enabled = true;
			override get accountKey() { return account; }
			override async refresh() { actions.push('discover'); await options.refresh?.(); }
			override async connect(id: string) {
				actions.push(`connect:${id}`);
				if (options.connect) {
					await options.connect();
				}
				setConnectionStatus(id, RemoteAgentHostConnectionStatus.connected);
			}
			override async disconnect(id: string) {
				actions.push(`disconnect:${id}`);
				setConnectionStatus(id, undefined);
			}
		}());
		const contribution = store.add(instantiation.createInstance(class extends MissionControlAgentHostContribution {
			protected override get isWebPlatform(): boolean { return options.web ?? false; }
			protected override _createProvider(address: string, name: string, options: IEntryDrivenProviderOptions) {
				const provider = new TestProvider(address, name, options);
				const resources = new DisposableStore();
				resources.add(provider);
				resources.add(resolutionService.registerSessionResolutionPolicy(agentHostAuthority(address), { connectionAddress: address }));
				resources.add(providersService.registerProvider(provider));
				this._providerInstances.set(address, provider);
				resources.add(toDisposable(() => this._providerInstances.delete(address)));
				this._providerStores.set(address, resources);
				created.push({ provider, options });
				return provider;
			}
		}));
		return {
			managedWorkspaces, workspaceProjects,
			hosts, ownEnvironmentId, sharedRemoteEnvironmentIds, shares, created, actions, contribution, configuration, sharedProjects, recentQueries, providerChanges, providersService, resolutionService, rediscover, sharedStartup, setConnectionStatus, setAddressStatus,
			whenConnected: (id: string) => {
				const isConnected = () => RemoteAgentHostConnectionStatus.isConnected(connections.get(`cloudsandbox:${id}`)?.status);
				return isConnected() ? Promise.resolve() : Event.toPromise(Event.filter(connectionsChanged.event, isConnected), connectionListeners);
			},
			keepSharing: (address: string, environmentId: string) => [...keepSharingHandlers].forEach(handler => handler(address, environmentId)),
			setRecentFolders: (folders: readonly URI[]) => { recentFolders = folders; recentChanges.fire(); },
			getDiscoveryCounts: () => ({ sharedDiscoveries, tunnelDiscoveries, missionControlDiscoveries: actions.filter(action => action === 'discover').length }),
			changeAccount: () => { hosts.set([], undefined); connections.clear(); account = 'second'; },
		};
	}

	test('publishes and withdraws a large offline native inventory in coherent batches', () => {
		const { hosts, created, contribution, providersService, resolutionService } = fixture('profile', { autoConnect: false });
		const snapshots: { added: number; removed: number; available: number }[] = [];
		let resolutions = 0;
		store.add(providersService.onDidChangeProviders(event => snapshots.push({
			added: event.added.length, removed: event.removed.length, available: providersService.getProviders().length,
		})));
		store.add(resolutionService.onDidChangeSessionResolution(() => resolutions++));
		const providersChanged = observableSignalFromEvent('providers', providersService.onDidChangeProviders);
		const resolutionChanged = observableSignalFromEvent('resolution', resolutionService.onDidChangeSessionResolution);
		const observedInventories: number[] = [];
		store.add(autorun(reader => {
			providersChanged.read(reader);
			resolutionChanged.read(reader);
			observedInventories.push(providersService.getProviders().length);
		}));
		hosts.set(Array.from({ length: 150 }, (_, index) => ({
			id: `offline-${index}`, name: `Offline ${index}`, kind: 'user-local', status: 'offline',
		})), undefined);
		const restored = { resolutions, retained: created.filter(({ provider }) => !provider.disposed).length };
		hosts.set([...hosts.get()], undefined);
		const unchanged = resolutions;
		contribution.dispose();
		assert.deepStrictEqual({ snapshots, restored, unchanged, resolutions, observedInventories, disposed: created.every(({ provider }) => provider.disposed) }, {
			snapshots: [
				{ added: 150, removed: 0, available: 150 },
				{ added: 0, removed: 150, available: 0 },
			],
			restored: { resolutions: 1, retained: 150 }, unchanged: 1, resolutions: 2, observedInventories: [0, 150, 150, 0, 0], disposed: true,
		});
	});

	for (const web of [false, true]) {
		test(`hides cached sessions from disconnected native hosts on ${web ? 'web' : 'desktop'}`, () => {
			const { hosts, created } = fixture('profile', { web, autoConnect: false });
			hosts.set([
				{ id: 'online', name: 'Online Machine', kind: 'user-local', status: 'online' },
				{ id: 'offline', name: 'Offline Machine', kind: 'user-local', status: 'offline' },
			], undefined);
			assert.deepStrictEqual(created.map(({ provider }) => ({
				visible: provider.cachedSessionsVisible,
				disposed: provider.disposed,
			})), [
				{ visible: false, disposed: false },
				{ visible: false, disposed: false },
			]);
		});
	}

	test('keeps this computer\'s environment and remotes shared by this client out of the picker and auto-connect', async () => {
		const { hosts, ownEnvironmentId, sharedRemoteEnvironmentIds, shares, created, actions, rediscover } = fixture('profile', { web: true });
		ownEnvironmentId.set('own', undefined);
		sharedRemoteEnvironmentIds.set(new Set(['shared']), undefined);
		// A share kept after disconnecting is listed in the picker and reconnected through the relay
		shares.set(new Map([
			['ssh:shared', { state: 'enabled', environmentId: 'shared' }],
			['ssh:kept', { state: 'enabled', environmentId: 'kept' }],
		]), undefined);
		hosts.set([
			{ id: 'own', name: 'This Machine', kind: 'user-local', status: 'online' },
			{ id: 'shared', name: 'Shared SSH Host', kind: 'user-local', status: 'online' },
			{ id: 'kept', name: 'Kept SSH Host', kind: 'user-local', status: 'online' },
			{ id: 'other', name: 'Other Machine', kind: 'user-local', status: 'online' },
		], undefined);
		await rediscover();
		assert.deepStrictEqual({
			providers: created.map(({ provider, options }) => ({
				address: provider.remoteAddress,
				localRegistration: options.localRegistration?.get(),
				pickerVisible: options.isVisibleInEnvironmentPicker?.get(),
			})),
			connects: actions.filter(action => action.startsWith('connect:')),
		}, {
			providers: [
				{ address: 'cloudsandbox:own', localRegistration: 'githubEnvironment', pickerVisible: false },
				{ address: 'cloudsandbox:shared', localRegistration: undefined, pickerVisible: false },
				{ address: 'cloudsandbox:kept', localRegistration: undefined, pickerVisible: true },
				{ address: 'cloudsandbox:other', localRegistration: undefined, pickerVisible: true },
			],
			connects: ['connect:kept', 'connect:other'],
		});
	});

	test('continues the sessions of a remote kept shared on disconnect through its environment once the remote is gone', () => {
		const { hosts, sharedRemoteEnvironmentIds, shares, created, actions, providersService, keepSharing } = fixture();
		const remote = store.add(new TestProvider('ssh:kept', 'Kept SSH Host', {}));
		const registration = providersService.registerProvider(remote);
		remote.listSessions('session');
		sharedRemoteEnvironmentIds.set(new Set(['kept']), undefined);
		shares.set(new Map([['ssh:kept', { state: 'enabled', environmentId: 'kept' }]]), undefined);
		hosts.set([{ id: 'kept', name: 'Kept SSH Host', kind: 'user-local', status: 'online' }], undefined);
		const environment = created[0].provider;
		const connects = () => actions.filter(action => action.startsWith('connect:'));
		keepSharing('ssh:kept', 'kept');
		const whileShared = connects();
		sharedRemoteEnvironmentIds.set(new Set(), undefined);
		const whileListed = connects();
		registration.dispose();
		const afterDisconnect = connects();
		environment.listSessions('session');
		assert.deepStrictEqual({ whileShared, whileListed, afterDisconnect, adoptions: environment.adoptions }, {
			whileShared: [],
			whileListed: [],
			afterDisconnect: ['connect:kept'],
			adoptions: [`${remote.id} /session /${remote.id}/session->/session/chat`],
		});
	});

	test('moves sessions back to a remote once it is connected directly again, also when its provider is recreated, and disconnects its environment without suppressing auto-connect', async () => {
		const { hosts, sharedRemoteEnvironmentIds, shares, created, actions, providersService, setAddressStatus } = fixture();
		shares.set(new Map([['ssh:kept', { state: 'enabled', environmentId: 'kept' }]]), undefined);
		hosts.set([{ id: 'kept', name: 'Kept SSH Host', kind: 'user-local', status: 'online' }], undefined);
		const environment = created[0].provider;
		await environment.connect();
		environment.listSessions('session');
		const replaced = store.add(new TestProvider('ssh:kept', 'Kept SSH Host', {}));
		const registration = providersService.registerProvider(replaced);
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connecting);
		sharedRemoteEnvironmentIds.set(new Set(['kept']), undefined);
		const whileConnecting = { actions: actions.filter(action => action !== 'discover'), listedByEnvironment: environment.getSessions().length };
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connected);
		const listedByEnvironment = environment.getSessions().length;
		// Renaming the remote recreates its provider.
		registration.dispose();
		const remote = store.add(new TestProvider('ssh:kept', 'Renamed SSH Host', {}));
		store.add(providersService.registerProvider(remote));
		remote.listSessions('session');
		const adoptions = { replaced: [...replaced.adoptions], remote: [...remote.adoptions] };
		// Keeping the remote shared again reconnects its environment automatically
		sharedRemoteEnvironmentIds.set(new Set(), undefined);
		assert.deepStrictEqual({ whileConnecting, actions: actions.filter(action => action !== 'discover'), listedByEnvironment, adoptions }, {
			whileConnecting: { actions: ['connect:kept'], listedByEnvironment: 1 },
			actions: ['connect:kept', 'disconnect:kept', 'connect:kept'],
			listedByEnvironment: 0,
			adoptions: { replaced: [], remote: [`${environment.id} /session /${environment.id}/session->/session/chat`] },
		});
	});

	test('points a shared remote\'s environment at its direct connection while connected, mapping only the environment\'s resources and keeping their metadata, also when another address shares it', () => {
		const { hosts, sharedRemoteEnvironmentIds, shares, created, providersService, setAddressStatus } = fixture();
		// The remote added again under another address shares the same environment.
		shares.set(new Map([['ssh:old', { state: 'enabled', environmentId: 'kept' }], ['ssh:kept', { state: 'enabled', environmentId: 'kept' }]]), undefined);
		hosts.set([{ id: 'kept', name: 'Kept SSH Host', kind: 'user-local', status: 'online' }], undefined);
		const folder = URI.from({ scheme: 'file', path: '/home/project' });
		const environmentFolder = toAgentHostUri(folder, agentHostAuthority('cloudsandbox:kept'));
		const otherFolder = toAgentHostUri(folder, agentHostAuthority('cloudsandbox:other'));
		// An attached snapshot is read with `resourceRead` and shows its file's path.
		const content = URI.from({ scheme: 'ahp-session', path: '/session/changeset/1' });
		const file = URI.joinPath(folder, 'a.ts');
		const environmentSnapshot = toAgentHostContentUri(content, agentHostAuthority('cloudsandbox:kept'), file);
		const successor = created[0].options.successor!;
		const read = () => {
			const value = successor.get();
			return value && { providerId: value.providerId, folder: value.mapResource(environmentFolder)?.toString(), snapshot: value.mapResource(environmentSnapshot)?.toString(), other: value.mapResource(otherFolder)?.toString() };
		};
		sharedRemoteEnvironmentIds.set(new Set(['kept']), undefined);
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connected);
		const unregistered = read();
		const remote = store.add(new TestProvider('ssh:kept', 'Kept SSH Host', {}));
		store.add(providersService.registerProvider(remote));
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connecting);
		const connecting = read();
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connected);
		const connected = read();
		setAddressStatus('ssh:kept', undefined);
		assert.deepStrictEqual({ unregistered, connecting, connected, disconnected: read() }, {
			unregistered: undefined,
			connecting: undefined,
			connected: { providerId: remote.id, folder: toAgentHostUri(folder, agentHostAuthority('ssh:kept')).toString(), snapshot: toAgentHostContentUri(content, agentHostAuthority('ssh:kept'), file).toString(), other: undefined },
			disconnected: undefined,
		});
	});

	test('points a remote disconnected with Keep Sharing at its environment until the remote is gone, instead of the environment at the remote', () => {
		const { hosts, sharedRemoteEnvironmentIds, shares, created, providersService, setAddressStatus, keepSharing } = fixture();
		shares.set(new Map([['ssh:kept', { state: 'enabled', environmentId: 'kept' }]]), undefined);
		sharedRemoteEnvironmentIds.set(new Set(['kept']), undefined);
		hosts.set([{ id: 'kept', name: 'Kept SSH Host', kind: 'user-local', status: 'online' }], undefined);
		const remote = store.add(new TestProvider('ssh:kept', 'Kept SSH Host', {}));
		const registration = providersService.registerProvider(remote);
		setAddressStatus('ssh:kept', RemoteAgentHostConnectionStatus.connected);
		const folder = URI.from({ scheme: 'file', path: '/home/project' });
		const remoteFolder = toAgentHostUri(folder, agentHostAuthority('ssh:kept'));
		const environmentFolder = toAgentHostUri(folder, agentHostAuthority('cloudsandbox:kept'));
		const { successor, predecessor } = created[0].options;
		const read = () => {
			const continued = predecessor!.get();
			return {
				successor: successor!.get()?.providerId,
				predecessor: continued && { providerId: continued.providerId, folder: continued.mapResource(remoteFolder)?.toString(), other: continued.mapResource(environmentFolder)?.toString() },
			};
		};
		const connected = read();
		keepSharing('ssh:kept', 'kept');
		const keptSharing = read();
		sharedRemoteEnvironmentIds.set(new Set(), undefined);
		registration.dispose();
		setAddressStatus('ssh:kept', undefined);
		assert.deepStrictEqual({ connected, keptSharing, disconnected: read() }, {
			connected: { successor: remote.id, predecessor: undefined },
			keptSharing: { successor: undefined, predecessor: { providerId: remote.id, folder: environmentFolder.toString(), other: undefined } },
			disconnected: { successor: undefined, predecessor: undefined },
		});
	});

	test('publishes native sessions only while connected and hides them again after connection loss or explicit disconnect', async () => {
		const { hosts, created, setConnectionStatus } = fixture();
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		hosts.set([host], undefined);
		const provider = created[0].provider;
		const visibility = [provider.cachedSessionsVisible];
		for (const status of [
			RemoteAgentHostConnectionStatus.connecting,
			RemoteAgentHostConnectionStatus.connected,
			RemoteAgentHostConnectionStatus.reconnecting,
			RemoteAgentHostConnectionStatus.connected,
			RemoteAgentHostConnectionStatus.disconnected,
			RemoteAgentHostConnectionStatus.connected,
			undefined,
			RemoteAgentHostConnectionStatus.connected,
		]) {
			setConnectionStatus(host.id, status);
			visibility.push(provider.cachedSessionsVisible);
		}
		hosts.set([{ ...host, status: 'offline' }], undefined);
		visibility.push(provider.cachedSessionsVisible);
		await provider.disconnect();
		visibility.push(provider.cachedSessionsVisible);
		assert.deepStrictEqual({
			visibility,
			providers: created.length,
			disposed: provider.disposed,
			retained: created[0].options.retainSessionsOnDisconnect,
		}, {
			visibility: [false, false, true, false, true, false, true, false, true, true, false],
			providers: 1,
			disposed: false,
			retained: undefined,
		});
	});

	test('shares only opted-in owned local workspaces, without flattening their folders into recents', () => {
		const { managedWorkspaces, workspaceProjects, sharedProjects, configuration } = fixture();
		const workspace = { name: 'App', owned: true, uri: URI.file('/data/App.code-workspace'), folders: [URI.file('/src/app'), URI.file('/src/docs')], skippedFolders: false };
		managedWorkspaces.set([workspace, { ...workspace, owned: false }, { ...workspace, missing: true }, { ...workspace, skippedFolders: undefined },
			{ ...workspace, folders: [...workspace.folders, URI.parse('vscode-remote://ssh-remote+host/src')] }], undefined);
		for (const enabled of [true, false]) {
			configuration.setUserConfiguration(GitHubEnvironmentWorkspaceProjectsSettingId, enabled);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === GitHubEnvironmentWorkspaceProjectsSettingId }));
		}
		assert.deepStrictEqual({ workspaceProjects, sharedProjects }, {
			workspaceProjects: [[], [{ name: 'App', workspaceFile: workspace.uri.fsPath, folders: workspace.folders.map(folder => folder.fsPath) }], []],
			sharedProjects: [[], [], []],
		});
	});

	test('withdraws a workspace project instead of promoting its surviving folder to the default', async () => {
		const { managedWorkspaces, workspaceProjects, configuration } = fixture();
		await configuration.setUserConfiguration(GitHubEnvironmentWorkspaceProjectsSettingId, true);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === GitHubEnvironmentWorkspaceProjectsSettingId }));
		const code = URI.file('/src/app');
		const docs = URI.file('/src/docs');
		const workspace = { name: 'App', owned: true, uri: URI.file('/data/App.code-workspace'), folders: [code, docs], skippedFolders: false };
		managedWorkspaces.set([workspace], undefined);
		managedWorkspaces.set([{ ...workspace, folders: [docs], skippedFolders: true }], undefined);
		managedWorkspaces.set([workspace], undefined);
		assert.deepStrictEqual(workspaceProjects.slice(-3).map(projects => projects.map(project => project.folders)), [
			[[code.fsPath, docs.fsPath]], [], [[code.fsPath, docs.fsPath]],
		]);
	});

	test('publishes only local-disk picker recents and updates them when history or providers change', () => {
		const f = fixture();
		const first = URI.file('/home/test/code/first');
		const second = URI.file('/another-drive/second');
		f.setRecentFolders([first, URI.parse('vscode-agent-host://remote/remote-folder'), URI.parse('vscode-remote://ssh-remote+host/folder'), second]);
		f.setRecentFolders([second]);
		f.providerChanges.fire({ added: [], removed: [] });
		assert.deepStrictEqual({
			projects: f.sharedProjects,
			lastQuery: f.recentQueries.at(-1),
		}, {
			projects: [[], [first.toString(), second.toString()], [second.toString()], [second.toString()]],
			lastQuery: { includeVSCode: true, collapseWorktrees: true },
		});
	});

	for (const { name, web, autoConnect, connects } of [
		{ name: 'web', web: true, autoConnect: true, connects: true },
		{ name: 'web with auto-connect disabled', web: true, autoConnect: false, connects: false },
		{ name: 'desktop', web: false, autoConnect: true, connects: false },
	]) {
		test(`discovers online and offline native hosts on ${name}`, async () => {
			const { hosts, created, actions, rediscover } = fixture('profile', { web, autoConnect });
			hosts.set([
				{ id: 'online', name: 'Online Machine', kind: 'user-local', status: 'online' },
				{ id: 'offline', name: 'Offline Machine', kind: 'user-local', status: 'offline' },
			], undefined);
			await rediscover();
			assert.deepStrictEqual({
				addresses: created.map(entry => entry.provider.remoteAddress),
				statuses: created.map(entry => entry.provider.connectionStatus.get().kind),
				pickerVisibility: created.map(entry => entry.options.isVisibleInEnvironmentPicker?.get()),
				pickerKeys: created.map(entry => entry.options.pickerVisibilityKey),
				connects: actions.filter(action => action.startsWith('connect:')),
				discoveries: actions.filter(action => action === 'discover').length,
			}, {
				addresses: ['cloudsandbox:online', 'cloudsandbox:offline'],
				statuses: [connects ? 'connected' : 'disconnected', 'disconnected'],
				pickerVisibility: [true, false],
				pickerKeys: ['online', 'offline'].map(id => getRemoteAgentHostPickerKey(`cloudsandbox:${id}`, 'first')),
				connects: connects ? ['connect:online'] : [],
				discoveries: 1,
			});
		});
	}

	for (const sharedStartupFirst of [true, false]) {
		test(`startup discovery does not repeat tunnel discovery (${sharedStartupFirst ? 'tunnel' : 'Mission Control'} first)`, async () => {
			const gate = new DeferredPromise<void>();
			const context = fixture('profile', { sharedStartupFirst, refresh: () => gate.p });
			const sharedStartup = context.sharedStartup ?? context.rediscover();
			const pending = context.getDiscoveryCounts();
			await gate.complete();
			await sharedStartup;
			await context.rediscover();
			assert.deepStrictEqual({ pending, refreshed: context.getDiscoveryCounts() }, {
				pending: { sharedDiscoveries: 1, tunnelDiscoveries: 1, missionControlDiscoveries: 1 },
				refreshed: { sharedDiscoveries: 2, tunnelDiscoveries: 2, missionControlDiscoveries: 2 },
			});
		});
	}

	test('desktop reconnects previously connected environments after reload without opening a chat', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture('profile', { storage });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		await first.created[0].provider.connect();
		await storage.flush();
		first.contribution.dispose();

		const connected = new DeferredPromise<void>();
		const reopened = fixture('profile', { storage, connect: () => connected.p });
		reopened.hosts.set([
			host,
			{ ...host, id: 'unvisited' },
		], undefined);
		const pending = reopened.created.map(({ provider }) => ({
			status: provider.connectionStatus.get().kind,
			visible: provider.cachedSessionsVisible,
		}));
		await connected.complete();
		await reopened.whenConnected(host.id);
		assert.deepStrictEqual({
			pending,
			reconnected: reopened.created.map(({ provider }) => provider.cachedSessionsVisible),
			connects: reopened.actions.filter(action => action.startsWith('connect:')),
		}, {
			pending: [{ status: 'connecting', visible: false }, { status: 'disconnected', visible: false }],
			reconnected: [true, false],
			connects: ['connect:environment'],
		});
	});

	for (const web of [false, true]) {
		for (const outcome of ['online', 'offline', 'failure'] as const) {
			test(`cached online hosts wait for fresh ${outcome} discovery on ${web ? 'web' : 'desktop'}`, async () => {
				const storage = store.add(new InMemoryStorageService());
				const first = fixture('profile', { storage, autoConnect: false });
				const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
				first.hosts.set([host], undefined);
				await first.created[0].provider.connect();
				first.contribution.dispose();

				const discovery = new DeferredPromise<void>();
				const discoveredOnlineHostIds = observableValue<ReadonlySet<string>>('discoveredOnlineHostIds', new Set());
				const reopened = fixture('profile', {
					storage, web, discoveredOnlineHostIds,
					refresh: async () => {
						await discovery.p;
						if (outcome === 'failure') {
							throw new Error('Discovery unavailable');
						}
						transaction(tx => {
							reopened.hosts.set([{ ...host, status: outcome }], tx);
							discoveredOnlineHostIds.set(new Set(outcome === 'online' ? [host.id] : []), tx);
						});
					},
				});
				reopened.hosts.set([host], undefined);
				const beforeDiscovery = {
					providers: reopened.created.length,
					connects: reopened.actions.filter(action => action.startsWith('connect:')),
				};
				const refresh = reopened.rediscover();
				await discovery.complete();
				const refreshed = await refresh;
				const automaticConnects = reopened.actions.filter(action => action.startsWith('connect:'));
				if (outcome === 'failure') {
					await reopened.created[0].provider.connect();
				}
				assert.deepStrictEqual({
					beforeDiscovery, refreshed, automaticConnects,
					status: reopened.hosts.get()[0].status,
					connects: reopened.actions.filter(action => action.startsWith('connect:')),
					disposed: reopened.created[0].provider.disposed,
				}, {
					beforeDiscovery: { providers: 1, connects: [] },
					refreshed: outcome !== 'failure',
					automaticConnects: outcome === 'online' ? ['connect:environment'] : [],
					status: outcome === 'offline' ? 'offline' : 'online',
					connects: outcome === 'offline' ? [] : ['connect:environment'],
					disposed: false,
				});
			});
		}
	}

	test('desktop waits for remembered hosts to come online and respects the auto-connect setting', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture('profile', { storage });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		await first.created[0].provider.connect();
		first.contribution.dispose();

		const reopened = fixture('profile', { storage, autoConnect: false });
		reopened.hosts.set([host], undefined);
		const disabled = reopened.created[0].provider.cachedSessionsVisible;
		reopened.hosts.set([{ ...host, status: 'offline' }], undefined);
		await reopened.configuration.setUserConfiguration(RemoteAgentHostAutoConnectSettingId, true);
		reopened.configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string) { return key === RemoteAgentHostAutoConnectSettingId; }
		}());
		const offline = reopened.created[0].provider.cachedSessionsVisible;
		reopened.hosts.set([host], undefined);
		await reopened.whenConnected(host.id);
		assert.deepStrictEqual({
			disabled, offline, connected: reopened.created[0].provider.cachedSessionsVisible,
			connects: reopened.actions.filter(action => action.startsWith('connect:')),
		}, { disabled: false, offline: false, connected: true, connects: ['connect:environment'] });
	});

	test('desktop disconnect suppression survives reload until explicit connect and history is account/profile scoped', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture('profile', { storage });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		await first.created[0].provider.connect();
		await first.created[0].provider.disconnect();
		first.contribution.dispose();

		const reopened = fixture('profile', { storage });
		reopened.hosts.set([host], undefined);
		const suppressed = reopened.created[0].provider.cachedSessionsVisible;
		await reopened.created[0].provider.connect();
		reopened.contribution.dispose();
		const reenabled = fixture('profile', { storage });
		reenabled.hosts.set([host], undefined);
		await reenabled.whenConnected(host.id);
		reenabled.changeAccount();
		reenabled.hosts.set([host], undefined);
		const otherAccount = reenabled.created.at(-1)!.provider.cachedSessionsVisible;
		const otherProfile = fixture('other', { storage });
		otherProfile.hosts.set([host], undefined);
		assert.deepStrictEqual({
			suppressed, otherAccount, otherProfile: otherProfile.created[0].provider.cachedSessionsVisible,
			reopenedConnects: reopened.actions.filter(action => action.startsWith('connect:')),
			reenabledConnects: reenabled.actions.filter(action => action.startsWith('connect:')),
		}, {
			suppressed: false, otherAccount: false, otherProfile: false,
			reopenedConnects: ['connect:environment'], reenabledConnects: ['connect:environment'],
		});
	});

	test('failed desktop reconnects keep sessions hidden and preserve the remembered connection for retry', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture('profile', { storage });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		await first.created[0].provider.connect();
		first.contribution.dispose();

		const failed = fixture('profile', { storage, connect: async () => { throw new Error('Connection unavailable'); } });
		failed.hosts.set([host], undefined);
		await assert.rejects(failed.created[0].provider.connect(), /Connection unavailable/);
		const hidden = failed.created[0].provider.cachedSessionsVisible;
		failed.contribution.dispose();
		const retried = fixture('profile', { storage });
		retried.hosts.set([host], undefined);
		await retried.whenConnected(host.id);
		assert.deepStrictEqual({
			hidden, visibleAfterRetry: retried.created[0].provider.cachedSessionsVisible,
			failedConnects: failed.actions.filter(action => action.startsWith('connect:')),
			retriedConnects: retried.actions.filter(action => action.startsWith('connect:')),
		}, { hidden: false, visibleAfterRetry: true, failedConnects: ['connect:environment'], retriedConnects: ['connect:environment'] });
	});

	test('joins pending web connections across rediscovery and explicit connect', async () => {
		const gate = new DeferredPromise<void>();
		const { hosts, created, actions, rediscover } = fixture('profile', { web: true, connect: () => gate.p });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		hosts.set([host], undefined);
		const status = created[0].provider.connectionStatus.get().kind;
		hosts.set([{ ...host }], undefined);
		await rediscover();
		const explicit = created[0].provider.connect();
		await gate.complete();
		await explicit;
		assert.deepStrictEqual({
			status, finalStatus: created[0].provider.connectionStatus.get().kind,
			connects: actions.filter(action => action.startsWith('connect:')),
		}, { status: 'connecting', finalStatus: 'connected', connects: ['connect:environment'] });
	});

	test('web disconnect suppression survives refresh and reload and is isolated by account and profile', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture('profile', { web: true, storage });
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		await first.created[0].provider.connect();
		await first.created[0].provider.disconnect();
		first.hosts.set([{ ...host }], undefined);
		await first.rediscover();
		const reopened = fixture('profile', { web: true, storage });
		reopened.hosts.set([host], undefined);
		const suppressed = reopened.created[0].provider.connectionStatus.get().kind;
		await reopened.created[0].provider.connect();
		await reopened.created[0].provider.disconnect();
		reopened.changeAccount();
		reopened.hosts.set([host], undefined);
		const otherProfile = fixture('other', { web: true, storage });
		otherProfile.hosts.set([host], undefined);
		assert.deepStrictEqual({
			firstConnects: first.actions.filter(action => action.startsWith('connect:')),
			suppressed,
			reopenedConnects: reopened.actions.filter(action => action.startsWith('connect:')),
			otherProfileConnects: otherProfile.actions.filter(action => action.startsWith('connect:')),
		}, {
			firstConnects: ['connect:environment'], suppressed: 'disconnected',
			reopenedConnects: ['connect:environment', 'connect:environment'],
			otherProfileConnects: ['connect:environment'],
		});
	});

	test('enabling web auto-connect connects already discovered online hosts', async () => {
		const { hosts, actions, configuration } = fixture('profile', { web: true, autoConnect: false });
		hosts.set([{ id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' }], undefined);
		const before = [...actions];
		await configuration.setUserConfiguration(RemoteAgentHostAutoConnectSettingId, true);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string) { return key === RemoteAgentHostAutoConnectSettingId; }
		}());
		assert.deepStrictEqual({ before, after: actions }, {
			before: ['discover'], after: ['discover', 'connect:environment'],
		});
	});

	test('discovery failures report failure to the shared rediscovery surface', async () => {
		const { rediscover } = fixture('profile', { refresh: async () => { throw new Error('Discovery unavailable'); } });
		assert.strictEqual(await rediscover(), false);
	});

	test('failed automatic connections retain a disconnected host for explicit retry', async () => {
		const { hosts, created } = fixture('profile', { web: true, connect: async () => { throw new Error('Connection unavailable'); } });
		hosts.set([{ id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' }], undefined);
		await assert.rejects(created[0].provider.connect(), /Connection unavailable/);
		assert.deepStrictEqual({
			providers: created.length, disposed: created[0].provider.disposed,
			status: created[0].provider.connectionStatus.get().kind,
		}, { providers: 1, disposed: false, status: 'disconnected' });
	});

	test('connection completion after disposal does not recreate environment providers', async () => {
		const gate = new DeferredPromise<void>();
		const { hosts, created, contribution } = fixture('profile', { connect: () => gate.p });
		hosts.set([{ id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' }], undefined);
		const connection = created[0].provider.connect();
		contribution.dispose();
		await gate.complete();
		await connection;
		assert.deepStrictEqual({
			providers: created.length, disposed: created[0].provider.disposed,
		}, { providers: 1, disposed: true });
	});

	test('connection UI uses environment terminology without relay jargon', () => {
		const { hosts, created } = fixture();
		hosts.set([{ id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' }], undefined);
		const labels = created[0].options.connectionLabels!;
		assert.deepStrictEqual({ ...labels, reconnectingIn: labels.reconnectingIn!(5) }, {
			unavailableTitle: 'Environment Disconnected',
			unavailableDescription: 'Start the environment\'s owning application, then reconnect. This does not start or replace its compute.',
			unavailable: 'Environment disconnected.',
			connectingTitle: 'Connecting to Environment',
			connecting: 'Connecting to the environment...',
			reconnecting: 'Reconnecting to the environment...',
			reconnectingIn: 'Reconnecting to the environment in 5s...',
			incompatibleTitle: 'Environment Incompatible',
			incompatible: 'The environment\'s Agent Host Protocol version is incompatible.',
		});
	});

	test('host descriptions use overview availability terms even for duplicate names', () => {
		const { hosts, created } = fixture();
		const host: IMissionControlHost = { id: 'env_11111111', name: 'Machine', kind: 'user-local', status: 'online' };
		hosts.set([host], undefined);
		const description = created[0].options.hostDescription!;
		const online = description.get();
		hosts.set([{ ...host, status: 'offline' }], undefined);
		const offline = description.get();
		hosts.set([host, { ...host, id: 'env_22222222' }], undefined);
		const duplicates = created.map(entry => entry.options.hostDescription!.get());
		hosts.set([{ ...host, displayName: 'Renamed' }, { ...host, id: 'env_22222222' }], undefined);
		assert.deepStrictEqual({ online, offline, duplicates, renamed: description.get() }, {
			online: 'Available', offline: 'Offline', duplicates: ['Available', 'Available'], renamed: 'Available',
		});
	});

	test('updates picker visibility with inventory availability without recreating the provider', () => {
		const { hosts, created } = fixture();
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'offline' };
		hosts.set([host], undefined);
		const original = created[0].provider;
		const visibility = created[0].options.isVisibleInEnvironmentPicker!;
		const states = [visibility.get()];
		hosts.set([{ ...host, status: 'online' }], undefined);
		states.push(visibility.get());
		hosts.set([host], undefined);
		states.push(visibility.get());
		assert.deepStrictEqual({
			states, providers: created.length, disposed: original.disposed,
			retained: created[0].options.retainSessionsOnDisconnect,
		}, { states: [false, true, false], providers: 1, disposed: false, retained: undefined });
	});

	test('registers disconnected native hosts before AHP, preserves them across rename and disconnect, and withdraws deleted hosts', async () => {
		const { hosts, created, actions } = fixture();
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'offline' };
		hosts.set([host], undefined);
		const original = created[0].provider;
		hosts.set([{ ...host, name: 'Renamed Machine' }], undefined);
		const renamed = { label: original.label, count: created.length, disposed: original.disposed };
		await created[0].options.connectOnDemand!();
		await created[0].options.disconnectOnDemand!();
		const disconnected = { count: created.length, disposed: original.disposed };
		const canRemove = created[0].options.canRemove;
		const removal = created[0].options.removeOnDemand;
		hosts.set([], undefined);
		assert.deepStrictEqual({
			status: original.connectionStatus.get().kind, renamed, disconnected, deletedProviderDisposed: original.disposed,
			providers: created.length, canRemove, removal, actions, alias: created[0].options.sessionSchemeAlias,
			retained: created[0].options.retainSessionsOnDisconnect, readOnly: created[0].options.readOnlyWhenDisconnected,
		}, {
			status: 'disconnected', renamed: { label: 'Renamed Machine', count: 1, disposed: false },
			disconnected: { count: 1, disposed: false }, deletedProviderDisposed: true, providers: 1, canRemove: false, removal: undefined,
			actions: ['discover', 'connect:environment', 'disconnect:environment'],
			alias: undefined, retained: undefined, readOnly: true,
		});
	});

	test('account withdrawal disposes old providers and scopes summaries without changing addresses', () => {
		const { hosts, created, changeAccount } = fixture();
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		hosts.set([host], undefined);
		changeAccount();
		hosts.set([host], undefined);
		assert.deepStrictEqual({
			disposed: created[0].provider.disposed,
			addresses: created.map(entry => entry.provider.remoteAddress),
			caches: created.map(entry => entry.options.sessionCacheKey),
		}, {
			disposed: true, addresses: ['cloudsandbox:environment', 'cloudsandbox:environment'],
			caches: ['missionControl.userLocalSessions.v1.profile.first.environment', 'missionControl.userLocalSessions.v1.profile.second.environment'],
		});
	});

	test('different profiles isolate summaries without changing the host routing address', () => {
		const first = fixture('first-profile');
		const second = fixture('second-profile');
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		first.hosts.set([host], undefined);
		second.hosts.set([host], undefined);
		assert.deepStrictEqual({
			addresses: [first.created[0].provider.remoteAddress, second.created[0].provider.remoteAddress],
			keys: [first.created[0].options.sessionCacheKey, second.created[0].options.sessionCacheKey],
		}, {
			addresses: ['cloudsandbox:environment', 'cloudsandbox:environment'],
			keys: ['missionControl.userLocalSessions.v1.first-profile.first.environment', 'missionControl.userLocalSessions.v1.second-profile.first.environment'],
		});
	});

	test('old-account host actions cannot connect or disconnect the replacement account host', async () => {
		const { hosts, created, changeAccount, actions } = fixture();
		const host: IMissionControlHost = { id: 'environment', name: 'Machine', kind: 'user-local', status: 'online' };
		hosts.set([host], undefined);
		const old = created[0].options;
		changeAccount();
		hosts.set([host], undefined);
		await assert.rejects(old.connectOnDemand!(), CancellationError);
		await assert.rejects(old.disconnectOnDemand!(), CancellationError);
		assert.throws(() => old.setDisplayName!('Stale rename'), CancellationError);
		assert.deepStrictEqual(actions, ['discover']);
	});
});
