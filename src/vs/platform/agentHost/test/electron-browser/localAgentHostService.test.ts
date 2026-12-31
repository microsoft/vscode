/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { constObservable, autorun, observableValue, waitForState } from '../../../../base/common/observable.js';
import { IAgentHostEnablementService } from '../../common/agentHostEnablementService.js';
import { URI } from '../../../../base/common/uri.js';
import { ChannelClient, ChannelServer, IChannel, IChannelClient, IChannelServer, IServerChannel, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import type { IpcRenderer } from '../../../../base/parts/sandbox/electron-browser/electronTypes.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../environment/common/environment.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { INotificationService } from '../../../notification/common/notification.js';
import { TestNotificationService } from '../../../notification/test/common/testNotificationService.js';
import { ITelemetryData } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService, Workspace, WorkspaceFolder } from '../../../workspace/common/workspace.js';
import { AgentHostClientState, AgentHostProtocolClient } from '../../browser/agentHostProtocolClient.js';
import { type IAgentCreateSessionConfig, IMcpNotification, isFatalAgentHostStartError, toFatalAgentHostStartError } from '../../common/agent.js';
import { AGENT_HOST_CLIENT_PROXY_CHANNEL } from '../../common/agentHostClientProxyChannel.js';
import { AGENT_HOST_CLIENT_COMMANDS_CHANNEL } from '../../common/agentHostClientCommandsChannel.js';
import { AGENT_HOST_CLIENT_BYOK_LM_CHANNEL, AgentHostClientByokLmChannel } from '../../common/agentHostClientByokLmChannel.js';
import { AgentHostClientType, editorWindowAgentHostClientInfo } from '../../common/agentHostClientInfo.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';
import { AgentHostStartupTelemetry } from '../../common/agentHostStartupTelemetry.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import { AgentHostGetMissionControlEnvironmentIdIpcChannel, AgentHostOTelEnabledSettingId, AgentHostOTelOtlpEndpointSettingId, AgentHostOTelPolicyState, AgentHostWithdrawMissionControlIpcChannel, IAgentCreateChatRequestOptions, IAgentHostDevTunnelRequest, IAgentHostManagementService, IAgentHostOTelPolicyReadiness, IAgentHostOTelSettings } from '../../common/agentService.js';
import { ActionEnvelope, ActionType, INotification, NotificationType } from '../../common/state/sessionActions.js';
import type { OtlpExportLogsParams } from '../../common/state/protocol/channels-otlp/notifications.js';
import { ProtocolError } from '../../common/state/sessionProtocol.js';
import { customizationId, CustomizationType, MessageAttachmentKind, MessageKind, ROOT_STATE_URI } from '../../common/state/sessionState.js';
import { LocalAgentHostManagementConnection, LocalAgentHostServiceClient, registerAgentHostClientChannels } from '../../electron-browser/localAgentHostService.js';
import { getConnectionDiagnosticError } from '../../common/connectionDiagnostics.js';
import { getConnectionTelemetryError } from '../../common/connectionTelemetry.js';
import { AgentHostPluginManagementCapability, AgentHostCatalogManagementCapability } from '../../common/meta/agentHostCustomizationManagementMeta.js';
import { AgentHostNativeImplementationMetaKey, AgentHostSessionUrisCapabilityMetaKey } from '../../common/meta/agentHostSessionUrisMeta.js';
import type { IAgentHostCatalogManagementService } from '../../common/agentHostCatalogManagement.js';
import { McpServerType } from '../../../mcp/common/mcpPlatformTypes.js';
import type { IAgentHostCustomizationManagementService } from '../../common/agentHostCustomizationManagement.js';

class CapturingNotificationService extends TestNotificationService {
	readonly errors: (string | Error)[] = [];

	override error(error: string | Error) {
		this.errors.push(error);
		return super.error(error);
	}
}

class TestTelemetryService extends NullTelemetryServiceShape {
	readonly events: { eventName: string; data: ITelemetryData | undefined }[] = [];

	override publicLog2(eventName?: string, data?: ITelemetryData): void {
		if (eventName) {
			this.events.push({ eventName, data });
		}
	}
}

