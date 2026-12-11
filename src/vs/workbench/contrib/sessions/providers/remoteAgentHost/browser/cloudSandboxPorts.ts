/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose, CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableSignal, observableSignalFromEvent, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID, CloudSandboxAuthenticationRequiredError, cloudSandboxEnvironmentId, CloudSandboxPortForwardingEnabledSettingId, CloudSandboxRequestError, ICloudSandboxApiService } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { CloudSandboxPortRelayFailure, CloudSandboxPortRelayResult, ICloudSandboxPortRelayService, parseCloudSandboxPortRelayTarget } from '../../../../../../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IConfigurationService, isConfigured } from '../../../../../../platform/configuration/common/configuration.js';
import { MutationUncertainError } from '../../../../../../platform/github/common/missionControl/missionControlClient.js';
import { RequestError } from '../../../../../../platform/github/common/types.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { isAgentHostProvider } from '../../../common/agentHostSessionsProvider.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsProvider, ISessionPortWebSocket, SessionDesktopSupport, SessionPortOperationResult, SessionPortsState, SessionPortWebSocketResult } from '../../../../../services/sessions/common/sessionPorts.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { CLOUD_SANDBOX_TASK_PROVIDER_ID } from './cloudSandboxTaskSessionsProvider.js';

/** Resolves the sandbox environment a session runs in, or `undefined` when it doesn't run in one whose ports can be forwarded. */
export type CloudSandboxEnvironmentResolver = (sessionResource: URI, reader: IReader | undefined) => string | undefined;

/** Resolves the bound sandbox environment of a cloud sandbox task in the sessions model. */
export function createCloudSandboxEnvironmentResolver(sessionsManagementService: ISessionsManagementService, providersService: ISessionsProvidersService, owner: object): CloudSandboxEnvironmentResolver {
	const providersChanged = observableSignalFromEvent(owner, providersService.onDidChangeProviders);
	const sessionsChanged = observableSignalFromEvent(owner, sessionsManagementService.onDidChangeSessions);
	return (sessionResource, reader) => {
		sessionsChanged.read(reader);
		const session = sessionsManagementService.getSession(sessionResource);
		if (session?.providerId !== CLOUD_SANDBOX_TASK_PROVIDER_ID) {
			return undefined;
		}
		// A task's sandbox attaches to the task catalog without changing the registered providers.
		providersChanged.read(reader);
		const provider = providersService.getProvider(session.providerId, session.sessionId);
		const environmentId = provider && isAgentHostProvider(provider) && provider.remoteAddress ? cloudSandboxEnvironmentId(provider.remoteAddress) : undefined;
		return environmentId !== CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID ? environmentId : undefined;
	};
}

type PortErrorKind = 'unavailable' | 'uncertain' | 'failed';

function classifyPortError(error: unknown): PortErrorKind {
	if (error instanceof MutationUncertainError || (error instanceof CloudSandboxRequestError && error.outcome === 'indeterminate')) {
		return 'uncertain';
	}
	if (error instanceof CloudSandboxRequestError && error.statusCode === 404) {
		return 'unavailable';
	}
	// The client rejects port operations without a status when the service has no ports endpoint.
	if (error instanceof RequestError && error.statusCode === undefined && error.kind === 'validation') {
		return 'unavailable';
	}
	return 'failed';
}

function sortPorts(ports: readonly ISessionPortItem[]): readonly ISessionPortItem[] {
	return [...ports].sort((a, b) => a.port - b.port);
}

function toWebSocketFailure(reason: CloudSandboxPortRelayFailure): Exclude<SessionPortWebSocketResult['kind'], 'done' | 'cancelled' | 'signInRequired'> {
	switch (reason) {
		case 'unauthorized': return 'unauthorized';
		case 'notFound': return 'notForwarded';
		case 'notListening': return 'notListening';
		case 'unsupported': return 'unsupported';
		case 'failed': return 'failed';
	}
}

const LOADING: SessionPortsState = { kind: 'loading' };
const UNAVAILABLE: SessionPortsState = { kind: 'unavailable' };
const ERROR: SessionPortsState = { kind: 'error' };

