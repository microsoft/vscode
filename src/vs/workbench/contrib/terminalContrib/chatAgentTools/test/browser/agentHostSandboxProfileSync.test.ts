/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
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
import { AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { TestPathService } from '../../../../../test/browser/workbenchTestServices.js';
import { AgentHostSandboxProfileSync } from '../../browser/agentHostSandboxProfileSync.js';
import { AgentHostSandboxSettingsForwarder } from '../../browser/agentHostSandboxSettingsForwarder.js';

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

function rootStateWithSandboxSchema(sandboxDefaults: Record<string, unknown> = {}, sandboxProfile?: Record<string, unknown>): RootState {
	return {
		agents: [],
		config: {
			schema: {
				type: 'object',
				properties: {
					[AgentHostSandboxConfigKey.SandboxDefaults]: { type: 'object', title: 'Sandbox Defaults' },
					...(sandboxProfile !== undefined ? { [AgentHostSandboxConfigKey.SandboxProfile]: { type: 'object', title: 'Sandbox Profile' } } : undefined),
				},
			},
			values: {
				[AgentHostSandboxConfigKey.SandboxDefaults]: sandboxDefaults,
				...(sandboxProfile !== undefined ? { [AgentHostSandboxConfigKey.SandboxProfile]: sandboxProfile } : undefined),
			},
		},
	};
}

interface ITestSetup {
	sync: AgentHostSandboxProfileSync;
	local: MockAgentHostService;
	remote: MockRemoteAgentHostService;
	configurationService: TestConfigurationService;
	storageService: InMemoryStorageService;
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
	instantiationService.stub(IAgentHostService, local);
	instantiationService.stub(IRemoteAgentHostService, remote);
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(ILogService, new NullLogService());
	instantiationService.stub(IPathService, new TestPathService());
	instantiationService.stub(IStorageService, storageService);
	const connectionsService = disposables.add(instantiationService.createInstance(AgentHostConnectionsService));
	instantiationService.stub(IAgentHostConnectionsService, connectionsService);

	const sync = disposables.add(instantiationService.createInstance(AgentHostSandboxProfileSync));
	disposables.add(instantiationService.createInstance(AgentHostSandboxSettingsForwarder));
	return { sync, local, remote, configurationService, storageService };
}

/** The root state of a host with one set of sandbox values for all of its chats, or `undefined` for one without any. */
function olderHostRootState(sandbox: Record<string, unknown> | undefined): RootState {
	return {
		agents: [],
		config: {
			schema: { type: 'object', properties: sandbox ? { [AgentHostSandboxConfigKey.Sandbox]: { type: 'object', title: 'Sandbox' } } : {} },
			values: sandbox ? { [AgentHostSandboxConfigKey.Sandbox]: sandbox } : {},
		},
	};
}

// =============================================================================

suite('AgentHostSandboxProfileSync', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();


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

	suite('sandbox settings for older hosts', () => {
		const settings = { [AgentSandboxSettingId.AgentSandboxEnabled]: 'on', [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false };
		const pushed = (sandbox: Record<string, unknown>) => ({ type: ActionType.RootConfigChanged, config: { [AgentHostSandboxConfigKey.Sandbox]: sandbox } });

		test('only a host with one set of sandbox values for all chats receives this window\'s settings', () => {
			const { remote } = setup(disposables, settings);
			const older = remote.addConnection('ssh:older');
			const current = remote.addConnection('ssh:current');
			const withoutSandbox = remote.addConnection('ssh:without-sandbox');
			const beforeSchema = [...older.dispatched];
			older.setRootState(olderHostRootState({ enabled: 'off' }));
			current.setRootState(rootStateWithSandboxSchema());
			withoutSandbox.setRootState(olderHostRootState(undefined));
			assert.deepStrictEqual({ beforeSchema, older: older.dispatched, current: current.dispatched, withoutSandbox: withoutSandbox.dispatched }, {
				beforeSchema: [],
				older: [pushed({ enabled: 'on', allowNetwork: false })],
				current: [],
				withoutSandbox: [],
			});
		});

		test('pushes a changed setting, but not values the host already has', async () => {
			const { remote, configurationService } = setup(disposables, settings);
			const older = remote.addConnection('ssh:older');
			older.setRootState(olderHostRootState({ enabled: 'on', allowNetwork: false }));
			const unchanged = [...older.dispatched];
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowNetwork, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxAllowNetwork,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxAllowNetwork]),
				change: { keys: [AgentSandboxSettingId.AgentSandboxAllowNetwork], overrides: [] },
			});
			assert.deepStrictEqual({ unchanged, changed: older.dispatched }, {
				unchanged: [],
				changed: [pushed({ enabled: 'on', allowNetwork: true })],
			});
		});
	});
});
