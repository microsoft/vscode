/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceCancellationError, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService, MissionControlConnectBlockedError } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { type GitHubEnvironmentsHostPolicyState } from '../../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { ICloudSandboxAgentHostService, ICloudSandboxApiService, ICloudSandboxConnectOptions, ICloudSandboxEnvironment, IMissionControlEnvironment } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostService, IRemoteAgentHostConnectionInfo, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService, type ITelemetryData } from '../../../../../../platform/telemetry/common/telemetry.js';
import { AuthenticationSessionsChangeEvent, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { MissionControlEnvironmentService, type MissionControlConnectionAttemptClassification } from '../../../browser/remoteAgentHost/missionControlEnvironmentService.js';

const firstAccount = JSON.stringify(['github', 'first']);
const secondAccount = JSON.stringify(['github', 'second']);

function host(id: string, name = 'Machine', status = 'online'): IMissionControlEnvironment {
	return { id, name, kind: 'user-local', status };
}

suite('Mission Control inventory', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('passes independently authenticated recipient keys to connection admission', async () => {
		const context = fixture();
		const keys = [{ key_id: 'key', public_key: 'public', use: 'auth-token', algorithm: 'x25519-sealedbox' }];
		context.setEnvironment(Promise.resolve({ id: 'remote', status: 'online', encryption_keys: keys }));
		await context.service.refresh(CancellationToken.None);
		await context.service.connect('remote', CancellationToken.None);
		assert.deepStrictEqual(context.calls.connects, [{
			environmentId: 'remote', name: 'Machine', environmentKind: 'user-local', trustedEncryptionKeys: keys,
		}]);
	});

	function fixture(storage = store.add(new InMemoryStorageService()), initialAccount: string | undefined = firstAccount, built = true, extensionDevelopment = false) {
		const instantiation = store.add(new TestInstantiationService());
		const hostPolicy = observableValue<GitHubEnvironmentsHostPolicyState | undefined>('hostPolicy', undefined);
		instantiation.stub(IMissionControlAvailabilityService, { hostPolicy });
		const accountChanged = store.add(new Emitter<string | undefined>());
		const authenticationChanged = store.add(new Emitter<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>());
		const sentimentChanged = store.add(new Emitter<void>());
		const policies = new Set<string>();
		const configuration = new class extends TestConfigurationService {
			override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key, overrides);
				return policies.has(key) ? { ...inspected, policyValue: inspected.value } : inspected;
			}
		}({ [RemoteAgentHostsEnabledSettingId]: true, [GitHubEnvironmentsEnabledSettingId]: true });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const calls = { lists: 0, lookups: [] as string[], connects: [] as ICloudSandboxConnectOptions[], disconnects: [] as string[], waits: [] as string[] };
		const events: { eventName: string; data: ITelemetryData | undefined }[] = [];
		let account: string | undefined = initialAccount;
		let accountLookup: Promise<void> | undefined;
		let hidden = false;
		let own: string | undefined = 'own';
		let list: Promise<readonly IMissionControlEnvironment[]> = Promise.resolve([host('remote'), { ...host('managed'), kind: 'managed-sandbox' }]);
		let discoveryToken: CancellationToken | undefined;
		let listed = new DeferredPromise<void>();
		let environment: Promise<ICloudSandboxEnvironment> = Promise.resolve({ id: 'remote', status: 'online' });
		let connecting: Promise<void> = Promise.resolve();
		let recovering: Promise<void> = Promise.resolve();
		let deleting: Promise<void> = Promise.resolve();
		const deletions: { id: string; account: string; token: CancellationToken }[] = [];
		let connectionStatus: RemoteAgentHostConnectionStatus | undefined;
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override async waitForConnection(address: string) {
				calls.waits.push(address);
				await recovering;
				return new class extends mock<IRemoteAgentHostConnectionInfo>() {
					override readonly address = address;
					override readonly status = RemoteAgentHostConnectionStatus.connected;
				}();
			}
			override get connections() {
				const status = connectionStatus;
				return status ? [new class extends mock<IRemoteAgentHostConnectionInfo>() {
					override readonly address = 'cloudsandbox:remote';
					constructor(override readonly status: RemoteAgentHostConnectionStatus) { super(); }
				}(status)] : [];
			}
		}());
		instantiation.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
			override readonly onDidChangeAccount = accountChanged.event;
			override async getAccountKey() {
				if (accountLookup) {
					await accountLookup;
				}
				return account;
			}
			override async listEnvironments(token: CancellationToken) { discoveryToken = token; calls.lists++; void listed.complete(); return list; }
			override async getEnvironment(id: string) { calls.lookups.push(id); return environment; }
			override async deleteEnvironment(id: string, token: CancellationToken, account: string) {
				deletions.push({ id, account, token });
				await deleting;
			}
		}());
		instantiation.stub(ICloudSandboxAgentHostService, new class extends mock<ICloudSandboxAgentHostService>() {
			override async connect(options: ICloudSandboxConnectOptions, token: CancellationToken) {
				calls.connects.push(options);
				await raceCancellationError(connecting, token);
				return `cloudsandbox:${options.environmentId}`;
			}
			override async disconnect(id: string) { calls.disconnects.push(id); }
		}());
		instantiation.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
			override async getMissionControlEnvironmentId() { return own; }
		}());
		const sharingState = observableValue<'disabled' | 'connecting' | 'enabled'>('sharingState', 'disabled');
		instantiation.stub(IMissionControlSharingService, new class extends mock<IMissionControlSharingService>() {
			override readonly state = sharingState;
		}());
		instantiation.stub(IStorageService, storage);
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IEnvironmentService, { isBuilt: built, isExtensionDevelopment: extensionDevelopment });
		instantiation.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override readonly onDidChangeSentiment = sentimentChanged.event;
			override get sentiment() { return { hidden }; }
		}());
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(IAuthenticationService, { onDidChangeSessions: authenticationChanged.event });
		instantiation.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: ITelemetryData): void {
				events.push({ eventName, data });
			}
		}());
		const service = store.add(instantiation.createInstance(MissionControlEnvironmentService));
		return {
			service, storage, calls, configuration, authenticationChanged, events, deletions, hostPolicy, policies,
			get discoveryToken() { return discoveryToken; },
			setList: (result: Promise<readonly IMissionControlEnvironment[]>) => { list = result; listed = new DeferredPromise<void>(); return listed.p; },
			setEnvironment: (result: Promise<ICloudSandboxEnvironment>) => { environment = result; },
			setConnecting: (result: Promise<void>) => { connecting = result; },
			setRecovering: (result: Promise<void>) => { recovering = result; },
			setDeleting: (result: Promise<void>) => { deleting = result; },
			changeAccount: (value: string | undefined) => { account = value; accountChanged.fire(value); },
			setAccount: (value: string | undefined) => { account = value; },
			setAccountLookup: (result: Promise<void> | undefined) => { accountLookup = result; },
			disableAI: () => { hidden = true; sentimentChanged.fire(); },
			setOwn: (id: string | undefined) => { own = id; },
			setSharingState: (state: 'disabled' | 'connecting' | 'enabled') => sharingState.set(state, undefined),
			setConnectionStatus: (status: RemoteAgentHostConnectionStatus) => { connectionStatus = status; },
		};
	}

	test('records successful connects, preflight failures and caller cancellations without host identity', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const context = fixture();
		await context.service.refresh(CancellationToken.None);
		await context.service.connect('remote', CancellationToken.None);
		context.setEnvironment(Promise.resolve({ id: 'remote', status: 'offline' }));
		await assert.rejects(context.service.connect('remote', CancellationToken.None), /not online/);
		const token = store.add(new CancellationTokenSource());
		const availability = new DeferredPromise<ICloudSandboxEnvironment>();
		context.setEnvironment(availability.p);
		const cancelled = context.service.connect('remote', token.token);
		token.cancel();
		await assert.rejects(cancelled, CancellationError);
		await availability.complete({ id: 'remote', status: 'online' });
		type ClassifiedSample<T> = { [K in keyof Omit<T, 'owner' | 'comment'>]: NonNullable<T[K]> extends { isMeasurement: true } ? number : string };
		const success: ClassifiedSample<MissionControlConnectionAttemptClassification> = { outcome: 'success', stage: 'connection', durationMs: 0 };
		assert.deepStrictEqual(context.events, [
			{ eventName: 'missionControlConnectionAttempt', data: success },
			{ eventName: 'missionControlConnectionAttempt', data: { outcome: 'failure', stage: 'environment', durationMs: 0, errorCategory: 'offline' } },
			{ eventName: 'missionControlConnectionAttempt', data: { outcome: 'cancelled', stage: 'environment', durationMs: 0, errorCategory: 'cancelled' } },
		]);
	}));

	test('discovers native hosts before connection, identifies this computer and excludes managed compute', async () => {
		const { service, calls, setList } = fixture();
		void setList(Promise.resolve([host('remote'), host('own'), { ...host('managed'), kind: 'managed-sandbox' }]));
		await service.refresh(CancellationToken.None);
		assert.deepStrictEqual({ hosts: service.hosts.get(), own: service.ownEnvironmentId.get(), calls }, {
			hosts: [{ ...host('remote'), displayName: undefined }, { ...host('own'), displayName: undefined }],
			own: 'own',
			calls: { lists: 1, lookups: [], connects: [], disconnects: [], waits: [] },
		});
	});

	test('remembers this computer while sharing is off and forgets it once its registration is gone', async () => {
		const storage = store.add(new InMemoryStorageService());
		const withOwn = [host('remote'), host('own')];
		const first = fixture(storage);
		void first.setList(Promise.resolve(withOwn));
		await first.service.refresh(CancellationToken.None);
		const second = fixture(storage);
		second.setOwn(undefined);
		void second.setList(Promise.resolve(withOwn));
		await second.service.refresh(CancellationToken.None);
		const remembered = second.service.ownEnvironmentId.get();
		void second.setList(Promise.resolve([host('remote')]));
		await second.service.refresh(CancellationToken.None);
		assert.deepStrictEqual({ remembered, forgotten: second.service.ownEnvironmentId.get() }, { remembered: 'own', forgotten: undefined });
	});

	test('preserves service heartbeat observations across discovery and inventory restoration without connecting', async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = fixture(storage);
		const reported = { ...host('remote'), lastHeartbeatAt: 123000, reportedSessionCount: 0 };
		void first.setList(Promise.resolve([reported]));
		await first.service.refresh(CancellationToken.None);
		const observed = first.service.hosts.get();
		const second = fixture(storage);
		await second.service.initialize();
		assert.deepStrictEqual({ observed, restored: second.service.hosts.get(), connections: [...first.calls.connects, ...second.calls.connects] }, {
			observed: [{ ...reported, displayName: undefined }], restored: [{ ...reported, displayName: undefined }], connections: [],
		});
	});

	test('identifies this computer once sharing turns on and remembers it for later windows', async () => {
		const storage = store.add(new InMemoryStorageService());
		const withOwn = [host('remote'), host('own')];
		const first = fixture(storage);
		first.setOwn(undefined);
		void first.setList(Promise.resolve(withOwn));
		await first.service.refresh(CancellationToken.None);
		const beforeSharing = first.service.ownEnvironmentId.get();
		first.setOwn('own');
		first.setSharingState('enabled');
		await timeout(0);
		const afterSharing = first.service.ownEnvironmentId.get();
		const later = fixture(storage);
		later.setOwn(undefined);
		void later.setList(Promise.resolve(withOwn));
		await later.service.refresh(CancellationToken.None);
		assert.deepStrictEqual({ beforeSharing, afterSharing, laterWindow: later.service.ownEnvironmentId.get() }, {
			beforeSharing: undefined, afterSharing: 'own', laterWindow: 'own',
		});
	});

	for (const status of ['online', 'offline']) {
		test(`deletes ${status} user-local registrations, withdraws connections and persists removal`, async () => {
			const context = fixture();
			context.setList(Promise.resolve([host('remote', 'Machine', status), host('retained')]));
			await context.service.refresh(CancellationToken.None);
			await context.service.delete('remote', CancellationToken.None);
			const restored = fixture(context.storage);
			await restored.service.initialize();
			assert.deepStrictEqual({
				deletions: context.deletions.map(({ id, account }) => ({ id, account })),
				hosts: context.service.hosts.get().map(host => host.id),
				restored: restored.service.hosts.get().map(host => host.id),
				disconnects: context.calls.disconnects,
			}, { deletions: [{ id: 'remote', account: firstAccount }], hosts: ['retained'], restored: ['retained'], disconnects: ['remote'] });
		});
	}

	test('retains the registration and connection when deletion fails', async () => {
		const context = fixture();
		await context.service.refresh(CancellationToken.None);
		const before = context.service.hosts.get();
		const response = new DeferredPromise<void>();
		context.setDeleting(response.p);
		const deletion = context.service.delete('remote', CancellationToken.None);
		const rejected = assert.rejects(deletion, /delete failed/);
		await response.error(new Error('delete failed'));
		await rejected;
		assert.deepStrictEqual({ hosts: context.service.hosts.get(), disconnects: context.calls.disconnects }, { hosts: before, disconnects: [] });
	});

	for (const kind of ['managed-sandbox', 'managed-cca', 'user-codespace', 'future-kind']) {
		test(`rejects deletion of ${kind} even if present in the inventory`, async () => {
			const context = fixture();
			await context.service.refresh(CancellationToken.None);
			context.service.hosts.set([{ ...host('remote'), kind }], undefined);
			await assert.rejects(context.service.delete('remote', CancellationToken.None), /Only user-shared/);
			assert.deepStrictEqual(context.deletions, []);
		});
	}

	test('a refresh already in flight cannot resurrect a deleted environment', async () => {
		const context = fixture();
		await context.service.refresh(CancellationToken.None);
		const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = context.setList(response.p);
		const refresh = context.service.refresh(CancellationToken.None);
		const rejected = assert.rejects(refresh, CancellationError);
		await listed;
		await context.service.delete('remote', CancellationToken.None);
		await response.complete([host('remote')]);
		await rejected;
		assert.deepStrictEqual(context.service.hosts.get(), []);
	});

	test('account changes cancel deletion and late completion cannot remove the new inventory', async () => {
		const context = fixture();
		await context.service.refresh(CancellationToken.None);
		const response = new DeferredPromise<void>();
		context.setDeleting(response.p);
		const deletion = context.service.delete('remote', CancellationToken.None);
		const rejected = assert.rejects(deletion, CancellationError);
		context.setList(Promise.resolve([host('remote', 'Other account')]));
		context.changeAccount(secondAccount);
		await context.service.refresh(CancellationToken.None);
		await response.complete();
		await rejected;
		assert.deepStrictEqual({
			account: context.service.accountKey,
			names: context.service.hosts.get().map(host => host.name),
			deletions: context.deletions.map(({ account, token }) => ({ account, cancelled: token.isCancellationRequested })),
		}, { account: secondAccount, names: ['Other account'], deletions: [{ account: firstAccount, cancelled: true }] });
	});

	test('deleted inventory cancels a pending connection', async () => {
		const context = fixture();
		await context.service.refresh(CancellationToken.None);
		const response = new DeferredPromise<ICloudSandboxEnvironment>();
		context.setEnvironment(response.p);
		const connection = context.service.connect('remote', CancellationToken.None);
		const rejected = assert.rejects(connection, CancellationError);
		await context.service.delete('remote', CancellationToken.None);
		await rejected;
		await response.complete({ id: 'remote', status: 'online' });
		assert.deepStrictEqual({ hosts: context.service.hosts.get(), connects: context.calls.connects }, { hosts: [], connects: [] });
	});

	for (const gate of ['setting', 'host policy', 'disposal'] as const) {
		test(`${gate} disablement cancels discovery without waiting for the server`, async () => {
			const context = fixture();
			const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
			const listed = context.setList(response.p);
			const refresh = context.service.refresh(CancellationToken.None);
			const rejected = assert.rejects(refresh, CancellationError);
			await listed;
			if (gate === 'disposal') {
				context.service.dispose();
			} else if (gate === 'host policy') {
				context.hostPolicy.set('requireSSOUnsatisfied', undefined);
			} else {
				await context.configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
				context.configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
					override affectsConfiguration(section: string) { return section === GitHubEnvironmentsEnabledSettingId; }
				}());
			}
			await rejected;
			assert.deepStrictEqual({
				cancelled: context.discoveryToken?.isCancellationRequested,
				hosts: context.service.hosts.get(),
			}, { cancelled: true, hosts: [] });
			await response.complete([host('late')]);
		});
	}

	test('identifies a native host whose registration becomes ready during discovery as this computer', async () => {
		const { service, setList, setOwn, calls } = fixture();
		const inventory = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = setList(inventory.p);
		const refresh = service.refresh(CancellationToken.None);
		await listed;
		setOwn('remote');
		await inventory.complete([host('remote')]);
		await refresh;
		assert.deepStrictEqual({ hosts: service.hosts.get().map(host => host.id), own: service.ownEnvironmentId.get(), connects: calls.connects }, { hosts: ['remote'], own: 'remote', connects: [] });
	});

	test('restores account/profile-local metadata before network and preserves rename on refresh', async () => {
		const { service, storage } = fixture();
		await service.refresh(CancellationToken.None);
		service.setDisplayName('remote', '  Work Machine  ');
		service.dispose();
		const reopened = fixture(storage);
		await reopened.service.initialize();
		const cached = reopened.service.hosts.get();
		reopened.setList(Promise.resolve([host('remote', 'Remote name')]));
		await reopened.service.refresh(CancellationToken.None);
		const refreshed = reopened.service.hosts.get();
		reopened.service.setDisplayName('remote', undefined);
		const separateProfile = fixture();
		await separateProfile.service.initialize();
		assert.deepStrictEqual({
			cached, refreshed, restored: reopened.service.hosts.get(), calls: reopened.calls,
			separateProfile: separateProfile.service.hosts.get(),
			storedFields: Object.keys(JSON.parse(storage.get(`missionControl.userLocalHosts.v1.${encodeURIComponent(firstAccount)}.remote.metadata`, StorageScope.PROFILE)!)).sort(),
		}, {
			cached: [{ ...host('remote'), displayName: 'Work Machine' }],
			refreshed: [{ ...host('remote', 'Remote name'), displayName: 'Work Machine' }],
			restored: [{ ...host('remote', 'Remote name'), displayName: undefined }],
			calls: { lists: 1, lookups: [], connects: [], disconnects: [], waits: [] }, separateProfile: [],
			storedFields: ['id', 'kind', 'name', 'status'],
		});
	});

	for (const status of ['online', 'offline']) {
		test(`cached online availability is not discovered until a fresh ${status} response`, async () => {
			const first = fixture();
			await first.service.refresh(CancellationToken.None);
			first.service.dispose();
			const reopened = fixture(first.storage);
			await reopened.service.initialize();
			const snapshot = () => ({
				status: reopened.service.hosts.get()[0]?.status,
				online: [...reopened.service.discoveredOnlineHostIds.get()],
			});
			const cached = snapshot();
			const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
			const listed = reopened.setList(response.p);
			const refresh = reopened.service.refresh(CancellationToken.None);
			await listed;
			const pending = snapshot();
			await response.complete([host('remote', 'Machine', status)]);
			await refresh;
			assert.deepStrictEqual({ cached, pending, refreshed: snapshot() }, {
				cached: { status: 'online', online: [] },
				pending: { status: 'online', online: [] },
				refreshed: { status, online: status === 'online' ? ['remote'] : [] },
			});
		});
	}

	test('failed startup discovery retains cached UI and manual admission without confirming cached availability', async () => {
		const first = fixture();
		await first.service.refresh(CancellationToken.None);
		first.service.dispose();
		const reopened = fixture(first.storage);
		await reopened.service.initialize();
		reopened.setList(Promise.reject(new Error('Inventory unavailable')));
		await assert.rejects(reopened.service.refresh(CancellationToken.None), /Inventory unavailable/);
		await reopened.service.connect('remote', CancellationToken.None);
		assert.deepStrictEqual({
			hosts: reopened.service.hosts.get(),
			online: [...reopened.service.discoveredOnlineHostIds.get()],
			lookups: reopened.calls.lookups,
			connects: reopened.calls.connects.length,
		}, { hosts: [{ ...host('remote'), displayName: undefined }], online: [], lookups: ['remote'], connects: 1 });
	});

	test('storage updates cannot turn a freshly offline host into a discovered online host', async () => {
		const context = fixture();
		context.setList(Promise.resolve([host('remote', 'Machine', 'offline')]));
		await context.service.refresh(CancellationToken.None);
		context.storage.store(`missionControl.userLocalHosts.v1.${encodeURIComponent(firstAccount)}.remote.metadata`,
			JSON.stringify(host('remote')), StorageScope.PROFILE, StorageTarget.MACHINE);
		assert.deepStrictEqual({
			status: context.service.hosts.get()[0].status,
			online: [...context.service.discoveredOnlineHostIds.get()],
		}, { status: 'online', online: [] });
	});

	for (const change of ['account', 'disable'] as const) {
		test(`${change} invalidates discovered availability and rejects an old in-flight response`, async () => {
			const first = fixture();
			await first.service.refresh(CancellationToken.None);
			first.service.dispose();
			const context = fixture(first.storage);
			await context.service.refresh(CancellationToken.None);
			const before = [...context.service.discoveredOnlineHostIds.get()];
			const oldResponse = new DeferredPromise<readonly IMissionControlEnvironment[]>();
			const oldListed = context.setList(oldResponse.p);
			const oldRefresh = context.service.refresh(CancellationToken.None);
			const rejected = assert.rejects(oldRefresh, CancellationError);
			await oldListed;
			const newResponse = new DeferredPromise<readonly IMissionControlEnvironment[]>();
			const newListed = context.setList(newResponse.p);
			if (change === 'account') {
				context.changeAccount(secondAccount);
			} else {
				for (const enabled of [false, true]) {
					await context.configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, enabled);
					context.configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
						override affectsConfiguration(section: string) { return section === GitHubEnvironmentsEnabledSettingId; }
					}());
				}
			}
			await newListed;
			const pending = {
				hosts: context.service.hosts.get().map(host => host.id),
				online: [...context.service.discoveredOnlineHostIds.get()],
			};
			await oldResponse.complete([host('remote')]);
			await rejected;
			const afterOldResponse = [...context.service.discoveredOnlineHostIds.get()];
			const refresh = context.service.refresh(CancellationToken.None);
			await newResponse.complete([host('remote', 'Current', 'offline')]);
			await refresh;
			assert.deepStrictEqual({
				before, pending, afterOldResponse,
				online: [...context.service.discoveredOnlineHostIds.get()],
				status: context.service.hosts.get()[0].status,
			}, {
				before: ['remote'],
				pending: { hosts: change === 'account' ? [] : ['remote'], online: [] },
				afterOldResponse: [], online: [], status: 'offline',
			});
		});
	}

	test('previously hidden hosts are restored and connectable without losing local names', async () => {
		const { service, storage, calls } = fixture();
		const prefix = `missionControl.userLocalHosts.v1.${encodeURIComponent(firstAccount)}.remote`;
		storage.storeAll([
			{ key: `${prefix}.metadata`, value: JSON.stringify(host('remote')), scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
			{ key: `${prefix}.hidden`, value: true, scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
			{ key: `${prefix}.displayName`, value: 'Local name', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
		], false);
		await service.initialize();
		const restored = service.hosts.get();
		await service.refresh(CancellationToken.None);
		await service.connect('remote', CancellationToken.None);
		assert.deepStrictEqual({ restored, refreshed: service.hosts.get(), connects: calls.connects.length }, {
			restored: [{ ...host('remote'), displayName: 'Local name' }],
			refreshed: [{ ...host('remote'), displayName: 'Local name' }], connects: 1,
		});
	});

	test('failed and cancelled refreshes cannot clear retained hosts or preferences', async () => {
		const { service, setList } = fixture();
		await service.refresh(CancellationToken.None);
		service.setDisplayName('remote', 'Local label');
		setList(Promise.reject(new Error('Inventory unavailable')));
		await assert.rejects(service.refresh(CancellationToken.None), /Inventory unavailable/);
		const late = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const cancellation = store.add(new CancellationTokenSource());
		const listed = setList(late.p);
		const refresh = service.refresh(cancellation.token);
		await listed;
		cancellation.cancel();
		await late.complete([]);
		await assert.rejects(refresh, CancellationError);
		assert.deepStrictEqual(service.hosts.get(), [{ ...host('remote'), displayName: 'Local label' }]);
	});

	test('successful refresh removes absent hosts from memory, other windows and persisted metadata', async () => {
		const first = fixture();
		first.setList(Promise.resolve([host('remote'), host('deleted'), host('another-deleted')]));
		await first.service.refresh(CancellationToken.None);
		first.service.setDisplayName('remote', 'Local label');
		const second = fixture(first.storage);
		await second.service.initialize();
		first.setList(Promise.resolve([host('remote', 'Remote name', 'offline')]));
		await first.service.refresh(CancellationToken.None);
		first.service.setDisplayName('remote', 'Updated label');
		const reopened = fixture(first.storage);
		await reopened.service.initialize();
		assert.deepStrictEqual({
			hosts: [first, second, reopened].map(context => context.service.hosts.get()),
			metadata: ['deleted', 'another-deleted'].map(id => first.storage.get(`missionControl.userLocalHosts.v1.${encodeURIComponent(firstAccount)}.${id}.metadata`, StorageScope.PROFILE)),
			disconnects: [first.calls.disconnects, second.calls.disconnects],
		}, {
			hosts: Array.from({ length: 3 }, () => [{ ...host('remote', 'Remote name', 'offline'), displayName: 'Updated label' }]),
			metadata: [undefined, undefined],
			disconnects: [['deleted', 'another-deleted'], ['deleted', 'another-deleted']],
		});
	});

	test('an empty endpoint list clears cached inventory without removing another account or local preferences', async () => {
		const first = fixture();
		await first.service.refresh(CancellationToken.None);
		first.service.setDisplayName('remote', 'Local label');
		const otherAccount = fixture(first.storage, secondAccount);
		await otherAccount.service.refresh(CancellationToken.None);
		first.setList(Promise.resolve([]));
		await first.service.refresh(CancellationToken.None);
		const empty = first.service.hosts.get();
		const reopened = fixture(first.storage);
		await reopened.service.initialize();
		const cached = reopened.service.hosts.get();
		await reopened.service.refresh(CancellationToken.None);
		assert.deepStrictEqual({ empty, cached, rediscovered: reopened.service.hosts.get(), otherAccount: otherAccount.service.hosts.get() }, {
			empty: [], cached: [],
			rediscovered: [{ ...host('remote'), displayName: 'Local label' }],
			otherAccount: [{ ...host('remote'), displayName: undefined }],
		});
	});

	test('stale-window rename cannot remove newly discovered inventory or overwrite another host label', async () => {
		const first = fixture();
		await first.service.refresh(CancellationToken.None);
		const second = fixture(first.storage);
		await second.service.initialize();
		const stale = second.service.hosts.get();
		first.setList(Promise.resolve([host('remote'), host('new-machine')]));
		await first.service.refresh(CancellationToken.None);
		first.service.setDisplayName('new-machine', 'Current label');
		second.service.hosts.set(stale, undefined);
		second.service.setDisplayName('remote', 'Remote label');
		const reopened = fixture(first.storage);
		await reopened.service.initialize();
		assert.deepStrictEqual({
			hosts: reopened.service.hosts.get().map(host => ({ id: host.id, label: host.displayName })),
			firstDisconnects: first.calls.disconnects,
		}, {
			hosts: [
				{ id: 'remote', label: 'Remote label' },
				{ id: 'new-machine', label: 'Current label' },
			],
			firstDisconnects: [],
		});
	});

	test('endpoint inventory replaces another window cache without erasing local preferences', async () => {
		const first = fixture();
		await first.service.refresh(CancellationToken.None);
		const second = fixture(first.storage);
		await second.service.initialize();
		const stale = second.service.hosts.get();
		first.setList(Promise.resolve([host('remote'), host('first-machine')]));
		await first.service.refresh(CancellationToken.None);
		first.service.setDisplayName('first-machine', 'First local label');
		second.service.hosts.set(stale, undefined);
		second.setList(Promise.resolve([host('remote'), host('second-machine')]));
		await second.service.refresh(CancellationToken.None);
		const reopened = fixture(first.storage);
		await reopened.service.initialize();
		const refreshed = reopened.service.hosts.get().map(host => ({ id: host.id, label: host.displayName }));
		reopened.setList(Promise.resolve([host('remote'), host('first-machine'), host('second-machine')]));
		await reopened.service.refresh(CancellationToken.None);
		assert.deepStrictEqual({ refreshed, rediscovered: reopened.service.hosts.get().map(host => ({ id: host.id, label: host.displayName })) }, {
			refreshed: [
				{ id: 'remote', label: undefined },
				{ id: 'second-machine', label: undefined },
			],
			rediscovered: [
				{ id: 'remote', label: undefined },
				{ id: 'second-machine', label: undefined },
				{ id: 'first-machine', label: 'First local label' },
			],
		});
	});

	test('a newer refresh removes absent hosts and late discovery cannot restore them', async () => {
		const { service, setList } = fixture();
		await service.refresh(CancellationToken.None);
		const late = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = setList(late.p);
		const oldRefresh = service.refresh(CancellationToken.None);
		await listed;
		setList(Promise.resolve([]));
		await service.refresh(CancellationToken.None);
		await late.complete([host('remote', 'Stale name')]);
		await assert.rejects(oldRefresh, CancellationError);
		assert.deepStrictEqual(service.hosts.get(), []);
	});

	test('deleting a host during an in-flight connection cancels admission and withdraws its relay', async () => {
		const { service, calls, setConnecting, setList } = fixture();
		await service.refresh(CancellationToken.None);
		const relay = new DeferredPromise<void>();
		setConnecting(relay.p);
		const connected = service.connect('remote', CancellationToken.None);
		while (!calls.connects.length) {
			await Promise.resolve();
		}
		const rejected = assert.rejects(connected, CancellationError);
		setList(Promise.resolve([]));
		await service.refresh(CancellationToken.None);
		await relay.complete();
		await rejected;
		assert.deepStrictEqual({ hosts: service.hosts.get(), disconnects: calls.disconnects }, { hosts: [], disconnects: ['remote'] });
	});

	test('account switch and sign-out withdraw hosts, reject late results and isolate preferences', async () => {
		const { service, storage, setList, changeAccount } = fixture();
		await service.refresh(CancellationToken.None);
		service.setDisplayName('remote', 'First account label');
		const late = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = setList(late.p);
		const oldRefresh = service.refresh(CancellationToken.None);
		await listed;
		changeAccount(secondAccount);
		await service.initialize();
		const switched = service.hosts.get();
		await late.complete([host('remote')]);
		await assert.rejects(oldRefresh, CancellationError);
		await service.refresh(CancellationToken.None);
		const secondHosts = service.hosts.get();
		changeAccount(undefined);
		await service.initialize();
		const signedOut = service.hosts.get();
		const firstAgain = fixture(storage);
		await firstAgain.service.initialize();
		assert.deepStrictEqual({ switched, secondHosts, signedOut, firstAgain: firstAgain.service.hosts.get() }, {
			switched: [], secondHosts: [{ ...host('remote'), displayName: undefined }], signedOut: [],
			firstAgain: [{ ...host('remote'), displayName: 'First account label' }],
		});
	});

	test('offline hosts never mint credentials, wake compute or create sessions, and stop being listed as online', async () => {
		const { service, calls, setEnvironment } = fixture();
		await service.refresh(CancellationToken.None);
		setEnvironment(Promise.resolve({ id: 'remote', status: 'offline' }));
		await assert.rejects(service.connect('remote', CancellationToken.None), /Start its owning application/);
		assert.deepStrictEqual({ lookups: calls.lookups, connects: calls.connects, statuses: service.hosts.get().map(host => host.status) },
			{ lookups: ['remote'], connects: [], statuses: ['offline'] });
	});

	test('local display names never replace the remote default name on connection', async () => {
		const { service, calls } = fixture();
		await service.refresh(CancellationToken.None);
		service.setDisplayName('remote', 'My local label');
		await service.connect('remote', CancellationToken.None);
		service.setDisplayName('remote', undefined);
		assert.deepStrictEqual({ connectionNames: calls.connects.map(connection => connection.name), label: service.hosts.get()[0].displayName },
			{ connectionNames: ['Machine'], label: undefined });
	});

	for (const phase of ['availability', 'relay'] as const) {
		test(`stalled ${phase} work stops at the user-local deadline and cannot succeed late`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const context = fixture();
			await context.service.refresh(CancellationToken.None);
			const availability = new DeferredPromise<ICloudSandboxEnvironment>();
			const relay = new DeferredPromise<void>();
			if (phase === 'availability') {
				context.setEnvironment(availability.p);
			} else {
				context.setConnecting(relay.p);
			}
			const connected = context.service.connect('remote', CancellationToken.None);
			const failed = assert.rejects(connected, /timed out.*owning application/);
			await timeout(59_999);
			const before = { connects: context.calls.connects.length, disconnects: context.calls.disconnects.length };
			await timeout(1);
			await failed;
			await availability.complete({ id: 'remote', status: 'online' });
			await relay.complete();
			await timeout(0);
			assert.deepStrictEqual({ before, connects: context.calls.connects.length, disconnects: context.calls.disconnects, retained: context.service.hosts.get().map(host => host.id), events: context.events },
				{
					before: { connects: phase === 'relay' ? 1 : 0, disconnects: 0 }, connects: phase === 'relay' ? 1 : 0,
					disconnects: phase === 'relay' ? ['remote'] : [], retained: ['remote'],
					events: [{ eventName: 'missionControlConnectionAttempt', data: { outcome: 'timeout', stage: phase === 'relay' ? 'connection' : 'environment', durationMs: 60_000, errorCategory: 'timeout' } }],
				});
		}));
	}

	for (const { name, built, extensionDevelopment } of [
		{ name: 'source', built: false, extensionDevelopment: false },
		{ name: 'extension development', built: true, extensionDevelopment: true },
		{ name: 'normal built product', built: true, extensionDevelopment: false },
	]) {
		test(`discovers and connects hosts in ${name} windows`, async () => {
			const { service, calls } = fixture(undefined, firstAccount, built, extensionDevelopment);
			await service.refresh(CancellationToken.None);
			await service.connect('remote', CancellationToken.None);
			assert.deepStrictEqual({ enabled: service.enabled, lists: calls.lists, connections: calls.connects.length },
				{ enabled: true, lists: 1, connections: 1 });
		});
	}

	test('connect, disconnect and reconnect retain inventory and revalidate availability', async () => {
		const { service, calls } = fixture();
		await service.refresh(CancellationToken.None);
		await service.connect('remote', CancellationToken.None);
		await service.disconnect('remote');
		await service.connect('remote', CancellationToken.None);
		assert.deepStrictEqual({ hosts: service.hosts.get().map(host => host.id), calls }, {
			hosts: ['remote'], calls: {
				lists: 1, lookups: ['remote', 'remote'], disconnects: ['remote'], waits: [],
				connects: [0, 1].map(() => ({ environmentId: 'remote', name: 'Machine', environmentKind: 'user-local' })),
			},
		});
	});

	for (const status of [RemoteAgentHostConnectionStatus.connecting, RemoteAgentHostConnectionStatus.reconnecting, RemoteAgentHostConnectionStatus.connected]) {
		test(`explicit connect ${status.kind === 'connected' ? 'reuses a healthy relay' : `joins a ${status.kind} relay`}`, async () => {
			const { service, calls, setConnectionStatus } = fixture();
			await service.refresh(CancellationToken.None);
			setConnectionStatus(status);
			await service.connect('remote', CancellationToken.None);
			assert.deepStrictEqual({
				lookups: calls.lookups, disconnects: calls.disconnects, connects: calls.connects.length, waits: calls.waits,
			}, { lookups: [], disconnects: [], connects: 0, waits: status.kind === 'connected' ? [] : ['cloudsandbox:remote'] });
		});
	}

	test('concurrent connection requests share admission and one caller can cancel its wait', async () => {
		const { service, calls, setConnecting } = fixture();
		await service.refresh(CancellationToken.None);
		const relay = new DeferredPromise<void>();
		setConnecting(relay.p);
		const first = service.connect('remote', CancellationToken.None);
		while (!calls.connects.length) {
			await Promise.resolve();
		}
		const cancellation = store.add(new CancellationTokenSource());
		const cancelled = assert.rejects(service.connect('remote', cancellation.token), CancellationError);
		const second = service.connect('remote', CancellationToken.None);
		cancellation.cancel();
		await cancelled;
		await relay.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual({ lookups: calls.lookups, connects: calls.connects.length, disconnects: calls.disconnects }, {
			lookups: ['remote'], connects: 1, disconnects: [],
		});
	});

	for (const failure of ['cancelled', 'timed out', 'failed'] as const) {
		test(`a ${failure} wait does not disconnect background recovery`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { service, calls, setConnectionStatus, setRecovering } = fixture();
			await service.refresh(CancellationToken.None);
			setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
			const recovery = new DeferredPromise<void>();
			setRecovering(recovery.p);
			const cancellation = store.add(new CancellationTokenSource());
			const connecting = service.connect('remote', cancellation.token);
			const rejected = assert.rejects(connecting, failure === 'cancelled' ? CancellationError : new RegExp(failure));
			await timeout(0);
			if (failure === 'cancelled') {
				cancellation.cancel();
			} else if (failure === 'timed out') {
				await timeout(60_000);
			} else {
				await recovery.error(new Error('Recovery failed'));
			}
			await rejected;
			await recovery.complete();
			assert.deepStrictEqual({ waits: calls.waits, connects: calls.connects, disconnects: calls.disconnects }, {
				waits: ['cloudsandbox:remote'], connects: [], disconnects: [],
			});
		}));
	}

	test('disconnect cancels an in-flight relay connection without removing its host', async () => {
		const { service, calls, setConnecting } = fixture();
		await service.refresh(CancellationToken.None);
		const relay = new DeferredPromise<void>();
		setConnecting(relay.p);
		const connected = service.connect('remote', CancellationToken.None);
		while (!calls.connects.length) {
			await Promise.resolve();
		}
		await service.disconnect('remote');
		await assert.rejects(connected, CancellationError);
		await relay.complete();
		assert.deepStrictEqual({ hosts: service.hosts.get().map(host => host.id), disconnects: calls.disconnects }, { hosts: ['remote'], disconnects: ['remote'] });
	});

	test('removing the account clears hosts immediately before async identity resolution', async () => {
		const { service, authenticationChanged } = fixture();
		await service.refresh(CancellationToken.None);
		authenticationChanged.fire({
			providerId: 'github', label: 'GitHub', event: { added: [], changed: [], removed: [{ id: 'session', account: { id: 'first', label: 'Account' }, scopes: [], accessToken: 'test-only' }] },
		});
		assert.deepStrictEqual(service.hosts.get(), []);
	});

	test('the AI master setting withdraws inventory immediately even before entitlement sentiment changes', async () => {
		const { service, configuration, calls } = fixture();
		await service.refresh(CancellationToken.None);
		await service.connect('remote', CancellationToken.None);
		await configuration.setUserConfiguration('chat.disableAIFeatures', true);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === 'chat.disableAIFeatures'; }
		}());
		await assert.rejects(service.connect('remote', CancellationToken.None), CancellationError);
		assert.deepStrictEqual({
			enabled: service.enabled, hosts: service.hosts.get(), disconnects: calls.disconnects, connects: calls.connects.length,
		}, { enabled: false, hosts: [], disconnects: ['remote'], connects: 1 });
	});

	test('deletion discovered by another window cancels admission and withdraws the live relay locally', async () => {
		const first = fixture();
		await first.service.refresh(CancellationToken.None);
		const second = fixture(first.storage);
		await second.service.initialize();
		const relay = new DeferredPromise<void>();
		second.setConnecting(relay.p);
		const connected = second.service.connect('remote', CancellationToken.None);
		while (!second.calls.connects.length) {
			await Promise.resolve();
		}
		const rejection = assert.rejects(connected, CancellationError);
		first.setList(Promise.resolve([]));
		await first.service.refresh(CancellationToken.None);
		await relay.complete();
		await rejection;
		assert.deepStrictEqual({
			hosts: second.service.hosts.get(),
			disconnects: second.calls.disconnects,
		}, { hosts: [], disconnects: ['remote'] });
	});

	for (const boundary of ['account-switch', 'AI-disabled', 'remote-disabled', 'environments-disabled', 'disposed', 'disconnect'] as const) {
		test(`${boundary} during live availability lookup never mints relay credentials`, async () => {
			const context = fixture();
			await context.service.refresh(CancellationToken.None);
			const availability = new DeferredPromise<ICloudSandboxEnvironment>();
			context.setEnvironment(availability.p);
			const connected = context.service.connect('remote', CancellationToken.None);
			while (!context.calls.lookups.length) {
				await Promise.resolve();
			}
			const rejection = assert.rejects(connected, CancellationError);
			switch (boundary) {
				case 'account-switch': context.changeAccount(secondAccount); break;
				case 'AI-disabled': context.disableAI(); break;
				case 'remote-disabled':
				case 'environments-disabled':
					await context.configuration.setUserConfiguration(boundary === 'remote-disabled' ? RemoteAgentHostsEnabledSettingId : GitHubEnvironmentsEnabledSettingId, false);
					context.configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
						override affectsConfiguration() { return true; }
					}());
					break;
				case 'disposed': context.service.dispose(); break;
				case 'disconnect':
					await context.service.disconnect('remote');
					break;
			}
			await availability.complete({ id: 'remote', status: 'online' });
			await rejection;
			assert.deepStrictEqual(context.calls.connects, []);
		});
	}

	test('a window that has not listed environments lists them and connects', async () => {
		const context = fixture();
		await context.service.connect('remote', CancellationToken.None);
		assert.deepStrictEqual({ lists: context.calls.lists, connects: context.calls.connects.map(options => options.environmentId), hosts: context.service.hosts.get().map(host => host.id) }, {
			lists: 1, connects: ['remote'], hosts: ['remote'],
		});
	});

	test('a connection whose list is superseded uses the newer list', async () => {
		const context = fixture();
		const stale = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = context.setList(stale.p);
		const connected = context.service.connect('remote', CancellationToken.None);
		await listed;
		void context.setList(Promise.resolve([host('remote')]));
		await context.service.refresh(CancellationToken.None);
		await stale.complete([]);
		await connected;
		assert.deepStrictEqual({ lists: context.calls.lists, connects: context.calls.connects.map(options => options.environmentId) }, { lists: 2, connects: ['remote'] });
	});

	for (const { change, expected } of [
		{ change: 'the account arriving', expected: { outcome: 'connected', connects: ['remote'], events: ['success'] } },
		{ change: 'GitHub Environments being disabled', expected: { outcome: 'disabled', connects: [], events: ['cancelled'] } },
	]) {
		test(`a connection that starts before the window resolves its account handles ${change}`, async () => {
			const context = fixture();
			const lookup = new DeferredPromise<void>();
			context.setAccountLookup(lookup.p);
			const connected = context.service.connect('remote', CancellationToken.None);
			await timeout(0);
			if (expected.outcome === 'connected') {
				context.changeAccount(firstAccount);
			} else {
				await context.configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
			}
			context.setAccountLookup(undefined);
			await lookup.complete();
			const outcome = await connected.then(() => 'connected', (error: unknown) => error instanceof MissionControlConnectBlockedError ? error.reason : String(error));
			assert.deepStrictEqual({
				outcome,
				connects: context.calls.connects.map(options => options.environmentId),
				events: context.events.map(event => event.data?.outcome),
			}, expected);
		});
	}

	for (const { withdrawal, reason } of [
		{ withdrawal: 'signing out', reason: 'signedOut' },
		{ withdrawal: 'removing the account session', reason: 'signedOut' },
		{ withdrawal: 'an account lookup without an account', reason: 'signedOut' },
		{ withdrawal: 'a disconnect', reason: undefined },
		{ withdrawal: 'caller cancellation', reason: undefined },
	] as const) {
		test(`${withdrawal} while a connection lists environments ${reason ? 'names the sign-out' : 'cancels it silently'}`, async () => {
			const context = fixture();
			const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
			const listed = context.setList(response.p);
			const cancellation = store.add(new CancellationTokenSource());
			const connected = context.service.connect('remote', cancellation.token).then(() => undefined, (error: unknown) => error);
			await listed;
			switch (withdrawal) {
				case 'signing out': context.changeAccount(undefined); break;
				case 'removing the account session':
					context.authenticationChanged.fire({
						providerId: 'github', label: 'GitHub', event: { added: [], changed: [], removed: [{ id: 'session', account: { id: 'first', label: 'Account' }, scopes: [], accessToken: 'test-only' }] },
					});
					break;
				case 'an account lookup without an account':
					context.setAccount(undefined);
					await response.complete([host('remote')]);
					break;
				case 'a disconnect': await context.service.disconnect('remote'); break;
				case 'caller cancellation': cancellation.cancel(); break;
			}
			const error = await connected;
			await response.complete([host('remote')]);
			assert.deepStrictEqual({
				reason: error instanceof MissionControlConnectBlockedError ? error.reason : undefined,
				cancellation: isCancellationError(error),
				connects: context.calls.connects,
			}, { reason, cancellation: true, connects: [] });
		});
	}

	test('disconnecting one connection does not cancel a shared discovery needed by another', async () => {
		const context = fixture();
		const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = context.setList(response.p);
		context.setEnvironment(Promise.resolve({ id: 'other', status: 'online' }));
		const disconnected = assert.rejects(context.service.connect('remote', CancellationToken.None), CancellationError);
		const connected = context.service.connect('other', CancellationToken.None);
		await listed;
		await timeout(0);
		await context.service.disconnect('remote');
		await disconnected;
		await response.complete([host('other')]);
		await connected;

		assert.deepStrictEqual({ lists: context.calls.lists, connects: context.calls.connects.map(options => options.environmentId) }, {
			lists: 1, connects: ['other'],
		});
	});

	test('a connection that times out while listing never connects late, and a retry lists again', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const context = fixture();
		const firstResponse = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const firstListed = context.setList(firstResponse.p);
		const failed = assert.rejects(context.service.connect('remote', CancellationToken.None), /timed out.*owning application/);
		await firstListed;
		await timeout(60_000);
		await failed;

		context.setList(Promise.resolve([host('remote')]));
		const retry = context.service.connect('remote', CancellationToken.None);
		await timeout(0);
		const listsAfterRetry = context.calls.lists;
		await firstResponse.complete([host('remote')]);
		await retry;

		assert.deepStrictEqual({ listsAfterRetry, lists: context.calls.lists, hosts: context.service.hosts.get().map(value => value.id), connects: context.calls.connects.map(options => options.environmentId), events: context.events.map(event => event.data?.outcome) }, {
			listsAfterRetry: 2, lists: 2, hosts: ['remote'], connects: ['remote'], events: ['timeout', 'success'],
		});
	}));

	test('a cold connection times out when its list stalls after the environments return', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const context = fixture();
		const response = new DeferredPromise<readonly IMissionControlEnvironment[]>();
		const listed = context.setList(response.p);
		const failed = assert.rejects(context.service.connect('remote', CancellationToken.None), /timed out.*owning application/);
		await listed;
		const lookup = new DeferredPromise<void>();
		context.setAccountLookup(lookup.p);
		await response.complete([host('remote')]);
		await timeout(60_000);
		await failed;
		context.setAccountLookup(undefined);
		await lookup.complete();
		assert.deepStrictEqual({ connects: context.calls.connects, events: context.events.map(event => event.data?.outcome) }, { connects: [], events: ['timeout'] });
	}));

	test('cold connections to two environments share one list', async () => {
		const context = fixture();
		const outcomes = await Promise.all(['remote', 'other'].map(id => context.service.connect(id, CancellationToken.None).then(() => 'connected', (error: unknown) => error instanceof MissionControlConnectBlockedError ? error.reason : String(error))));
		assert.deepStrictEqual({ lists: context.calls.lists, outcomes }, { lists: 1, outcomes: ['connected', 'notFound'] });
	});

	for (const { name, reason, block } of [
		{ name: 'host policy disabled', reason: 'policyDisabled', block: context => context.hostPolicy.set('disabled', undefined) },
		{ name: 'host requires SSO', reason: 'requireSSOUnsatisfied', block: context => context.hostPolicy.set('requireSSOUnsatisfied', undefined) },
		{ name: 'host requires SSO and a managed setting', reason: 'policyDisabled', block: context => { context.hostPolicy.set('requireSSOUnsatisfied', undefined); context.policies.add(GitHubEnvironmentsEnabledSettingId); return context.configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false); } },
		{ name: 'user setting', reason: 'disabled', block: context => context.configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false) },
		{ name: 'hidden AI', reason: 'disabled', block: context => context.disableAI() },
		{ name: 'managed setting', reason: 'policyDisabled', block: context => { context.policies.add(RemoteAgentHostsEnabledSettingId); return context.configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false); } },
		{ name: 'signed out', reason: 'signedOut', block: context => context.changeAccount(undefined) },
		{ name: 'not in inventory', reason: 'notFound', block: context => { void context.setList(Promise.resolve([host('other')])); } },
	] satisfies { name: string; reason: string; block: (context: ReturnType<typeof fixture>) => unknown }[]) {
		test(`a connection blocked by ${name} is a silent cancellation that names its reason`, async () => {
			const context = fixture();
			await block(context);
			const error = await context.service.connect('remote', CancellationToken.None).then(() => undefined, (error: unknown) => error);
			assert.deepStrictEqual({
				reason: error instanceof MissionControlConnectBlockedError ? error.reason : error,
				cancellation: isCancellationError(error),
				lists: context.calls.lists,
				connects: context.calls.connects,
				events: context.events.map(event => event.data?.outcome),
			}, { reason, cancellation: true, lists: reason === 'notFound' ? 1 : 0, connects: [], events: ['cancelled'] });
		});
	}

	for (const stage of ['resolving its account', 'listing environments']) {
		test(`a connection still ${stage} names the host policy that withdraws it`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const context = fixture();
			const pending = new DeferredPromise<void>();
			let started: Promise<unknown>;
			if (stage === 'resolving its account') {
				context.setAccountLookup(pending.p);
				started = timeout(0);
			} else {
				started = context.setList(pending.p.then(() => [host('remote')]));
			}
			const connected = context.service.connect('remote', CancellationToken.None).then(() => undefined, (error: unknown) => error);
			await started;
			context.hostPolicy.set('disabled', undefined);
			const error = await connected;
			assert.deepStrictEqual({
				reason: error instanceof MissionControlConnectBlockedError ? error.reason : error,
				connects: context.calls.connects,
				events: context.events.map(event => event.data?.outcome),
			}, { reason: 'policyDisabled', connects: [], events: ['cancelled'] });
		}));
	}

	for (const gate of ['remote-disabled', 'environments-disabled', 'AI-disabled', 'AI-master-setting'] as const) {
		test(`${gate} never discovers or connects hosts`, async () => {
			const { service, calls, configuration, disableAI } = fixture();
			if (gate === 'remote-disabled') {
				await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
			} else if (gate === 'environments-disabled') {
				await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
			} else if (gate === 'AI-disabled') {
				disableAI();
			} else {
				await configuration.setUserConfiguration('chat.disableAIFeatures', true);
			}
			await service.refresh(CancellationToken.None);
			await assert.rejects(service.connect('remote', CancellationToken.None), CancellationError);
			assert.deepStrictEqual({ enabled: service.enabled, hosts: service.hosts.get(), lists: calls.lists, connects: calls.connects }, {
				enabled: false, hosts: [], lists: 0, connects: [],
			});
		});
	}
});