function getPortAccessFailure(error: unknown): 'signInRequired' | 'unauthorized' | 'notForwarded' | undefined {
	if (error instanceof CloudSandboxAuthenticationRequiredError) {
		return 'signInRequired';
	}
	if (error instanceof CloudSandboxRequestError) {
		switch (error.statusCode) {
			case 401: return 'signInRequired';
			case 403: {
				const throttled = error.code === 'rate_limit_exceeded' || (error.code === undefined && error.retryAfterSeconds !== undefined);
				return throttled ? undefined : 'unauthorized';
			}
			case 404: return 'notForwarded';
		}
	}
	return undefined;
}

/** The forwarded ports of one sandbox environment, shared by every session that runs in it. */
class CloudSandboxEnvironmentPorts extends Disposable implements ISessionPorts {

	readonly state: IObservable<SessionPortsState>;
	readonly busy: IObservable<boolean>;
	readonly desktopSupport?: IObservable<SessionDesktopSupport | undefined>;

	private readonly _state = observableValue<SessionPortsState>(this, LOADING);
	private readonly _refreshDesktopSupport = observableSignal(this);
	private readonly _operations = observableValue(this, 0);
	private readonly _lifetime = new CancellationTokenSource();
	private _listing: CancellationTokenSource | undefined;
	/** The latest operation of each port, which the next one on the same port waits for. */
	private readonly _queues = new Map<number, Promise<void>>();

	constructor(
		readonly id: string,
		private readonly _apiService: ICloudSandboxApiService,
		private readonly _relay: ICloudSandboxPortRelayService | undefined,
		private readonly _logService: ILogService,
	) {
		super();
		this.state = this._state;
		this.busy = derived(this, reader => this._operations.read(reader) > 0);
		if (this._relay) {
			this.desktopSupport = derived(this, reader => {
				this._refreshDesktopSupport.read(reader);
				const support = observableValue<SessionDesktopSupport | undefined>(this, 'loading');
				const token = cancelOnDispose(reader.store);
				void this._readDesktopSupport(token).then(value => {
					if (!token.isCancellationRequested) {
						support.set(value, undefined);
					}
				});
				return support;
			}).map((support, reader) => support.read(reader));
		}
		this._register(toDisposable(() => {
			this._listing?.dispose(true);
			this._listing = undefined;
			this._lifetime.dispose(true);
		}));
	}

	private async _readDesktopSupport(token: CancellationToken): Promise<SessionDesktopSupport | undefined> {
		try {
			const { capabilities } = await this._apiService.getEnvironment(this.id, token);
			if (capabilities?.features?.includes('desktop-preview')) {
				return capabilities.features.includes('desktop-control') ? 'control' : 'preview';
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				this._logService.warn('[CloudSandboxPorts] Could not read desktop capabilities');
				return getPortAccessFailure(error) ? undefined : 'error';
			}
		}
		return undefined;
	}

	refresh(): void {
		this._listing?.dispose(true);
		this._listing = undefined;
		if (this._store.isDisposed) {
			return;
		}
		this._refreshDesktopSupport.trigger(undefined);
		// Keep listing the ports while reading them again; a refresh rarely changes many.
		if (this._state.get().kind !== 'loaded') {
			this._state.set(LOADING, undefined);
		}
		const listing = new CancellationTokenSource(this._lifetime.token);
		this._listing = listing;
		this._list(listing);
	}

	forwardPort(port: number): Promise<SessionPortOperationResult<ISessionPortItem>> {
		return this._mutate('forward port', port, async token => {
			const forwarded = await this._apiService.forwardPort(this.id, port, token);
			return { portsId: this.id, port: forwarded.port, url: forwarded.url };
		}, (ports, item) => [...ports.filter(existing => existing.port !== item.port), item]);
	}

	stopForwardingPort(port: number): Promise<SessionPortOperationResult<void>> {
		return this._mutate('stop forwarding port', port,
			token => this._apiService.stopForwardingPort(this.id, port, token),
			ports => ports.filter(existing => existing.port !== port));
	}

