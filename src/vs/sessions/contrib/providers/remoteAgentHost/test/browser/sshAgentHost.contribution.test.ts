/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { type IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { getEntryAddress, IRemoteAgentHostService, IRemoteAgentHostSSHConnection, RemoteAgentHostAutoConnectSettingId, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, RemoteAgentHostsSettingId, type IRemoteAgentHostConnectionInfo, type IRemoteAgentHostEntry } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ISSHRemoteAgentHostService, SSHAuthenticationFailedError, SSHHostKeyDeniedError } from '../../../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { IConfigurationService, type IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { SyncDescriptor } from '../../../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { type IEntryDrivenProviderOptions } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/entryDrivenProviderContribution.js';
import { ManagedReconnectState } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/managedReconnectAgentHostContribution.js';
import { RemoteAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { disconnectSSHEntry, sshConnectionKey } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteHostOptions.js';
import { shouldPauseSSHReconnectAfterFailure, SSHAgentHostContribution } from '../../browser/sshAgentHost.contribution.js';

suite('SSHAgentHostContribution reconnect ownership', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(autoConnect: boolean, connect: () => Promise<void>, options?: { readonly disconnectedAtStartup?: boolean }) {
		const connectionsChanged = store.add(new Emitter<void>());
		const entriesChanged = store.add(new Emitter<void>());
		const configuration = new TestConfigurationService({
			[RemoteAgentHostsEnabledSettingId]: true,
			[RemoteAgentHostAutoConnectSettingId]: autoConnect,
		});
		store.add(configuration.onDidChangeConfigurationEmitter);
		const machine: IRemoteAgentHostEntry = {
			name: 'Machine',
			connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:machine', sshConfigHost: 'machine', hostName: 'machine.example' },
		};
		let entries: IRemoteAgentHostEntry[] = options?.disconnectedAtStartup ? [] : [machine];
		const calls: { address: string; userInitiated: boolean | undefined }[] = [];
		const disconnectedEntries = observableValue<readonly IRemoteAgentHostEntry[]>('disconnectedEntries', options?.disconnectedAtStartup ? [machine] : []);
		const remote = new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConfiguredEntries = entriesChanged.event;
			override readonly onDidChangeConnections = connectionsChanged.event;
			override readonly connections = [];
			override get configuredEntries() { return entries; }
			override reconnect(address: string, userInitiated?: boolean): void {
				calls.push({ address, userInitiated });
			}
			override async waitForConnection(address: string): Promise<IRemoteAgentHostConnectionInfo> {
				await connect();
				return { address, name: 'Machine', status: RemoteAgentHostConnectionStatus.connected };
			}
			override async removeRemoteAgentHost(address: string): Promise<void> {
				entries = entries.filter(entry => getEntryAddress(entry) !== address);
				entriesChanged.fire();
				connectionsChanged.fire();
			}
		}();
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IRemoteAgentHostService, remote);
		instantiation.stub(ISSHRemoteAgentHostService, new class extends mock<ISSHRemoteAgentHostService>() {
			override readonly disconnectedEntries = disconnectedEntries;
			override async disconnect(host: string, options?: { readonly keepEntry?: boolean }): Promise<void> {
				const entry = [...entries, ...disconnectedEntries.get()].find(candidate => getEntryAddress(candidate) === host);
				entries = entries.filter(candidate => candidate !== entry);
				disconnectedEntries.set(disconnectedEntries.get().filter(candidate => candidate !== entry).concat(options?.keepEntry && entry ? [entry] : []), undefined);
				entriesChanged.fire();
			}
			override clearDisconnected(address: string): void {
				const entry = disconnectedEntries.get().find(candidate => getEntryAddress(candidate) === address);
				if (entry) {
					entries = [...entries, entry];
					disconnectedEntries.set(disconnectedEntries.get().filter(candidate => candidate !== entry), undefined);
					entriesChanged.fire();
				}
			}
		}());
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(ISessionsProvidersService, {});
		instantiation.stub(INotificationService, new TestNotificationService());
		instantiation.stub(ITelemetryService, NullTelemetryService);
		const providers = new Map<string, IEntryDrivenProviderOptions>();
		const providerStates = new Map<string, { status?: RemoteAgentHostConnectionStatus; unpublished: boolean }>();
		let reconciliations = 0;
		const contribution = store.add(instantiation.createInstance(class extends SSHAgentHostContribution {
			protected override _reconcile(): void {
				reconciliations++;
				super._reconcile();
			}

			protected override _createProvider(address: string, name: string, options: IEntryDrivenProviderOptions) {
				const state: { status?: RemoteAgentHostConnectionStatus; unpublished: boolean } = { unpublished: false };
				const provider = new class extends mock<RemoteAgentHostSessionsProvider>() {
					override get defaultLabel(): string { return name; }
					override setConnectionStatus(status: RemoteAgentHostConnectionStatus): void { state.status = status; }
					override unpublishCachedSessions(): void { state.unpublished = true; }
				}();
				const resources = new DisposableStore();
				this._providerStores.set(address, resources);
				this._providerInstances.set(address, provider);
				providers.set(address, options);
				providerStates.set(address, state);
				resources.add(toDisposable(() => {
					this._providerInstances.delete(address);
					providers.delete(address);
					providerStates.delete(address);
				}));
				return provider;
			}
		}));
		const provider = providers.get('ssh:machine');
		assert.ok(provider?.connectOnDemand && provider.disconnectOnDemand && provider.removeOnDemand && provider.isUserDisconnected);
		return {
			calls, connectionsChanged, entriesChanged, configuration, contribution, remote, disconnectedEntries, providerStates,
			connect: provider.connectOnDemand,
			disconnect: provider.disconnectOnDemand,
			remove: provider.removeOnDemand,
			isUserDisconnected: provider.isUserDisconnected,
			getReconciliations: () => reconciliations,
			fireConfigurationChange: (key: string) => configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string): boolean { return section === key; }
			}()),
		};
	}

	for (const autoConnect of [false, true]) {
		for (const { name, error } of [
			{ name: 'cancellation', error: new CancellationError() },
			{ name: 'host key denial', error: new SSHHostKeyDeniedError('machine') },
			{ name: 'authentication failure', error: new SSHAuthenticationFailedError('Credentials rejected') },
			{ name: 'network failure', error: new Error('connect ETIMEDOUT') },
		]) {
			test(`${name} is not retried by provider events or timers (auto-connect ${autoConnect})`, () => runWithFakedTimers({}, async () => {
				let failure: Error | undefined = error;
				const harness = createHarness(autoConnect, async () => {
					if (failure) {
						throw failure;
					}
				});
				await assert.rejects(harness.connect(), error);
				harness.connectionsChanged.fire();
				harness.entriesChanged.fire();
				harness.fireConfigurationChange(RemoteAgentHostsSettingId);
				harness.fireConfigurationChange(RemoteAgentHostAutoConnectSettingId);
				harness.fireConfigurationChange(RemoteAgentHostsEnabledSettingId);
				await timeout(180_000);
				const afterFailure = harness.calls.slice();

				failure = undefined;
				await harness.connect();
				harness.connectionsChanged.fire();
				await timeout(60_000);
				harness.contribution.dispose();

				assert.deepStrictEqual({ afterFailure, afterExplicitReconnect: harness.calls }, {
					afterFailure: [{ address: 'ssh:machine', userInitiated: true }],
					afterExplicitReconnect: [
						{ address: 'ssh:machine', userInitiated: true },
						{ address: 'ssh:machine', userInitiated: true },
					],
				});
			}));
		}
	}

	test('joins an in-flight explicit connection without starting another attempt', () => runWithFakedTimers({}, async () => {
		const connected = new DeferredPromise<void>();
		const harness = createHarness(false, () => connected.p);
		const first = harness.connect();
		const second = harness.connect();
		harness.connectionsChanged.fire();
		await timeout(60_000);
		await connected.complete();
		await Promise.all([first, second]);
		harness.contribution.dispose();

		assert.deepStrictEqual(harness.calls, [{ address: 'ssh:machine', userInitiated: true }]);
	}));

	test('removing a cancelled host cannot revive it on a later event or timer', () => runWithFakedTimers({}, async () => {
		const harness = createHarness(true, async () => { throw new CancellationError(); });
		await assert.rejects(harness.connect(), CancellationError);
		await harness.remove();
		harness.connectionsChanged.fire();
		await timeout(180_000);
		const providers = [...harness.providerStates.keys()];
		harness.contribution.dispose();

		assert.deepStrictEqual({ calls: harness.calls, entries: harness.remote.configuredEntries, disconnected: harness.disconnectedEntries.get(), providers }, {
			calls: [{ address: 'ssh:machine', userInitiated: true }],
			entries: [],
			disconnected: [],
			providers: [],
		});
	}));

	test('disconnecting keeps an offline provider without sessions that only an explicit connect dials again', () => runWithFakedTimers({}, async () => {
		const harness = createHarness(true, async () => { });
		await harness.connect();
		await harness.disconnect();
		harness.connectionsChanged.fire();
		harness.fireConfigurationChange(RemoteAgentHostAutoConnectSettingId);
		await timeout(180_000);
		const afterDisconnect = {
			calls: harness.calls.slice(),
			entries: harness.remote.configuredEntries.map(getEntryAddress),
			provider: { ...harness.providerStates.get('ssh:machine') },
		};

		await harness.connect();
		harness.contribution.dispose();

		assert.deepStrictEqual({ afterDisconnect, afterConnect: { calls: harness.calls, entries: harness.remote.configuredEntries.map(getEntryAddress) } }, {
			afterDisconnect: {
				calls: [{ address: 'ssh:machine', userInitiated: true }],
				entries: [],
				provider: { status: RemoteAgentHostConnectionStatus.disconnected, unpublished: true },
			},
			afterConnect: {
				calls: [{ address: 'ssh:machine', userInitiated: true }, { address: 'ssh:machine', userInitiated: true }],
				entries: ['ssh:machine'],
			},
		});
	}));

	test('a host disconnected before startup reports the disconnect to restore and is dialed only by an explicit connect', () => runWithFakedTimers({}, async () => {
		const harness = createHarness(true, async () => { }, { disconnectedAtStartup: true });
		harness.connectionsChanged.fire();
		harness.fireConfigurationChange(RemoteAgentHostAutoConnectSettingId);
		await timeout(180_000);
		const afterStartup = {
			calls: harness.calls.slice(),
			userDisconnected: harness.isUserDisconnected(),
			disconnected: harness.disconnectedEntries.get().map(getEntryAddress),
			provider: { ...harness.providerStates.get('ssh:machine') },
		};

		await harness.connect();
		harness.contribution.dispose();

		assert.deepStrictEqual({
			afterStartup,
			afterConnect: { calls: harness.calls, userDisconnected: harness.isUserDisconnected(), disconnected: harness.disconnectedEntries.get().map(getEntryAddress) },
		}, {
			afterStartup: {
				calls: [],
				userDisconnected: true,
				disconnected: ['ssh:machine'],
				provider: { status: RemoteAgentHostConnectionStatus.disconnected, unpublished: true },
			},
			afterConnect: {
				calls: [{ address: 'ssh:machine', userInitiated: true }],
				userDisconnected: false,
				disconnected: [],
			},
		});
	}));

	test('periodic reconciliation preserves offline providers without dialing and stops on disposal', () => runWithFakedTimers({}, async () => {
		const harness = createHarness(false, async () => { });
		const initial = harness.getReconciliations();
		await timeout(60_000);
		const afterTimer = harness.getReconciliations();
		harness.contribution.dispose();
		harness.connectionsChanged.fire();
		harness.entriesChanged.fire();
		harness.fireConfigurationChange(RemoteAgentHostsSettingId);
		await timeout(180_000);

		assert.deepStrictEqual({
			initial,
			afterTimer,
			afterDisposal: harness.getReconciliations(),
			calls: harness.calls,
		}, { initial: 1, afterTimer: 2, afterDisposal: 2, calls: [] });
	}));

	test('constructs a delayed SSH service once although its factory registration reconciles', () => {
		const entriesChanged = store.add(new Emitter<void>());
		let constructions = 0;
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConfiguredEntries = entriesChanged.event;
			override readonly onDidChangeConnections = Event.None;
			override readonly connections = [];
			override readonly configuredEntries = [];
		}());
		instantiation.stub(IConfigurationService, new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(ISessionsProvidersService, {});
		instantiation.stub(INotificationService, new TestNotificationService());
		instantiation.stub(ITelemetryService, NullTelemetryService);
		class DelayedSSHService extends mock<ISSHRemoteAgentHostService>() {
			override readonly disconnectedEntries: IObservable<readonly IRemoteAgentHostEntry[]>;
			constructor() {
				super();
				// Like the real service: registering its connection factory fires entry changes before construction completes, and a second registration fails.
				if (constructions++) {
					throw new Error('A connection factory is already registered.');
				}
				entriesChanged.fire();
				this.disconnectedEntries = observableValue('disconnectedEntries', []);
			}
		}
		const scoped = store.add(new TestInstantiationService(new ServiceCollection([ISSHRemoteAgentHostService, new SyncDescriptor(DelayedSSHService, [], true)]), false, instantiation, true));

		store.add(scoped.createInstance(SSHAgentHostContribution));

		assert.strictEqual(constructions, 1);
	});
});