suite('LocalAgentHostServiceClient events', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const action: ActionEnvelope = {
		channel: ROOT_STATE_URI,
		action: { type: ActionType.RootConfigChanged, config: {} },
		serverSeq: 1,
		origin: undefined,
	};
	const notification: INotification = { type: NotificationType.SessionRemoved, channel: ROOT_STATE_URI, session: 'copilotcli:/test' };
	const mcpNotification: IMcpNotification = { channel: 'mcp:/test', method: 'notifications/tools/list_changed' };
	const otlpLogs: OtlpExportLogsParams = { channel: 'other-logs://server/debug', payload: {} };
	const expected = [action, notification, mcpNotification, otlpLogs];

	function createService(
		configurationService = new TestConfigurationService(),
		readiness: IAgentHostOTelPolicyReadiness = { isReady: () => true, onDidChange: Event.None },
		sendOTelPolicy?: (policy: IAgentHostOTelSettings, ready: boolean) => void,
		protocolOverrides?: Partial<AgentHostProtocolClient>,
		workspace = new Workspace('test', [], false, null, () => false),
		enabled = constObservable(true),
	) {
		const onDidAction = disposables.add(new Emitter<ActionEnvelope>());
		const onDidNotification = disposables.add(new Emitter<INotification>());
		const onMcpNotification = disposables.add(new Emitter<IMcpNotification>());
		const onDidReceiveOtlpLogs = disposables.add(new Emitter<OtlpExportLogsParams>());
		const onDidChangeConnectionState = disposables.add(new Emitter<AgentHostClientState>());
		const connectionAvailable = observableValue('test connection availability', false);
		const createdChats: { session: URI; chat: URI; options?: IAgentCreateChatRequestOptions }[] = [];
		const prepareSessionWorktreeCleanup = sinon.stub<[URI], Promise<void>>().resolves();
		let connectCount = 0;
		let connectionState = AgentHostClientState.Connecting;
		const fire = () => {
			onDidAction.fire(action);
			onDidNotification.fire(notification);
			onMcpNotification.fire(mcpNotification);
			onDidReceiveOtlpLogs.fire(otlpLogs);
		};
		const protocolClient = {
			get connectionState() { return connectionState; },
			connect: async () => { connectCount++; fire(); },
			onDidAction: onDidAction.event,
			onDidNotification: onDidNotification.event,
			onMcpNotification: onMcpNotification.event,
			onDidReceiveOtlpLogs: onDidReceiveOtlpLogs.event,
			onDidChangeConnectionState: onDidChangeConnectionState.event,
			onDidFatalClose: Event.None,
			connectionAvailable,
			artifactIntegrationTransport: {
				onDidUpdate: Event.None, onDidReset: Event.None, available: connectionAvailable,
				request: async () => { throw new Error('Artifact requests are not used by this test.'); },
			},
			registerMcpAuthenticationHandler: () => Disposable.None,
			registerRecentFoldersProvider: () => Disposable.None,
			createChat: async (session: URI, chat: URI, options?: IAgentCreateChatRequestOptions) => {
				createdChats.push({ session, chat, options });
			},
			prepareSessionWorktreeCleanup,
			trackSessionCreate: () => { },
			dispose: () => { },
			...protocolOverrides,
		};
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IAgentHostEnablementService, { enabled });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IEnvironmentService, { logsHome: URI.file('/logs') } as Partial<IEnvironmentService>);
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(IWorkspaceContextService, {
			getWorkspace: () => workspace,
			getWorkspaceFolder: (directory: URI) => workspace.getFolder(directory),
		});
		instantiationService.stubInstance(AgentHostProtocolClient, protocolClient);
		instantiationService.stubInstance(AgentHostStartupTelemetry, {
			protocolConnected: () => { },
			connectionFailed: () => { },
			dispose: () => { },
		});
		instantiationService.set(IInstantiationService, instantiationService);
		const ipc = new class extends mock<IpcRenderer>() {
			override on() { return this; }
			override removeListener() { return this; }
			override send(_channel: string, policy: IAgentHostOTelSettings, ready: boolean) { sendOTelPolicy?.(policy, ready); }
			override invoke = sinon.stub<Parameters<IpcRenderer['invoke']>, ReturnType<IpcRenderer['invoke']>>();
		}();
		const service = disposables.add(instantiationService.createInstance(LocalAgentHostServiceClient, editorWindowAgentHostClientInfo, readiness, ipc));
		const received: (ActionEnvelope | INotification | IMcpNotification | OtlpExportLogsParams)[] = [];
		const listen = () => {
			const listeners = disposables.add(new DisposableStore());
			listeners.add(service.onDidAction(event => received.push(event)));
			listeners.add(service.onDidNotification(event => received.push(event)));
			listeners.add(service.onMcpNotification(event => received.push(event)));
			listeners.add(service.onDidReceiveOtlpLogs(event => received.push(event)));
			return listeners;
		};
		return {
			service, ipc, received, listen, fire, onDidChangeConnectionState, createdChats, prepareSessionWorktreeCleanup,
			setConnectionState: (state: AgentHostClientState) => {
				connectionState = state;
				connectionAvailable.set(state === AgentHostClientState.Connected, undefined);
				onDidChangeConnectionState.fire(state);
			},
			connectCount: () => connectCount,
			listening: () => [onDidAction.hasListeners(), onDidNotification.hasListeners(), onMcpNotification.hasListeners(), onDidReceiveOtlpLogs.hasListeners()],
		};
	}

	teardown(() => sinon.restore());

	test('exposes the local connection kind before the host starts', () => {
		const { service } = createService();
		const beforeStart = service.clientConnectionKind;
		service.startAgentHost();
		assert.deepStrictEqual([beforeStart, service.clientConnectionKind], [AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.Local]);
	});

	test('blocks startup and plugin inventory requests while the agent host is disabled', async () => {
		const enabled = observableValue('agent host enabled', false);
		const { service, connectCount } = createService(undefined, undefined, undefined, undefined, undefined, enabled);

		service.startAgentHost();
		await assert.rejects(service.listPluginInstallations('copilotcli'), /local agent host is disabled/);
		await assert.rejects(service.restartAgentHost(), /local agent host is disabled/);
		const connectsWhileDisabled = connectCount();

		enabled.set(true, undefined);
		service.startAgentHost();
		assert.deepStrictEqual([connectsWhileDisabled, connectCount()], [0, 1]);
	});

	test('cancels pending plugin inventory when AI is disabled during startup', async () => {
		const enabled = observableValue('agent host enabled', true);
		const { service, setConnectionState } = createService(undefined, undefined, undefined, {
			disconnect: () => setConnectionState(AgentHostClientState.Closed),
			reconnectFromClosed: () => {
				setConnectionState(AgentHostClientState.Connected);
				return true;
			},
		}, undefined, enabled);
		const inventory = service.listPluginInstallations('copilotcli');
		enabled.set(false, undefined);
		await assert.rejects(inventory, /local agent host is disabled/);
		enabled.set(true, undefined);
		assert.strictEqual(service.connectionAvailable.get(), true);
	});

	test('withdraws Mission Control for its owner after disabling AI closes the window connection', async () => {
		const enabled = observableValue('agent host enabled', true);
		const { service, ipc, setConnectionState, connectCount } = createService(undefined, undefined, undefined, {
			disconnect: () => setConnectionState(AgentHostClientState.Closed),
		}, undefined, enabled);
		ipc.invoke.withArgs(AgentHostGetMissionControlEnvironmentIdIpcChannel).resolves('environment');
		ipc.invoke.withArgs(AgentHostWithdrawMissionControlIpcChannel, 'owner').resolves();
		service.startAgentHost();
		setConnectionState(AgentHostClientState.Connected);
		enabled.set(false, undefined);

		const environment = await service.getMissionControlEnvironmentId();
		await service.configureMissionControl(undefined, 'owner');
		assert.deepStrictEqual({ environment, connected: service.connectionAvailable.get(), connects: connectCount(), calls: ipc.invoke.args }, {
			environment: 'environment', connected: false, connects: 1,
			calls: [[AgentHostGetMissionControlEnvironmentIdIpcChannel], [AgentHostWithdrawMissionControlIpcChannel, 'owner']],
		});
	});

	test('disabled Mission Control cleanup cannot register, withdraw unbound or hide an owner mismatch', async () => {
		const { service, ipc, connectCount } = createService(undefined, undefined, undefined, undefined, undefined, constObservable(false));
		ipc.invoke.resolves(getConnectionDiagnosticError(new Error('Not the owner')));
		await assert.rejects(service.configureMissionControl({ baseUrl: 'https://example.com', accountId: 'account', credential: 'test', roots: [] }), /local agent host is disabled/);
		await assert.rejects(service.configureMissionControl(undefined), /local agent host is disabled/);
		await assert.rejects(service.configureMissionControl(undefined, 'other'), /Not the owner/);
		assert.deepStrictEqual({ connects: connectCount(), calls: ipc.invoke.args }, {
			connects: 0, calls: [[AgentHostWithdrawMissionControlIpcChannel, 'other']],
		});
	});

	test('sends the owning workspace and negotiates the session URI for local management creation', async () => {
		const folder = URI.file('/workspace/source');
		const configPath = URI.file('/workspace/team.code-workspace');
		const workspace = new Workspace('test', [new WorkspaceFolder({ uri: folder, name: 'source', index: 0 })], false, configPath, () => false);
		const tracked: URI[] = [];
		const { service } = createService(undefined, undefined, undefined, {
			rootState: { value: undefined, verifiedValue: undefined, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None },
			initializeResult: constObservable({
				protocolVersion: '1.0.0', serverSeq: 0, snapshots: [],
				_meta: { [AgentHostNativeImplementationMetaKey]: true, [AgentHostSessionUrisCapabilityMetaKey]: true },
			}),
			trackSessionCreate: session => { tracked.push(session); },
		}, workspace);
		const requests: IAgentCreateSessionConfig[] = [];
		const managementService = new class extends mock<IAgentHostManagementService>() {
			override async createSessionWithExtensions(config: IAgentCreateSessionConfig): Promise<URI> {
				requests.push(config);
				return config.session!;
			}
		}();
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').returns(managementService);
		service.startAgentHost();

		const created = await service.createSession({ provider: 'copilotcli', workingDirectories: [URI.file('/workspace/source/subdirectory')] });
		const quickChat = await service.createSession({ provider: 'copilotcli' });

		assert.deepStrictEqual({
			schemes: [created.scheme, quickChat.scheme],
			requests: requests.map(request => ({ session: request.session, workspace: request.sessionSyncWorkspace })),
			tracked,
		}, {
			schemes: ['ahp-session', 'ahp-session'],
			requests: [
				{ session: created, workspace: { kind: 'workspace', uri: configPath } },
				{ session: quickChat, workspace: { kind: 'workspaceless' } },
			],
			tracked: [created, quickChat],
		});
	});

	test('retains active-client bundles before sending local management creates', async () => {
		const events: string[] = [];
		const { service } = createService(undefined, undefined, undefined, {
			rootState: { value: undefined, verifiedValue: undefined, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None },
			retainManagementCustomizations: refs => events.push(...refs.map(ref => ref.uri)),
		});
		const management = new class extends mock<IAgentHostManagementService>() {
			override async createSessionWithExtensions(config: IAgentCreateSessionConfig): Promise<URI> {
				events.push('session');
				return config.session!;
			}
			override async createChatWithExtensions(): Promise<void> {
				events.push('chat');
			}
		}();
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').returns(management);
		service.startAgentHost();
		const session = URI.parse('ahp-session:/test');
		const uri = URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: '/test' }).toString();
		const activeClient = { clientId: service.clientId, tools: [], customizations: [{ type: CustomizationType.Plugin as const, id: customizationId(uri), uri, name: 'Test' }] };
		const model = { id: 'model' };
		await service.createSession({ session, provider: 'copilotcli', model, activeClient });
		await service.createChat(session, URI.parse('ahp-chat:/test'), { model, activeClient });
		assert.deepStrictEqual(events, [uri, 'session', uri, 'chat']);
	});

	test('waits for cold startup and routes all nine plugin operations through AHP', async () => {
		const calls: unknown[] = [];
		const management: IAgentHostCustomizationManagementService = {
			installPlugin: async (...args) => { calls.push(['install', ...args]); },
			listPluginInstallations: async (...args) => { calls.push(['inventory', ...args]); return []; },
			uninstallPlugin: async (...args) => { calls.push(['uninstall', ...args]); },
			setPluginEnabled: async (...args) => { calls.push(['enable', ...args]); },
			listPluginMarketplaces: async (...args) => { calls.push(['list', ...args]); return []; },
			addPluginMarketplace: async (...args) => { calls.push(['add', ...args]); return { name: 'test', source: 'repo', managed: false, available: true, isDefault: false }; },
			browsePluginMarketplace: async (...args) => { calls.push(['browse', ...args]); return []; },
			removePluginMarketplace: async (...args) => { calls.push(['remove', ...args]); return { removed: true }; },
			refreshPluginMarketplaces: async (...args) => { calls.push(['refresh', ...args]); return []; },
		};
		const { service, setConnectionState, connectCount } = createService(undefined, undefined, undefined, {
			...management,
			initializeResult: constObservable({ protocolVersion: '1.0.0', serverSeq: 0, snapshots: [], _meta: { [AgentHostPluginManagementCapability]: true } }),
		});
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').throws(new Error('Plugin operations must not use management IPC'));
		const session = URI.parse('ahp-session:/opaque');
		const chat = URI.parse('ahp-chat:/peer');
		const installing = service.installPlugin('copilotcli', { source: 'sample@test' }, session, chat);
		const beforeConnected = [...calls];
		setConnectionState(AgentHostClientState.Connected);
		await installing;
		await service.listPluginInstallations('copilotcli', session, chat);
		await service.uninstallPlugin('copilotcli', { name: 'sample', marketplace: 'test' }, session, chat);
		await service.setPluginEnabled('copilotcli', 'sample@test', null, 'repository', session, chat);
		await service.listPluginMarketplaces('copilotcli', session, chat);
		await service.addPluginMarketplace('copilotcli', session, 'repo', chat);
		await service.browsePluginMarketplace('copilotcli', session, 'test', chat);
		await service.removePluginMarketplace('copilotcli', session, 'test', true, chat);
		await service.refreshPluginMarketplaces('copilotcli', session, 'test', chat);
		assert.deepStrictEqual({ beforeConnected, connects: connectCount(), calls }, {
			beforeConnected: [], connects: 1,
			calls: [
				['install', 'copilotcli', { source: 'sample@test' }, session, chat],
				['inventory', 'copilotcli', session, chat],
				['uninstall', 'copilotcli', { name: 'sample', marketplace: 'test' }, session, chat],
				['enable', 'copilotcli', 'sample@test', null, 'repository', session, chat],
				['list', 'copilotcli', session, chat],
				['add', 'copilotcli', session, 'repo', chat],
				['browse', 'copilotcli', session, 'test', chat],
				['remove', 'copilotcli', session, 'test', true, chat],
				['refresh', 'copilotcli', session, 'test', chat],
			],
		});
	});

	test('routes catalog operations through connected AHP rather than administrative IPC', async () => {
		const calls: unknown[][] = [];
		const management: IAgentHostCatalogManagementService = {
			searchCustomizationMarketplace: async (...args) => { calls.push(['search', ...args]); return { kind: 'page', items: [] }; },
			listCustomizationInstallations: async (...args) => { calls.push(['list', ...args]); return []; },
			prepareCustomizationInstallation: async (...args) => { calls.push(['prepare', ...args]); throw new Error('Review refused'); },
			applyCustomizationInstallation: async (...args) => { calls.push(['apply', ...args]); return undefined; },
			recoverCustomizationInstallations: async (...args) => { calls.push(['recover', ...args]); return []; },
			addMcpServerConfiguration: async (...args) => { calls.push(['mcp', ...args]); },
		};
		const { service, setConnectionState } = createService(undefined, undefined, undefined, {
			...management,
			initializeResult: constObservable({ protocolVersion: '1.0.0', serverSeq: 0, snapshots: [], _meta: { [AgentHostCatalogManagementCapability]: true } }),
		});
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').throws(new Error('Catalog operations must not use management IPC'));
		const session = URI.parse('ahp-session:/opaque');
		const search = { query: '', limit: 30 };
		const handle = { hostGeneration: 'generation', ownershipToken: 'token', operationId: 'operation' };
		const config = { type: McpServerType.REMOTE, url: 'https://example.com' } as const;
		const pending = service.searchCustomizationMarketplace('copilotcli', session, search);
		assert.deepStrictEqual(calls, []);
		setConnectionState(AgentHostClientState.Connected);
		await pending;
		await service.listCustomizationInstallations('copilotcli', session);
		await assert.rejects(service.prepareCustomizationInstallation('copilotcli', session, { installationId: 'receipt' }), /Review refused/);
		await service.applyCustomizationInstallation('copilotcli', handle);
		await service.recoverCustomizationInstallations('copilotcli', session);
		await service.addMcpServerConfiguration('copilotcli', 'docs', config);
		assert.deepStrictEqual(calls, [
			['search', 'copilotcli', session, search], ['list', 'copilotcli', session],
			['prepare', 'copilotcli', session, { installationId: 'receipt' }], ['apply', 'copilotcli', handle],
			['recover', 'copilotcli', session], ['mcp', 'copilotcli', 'docs', config],
		]);
	});

	test('local plugin management follows recovery rather than a rejected startup promise', async () => {
		let installations = 0;
		const { service, setConnectionState } = createService(undefined, undefined, undefined, {
			connect: async () => { throw new Error('Transient startup failure'); },
			initializeResult: constObservable({ protocolVersion: '1.0.0', serverSeq: 0, snapshots: [], _meta: { [AgentHostPluginManagementCapability]: true } }),
			installPlugin: async () => { installations++; },
		});
		const installing = service.installPlugin('copilotcli', { source: 'sample@test' });
		await Promise.resolve();
		setConnectionState(AgentHostClientState.Reconnecting);
		setConnectionState(AgentHostClientState.Connected);
		await installing;
		assert.strictEqual(installations, 1);
	});

	for (const state of [AgentHostClientState.Closed, AgentHostClientState.Incompatible, AgentHostClientState.Connected]) {
		test(`rejects local plugin management without a usable capability (${state})`, async () => {
			const { service, setConnectionState } = createService(undefined, undefined, undefined, {
				initializeResult: constObservable({ protocolVersion: '1.0.0', serverSeq: 0, snapshots: [] }),
				installPlugin: async () => assert.fail('Unsupported operation must not run'),
			});
			const installing = service.installPlugin('copilotcli', { source: 'sample@test' });
			setConnectionState(state);
			await assert.rejects(installing, /does not support plugin management|connection is closed or incompatible/);
		});
	}

	test('reads the environment display name from local host management', async () => {
		const { service } = createService();
		const managementService = new class extends mock<IAgentHostManagementService>() {
			override async getMissionControlEnvironmentName() { return 'Host-owned name (VS Code Insiders)'; }
		}();
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').returns(managementService);
		assert.strictEqual(await service.getMissionControlEnvironmentName(), 'Host-owned name (VS Code Insiders)');
	});

	for (const failure of [
		{ name: 'timeout', error: new Error('Socket error', { cause: Object.assign(new Error('Network timed out'), { code: 'ETIMEDOUT' }) }) },
		{ name: 'authentication', error: Object.assign(new Error('Socket error'), { status: 401 }) },
		{ name: 'authorization', error: Object.assign(new Error('Socket error'), { status: 403 }) },
	]) {
		test(`preserves ${failure.name} metadata through Management IPC`, async () => {
			const { service } = createService();
			const toClient = disposables.add(new Emitter<VSBuffer>());
			const toServer = disposables.add(new Emitter<VSBuffer>());
			const client = disposables.add(new ChannelClient({ onMessage: toClient.event, send: buffer => toServer.fire(buffer) }));
			const server = disposables.add(new ChannelServer({ onMessage: toServer.event, send: buffer => toClient.fire(buffer) }, undefined));
			server.registerChannel('agentHostManagement', ProxyChannel.fromService({
				configureMissionControl: async () => ({ error: getConnectionDiagnosticError(failure.error) }),
			}, disposables.add(new DisposableStore())));
			sinon.stub(LocalAgentHostManagementConnection.prototype, 'client').resolves(client);
			let received: ReturnType<typeof getConnectionDiagnosticError> | undefined;
			try {
				await service.configureMissionControl(undefined, 'owner');
				assert.fail('Configuration must fail');
			} catch (error) {
				received = getConnectionDiagnosticError(error);
			}
			assert.deepStrictEqual({
				error: received,
				category: getConnectionTelemetryError(received).errorCategory,
			}, {
				error: getConnectionDiagnosticError(failure.error),
				category: failure.name,
			});
		});
	}

	test('follows the remote device count of the connected host over Management IPC', async () => {
		const { service, setConnectionState } = createService();
		const toClient = disposables.add(new Emitter<VSBuffer>());
		const toServer = disposables.add(new Emitter<VSBuffer>());
		const client = disposables.add(new ChannelClient({ onMessage: toClient.event, send: buffer => toServer.fire(buffer) }));
		const server = disposables.add(new ChannelServer({ onMessage: toServer.event, send: buffer => toClient.fire(buffer) }, undefined));
		const onDidChangeRemoteDeviceCount = disposables.add(new Emitter<number>());
		server.registerChannel('agentHostManagement', ProxyChannel.fromService({
			onDidChangeRemoteDeviceCount: onDidChangeRemoteDeviceCount.event,
			getRemoteDeviceCount: async () => 2,
		}, disposables.add(new DisposableStore())));
		sinon.stub(LocalAgentHostManagementConnection.prototype, 'client').resolves(client);
		const counts: number[] = [];
		disposables.add(autorun(reader => { counts.push(service.remoteDeviceCount.read(reader)); }));

		service.startAgentHost();
		setConnectionState(AgentHostClientState.Connected);
		await waitForState(service.remoteDeviceCount, count => count === 2);
		// Lets the channel deliver live events, which it buffers until shortly after the first listener.
		await timeout(0);
		onDidChangeRemoteDeviceCount.fire(3);
		setConnectionState(AgentHostClientState.Reconnecting);
		onDidChangeRemoteDeviceCount.fire(4);

		assert.deepStrictEqual({ counts, listening: onDidChangeRemoteDeviceCount.hasListeners() }, { counts: [0, 2, 3, 0], listening: false });
	});

	test('a window that already asks its user to sign in to Dev Tunnels claims the next request first', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const onDidRequestDevTunnel = disposables.add(new Emitter<IAgentHostDevTunnelRequest>());
		const claimed = new Set<string>();
		const completed: string[] = [];
		const managementService = new class extends mock<IAgentHostManagementService>() {
			override readonly onDidRequestDevTunnel = onDidRequestDevTunnel.event;
			override async claimDevTunnelRequest(id: string) {
				const first = !claimed.has(id);
				claimed.add(id);
				return first;
			}
			override async completeDevTunnelRequest(id: string) { completed.push(id); }
		}();
		const signIns: string[] = [];
		const windows = ['first', 'second'].map(name => {
			const { service, setConnectionState } = createService();
			const window = { name, asking: false };
			disposables.add(service.registerDevTunnelSharingHandler({
				share: async () => assert.fail('Only sign-in is requested'),
				stop: async () => assert.fail('Only sign-in is requested'),
				requestSignIn: async () => {
					signIns.push(`${name} window asked for ${window.asking ? 'the shown' : 'a new'} sign-in`);
					window.asking = true;
				},
				isRequestingSignIn: () => window.asking,
			}));
			return { window, service, setConnectionState };
		});
		sinon.stub(Object.getPrototypeOf(windows[0].service), '_getManagementService').returns(managementService);
		for (const { service, setConnectionState } of windows) {
			service.startAgentHost();
			setConnectionState(AgentHostClientState.Connected);
		}
		windows[1].window.asking = true;

		onDidRequestDevTunnel.fire({ id: 'shown', action: 'signIn', accountId: 'account' });
		await timeout(2000);
		windows[1].window.asking = false;
		onDidRequestDevTunnel.fire({ id: 'closed', action: 'signIn', accountId: 'account' });
		await timeout(2000);

		assert.deepStrictEqual({ signIns, completed }, {
			signIns: ['second window asked for the shown sign-in', 'first window asked for a new sign-in'],
			completed: ['shown', 'closed'],
		});
	}));

	test('forwards worktree cleanup preparation to the protocol client and propagates failures', async () => {
		const { service, prepareSessionWorktreeCleanup } = createService();
		service.startAgentHost();
		const session = URI.parse('opaque-session://tenant/exact-id');

		await service.prepareSessionWorktreeCleanup(session);
		prepareSessionWorktreeCleanup.rejects(new Error('Cannot prepare recovery'));
		await assert.rejects(service.prepareSessionWorktreeCleanup(session), /Cannot prepare recovery/);

		assert.deepStrictEqual(prepareSessionWorktreeCleanup.args, [[session], [session]]);
	});

	test('routes title-only and prompt-bearing creation through AHP, while retaining legacy model management routing', async () => {
		const { service, createdChats } = createService();
		const managementChats: { session: URI; chat: URI; options: IAgentCreateChatRequestOptions }[] = [];
		const managementService = new class extends mock<IAgentHostManagementService>() {
			override async createChatWithExtensions(session: URI, chat: URI, options: IAgentCreateChatRequestOptions): Promise<void> {
				managementChats.push({ session, chat, options });
			}
		}();
		sinon.stub(Object.getPrototypeOf(service), '_getManagementService').returns(managementService);
		service.startAgentHost();
		const session = URI.parse('agent-session://test/session');
		const titleOnlyChat = URI.parse('agent-chat://test/session/title-only');
		const modelChat = URI.parse('agent-chat://test/session/model');
		const promptChat = URI.parse('agent-chat://test/session/prompt');

		await service.createChat(session, titleOnlyChat, { title: 'Title only' });
		await service.createChat(session, modelChat, { title: 'Model title', model: { id: 'model-1' } });
		await service.createChat(session, promptChat, {
			title: 'Prompt title',
			model: { id: 'model-2' },
			agent: { uri: 'agent://test/reviewer' },
			initialMessage: {
				text: 'Review this image',
				origin: { kind: MessageKind.User },
				attachments: [{ type: MessageAttachmentKind.Resource, uri: 'file:///workspace/image.png', label: 'image.png' }],
			},
		});

		assert.deepStrictEqual({
			protocol: createdChats,
			management: managementChats,
		}, {
			protocol: [{
				session,
				chat: titleOnlyChat,
				options: { title: 'Title only' },
			}, {
				session,
				chat: promptChat,
				options: {
					title: 'Prompt title',
					model: { id: 'model-2' },
					agent: { uri: 'agent://test/reviewer' },
					initialMessage: {
						text: 'Review this image',
						origin: { kind: MessageKind.User },
						attachments: [{ type: MessageAttachmentKind.Resource, uri: 'file:///workspace/image.png', label: 'image.png' }],
					},
				},
			}],
			management: [{
				session,
				chat: modelChat,
				options: { title: 'Model title', model: { id: 'model-1' } },
			}],
		});
	});

	test('manages and refreshes sandbox certificates through Management rather than the disabled AHP extension route', async () => {
		const { service } = createService();
		const channels: string[] = [];
		const calls: [string, string, string][] = [];
		const hostOperations: [string, string][] = [];
		const channel = ProxyChannel.fromService({
			manageHostSandboxCertificate: async (provider: string, operation: string) => { hostOperations.push([provider, operation]); },
			installSandboxCertificate: async (chat: string, scopeId: string) => { calls.push(['install', chat, scopeId]); },
			rotateSandboxCertificate: async (chat: string, scopeId: string) => { calls.push(['rotate', chat, scopeId]); },
			removeSandboxCertificate: async (chat: string, scopeId: string) => { calls.push(['remove', chat, scopeId]); },
			refreshSandboxCertificate: async (chat: string, scopeId: string) => { calls.push(['refresh', chat, scopeId]); },
		}, disposables.add(new DisposableStore()));
		const client: IChannelClient = {
			getChannel: <T extends IChannel>(name: string): T => {
				channels.push(name);
				const ipcChannel: IChannel = { call: (command, args) => channel.call(undefined, command, args), listen: () => Event.None };
				return ipcChannel as T;
			},
		};
		const managementClient = sinon.stub(LocalAgentHostManagementConnection.prototype, 'client').resolves(client);
		disposables.add({ dispose: () => managementClient.restore() });
		const chat = 'conversation://host/a%2Fb?revision%3D2#entry';
		for (const operation of ['install', 'rotate', 'remove'] as const) {
			await service.manageHostSandboxCertificate('copilotcli', operation);
		}
		await service.installSandboxCertificate(chat, 'runtime');
		await service.rotateSandboxCertificate(chat, 'runtime');
		await service.removeSandboxCertificate(chat, 'runtime');
		await service.refreshSandboxCertificate(chat, 'runtime');
		assert.deepStrictEqual({ supported: [service.sandboxCertificateInstallationSupported.get(), service.sandboxCertificateRotationSupported.get(), service.sandboxCertificateRemovalSupported.get(), service.sandboxCertificateRefreshSupported.get()], channels, calls, hostOperations }, {
			supported: [true, true, true, true], channels: Array(7).fill('agentHostManagement'),
			calls: [['install', chat, 'runtime'], ['rotate', chat, 'runtime'], ['remove', chat, 'runtime'], ['refresh', chat, 'runtime']],
			hostOperations: [['copilotcli', 'install'], ['copilotcli', 'rotate'], ['copilotcli', 'remove']],
		});
	});

	test('forwards readiness changes and keeps another window refresh from restarting the shared host', async () => {
		class PolicyConfigurationService extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const value = super.inspect<T>(key);
				return { ...value, policyValue: value.value };
			}

			async setPolicy(enabled: boolean, endpoint: string): Promise<void> {
				await this.setUserConfiguration(AgentHostOTelEnabledSettingId, enabled);
				await this.setUserConfiguration(AgentHostOTelOtlpEndpointSettingId, endpoint);
				const keys = [AgentHostOTelEnabledSettingId, AgentHostOTelOtlpEndpointSettingId];
				this.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.DEFAULT,
					affectedKeys: new Set(keys),
					change: { keys, overrides: [] },
					affectsConfiguration: section => keys.some(key => key.startsWith(section)),
				});
			}
		}
		const state = new AgentHostOTelPolicyState();
		const forwarded: boolean[] = [];
		const restartEndpoints: (string | undefined)[] = [];
		let running = false;
		const sendPolicy = (policy: IAgentHostOTelSettings, ready: boolean) => {
			forwarded.push(ready);
			if (state.update(policy, running, ready)) {
				restartEndpoints.push(state.policy?.otlpEndpoint);
				state.didStart();
			}
		};
		const first = new PolicyConfigurationService();
		createService(first, { isReady: () => true, onDidChange: Event.None }, sendPolicy);
		await first.setPolicy(true, 'https://collector.example');
		running = true;
		state.didStart();

		let ready = false;
		const readinessChanged = disposables.add(new Emitter<void>());
		const second = new PolicyConfigurationService();
		createService(second, { isReady: () => ready, onDidChange: readinessChanged.event }, sendPolicy);
		await second.setPolicy(false, '');
		await second.setPolicy(true, 'https://collector.example');
		ready = true;
		readinessChanged.fire();
		await second.setPolicy(true, 'https://collector.example');
		await second.setPolicy(true, 'https://changed.example');

		ready = false;
		await second.setPolicy(false, '');
		ready = true;
		readinessChanged.fire(); // The refresh failed; identical values are now authoritative.
		assert.deepStrictEqual({ forwarded, restartEndpoints }, {
			forwarded: [true, false, false, true, true, false, true],
			restartEndpoints: ['https://changed.example', ''],
		});
	});

	test('forwards initial connection events to subscribers registered before start', () => {
		const { service, received, listen } = createService();
		listen();
		service.startAgentHost();
		assert.deepStrictEqual(received, expected);
	});

	test('artifact transport subscribed before startup follows connection and reconnect availability', () => {
		const { service, setConnectionState } = createService();
		const transport = service.artifactIntegrationTransport;
		const availability: boolean[] = [];
		disposables.add(autorun(reader => availability.push(transport.available.read(reader))));
		service.startAgentHost();
		setConnectionState(AgentHostClientState.Connected);
		setConnectionState(AgentHostClientState.Reconnecting);
		setConnectionState(AgentHostClientState.Connected);
		service.startAgentHost();
		setConnectionState(AgentHostClientState.Closed);
		assert.deepStrictEqual({
			stableTransport: service.artifactIntegrationTransport === transport,
			availability,
		}, { stableTransport: true, availability: [false, true, false, true, false] });
	});

	test('preserves subscriptions across reconnects and repeated start calls', () => {
		const { service, received, listen, fire, onDidChangeConnectionState, connectCount } = createService();
		listen();
		service.startAgentHost();
		onDidChangeConnectionState.fire(AgentHostClientState.Connected);
		onDidChangeConnectionState.fire(AgentHostClientState.Reconnecting);
		onDidChangeConnectionState.fire(AgentHostClientState.Connected);
		service.startAgentHost();
		fire();
		assert.deepStrictEqual({ received, connectCount: connectCount() }, {
			received: [...expected, ...expected],
			connectCount: 1,
		});
	});

	test('detaches disposed listeners and accepts new listeners after start', () => {
		const { service, received, listen, fire, listening } = createService();
		const listeners = listen();
		service.startAgentHost();
		listeners.dispose();
		fire();
		const detached = listening();
		listen();
		fire();
		assert.deepStrictEqual({ received, detached, listening: listening() }, {
			received: [...expected, ...expected],
			detached: [false, false, false, false],
			listening: [true, true, true, true],
		});
	});

	test('service disposal detaches all forwarded events', () => {
		const { service, received, listen, fire, listening } = createService();
		listen();
		service.startAgentHost();
		service.dispose();
		fire();
		assert.deepStrictEqual({ received, listening: listening() }, {
			received: expected,
			listening: [false, false, false, false],
		});
	});
});

