/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { IReference, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { remoteAgentHostSessionTypeId } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { MCP_SERVER_LOGS_META_KEY } from '../../../../../../platform/agentHost/common/otlp/mcpServerLogsChannel.js';
import type { OtlpExportLogsParams } from '../../../../../../platform/agentHost/common/state/protocol/channels-otlp/notifications.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { type AgentProvider, type IAgentPluginInstallation } from '../../../../../../platform/agentHost/common/agent.js';
import { readRuntimePluginEnablement, withRuntimePluginEnablement } from '../../../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { IAgentHostMcpOAuthMetadataService } from '../../../../../../platform/agentHost/common/agentHostMcpOAuthMetadataService.js';
import { withMcpServerConnectorNameMeta, withMcpServerControllingSettingMeta, withMcpServerDisplayNameMeta, withMcpServerSourceMeta, withMcpServerSourcePluginMeta } from '../../../../../../platform/agentHost/common/meta/mcpCustomizationMeta.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { PROTOCOL_VERSION } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { ActionType, type ActionEnvelope } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType, McpAuthRequiredReason, McpServerCustomization, McpServerStatus, type Customization, type CustomizationEnablement, type PluginCustomization } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { createAgentHostResourceUriMapper, identityAgentHostResourceUriMapper, IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { ComponentToState, createSessionState, RootState, SessionState, SessionStatus, StateComponents } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IOutputService } from '../../../../../services/output/common/output.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AbstractMessageLogger, ILogService, ILoggerService, LogLevel, NullLogService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { INotification, INotificationHandle, INotificationService, IPromptChoice, IPromptOptions, NotificationMessage, Severity } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { AuthenticationSession, IAuthenticationProvider, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IAuthenticationMcpAccessService } from '../../../../../services/authentication/browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../../../../services/authentication/browser/authenticationMcpService.js';
import { IAuthenticationMcpUsageService } from '../../../../../services/authentication/browser/authenticationMcpUsageService.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { IMcpService } from '../../../../mcp/common/mcpTypes.js';
import { MCP } from '../../../../mcp/common/modelContextProtocol.js';
import { AuthenticateTargetKind, isMcpServerAuthenticateTarget } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import type { IAgentHostAuthenticateRequest } from '../../../browser/agentSessions/agentHost/agentHostAuth.js';
import { AbstractAgentHostCustomizationService, IAgentHostCustomizationTarget, WorkbenchAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { isUntitledChatSession } from '../../../common/model/chatUri.js';
import { IAgentHostActiveClientService } from '../../../browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { assertCodexSkillItems, createCodexSkillCustomizations } from './agentHostSkillDiscoveryTestUtils.js';
import { createInstalledMcpServerDetailInput } from '../../../browser/aiCustomization/mcpListWidget.js';

class FakeTarget implements IAgentHostCustomizationTarget {
	connection?: IAgentConnection;
	defaultChatResource?: URI;
	setPluginEnabled?: (provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI) => Promise<void>;
	listPluginInstallations?: (provider: AgentProvider, session?: URI, chat?: URI) => Promise<readonly IAgentPluginInstallation[]>;
	readonly backendSession = URI.parse('other-agent://tenant/conversations/opaque-session?revision=1');
	readonly clientId = 'vscode';
	readonly enablementChanges: { readonly rawId: string; readonly enablement: readonly CustomizationEnablement[] }[] = [];
	readonly startCalls: string[] = [];
	readonly authenticateCalls: IAgentHostAuthenticateRequest[] = [];
	readonly operationLog: string[] = [];
	authenticateResult: unknown = { authenticated: true };
	authenticateError: Error | undefined;
	startError: Error | undefined;
	onAuthenticate: ((request: IAgentHostAuthenticateRequest) => void) | undefined;
	handleMcpRequest?: IAgentHostCustomizationTarget['handleMcpRequest'];

	constructor(
		public customizations: readonly Customization[],
		readonly workingDirectory?: string,
		private readonly _isBundledMcpServer: (pluginUri: string, serverName: string) => boolean = () => false,
		readonly resourceUris: IAgentHostResourceUriMapper = identityAgentHostResourceUriMapper,
		readonly workingDirectories: readonly string[] = workingDirectory ? [workingDirectory] : [],
	) { }

	isBundledMcpServer(pluginUri: string, serverName: string): boolean {
		return this._isBundledMcpServer(pluginUri, serverName);
	}

	authenticate(request: IAgentHostAuthenticateRequest): Promise<unknown> {
		this.operationLog.push('authenticate');
		this.authenticateCalls.push(request);
		this.onAuthenticate?.(request);
		if (this.authenticateError) {
			return Promise.reject(this.authenticateError);
		}
		return Promise.resolve(this.authenticateResult);
	}
	setCustomizationEnablement(rawId: string, enablement: readonly CustomizationEnablement[]): void {
		this.enablementChanges.push({ rawId, enablement });
	}
	startMcpServer(rawId: string): Promise<void> {
		this.operationLog.push('start');
		this.startCalls.push(rawId);
		if (this.startError) {
			throw this.startError;
		}
		return Promise.resolve();
	}
	stopMcpServer(): Promise<void> { return Promise.resolve(); }
	backgroundMcpServer(rawId: string): Promise<void> {
		this.operationLog.push(`background:${rawId}`);
		return Promise.resolve();
	}
	setRootConfigValue(): void { /* no-op */ }
}

function confirmEnablementChanges(target: FakeTarget): void {
	target.connection = upcastPartial<IAgentConnection>({
		initializeResult: observableValue('initialize', { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] }),
		rootState: upcastPartial<IAgentSubscription<RootState>>({ value: undefined }),
		getSubscription: <T extends StateComponents>() => ({ object: upcastPartial<IAgentSubscription<ComponentToState[T]>>({}), dispose: () => { } }),
		dispatchConfirmed: async (_channel, _subscription, action) => {
			if (action.type !== ActionType.SessionCustomizationToggled) {
				assert.fail(`Unexpected action: ${action.type}`);
			}
			target.enablementChanges.push({ rawId: action.id, enablement: action.enablement });
			return upcastPartial<ActionEnvelope>({});
		},
	});
}

function mcpServer(id: string, name: string): McpServerCustomization {
	return {
		type: CustomizationType.McpServer,
		id,
		uri: `file:///${id}`,
		name,
		state: { kind: McpServerStatus.Stopped },
	};
}

class RecordingLogService extends NullLogService {
	constructor(private readonly _entries: string[]) {
		super();
	}
	override info(message: string): void {
		this._entries.push(`info:${message}`);
	}
	override warn(message: string): void {
		this._entries.push(`warn:${message}`);
	}
}

class TestAgentHostCustomizationService extends AbstractAgentHostCustomizationService {
	backendChatResource: URI | undefined;
	override getBackendChatResource(): URI | undefined { return this.backendChatResource; }
	private readonly _targets = new ResourceMap<FakeTarget>();

	constructor(
		instantiationService: TestInstantiationService,
		logService: ILogService,
		notificationService: INotificationService,
	) {
		super(instantiationService, logService, notificationService);
	}

	setTarget(sessionResource: URI, target: FakeTarget): void {
		this._targets.set(sessionResource, target);
	}

	disposeMcpDiagnostics(sessionResource: URI): void {
		this._disposeMcpDiagnostics(sessionResource);
	}

	setMcpAuthenticationVerificationTimeout(timeoutMs: number): void {
		this._mcpAuthenticationVerificationTimeoutMs = timeoutMs;
	}

	/** Replaces a target's customizations as the host would, notifying observers. */
	updateTarget(target: FakeTarget, customizations: readonly Customization[]): void {
		target.customizations = customizations;
		this._fireCustomizationsChanged();
	}

	publishTarget(sessionResource: URI, target: FakeTarget): void {
		this.setTarget(sessionResource, target);
		this._fireCustomizationsChanged();
	}

	protected override _resolveTarget(sessionResource: URI): IAgentHostCustomizationTarget | undefined {
		return this._targets.get(sessionResource);
	}

}

class TestSessionSubscription extends mock<IAgentSubscription<SessionState>>() {
	override readonly onDidChange = Event.None;
	private current: SessionState | Error | undefined;
	private confirmed: SessionState | undefined;

	override get value(): SessionState | Error | undefined {
		return this.current;
	}

	override get verifiedValue(): SessionState | undefined {
		return this.confirmed;
	}

	setSnapshot(state: SessionState): void {
		this.current = state;
		this.confirmed = state;
	}

	setError(error: Error): void {
		this.current = error;
	}
}

suite('AbstractAgentHostCustomizationService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('runtime plugin presentation uses exact chat inventory and never inherits default-chat activation', async () => {
		const sut = createSut();
		const session = URI.parse('client-session://selection/peer');
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin, id: 'native', name: 'Native', uri: 'file:///plugins/native',
			_meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: false, effectiveEnabled: true, repositorySupported: true }),
		};
		const target = new FakeTarget([plugin], 'file:///repository');
		const calls: unknown[][] = [];
		target.listPluginInstallations = async (...args) => {
			calls.push(args);
			return [{ name: 'native', marketplace: '', directSourceId: 'opaque-source', enabled: false, effectiveEnabled: false }];
		};
		sut.setTarget(session, target);
		sut.backendChatResource = URI.parse('other-chat://tenant/opaque-chat?peer=2');
		const [resolved] = await sut.resolveRuntimePluginEnablement(session, [plugin]);
		target.listPluginInstallations = undefined;
		const [unavailable] = await sut.resolveRuntimePluginEnablement(session, [plugin]);
		assert.deepStrictEqual({
			calls,
			effective: readRuntimePluginEnablement(resolved)?.effectiveEnabled,
			unavailable: readRuntimePluginEnablement(unavailable)?.effectiveEnabled,
			source: readRuntimePluginEnablement(plugin)?.effectiveEnabled,
		}, {
			calls: [['other-provider', target.backendSession, sut.backendChatResource]],
			effective: false,
			unavailable: undefined,
			source: true,
		});
	});

	test('read-only hosts retain advertised activation only for their advertised default chat', async () => {
		const sut = createSut();
		const session = URI.parse('client-session://selection/conversation');
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin, id: 'native', name: 'Native', uri: 'other-host:/plugins/native',
			load: { kind: CustomizationLoadStatus.Loaded },
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
			_meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: true, effectiveEnabled: true, repositorySupported: true }),
		};
		const target = new FakeTarget([plugin]);
		target.defaultChatResource = URI.parse('other-chat://opaque/default');
		sut.setTarget(session, target);
		sut.backendChatResource = target.defaultChatResource;
		const [main] = await sut.resolveRuntimePluginEnablement(session, [plugin]);
		sut.backendChatResource = URI.parse('other-chat://opaque/peer');
		const [peer] = await sut.resolveRuntimePluginEnablement(session, [plugin]);
		assert.deepStrictEqual({
			mainPreserved: main === plugin,
			readOnly: sut.canSetRuntimePluginEnablement(session),
			peerActivation: readRuntimePluginEnablement(peer)?.effectiveEnabled,
		}, { mainPreserved: true, readOnly: false, peerActivation: undefined });
	});

	test('runtime inventory failure marks only its provider unavailable and preserves unrelated customizations', async () => {
		const log: string[] = [];
		const sut = createSut(undefined, { logService: new RecordingLogService(log) });
		const session = URI.parse('client-session://selection/peer');
		const native: PluginCustomization = {
			type: CustomizationType.Plugin, id: 'native', name: 'Native', uri: 'file:///plugins/native',
			_meta: withRuntimePluginEnablement(undefined, { provider: 'unavailable', plugin: 'native@marketplace', globalEnabled: true, effectiveEnabled: true, repositorySupported: true }),
		};
		const healthy: PluginCustomization = {
			...native, id: 'healthy',
			_meta: withRuntimePluginEnablement(undefined, { provider: 'healthy', plugin: 'healthy@marketplace', globalEnabled: true, effectiveEnabled: true, repositorySupported: true }),
		};
		const ordinary: PluginCustomization = { type: CustomizationType.Plugin, id: 'ordinary', name: 'Ordinary', uri: 'file:///plugins/ordinary' };
		const target = new FakeTarget([native, healthy, ordinary]);
		target.listPluginInstallations = async provider => {
			if (provider === 'unavailable') {
				throw new Error('Runtime unavailable');
			}
			return [{ name: 'healthy', marketplace: 'marketplace', enabled: true, effectiveEnabled: true }];
		};
		sut.setTarget(session, target);
		sut.backendChatResource = URI.parse('other-chat://tenant/peer');
		const resolved = await sut.resolveRuntimePluginEnablement(session, target.customizations);
		assert.deepStrictEqual({
			error: resolved[0].type === CustomizationType.Plugin ? resolved[0].load?.kind : undefined,
			effective: resolved.map(plugin => readRuntimePluginEnablement(plugin)?.effectiveEnabled),
			ordinaryPreserved: resolved[2] === ordinary,
			logged: log.some(entry => entry.includes('Failed to read runtime plugin inventory')),
		}, { error: 'error', effective: [undefined, true, undefined], ordinaryPreserved: true, logged: true });
	});

	test('runtime plugin mutations preserve opaque owning session and exact chat and reject stale capability or policy', async () => {
		const sut = createSut();
		const session = URI.parse('client-session://selection/peer');
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin, id: 'native', name: 'Native', uri: 'file:///plugins/native',
			_meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: false, effectiveEnabled: true, repositorySupported: true }),
		};
		const target = new FakeTarget([plugin], 'file:///repository');
		const calls: unknown[][] = [];
		target.setPluginEnabled = async (...args) => { calls.push(args); };
		let ready = false;
		target.listPluginInstallations = async () => [{ name: 'native', marketplace: '', directSourceId: 'opaque-source', enabled: false, effectiveEnabled: ready ? true : undefined, repositoryEnabled: false }];
		sut.setTarget(session, target);
		sut.backendChatResource = URI.parse('other-chat://tenant/opaque-chat?peer=2');
		await assert.rejects(() => sut.setRuntimePluginEnablement(session, plugin.id, 'global', true), /session is ready/);
		ready = true;
		await sut.setRuntimePluginEnablement(session, plugin.id, 'repository', false);
		await sut.setRuntimePluginEnablement(session, plugin.id, 'repository', null);
		assert.throws(() => sut.setCustomizationEnablement(session, plugin.id, undefined, CustomizationEnablementKind.Session, true), /owning runtime/);
		target.customizations = [{ ...plugin, _meta: withRuntimePluginEnablement(plugin._meta, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: false, repositorySupported: true, managedDesiredEnabled: false }) }];
		await assert.rejects(() => sut.setRuntimePluginEnablement(session, plugin.id, 'global', true), /managed/);
		target.setPluginEnabled = undefined;
		await assert.rejects(() => sut.setRuntimePluginEnablement(session, plugin.id, 'global', true), /unavailable/);
		assert.deepStrictEqual(calls, [
			['other-provider', 'opaque-source', false, 'repository', target.backendSession, sut.backendChatResource],
			['other-provider', 'opaque-source', null, 'repository', target.backendSession, sut.backendChatResource],
		]);
	});

	function captureStatus(): () => string {
		const host = document.body.appendChild(document.createElement('div'));
		store.add(toDisposable(() => host.remove()));
		setARIAContainer(host);
		return () => [...host.querySelectorAll('.monaco-status')].map(element => element.textContent).join('');
	}

	function createSut(authenticationError?: Error, options: { readonly authenticationSessions?: AuthenticationSession[]; readonly authenticationTargets?: Array<{ id: string; name: string }>; readonly notifications?: string[]; readonly logService?: ILogService; readonly configure?: (instantiationService: TestInstantiationService) => void } = {}): TestAgentHostCustomizationService {
		const logService = options.logService ?? new NullLogService();
		const authenticationSessions = options.authenticationSessions ?? [{ id: 'test-session', accessToken: 'token', scopes: [], account: { id: 'test-account', label: 'Test Account' } }];
		const authenticationTargets = options.authenticationTargets;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(ILogService, logService);
		instantiationService.stub(ILabelService, { getHostLabel: () => 'Test Host' });
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = null;
		}());
		instantiationService.stub(IAuthenticationService, {
			getOrActivateProviderIdForServer: async () => 'test-provider',
			getSessions: async () => {
				if (authenticationError) {
					throw authenticationError;
				}
				return authenticationSessions;
			},
		});
		instantiationService.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => true });
		instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
		instantiationService.stub(IAuthenticationMcpUsageService, {
			addAccountUsage: (_providerId, _accountName, _scopes, id, name) => authenticationTargets?.push({ id, name }),
		});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = null;
		}());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		const notificationService = new class extends TestNotificationService {
			override notify(notification: INotification): INotificationHandle {
				options.notifications?.push(`${notification.severity}:${notification.message}`);
				return super.notify(notification);
			}
		}();
		instantiationService.stub(INotificationService, notificationService);
		options.configure?.(instantiationService);
		return store.add(new TestAgentHostCustomizationService(instantiationService, logService, notificationService));
	}

	test('publishes MCP skill bundle identities and counts only for effective containers', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const skill = { type: CustomizationType.Skill as const, id: 'skill', uri: 'urn:peer:skill', name: 'review', enabled: true };
		const disabled: CustomizationEnablement[] = [{ kind: CustomizationEnablementKind.Session, enabled: false }];
		const target = new FakeTarget([
			mcpServer('no-skills', 'no-skills'),
			{ ...mcpServer('empty', 'empty'), children: [] },
			{ ...mcpServer('opaque/server', 'test-skills'), children: [skill] },
			{ ...mcpServer('disabled', 'disabled'), children: [skill], enablement: disabled },
			{
				type: CustomizationType.Plugin, id: 'plugin', uri: 'urn:peer:plugin', name: 'Plugin', children: [
					{ ...mcpServer('nested', 'nested'), children: [skill, { ...skill, id: 'second', enabled: false }] },
				]
			},
			{
				type: CustomizationType.Plugin, id: 'disabled-plugin', uri: 'urn:peer:disabled-plugin', name: 'Disabled Plugin', enablement: disabled, children: [
					{ ...mcpServer('disabled-nested', 'disabled-nested'), children: [skill] },
				]
			},
		]);
		sut.setTarget(session, target);
		assert.deepStrictEqual(sut.getMcpServers(session).map(server => ({ name: server.name, bundle: server.skillBundle })), [
			{ name: 'no-skills', bundle: undefined },
			{ name: 'empty', bundle: undefined },
			{ name: 'test-skills', bundle: { id: 'opaque/server', count: 1 } },
			{ name: 'disabled', bundle: undefined },
			{ name: 'nested', bundle: { id: 'nested', count: 2 } },
			{ name: 'disabled-nested', bundle: undefined },
		]);
	});

	test('backgrounds blocking servers through the required target operation', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const target = new FakeTarget([
			{ ...mcpServer('blocking', 'Blocking'), state: { kind: McpServerStatus.Starting, blocking: true } },
			{ ...mcpServer('background', 'Background'), state: { kind: McpServerStatus.Starting, blocking: false } },
		]);
		sut.setTarget(session, target);
		const servers = sut.getMcpServers(session);
		await servers[0].background?.();

		assert.deepStrictEqual({
			operations: target.operationLog,
			actions: servers.map(server => !!server.background),
		}, {
			operations: ['background:blocking'],
			actions: [true, false],
		});
	});

	test('distinguishes MCP servers waiting for plugin activation from disabled servers', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const plugin: PluginCustomization = {
			type: CustomizationType.Plugin, id: 'opaque-plugin', uri: 'urn:peer:plugin', name: 'Plugin',
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			load: { kind: CustomizationLoadStatus.Loading },
			_meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: true, repositorySupported: true }),
			children: [mcpServer('opaque-server', 'Server')],
		};
		const target = new FakeTarget([plugin]);
		sut.setTarget(session, target);
		const read = () => sut.getMcpServers(session).map(server => ({
			enabled: server.enabled,
			waitingForSessionStart: server.waitingForSessionStart,
		}));
		const pending = read();
		target.customizations = [{ ...plugin, children: [{ ...mcpServer('opaque-server', 'Server'), enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] }] }];
		const disabledServer = read();
		target.customizations = [{ ...plugin, _meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: false, repositorySupported: true }) }];
		const disabledPlugin = read();
		target.customizations = [{ ...plugin, _meta: undefined }];
		const withoutRuntimeMetadata = read();
		target.customizations = [{
			...plugin, load: { kind: CustomizationLoadStatus.Loaded },
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
			_meta: withRuntimePluginEnablement(undefined, { provider: 'other-provider', plugin: 'opaque-source', globalEnabled: true, effectiveEnabled: true, repositorySupported: true }),
		}];
		assert.deepStrictEqual({ pending, disabledServer, disabledPlugin, withoutRuntimeMetadata, ready: read() }, {
			pending: [{ enabled: false, waitingForSessionStart: true }],
			disabledServer: [{ enabled: false, waitingForSessionStart: undefined }],
			disabledPlugin: [{ enabled: false, waitingForSessionStart: undefined }],
			withoutRuntimeMetadata: [{ enabled: false, waitingForSessionStart: undefined }],
			ready: [{ enabled: true, waitingForSessionStart: undefined }],
		});
	});

	for (const authority of ['local', 'remote-test']) {
		test(`maps ordered ${authority} roots without changing workspace enablement URIs`, () => {
			const sut = createSut();
			const session = URI.parse('vscode-agent-session:///session-1');
			const roots = [URI.file('/workspace'), URI.file('/second workspace')];
			const hostRoots = roots.map(root => root.toString());
			const resourceUris = createAgentHostResourceUriMapper(authority);
			const target = new FakeTarget([mcpServer('server-1', 'Server One')], hostRoots[0], undefined, resourceUris, hostRoots);
			sut.setTarget(session, target);

			const clientRoots = sut.getClientWorkingDirectoryUris(session);
			sut.setCustomizationEnablement(session, 'server-1', undefined, CustomizationEnablementKind.Workspace, false);

			assert.deepStrictEqual({
				primaryRoot: sut.getWorkingDirectory(session),
				hostRoots: sut.getWorkingDirectories(session),
				clientRoots: clientRoots.map(root => root.toString()),
				roundTrip: clientRoots.map(root => resourceUris.toAgentHost(root).toString()),
				enablementChanges: target.enablementChanges,
			}, {
				primaryRoot: hostRoots[0],
				hostRoots,
				clientRoots: roots.map(root => resourceUris.fromAgentHost(root).toString()),
				roundTrip: hostRoots,
				enablementChanges: [{ rawId: 'server-1', enablement: [{ kind: CustomizationEnablementKind.Workspace, uri: hostRoots[0], enabled: false }] }],
			});
		});
	}

	test('returns no client roots when the session or working directories are missing', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const missingSessionRoots = sut.getClientWorkingDirectoryUris(session);
		sut.setTarget(session, new FakeTarget([]));

		assert.deepStrictEqual({ missingSessionRoots, emptyRoots: sut.getClientWorkingDirectoryUris(session) }, { missingSessionRoots: [], emptyRoots: [] });
	});

	test('dispatches complete enablement decisions and waits for host confirmation', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const target = new FakeTarget([mcpServer('server-1', 'Server One')]);
		confirmEnablementChanges(target);
		sut.setTarget(session, target);

		const [server] = sut.getMcpServers(session);
		await server.setEnabled(false);
		sut.setCustomizationEnablement(session, server.id, undefined, CustomizationEnablementKind.Global, true);

		assert.deepStrictEqual(target.enablementChanges, [
			{ rawId: 'server-1', enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] },
			{ rawId: 'server-1', enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }] },
		]);
	});

	for (const kind of agentHostConnectionKinds) {
		test(`maps host MCP sources including client-published plugin children (${kind.name})`, () => {
			const sut = createSut();
			const session = URI.parse('vscode-agent-session:///remote');
			const host = { ...mcpServer('host', 'Host'), uri: 'file:///workspace/.mcp.json' };
			const client = { ...mcpServer('client', 'Client'), uri: 'file:///client/.mcp.json' };
			const target = new FakeTarget([host, { type: CustomizationType.Plugin, id: 'client-plugin', uri: 'file:///client', name: 'Client Plugin', clientId: 'vscode', children: [client] }], 'file:///workspace', undefined, kind.resourceUris);
			sut.setTarget(session, target);
			sut.setCustomizationEnablement(session, host.id, undefined, CustomizationEnablementKind.Workspace, false);
			assert.deepStrictEqual({ sources: sut.getMcpServers(session).map(server => server.sourceUri?.toString()), enablement: target.enablementChanges }, {
				sources: [kind.toClient(URI.file('/workspace/.mcp.json')).toString(), kind.toClient(URI.file('/client/.mcp.json')).toString()],
				enablement: [{ rawId: host.id, enablement: [{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: false }] }],
			});
		});
	}

	for (const kind of agentHostConnectionKinds) {
		test(`decodes only own plugin identities for bundled MCP routing while mapping all host child sources (${kind.name})`, () => {
			const sut = createSut();
			const session = URI.parse('vscode-agent-session:///remote-bundle');
			const ownUri = kind.toClient(URI.file('/plugins/own')).toString();
			const own: PluginCustomization = {
				type: CustomizationType.Plugin, id: 'own', name: 'Own', uri: 'vscode-agent-host-file:///plugins/own', clientId: 'vscode',
				children: [{ ...mcpServer('own-server', 'Own Server'), uri: 'file:///cache/own/.mcp.json' }],
			};
			const foreign: PluginCustomization = { ...own, id: 'foreign', clientId: 'other-window', children: [{ ...mcpServer('foreign-server', 'Foreign Server'), uri: 'file:///cache/foreign/.mcp.json' }] };
			const lookups: string[] = [];
			const target = new FakeTarget([own, foreign], undefined, uri => { lookups.push(uri); return uri === ownUri; }, kind.resourceUris);
			sut.setTarget(session, target);
			assert.deepStrictEqual({
				servers: sut.getMcpServers(session).map(server => ({ source: server.sourceUri?.toString(), bundled: server.isClientBundled })),
				lookups,
				own: sut.getClientPluginUri(session, own)?.toString(),
				foreign: sut.getClientPluginUri(session, foreign),
			}, {
				servers: [
					{ source: kind.toClient(URI.file('/cache/own/.mcp.json')).toString(), bundled: true },
					{ source: kind.toClient(URI.file('/cache/foreign/.mcp.json')).toString(), bundled: false },
				],
				lookups: [ownUri], own: ownUri, foreign: undefined,
			});
		});
	}

	test('uses conforming host plugin and child targets verbatim without client identity hints', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const pluginId = 'peer plugin opaque target';
		const childId = 'peer child opaque target';
		const child: McpServerCustomization = {
			...mcpServer(childId, 'Server'),
			uri: 'peer-definition://tenant/child?version=19',
		};
		const plugin: Customization = {
			type: CustomizationType.Plugin, id: pluginId, uri: 'urn:peer:content:unrelated-root', name: 'Plugin', children: [child],
		};
		const target = new FakeTarget([plugin]);
		confirmEnablementChanges(target);
		sut.setTarget(session, target);
		sut.setCustomizationEnablement(session, plugin.id, undefined, CustomizationEnablementKind.Session, false);
		const [server] = sut.getMcpServers(session);
		await server.setEnabled(false);

		assert.deepStrictEqual({
			plugin: sut.getCustomizations(session).map(customization => ({ id: customization.id, uri: customization.uri })),
			child: { id: server.id, pluginId: server.pluginId, uri: server.sourceUri?.toString() },
			changes: target.enablementChanges,
		}, {
			plugin: [{ id: pluginId, uri: plugin.uri }],
			child: { id: `${session.authority}/${childId}`, pluginId, uri: URI.parse(child.uri).toString() },
			changes: [pluginId, childId].map(rawId => ({ rawId, enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] })),
		});
	});

	test('lists all pages of tools for an MCP server contributed by a plugin', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const channel = 'mcp://test-host/server-1';
		const tools: MCP.Tool[] = [
			{ name: 'first', title: 'First Tool', inputSchema: { type: 'object' } },
			{ name: 'second', description: 'Second tool', inputSchema: { type: 'object' } },
		];
		const calls: { channel: string; method: string; params: Record<string, unknown> | undefined }[] = [];
		const target = new FakeTarget([{
			type: CustomizationType.Plugin,
			id: 'plugin-1',
			uri: 'file:///plugin-1',
			name: 'Plugin One',
			children: [{ ...mcpServer('server-1', 'Server One'), state: { kind: McpServerStatus.Ready }, channel }],
		}]);
		target.handleMcpRequest = async (channel, method, params): Promise<MCP.ListToolsResult> => {
			calls.push({ channel, method, params });
			return params?.cursor ? { tools: [tools[1]] } : { tools: [tools[0]], nextCursor: 'page-2' };
		};
		sut.setTarget(session, target);

		const [server] = sut.getMcpServers(session);
		assert.deepStrictEqual({
			pluginId: server.pluginId,
			tools: await server.listTools!(),
			calls,
		}, {
			pluginId: 'plugin-1',
			tools,
			calls: [
				{ channel, method: 'tools/list', params: {} },
				{ channel, method: 'tools/list', params: { cursor: 'page-2' } },
			],
		});
	});

	test('dispatches enablement for an MCP server contributed by a plugin', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const server = mcpServer('server-1', 'Server One');
		const target = new FakeTarget([{
			type: CustomizationType.Plugin,
			id: 'plugin-1',
			uri: 'file:///plugin-1',
			name: 'Plugin One',
			children: [server],
		} as unknown as Customization]);
		sut.setTarget(session, target);

		const [pluginServer] = sut.getMcpServers(session);
		sut.setCustomizationEnablement(session, pluginServer.id, undefined, CustomizationEnablementKind.Global, false);

		assert.deepStrictEqual(target.enablementChanges, [
			{ rawId: 'server-1', enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }] },
		]);
	});

	test('derives client-bundled MCP server ownership from its plugin', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const server = mcpServer('server-1', 'Server One');
		const pluginUri = URI.parse('vscode-synced-customization:///agent-host-copilot').toString();
		const target = new FakeTarget([{
			type: CustomizationType.Plugin,
			id: 'plugin-1',
			uri: pluginUri,
			name: 'Synced',
			clientId: 'vscode',
			children: [server],
		} as unknown as Customization], undefined, (uri, serverName) => uri === pluginUri && serverName === 'Server One');
		sut.setTarget(session, target);

		const [pluginServer] = sut.getMcpServers(session);

		assert.strictEqual(pluginServer.isClientBundled, true);
	});

	test('maps host MCP sources and omits synthetic top-level sources', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const fileServer = mcpServer('file-server', 'File Server');
		const topLevelServer = { ...mcpServer('top-level-server', 'Top Level Server'), uri: 'mcp-top-level:/top-level-server' };
		const opaqueServer = { ...mcpServer('opaque-server', 'Opaque Server'), uri: 'agent-discovery://copilot/mcp#opaque' };
		const resourceUris = createAgentHostResourceUriMapper('remote.example');
		const wrappedOpaqueServer = { ...mcpServer('wrapped-opaque', 'Wrapped Opaque'), uri: resourceUris.fromAgentHost(URI.parse('agent-discovery://copilot/mcp#wrapped')).toString() };
		sut.setTarget(session, new FakeTarget([fileServer, topLevelServer, opaqueServer, wrappedOpaqueServer], undefined, undefined, resourceUris));

		const servers = sut.getMcpServers(session);

		assert.deepStrictEqual({
			sources: servers.map(server => server.sourceUri?.toString()),
			detailSources: servers.map(server => createInstalledMcpServerDetailInput({ type: 'session-server-item', server }).source?.uri.toString()),
		}, {
			sources: [resourceUris.fromAgentHost(URI.parse(fileServer.uri)).toString(), undefined, undefined, undefined],
			detailSources: [resourceUris.fromAgentHost(URI.parse(fileServer.uri)).toString(), undefined, undefined, undefined],
		});
	});

	test('preserves host-only MCP presentation metadata without requiring a source file', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const sources = ['user', 'workspace', 'plugin', 'builtin', 'managed', 'account'] as const;
		sut.setTarget(session, new FakeTarget(sources.map(source => ({
			...mcpServer(source, source),
			uri: `mcp-top-level:copilot:session-1:${source}`,
			_meta: withMcpServerDisplayNameMeta(withMcpServerSourceMeta(undefined, source), `${source} display`),
		}))));

		assert.deepStrictEqual(sut.getMcpServers(session).map(server => ({
			displayName: server.displayName, source: server.source, sourceUri: server.sourceUri,
		})), sources.map(source => ({ displayName: `${source} display`, source, sourceUri: undefined })));
	});

	test('exposes host-reported display names, source plugins and controlling settings only when the host publishes them', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		sut.setTarget(session, new FakeTarget([
			{ ...mcpServer('host-id-7f3a', 'catalog-entry-7f3a'), _meta: withMcpServerDisplayNameMeta(withMcpServerSourceMeta(undefined, 'managed'), 'Linear') },
			{ ...mcpServer('host-id-9c1e', 'computer-use'), _meta: withMcpServerSourcePluginMeta(withMcpServerSourceMeta(undefined, 'builtin'), 'computer-use') },
			mcpServer('host-id-2b4d', 'without-extension'),
			{ ...mcpServer('vscode-host-github', 'github-mcp-server'), _meta: withMcpServerControllingSettingMeta(withMcpServerSourceMeta(undefined, 'builtin'), 'chat.agentHost.githubMcpServer.enabled') },
			// A conforming non-VS Code host may bundle its own server under the same name without declaring a setting.
			{ ...mcpServer('urn:other-host:servers/0', 'github-mcp-server'), uri: 'https://other-host.example/servers/github', _meta: withMcpServerSourceMeta(undefined, 'builtin') },
		]));

		assert.deepStrictEqual(sut.getMcpServers(session).map(server => ({
			name: server.name, displayName: server.displayName, sourcePluginName: server.sourcePluginName, controllingSettingId: server.controllingSettingId,
		})), [
			{ name: 'catalog-entry-7f3a', displayName: 'Linear', sourcePluginName: undefined, controllingSettingId: undefined },
			{ name: 'computer-use', displayName: undefined, sourcePluginName: 'computer-use', controllingSettingId: undefined },
			{ name: 'without-extension', displayName: undefined, sourcePluginName: undefined, controllingSettingId: undefined },
			{ name: 'github-mcp-server', displayName: undefined, sourcePluginName: undefined, controllingSettingId: 'chat.agentHost.githubMcpServer.enabled' },
			{ name: 'github-mcp-server', displayName: undefined, sourcePluginName: undefined, controllingSettingId: undefined },
		]);
	});

	test('exposes the agent host configuration only for top-level servers configured there', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const configured = { type: 'http', url: 'http://localhost:2134' };
		const pluginServerConfiguration = { type: 'stdio', command: 'plugin-server' };
		const target = new class extends FakeTarget {
			readonly rootConfig = {
				schema: { type: 'object' as const, properties: {} },
				values: { mcpServers: { 'my-mcp-server-618d857f': configured, 'plugin-server': pluginServerConfiguration, 'not-an-object': 'http://localhost:2134' } },
			};
		}([
			{ ...mcpServer('added', 'my-mcp-server-618d857f'), uri: 'mcp-top-level:copilotcli:session-1:my-mcp-server-618d857f' },
			{ ...mcpServer('inherited', 'constructor'), uri: 'mcp-top-level:copilotcli:session-1:constructor' },
			{ ...mcpServer('malformed', 'not-an-object'), uri: 'mcp-top-level:copilotcli:session-1:not-an-object' },
			{ type: CustomizationType.Plugin, id: 'plugin-1', uri: 'file:///plugin-1', name: 'Plugin One', children: [mcpServer('plugin-child', 'plugin-server')] } as unknown as Customization,
		]);
		sut.setTarget(session, target);

		assert.deepStrictEqual(sut.getMcpServers(session).map(server => ({ name: server.name, hostConfiguration: server.hostConfiguration })), [
			{ name: 'my-mcp-server-618d857f', hostConfiguration: configured },
			{ name: 'constructor', hostConfiguration: undefined },
			{ name: 'not-an-object', hostConfiguration: undefined },
			{ name: 'plugin-server', hostConfiguration: undefined },
		]);
	});

	test('exposes host permissions only when their schema is writable', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const permissions = { allow: ['Mcp(server)'], deny: ['Write'], ask: ['Read'] };
		const configs: IAgentHostCustomizationTarget['rootConfig'][] = [
			undefined,
			{ schema: { type: 'object', properties: {} }, values: { permissions } },
			{ schema: { type: 'object', properties: { [SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions', readOnly: true } } }, values: { permissions } },
			{ schema: { type: 'object', properties: { [SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions', readOnly: false } } }, values: { permissions } },
			{ schema: { type: 'object', properties: { [SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' } } }, values: {} },
		];
		const results = configs.map(config => {
			sut.setTarget(session, new class extends FakeTarget {
				readonly rootConfig = config;
			}([]));
			return sut.getHostPermissions(session);
		});

		assert.deepStrictEqual(results, [undefined, undefined, undefined, permissions, { allow: [], deny: [] }]);
	});

	test('preserves global and session decisions when re-enabling workspace enablement', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const enablement: CustomizationEnablement[] = [
			{ kind: CustomizationEnablementKind.Global, enabled: false },
			{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: false },
			{ kind: CustomizationEnablementKind.Session, enabled: false },
		];
		const server = {
			...mcpServer('server-1', 'Server One'),
			enablement,
		};
		const target = new FakeTarget([server], 'file:///workspace');
		sut.setTarget(session, target);

		sut.setCustomizationEnablement(session, server.id, server.enablement, CustomizationEnablementKind.Workspace, true);

		assert.deepStrictEqual(target.enablementChanges, [{
			rawId: 'server-1',
			enablement: [
				{ kind: CustomizationEnablementKind.Session, enabled: false },
				{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true },
				{ kind: CustomizationEnablementKind.Global, enabled: false },
			],
		}]);
	});

	test('provides a stable diagnostics output channel id without creating a logger', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		sut.setTarget(session, new FakeTarget([mcpServer('server-1', 'Server One')]));

		const [first] = sut.getMcpServers(session);
		const [second] = sut.getMcpServers(session);

		assert.strictEqual(second.logOutputChannelId, first.logOutputChannelId);
	});

	function createMcpLogsSut(level: LogLevel, session = URI.parse('client-session://selection/opaque')) {
		const records: { level: LogLevel; message: string }[] = [];
		const loggerService = store.add(new class extends NullLoggerService {
			protected override doCreateLogger() {
				const logger = new class extends AbstractMessageLogger {
					protected override log(level: LogLevel, message: string): void {
						records.push({ level, message });
					}
				}();
				logger.setLevel(level);
				return logger;
			}
		}());
		const sut = createSut(undefined, { configure: instantiation => instantiation.stub(ILoggerService, loggerService) });
		const logs = store.add(new Emitter<OtlpExportLogsParams>());
		const available = observableValue('mcpLogsConnectionAvailable', true);
		const operations: string[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override readonly onDidReceiveOtlpLogs = logs.event;
			override readonly connectionAvailable = available;
			override async subscribeStateless(resource: URI): Promise<void> {
				operations.push(`subscribe:${resource.toString()}`);
			}
			override unsubscribe(resource: URI): void {
				operations.push(`unsubscribe:${resource.toString()}`);
			}
		}();
		const servers = ['first', 'second'].map(id => ({
			...mcpServer(id, id),
			_meta: { [MCP_SERVER_LOGS_META_KEY]: `other-logs://tenant/${id}%20diagnostics/{level}?opaque=value` },
		}));
		const target = new FakeTarget(servers);
		target.connection = connection;
		sut.setTarget(session, target);
		const emit = (channel: string, ...entries: { severityNumber: number; body: string }[]) => logs.fire({
			channel,
			payload: {
				resourceLogs: [{
					scopeLogs: [{
						logRecords: entries.map(entry => ({
							severityNumber: entry.severityNumber, body: { stringValue: entry.body },
						}))
					}]
				}]
			},
		});
		return { sut, session, target, servers, loggerService, available, operations, records, emit, logs };
	}

	test('lazily subscribes revealed MCP diagnostics and routes only owned channels at their severity', async () => {
		const { sut, session, loggerService, operations, records, emit } = createMcpLogsSut(LogLevel.Info);
		const [first] = sut.getMcpServers(session);
		const beforeReveal = [...operations];
		await sut.showMcpServerLog(session, first.id);
		sut.getMcpServers(session);
		sut.getMcpServers(session);
		emit('other-logs://tenant/second%20diagnostics/info?opaque=value', { severityNumber: 17, body: 'rpc:unowned' });
		emit('other-logs://tenant/first diagnostics/info?opaque=value',
			{ severityNumber: 1, body: 'rpc:filtered' },
			{ severityNumber: 13, body: 'rpc:warning' },
			{ severityNumber: 17, body: 'rpc:error' });
		assert.deepStrictEqual({
			beforeReveal,
			operations,
			records: records.filter(record => record.message.startsWith('rpc:')),
			level: loggerService.getLogger(first.logOutputChannelId!)?.getLevel(),
		}, {
			beforeReveal: [],
			operations: ['subscribe:other-logs://tenant/first%20diagnostics/info?opaque%3Dvalue'],
			records: [{ level: LogLevel.Warning, message: 'rpc:warning' }, { level: LogLevel.Error, message: 'rpc:error' }],
			level: LogLevel.Info,
		});
	});

	test('eager MCP diagnostics follow logger levels, reconnect and server/session teardown', () => {
		const { sut, session, target, servers, loggerService, available, operations, logs } = createMcpLogsSut(LogLevel.Debug);
		const [first] = sut.getMcpServers(session);
		const logger = loggerService.getLogger(first.logOutputChannelId!)!;
		logger.setLevel(LogLevel.Trace);
		logger.setLevel(LogLevel.Info);
		logger.setLevel(LogLevel.Debug);
		logger.setLevel(LogLevel.Off);
		logger.setLevel(LogLevel.Debug);
		available.set(false, undefined);
		available.set(true, undefined);
		sut.updateTarget(target, [servers[1]]);
		sut.disposeMcpDiagnostics(session);
		assert.deepStrictEqual({ operations, listening: logs.hasListeners(), registered: [...loggerService.getRegisteredLoggers()].length }, {
			operations: [
				'subscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'subscribe:other-logs://tenant/second%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'subscribe:other-logs://tenant/first%20diagnostics/trace?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/first%20diagnostics/trace?opaque%3Dvalue',
				'subscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'subscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/second%20diagnostics/debug?opaque%3Dvalue',
				'subscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'subscribe:other-logs://tenant/second%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/first%20diagnostics/debug?opaque%3Dvalue',
				'unsubscribe:other-logs://tenant/second%20diagnostics/debug?opaque%3Dvalue',
			],
			listening: false,
			registered: 0,
		});
	});

	test('eager MCP diagnostics share duplicate server subscriptions and keep replayed times', () => {
		const { sut, session, target, operations, records, logs } = createMcpLogsSut(LogLevel.Debug);
		const template = 'other-logs://tenant/shared/{level}';
		const declared = { ...mcpServer('declared', 'shared'), _meta: { [MCP_SERVER_LOGS_META_KEY]: template } };
		const live = { ...mcpServer('live', 'shared'), _meta: { [MCP_SERVER_LOGS_META_KEY]: template } };
		const plugin: PluginCustomization = { type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin', load: { kind: CustomizationLoadStatus.Loaded }, children: [declared] };
		sut.updateTarget(target, [plugin, live]);
		sut.getMcpServers(session);
		sut.updateTarget(target, [plugin]);
		logs.fire({
			channel: 'other-logs://tenant/shared/debug',
			payload: { resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: '1000000', severityNumber: 9, body: { stringValue: 'rpc:replayed' } }] }] }] },
		});
		const beforeTeardown = [...operations];
		sut.disposeMcpDiagnostics(session);
		assert.deepStrictEqual({ beforeTeardown, operations, records: records.filter(record => record.message.includes('rpc:')) }, {
			beforeTeardown: ['subscribe:other-logs://tenant/shared/debug'],
			operations: ['subscribe:other-logs://tenant/shared/debug', 'unsubscribe:other-logs://tenant/shared/debug'],
			records: [{ level: LogLevel.Info, message: '[1970-01-01T00:00:00.001Z] rpc:replayed' }],
		});
	});

	test('revealed MCP diagnostics survive transient loading snapshots', async () => {
		const { sut, session, target, operations } = createMcpLogsSut(LogLevel.Info);
		const declared = { ...mcpServer('declared', 'declared'), _meta: { [MCP_SERVER_LOGS_META_KEY]: 'other-logs://tenant/declared/{level}' } };
		const plugin: PluginCustomization = { type: CustomizationType.Plugin, id: 'plugin', uri: 'file:///plugin', name: 'Plugin', load: { kind: CustomizationLoadStatus.Loaded }, children: [declared] };
		sut.updateTarget(target, [plugin]);
		await sut.showMcpServerLog(session, sut.getMcpServers(session)[0].id);
		sut.updateTarget(target, [{ ...plugin, load: { kind: CustomizationLoadStatus.Loading }, children: undefined }]);
		sut.updateTarget(target, [plugin]);
		assert.deepStrictEqual(operations, ['subscribe:other-logs://tenant/declared/info']);
	});

	test('Show Output retains the runtime error reported before the server recovered', async () => {
		const { sut, session, target, records } = createMcpLogsSut(LogLevel.Info, URI.parse('agent-host-copilotcli:///session'));
		const server = mcpServer('opaque/server', 'context7');
		const message = 'The server returned HTTP 503.';
		target.customizations = [{ ...server, state: { kind: McpServerStatus.Error, error: { errorType: 'mcp-server-failed', message } } }];
		const [failed] = sut.getMcpServers(session);
		sut.updateTarget(target, [{ ...server, state: { kind: McpServerStatus.Ready } }]);
		await sut.showMcpServerLog(session, failed.id);
		assert.deepStrictEqual(records, [
			{ level: LogLevel.Error, message: `Server 'context7' failed: ${message}` },
			{ level: LogLevel.Info, message: `Server 'context7' is running` },
		]);
	});

	test('MCP diagnostics without advertised logs retain state-only output', async () => {
		const { sut, session, target, operations, records } = createMcpLogsSut(LogLevel.Debug);
		target.customizations = [mcpServer('first', 'first')];
		const [first] = sut.getMcpServers(session);
		await sut.showMcpServerLog(session, first.id);
		sut.updateTarget(target, [{ ...mcpServer('first', 'first'), state: { kind: McpServerStatus.Ready } }]);
		assert.deepStrictEqual({ operations, records }, {
			operations: [],
			records: [
				{ level: LogLevel.Info, message: `Server 'first' is stopped` },
				{ level: LogLevel.Info, message: `Server 'first' is running` },
			],
		});
	});

	test('surfaces the host-published winning disabled reason for MCP servers', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		sut.setTarget(session, new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			enablement: [
				{ kind: CustomizationEnablementKind.Session, enabled: false },
				{ kind: CustomizationEnablementKind.Global, enabled: true },
			],
		}]));

		const [server] = sut.getMcpServers(session);

		assert.deepStrictEqual({
			enabled: server.enabled,
			disabledReason: server.disabledReason,
		}, {
			enabled: false,
			disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Session },
		});
	});

	test('reports silent MCP authentication until no authorized session is found', async () => {
		const readStatus = captureStatus();
		const sut = createSut(undefined, { authenticationSessions: [] });
		const session = URI.parse('vscode-agent-session:///session-1');
		sut.setTarget(session, new FakeTarget([
			{
				...mcpServer('server-1', 'Server One'),
				state: {
					kind: McpServerStatus.AuthRequired,
					reason: McpAuthRequiredReason.Required,
					resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
				},
			},
			{ ...mcpServer('server-2', 'Server Two'), state: { kind: McpServerStatus.Ready } },
		]));
		const changed = Event.toPromise(sut.onDidChangeCustomizations);
		const before = sut.getMcpServers(session).map(server => server.authenticating);
		await changed;

		assert.deepStrictEqual({
			before,
			after: sut.getMcpServers(session).map(server => server.authenticating),
			status: readStatus(),
		}, {
			before: [true, false],
			after: [false, false],
			status: '',
		});
	});

	test('stops silent MCP authentication when the unchanged challenge returns after an unobserved restart', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const authRequired = () => [{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired as const,
				reason: McpAuthRequiredReason.InsufficientScope,
				resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
				requiredScopes: ['notifications'],
			},
		}];
		const initialTarget = new FakeTarget(authRequired());
		sut.setTarget(session, initialTarget);
		const changed = Event.toPromise(sut.onDidChangeCustomizations);
		const beforeForward = sut.getMcpServers(session)[0].authenticating;
		await changed;
		const afterForward = sut.getMcpServers(session)[0].authenticating;

		sut.publishTarget(session, new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			state: { kind: McpServerStatus.Starting, blocking: true },
		}]));

		const rejectedTarget = new FakeTarget(authRequired());
		sut.publishTarget(session, rejectedTarget);
		const afterRejection = sut.getMcpServers(session)[0].authenticating;
		await timeout(0);

		assert.deepStrictEqual({
			beforeForward,
			afterForward,
			afterRejection,
			initialAuthenticationCalls: initialTarget.authenticateCalls.length,
			rejectedAuthenticationCalls: rejectedTarget.authenticateCalls.length,
		}, {
			beforeForward: true,
			afterForward: true,
			afterRejection: false,
			initialAuthenticationCalls: 1,
			rejectedAuthenticationCalls: 0,
		});
	});

	test('retries silent MCP authentication when resource name changes after restart', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const authRequired = (resourceName?: string) => [{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired as const,
				reason: McpAuthRequiredReason.InsufficientScope,
				resource: {
					resource: 'https://mcp.example.com',
					resource_name: resourceName,
					authorization_servers: ['https://auth.example.com'],
					scopes_supported: ['read'],
				},
			},
		}];
		const initialTarget = new FakeTarget(authRequired());
		sut.setTarget(session, initialTarget);
		let changed = Event.toPromise(sut.onDidChangeCustomizations);
		sut.getMcpServers(session);
		await changed;

		sut.publishTarget(session, new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			state: { kind: McpServerStatus.Starting, blocking: true },
		}]));

		const changedTarget = new FakeTarget(authRequired('GitHub MCP Server'));
		sut.publishTarget(session, changedTarget);
		changed = Event.toPromise(sut.onDidChangeCustomizations);
		const afterMetadataChange = sut.getMcpServers(session)[0].authenticating;
		await changed;

		assert.deepStrictEqual({
			afterMetadataChange,
			initialScopes: initialTarget.authenticateCalls.map(call => call.scopes),
			changedScopes: changedTarget.authenticateCalls.map(call => call.scopes),
		}, {
			afterMetadataChange: true,
			initialScopes: [['read']],
			changedScopes: [[]],
		});
	});

	test('retries silent MCP authentication when the host republishes changed auth metadata', async () => {
		const sut = createSut(undefined, { authenticationSessions: [] });
		const session = URI.parse('vscode-agent-session:///session-1');
		const authRequired = (authorizationServer: string) => [{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired as const,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.example.com', authorization_servers: [authorizationServer] },
			},
		}];
		sut.setTarget(session, new FakeTarget(authRequired('https://auth.example.com')));
		let changed = Event.toPromise(sut.onDidChangeCustomizations);
		sut.getMcpServers(session);
		await changed;
		const afterFirstAttempt = sut.getMcpServers(session)[0].authenticating;

		sut.setTarget(session, new FakeTarget(authRequired('https://rotated-auth.example.com')));
		changed = Event.toPromise(sut.onDidChangeCustomizations);
		const afterRepublish = sut.getMcpServers(session)[0].authenticating;
		await changed;

		assert.deepStrictEqual({
			afterFirstAttempt,
			afterRepublish,
			afterSecondAttempt: sut.getMcpServers(session)[0].authenticating,
		}, {
			afterFirstAttempt: false,
			afterRepublish: true,
			afterSecondAttempt: false,
		});
	});

	test('targets the advertised backend session and distinct customization ids for servers sharing a resource', async () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///frontend-session');
		const servers: McpServerCustomization[] = ['opaque/account-a/server', 'urn:example:mcp:account-b'].map(id => ({
			...mcpServer(id, 'Slack'),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.slack.com', authorization_servers: ['https://auth.example.com'] },
				requiredScopes: ['read'],
			},
		}));
		const target = new FakeTarget(servers);
		target.onAuthenticate = request => queueMicrotask(() => sut.updateTarget(target, target.customizations.map(customization =>
			customization.type === CustomizationType.McpServer && isMcpServerAuthenticateTarget(request.target) && customization.id === request.target.customizationId
				? { ...customization, state: { kind: McpServerStatus.Ready } }
				: customization)));
		sut.setTarget(session, target);
		const results: boolean[] = [];
		for (const server of servers) {
			results.push(await sut.authenticateMcpServer(session, server.id));
		}
		assert.deepStrictEqual({ results, requests: target.authenticateCalls }, {
			results: [true, true],
			requests: servers.map(server => ({
				target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: server.id },
				resource: 'https://mcp.slack.com',
				scopes: ['read'],
				token: 'token',
			})),
		});
	});

	test('starts an unchanged auth-required server before forwarding root authentication results and reports success once it restarts', async () => {
		const authenticationTargets: Array<{ id: string; name: string }> = [];
		const notifications: string[] = [];
		const sut = createSut(undefined, { authenticationTargets, notifications });
		const session = URI.parse('vscode-agent-session:///session-1');
		const authRequired: McpServerCustomization = {
			...mcpServer('server-1', 'Server One'),
			_meta: withMcpServerDisplayNameMeta(undefined, 'Connector One'),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
			},
		};
		const target = new FakeTarget([authRequired]);
		target.onAuthenticate = () => queueMicrotask(() => sut.updateTarget(target, [{ ...authRequired, state: { kind: McpServerStatus.Starting } }]));
		sut.setTarget(session, target);

		const firstAuthentication = await sut.authenticateMcpServer(session, 'server-1');
		sut.updateTarget(target, [authRequired]);
		target.authenticateResult = {};
		const secondAuthentication = await sut.authenticateMcpServer(session, 'server-1');
		sut.updateTarget(target, [authRequired]);

		assert.deepStrictEqual({
			authentication: [firstAuthentication, secondAuthentication],
			startCalls: target.startCalls,
			operationLog: target.operationLog,
			authenticateCalls: target.authenticateCalls,
			authenticationTargets,
			notifications,
		}, {
			authentication: [true, true],
			startCalls: ['server-1', 'server-1'],
			operationLog: ['start', 'authenticate', 'start', 'authenticate'],
			authenticateCalls: [
				{ target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: 'server-1' }, resource: 'https://mcp.example.com', scopes: [], token: 'token' },
				{ target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: 'server-1' }, resource: 'https://mcp.example.com', scopes: [], token: 'token' },
			],
			authenticationTargets: [
				{ id: 'agent-host-mcp:/Server%20One/https%3A%2F%2Fmcp.example.com', name: 'Connector One (Connector)' },
				{ id: 'agent-host-mcp:/Server%20One/https%3A%2F%2Fmcp.example.com', name: 'Connector One (Connector)' },
			],
			notifications: [],
		});

		target.startError = new Error('start failed');
		const failedAuthentication = await sut.authenticateMcpServer(session, 'server-1');
		assert.deepStrictEqual({
			failedAuthentication,
			operationLog: target.operationLog,
			authenticateCalls: target.authenticateCalls,
			notifications,
		}, {
			failedAuthentication: false,
			operationLog: ['start', 'authenticate', 'start', 'authenticate', 'start'],
			authenticateCalls: [
				{ target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: 'server-1' }, resource: 'https://mcp.example.com', scopes: [], token: 'token' },
				{ target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: 'server-1' }, resource: 'https://mcp.example.com', scopes: [], token: 'token' },
			],
			notifications: [`${Severity.Error}:Unable to sign in to Connector One (Connector): start failed`],
		});
	});

	test('does not report success when a forwarded MCP token leaves the server asking for the same authentication', async () => {
		const sut = createSut();
		sut.setMcpAuthenticationVerificationTimeout(0);
		const session = URI.parse('vscode-agent-session:///session-1');
		const target = new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
			},
		}]);
		sut.setTarget(session, target);

		assert.deepStrictEqual({
			result: await sut.authenticateMcpServer(session, 'server-1'),
			tokens: target.authenticateCalls.map(call => call.resource),
		}, { result: false, tokens: ['https://mcp.example.com'] });
	});

	suite('Copilot Connector servers', () => {
		const connectorUrl = 'https://api.github.com/copilot-connectors/api/v1/connectors/workiqmcp/mcp';
		const connectorAuthRequired = (meta: Record<string, unknown> | undefined): McpServerCustomization => ({
			...mcpServer('workiq', 'connector-workiq'),
			...(meta ? { _meta: meta } : {}),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.InsufficientScope,
				resource: { resource: connectorUrl, resource_name: 'connector-workiq', authorization_servers: ['https://github.com/login/oauth'] },
				requiredScopes: ['write:plugin_gateway_connections'],
			},
		});
		const fullScopeSession: AuthenticationSession = {
			id: 'connector-session', accessToken: 'connector-token', scopes: ['read:user', 'user:email', 'write:plugin_gateway_connections'], account: { id: 'test-account', label: 'Test Account' },
		};

		class ConnectorConfigurationService extends TestConfigurationService {
			constructor(
				configuration: Record<string, unknown>,
				private readonly _updateValueError?: Error,
				private readonly _policyLocked?: boolean,
			) {
				super(configuration);
			}

			override inspect<T>(key: string): IConfigurationValue<T> {
				return { ...super.inspect<T>(key), policyValue: this._policyLocked ? false as T : undefined };
			}

			override updateValue(key: string, value: unknown): Promise<void> {
				if (this._updateValueError) {
					return Promise.reject(this._updateValueError);
				}
				return this.setUserConfiguration(key, value);
			}
		}

		function createConnectorSut(onRefresh: (sut: TestAgentHostCustomizationService) => Promise<void> | void, options: { readonly authorizationError?: Error; readonly catalogStatus?: Pick<ICopilotConnector, 'connectionStatus' | 'connectionStatusDetail'>; readonly connectError?: Error; readonly blocked?: { readonly step: 'authorize' | 'refresh' | 'connect'; readonly reached: DeferredPromise<void>; readonly resume: DeferredPromise<void> }; readonly authenticationSessions?: AuthenticationSession[]; readonly connectorsConfiguration?: TestConfigurationService; readonly promptPick?: 'enable' | 'dismiss' } = {}) {
			// The Connector service waits on work that does not observe the caller's token, such as session reconciliation.
			const block = async (step: 'authorize' | 'refresh' | 'connect') => {
				if (options.blocked?.step === step) {
					options.blocked.reached.complete();
					await options.blocked.resume.p;
				}
			};
			const operations: string[] = [];
			const notifications: string[] = [];
			const prompts: { severity: Severity; message: string; choices: string[] }[] = [];
			const logs: string[] = [];
			const sut: TestAgentHostCustomizationService = createSut(undefined, {
				authenticationSessions: options.authenticationSessions ?? [fullScopeSession],
				logService: new RecordingLogService(logs),
				configure: instantiationService => {
					instantiationService.stub(IConfigurationService, options.connectorsConfiguration ?? new TestConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true }));
					instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
						override notify(notification: INotification): INotificationHandle {
							notifications.push(`${notification.severity}:${notification.message}`);
							return new class extends mock<INotificationHandle>() { }();
						}
						override prompt(severity: Severity, message: string, choices: IPromptChoice[], promptOptions?: IPromptOptions): INotificationHandle {
							prompts.push({ severity, message, choices: choices.map(choice => choice.label) });
							if (options.promptPick === 'enable') {
								void choices[0].run();
							} else {
								promptOptions?.onCancel?.();
							}
							return new class extends mock<INotificationHandle>() { }();
						}
						override error(message: NotificationMessage | NotificationMessage[]): void {
							const messages = Array.isArray(message) ? message : [message];
							for (const entry of messages) {
								notifications.push(`${Severity.Error}:${entry instanceof Error ? entry.message : String(entry)}`);
							}
						}
					}());
					instantiationService.stub(ICopilotConnectorsService, new class extends mock<ICopilotConnectorsService>() {
						override async authorize(): Promise<AuthenticationSession> {
							operations.push('authorize');
							if (options.authorizationError) {
								throw options.authorizationError;
							}
							await block('authorize');
							return fullScopeSession;
						}
						override async refresh(): Promise<readonly ICopilotConnector[]> {
							await block('refresh');
							return [upcastPartial<ICopilotConnector>({ name: 'workiqmcp', ...(options.catalogStatus ?? { connectionStatus: 'connected' }) })];
						}
						override async connect(name: string): Promise<void> {
							operations.push(`connect:${name}`);
							if (options.connectError) {
								throw options.connectError;
							}
							await block('connect');
						}
						override async refreshAgentHostSessions(connectorName?: string): Promise<void> {
							operations.push(`refresh:${connectorName}`);
							await onRefresh(sut);
						}
					}());
				},
			});
			return { sut, operations, notifications, prompts, logs };
		}

		test('signs in through Connector authorization by published Connector name and forwards no MCP token', async () => {
			const readStatus = captureStatus();
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, notifications } = createConnectorSut(sut => {
				sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Starting } }]);
				sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Ready } }]);
			});
			sut.setTarget(session, target);
			const silent = sut.getMcpServers(session).map(server => ({ authenticating: server.authenticating, connectorName: server.connectorName }));
			target.onAuthenticate = request => operations.push(`authenticate:${request.resource}`);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ silent, result, status: readStatus(), operations, starts: target.startCalls, tokens: target.authenticateCalls.map(call => [call.resource, call.token]), notifications }, {
				silent: [{ authenticating: false, connectorName: 'workiqmcp' }],
				result: true,
				status: 'Authenticated connector-workiq.',
				operations: ['authorize', 'authenticate:https://api.github.com', 'refresh:workiqmcp'],
				starts: [],
				tokens: [['https://api.github.com', 'connector-token']],
				notifications: [],
			});
		});

		for (const release of ['timeout', 'disposal'] as const) {
			test(`releases Sign In on ${release} while the Connector refresh is still pending`, async () => {
				const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
				const session = URI.parse('vscode-agent-session:///session-1');
				const target = new FakeTarget([connectorAuthRequired(meta)]);
				const refreshStarted = new DeferredPromise<void>();
				const { sut, operations, notifications } = createConnectorSut(() => {
					refreshStarted.complete();
					return new Promise<void>(() => { /* never settles */ });
				});
				sut.setTarget(session, target);
				sut.setMcpAuthenticationVerificationTimeout(release === 'timeout' ? 0 : 60_000);

				const signIn = sut.authenticateMcpServer(session, 'workiq');
				await refreshStarted.p;
				if (release === 'disposal') {
					sut.dispose();
				}
				assert.deepStrictEqual({ result: await signIn, operations, notifications }, {
					result: false,
					operations: ['authorize', 'refresh:workiqmcp'],
					notifications: [],
				});
			});
		}

		test('reports an actionable failure when the Connector asks for the same authorization again', async () => {
			const readStatus = captureStatus();
			const meta = withMcpServerConnectorNameMeta(withMcpServerDisplayNameMeta(undefined, 'Work IQ'), 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, notifications } = createConnectorSut(sut => {
				sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Starting } }]);
				sut.updateTarget(target, [connectorAuthRequired(meta)]);
			});
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, status: readStatus(), operations, tokens: target.authenticateCalls.map(call => call.resource), notifications }, {
				result: false,
				status: 'Authenticating Work IQ (Connector)...',
				operations: ['authorize', 'refresh:workiqmcp'],
				tokens: ['https://api.github.com'],
				notifications: [`${Severity.Warning}:Work IQ (Connector) still cannot access Copilot connectors. Authorize Copilot connectors with the same GitHub account that you use for GitHub Copilot, then sign in again.`],
			});
		});

		for (const cancelled of [false, true]) {
			test(`announces Connector authorization ${cancelled ? 'cancellation' : 'errors through one notification'}`, async () => {
				const readStatus = captureStatus();
				const session = URI.parse('vscode-agent-session:///session-1');
				const target = new FakeTarget([connectorAuthRequired(withMcpServerConnectorNameMeta(undefined, 'workiqmcp'))]);
				const { sut, operations, notifications } = createConnectorSut(() => assert.fail('Must not refresh after failed authorization'), { authorizationError: cancelled ? new CancellationError() : new Error('Sign-in failed') });
				sut.setTarget(session, target);

				assert.deepStrictEqual({ result: await sut.authenticateMcpServer(session, 'workiq'), status: readStatus(), operations, notifications }, {
					result: false,
					status: cancelled ? 'Authentication for connector-workiq was cancelled.' : 'Authenticating connector-workiq...',
					operations: ['authorize'],
					notifications: cancelled ? [] : [`${Severity.Error}:Could not authorize Copilot connectors for connector-workiq: Sign-in failed`],
				});
			});
		}

		test('authenticates a built-in GitHub MCP server whose step-up challenge echoes the Connector scope with an MCP token', async () => {
			const requiredScopes = ['read:user', 'user:email', 'write:plugin_gateway_connections', 'repo'];
			const stepUpSession: AuthenticationSession = { id: 'step-up', accessToken: 'step-up-token', scopes: requiredScopes, account: { id: 'test-account', label: 'Test Account' } };
			const gitHubMcp: McpServerCustomization = {
				...mcpServer('github', 'github-mcp-server'),
				_meta: withMcpServerSourceMeta(undefined, 'builtin'),
				state: {
					kind: McpServerStatus.AuthRequired,
					reason: McpAuthRequiredReason.InsufficientScope,
					resource: { resource: 'https://api.githubcopilot.com/mcp/', resource_name: 'GitHub MCP Server', authorization_servers: ['https://github.com/login/oauth'] },
					requiredScopes,
				},
			};
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([gitHubMcp]);
			const { sut, operations, notifications } = createConnectorSut(() => { }, { authenticationSessions: [stepUpSession] });
			target.onAuthenticate = () => queueMicrotask(() => sut.updateTarget(target, [{ ...gitHubMcp, state: { kind: McpServerStatus.Ready } }]));
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'github');
			const [server] = sut.getMcpServers(session);
			assert.deepStrictEqual({ connectorName: server.connectorName, result, operations, starts: target.startCalls, tokens: target.authenticateCalls.map(call => [call.resource, call.scopes, call.token]), notifications }, {
				connectorName: undefined,
				result: true,
				operations: [],
				starts: ['github'],
				tokens: [['https://api.githubcopilot.com/mcp/', requiredScopes, 'step-up-token']],
				notifications: [],
			});
		});

		test('logs a cancelled Connector authorization without notifying', async () => {
			const meta = withMcpServerConnectorNameMeta(withMcpServerDisplayNameMeta(undefined, 'Work IQ'), 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, notifications, logs } = createConnectorSut(() => { }, { authorizationError: new CancellationError() });
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, operations, tokens: target.authenticateCalls, notifications, logs }, {
				result: false,
				operations: ['authorize'],
				tokens: [],
				notifications: [],
				logs: ['info:[AgentHost] Copilot Connector authorization for Work IQ (Connector) was cancelled'],
			});
		});

		test('offers to enable Copilot connectors when sign-in is disabled by the setting', async () => {
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const configuration = new ConnectorConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: false });
			const { sut, operations, prompts, notifications } = createConnectorSut(sut => {
				sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Ready } }]);
			}, { connectorsConfiguration: configuration, promptPick: 'enable' });
			sut.setTarget(session, target);
			target.onAuthenticate = request => operations.push(`authenticate:${request.resource}`);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, operations, prompts, enabled: configuration.getValue(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled), notifications }, {
				result: true,
				operations: ['authorize', 'authenticate:https://api.github.com', 'refresh:workiqmcp'],
				prompts: [{ severity: Severity.Warning, message: 'connector-workiq requires Copilot connectors, but Copilot connectors are disabled.', choices: ['Enable Copilot Connectors'] }],
				enabled: true,
				notifications: [],
			});
		});

		test('cancels the Connector sign-in when the enable prompt is dismissed', async () => {
			const readStatus = captureStatus();
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, prompts, notifications } = createConnectorSut(() => assert.fail('Must not authorize after a dismissed prompt'), {
				connectorsConfiguration: new ConnectorConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: false }),
				promptPick: 'dismiss',
			});
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, status: readStatus(), operations, prompts, notifications }, {
				result: false,
				status: 'Authentication for connector-workiq was cancelled.',
				operations: [],
				prompts: [{ severity: Severity.Warning, message: 'connector-workiq requires Copilot connectors, but Copilot connectors are disabled.', choices: ['Enable Copilot Connectors'] }],
				notifications: [],
			});
		});

		test('reports a failed connectors enablement write and cancels the sign-in', async () => {
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, prompts, notifications } = createConnectorSut(() => assert.fail('Must not authorize after a failed write'), {
				connectorsConfiguration: new ConnectorConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: false }, new Error('Read-only settings')),
				promptPick: 'enable',
			});
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, operations, prompts, notifications }, {
				result: false,
				operations: [],
				prompts: [{ severity: Severity.Warning, message: 'connector-workiq requires Copilot connectors, but Copilot connectors are disabled.', choices: ['Enable Copilot Connectors'] }],
				notifications: [`${Severity.Error}:Read-only settings`],
			});
		});

		test('explains the policy restriction without an enable action when connectors are locked off', async () => {
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([connectorAuthRequired(meta)]);
			const { sut, operations, prompts, notifications, logs } = createConnectorSut(() => assert.fail('Must not authorize when the setting is locked off'), {
				connectorsConfiguration: new ConnectorConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: false }, undefined, true),
			});
			sut.setTarget(session, target);

			const result = await sut.authenticateMcpServer(session, 'workiq');
			assert.deepStrictEqual({ result, operations, prompts, notifications, logs }, {
				result: false,
				operations: [],
				prompts: [],
				notifications: [`${Severity.Warning}:connector-workiq requires Copilot connectors, but Copilot connectors are disabled by your organization's policy.`],
				logs: ['info:[AgentHost] Copilot Connector authorization for connector-workiq was blocked by policy'],
			});
		});

		for (const failure of [undefined, new Error('Consent failed'), new CancellationError()]) {
			test(`connects a Connector the catalog reports as needing reconnection before refreshing its session (${failure ? failure.name : 'success'})`, async () => {
				const meta = withMcpServerConnectorNameMeta(withMcpServerDisplayNameMeta(undefined, 'Work IQ'), 'workiqmcp');
				const session = URI.parse('vscode-agent-session:///session-1');
				const target = new FakeTarget([connectorAuthRequired(meta)]);
				const { sut, operations, notifications } = createConnectorSut(sut => {
					sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Starting } }]);
					sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Ready } }]);
				}, { catalogStatus: { connectionStatus: 'error', connectionStatusDetail: 'reconnect_required' }, connectError: failure });
				sut.setTarget(session, target);
				target.onAuthenticate = request => operations.push(`authenticate:${request.resource}`);

				assert.deepStrictEqual({ result: await sut.authenticateMcpServer(session, 'workiq'), operations, notifications }, {
					result: !failure,
					operations: failure ? ['authorize', 'connect:workiqmcp'] : ['authorize', 'connect:workiqmcp', 'authenticate:https://api.github.com', 'refresh:workiqmcp'],
					notifications: failure && !(failure instanceof CancellationError) ? [`${Severity.Error}:Could not authorize Copilot connectors for Work IQ (Connector): Consent failed`] : [],
				});
			});
		}

		test('connects a Connector again in the catalog states the Connectors page repairs by connecting, and in no other', async () => {
			const meta = withMcpServerConnectorNameMeta(undefined, 'workiqmcp');
			const session = URI.parse('vscode-agent-session:///session-1');
			const connects: Record<string, boolean> = {};
			const catalogStatuses: Pick<ICopilotConnector, 'connectionStatus' | 'connectionStatusDetail'>[] = [
				{ connectionStatus: 'error', connectionStatusDetail: 'sign_in_required' },
				{ connectionStatus: 'error', connectionStatusDetail: 'review_required' },
				{ connectionStatus: 'error', connectionStatusDetail: 'retryable_error' },
				{ connectionStatus: 'not_connected' },
				{ connectionStatus: 'error', connectionStatusDetail: 'unavailable' },
				{ connectionStatus: 'unknown' },
			];
			for (const catalogStatus of catalogStatuses) {
				const target = new FakeTarget([connectorAuthRequired(meta)]);
				const { sut, operations } = createConnectorSut(sut => sut.updateTarget(target, [{ ...connectorAuthRequired(meta), state: { kind: McpServerStatus.Ready } }]), { catalogStatus });
				sut.setTarget(session, target);
				await sut.authenticateMcpServer(session, 'workiq');
				connects[catalogStatus.connectionStatusDetail ?? catalogStatus.connectionStatus] = operations.includes('connect:workiqmcp');
			}

			assert.deepStrictEqual(connects, { sign_in_required: true, review_required: true, retryable_error: true, not_connected: true, unavailable: false, unknown: false });
		});

		for (const step of ['authorize', 'refresh', 'connect'] as const) {
			for (const release of ['service disposal', 'session disposal'] as const) {
				test(`releases Sign In on ${release} while the Connector service is in ${step}, without forwarding a credential`, async () => {
					const session = URI.parse('vscode-agent-session:///session-1');
					const target = new FakeTarget([connectorAuthRequired(withMcpServerConnectorNameMeta(undefined, 'workiqmcp'))]);
					const blocked = { step, reached: new DeferredPromise<void>(), resume: new DeferredPromise<void>() };
					const { sut, operations, notifications } = createConnectorSut(() => { }, {
						catalogStatus: { connectionStatus: 'error', connectionStatusDetail: 'reconnect_required' }, blocked,
					});
					sut.setTarget(session, target);
					sut.setMcpAuthenticationVerificationTimeout(0);

					const signIn = sut.authenticateMcpServer(session, 'workiq');
					await blocked.reached.p;
					if (release === 'service disposal') {
						sut.dispose();
					} else {
						// The session's target still resolves, as a disposed chat's does in the editor workbench.
						sut.disposeMcpDiagnostics(session);
					}
					const result = await signIn;
					blocked.resume.complete();
					await timeout(0);

					assert.deepStrictEqual({ result, operations, forwarded: target.authenticateCalls.length, notifications }, {
						result: false, operations: step === 'connect' ? ['authorize', 'connect:workiqmcp'] : ['authorize'], forwarded: 0, notifications: [],
					});
				});
			}
		}
	});

	for (const stage of ['start', 'resource discovery', 'authorization metadata', 'provider creation', 'session lookup', 'session creation', 'token forwarding']) {
		for (const cancelled of [false, true]) {
			test(`${cancelled ? 'silently cancels' : 'notifies once about'} MCP sign-in failures during ${stage}`, async () => {
				const notifications: string[] = [];
				const failure = cancelled ? new CancellationError() : new Error(stage === 'authorization metadata'
					? 'MCP authorization server metadata issuer does not match the requested authorization server'
					: `${stage} failed`);
				const sut = createSut(undefined, {
					notifications,
					configure: instantiationService => {
						instantiationService.stub(IAgentHostMcpOAuthMetadataService, {
							resolveResource: async () => { throw failure; },
							fetch: async () => {
								if (stage === 'authorization metadata') {
									throw failure;
								}
								return { metadata: { issuer: 'https://auth.example.com', response_types_supported: ['code'] }, discoveryUrl: 'https://auth.example.com/.well-known/oauth-authorization-server' };
							},
						});
						instantiationService.stub(IAuthenticationService, {
							getOrActivateProviderIdForServer: async () => ['authorization metadata', 'provider creation'].includes(stage) ? undefined : 'provider',
							createDynamicAuthenticationProvider: async () => { throw failure; },
							getSessions: async () => {
								if (stage === 'session lookup') {
									throw failure;
								}
								return stage === 'session creation' ? [] : [{ id: 'session', accessToken: 'token', scopes: [], account: { id: 'account', label: 'Account' } }];
							},
							getProvider: () => new class extends mock<IAuthenticationProvider>() {
								override readonly supportsMultipleAccounts = false;
							}(),
							createSession: async () => { throw failure; },
						});
						instantiationService.stub(IDynamicAuthenticationProviderStorageService, { getClientRegistration: async () => undefined });
					},
				});
				const session = URI.parse('vscode-agent-session:///session-1');
				const target = new FakeTarget([{
					...mcpServer('server-1', 'Server One'),
					_meta: withMcpServerDisplayNameMeta(undefined, 'Work IQ'),
					state: {
						kind: McpServerStatus.AuthRequired,
						reason: McpAuthRequiredReason.Required,
						resource: {
							resource: 'https://mcp.example.com',
							authorization_servers: stage === 'resource discovery' ? undefined : ['https://auth.example.com'],
						},
					},
				}]);
				target.startError = stage === 'start' ? failure : undefined;
				target.authenticateError = stage === 'token forwarding' ? failure : undefined;
				sut.setTarget(session, target);

				assert.deepStrictEqual({ result: await sut.authenticateMcpServer(session, 'server-1'), notifications }, {
					result: false,
					notifications: cancelled ? [] : [`${Severity.Error}:Unable to sign in to Work IQ (Connector): ${failure.message}`],
				});
			});
		}
	}

	for (const discovery of [false, true]) {
		test(`silent MCP ${discovery ? 'discovery' : 'authentication'} failures do not notify`, async () => {
			const notifications: string[] = [];
			const failure = new Error('Authentication failed');
			const sut = createSut(failure, {
				notifications,
				configure: instantiationService => instantiationService.stub(IAgentHostMcpOAuthMetadataService, {
					resolveResource: async () => { throw failure; },
				}),
			});
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([{
				...mcpServer('server-1', 'Server One'),
				state: {
					kind: McpServerStatus.AuthRequired,
					reason: McpAuthRequiredReason.Required,
					resource: { resource: 'https://mcp.example.com', authorization_servers: discovery ? undefined : ['https://auth.example.com'] },
				},
			}]);
			sut.setTarget(session, target);
			const changed = Event.toPromise(sut.onDidChangeCustomizations);
			sut.getMcpServers(session);
			await changed;

			assert.deepStrictEqual({ notifications, tokens: target.authenticateCalls, starts: target.startCalls }, { notifications: [], tokens: [], starts: [] });
		});
	}

	for (const outcome of ['success', 'timeout', 'unavailable', 'cancelled', 'error'] as const) {
		test(`announces interactive authentication progress and ${outcome} without duplicating notifications`, async () => {
			const readStatus = captureStatus();
			const notifications: string[] = [];
			const sut = createSut(outcome === 'cancelled' ? new CancellationError() : outcome === 'error' ? new Error('Sign-in failed') : undefined, { notifications });
			const session = URI.parse('vscode-agent-session:///session-1');
			const server: McpServerCustomization = {
				...mcpServer('server-1', 'internal-name'),
				_meta: withMcpServerDisplayNameMeta(undefined, 'Server One'),
				state: {
					kind: McpServerStatus.AuthRequired,
					reason: McpAuthRequiredReason.Required,
					resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
				},
			};
			const target = new FakeTarget([server]);
			const forwarded = new DeferredPromise<void>();
			target.onAuthenticate = () => { forwarded.complete(); };
			sut.setTarget(session, target);
			if (outcome === 'timeout') {
				sut.setMcpAuthenticationVerificationTimeout(0);
			}

			const pending = sut.authenticateMcpServer(session, server.id);
			const started = readStatus();
			if (outcome !== 'cancelled' && outcome !== 'error') {
				await forwarded.p;
				await timeout(0);
				if (outcome === 'success') {
					sut.updateTarget(target, [{ ...server, state: { kind: McpServerStatus.Ready } }]);
				} else if (outcome === 'unavailable') {
					sut.updateTarget(target, []);
				}
			}

			const messages = {
				success: 'Authenticated Server One (Connector).',
				timeout: 'Server One (Connector) is still connecting. Authentication has not been confirmed.',
				unavailable: 'Authentication for Server One (Connector) did not complete.',
				cancelled: 'Authentication for Server One (Connector) was cancelled.',
				error: 'Authenticating Server One (Connector)...',
			};
			assert.deepStrictEqual({ result: await pending, started, completed: readStatus(), notifications }, {
				result: outcome === 'success',
				started: 'Authenticating Server One (Connector)...',
				completed: messages[outcome],
				notifications: outcome === 'error' ? [`${Severity.Error}:Unable to sign in to Server One (Connector): Sign-in failed`] : [],
			});
		});
	}

	test('does not notify for missing servers or a sign-in that resolves no provider', async () => {
		const readStatus = captureStatus();
		const notifications: string[] = [];
		const sut = createSut(undefined, {
			notifications,
			configure: instantiationService => {
				instantiationService.stub(IAuthenticationService, {
					getOrActivateProviderIdForServer: async () => undefined,
					createDynamicAuthenticationProvider: async () => undefined,
				});
				instantiationService.stub(IDynamicAuthenticationProviderStorageService, { getClientRegistration: async () => undefined });
				instantiationService.stub(IAgentHostMcpOAuthMetadataService, { fetch: async () => ({ metadata: { issuer: 'https://auth.example.com', response_types_supported: ['code'] }, discoveryUrl: 'https://auth.example.com/.well-known/oauth-authorization-server' }) });
			},
		});
		const session = URI.parse('vscode-agent-session:///session-1');
		const missingSession = await sut.authenticateMcpServer(session, 'server-1');
		const stoppedTarget = new FakeTarget([mcpServer('stopped', 'Stopped')]);
		sut.setTarget(session, stoppedTarget);
		const stoppedServer = await sut.authenticateMcpServer(session, 'stopped');
		const missingServer = await sut.authenticateMcpServer(session, 'missing');
		sut.setTarget(session, new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
			},
		}]));

		const noProvider = await sut.authenticateMcpServer(session, 'server-1');
		assert.deepStrictEqual({ missingSession, stoppedServer, missingServer, noProvider, status: readStatus(), notifications }, {
			missingSession: false, stoppedServer: false, missingServer: false, noProvider: false, status: 'Authentication for Server One did not complete.', notifications: [],
		});
	});

	for (const failure of ['Cancelled', new Error('Cancelled')]) {
		test(`does not notify for legacy provider cancellation as ${typeof failure}`, async () => {
			const notifications: string[] = [];
			const sut = createSut(undefined, {
				notifications,
				configure: instantiationService => instantiationService.stub(IAuthenticationService, {
					getOrActivateProviderIdForServer: async () => 'provider',
					getSessions: async () => [],
					getProvider: () => new class extends mock<IAuthenticationProvider>() {
						override readonly supportsMultipleAccounts = false;
					}(),
					createSession: async () => { throw failure; },
				}),
			});
			const session = URI.parse('vscode-agent-session:///session-1');
			const target = new FakeTarget([{
				...mcpServer('server-1', 'Server One'),
				state: {
					kind: McpServerStatus.AuthRequired,
					reason: McpAuthRequiredReason.Required,
					resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
				},
			}]);
			sut.setTarget(session, target);
			assert.deepStrictEqual({ result: await sut.authenticateMcpServer(session, 'server-1'), notifications, tokens: target.authenticateCalls }, {
				result: false, notifications: [], tokens: [],
			});
		});
	}

	test('does not forward credentials or repeat the start when sign-in is cancelled', async () => {
		const notifications: string[] = [];
		const sut = createSut(new CancellationError(), { notifications });
		const session = URI.parse('vscode-agent-session:///session-1');
		const target = new FakeTarget([{
			...mcpServer('server-1', 'Server One'),
			state: {
				kind: McpServerStatus.AuthRequired,
				reason: McpAuthRequiredReason.Required,
				resource: { resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] },
			},
		}]);
		sut.setTarget(session, target);

		const result = await sut.authenticateMcpServer(session, 'server-1');
		assert.deepStrictEqual({ result, operations: target.operationLog, tokens: target.authenticateCalls, notifications }, {
			result: false,
			operations: ['start'],
			tokens: [],
			notifications: [],
		});
	});

	test('keeps plugin MCP servers visible and gives the disabled plugin precedence over child decisions', () => {
		const sut = createSut();
		const session = URI.parse('vscode-agent-session:///session-1');
		const pluginEnablement: CustomizationEnablement[] = [
			{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: false },
			{ kind: CustomizationEnablementKind.Global, enabled: true },
		];
		const childEnablement: CustomizationEnablement[] = [{ kind: CustomizationEnablementKind.Session, enabled: false }];
		const server = { ...mcpServer('server-1', 'Server One'), enablement: childEnablement };
		const plugin = {
			type: CustomizationType.Plugin,
			id: 'plugin-1',
			uri: 'file:///plugin-1',
			name: 'Plugin One',
			enablement: pluginEnablement,
			children: [server],
		} as unknown as Customization;
		const target = new FakeTarget([plugin], 'file:///workspace');
		sut.setTarget(session, target);

		const [disabledServer] = sut.getMcpServers(session);
		assert.deepStrictEqual({
			enabled: disabledServer.enabled,
			disabledReason: disabledServer.disabledReason,
		}, {
			enabled: false,
			disabledReason: {
				source: 'plugin',
				plugin: {
					id: 'plugin-1',
					name: 'Plugin One',
					uri: 'file:///plugin-1',
					enablement: pluginEnablement,
				},
			},
		});

		sut.setCustomizationEnablement(session, 'plugin-1', pluginEnablement, CustomizationEnablementKind.Workspace, true);
		assert.deepStrictEqual(target.enablementChanges, [{
			rawId: 'plugin-1',
			enablement: [
				{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true },
				{ kind: CustomizationEnablementKind.Global, enabled: true },
			],
		}]);

		const enabledPlugin = { ...plugin, enablement: target.enablementChanges[0].enablement } as unknown as Customization;
		sut.setTarget(session, new FakeTarget([enabledPlugin], 'file:///workspace'));
		const [restoredServer] = sut.getMcpServers(session);
		assert.deepStrictEqual({
			enabled: restoredServer.enabled,
			disabledReason: restoredServer.disabledReason,
		}, {
			enabled: false,
			disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Session },
		});
	});

});

