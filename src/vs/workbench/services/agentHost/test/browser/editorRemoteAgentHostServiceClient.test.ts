/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IChannel, IServerChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRemoteAgentHostLocationPreferenceService, RemoteAgentHostLocationPreference } from '../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { IAgentHostEnablementService } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { AgentHostClientState, AgentHostProtocolClient, type IAgentHostProtocolClientOptions } from '../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { editorWindowAgentHostClientInfo } from '../../../../../platform/agentHost/common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import type { IAgentHostTcpConnection } from '../../../../../platform/agentHost/common/agentHostTcpConnection.js';
import { agentHostAuthority, createEditorRemoteAgentHostResourceUriMapper } from '../../../../../platform/agentHost/common/agentHostUri.js';
import type { IAgentHostDebugLogsArtifact, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import type { IAgentHostManagedWorktree, IAgentHostWorktreeCleanupStatus } from '../../../../../platform/agentHost/common/agentHostWorktreeCleanup.js';
import type { IClientTransport } from '../../../../../platform/agentHost/common/state/sessionTransport.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService, type ResourceLabelFormatter } from '../../../../../platform/label/common/label.js';
import { NullLogService, ILogService } from '../../../../../platform/log/common/log.js';
import type { RemoteAgentConnectionContext, IRemoteAgentEnvironment } from '../../../../../platform/remote/common/remoteAgentEnvironment.js';
import type { PersistentConnectionEvent } from '../../../../../platform/remote/common/remoteAgentConnection.js';
import { IRemoteAuthorityResolverService, RemoteAuthorityResolverError, RemoteAuthorityResolverErrorCode, type ResolverResult } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import { EditorRemoteAgentHostServiceClient } from '../../browser/editorRemoteAgentHostServiceClient.js';
import { IAgentHostFileSystemService } from '../../common/agentHostFileSystemService.js';
import { IRemoteAgentService, type IRemoteAgentConnection } from '../../../remote/common/remoteAgentService.js';
import { TestRemoteAgentService } from '../../../../test/browser/workbenchTestServices.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { PathStyle } from '../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { IWorkspaceContextService, toWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

class TestRemoteAgentConnection extends Disposable implements IRemoteAgentConnection {
	readonly isConnected = true;
	readonly onReconnecting = Event.None;
	readonly onDidStateChange = Event.None as Event<PersistentConnectionEvent>;

	constructor(private readonly channel: IChannel, readonly remoteAuthority = 'ssh-remote+test') {
		super();
	}

	end(): Promise<void> {
		return Promise.resolve();
	}

	getChannel<T extends IChannel>(_channelName: string): T {
		return this.channel as T;
	}

	withChannel<T extends IChannel, R>(_channelName: string, callback: (channel: T) => Promise<R>): Promise<R> {
		return callback(this.channel as T);
	}

	registerChannel<T extends IServerChannel<RemoteAgentConnectionContext>>(_channelName: string, _channel: T): void { }

	getInitialConnectionTimeMs(): Promise<number> {
		return Promise.resolve(0);
	}

	updateGraceTime(_graceTime: number): void { }
}

class DeferredRemoteAgentService extends TestRemoteAgentService {
	readonly environmentReady = new DeferredPromise<IRemoteAgentEnvironment | null>();

	constructor(private readonly connection: IRemoteAgentConnection) {
		super();
	}

	override getConnection(): IRemoteAgentConnection {
		return this.connection;
	}

	override getRawEnvironment(): Promise<IRemoteAgentEnvironment | null> {
		return this.environmentReady.p;
	}
}

suite('EditorRemoteAgentHostServiceClient', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	function createService(protocolClient: Partial<AgentHostProtocolClient>, remoteAuthority?: string, channel?: IChannel): EditorRemoteAgentHostServiceClient {
		const remoteAgentService = remoteAuthority
			? new DeferredRemoteAgentService(disposables.add(new TestRemoteAgentConnection(channel ?? {
				call: <T>() => Promise.resolve(undefined as T),
				listen: () => Event.None,
			}, remoteAuthority)))
			: new TestRemoteAgentService();
		if (channel && remoteAgentService instanceof DeferredRemoteAgentService) {
			remoteAgentService.environmentReady.complete(null);
		}
		const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(
			[IRemoteAgentService, remoteAgentService],
			[IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: () => undefined })],
			[IRemoteAuthorityResolverService, upcastPartial<IRemoteAuthorityResolverService>({})],
			[IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(false), managedSandboxEnforced: constObservable(false) }],
			[ILogService, new NullLogService()],
			[IWorkbenchEnvironmentService, { isSessionsWindow: false, remoteAuthority }],
			[ILabelService, upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })],
			[IAgentHostFileSystemService, {
				_serviceBrand: undefined,
				registerAuthority: () => Disposable.None,
				ensureSyncedCustomizationProvider: () => { },
			}],
			[IWorkspaceContextService, new TestContextService()],
		)));
		instantiationService.stubInstance(AgentHostProtocolClient, {
			onDidClose: Event.None,
			onDidChangeConnectionState: Event.None,
			dispose: () => { },
			...protocolClient,
			...(channel ? {
				connect: async () => {
					await protocolClient.connect?.();
					await disposables.add(createTransport!()).connect();
				},
			} : {}),
		});
		instantiationService.set(IInstantiationService, instantiationService);
		const createInstanceSpy = sinon.spy(instantiationService, 'createInstance');
		const service = disposables.add(instantiationService.createInstance(EditorRemoteAgentHostServiceClient));
		const createTransport = createInstanceSpy.getCalls().find(call => call.args[0] === AgentHostProtocolClient)?.args[2] as (() => IClientTransport) | undefined;
		return service;
	}

	test('forwards only plugin management arguments and maps inventory resources to the remote window', async () => {
		const calls: { command: string; args: unknown }[] = [];
		const session = URI.parse('vendor-session:/opaque');
		const chat = URI.parse('vendor-chat:/opaque');
		const hostResource = URI.file('/plugins/sample');
		const remoteAuthority = 'wsl+test';
		const service = createService({
			connect: async () => { },
			resourceUris: createEditorRemoteAgentHostResourceUriMapper(remoteAuthority, agentHostAuthority(`vscode-remote://${remoteAuthority}`)),
		}, remoteAuthority, {
			call: async <T>(command: string, args: unknown) => {
				if (command === 'connect') {
					return { pluginManagement: true } as T;
				}
				calls.push({ command, args });
				return (command === 'listPluginInstallations'
					? [{ name: 'sample', marketplace: 'test', resource: hostResource.toJSON(), enabled: false }]
					: undefined) as T;
			},
			listen: () => Event.None,
		});
		const install = { source: 'sample@test' };
		const uninstall = { name: 'sample', marketplace: 'test' };
		await service.installPlugin!('copilotcli', install, session, chat);
		const inventory = await service.listPluginInstallations!('copilotcli', session, chat);
		await service.uninstallPlugin!('copilotcli', uninstall, session, chat);
		await service.setPluginEnabled!('copilotcli', 'sample@test', true, 'global', session, chat);
		await service.setPluginEnabled!('copilotcli', 'sample@test', null, 'repository', session, chat);
		await service.listPluginMarketplaces!('copilotcli', session, chat);
		await service.addPluginMarketplace!('copilotcli', session, 'owner/repo', chat);
		await service.browsePluginMarketplace!('copilotcli', session, 'test', chat);
		await service.removePluginMarketplace!('copilotcli', session, 'test', true, chat);
		await service.refreshPluginMarketplaces!('copilotcli', session, 'test', chat);

		assert.deepStrictEqual({ calls, inventory }, {
			calls: [
				{ command: 'installPlugin', args: ['copilotcli', install, session, chat] },
				{ command: 'listPluginInstallations', args: ['copilotcli', session, chat] },
				{ command: 'uninstallPlugin', args: ['copilotcli', uninstall, session, chat] },
				{ command: 'setPluginEnabled', args: ['copilotcli', 'sample@test', true, 'global', session, chat] },
				{ command: 'setPluginEnabled', args: ['copilotcli', 'sample@test', null, 'repository', session, chat] },
				{ command: 'listPluginMarketplaces', args: ['copilotcli', session, chat] },
				{ command: 'addPluginMarketplace', args: ['copilotcli', session, 'owner/repo', chat] },
				{ command: 'browsePluginMarketplace', args: ['copilotcli', session, 'test', chat] },
				{ command: 'removePluginMarketplace', args: ['copilotcli', session, 'test', true, chat] },
				{ command: 'refreshPluginMarketplaces', args: ['copilotcli', session, 'test', chat] },
			],
			inventory: [{ name: 'sample', marketplace: 'test', resource: URI.from({ scheme: 'vscode-remote', authority: remoteAuthority, path: hostResource.path }), enabled: false }],
		});
	});

	test('waits for the data connection and propagates remote plugin policy failures', async () => {
		const connected = new DeferredPromise<void>();
		const calls: string[] = [];
		const service = createService({ connect: () => connected.p }, 'ssh-remote+test', {
			call: async <T>(command: string): Promise<T> => {
				if (command === 'connect') {
					return { pluginManagement: true } as T;
				}
				calls.push(command);
				throw new Error('Disabled by runtime policy');
			},
			listen: () => Event.None,
		});
		service.startAgentHost();
		const install = service.installPlugin!('copilotcli', { source: 'sample@test' });
		await Promise.resolve();
		const beforeConnected = [...calls];
		await connected.complete();
		await assert.rejects(install, /Disabled by runtime policy/);
		assert.deepStrictEqual({ beforeConnected, calls }, { beforeConnected: [], calls: ['installPlugin'] });
	});

	test('keeps older or alternate hosts without the IPC capability read-only', async () => {
		const calls: string[] = [];
		const service = createService({ connect: async () => { } }, 'ssh-remote+test', {
			call: async <T>(command: string): Promise<T> => {
				calls.push(command);
				return undefined as T;
			},
			listen: () => Event.None,
		});
		await assert.rejects(() => service.installPlugin!('copilotcli', { source: 'sample@test' }), /does not support plugin management/);
		assert.deepStrictEqual({
			calls,
			methods: [service.installPlugin, service.listPluginInstallations, service.uninstallPlugin, service.setPluginEnabled,
			service.listPluginMarketplaces, service.addPluginMarketplace, service.browsePluginMarketplace, service.removePluginMarketplace, service.refreshPluginMarketplaces],
		}, { calls: ['connect'], methods: Array(9).fill(undefined) });
	});

	function createTransportFactory(channel: IChannel, resolveAuthority: IRemoteAuthorityResolverService['resolveAuthority'], isSessionsWindow = false, logService = new NullLogService(), certificates?: { useHostProxy: boolean; systemCertificates: boolean; authority?: string }, onOptions?: (options: IAgentHostProtocolClientOptions) => void, remoteAuthority = 'codespaces+test', getPreference: IRemoteAgentHostLocationPreferenceService['getPreference'] = () => undefined): () => IClientTransport {
		const remoteAgentService = new DeferredRemoteAgentService(disposables.add(new TestRemoteAgentConnection(channel, certificates ? certificates.authority ?? 'wsl+test' : remoteAuthority)));
		remoteAgentService.environmentReady.complete(upcastPartial<IRemoteAgentEnvironment>({ useHostProxy: certificates?.useHostProxy ?? false }));
		const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(
			[IRemoteAgentService, remoteAgentService],
			[IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference })],
			[IConfigurationService, new TestConfigurationService({ 'http.systemCertificates': certificates?.systemCertificates ?? false })],
			[IRequestService, upcastPartial<IRequestService>({
				loadCertificates: async () => {
					assert.ok(certificates?.useHostProxy && certificates.systemCertificates);
					return ['LOCAL CA'];
				}
			})],
			[IRemoteAuthorityResolverService, upcastPartial<IRemoteAuthorityResolverService>({ resolveAuthority })],
			[IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(false), managedSandboxEnforced: constObservable(false) }],
			[ILogService, logService],
			[IWorkbenchEnvironmentService, { isSessionsWindow, debugExtensionHost: { env: { GITHUB_TOKEN: 'debug-token', DEBUG_ENV: 'debug-value' } } }],
			[ILabelService, upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })],
			[IAgentHostFileSystemService, {
				_serviceBrand: undefined,
				registerAuthority: () => Disposable.None,
				ensureSyncedCustomizationProvider: () => { },
			}],
			[IWorkspaceContextService, new TestContextService()],
		)));
		instantiationService.stubInstance(AgentHostProtocolClient, {
			onDidClose: Event.None,
			onDidChangeConnectionState: Event.None,
			dispose: () => { },
		});
		instantiationService.set(IInstantiationService, instantiationService);
		const createInstanceSpy = sinon.spy(instantiationService, 'createInstance');
		disposables.add(instantiationService.createInstance(EditorRemoteAgentHostServiceClient));
		const protocolClientCall = createInstanceSpy.getCalls().find(call => call.args[0] === AgentHostProtocolClient);
		onOptions?.(protocolClientCall?.args[3] as IAgentHostProtocolClientOptions);
		return protocolClientCall?.args[2] as () => IClientTransport;
	}

	for (const [remoteAuthority, expectedKey, forwarding] of [
		['ssh-remote+myhost', 'ssh:myhost', undefined],
		[`ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: 'MyHost' })))}`, 'ssh:MyHost', undefined],
		[`ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: 'myhost', user: 'me', port: 2222 })))}`, 'me@myhost:2222', undefined],
		['ssh-remote+me@myhost:2222', 'me@myhost:2222', undefined],
		['ssh-remote+myhost:2222', undefined, undefined],
		['tunnel+my-tunnel', undefined, undefined],
		['wsl+test', undefined, undefined],
		['dev-container+test', undefined, { clientForwarding: true }],
		['attached-container+test', undefined, { clientForwarding: true }],
	] as const) {
		test(`reads the stored location on each connection for ${remoteAuthority}, even if environment resolution fails`, async () => {
			const calls: unknown[] = [];
			const keys: string[] = [];
			let preference: RemoteAgentHostLocationPreference | undefined = 'editor';
			const channel: IChannel = {
				call: async <T>(_command: string, arg?: unknown) => { calls.push(arg); return undefined as T; },
				listen: () => Event.None,
			};
			const createTransport = createTransportFactory(channel, async () => { throw new Error('Resolver unavailable'); }, false, new NullLogService(), undefined, undefined, remoteAuthority, key => {
				keys.push(key);
				return preference;
			});
			await disposables.add(createTransport()).connect();
			preference = 'dedicated';
			await disposables.add(createTransport()).connect();
			preference = undefined;
			await disposables.add(createTransport()).connect();
			assert.deepStrictEqual({ keys, calls }, {
				keys: expectedKey ? [expectedKey, expectedKey, expectedKey] : [],
				calls: expectedKey ? [{ preferredAgentLocation: 'editor' }, { preferredAgentLocation: 'dedicated' }, undefined] : [forwarding, forwarding, forwarding],
			});
		});
	}

	test('forwards the location preference alongside the resolver environment', async () => {
		const calls: unknown[] = [];
		const channel: IChannel = {
			call: async <T>(_command: string, arg?: unknown) => { calls.push(arg); return undefined as T; },
			listen: () => Event.None,
		};
		const createTransport = createTransportFactory(channel, async () => upcastPartial<ResolverResult>({ options: { extensionHostEnv: { REMOTE: 'value' } } }), false, new NullLogService(), undefined, undefined, 'ssh-remote+myhost', () => 'editor');
		await disposables.add(createTransport()).connect();
		assert.deepStrictEqual(calls, [{ preferredAgentLocation: 'editor', env: { REMOTE: 'value' }, debugEnv: { GITHUB_TOKEN: 'debug-token', DEBUG_ENV: 'debug-value' } }]);
	});

	for (const useHostProxy of [true, false]) {
		for (const systemCertificates of [true, false]) {
			test(`forwards certificates only for local-network remotes (useHostProxy=${useHostProxy}, systemCertificates=${systemCertificates})`, async () => {
				const calls: unknown[] = [];
				const channel: IChannel = {
					call: async <T>(_command: string, arg?: unknown) => {
						calls.push(arg);
						return undefined as T;
					},
					listen: () => Event.None,
				};
				let provider: IAgentHostProtocolClientOptions['clientCertificates'];
				const createTransport = createTransportFactory(channel, async () => upcastPartial<ResolverResult>({}), false, new NullLogService(), { useHostProxy, systemCertificates }, options => provider = options.clientCertificates);
				await disposables.add(createTransport()).connect();
				assert.deepStrictEqual({ calls, enabled: provider?.isEnabled(), certificates: provider?.isEnabled() ? await provider.loadCertificates() : undefined }, {
					calls: [{ env: {}, debugEnv: { GITHUB_TOKEN: 'debug-token', DEBUG_ENV: 'debug-value' } }],
					enabled: useHostProxy && systemCertificates,
					certificates: useHostProxy && systemCertificates ? ['LOCAL CA'] : undefined,
				});
			});
		}
	}

	for (const authority of ['wsl+test', 'dev-container+test', 'attached-container+test', 'ssh-remote+test', 'tunnel+test', 'codespaces+test']) {
		test(`limits the client certificate API to WSL and local container authorities (${authority})`, async () => {
			const channel: IChannel = { call: async <T>() => undefined as T, listen: () => Event.None };
			let provider: IAgentHostProtocolClientOptions['clientCertificates'];
			const createTransport = createTransportFactory(channel, async () => upcastPartial<ResolverResult>({}), false, new NullLogService(), {
				authority, useHostProxy: true, systemCertificates: true,
			}, options => provider = options.clientCertificates);
			await disposables.add(createTransport()).connect();
			assert.deepStrictEqual(provider?.isEnabled() ? await provider.loadCertificates() : undefined, ['wsl+test', 'dev-container+test', 'attached-container+test'].includes(authority) ? ['LOCAL CA'] : undefined);
		});
	}

	for (const isSessionsWindow of [false, true]) {
		test(`forwards the resolver environment on each connection in the ${isSessionsWindow ? 'Agents' : 'editor'} window`, async () => {
			const calls: { command: string; arg: unknown }[] = [];
			const channel: IChannel = {
				call: <T>(command: string, arg?: unknown) => {
					calls.push({ command, arg });
					return Promise.resolve(undefined as T);
				},
				listen: () => Event.None,
			};
			const remoteAuthority = 'codespaces+test';
			const resolvedAuthorities: string[] = [];
			let token = 'codespace-token';
			const createTransport = createTransportFactory(channel, async authority => {
				resolvedAuthorities.push(authority);
				return upcastPartial<ResolverResult>({ options: { extensionHostEnv: { GITHUB_TOKEN: token, GH_TOKEN: null, EMPTY: '' } } });
			}, isSessionsWindow);

			await disposables.add(createTransport()).connect();
			token = 'refreshed-codespace-token';
			await disposables.add(createTransport()).connect();

			assert.deepStrictEqual({ resolvedAuthorities, calls }, {
				resolvedAuthorities: [remoteAuthority, remoteAuthority],
				calls: ['codespace-token', 'refreshed-codespace-token'].map(token => ({
					command: 'connect',
					arg: {
						env: { GITHUB_TOKEN: token, GH_TOKEN: null, EMPTY: '' },
						debugEnv: { GITHUB_TOKEN: 'debug-token', DEBUG_ENV: 'debug-value' },
					},
				})),
			});
		});
	}

	test('keeps resolver failures on the buffered IPC connection and refreshes the next connection', async () => {
		const ipcRequested = new DeferredPromise<void>();
		const ipcReady = new DeferredPromise<void>();
		const calls: { command: string; arg: unknown }[] = [];
		const channel: IChannel = {
			call: <T>(command: string, arg?: unknown) => {
				calls.push({ command, arg });
				void ipcRequested.complete();
				return ipcReady.p as Promise<T>;
			},
			listen: () => Event.None,
		};
		const logService = new NullLogService();
		const warn = sinon.spy(logService, 'warn');
		let resolverAvailable = false;
		const createTransport = createTransportFactory(channel, async () => {
			if (!resolverAvailable) {
				throw new RemoteAuthorityResolverError('sensitive resolver details', RemoteAuthorityResolverErrorCode.TemporarilyNotAvailable);
			}
			return upcastPartial<ResolverResult>({ options: { extensionHostEnv: { GITHUB_TOKEN: 'refreshed-token' } } });
		}, false, logService);
		const connecting = disposables.add(createTransport()).connect();
		const duringOutage = await Promise.race([
			ipcRequested.p.then(() => 'buffered'),
			connecting.then(() => 'connected', () => 'rejected'),
		]);
		await ipcReady.complete();
		await assert.doesNotReject(connecting);
		resolverAvailable = true;
		await disposables.add(createTransport()).connect();

		assert.deepStrictEqual({ duringOutage, calls, warnings: warn.args }, {
			duringOutage: 'buffered',
			calls: [
				{ command: 'connect', arg: undefined },
				{
					command: 'connect',
					arg: {
						env: { GITHUB_TOKEN: 'refreshed-token' },
						debugEnv: { GITHUB_TOKEN: 'debug-token', DEBUG_ENV: 'debug-value' },
					},
				},
			],
			warnings: [['[AgentHost:remote] Unable to resolve the remote environment; connecting without environment overrides.']],
		});
	});

	test('waits for enablement and restores management after a failed initial connection', async () => {
		const managementCalls: string[] = [];
		const channel: IChannel = {
			call: async <T>(command: string) => {
				if (command === 'connect') {
					return { pluginManagement: true } as T;
				}
				managementCalls.push(command);
				return undefined as T;
			},
			listen: () => Event.None,
		};
		const remoteAgentService = new DeferredRemoteAgentService(disposables.add(new TestRemoteAgentConnection(channel)));
		let connectCalls = 0;
		const tcpTargets: Array<{ host: string; port: number }> = [];
		const tcpConnection = upcastPartial<IAgentHostTcpConnection>({});
		const onDidChangeConnectionState = disposables.add(new Emitter<AgentHostClientState>());
		const connectionAvailable = observableValue('connectionAvailable', false);
		const protocolClient = {
			connectionAvailable,
			clientId: 'test-client',
			clientConnectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			connect: async () => {
				connectCalls++;
				throw new Error('Initial connection failed');
			},
			openTcpConnection: async (target: { host: string; port: number }) => {
				tcpTargets.push(target);
				return tcpConnection;
			},
			onDidClose: Event.None,
			onDidChangeConnectionState: onDidChangeConnectionState.event,
			onDidNotification: Event.None,
			onDidAction: Event.None,
			onMcpNotification: Event.None,
			initializeResult: constObservable({
				protocolVersion: '1.0.0',
				serverSeq: 0,
				snapshots: [],
				environment: { pathStyle: PathStyle.Windows },
			}),
			rootState: {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onDidError: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			},
			dispose: () => { },
		};
		const registeredAuthorities: string[] = [];
		const registeredFormatters: ResourceLabelFormatter[] = [];
		const agentHostEnabled = observableValue('agentHostEnabled', false);
		const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(
			[IRemoteAgentService, remoteAgentService],
			[IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: () => undefined })],
			[IRemoteAuthorityResolverService, upcastPartial<IRemoteAuthorityResolverService>({})],
			[IAgentHostEnablementService, { _serviceBrand: undefined, enabled: agentHostEnabled, managedSandboxEnforced: constObservable(false) }],
			[ILogService, new NullLogService()],
			[IWorkbenchEnvironmentService, { isSessionsWindow: false }],
			[ILabelService, upcastPartial<ILabelService>({
				registerFormatter: formatter => {
					if (hasKey(formatter, { scheme: true })) {
						registeredFormatters.push(formatter);
					}
					return Disposable.None;
				},
			})],
			[IAgentHostFileSystemService, {
				_serviceBrand: undefined,
				registerAuthority: (authority: string) => {
					registeredAuthorities.push(authority);
					return Disposable.None;
				},
				ensureSyncedCustomizationProvider: () => { },
			}],
			[IWorkspaceContextService, new TestContextService(new Workspace('dev-container-ws', [toWorkspaceFolder(URI.parse('vscode-remote://ssh-remote+test/x'))]))],
		)));
		instantiationService.stubInstance(AgentHostProtocolClient, protocolClient);
		instantiationService.set(IInstantiationService, instantiationService);
		const createInstanceSpy = sinon.spy(instantiationService, 'createInstance');

		const service = disposables.add(instantiationService.createInstance(EditorRemoteAgentHostServiceClient));
		const availability: boolean[] = [];
		disposables.add(autorun(reader => {
			const available = service.connectionAvailable?.read(reader);
			if (available !== undefined) {
				availability.push(available);
			}
		}));
		const started = Event.toPromise(service.onAgentHostStart);
		agentHostEnabled.set(true, undefined);
		const beforeReady = connectCalls;

		remoteAgentService.environmentReady.complete(upcastPartial<IRemoteAgentEnvironment>({}));
		while (connectCalls === 0) {
			await Promise.resolve();
		}
		await assert.rejects(() => service.installPlugin!('copilotcli', { source: 'sample@test' }), /Initial connection failed/);
		const protocolClientCall = createInstanceSpy.getCalls().find(call => call.args[0] === AgentHostProtocolClient);
		const createTransport = protocolClientCall?.args[2] as () => IClientTransport;
		const transport = disposables.add(createTransport());
		await transport.connect();
		onDidChangeConnectionState.fire(AgentHostClientState.Connected);
		connectionAvailable.set(true, undefined);
		await started;
		await service.installPlugin!('copilotcli', { source: 'sample@test' });
		connectionAvailable.set(false, undefined);
		connectionAvailable.set(true, undefined);

		const openedTcpConnection = await service.openTcpConnection({ host: 'canvas.test', port: 4321 });
		assert.deepStrictEqual({
			managementCalls,
			availability,
			beforeReady,
			afterReady: connectCalls,
			connectionKind: service.clientConnectionKind,
			transportConnectionKind: transport.clientConnectionKind,
			clientInfo: protocolClientCall?.args[3]?.clientInfo,
			registeredAuthorities,
			registeredFormatters: registeredFormatters.map(formatter => formatter.formatting),
			toHost: protocolClientCall?.args[3]?.resourceUris?.toAgentHost(URI.parse('vscode-remote://ssh-remote+test/x')).toString(),
			toClient: protocolClientCall?.args[3]?.resourceUris?.fromAgentHost(URI.file('/x')).toString(),
			trustCandidates: protocolClientCall?.args[3]?.workspaceTrustCandidates?.getUris().map((uri: URI) => uri.toString()),
			tcpTargets,
			openedTcpConnection: openedTcpConnection === tcpConnection,
		}, {
			managementCalls: ['installPlugin'],
			availability: [false, true, false, true],
			beforeReady: 0,
			afterReady: 1,
			connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			transportConnectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			clientInfo: editorWindowAgentHostClientInfo,
			registeredAuthorities: [agentHostAuthority('vscode-remote://ssh-remote+test')],
			registeredFormatters: [{
				label: '${path}',
				separator: '\\',
				normalizeDriveLetter: true,
			}],
			toHost: 'file:///x',
			toClient: URI.parse('vscode-remote://ssh-remote+test/x').toString(),
			trustCandidates: ['vscode-remote://ssh-remote%2Btest/x'],
			tcpTargets: [{ host: 'canvas.test', port: 4321 }],
			openedTcpConnection: true,
		});
	});

	test('forwards debug-log collection progress tokens and cancellation to the remote bridge', async () => {
		const remoteAgentService = new DeferredRemoteAgentService(disposables.add(new TestRemoteAgentConnection({
			call: <T>() => Promise.resolve(undefined as T),
			listen: () => Event.None,
		})));
		const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(
			[IRemoteAgentService, remoteAgentService],
			[IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: () => undefined })],
			[IRemoteAuthorityResolverService, upcastPartial<IRemoteAuthorityResolverService>({})],
			[IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(false), managedSandboxEnforced: constObservable(false) }],
			[ILogService, new NullLogService()],
			[IWorkbenchEnvironmentService, { isSessionsWindow: false }],
			[ILabelService, upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })],
			[IAgentHostFileSystemService, {
				_serviceBrand: undefined,
				registerAuthority: () => Disposable.None,
				ensureSyncedCustomizationProvider: () => { },
			}],
			[IWorkspaceContextService, new TestContextService()],
		)));
		const artifact: IAgentHostDebugLogsArtifact = {
			kind: 'archive', resource: URI.parse('vscode-agent-host://remote/tmp/logs.zip'),
			providerLogsIncluded: true, size: 10, uncompressedSize: 20, entries: [{ path: 'events.jsonl', size: 20 }],
		};
		const calls: { session?: string; chat?: string; progressToken: string | undefined }[] = [];
		instantiationService.stubInstance(AgentHostProtocolClient, {
			onDidClose: Event.None,
			onDidChangeConnectionState: Event.None,
			collectDebugLogs: async (session, _kind, chat, progressToken) => {
				calls.push({ session: session?.toString(), chat: chat?.toString(), progressToken });
				return artifact;
			},
			cancelDebugLogs: async progressToken => { calls.push({ progressToken }); },
			dispose: () => { },
		});
		instantiationService.set(IInstantiationService, instantiationService);
		const service = disposables.add(instantiationService.createInstance(EditorRemoteAgentHostServiceClient));
		const session = URI.parse('custom-session://host/session');
		const chat = URI.parse('custom-chat://host/chat');
		const result = await service.collectDebugLogs(session, 'archive', chat, 'export-progress');
		await service.cancelDebugLogs('export-progress');
		assert.deepStrictEqual({ calls, result }, {
			calls: [{ session: session.toString(), chat: chat.toString(), progressToken: 'export-progress' }, { progressToken: 'export-progress' }],
			result: artifact,
		});
	});

	test('forwards shell authentication answers to the remote protocol client', async () => {
		const remoteAgentService = new DeferredRemoteAgentService(disposables.add(new TestRemoteAgentConnection({
			call: <T>() => Promise.resolve(undefined as T),
			listen: () => Event.None,
		})));
		const instantiationService = disposables.add(new TestInstantiationService(new ServiceCollection(
			[IRemoteAgentService, remoteAgentService],
			[IRemoteAgentHostLocationPreferenceService, upcastPartial<IRemoteAgentHostLocationPreferenceService>({ getPreference: () => undefined })],
			[IRemoteAuthorityResolverService, upcastPartial<IRemoteAuthorityResolverService>({})],
			[IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(false), managedSandboxEnforced: constObservable(false) }],
			[ILogService, new NullLogService()],
			[IWorkbenchEnvironmentService, { isSessionsWindow: false }],
			[ILabelService, upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })],
			[IAgentHostFileSystemService, {
				_serviceBrand: undefined,
				registerAuthority: () => Disposable.None,
				ensureSyncedCustomizationProvider: () => { },
			}],
			[IWorkspaceContextService, new TestContextService()],
		)));
		const calls: { chat: string; requestId: string; answer: string | undefined }[] = [];
		instantiationService.stubInstance(AgentHostProtocolClient, {
			onDidClose: Event.None,
			onDidChangeConnectionState: Event.None,
			answerShellAuthentication: async (chat, requestId, answer) => {
				calls.push({ chat: chat.toString(), requestId, answer });
				return true;
			},
			dispose: () => { },
		});
		instantiationService.set(IInstantiationService, instantiationService);
		const service = disposables.add(instantiationService.createInstance(EditorRemoteAgentHostServiceClient));
		const chat = URI.parse('custom-chat://host/chat');
		const delivered = await service.answerShellAuthentication(chat, 'shell-auth', 'remote-answer');
		assert.deepStrictEqual({ calls, delivered }, {
			calls: [{ chat: chat.toString(), requestId: 'shell-auth', answer: 'remote-answer' }],
			delivered: true,
		});
	});

	suite('worktree cleanup delegation', () => {
		const session = URI.parse('custom-session://host/session');
		const repository = URI.file('/repo');
		const worktree = URI.file('/repo.worktrees/Task');
		const root = URI.parse('vscode-remote://ssh-remote+test/repo.worktrees/Task');
		const branch = 'agents/task';

		test('forwards all worktree operations, options, cancellation and results through the concrete bridge', async () => {
			const cancellation = disposables.add(new CancellationTokenSource());
			const measure = sinon.stub<Parameters<AgentHostProtocolClient['measureWorktreeDiskUsage']>>().resolves(1234);
			const prepare = sinon.stub<Parameters<AgentHostProtocolClient['prepareSessionWorktreeCleanup']>>().resolves();
			const status: IAgentHostWorktreeCleanupStatus = { state: 'pending' };
			const cleanup = sinon.stub<Parameters<AgentHostProtocolClient['sessionWorktreeCleanup']>>().resolves(status);
			const inventory: IAgentHostManagedWorktree[] = [{ repository: repository.toString(), worktree: worktree.toString(), branch, cleanupStatus: status }];
			const list = sinon.stub<Parameters<AgentHostProtocolClient['listManagedWorktrees']>>().resolves(inventory);
			const cleanupManaged = sinon.stub<Parameters<AgentHostProtocolClient['cleanupManagedWorktree']>>().resolves();
			const service: IAgentHostService = createService({
				measureWorktreeDiskUsage: measure,
				prepareSessionWorktreeCleanup: prepare,
				sessionWorktreeCleanup: cleanup,
				listManagedWorktrees: list,
				cleanupManagedWorktree: cleanupManaged,
			}, 'ssh-remote+test');

			const measured = await service.measureWorktreeDiskUsage!(root, cancellation.token, session);
			await service.prepareSessionWorktreeCleanup!(session);
			const cleanupStatus = await service.sessionWorktreeCleanup!(session, false);
			await service.sessionWorktreeCleanup!(session, true, true);
			const managed = await service.listManagedWorktrees!([repository]);
			await service.cleanupManagedWorktree!(repository, worktree, branch);
			await service.cleanupManagedWorktree!(repository, worktree, branch, true);
			cancellation.cancel();
			assert.deepStrictEqual({
				measure: measure.args,
				cancelled: measure.firstCall.args[1].isCancellationRequested,
				prepare: prepare.args,
				cleanup: cleanup.args,
				list: list.args,
				cleanupManaged: cleanupManaged.args,
				measured, cleanupStatus, managed,
			}, {
				measure: [[root, cancellation.token, session]],
				cancelled: true,
				prepare: [[session]],
				cleanup: [[session, false, undefined], [session, true, true]],
				list: [[[repository]]],
				cleanupManaged: [[repository, worktree, branch, undefined], [repository, worktree, branch, true]],
				measured: 1234, cleanupStatus: status, managed: inventory,
			});
		});

		for (const connected of [false, true]) {
			test(`rejects worktree operations ${connected ? 'when the protocol client fails' : 'without a remote connection'}`, async () => {
				const fail = async () => { throw new Error('Remote cleanup unavailable'); };
				const service: IAgentHostService = createService({
					measureWorktreeDiskUsage: fail,
					prepareSessionWorktreeCleanup: fail,
					sessionWorktreeCleanup: fail,
					listManagedWorktrees: fail,
					cleanupManagedWorktree: fail,
				}, connected ? 'ssh-remote+test' : undefined);
				const cancellation = disposables.add(new CancellationTokenSource());
				const operations = [
					() => service.measureWorktreeDiskUsage!(root, cancellation.token),
					() => service.prepareSessionWorktreeCleanup!(session),
					() => service.sessionWorktreeCleanup!(session, true),
					() => service.listManagedWorktrees!([repository]),
					() => service.cleanupManagedWorktree!(repository, worktree, branch),
				];
				for (const operation of operations) {
					await assert.rejects(async () => operation(), connected ? /Remote cleanup unavailable/ : /no remote connection is available/);
				}
			});
		}
	});

	suite('sandbox certificate delegation', () => {
		const operations = [
			['installSandboxCertificate', 'sandboxCertificateInstallationSupported'],
			['rotateSandboxCertificate', 'sandboxCertificateRotationSupported'],
			['removeSandboxCertificate', 'sandboxCertificateRemovalSupported'],
			['refreshSandboxCertificate', 'sandboxCertificateRefreshSupported'],
		] as const;
		const chat = 'conversation://tenant/a%2Fb?revision%3D2#entry';
		const scopeId = 'remote-runtime-scope';

		for (const remoteAuthority of ['ssh-remote+test', 'wsl+test', 'dev-container+test']) {
			test(`forwards independent live capabilities and exact certificate targets in ${remoteAuthority}`, async () => {
				const installation = observableValue('installation', false);
				const rotation = observableValue('rotation', false);
				const removal = observableValue('removal', false);
				const refresh = observableValue('refresh', false);
				const calls: { operation: string; chat: string; scopeId: string }[] = [];
				const service = createService({
					sandboxCertificateInstallationSupported: installation,
					sandboxCertificateRotationSupported: rotation,
					sandboxCertificateRemovalSupported: removal,
					sandboxCertificateRefreshSupported: refresh,
					installSandboxCertificate: async (chat, scopeId) => { calls.push({ operation: 'install', chat, scopeId }); },
					rotateSandboxCertificate: async (chat, scopeId) => { calls.push({ operation: 'rotate', chat, scopeId }); },
					removeSandboxCertificate: async (chat, scopeId) => { calls.push({ operation: 'remove', chat, scopeId }); },
					refreshSandboxCertificate: async (chat, scopeId) => { calls.push({ operation: 'refresh', chat, scopeId }); },
				}, remoteAuthority);
				const capabilities: boolean[][] = [];
				disposables.add(autorun(reader => {
					capabilities.push(operations.map(([, capability]) => service[capability].read(reader)));
				}));

				installation.set(true, undefined);
				await service.installSandboxCertificate(chat, scopeId);
				installation.set(false, undefined);
				rotation.set(true, undefined);
				await service.rotateSandboxCertificate(chat, scopeId);
				rotation.set(false, undefined);
				removal.set(true, undefined);
				await service.removeSandboxCertificate(chat, scopeId);
				removal.set(false, undefined);
				refresh.set(true, undefined);
				await service.refreshSandboxCertificate(chat, scopeId);
				refresh.set(false, undefined);

				assert.deepStrictEqual({ capabilities, calls }, {
					capabilities: [
						[false, false, false, false],
						[true, false, false, false],
						[false, false, false, false],
						[false, true, false, false],
						[false, false, false, false],
						[false, false, true, false],
						[false, false, false, false],
						[false, false, false, true],
						[false, false, false, false],
					],
					calls: ['install', 'rotate', 'remove', 'refresh'].map(operation => ({ operation, chat, scopeId })),
				});
			});
		}

		test('propagates certificate operation failures from the remote protocol client', async () => {
			const error = new Error('Remote certificate operation is unavailable');
			const fail = async () => { throw error; };
			const service = createService({
				sandboxCertificateInstallationSupported: observableValue('installation', false),
				sandboxCertificateRotationSupported: observableValue('rotation', false),
				sandboxCertificateRemovalSupported: observableValue('removal', false),
				sandboxCertificateRefreshSupported: observableValue('refresh', false),
				installSandboxCertificate: fail,
				rotateSandboxCertificate: fail,
				removeSandboxCertificate: fail,
				refreshSandboxCertificate: fail,
			}, 'ssh-remote+test');

			for (const [method, capability] of operations) {
				assert.strictEqual(service[capability].get(), false);
				await assert.rejects(async () => service[method](chat, scopeId), actual => actual === error);
			}
		});

		test('reports unsupported capabilities and rejects operations without a remote connection', async () => {
			const service = createService({});
			for (const [method, capability] of operations) {
				assert.strictEqual(service[capability].get(), false);
				await assert.rejects(async () => service[method](chat, scopeId), /no remote connection is available/);
			}
		});
	});
});