/**
 * Regression coverage for the renderer reverse-RPC channel registration. The
 * BYOK language-model bridge depends on `IAgentHostByokLmHandler`, registered by
 * the chat contribution of every window that backs BYOK (the main workbench and
 * the Agents app). The registration must still degrade gracefully should a
 * window ever connect without binding the handler — `createInstance` then throws,
 * and that must NOT abort the rest of `_connect` (client completion,
 * action/notification wiring, root-state subscription), or the whole window loses
 * its agent host.
 */
suite('registerAgentHostClientChannels', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function fakeChannelServer(): { server: IChannelServer; registered: string[] } {
		const registered: string[] = [];
		const server: IChannelServer = {
			registerChannel: (name: string, _channel: IServerChannel) => { registered.push(name); },
		};
		return { server, registered };
	}

	/**
	 * Minimal {@link IInstantiationService} whose `createInstance` throws for the
	 * BYOK channel when `byokHandlerMissing`, mirroring the strict "UNKNOWN
	 * service agentHostByokLmHandler" failure in windows without the handler.
	 */
	function fakeInstantiationService(byokHandlerMissing: boolean): IInstantiationService {
		return {
			createInstance: (ctor: unknown) => {
				if (ctor === AgentHostClientByokLmChannel && byokHandlerMissing) {
					throw new Error('[createInstance] AgentHostClientByokLmChannel depends on UNKNOWN service agentHostByokLmHandler.');
				}
				return {};
			},
		} as unknown as IInstantiationService;
	}

	test('registers all channels when the BYOK handler is available', () => {
		const { server, registered } = fakeChannelServer();
		registerAgentHostClientChannels(server, fakeInstantiationService(false), new NullLogService());
		assert.deepStrictEqual(registered, [AGENT_HOST_CLIENT_PROXY_CHANNEL, AGENT_HOST_CLIENT_COMMANDS_CHANNEL, AGENT_HOST_CLIENT_BYOK_LM_CHANNEL]);
	});

	test('classifies only utility process validation errors as fatal', () => {
		const originalError = new TypeError('Invalid value for args');
		originalError.stack = 'original stack';
		const fatalError = toFatalAgentHostStartError(originalError);

		assert.deepStrictEqual({
			classification: [
				isFatalAgentHostStartError(originalError),
				isFatalAgentHostStartError(new TypeError('unrelated')),
				isFatalAgentHostStartError(new Error('Invalid value for args')),
			],
			fatal: fatalError.fatal,
			name: fatalError.name,
			stack: fatalError.stack,
		}, {
			classification: [true, false, false],
			fatal: true,
			name: 'TypeError',
			stack: 'original stack',
		});
	});

	test('surfaces fatal startup only before the initial connection', () => {
		const notifications = new CapturingNotificationService();
		const onDidChangeConnectionState = disposables.add(new Emitter<AgentHostClientState>());
		const onDidFatalClose = disposables.add(new Emitter<ProtocolError>());
		const protocolClient = {
			clientId: 'test-client',
			connect: () => Promise.resolve(),
			onDidChangeConnectionState: onDidChangeConnectionState.event,
			onDidFatalClose: onDidFatalClose.event,
			onDidAction: Event.None,
			onDidNotification: Event.None,
			onMcpNotification: Event.None,
			artifactIntegrationTransport: {
				onDidUpdate: Event.None, onDidReset: Event.None, available: constObservable(false),
				request: async () => { throw new Error('Artifact requests are not used by this test.'); },
			},
			registerMcpAuthenticationHandler: () => Disposable.None,
			registerRecentFoldersProvider: () => Disposable.None,
			initializeResult: constObservable(undefined),
			rootState: {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			},
			dispose: () => { },
		};
		const startupTelemetry = {
			protocolConnected: () => { },
			connectionFailed: () => { },
			dispose: () => { },
		};
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IEnvironmentService, { logsHome: URI.file('/logs') } as Partial<IEnvironmentService>);
		instantiationService.stub(INotificationService, notifications);
		instantiationService.stub(IAgentHostEnablementService, { enabled: constObservable(true) });
		instantiationService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() { }());
		instantiationService.stubInstance(AgentHostProtocolClient, protocolClient);
		instantiationService.stubInstance(AgentHostStartupTelemetry, startupTelemetry);
		instantiationService.set(IInstantiationService, instantiationService);
		const service = disposables.add(instantiationService.createInstance(LocalAgentHostServiceClient, editorWindowAgentHostClientInfo, { isReady: () => true, onDidChange: Event.None }, undefined));
		service.startAgentHost();

		onDidFatalClose.fire(new ProtocolError(-32000, 'fatal before connect'));
		onDidChangeConnectionState.fire(AgentHostClientState.Connected);
		onDidFatalClose.fire(new ProtocolError(-32000, 'fatal after connect'));

		assert.deepStrictEqual(notifications.errors, [
			'The Agent Host failed to start. Restart the application to try again. See the logs for details.',
		]);
	});

	suite('LocalAgentHostManagementConnection', () => {

		const client: IChannelClient = {
			getChannel: () => { throw new Error('Not called by this test.'); },
		};

		test('rotates management generations across reconnect and close', async () => {
			const connection = disposables.add(new LocalAgentHostManagementConnection());
			const beforeReconnect = connection.client();

			connection.reconnecting();
			const duringReconnect = connection.client();
			let connected = false;
			void duringReconnect.then(() => connected = true);
			await Promise.resolve();
			const connectedBeforeAcquisition = connected;
			await connection.acquire(Promise.resolve(client));
			connection.connected();
			const reconnectedClient = await duringReconnect;

			connection.reconnecting();
			const beforeClose = connection.client();
			connection.closed('Local agent host protocol is incompatible.');

			await assert.rejects(beforeReconnect, /reconnecting/);
			await assert.rejects(beforeClose, /incompatible/);
			assert.deepStrictEqual({
				connectedBeforeAcquisition,
				reconnectedClient,
			}, {
				connectedBeforeAcquisition: false,
				reconnectedClient: client,
			});
		});
	});

	test('registers a null BYOK channel when the handler is missing', () => {
		const { server, registered } = fakeChannelServer();
		registerAgentHostClientChannels(server, fakeInstantiationService(true), new NullLogService());
		assert.deepStrictEqual(registered, [AGENT_HOST_CLIENT_PROXY_CHANNEL, AGENT_HOST_CLIENT_COMMANDS_CHANNEL, AGENT_HOST_CLIENT_BYOK_LM_CHANNEL]);
	});
});

