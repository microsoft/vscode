/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostCustomTerminalToolEnabledSettingId } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IRemoteAgentHostService, IRemoteAgentHostConnectionInfo } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentHostSandboxConfigKey, AgentHostSandboxKey } from '../../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { ActionEnvelope, IRootConfigChangedAction, INotification, SessionAction, TerminalAction, ClientAnnotationsAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { AgentNetworkDomainSettingId } from '../../../../../../platform/networkFilter/common/settings.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { writeSandboxProfiles } from '../../../../../../platform/sandbox/common/sandboxProfiles.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfileService.js';
import { toUserDataProfile } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { TestPathService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestUserDataProfileService } from '../../../../../test/common/workbenchTestServices.js';
import { AgentHostSandboxForwarder } from '../../browser/agentHostSandboxForwarder.js';

// ---- Mocks ------------------------------------------------------------------

class MockAgentConnection {
	declare readonly _serviceBrand: undefined;

	public readonly clientId = 'mock-client';
	public dispatched: (SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction)[] = [];

	private _rootStateValue: RootState | undefined;
	private readonly _rootStateOnDidChange = new Emitter<RootState>();

	readonly rootState: IAgentSubscription<RootState> = (() => {
		const self = this;
		return {
			get value() { return self._rootStateValue; },
			get verifiedValue() { return self._rootStateValue; },
			onDidChange: this._rootStateOnDidChange.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	})();

	readonly onDidAction: Event<ActionEnvelope> = Event.None;
	readonly onDidNotification: Event<INotification> = Event.None;

	dispatch(_channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.dispatched.push(action);
	}

	setRootState(state: RootState | undefined): void {
		this._rootStateValue = state;
		if (state) {
			this._rootStateOnDidChange.fire(state);
		}
	}

	dispose(): void {
		this._rootStateOnDidChange.dispose();
	}
}

class MockAgentHostService extends mock<IAgentHostService>() {
	declare readonly _serviceBrand: undefined;
	public readonly inner = new MockAgentConnection();

	override readonly clientId = this.inner.clientId;
	override readonly onAgentHostStart = Event.None;
	override readonly onAgentHostExit = Event.None;
	override readonly onDidAction = this.inner.onDidAction;
	override readonly onDidNotification = this.inner.onDidNotification;
	override readonly rootState = this.inner.rootState;

	override dispatch(channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.inner.dispatch(channel, action);
	}

	get dispatched(): readonly (SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction)[] {
		return this.inner.dispatched;
	}

	setRootState(state: RootState | undefined): void {
		this.inner.setRootState(state);
	}

	dispose(): void {
		this.inner.dispose();
	}
}

class MockRemoteAgentHostService extends mock<IRemoteAgentHostService>() {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnections = new Emitter<void>();
	override readonly onDidChangeConnections = this._onDidChangeConnections.event;

	private _connections: IRemoteAgentHostConnectionInfo[] = [];
	private readonly _byAddress = new Map<string, MockAgentConnection>();

	override get connections(): readonly IRemoteAgentHostConnectionInfo[] {
		return this._connections;
	}

	override getConnection(address: string): IAgentConnection | undefined {
		return this._byAddress.get(address) as unknown as IAgentConnection | undefined;
	}

	addConnection(address: string): MockAgentConnection {
		const conn = new MockAgentConnection();
		this._byAddress.set(address, conn);
		this._connections = [...this._connections, { address, name: address, clientId: conn.clientId, status: { kind: 'connected' } }];
		this._onDidChangeConnections.fire();
		return conn;
	}

	removeConnection(address: string): void {
		const conn = this._byAddress.get(address);
		conn?.dispose();
		this._byAddress.delete(address);
		this._connections = this._connections.filter(c => c.address !== address);
		this._onDidChangeConnections.fire();
	}