	async openWebSocket(item: ISessionPortItem, protocols: readonly string[], token: CancellationToken, sameMachineAs?: ISessionPortItem): Promise<SessionPortWebSocketResult> {
		const relay = this._relay;
		if (!relay) {
			return { kind: 'unsupported' };
		}
		const target = parseCloudSandboxPortRelayTarget(item.url, item.port);
		const viewedMachine = sameMachineAs && parseCloudSandboxPortRelayTarget(sameMachineAs.url, sameMachineAs.port)?.machine;
		if (!target || item.portsId !== this.id || (sameMachineAs && (sameMachineAs.portsId !== this.id || viewedMachine !== target.machine))) {
			this._logService.warn('[CloudSandboxPorts] Rejected an unexpected forwarded port address');
			return { kind: 'failed' };
		}

		let accessToken: string | undefined;
		try {
			accessToken = await this._apiService.getForwardedPortAccessToken(this.id, item, token);
		} catch (error) {
			if (isCancellationError(error)) {
				return { kind: 'cancelled' };
			}
			this._logService.warn(`[CloudSandboxPorts] Could not verify the forwarding for port ${item.port}`);
			return { kind: getPortAccessFailure(error) ?? 'failed' };
		}
		if (token.isCancellationRequested) {
			return { kind: 'cancelled' };
		}
		if (!accessToken) {
			return { kind: 'notForwarded' };
		}

		const id = generateUuid();
		const close = (id: string) => {
			relay.close(id).catch(() => { /* The relay closes itself when its process exits. */ });
		};
		const cancellation = token.onCancellationRequested(() => close(id));
		let result: CloudSandboxPortRelayResult;
		try {
			result = await relay.open({ url: item.url, port: item.port, accessToken, protocols }, id);
		} catch {
			if (token.isCancellationRequested) {
				return { kind: 'cancelled' };
			}
			// The error can't contain the credential, but keep it and the address out of the log anyway.
			this._logService.warn(`[CloudSandboxPorts] Could not open a WebSocket to port ${item.port}`);
			return { kind: 'failed' };
		} finally {
			cancellation.dispose();
		}
		if (token.isCancellationRequested) {
			return { kind: 'cancelled' };
		}
		if (result.kind === 'failed') {
			this._logService.info(`[CloudSandboxPorts] Could not open a WebSocket to port ${item.port} (${result.reason}${result.status === undefined ? '' : `, status ${result.status}`})`);
			return { kind: toWebSocketFailure(result.reason) };
		}

		const socket: ISessionPortWebSocket = {
			url: result.url,
			dispose: () => close(result.id),
		};
		return { kind: 'done', value: socket };
	}

	private async _list(listing: CancellationTokenSource): Promise<void> {
		this._operations.set(this._operations.get() + 1, undefined);
		try {
			const ports = await this._apiService.listPorts(this.id, listing.token);
			if (this._listing === listing) {
				this._state.set({ kind: 'loaded', ports: sortPorts(ports.map(({ port, url }) => ({ portsId: this.id, port, url }))) }, undefined);
			}
		} catch (error) {
			if (this._listing === listing && !isCancellationError(error)) {
				const kind = classifyPortError(error);
				this._log('list ports', kind, error);
				this._state.set(kind === 'unavailable' ? UNAVAILABLE : ERROR, undefined);
			}
		} finally {
			if (this._listing === listing) {
				this._listing = undefined;
			}
			listing.dispose();
			this._operations.set(this._operations.get() - 1, undefined);
		}
	}

	/** Runs operations on the same port one after another, so a late response can't undo a newer operation. */
	private _mutate<T>(operation: string, port: number, run: (token: CancellationToken) => Promise<T>, update: (ports: readonly ISessionPortItem[], value: T) => readonly ISessionPortItem[]): Promise<SessionPortOperationResult<T>> {
		const result = (this._queues.get(port) ?? Promise.resolve()).then(() => this._runMutation(operation, run, update));
		// `_runMutation` handles its errors, so the queue never rejects.
		const settled: Promise<void> = result.then(() => {
			if (this._queues.get(port) === settled) {
				this._queues.delete(port);
			}
		});
		this._queues.set(port, settled);
		return result;
	}