suite('SSH reconnect state', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('manages retry timers and resets state', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const state = store.add(new ManagedReconnectState());
			let firstFired = 0;
			let secondFired = 0;
			state.attempts = 7;
			state.paused = true;
			state.requiresUserInitiatedResume = true;
			state.scheduleRetry(5000, () => firstFired++);
			state.scheduleRetry(1000, () => secondFired++);

			state.resetForResume();
			assert.deepStrictEqual({
				attempts: state.attempts,
				paused: state.paused,
				requiresUserInitiatedResume: state.requiresUserInitiatedResume,
				hasPendingTimer: state.hasPendingTimer,
			}, {
				attempts: 0,
				paused: false,
				requiresUserInitiatedResume: false,
				hasPendingTimer: false,
			});

			await timeout(6000);
			assert.deepStrictEqual({ firstFired, secondFired }, { firstFired: 0, secondFired: 0 });
		});
	});

	test('clears a timer once it fires and on disposal', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const state = store.add(new ManagedReconnectState());
			let fired = 0;
			state.scheduleRetry(1000, () => fired++);
			await timeout(1100);

			assert.deepStrictEqual({ fired, hasPendingTimer: state.hasPendingTimer }, { fired: 1, hasPendingTimer: false });

			state.scheduleRetry(1000, () => fired++);
			state.dispose();
			await timeout(2000);
			assert.strictEqual(fired, 1);
		});
	});

	test('requires explicit resume after host key denial', () => {
		const state = store.add(new ManagedReconnectState());
		state.attempts = 1;
		state.paused = true;
		state.requiresUserInitiatedResume = true;

		const automaticResume = state.resumeAutomatically();
		const afterAutomaticResume = {
			attempts: state.attempts,
			paused: state.paused,
			requiresUserInitiatedResume: state.requiresUserInitiatedResume,
		};
		state.resetForResume();

		assert.deepStrictEqual({
			automaticResume,
			afterAutomaticResume,
			afterExplicitResume: {
				attempts: state.attempts,
				paused: state.paused,
				requiresUserInitiatedResume: state.requiresUserInitiatedResume,
			},
		}, {
			automaticResume: false,
			afterAutomaticResume: {
				attempts: 1,
				paused: true,
				requiresUserInitiatedResume: true,
			},
			afterExplicitResume: {
				attempts: 0,
				paused: false,
				requiresUserInitiatedResume: false,
			},
		});
	});
});