suite('WorkbenchAgentHostCustomizationService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function trackConfiguration(configuration = new TestConfigurationService()): TestConfigurationService {
		store.add(configuration.onDidChangeConfigurationEmitter);
		return configuration;
	}

	test('notifies when customization enablement changes', () => {
		const sessionResource = URI.parse('untitled:chat');
		const backendSession = URI.parse('copilot:/session');
		const server = mcpServer('file:///workspace/.mcp.json#mcp=component-explorer', 'component-explorer');
		const subscription = new TestSessionSubscription();
		subscription.setSnapshot({
			...createSessionState({
				resource: backendSession.toString(),
				provider: 'copilot',
				title: 'Session',
				status: SessionStatus.Idle,
				createdAt: new Date(0).toISOString(),
				modifiedAt: new Date(0).toISOString(),
			}),
			customizations: [server],
		});
		const actions = store.add(new Emitter<ActionEnvelope>());
		const connection = new class extends mock<IAgentConnection>() {
			override readonly resourceUris = identityAgentHostResourceUriMapper;
			override readonly onDidAction = actions.event;
			override readonly rootState = {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			} satisfies IAgentSubscription<RootState>;

			override getSubscription<T>(_kind: StateComponents): IReference<IAgentSubscription<T>> {
				return {
					object: subscription as unknown as IAgentSubscription<T>,
					dispose: () => { },
				};
			}
		}();
		const enablementChanges: Array<[string, boolean]> = [];
		const globalEnablement = new Map<string, boolean>();
		const mcpService = {
			servers: {
				get: () => [{
					definition: {
						id: 'component-explorer',
						label: 'component-explorer',
					},
				}],
			},
			enablementModel: {
				readProfileEnabled: (id: string) => globalEnablement.get(id) ?? true,
				setGlobalEnabled: (id: string, enabled: boolean) => {
					globalEnablement.set(id, enabled);
					enablementChanges.push([id, enabled]);
				},
				setEnabled: () => assert.fail('Synchronization must only change the global level.'),
			},
		} as unknown as IMcpService;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new WorkbenchAgentHostCustomizationService(
			new class extends mock<IAgentHostConnectionsService>() {
				override readonly ambientConnection = connection;
			}(),
			new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
				override readonly onDidChange = Event.None;
				override get(): URI {
					return backendSession;
				}
			}(),
			instantiationService,
			new NullLogService(),
			new class extends mock<IChatService>() {
				override readonly onDidDisposeSession = Event.None;
			}(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			mcpService,
			trackConfiguration(),
			new TestNotificationService(),
		));
		let changes = 0;
		store.add(service.onDidChangeCustomizations(() => changes++));
		const visibleCustomizations = service.getCustomizations(sessionResource).map(customization => customization.id);

		actions.fire({
			channel: backendSession.toString(),
			action: {
				type: ActionType.SessionCustomizationToggled,
				id: server.id,
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			},
			serverSeq: 1,
			origin: undefined,
		});
		// A workspace change carries the unchanged global decision, which must not be mirrored again.
		actions.fire({
			channel: backendSession.toString(),
			action: {
				type: ActionType.SessionCustomizationToggled,
				id: server.id,
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }, { kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true }],
			},
			serverSeq: 2,
			origin: undefined,
		});

		assert.deepStrictEqual({ visibleCustomizations, changes, enablementChanges }, {
			visibleCustomizations: [server.id],
			changes: 2,
			enablementChanges: [['component-explorer', false]],
		});
	});

	test('uses provisional roots only until authoritative session state is available', () => {
		const sessionResource = URI.parse('untitled:chat');
		const backendSession = URI.parse('copilot:/session');
		const provisionalRoot = URI.file('/provisional');
		const hydratedRoot = URI.file('/hydrated');
		const retainedRoot = URI.file('/retained');
		const subscription = new TestSessionSubscription();
		const connection = new class extends mock<IAgentConnection>() {
			override readonly resourceUris = identityAgentHostResourceUriMapper;
			override readonly onDidAction = Event.None;
			override readonly rootState = {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			} satisfies IAgentSubscription<RootState>;

			override getSubscription<T>(_kind: StateComponents): IReference<IAgentSubscription<T>> {
				return {
					object: subscription as unknown as IAgentSubscription<T>,
					dispose: () => { },
				};
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new WorkbenchAgentHostCustomizationService(
			new class extends mock<IAgentHostConnectionsService>() {
				override readonly ambientConnection = connection;
			}(),
			new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
				override readonly onDidChange = Event.None;
				override get(): URI {
					return backendSession;
				}
				override getProvisionalWorkingDirectories(): readonly URI[] {
					return [provisionalRoot];
				}
			}(),
			instantiationService,
			new NullLogService(),
			new class extends mock<IChatService>() {
				override readonly onDidDisposeSession = Event.None;
			}(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new class extends mock<IMcpService>() { }(),
			trackConfiguration(),
			new TestNotificationService(),
		));
		const createState = (workingDirectories: readonly URI[]): SessionState => createSessionState({
			resource: backendSession.toString(),
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: workingDirectories.map(uri => uri.toString()),
		});

		const beforeSnapshot = service.getWorkingDirectories(sessionResource);
		subscription.setSnapshot(createState([hydratedRoot]));
		const afterSnapshot = service.getWorkingDirectories(sessionResource);
		subscription.setSnapshot(createState([]));
		const afterEmptySnapshot = service.getWorkingDirectories(sessionResource);
		subscription.setSnapshot(createState([retainedRoot]));
		subscription.setError(new Error('subscription failed'));
		const afterError = service.getWorkingDirectories(sessionResource);

		assert.deepStrictEqual({
			beforeSnapshot,
			afterSnapshot,
			afterEmptySnapshot,
			afterError,
		}, {
			beforeSnapshot: [provisionalRoot.toString()],
			afterSnapshot: [hydratedRoot.toString()],
			afterEmptySnapshot: [],
			afterError: [retainedRoot.toString()],
		});
	});

	/**
	 * A subscription whose snapshot arrives after the fact, so tests can observe
	 * the window in which `value` is still `undefined`.
	 */
	class LiveSessionSubscription extends mock<IAgentSubscription<SessionState>>() {
		private readonly _onDidChange = new Emitter<SessionState>();
		/** Number of listeners installed on this subscription, including readiness waits. */
		listenerCount = 0;
		override readonly onDidChange: Event<SessionState> = (listener, thisArgs?, disposables?) => {
			this.listenerCount++;
			return this._onDidChange.event(listener, thisArgs, disposables);
		};
		private readonly _onDidError = new Emitter<Error>();
		override readonly onDidError = this._onDidError.event;
		private current: SessionState | Error | undefined;
		private confirmed: SessionState | undefined;

		override get value(): SessionState | Error | undefined {
			return this.current;
		}

		override get verifiedValue(): SessionState | undefined {
			return this.confirmed;
		}

		setSnapshot(state: SessionState): void {
			this.current = state;
			this.confirmed = state;
			this._onDidChange.fire(state);
		}

		setError(error: Error): void {
			this.current = error;
			this._onDidError.fire(error);
		}

		dispose(): void {
			this._onDidChange.dispose();
			this._onDidError.dispose();
		}
	}

	function createReadinessSut(provider = 'copilot', { configuration = new TestConfigurationService(), sessionResource = URI.parse('untitled:chat'), connectionAuthority = AMBIENT_AGENT_HOST_AUTHORITY }: { configuration?: TestConfigurationService; sessionResource?: URI; connectionAuthority?: string } = {}) {
		const backendSession = URI.parse(`${provider}:/session`);
		const subscription = store.add(new LiveSessionSubscription());
		const references = { acquired: 0, released: 0 };
		const connection = new class extends mock<IAgentConnection>() {
			override readonly resourceUris = identityAgentHostResourceUriMapper;
			override readonly onDidAction = Event.None;
			override readonly rootState = {
				value: undefined,
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			} satisfies IAgentSubscription<RootState>;

			override getSubscription<T>(_kind: StateComponents): IReference<IAgentSubscription<T>> {
				references.acquired++;
				return {
					object: subscription as unknown as IAgentSubscription<T>,
					dispose: () => { references.released++; },
				};
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILoggerService, store.add(new NullLoggerService()));
		instantiationService.stub(IOutputService, {
			getChannel: () => undefined,
			getChannelDescriptor: () => undefined,
			showChannel: async () => { },
		});
		const service = store.add(new WorkbenchAgentHostCustomizationService(
			new class extends mock<IAgentHostConnectionsService>() {
				override readonly ambientConnection = connection;
				override resolveSessionResource() {
					return { connection, connectionAuthority, backendSession };
				}
			}(),
			new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
				override readonly onDidChange = Event.None;
				override get(): URI | undefined {
					return sessionResource.scheme === 'untitled' || isUntitledChatSession(sessionResource) ? backendSession : undefined;
				}
				override getProvisionalWorkingDirectories(): readonly URI[] {
					return [];
				}
			}(),
			instantiationService,
			new NullLogService(),
			new class extends mock<IChatService>() {
				override readonly onDidDisposeSession = Event.None;
			}(),
			new class extends mock<IAgentHostActiveClientService>() { }(),
			new class extends mock<IMcpService>() { }(),
			trackConfiguration(configuration),
			new TestNotificationService(),
		));
		const directory: Customization = {
			type: CustomizationType.Directory,
			id: 'dir-1',
			uri: 'file:///workspace/.github/skills',
			name: 'skills',
			contents: CustomizationType.Skill,
			writable: true,
			children: [],
		} as unknown as Customization;
		const stateWithDirectory: SessionState = {
			...createSessionState({
				resource: backendSession.toString(),
				provider,
				title: 'Session',
				status: SessionStatus.Idle,
				createdAt: new Date(0).toISOString(),
				modifiedAt: new Date(0).toISOString(),
			}),
			customizations: [directory],
		};
		return { service, subscription, sessionResource, stateWithDirectory, references };
	}

	function createPolicyConfiguration(provider: string, initiallyBlocked: boolean) {
		const setting = `chat.agentHost.${provider}Agent.enabled`;
		const configuration = new class extends TestConfigurationService {
			blocked = initiallyBlocked;
			override inspect<T>(key: string) {
				const value = super.inspect<T>(key);
				return { ...value, policyValue: key === setting && this.blocked ? value.value : undefined };
			}
		}({ [setting]: !initiallyBlocked });
		const setPolicy = async (blocked: boolean) => {
			configuration.blocked = blocked;
			await configuration.setUserConfiguration(setting, !blocked);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([setting]),
				change: { keys: [setting], overrides: [] },
				affectsConfiguration: key => key === setting,
			});
		};
		return { configuration, setPolicy };
	}

	for (const provider of ['claude', 'codex']) {
		for (const initiallyBlocked of [false, true]) {
			for (const untitled of [false, true]) {
				test(`policy-disabled ${provider} customization queries suspend session access (cold=${initiallyBlocked}, untitled=${untitled})`, async () => {
					const { configuration, setPolicy } = createPolicyConfiguration(provider, initiallyBlocked);
					const sessionResource = URI.parse(`agent-host-${provider}:/${untitled ? 'untitled-' : ''}session`);
					const { service, subscription, stateWithDirectory, references } = createReadinessSut(provider, { configuration, sessionResource });
					subscription.setSnapshot({ ...stateWithDirectory, _meta: { 'vscode.folderPicker': { hidden: true } } });
					let changes = 0;
					store.add(service.onDidChangeCustomizations(() => changes++));
					const query = () => ({
						folder: service.getFolderPickerDecision(sessionResource),
						customizations: service.getCustomizations(sessionResource).map(customization => customization.id),
					});
					const opened = { ...query(), ...references };
					if (!initiallyBlocked) {
						await setPolicy(true);
					}
					const revoked = { ...references };
					const blocked = { ...query(), ready: await service.whenCustomizationsReady(sessionResource), ...references };
					await setPolicy(false);
					const recovered = { ...query(), ready: await service.whenCustomizationsReady(sessionResource), ...references };
					assert.deepStrictEqual({ opened, revoked, blocked, recovered, changes }, {
						opened: { folder: initiallyBlocked ? undefined : { hidden: true }, customizations: initiallyBlocked ? [] : ['dir-1'], acquired: initiallyBlocked ? 0 : 1, released: 0 },
						revoked: { acquired: initiallyBlocked ? 0 : 1, released: initiallyBlocked ? 0 : 1 },
						blocked: { folder: undefined, customizations: [], ready: false, acquired: initiallyBlocked ? 0 : 1, released: initiallyBlocked ? 0 : 1 },
						recovered: { folder: { hidden: true }, customizations: ['dir-1'], ready: true, acquired: initiallyBlocked ? 1 : 2, released: initiallyBlocked ? 0 : 1 },
						changes: initiallyBlocked ? 1 : 2,
					});
				});
			}
		}

		test(`policy-disabled local ${provider} leaves remote customization access intact`, async () => {
			const { configuration, setPolicy } = createPolicyConfiguration(provider, false);
			const sessionResource = URI.from({ scheme: remoteAgentHostSessionTypeId('remote-host', provider), path: '/session' });
			const { service, subscription, stateWithDirectory, references } = createReadinessSut(provider, { configuration, sessionResource, connectionAuthority: 'remote-host' });
			subscription.setSnapshot(stateWithDirectory);
			service.getCustomizations(sessionResource);
			await setPolicy(true);
			assert.deepStrictEqual({ customizations: service.getCustomizations(sessionResource).map(customization => customization.id), ...references }, {
				customizations: ['dir-1'], acquired: 1, released: 0,
			});
		});

		test(`policy-disabled ${provider} settles a pending customization readiness wait`, async () => {
			const { configuration, setPolicy } = createPolicyConfiguration(provider, false);
			const sessionResource = URI.parse(`agent-host-${provider}:/session`);
			const { service, subscription, stateWithDirectory, references } = createReadinessSut(provider, { configuration, sessionResource });
			let result: boolean | undefined;
			const ready = service.whenCustomizationsReady(sessionResource).then(value => { result = value; });
			await setPolicy(true);
			await timeout(0);
			const revoked = { result, ...references };
			subscription.setSnapshot(stateWithDirectory);
			await ready;
			assert.deepStrictEqual(revoked, { result: false, acquired: 1, released: 1 });
		});
	}

	test('editor window exposes Codex workspace skills and validation failures from session discovery', async () => {
		const { service, subscription, sessionResource, stateWithDirectory } = createReadinessSut('codex');
		subscription.setSnapshot({
			...stateWithDirectory,
			workingDirectories: ['file:///workspace'],
			customizations: createCodexSkillCustomizations(),
		});

		await assertCodexSkillItems(service, sessionResource, store);
	});

	test('whenCustomizationsReady defers until the first snapshot rather than reporting no customizations', async () => {
		const { service, subscription, sessionResource, stateWithDirectory } = createReadinessSut();

		let resolved = false;
		const ready = service.whenCustomizationsReady(sessionResource).then(() => { resolved = true; });
		await timeout(0);
		const whileLoading = { resolved, customizations: service.getCustomizations(sessionResource).map(c => c.id) };

		subscription.setSnapshot(stateWithDirectory);
		await ready;
		const afterSnapshot = { resolved, customizations: service.getCustomizations(sessionResource).map(c => c.id) };

		let resolvedAgain = false;
		service.whenCustomizationsReady(sessionResource).then(() => { resolvedAgain = true; });
		await timeout(0);

		assert.deepStrictEqual({ whileLoading, afterSnapshot, resolvedAgain }, {
			whileLoading: { resolved: false, customizations: [] },
			afterSnapshot: { resolved: true, customizations: ['dir-1'] },
			resolvedAgain: true,
		});
	});

	test('whenCustomizationsReady stops waiting when the subscription fails', async () => {
		const { service, subscription, sessionResource } = createReadinessSut();

		let resolved = false;
		const ready = service.whenCustomizationsReady(sessionResource).then(() => { resolved = true; });
		subscription.setError(new Error('subscription failed'));
		await ready;

		assert.strictEqual(resolved, true);
	});

	test('whenCustomizationsReady shares readiness while callers control cancellation', async () => {
		const { service, subscription, sessionResource, stateWithDirectory } = createReadinessSut();
		const firstCancellation = store.add(new CancellationTokenSource());
		const first = service.whenCustomizationsReady(sessionResource, firstCancellation.token);
		await timeout(0);
		const afterFirstQuery = subscription.listenerCount;
		firstCancellation.cancel();

		const secondCancellation = store.add(new CancellationTokenSource());
		const second = service.whenCustomizationsReady(sessionResource, secondCancellation.token);
		await timeout(0);
		const afterSecondQuery = subscription.listenerCount;
		secondCancellation.cancel();
		const cancelledResults = await Promise.all([first, second]);

		subscription.setSnapshot(stateWithDirectory);
		const ready = await service.whenCustomizationsReady(sessionResource);

		assert.deepStrictEqual({ afterFirstQuery, afterSecondQuery, cancelledResults, ready }, {
			afterFirstQuery: 2,
			afterSecondQuery: 2,
			cancelledResults: [false, false],
			ready: true,
		});
	});
});
