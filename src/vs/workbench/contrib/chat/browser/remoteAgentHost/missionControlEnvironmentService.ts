/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, raceCancellationError } from '../../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { isObject } from '../../../../../base/common/types.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { localize } from '../../../../../nls.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxAddress, ICloudSandboxAgentHostService, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlEnvironmentService, IMissionControlHost, IMissionControlSharingService, MissionControlConnectBlockedError, MissionControlConnectBlockedReason } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { isGitHubEnvironmentsHostPolicyDenied } from '../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { IRemoteAgentHostService, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { formatConnectionDiagnosticError, getConnectionDiagnosticError } from '../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { getConnectionTelemetryError, type ConnectionTelemetryErrorClassification, type IConnectionTelemetryError } from '../../../../../platform/agentHost/common/connectionTelemetry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageEntry, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';

const INVENTORY_PREFIX = 'missionControl.userLocalHosts.v1.';
const OWN_ENVIRONMENT_PREFIX = 'missionControl.ownEnvironment.v1.';
const CONNECT_TIMEOUT_MS = 60_000;
/** How often a connection waits for initialization, or lists environments, again when a newer one supersedes its own. */
const MAX_SUPERSEDED_CONNECT_STEPS = 2;

type MissionControlConnectionAttemptEvent = IConnectionTelemetryError & {
	outcome: 'success' | 'failure' | 'cancelled' | 'timeout';
	stage: 'environment' | 'connection';
	durationMs: number;
};

export type MissionControlConnectionAttemptClassification = ConnectionTelemetryErrorClassification & {
	owner: 'roblourens';
	comment: 'User-local Mission Control connection attempts, including inventory validation and the end-to-end deadline.';
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Success, failure, caller cancellation or the user-local connection deadline.' };
	stage: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Environment validation or delegated relay connection.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Milliseconds for the complete attempt, including environment validation.' };
};

function isHost(value: unknown): value is IMissionControlHost {
	const host = value as Partial<IMissionControlHost> | undefined;
	return isObject(host)
		&& typeof host.id === 'string' && /^[A-Za-z0-9_-]+$/.test(host.id)
		&& typeof host.name === 'string' && !!host.name.trim()
		&& host.kind === 'user-local' && typeof host.status === 'string'
		&& (host.displayName === undefined || typeof host.displayName === 'string');
}

export class MissionControlEnvironmentService extends Disposable implements IMissionControlEnvironmentService {
	declare readonly _serviceBrand: undefined;
	readonly hosts = observableValue<readonly IMissionControlHost[]>(this, []);
	readonly discoveredOnlineHostIds = observableValue<ReadonlySet<string>>(this, new Set());
	readonly ownEnvironmentId = observableValue<string | undefined>(this, undefined);
	private _accountKey: string | undefined;
	private _generation = 0;
	private _refreshGeneration = 0;
	private _initializing: Promise<void> | undefined;
	private _connectList: { readonly source: CancellationTokenSource; promise: Promise<void>; waiters: number } | undefined;
	private readonly _connects = this._register(new DisposableMap<string, CancellationTokenSource>());
	/** Why the service withdrew a pending connection, such as its account signing out. */
	private readonly _withdrawnConnects = new WeakMap<CancellationTokenSource, MissionControlConnectBlockedReason>();
	private readonly _pendingConnects = new Map<string, Promise<void>>();
	private readonly _discoveryCancellation = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _lifetimeToken = cancelOnDispose(this._store);

	constructor(
		@ICloudSandboxApiService private readonly _api: ICloudSandboxApiService,
		@ICloudSandboxAgentHostService private readonly _connections: ICloudSandboxAgentHostService,
		@IAgentHostService private readonly _local: IAgentHostService,
		@IStorageService private readonly _storage: IStorageService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IChatEntitlementService private readonly _entitlement: IChatEntitlementService,
		@ILogService private readonly _log: ILogService,
		@IAuthenticationService authentication: IAuthenticationService,
		@IRemoteAgentHostService private readonly _remote: IRemoteAgentHostService,
		@ITelemetryService private readonly _telemetry: ITelemetryService,
		@IMissionControlAvailabilityService private readonly _availabilityService: IMissionControlAvailabilityService,
		@IMissionControlSharingService sharing: IMissionControlSharingService,
	) {
		super();
		this._register(toDisposable(() => this._withdraw()));
		this._register(_api.onDidChangeAccount(account => {
			if (account !== this._accountKey) {
				this._withdraw(account ? undefined : 'signedOut');
				void this.refresh(CancellationToken.None).catch(error => this._reportBackgroundError(error));
			}
		}));
		this._register(authentication.onDidChangeSessions(e => {
			if (e.event.removed?.some(session => JSON.stringify([e.providerId, session.account.id]) === this._accountKey)
				&& ![...(e.event.added ?? []), ...(e.event.changed ?? [])].some(session => JSON.stringify([e.providerId, session.account.id]) === this._accountKey)) {
				this._withdraw('signedOut');
			}
		}));
		const updateEnabled = () => {
			if (!this.enabled) {
				this._withdraw();
			} else {
				void this.refresh(CancellationToken.None).catch(error => this._reportBackgroundError(error));
			}
		};
		let hostPolicyDenied = isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.get());
		this._register(autorun(reader => {
			const nextDenied = isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.read(reader));
			if (nextDenied !== hostPolicyDenied) {
				hostPolicyDenied = nextDenied;
				updateEnabled();
			}
		}));
		this._register(_configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(RemoteAgentHostsEnabledSettingId) || e.affectsConfiguration(GitHubEnvironmentsEnabledSettingId) || e.affectsConfiguration('chat.disableAIFeatures')) {
				updateEnabled();
			}
		}));
		this._register(_entitlement.onDidChangeSentiment(updateEnabled));
		this._register(_storage.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			if (this._accountKey && e.key === this._ownEnvironmentStorageKey(this._accountKey)) {
				this.ownEnvironmentId.set(this._storage.get(e.key, StorageScope.PROFILE), undefined);
			} else if (this._accountKey && e.key.startsWith(this._storagePrefix)) {
				this._restore();
			}
		}));
		this._register(autorun(reader => {
			if (sharing.state.read(reader) === 'enabled') {
				void this._captureOwnEnvironmentId().catch(error => this._reportBackgroundError(error));
			}
		}));
	}

	get accountKey(): string | undefined { return this._accountKey; }
	get enabled(): boolean {
		return !this._entitlement.sentiment.hidden
			&& !isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.get())
			&& this._configuration.getValue<boolean>(GitHubEnvironmentsEnabledSettingId) === true
			&& this._configuration.getValue<boolean>('chat.disableAIFeatures') !== true
			&& this._configuration.getValue<boolean>(RemoteAgentHostsEnabledSettingId) === true;
	}

	private get _storagePrefix(): string { return `${INVENTORY_PREFIX}${encodeURIComponent(this._accountKey!)}.`; }
	private _ownEnvironmentStorageKey(account: string): string { return `${OWN_ENVIRONMENT_PREFIX}${encodeURIComponent(account)}`; }

	/** Remembers this computer's registration so it stays identifiable while sharing is off. */
	private _setOwnEnvironmentId(account: string, environmentId: string | undefined, persist: boolean): void {
		if (persist) {
			const key = this._ownEnvironmentStorageKey(account);
			if (environmentId) {
				this._storage.store(key, environmentId, StorageScope.PROFILE, StorageTarget.MACHINE);
			} else {
				this._storage.remove(key, StorageScope.PROFILE);
			}
		}
		this.ownEnvironmentId.set(environmentId, undefined);
	}

	private async _captureOwnEnvironmentId(): Promise<void> {
		const account = this._accountKey;
		const generation = this._generation;
		if (!account) {
			return;
		}
		const own = await this._local.getMissionControlEnvironmentId?.();
		if (own && generation === this._generation && account === this._accountKey) {
			this._setOwnEnvironmentId(account, own, true);
		}
	}

	initialize(): Promise<void> {
		if (!this.enabled || this._store.isDisposed) {
			return Promise.resolve();
		}
		if (!this._initializing) {
			const generation = this._generation;
			const promise = this._initialize(generation);
			this._initializing = promise;
			void promise.finally(() => {
				if (this._initializing === promise) {
					this._initializing = undefined;
				}
			}).catch(error => this._reportBackgroundError(error));
		}
		return this._initializing;
	}

	private async _initialize(generation: number): Promise<void> {
		const account = await this._api.getAccountKey();
		const own = account ? await this._local.getMissionControlEnvironmentId?.() : undefined;
		this._checkGeneration(generation);
		if (account !== this._accountKey) {
			this._withdraw(account ? undefined : 'signedOut');
			this._accountKey = account;
			if (account) {
				this._setOwnEnvironmentId(account, own ?? this._storage.get(this._ownEnvironmentStorageKey(account), StorageScope.PROFILE), !!own);
				this._restore();
			}
		} else if (account && own && own !== this.ownEnvironmentId.get()) {
			this._setOwnEnvironmentId(account, own, true);
		}
	}

	async refresh(token: CancellationToken): Promise<void> {
		if (!this.enabled) {
			return;
		}
		await raceCancellationError(this.initialize(), token);
		if (!this._accountKey) {
			return;
		}
		const generation = this._generation;
		const refreshGeneration = ++this._refreshGeneration;
		const account = this._accountKey;
		const cancellation = this._discoveryCancellation.value ??= new CancellationTokenSource();
		const operation = new DisposableStore();
		const source = operation.add(new CancellationTokenSource(token));
		operation.add(cancellation.token.onCancellationRequested(() => source.cancel()));
		operation.add(this._lifetimeToken.onCancellationRequested(() => source.cancel()));
		try {
			await this._refreshHosts(generation, refreshGeneration, account, source.token);
		} finally {
			operation.dispose();
		}
	}

	private async _refreshHosts(generation: number, refreshGeneration: number, account: string, token: CancellationToken): Promise<void> {
		this._checkGeneration(generation, token);
		const environments = await raceCancellationError(this._api.listEnvironments(token, { refresh: true }), token);
		const activeOwn = await this._local.getMissionControlEnvironmentId?.();
		const currentAccount = await this._api.getAccountKey();
		this._checkGeneration(generation, token);
		if (account !== currentAccount || refreshGeneration !== this._refreshGeneration) {
			throw new CancellationError();
		}
		// A remembered registration only identifies this computer while the service still lists it.
		const rememberedOwn = this.ownEnvironmentId.get() ?? this._storage.get(this._ownEnvironmentStorageKey(account), StorageScope.PROFILE);
		const rememberedOwnExists = rememberedOwn !== undefined && environments.some(environment => environment.kind === 'user-local' && environment.id === rememberedOwn);
		const own = activeOwn ?? (rememberedOwnExists ? rememberedOwn : undefined);
		this._setOwnEnvironmentId(account, own, activeOwn !== undefined || own === undefined);
		const previous = new Map(this.hosts.get().map(host => [host.id, host]));
		const next = new Map<string, IMissionControlHost>();
		for (const environment of environments) {
			if (environment.kind === 'user-local') {
				const retained = previous.get(environment.id);
				next.set(environment.id, {
					id: environment.id, name: environment.name, kind: 'user-local', status: environment.status,
					...(environment.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: environment.lastHeartbeatAt } : {}),
					...(environment.reportedSessionCount !== undefined ? { reportedSessionCount: environment.reportedSessionCount } : {}),
					displayName: retained?.displayName,
				});
			}
		}
		this._replaceHosts([...next.values()]);
		this._persist();
		// Publish last so automatic attachment cannot observe fresh admission with cached availability.
		this.discoveredOnlineHostIds.set(new Set([...next.values()].filter(host => host.status === 'online').map(host => host.id)), undefined);
	}

	async connect(id: string, token: CancellationToken): Promise<void> {
		const pending = this._pendingConnects.get(id);
		if (pending) {
			await raceCancellationError(pending, token);
			return;
		}
		const connection = this._connect(id, token);
		this._pendingConnects.set(id, connection);
		try {
			await connection;
		} finally {
			if (this._pendingConnects.get(id) === connection) {
				this._pendingConnects.delete(id);
			}
		}
	}

	private async _connect(id: string, token: CancellationToken): Promise<void> {
		const watch = StopWatch.create(false);
		let outcome: MissionControlConnectionAttemptEvent['outcome'] = 'success';
		let failure: IConnectionTelemetryError = {};
		const operation = new DisposableStore();
		const source = operation.add(new CancellationTokenSource(token));
		let timedOut = false;
		let connecting = false;
		let joiningRecovery = false;
		operation.add(disposableTimeout(() => {
			timedOut = true;
			source.cancel();
		}, CONNECT_TIMEOUT_MS));
		try {
			// Register first so a disconnect or deletion also cancels the preflight below.
			this._connects.set(id, source);
			const blocked = this._connectBlockedReason();
			if (blocked) {
				throw new MissionControlConnectBlockedError(blocked);
			}
			await this._initializeForConnect(source.token);
			if (!this._accountKey) {
				throw new MissionControlConnectBlockedError('signedOut');
			}
			const host = await this._findHost(id, source.token);
			const generation = this._generation;
			const reuseConnection = async (): Promise<boolean> => {
				const connection = this._remote.connections.find(connection => connection.address === cloudSandboxAddress(id));
				if (!connection || (connection.status.kind !== 'connected' && connection.status.kind !== 'connecting' && connection.status.kind !== 'reconnecting')) {
					return false;
				}
				connecting = true;
				joiningRecovery = true;
				if (connection.status.kind !== 'connected') {
					await raceCancellationError(this._remote.waitForConnection(connection.address), source.token);
				}
				this._checkGeneration(generation, source.token);
				this._requireHost(id);
				return true;
			};
			if (await reuseConnection()) {
				return;
			}
			const environment = await raceCancellationError(this._api.getEnvironment(id, source.token), source.token);
			const account = await raceCancellationError(this._api.getAccountKey(), source.token);
			this._checkGeneration(generation, source.token);
			this._requireHost(id);
			if (account !== this._accountKey || environment.id !== id) {
				throw new CancellationError();
			}
			if (environment.status !== 'online') {
				failure = { errorCategory: 'offline' };
				// Hosts are listed from a cached inventory; record the status so the host stops being offered as online.
				this._replaceHosts(this.hosts.get().map(candidate => candidate.id === id ? { ...candidate, status: environment.status } : candidate));
				this._persist();
				throw new Error(localize('missionControl.hostOffline', "{0} is not online. Start its owning application before connecting. Connecting will not start or replace this machine.", host.displayName ?? host.name));
			}
			if (await reuseConnection()) {
				return;
			}
			if (this._remote.connections.some(connection => connection.address === cloudSandboxAddress(id))) {
				await raceCancellationError(this._connections.disconnect(id), source.token);
				this._checkGeneration(generation, source.token);
				this._requireHost(id);
			}
			connecting = true;
			await raceCancellationError(this._connections.connect({
				environmentId: id, name: host.name, environmentKind: 'user-local',
				...(environment.encryption_keys ? { trustedEncryptionKeys: environment.encryption_keys } : {}),
			}, source.token), source.token);
			this._checkGeneration(generation, source.token);
			this._requireHost(id);
		} catch (error) {
			outcome = timedOut ? 'timeout' : isCancellationError(error) || token.isCancellationRequested ? 'cancelled' : 'failure';
			failure = timedOut ? { errorCategory: 'timeout' } : { ...getConnectionTelemetryError(getConnectionDiagnosticError(error)), ...failure };
			if (outcome !== 'cancelled') {
				const message = `[MissionControl] Connection ${outcome}; stage=${connecting ? 'connection' : 'environment'} durationMs=${watch.elapsed()}`;
				this._log.warn(timedOut ? message : `${message}: ${formatConnectionDiagnosticError(getConnectionDiagnosticError(error))}`);
			}
			if (timedOut) {
				if (connecting && !joiningRecovery && this._connects.get(id) === source) {
					await this._connections.disconnect(id);
				}
				throw new Error(localize('missionControl.connectTimedOut', "Connecting to the environment timed out. Ensure its owning application is running, then reconnect."));
			}
			// A connection withdrawn because GitHub Environments became unavailable or its account signed out names the reason.
			const blocked = isCancellationError(error) && !(error instanceof MissionControlConnectBlockedError) && !token.isCancellationRequested ? this._connectBlockedReason() ?? this._withdrawnConnects.get(source) : undefined;
			throw blocked ? new MissionControlConnectBlockedError(blocked) : error;
		} finally {
			if (this._connects.get(id) === source) {
				this._connects.deleteAndDispose(id);
			}
			operation.dispose();
			this._telemetry.publicLog2<MissionControlConnectionAttemptEvent, MissionControlConnectionAttemptClassification>('missionControlConnectionAttempt', {
				...failure,
				outcome,
				stage: connecting ? 'connection' : 'environment',
				durationMs: watch.elapsed(),
			});
		}
	}

	async disconnect(id: string): Promise<void> {
		this._cancelConnect(id);
		await this._connections.disconnect(id);
	}

	async delete(id: string, token: CancellationToken): Promise<void> {
		const host = this._requireHost(id);
		const account = this._accountKey;
		if (host.kind !== 'user-local' || !account) {
			throw new Error(localize('missionControl.deleteUnsupported', "Only user-shared environments can be deleted here."));
		}
		const generation = this._generation;
		const operation = new DisposableStore();
		const source = operation.add(new CancellationTokenSource(token));
		operation.add(this._lifetimeToken.onCancellationRequested(() => source.cancel()));
		const cancellation = this._discoveryCancellation.value ??= new CancellationTokenSource();
		operation.add(cancellation.token.onCancellationRequested(() => source.cancel()));
		try {
			this._checkGeneration(generation, source.token);
			await this._api.deleteEnvironment(id, source.token, account);
			const currentAccount = await this._api.getAccountKey();
			this._checkGeneration(generation, source.token);
			if (account !== currentAccount) {
				throw new CancellationError();
			}
			this._refreshGeneration++;
			this._replaceHosts(this.hosts.get().filter(host => host.id !== id));
			this._persist();
		} finally {
			operation.dispose();
		}
	}

	setDisplayName(id: string, name: string | undefined): void {
		this._requireHost(id);
		const key = `${this._storagePrefix}${id}.displayName`;
		const value = name?.trim() || undefined;
		if (value === undefined) {
			this._storage.remove(key, StorageScope.PROFILE);
		} else {
			this._storage.store(key, value, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		this._restore();
	}

	private _requireHost(id: string): IMissionControlHost {
		const host = this.hosts.get().find(host => host.id === id);
		if (!this.enabled || !this._accountKey || !host) {
			throw new CancellationError();
		}
		return host;
	}

	/** Why {@link enabled} is `false`, or `undefined` while it is `true`. */
	private _connectBlockedReason(): MissionControlConnectBlockedReason | undefined {
		if (this.enabled) {
			return undefined;
		}
		const offSettings = [GitHubEnvironmentsEnabledSettingId, RemoteAgentHostsEnabledSettingId].filter(key => this._configuration.getValue<boolean>(key) !== true);
		if (this._configuration.getValue<boolean>('chat.disableAIFeatures') === true) {
			offSettings.push('chat.disableAIFeatures');
		}
		const hostPolicy = this._availabilityService.hostPolicy.get();
		if (hostPolicy === 'disabled' || offSettings.some(key => this._configuration.inspect(key).policyValue !== undefined)) {
			return 'policyDisabled';
		}
		if (hostPolicy === 'requireSSOUnsatisfied') {
			return 'requireSSOUnsatisfied';
		}
		return 'disabled';
	}

	/**
	 * A window that just started, such as an editor window opening a folder
	 * on an environment, connects before it knows its account. Learning the
	 * account restarts initialization, which cancels the one being awaited.
	 */
	private async _initializeForConnect(token: CancellationToken): Promise<void> {
		for (let superseded = 0; ; superseded++) {
			try {
				await raceCancellationError(this.initialize(), token);
				return;
			} catch (error) {
				if (!isCancellationError(error) || token.isCancellationRequested || this._store.isDisposed || superseded >= MAX_SUPERSEDED_CONNECT_STEPS) {
					throw error;
				}
				const blocked = this._connectBlockedReason();
				if (blocked) {
					throw new MissionControlConnectBlockedError(blocked);
				}
			}
		}
	}

	/**
	 * A window that never listed environments, such as an editor window
	 * reopening a folder on one, has no cached inventory: list them first.
	 */
	private async _findHost(id: string, token: CancellationToken): Promise<IMissionControlHost> {
		const generation = this._generation;
		for (let superseded = 0; !this.hosts.get().some(host => host.id === id); superseded++) {
			// A cancelled connection doesn't start a list.
			this._checkGeneration(generation, token);
			try {
				// Raced, because the list continues for other connections and its lookups after listing ignore cancellation.
				await this._listForConnect(token);
			} catch (error) {
				// A newer list of the same account, such as the one started when a setting or the host policy changed, supersedes this one.
				if (isCancellationError(error) && generation === this._generation && !token.isCancellationRequested && superseded < MAX_SUPERSEDED_CONNECT_STEPS) {
					continue;
				}
				throw error;
			}
			this._checkGeneration(generation, token);
			if (!this.hosts.get().some(host => host.id === id)) {
				throw new MissionControlConnectBlockedError('notFound');
			}
		}
		return this._requireHost(id);
	}

	/** Concurrent connections share one list; a cancelled last waiter retires it so a retry can start another. */
	private _listForConnect(token: CancellationToken): Promise<void> {
		let list = this._connectList;
		if (!list) {
			const source = new CancellationTokenSource();
			list = { source, promise: Promise.resolve(), waiters: 0 };
			const currentList = list;
			list.promise = this.refresh(source.token).finally(() => {
				if (this._connectList === currentList) {
					this._connectList = undefined;
				}
				source.dispose();
			});
			this._connectList = list;
		}
		const currentList = list;
		currentList.waiters++;
		return raceCancellationError(currentList.promise, token).finally(() => {
			currentList.waiters--;
			if (currentList.waiters === 0 && this._connectList === currentList) {
				this._connectList = undefined;
				currentList.source.cancel();
			}
		});
	}

	private _persist(): void {
		if (this._accountKey) {
			const entries: IStorageEntry[] = this.hosts.get().map(host => ({
				key: `${this._storagePrefix}${host.id}.metadata`,
				value: JSON.stringify({ id: host.id, name: host.name, kind: 'user-local', status: host.status, lastHeartbeatAt: host.lastHeartbeatAt, reportedSessionCount: host.reportedSessionCount }),
				scope: StorageScope.PROFILE,
				target: StorageTarget.MACHINE,
			}));
			const currentKeys = new Set(entries.map(entry => entry.key));
			for (const key of this._storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
				if (key.startsWith(this._storagePrefix) && key.endsWith('.metadata') && !currentKeys.has(key)) {
					entries.push({ key, value: undefined, scope: StorageScope.PROFILE, target: StorageTarget.MACHINE });
				}
			}
			this._storage.storeAll(entries, false);
		}
	}

	private _restore(): void {
		try {
			const hosts: IMissionControlHost[] = [];
			for (const key of this._storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
				if (!key.startsWith(this._storagePrefix) || !key.endsWith('.metadata')) {
					continue;
				}
				const host: unknown = JSON.parse(this._storage.get(key, StorageScope.PROFILE)!);
				if (!isHost(host) || key !== `${this._storagePrefix}${host.id}.metadata`) {
					throw new Error('Invalid Mission Control host inventory.');
				}
				hosts.push({
					id: host.id, name: host.name, kind: 'user-local', status: host.status,
					...(typeof host.lastHeartbeatAt === 'number' && Number.isFinite(host.lastHeartbeatAt) && host.lastHeartbeatAt >= 0 ? { lastHeartbeatAt: host.lastHeartbeatAt } : {}),
					...(typeof host.reportedSessionCount === 'number' && Number.isSafeInteger(host.reportedSessionCount) && host.reportedSessionCount >= 0 ? { reportedSessionCount: host.reportedSessionCount } : {}),
					displayName: this._storage.get(`${this._storagePrefix}${host.id}.displayName`, StorageScope.PROFILE),
				});
			}
			this._replaceHosts(hosts);
		} catch (error) {
			this._log.error('Failed to restore Mission Control host inventory', error);
		}
	}

	private _replaceHosts(hosts: readonly IMissionControlHost[]): void {
		const visible = new Set(hosts.map(host => host.id));
		for (const previous of this.hosts.get()) {
			if (!visible.has(previous.id)) {
				void this.disconnect(previous.id).catch(error => this._log.error('Failed to withdraw Mission Control host', error));
			}
		}
		this.hosts.set(hosts, undefined);
	}

	private _checkGeneration(generation: number, token = CancellationToken.None): void {
		if (generation !== this._generation || token.isCancellationRequested || !this.enabled || this._store.isDisposed) {
			throw new CancellationError();
		}
	}

	private _cancelConnect(id: string, reason?: MissionControlConnectBlockedReason): void {
		const source = this._connects.get(id);
		if (source && reason) {
			this._withdrawnConnects.set(source, reason);
		}
		source?.cancel();
		this._connects.deleteAndDispose(id);
		this._pendingConnects.delete(id);
	}

	/** @param reason Why pending connections fail; without one, they are cancelled silently. */
	private _withdraw(reason?: MissionControlConnectBlockedReason): void {
		// A window learning its first account is not an invalidation: connections started before it continue.
		const invalidated = this._store.isDisposed || this._accountKey !== undefined || !this.enabled;
		this._generation++;
		this.discoveredOnlineHostIds.set(new Set(), undefined);
		this._discoveryCancellation.value?.cancel();
		this._discoveryCancellation.clear();
		this._initializing = undefined;
		this._connectList?.source.cancel();
		this._connectList = undefined;
		for (const host of this.hosts.get()) {
			this._cancelConnect(host.id, reason);
			void this._connections.disconnect(host.id).catch(error => this._log.error('Failed to withdraw Mission Control host', error));
		}
		if (invalidated) {
			// Connections that are still resolving the account or listing environments have no listed host yet.
			for (const id of [...this._connects.keys()]) {
				this._cancelConnect(id, reason);
			}
		}
		this._accountKey = undefined;
		this.ownEnvironmentId.set(undefined, undefined);
		this.hosts.set([], undefined);
	}

	private _reportBackgroundError(error: unknown): void {
		if (!isCancellationError(error)) {
			this._log.warn('Mission Control host discovery failed; retaining cached hosts', error);
		}
	}
}