suite('shouldPauseSSHReconnectAfterFailure', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('pauses reconnect after cancellation, host key denial, or authentication rejection but not after regular failures', () => {
		assert.deepStrictEqual({
			cancellation: shouldPauseSSHReconnectAfterFailure(new CancellationError()),
			hostKeyDenial: shouldPauseSSHReconnectAfterFailure(new SSHHostKeyDeniedError('test-host')),
			authenticationFailure: shouldPauseSSHReconnectAfterFailure(new SSHAuthenticationFailedError('Credentials rejected')),
			regularError: shouldPauseSSHReconnectAfterFailure(new Error('boom')),
		}, {
			cancellation: true,
			hostKeyDenial: true,
			authenticationFailure: true,
			regularError: false,
		});
	});
});

suite('disconnectSSHEntry', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function makeSSHConfigConnection(overrides: Partial<IRemoteAgentHostSSHConnection> = {}): IRemoteAgentHostSSHConnection {
		return {
			type: RemoteAgentHostEntryType.SSH,
			address: 'localhost:4321',
			sshConfigHost: 'myserver',
			hostName: 'myserver.example.com',
			...overrides,
		};
	}

	test('drops the persisted entry before tearing down the SSH tunnel', async () => {
		const calls: string[] = [];
		const connection = makeSSHConfigConnection();
		const disconnected = new DeferredPromise<void>();
		const remoteAgentHostService = {
			removeRemoteAgentHost: async (address: string) => {
				calls.push(`remove:${address}`);
			},
		};
		const sshService = {
			disconnect: async (key: string) => {
				calls.push(`ssh:${key}`);
				await disconnected.p;
			},
		};

		// `sshService.disconnect` is what removes the persisted entry. It has to
		// land first, or the teardown's own reconcile still sees the host as
		// desired and re-dials it.
		const pending = disconnectSSHEntry(connection, remoteAgentHostService, sshService);
		await timeout(0);
		assert.deepStrictEqual(calls, ['ssh:ssh:myserver']);

		disconnected.complete();
		await pending;
		assert.deepStrictEqual(calls, ['ssh:ssh:myserver', 'remove:localhost:4321']);
	});

	test('uses the SSH config host or host connection key on disconnect', async () => {
		const calls: string[] = [];
		await disconnectSSHEntry(
			makeSSHConfigConnection({ sshConfigHost: 'myserver' }),
			{ removeRemoteAgentHost: async () => { } },
			{ disconnect: async key => { calls.push(key); } },
		);
		await disconnectSSHEntry(
			{
				type: RemoteAgentHostEntryType.SSH,
				address: 'localhost:4321',
				hostName: 'myserver.example.com',
				user: 'me',
				port: 2222,
			},
			{ removeRemoteAgentHost: async () => { } },
			{ disconnect: async key => { calls.push(key); } },
		);
		assert.deepStrictEqual(calls, ['ssh:myserver', 'me@myserver.example.com:2222']);
	});
});

suite('sshConnectionKey', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('matches the keys the SSH service stores connections under', () => {
		assert.deepStrictEqual({
			configHost: sshConnectionKey({
				type: RemoteAgentHostEntryType.SSH,
				address: 'localhost:4321',
				sshConfigHost: 'myserver',
				hostName: 'ignored',
			}),
			userHostPort: sshConnectionKey({
				type: RemoteAgentHostEntryType.SSH,
				address: 'localhost:4321',
				hostName: 'myserver.example.com',
				user: 'me',
				port: 2222,
			}),
			hostOnly: sshConnectionKey({
				type: RemoteAgentHostEntryType.SSH,
				address: 'localhost:4321',
				hostName: 'myserver.example.com',
			}),
		}, {
			configHost: 'ssh:myserver',
			userHostPort: 'me@myserver.example.com:2222',
			hostOnly: 'myserver.example.com@myserver.example.com:22',
		});
	});
});