	private async _runMutation<T>(operation: string, run: (token: CancellationToken) => Promise<T>, update: (ports: readonly ISessionPortItem[], value: T) => readonly ISessionPortItem[]): Promise<SessionPortOperationResult<T>> {
		if (this._store.isDisposed) {
			return { kind: 'cancelled' };
		}
		this._operations.set(this._operations.get() + 1, undefined);
		try {
			const value = await run(this._lifetime.token);
			const state = this._state.get();
			// A read in flight may have started before the operation, so read again instead.
			if (!this._listing && state.kind === 'loaded') {
				this._state.set({ kind: 'loaded', ports: sortPorts(update(state.ports, value)) }, undefined);
			} else {
				this.refresh();
			}
			return { kind: 'done', value };
		} catch (error) {
			if (isCancellationError(error)) {
				return { kind: 'cancelled' };
			}
			const kind = classifyPortError(error);
			this._log(operation, kind, error);
			this.refresh();
			return { kind };
		} finally {
			this._operations.set(this._operations.get() - 1, undefined);
		}
	}

	private _log(operation: string, kind: PortErrorKind, error: unknown): void {
		if (kind === 'unavailable') {
			this._logService.info(`[CloudSandboxPorts] Could not ${operation}: port forwarding is unavailable`, error);
		} else {
			this._logService.warn(`[CloudSandboxPorts] Could not ${operation} (${kind})`, error);
		}
	}
}

/**
 * Provides the forwarded ports of sessions that run in a cloud sandbox, through the Mission Control ports API.
 * Sessions in the same sandbox share its ports, which stay cached while port forwarding is turned on.
 */
export class CloudSandboxPortsProvider extends Disposable implements ISessionPortsProvider {

	private readonly _enabled: IObservable<boolean>;
	private readonly _environments = this._register(new DisposableMap<string, CloudSandboxEnvironmentPorts>());

	constructor(
		private readonly _resolveEnvironment: CloudSandboxEnvironmentResolver,
		/** Opens WebSockets to forwarded ports with credentials. Without it, `openWebSocket` reports `unsupported`. */
		private readonly _relay: ICloudSandboxPortRelayService | undefined,
		@ICloudSandboxApiService private readonly _apiService: ICloudSandboxApiService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();
		this._enabled = observableConfigValue(CloudSandboxPortForwardingEnabledSettingId, false, _configurationService);
		this._register(autorun(reader => {
			if (!this._enabled.read(reader)) {
				this._environments.clearAndDisposeAll();
			}
		}));
	}

	getPorts(sessionResource: URI, reader: IReader | undefined): ISessionPorts | undefined {
		const environmentId = this._resolveEnvironment(sessionResource, reader);
		if (!environmentId) {
			return undefined;
		}
		// The session would have a Ports panel if port forwarding were on, so the experiment
		// that assigns its default applies here, unless the user chose a value.
		if (!isConfigured(this._configurationService.inspect<boolean>(CloudSandboxPortForwardingEnabledSettingId))) {
			logSettingExperimentTrigger(this._telemetryService, CloudSandboxPortForwardingEnabledSettingId);
		}
		if (!this._enabled.read(reader)) {
			return undefined;
		}
		let ports = this._environments.get(environmentId);
		if (!ports) {
			ports = new CloudSandboxEnvironmentPorts(environmentId, this._apiService, this._relay, this._logService);
			this._environments.set(environmentId, ports);
		}
		return ports;
	}

	/**
	 * Reads the ports of an environment again, if they were read before.
	 *
	 * TODO: The live session feed doesn't advertise port changes yet. Once it does, call this with the
	 * environment whose ports changed, so ports the agent forwards after the session opened show up
	 * without a Refresh.
	 */
	refresh(environmentId: string): void {
		this._environments.get(environmentId)?.refresh();
	}
}
