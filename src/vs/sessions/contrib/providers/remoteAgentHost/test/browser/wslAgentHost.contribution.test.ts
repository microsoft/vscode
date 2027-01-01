/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentHostTransportFailureReason } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { IWSLRemoteAgentHostService, type IWSLAgentHostConnection } from '../../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { type IEntryDrivenProviderOptions } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/entryDrivenProviderContribution.js';
import { RemoteAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { shouldPauseWSLReconnectAfterFailure, WSLAgentHostContribution } from '../../browser/wslAgentHost.contribution.js';

suite('shouldPauseWSLReconnectAfterFailure', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('pauses reconnect after cancellation but not after regular failures', () => {
		assert.deepStrictEqual({
			cancellation: shouldPauseWSLReconnectAfterFailure(new CancellationError()),
			regularError: shouldPauseWSLReconnectAfterFailure(new Error('boom')),
		}, {
			cancellation: true,
			regularError: false,
		});
	});
});

interface IWSLDisconnectHarness {
	_reconnectStates: { deleteAndDispose(key: string): void };
	_wslService: { disconnect(distro: string, options?: { readonly keepEntry?: boolean }): Promise<void> };
	_remoteAgentHostService: { removeRemoteAgentHost(address: string): Promise<void> };
	_reconcile(): void;
	_disconnectWSLOnDemand(distro: string, address: string): Promise<void>;
	_removeWSLOnDemand(distro: string, address: string): Promise<void>;
}

interface IWSLConnectionWiringHarness {
	_remoteAgentHostService: {
		readonly connections: readonly {
			readonly address: string;
			readonly defaultDirectory?: string;
			readonly status: RemoteAgentHostConnectionStatus;
		}[];
		getConnection(address: string): IAgentConnection | undefined;
	};
	_providerInstances: Map<string, {
		setConnection(connection: IAgentConnection, defaultDirectory?: string): void;
		clearConnection(): void;
	}>;
	_wiredAddresses: Set<string>;
	_wireConnections(): void;
}

interface IWSLConnectionStatusHarness {
	_remoteAgentHostService: {
		readonly connections: readonly {
			readonly address: string;
			readonly status: RemoteAgentHostConnectionStatus;
		}[];
	};
	_providerInstances: Map<string, {
		readonly connectionStatus: { get(): RemoteAgentHostConnectionStatus };
		setConnectionStatus(status: RemoteAgentHostConnectionStatus): void;
	}>;
	_updateConnectionStatuses(): void;
}

suite('WSLAgentHostContribution disconnect', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createDisconnectHarness(disconnected: Promise<void>) {
		const calls: string[] = [];
		const contribution = Object.create(WSLAgentHostContribution.prototype) as IWSLDisconnectHarness;
		contribution._reconnectStates = { deleteAndDispose: key => { calls.push(`state:${key}`); } };
		contribution._wslService = {
			disconnect: async (distro, options) => {
				calls.push(`wsl:${distro}${options?.keepEntry ? ':keep' : ''}`);
				await disconnected;
			},
		};
		contribution._remoteAgentHostService = {
			removeRemoteAgentHost: async address => { calls.push(`remove:${address}`); },
		};
		contribution._reconcile = () => { calls.push('reconcile'); };
		return { calls, contribution };
	}

	test('marks the distro disconnected, keeping it, before tearing down the connection', async () => {
		const disconnected = new DeferredPromise<void>();
		const { calls, contribution } = createDisconnectHarness(disconnected.p);

		// The disconnected mark is what stops the host from being desired. It has
		// to land before the connection is torn down, or reconciliation still sees
		// the host as desired and re-dials it.
		const pending = contribution._disconnectWSLOnDemand('Ubuntu', 'wsl:Ubuntu');
		await timeout(0);
		assert.deepStrictEqual(calls, ['state:Ubuntu', 'wsl:Ubuntu:keep']);

		disconnected.complete();
		await pending;
		assert.deepStrictEqual(calls, ['state:Ubuntu', 'wsl:Ubuntu:keep', 'remove:wsl:Ubuntu', 'reconcile']);
	});

	test('removing forgets the cached distro', async () => {
		const { calls, contribution } = createDisconnectHarness(Promise.resolve());

		await contribution._removeWSLOnDemand('Ubuntu', 'wsl:Ubuntu');

		assert.deepStrictEqual(calls, ['state:Ubuntu', 'wsl:Ubuntu', 'remove:wsl:Ubuntu', 'reconcile']);
	});
});