suite('AgentHostStartupTelemetry', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports the first successful session list with startup milestones and retry counts', () => {
		let now = 0;
		const telemetryService = new TestTelemetryService();
		const tracker = store.add(new AgentHostStartupTelemetry(
			AgentHostClientType.AgentsWindow,
			AgentHostClientConnectionKind.Local,
			() => ({ elapsed: () => now }),
			() => ({ dispose() { } }),
			telemetryService,
		));

		now = 10;
		tracker.messagePortAcquired();
		now = 20;
		tracker.sessionListRequested();
		now = 50;
		tracker.protocolConnected();
		now = 80;
		tracker.authenticationSettled();
		now = 85;
		tracker.sessionListRequested();
		now = 90;
		tracker.sessionListFailed();
		now = 120;
		tracker.sessionListSucceeded();
		tracker.connectionFailed();

		assert.deepStrictEqual(telemetryService.events, [{
			eventName: 'agentHost.startup',
			data: {
				clientType: 'agents_window',
				connectionKind: 'local',
				outcome: 'success',
				failureStage: undefined,
				timeToMessagePortMs: 10,
				timeToProtocolConnectionMs: 50,
				timeToAuthenticationSettledMs: 80,
				timeToSessionListRequestMs: 20,
				timeToSessionListCompleteMs: 120,
				sessionListDurationMs: 100,
				sessionListAttemptCount: 2,
				sessionListFailureCount: 1,
			},
		}]);
	});

	test('reports a protocol connection failure once', () => {
		let now = 30;
		const telemetryService = new TestTelemetryService();
		const tracker = store.add(new AgentHostStartupTelemetry(
			AgentHostClientType.EditorWindow,
			AgentHostClientConnectionKind.Local,
			() => ({ elapsed: () => now }),
			() => ({ dispose() { } }),
			telemetryService,
		));

		tracker.connectionFailed();
		now = 40;
		tracker.sessionListRequested();
		tracker.sessionListSucceeded();

		assert.deepStrictEqual(telemetryService.events, [{
			eventName: 'agentHost.startup',
			data: {
				clientType: 'editor_window',
				connectionKind: 'local',
				outcome: 'error',
				failureStage: 'protocolConnection',
				timeToMessagePortMs: undefined,
				timeToProtocolConnectionMs: undefined,
				timeToAuthenticationSettledMs: undefined,
				timeToSessionListRequestMs: undefined,
				timeToSessionListCompleteMs: undefined,
				sessionListDurationMs: undefined,
				sessionListAttemptCount: 0,
				sessionListFailureCount: 0,
			},
		}]);
	});

	test('attributes a terminal connection failure after connecting to the session-list stage', () => {
		let now = 50;
		const telemetryService = new TestTelemetryService();
		const tracker = store.add(new AgentHostStartupTelemetry(
			AgentHostClientType.AgentsWindow,
			AgentHostClientConnectionKind.Local,
			() => ({ elapsed: () => now }),
			() => ({ dispose() { } }),
			telemetryService,
		));

		tracker.protocolConnected();
		now = 70;
		tracker.sessionListRequested();
		now = 90;
		tracker.connectionFailed();

		assert.deepStrictEqual(telemetryService.events, [{
			eventName: 'agentHost.startup',
			data: {
				clientType: 'agents_window',
				connectionKind: 'local',
				outcome: 'error',
				failureStage: 'sessionList',
				timeToMessagePortMs: undefined,
				timeToProtocolConnectionMs: 50,
				timeToAuthenticationSettledMs: undefined,
				timeToSessionListRequestMs: 70,
				timeToSessionListCompleteMs: undefined,
				sessionListDurationMs: undefined,
				sessionListAttemptCount: 1,
				sessionListFailureCount: 0,
			},
		}]);
	});

	test('reports a session-list timeout after the protocol connected', () => {
		let onTimeout = () => { };
		const telemetryService = new TestTelemetryService();
		const tracker = store.add(new AgentHostStartupTelemetry(
			AgentHostClientType.AgentsWindow,
			AgentHostClientConnectionKind.Local,
			() => ({ elapsed: () => 120_000 }),
			callback => {
				onTimeout = callback;
				return { dispose() { } };
			},
			telemetryService,
		));

		tracker.protocolConnected();
		tracker.sessionListRequested();
		tracker.sessionListFailed();
		onTimeout();

		assert.deepStrictEqual(telemetryService.events, [{
			eventName: 'agentHost.startup',
			data: {
				clientType: 'agents_window',
				connectionKind: 'local',
				outcome: 'timeout',
				failureStage: 'sessionList',
				timeToMessagePortMs: undefined,
				timeToProtocolConnectionMs: 120_000,
				timeToAuthenticationSettledMs: undefined,
				timeToSessionListRequestMs: 120_000,
				timeToSessionListCompleteMs: undefined,
				sessionListDurationMs: undefined,
				sessionListAttemptCount: 1,
				sessionListFailureCount: 1,
			},
		}]);
	});

	test('does not report a connection failure after disposal', () => {
		const telemetryService = new TestTelemetryService();
		const tracker = new AgentHostStartupTelemetry(
			AgentHostClientType.EditorWindow,
			AgentHostClientConnectionKind.Local,
			() => ({ elapsed: () => 10 }),
			() => ({ dispose() { } }),
			telemetryService,
		);

		tracker.dispose();
		tracker.connectionFailed();

		assert.deepStrictEqual(telemetryService.events, []);
	});
});