	dispose(): void {
		for (const conn of this._byAddress.values()) {
			conn.dispose();
		}
		this._byAddress.clear();
		this._onDidChangeConnections.dispose();
	}
}

// ---- Helpers ----------------------------------------------------------------

function rootStateWithSandboxSchema(sandbox: Record<string, unknown> = {}, sandboxProfile?: Record<string, unknown>): RootState {
	return {
		agents: [],
		config: {
			schema: {
				type: 'object',
				properties: {
					[AgentHostSandboxConfigKey.Sandbox]: { type: 'object', title: 'Agent Sandbox' },
					...(sandboxProfile !== undefined ? { [AgentHostSandboxConfigKey.SandboxProfile]: { type: 'object', title: 'Sandbox Profile' } } : undefined),
				},
			},
			values: {
				[AgentHostSandboxConfigKey.Sandbox]: sandbox,
				...(sandboxProfile !== undefined ? { [AgentHostSandboxConfigKey.SandboxProfile]: sandboxProfile } : undefined),
			},
		},
	};
}

function rootStateWithoutSandboxSchema(): RootState {
	return {
		agents: [],
		config: {
			schema: {
				type: 'object',
				// Older / third-party host that doesn't advertise sandbox keys.
				properties: { customizations: { type: 'array', title: 'Customizations' } },
			},
			values: {},
		},
	};
}

interface ITestSetup {
	forwarder: AgentHostSandboxForwarder;
	local: MockAgentHostService;
	remote: MockRemoteAgentHostService;
	configurationService: TestConfigurationService;
	storageService: InMemoryStorageService;
	profileService: TestUserDataProfileService;
}

function setup(disposables: DisposableStore, configValues: Record<string, unknown> = {}, configurationService = new TestConfigurationService({
	[AgentHostCustomTerminalToolEnabledSettingId]: false,
	...configValues,
})): ITestSetup {
	const instantiationService = disposables.add(new TestInstantiationService());
	const local = new MockAgentHostService();
	disposables.add({ dispose: () => local.dispose() });
	const remote = new MockRemoteAgentHostService();
	disposables.add({ dispose: () => remote.dispose() });
	const storageService = disposables.add(new InMemoryStorageService());
	const profileService = new TestUserDataProfileService();
	instantiationService.stub(IAgentHostService, local);
	instantiationService.stub(IRemoteAgentHostService, remote);
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(ILogService, new NullLogService());
	instantiationService.stub(IPathService, new TestPathService());
	instantiationService.stub(IStorageService, storageService);
	instantiationService.stub(IUserDataProfileService, profileService);
	const connectionsService = disposables.add(instantiationService.createInstance(AgentHostConnectionsService));
	instantiationService.stub(IAgentHostConnectionsService, connectionsService);

	const forwarder = disposables.add(instantiationService.createInstance(AgentHostSandboxForwarder));
	return { forwarder, local, remote, configurationService, storageService, profileService };
}

// =============================================================================

suite('AgentHostSandboxForwarder', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('does not dispatch while rootState is unhydrated', () => {
		const { local } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });
		assert.deepStrictEqual(local.dispatched, []);
	});

	test('dispatches sandbox values to the local host when rootState hydrates', () => {
		const { local } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		local.setRootState(rootStateWithSandboxSchema());

		assert.deepStrictEqual(local.dispatched, [{
			type: ActionType.RootConfigChanged,
			config: { [AgentHostSandboxConfigKey.Sandbox]: { [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On } },
		}]);
	});

	test('schema-guards keys: skips keys the host does not advertise', () => {
		const { local } = setup(disposables, {
			[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
			[AgentNetworkDomainSettingId.AllowedNetworkDomains]: ['example.com'],
		});

		local.setRootState(rootStateWithoutSandboxSchema());

		assert.deepStrictEqual(local.dispatched, []);
	});

	test('skips no-op dispatch when rootState already matches workbench values', () => {
		const { local } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On }));

		assert.deepStrictEqual(local.dispatched, []);
	});

	test('re-dispatches when the workbench sandbox setting changes', () => {
		const { local, configurationService } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On }));
		// Initial state already matches → no dispatch.
		assert.deepStrictEqual(local.dispatched, []);

		configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxEnabled,
			affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxEnabled]),
			change: { keys: [AgentSandboxSettingId.AgentSandboxEnabled], overrides: [] },
		});

		assert.deepStrictEqual(local.dispatched, [{
			type: ActionType.RootConfigChanged,
			config: { [AgentHostSandboxConfigKey.Sandbox]: { [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off } },
		}]);
	});

	test('keeps policy authority out of ordinary local and remote settings forwarding', () => {
		const setting = AgentSandboxSettingId.AgentSandboxEnabled;
		const configuration = new class extends TestConfigurationService {
			required = false;
			override inspect<T>(key: string) {
				const inspected = super.inspect<T>(key);
				return { ...inspected, policyValue: key === setting && this.required ? inspected.value : undefined };
			}
		}({ [setting]: AgentSandboxEnabledValue.On });
		const { local, remote } = setup(disposables, {}, configuration);
		local.setRootState(rootStateWithSandboxSchema({ enabled: 'on' }));
		assert.deepStrictEqual(local.dispatched, []);

		const changePolicy = (required: boolean) => {
			configuration.required = required;
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.DEFAULT,
				affectsConfiguration: key => key === setting,
				affectedKeys: new Set([setting]),
				change: { keys: [setting], overrides: [] },
			});
		};
		changePolicy(true);
		local.setRootState(rootStateWithSandboxSchema({ enabled: 'on' }));
		const connection = remote.addConnection('remote.example:9000');
		connection.setRootState(rootStateWithSandboxSchema());
		connection.setRootState(rootStateWithSandboxSchema({ enabled: 'on' }));
		changePolicy(false);

		const expected = [
			{ type: ActionType.RootConfigChanged, config: { sandbox: { enabled: 'on' } } },
		];
		assert.deepStrictEqual(local.dispatched, []);
		assert.deepStrictEqual(connection.dispatched, expected);
	});

	test('dispatches to remote connections when they appear', () => {
		const { remote } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		const remoteConn = remote.addConnection('remote.example:9000');
		remoteConn.setRootState(rootStateWithSandboxSchema());

		assert.deepStrictEqual(remoteConn.dispatched, [{
			type: ActionType.RootConfigChanged,
			config: { [AgentHostSandboxConfigKey.Sandbox]: { [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On } },
		}]);
	});

	test('reconnecting never replaces the sandbox profile another client selected on the host', () => {
		const { remote } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });
		const rootState = rootStateWithSandboxSchema();
		const connection = remote.addConnection('remote.example:9000');
		connection.setRootState({
			...rootState,
			config: {
				...rootState.config!,
				values: {
					...rootState.config!.values,
					[AgentHostSandboxConfigKey.SandboxProfile]: { id: 'strict', name: 'Strict', sandbox: { allowNetwork: false } },
				},
			},
		});

		assert.deepStrictEqual(connection.dispatched.map(action => action.type === ActionType.RootConfigChanged && { keys: Object.keys(action.config), replace: action.replace }), [{ keys: [AgentHostSandboxConfigKey.Sandbox], replace: undefined }]);
	});

	test('fans out workbench setting changes to all connected agent hosts', () => {
		const { local, remote, configurationService } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });
		local.setRootState(rootStateWithSandboxSchema());
		const remoteConn = remote.addConnection('remote.example:9000');
		remoteConn.setRootState(rootStateWithSandboxSchema());

		configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands,
			affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands]),
			change: { keys: [AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands], overrides: [] },
		});

		const expectedPatch = {
			type: ActionType.RootConfigChanged,
			config: {
				[AgentHostSandboxConfigKey.Sandbox]: {
					[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
					[AgentHostSandboxKey.AllowUnsandboxedCommands]: true,
				},
			},
		};
		assert.deepStrictEqual(local.dispatched.at(-1), expectedPatch);
		assert.deepStrictEqual(remoteConn.dispatched.at(-1), expectedPatch);
	});

	test('ignores unrelated configuration changes', () => {
		const { local, configurationService } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });
		local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On }));
		assert.deepStrictEqual(local.dispatched, []);

		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectsConfiguration: (key: string) => key === 'editor.fontSize',
			affectedKeys: new Set(['editor.fontSize']),
			change: { keys: ['editor.fontSize'], overrides: [] },
		});

		assert.deepStrictEqual(local.dispatched, []);
	});

	for (const [key, hostKey] of [
		[AgentSandboxSettingId.AgentSandboxMcpServers, AgentHostSandboxKey.SandboxMcpServers],
		[AgentSandboxSettingId.AgentSandboxLspServers, AgentHostSandboxKey.SandboxLspServers],
		[AgentSandboxSettingId.AgentSandboxAuthenticateGit, AgentHostSandboxKey.AuthenticateGit],
		[AgentSandboxSettingId.AgentSandboxAuthenticateGh, AgentHostSandboxKey.AuthenticateGh],
		[AgentSandboxSettingId.AgentSandboxAllowDevToolAccess, AgentHostSandboxKey.AllowDevToolAccess],
		[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork, AgentHostSandboxKey.AllowLocalNetwork],
	]) {
		test(`forwards ${key} changes to connected hosts`, async () => {
			const { local, configurationService } = setup(disposables, { [key]: true });
			local.setRootState(rootStateWithSandboxSchema());
			for (const value of [false, true]) {
				await configurationService.setUserConfiguration(key, value);
				configurationService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectsConfiguration: section => section === key,
					affectedKeys: new Set([key]),
					change: { keys: [key], overrides: [] },
				});
			}
			assert.deepStrictEqual(local.dispatched, [true, false, true].map(value => ({
				type: ActionType.RootConfigChanged,
				config: { [AgentHostSandboxConfigKey.Sandbox]: { [hostKey]: value } },
			})));
		});
	}

	test('does not push back after initial push when the host updates rootState', () => {
		const { local } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		// Initial hydration triggers exactly one push.
		local.setRootState(rootStateWithSandboxSchema());
		assert.strictEqual(local.dispatched.length, 1);

		// Subsequent rootState changes from the host side (different sandbox
		// values, unrelated config keys, anything) must NOT trigger another
		// push — that's the push-back loop the forwarder is designed to avoid.
		local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off }));
		local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.AllowUnsandboxedCommands]: true }));
		local.setRootState(rootStateWithSandboxSchema());

		assert.strictEqual(local.dispatched.length, 1);
	});

	test('forwards user-configured paths and clears them when reset', async () => {
		const key = AgentSandboxSettingId.AgentSandboxUserConfiguredPaths;
		const paths = { readwritePaths: ['C:/work'], readonlyPaths: ['~/reference'], deniedPaths: ['./private'] };
		const { local, configurationService } = setup(disposables, { [key]: paths });
		local.setRootState(rootStateWithSandboxSchema());
		await configurationService.setUserConfiguration(key, {});
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectsConfiguration: section => section === key,
			affectedKeys: new Set([key]),
			change: { keys: [key], overrides: [] },
		});
		assert.deepStrictEqual(local.dispatched, [paths, {}].map(value => ({
			type: ActionType.RootConfigChanged,
			config: { [AgentHostSandboxConfigKey.Sandbox]: { [AgentHostSandboxKey.UserConfiguredPaths]: value } },
		})));
	});

	test('forwards credential host maps to local and remote hosts and omits them on reset', async () => {
		const key = AgentSandboxSettingId.AgentSandboxCredentialEnvVars;
		const initial = { API_TOKEN: { injectHosts: ['api.example.org'] } };
		const changed = { OTHER_TOKEN: { injectHosts: ['other.example.org'] } };
		const { local, remote, configurationService } = setup(disposables, { [key]: initial });
		const remoteConnection = remote.addConnection('remote.example:9000');
		for (const connection of [local, remoteConnection]) {
			connection.setRootState(rootStateWithSandboxSchema());
		}
		for (const value of [changed, {}, null]) {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: section => section === key,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
			});
			for (const connection of [local, remoteConnection]) {
				connection.setRootState(rootStateWithSandboxSchema(value === null ? {} : { credentials: { envVars: value } }));
			}
		}
		const expected = [initial, changed, {}, null].map(envVars => ({
			type: ActionType.RootConfigChanged,
			config: { sandbox: envVars === null ? {} : { credentials: { envVars } } },
		}));
		assert.deepStrictEqual([local.dispatched, remoteConnection.dispatched], [expected, expected]);
	});

	test('does not forward the removed masked environment variables setting to local or remote hosts', async () => {
		const key = 'chat.agent.sandbox.maskedEnvironmentVariables';
		const initial = { envVars: { MY_API_TOKEN: { injectHosts: ['api.example.com'] } } };
		const changed = { envVars: { MY_API_TOKEN: { injectHosts: ['other.example.com'] } } };
		const { local, remote, configurationService } = setup(disposables, { [key]: initial });
		local.setRootState(rootStateWithSandboxSchema());
		const remoteConnection = remote.addConnection('remote.example:9000');
		remoteConnection.setRootState(rootStateWithSandboxSchema());
		for (const value of [changed, {}]) {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: section => section === key,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
			});
		}
		assert.deepStrictEqual([local.dispatched, remoteConnection.dispatched], [[], []]);
	});

	test('does not re-push to existing connections when a new remote appears', () => {
		const { local, remote } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });
		local.setRootState(rootStateWithSandboxSchema());
		assert.strictEqual(local.dispatched.length, 1);

		const firstRemote = remote.addConnection('remote-a.example:9000');
		firstRemote.setRootState(rootStateWithSandboxSchema());
		assert.strictEqual(firstRemote.dispatched.length, 1);
		assert.strictEqual(local.dispatched.length, 1);

		// Adding a second remote must not cause a redundant push to the local
		// host or to the already-pushed first remote.
		const secondRemote = remote.addConnection('remote-b.example:9000');
		secondRemote.setRootState(rootStateWithSandboxSchema());

		assert.strictEqual(local.dispatched.length, 1);
		assert.strictEqual(firstRemote.dispatched.length, 1);
		assert.strictEqual(secondRemote.dispatched.length, 1);
	});

	test('cleans up the pending listener when a remote disconnects before hydrating', () => {
		const { remote } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On });

		const remoteConn = remote.addConnection('remote.example:9000');
		// Connection never hydrates → forwarder is still subscribed to its
		// rootState.onDidChange waiting for the schema.
		assert.deepStrictEqual(remoteConn.dispatched, []);

		remote.removeConnection('remote.example:9000');
		// If the listener wasn't disposed, the leak checker (see
		// ensureNoDisposablesAreLeakedInTestSuite) would flag it at teardown.
		// Firing here would also throw if the connection was still observed
		// after removal — explicitly assert no late dispatch happens.
		remoteConn.setRootState(rootStateWithSandboxSchema());
		assert.deepStrictEqual(remoteConn.dispatched, []);
	});

	suite('shared sandbox enablement', () => {
		for (const [settingId, sandboxKey] of [
			[AgentSandboxSettingId.AgentSandboxEnabled, AgentHostSandboxKey.Enabled],
		] as const) {
			for (const enabled of [true, false]) {
				test(`normalizes ${settingId}=${enabled} for the SDK shell`, () => {
					const { local } = setup(disposables, { [settingId]: enabled });

					local.setRootState(rootStateWithSandboxSchema());

					assert.deepStrictEqual(local.dispatched, [{
						type: ActionType.RootConfigChanged,
						config: {
							[AgentHostSandboxConfigKey.Sandbox]: {
								[sandboxKey]: enabled ? AgentSandboxEnabledValue.On : AgentSandboxEnabledValue.Off,
							},
						},
					}]);
				});
			}
		}

		test('does not forward sandbox configuration when general settings are absent', () => {
			const { local } = setup(disposables, {});

			local.setRootState(rootStateWithSandboxSchema());

			assert.deepStrictEqual(local.dispatched, []);
		});

		test('forwards user values verbatim when customTerminalTool is enabled', () => {
			const { local } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentSandboxSettingId.AgentSandboxAllowNetwork]: true,
				[AgentHostCustomTerminalToolEnabledSettingId]: true,
			});

			local.setRootState(rootStateWithSandboxSchema());

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
						[AgentHostSandboxKey.AllowNetwork]: true,
					}
				},
			}]);
		});

		test('enables the SDK sandbox on initial connection using the general settings', () => {
			const { local } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentSandboxSettingId.AgentSandboxAllowNetwork]: false,
				[AgentSandboxSettingId.AgentSandboxLinuxFileSystem]: { denyRead: ['./deniedRead/', '~/.ssh/'], allowRead: [], allowWrite: [], denyWrite: ['./deniedWrite/'] },
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});

			local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off }));

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
						[AgentHostSandboxKey.AllowNetwork]: false,
						[AgentHostSandboxKey.LinuxFileSystem]: { denyRead: ['./deniedRead/', '~/.ssh/'], allowRead: [], allowWrite: [], denyWrite: ['./deniedWrite/'] },
					},
				},
			}]);
		});

		test('forwards disabled sandboxing for the SDK shell', () => {
			const { local } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.Off,
				[AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands]: true,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});

			local.setRootState(rootStateWithSandboxSchema());

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off,
						[AgentHostSandboxKey.AllowUnsandboxedCommands]: true,
					},
				},
			}]);
		});

		test('forwards the separate allowNetwork policy for the non-Windows SDK sandbox', () => {
			const { local } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentSandboxSettingId.AgentSandboxAllowNetwork]: true,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});

			local.setRootState(rootStateWithSandboxSchema());

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
						[AgentHostSandboxKey.AllowNetwork]: true,
					},
				},
			}]);
		});

		test('enables sandboxing with the shared setting', () => {
			const { local } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});

			local.setRootState(rootStateWithSandboxSchema());

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
					},
				},
			}]);
		});

		test('re-dispatches when the unified sandbox setting is enabled', () => {
			const { local, configurationService } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.Off,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});
			local.setRootState(rootStateWithSandboxSchema({
				[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off,
			}));
			assert.deepStrictEqual(local.dispatched, []);

			configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.On);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: key => key === AgentSandboxSettingId.AgentSandboxEnabled,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxEnabled]),
				change: { keys: [AgentSandboxSettingId.AgentSandboxEnabled], overrides: [] },
			});

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
					},
				},
			}]);
		});

		test('re-dispatches when general sandboxing is disabled', () => {
			const { local, configurationService } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});
			local.setRootState(rootStateWithSandboxSchema({
				[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
			}));
			assert.deepStrictEqual(local.dispatched, []);

			configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxEnabled,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxEnabled]),
				change: { keys: [AgentSandboxSettingId.AgentSandboxEnabled], overrides: [] },
			});

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.Off,
					},
				},
			}]);
		});

		test('forwards the separate allowNetwork policy when SDK sandboxing is on', () => {
			const { local, configurationService } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});
			local.setRootState(rootStateWithSandboxSchema({
				[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
			}));
			assert.deepStrictEqual(local.dispatched, []);

			configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowNetwork, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxAllowNetwork,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxAllowNetwork]),
				change: { keys: [AgentSandboxSettingId.AgentSandboxAllowNetwork], overrides: [] },
			});

			assert.deepStrictEqual(local.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.Sandbox]: {
						[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On,
						[AgentHostSandboxKey.AllowNetwork]: true,
					},
				},
			}]);
		});

		test('does not change sandbox enablement when switching terminal implementations', () => {
			const { local, configurationService } = setup(disposables, {
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.On,
				[AgentHostCustomTerminalToolEnabledSettingId]: false,
			});
			local.setRootState(rootStateWithSandboxSchema({ [AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue.On }));

			configurationService.setUserConfiguration(AgentHostCustomTerminalToolEnabledSettingId, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: (key: string) => key === AgentHostCustomTerminalToolEnabledSettingId,
				affectedKeys: new Set([AgentHostCustomTerminalToolEnabledSettingId]),
				change: { keys: [AgentHostCustomTerminalToolEnabledSettingId], overrides: [] },
			});

			assert.deepStrictEqual(local.dispatched, []);
		});
	});

	suite('sandbox profile sync on reconnect', () => {
		const profilesEnabled = { [AgentSandboxSettingId.AgentSandboxProfilesEnabled]: true };

		test('pushes a newer local sandbox profile when a host reconnects', () => {
			const { remote, storageService } = setup(disposables, profilesEnabled);
			writeSandboxProfiles(storageService, [{
				id: 'strict',
				name: 'Strict',
				settings: {
					[AgentNetworkDomainSettingId.AllowedNetworkDomains]: ['google.com'],
					[AgentNetworkDomainSettingId.DeniedNetworkDomains]: ['foo.com'],
				},
				updatedAt: 200,
			}]);

			const conn = remote.addConnection('ssh:build');
			conn.setRootState(rootStateWithSandboxSchema({}, {
				id: 'strict',
				name: 'Strict',
				sandbox: { [AgentHostSandboxKey.AllowedNetworkDomains]: [] },
				updatedAt: 100,
			}));

			assert.deepStrictEqual(conn.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.SandboxProfile]: {
						id: 'strict',
						name: 'Strict',
						sandbox: {
							[AgentHostSandboxKey.AllowedNetworkDomains]: ['google.com'],
							[AgentHostSandboxKey.DeniedNetworkDomains]: ['foo.com'],
						},
						updatedAt: 200,
					},
				},
			}]);
		});

		test('does not overwrite a host whose profile is newer or when local profile has no timestamp', () => {
			const { remote, storageService } = setup(disposables, profilesEnabled);
			writeSandboxProfiles(storageService, [
				{
					id: 'strict',
					name: 'Strict',
					settings: { [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false },
					updatedAt: 100,
				},
				{
					id: 'legacy',
					name: 'Legacy',
					settings: { [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false },
				},
			]);

			const newerHost = remote.addConnection('ssh:newer');
			newerHost.setRootState(rootStateWithSandboxSchema({}, {
				id: 'strict',
				name: 'Strict',
				sandbox: { [AgentHostSandboxKey.AllowNetwork]: true },
				updatedAt: 300,
			}));

			const legacyHost = remote.addConnection('ssh:legacy');
			legacyHost.setRootState(rootStateWithSandboxSchema({}, {
				id: 'legacy',
				name: 'Legacy',
				sandbox: { [AgentHostSandboxKey.AllowNetwork]: true },
			}));

			assert.deepStrictEqual([newerHost.dispatched, legacyHost.dispatched], [[], []]);
		});

		test('pushes a newer local timestamp even when the content matches, so an older edit from another device cannot win later', () => {
			const { remote, storageService } = setup(disposables, profilesEnabled);
			writeSandboxProfiles(storageService, [{
				id: 'strict',
				name: 'Strict',
				settings: { [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false },
				updatedAt: 300,
			}]);
			const conn = remote.addConnection('ssh:build');
			conn.setRootState(rootStateWithSandboxSchema({}, {
				id: 'strict',
				name: 'Strict',
				sandbox: { [AgentHostSandboxKey.AllowNetwork]: false },
				updatedAt: 100,
			}));

			assert.deepStrictEqual(conn.dispatched, [{
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.SandboxProfile]: {
						id: 'strict',
						name: 'Strict',
						sandbox: { [AgentHostSandboxKey.AllowNetwork]: false },
						updatedAt: 300,
					},
				},
			}]);
		});

		test('does not push while sandbox profiles are off, and pushes once they are turned on', async () => {
			const { remote, storageService, configurationService } = setup(disposables, { [AgentSandboxSettingId.AgentSandboxProfilesEnabled]: false });
			writeSandboxProfiles(storageService, [{
				id: 'strict',
				name: 'Strict',
				settings: { [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false },
				updatedAt: 200,
			}]);
			const conn = remote.addConnection('ssh:build');
			conn.setRootState(rootStateWithSandboxSchema({}, {
				id: 'strict',
				name: 'Strict',
				sandbox: { [AgentHostSandboxKey.AllowNetwork]: true },
				updatedAt: 100,
			}));
			const whileOff = [...conn.dispatched];

			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxProfilesEnabled, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxProfilesEnabled,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxProfilesEnabled]),
				change: { keys: [AgentSandboxSettingId.AgentSandboxProfilesEnabled], overrides: [] },
			});

			assert.deepStrictEqual({ whileOff, afterTurningOn: conn.dispatched }, {
				whileOff: [],
				afterTurningOn: [{
					type: ActionType.RootConfigChanged,
					config: {
						[AgentHostSandboxConfigKey.SandboxProfile]: {
							id: 'strict',
							name: 'Strict',
							sandbox: { [AgentHostSandboxKey.AllowNetwork]: false },
							updatedAt: 200,
						},
					},
				}],
			});
		});
	});

	suite('per-source sandbox forwarding (sandboxBySource)', () => {
		test('writes under sandboxBySource[sourceId] without touching legacy root sandbox and waits for profile config reload before forwarding', async () => {
			const profileA = toUserDataProfile('profile-a', 'Default', URI.file('/profiles/a'), URI.file('/profiles/a'));
			const profileB = toUserDataProfile('profile-b', 'Secondary', URI.file('/profiles/b'), URI.file('/profiles/b'));
			const profileService = disposables.add(new UserDataProfileService(profileA));

			const instantiationService = disposables.add(new TestInstantiationService());
			const local = new MockAgentHostService();
			disposables.add({ dispose: () => local.dispose() });
			const remote = new MockRemoteAgentHostService();
			disposables.add({ dispose: () => remote.dispose() });
			const storageService = disposables.add(new InMemoryStorageService());
			const config = new TestConfigurationService({
				[AgentSandboxSettingId.AgentSandboxEnabled]: AgentSandboxEnabledValue.Off,
				[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true,
			});

			// Simulate ConfigurationService's async profile reload joined onto onDidChangeCurrentProfile.
			const reloadB = new DeferredPromise<void>();
			disposables.add(profileService.onDidChangeCurrentProfile(e => {
				e.join((async () => {
					await reloadB.p;
					await config.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.On);
					await config.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowLocalNetwork, false);
				})());
			}));

			instantiationService.stub(IAgentHostService, local);
			instantiationService.stub(IRemoteAgentHostService, remote);
			instantiationService.stub(IConfigurationService, config);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IPathService, new TestPathService());
			instantiationService.stub(IStorageService, storageService);
			instantiationService.stub(IUserDataProfileService, profileService);
			const connectionsService = disposables.add(instantiationService.createInstance(AgentHostConnectionsService));
			instantiationService.stub(IAgentHostConnectionsService, connectionsService);
			disposables.add(instantiationService.createInstance(AgentHostSandboxForwarder));

			local.setRootState({
				agents: [],
				config: {
					schema: {
						type: 'object',
						properties: {
							[AgentHostSandboxConfigKey.Sandbox]: { type: 'object', title: 'Agent Sandbox' },
							[AgentHostSandboxConfigKey.SandboxBySource]: { type: 'object', title: 'Agent Sandbox by Profile' },
						},
					},
					values: {
						[AgentHostSandboxConfigKey.Sandbox]: { enabled: 'on' },
						[AgentHostSandboxConfigKey.SandboxBySource]: {},
					},
				},
			});
			await Promise.resolve();
			await Promise.resolve();

			const firstPatch = (local.dispatched[0] as IRootConfigChangedAction).config;
			const sourceA = Object.keys(firstPatch[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, unknown>)[0];

			// Switch from profile A to profile B: currentProfile is already B while config still holds A's values.
			const switchPromise = profileService.updateCurrentProfile(profileB);
			await Promise.resolve();
			await Promise.resolve();
			const dispatchesWhileLoadingB = local.dispatched.length;

			// Finish loading B's configuration and let updateCurrentProfile settle.
			reloadB.complete();
			await switchPromise;
			await Promise.resolve();
			await Promise.resolve();

			const secondPatch = (local.dispatched[1] as IRootConfigChangedAction).config;
			const sourceB = Object.keys(secondPatch[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, unknown>)[0];

			assert.deepStrictEqual({
				legacyTouched: local.dispatched.some(a => a.type === ActionType.RootConfigChanged && Object.hasOwn(a.config, AgentHostSandboxConfigKey.Sandbox)),
				dispatchesWhileLoadingB,
				totalDispatches: local.dispatched.length,
				distinctSources: sourceA !== sourceB,
				entryA: (firstPatch[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, unknown>)[sourceA],
				entryB: (secondPatch[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, unknown>)[sourceB],
			}, {
				legacyTouched: false,
				dispatchesWhileLoadingB: 1,
				totalDispatches: 2,
				distinctSources: true,
				entryA: { rules: { enabled: 'off', allowLocalNetwork: true } },
				entryB: { rules: { enabled: 'on', allowLocalNetwork: false } },
			});
		});
	});
});