suite('WSLAgentHostContribution restore after disconnect', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a distro disconnected before startup reports the disconnect to restore and is dialed only by an explicit connect', () => runWithFakedTimers({}, async () => {
		const disconnected = new Set(['Ubuntu']);
		const calls: string[] = [];
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConfiguredEntries = Event.None;
			override readonly onDidChangeConnections = Event.None;
			override readonly connections = [];
			override readonly configuredEntries = [];
			override reconnect(address: string, userInitiated?: boolean): void {
				calls.push(`reconnect:${address}:${userInitiated}`);
			}
		}());
		instantiation.stub(IWSLRemoteAgentHostService, new class extends mock<IWSLRemoteAgentHostService>() {
			override readonly onDidReportConnectProgress = Event.None;
			override getCachedDistros() { return [{ distro: 'Ubuntu', name: 'Ubuntu' }]; }
			override isDisconnected(distro: string): boolean { return disconnected.has(distro); }
			override async listRunningDistros(): Promise<string[]> { return ['Ubuntu']; }
			override async reconnect(distro: string, _name: string, userInitiated?: boolean): Promise<IWSLAgentHostConnection> {
				disconnected.delete(distro);
				calls.push(`wsl:${distro}:${userInitiated}`);
				return new class extends mock<IWSLAgentHostConnection>() { }();
			}
		}());
		instantiation.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(ISessionsProvidersService, {});
		instantiation.stub(INotificationService, new TestNotificationService());
		const providers = new Map<string, { options: IEntryDrivenProviderOptions; status?: RemoteAgentHostConnectionStatus; unpublished: boolean }>();
		const contribution = store.add(instantiation.createInstance(class extends WSLAgentHostContribution {
			protected override _createProvider(address: string, name: string, options: IEntryDrivenProviderOptions) {
				const state: { options: IEntryDrivenProviderOptions; status?: RemoteAgentHostConnectionStatus; unpublished: boolean } = { options, unpublished: false };
				const provider = new class extends mock<RemoteAgentHostSessionsProvider>() {
					override get defaultLabel(): string { return name; }
					override setConnectionStatus(status: RemoteAgentHostConnectionStatus): void { state.status = status; }
					override unpublishCachedSessions(): void { state.unpublished = true; }
				}();
				const resources = new DisposableStore();
				this._providerStores.set(address, resources);
				this._providerInstances.set(address, provider);
				providers.set(address, state);
				resources.add(toDisposable(() => {
					this._providerInstances.delete(address);
					providers.delete(address);
				}));
				return provider;
			}
		}));
		const options = providers.get('wsl:Ubuntu')?.options;
		assert.ok(options?.connectOnDemand && options.isUserDisconnected);

		// Covers the poll that redials distros that are running again.
		await timeout(600_000);
		const state = providers.get('wsl:Ubuntu');
		const afterStartup = { calls: calls.slice(), userDisconnected: options.isUserDisconnected(), provider: { status: state?.status, unpublished: state?.unpublished } };

		await options.connectOnDemand();
		contribution.dispose();

		assert.deepStrictEqual({ afterStartup, afterConnect: { calls, userDisconnected: options.isUserDisconnected() } }, {
			afterStartup: {
				calls: [],
				userDisconnected: true,
				provider: { status: RemoteAgentHostConnectionStatus.disconnected, unpublished: true },
			},
			afterConnect: {
				calls: ['wsl:Ubuntu:true'],
				userDisconnected: false,
			},
		});
	}));
});

suite('WSLAgentHostContribution connection wiring', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('clears a wired provider when its connection disconnects or vanishes without clearing an unwired provider', () => {
		const address = 'wsl:Ubuntu';
		const connection = {} as IAgentConnection;
		const calls: string[] = [];
		let connections: { address: string; defaultDirectory?: string; status: RemoteAgentHostConnectionStatus }[] = [{
			address,
			status: RemoteAgentHostConnectionStatus.connected,
		}];
		const contribution = Object.create(WSLAgentHostContribution.prototype) as IWSLConnectionWiringHarness;
		contribution._remoteAgentHostService = {
			get connections() { return connections; },
			getConnection: requestedAddress => requestedAddress === address ? connection : undefined,
		};
		contribution._providerInstances = new Map([
			[address, {
				setConnection: () => calls.push('wired:set'),
				clearConnection: () => calls.push('wired:clear'),
			}],
			['wsl:unwired', {
				setConnection: () => calls.push('unwired:set'),
				clearConnection: () => calls.push('unwired:clear'),
			}],
		]);
		contribution._wiredAddresses = new Set();

		contribution._wireConnections();
		connections = [{ address, defaultDirectory: '/home/ubuntu', status: RemoteAgentHostConnectionStatus.disconnected }];
		contribution._wireConnections();
		connections = [];
		contribution._wireConnections();

		assert.deepStrictEqual({ calls, wiredAddresses: [...contribution._wiredAddresses] }, {
			calls: ['wired:set', 'wired:clear'],
			wiredAddresses: [],
		});
	});

	test('propagates the status of a failed WSL connection entry', () => {
		const address = 'wsl:Ubuntu';
		let status = RemoteAgentHostConnectionStatus.connecting;
		const contribution = Object.create(WSLAgentHostContribution.prototype) as IWSLConnectionStatusHarness;
		contribution._remoteAgentHostService = {
			connections: [{ address, status: RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning) }],
		};
		contribution._providerInstances = new Map([[
			address,
			{
				connectionStatus: { get: () => status },
				setConnectionStatus: nextStatus => { status = nextStatus; },
			},
		]]);

		contribution._updateConnectionStatuses();

		assert.deepStrictEqual(status, RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning));
	});
});
