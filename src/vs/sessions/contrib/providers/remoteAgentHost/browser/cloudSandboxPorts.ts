/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID, cloudSandboxEnvironmentId, CloudSandboxRequestError, ICloudSandboxApiService, ICloudSandboxForwardedPort } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { MutationUncertainError } from '../../../../../platform/github/common/missionControl/missionControlClient.js';
import { RequestError } from '../../../../../platform/github/common/types.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { isAgentHostProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CLOUD_SANDBOX_TASK_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxTaskSessionsProvider.js';
import { getMainWindowHost, ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';

/** Whether the main window's session runs in a cloud sandbox whose ports can be forwarded. */
export const SessionHasCloudSandboxEnvironmentContext = new RawContextKey<boolean>('sessionHasCloudSandboxEnvironment', false, localize('sessionHasCloudSandboxEnvironment', "Whether the session in the main window runs in a cloud sandbox whose ports can be forwarded."));

/** The {@link CloudSandboxPortsViewState} of the cloud sandbox in the main window, or empty without one. */
export const CloudSandboxPortsStateContext = new RawContextKey<string>('cloudSandboxPortsState', '', localize('cloudSandboxPortsState', "The state of the forwarded ports of the cloud sandbox in the main window."));

/** The values of {@link CloudSandboxPortsStateContext}. */
export const enum CloudSandboxPortsViewState {
	Loading = 'loading',
	Empty = 'empty',
	Loaded = 'loaded',
	Unavailable = 'unavailable',
	Error = 'error',
}

/** A forwarded port of a sandbox environment. */
export interface ICloudSandboxPortItem extends ICloudSandboxForwardedPort {
	readonly environmentId: string;
}

export type CloudSandboxPortsState =
	/** The main window's session doesn't run in a cloud sandbox. */
	| { readonly kind: 'none' }
	/** The ports are being read, or will be when they are watched. */
	| { readonly kind: 'loading' }
	| { readonly kind: 'loaded'; readonly ports: readonly ICloudSandboxPortItem[] }
	/** Port forwarding isn't available for the sandbox or the account. */
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'error' };

export type CloudSandboxPortOperationResult<T> =
	| { readonly kind: 'done'; readonly value: T }
	/** Port forwarding isn't available for the sandbox or the account. */
	| { readonly kind: 'unavailable' }
	/** The service may have applied the operation; the ports are read again to find out. */
	| { readonly kind: 'uncertain' }
	| { readonly kind: 'failed' }
	| { readonly kind: 'cancelled' };

export const ICloudSandboxPortsService = createDecorator<ICloudSandboxPortsService>('cloudSandboxPortsService');

/**
 * The forwarded ports of the cloud sandbox that runs the main window's session.
 *
 * Ports are read when they start being watched, when the environment changes or the session's turn ends
 * while watched, after an operation that may have failed, and on {@link refresh}. Never on a timer.
 */
export interface ICloudSandboxPortsService {
	readonly _serviceBrand: undefined;

	/** The bound sandbox environment of the main window's session, if it is a cloud sandbox task. */
	readonly environmentId: IObservable<string | undefined>;
	/** The ports of {@link environmentId}. */
	readonly state: IObservable<CloudSandboxPortsState>;
	/** Whether a read or an operation is in flight. */
	readonly busy: IObservable<boolean>;

	/** Keeps the ports current until the result is disposed. */
	watch(): IDisposable;
	/** Reads the ports of the current environment, replacing a read in flight. */
	refresh(): void;
	/** Forwards a port privately, or returns its existing forwarding. */
	forwardPort(environmentId: string, port: number): Promise<CloudSandboxPortOperationResult<ICloudSandboxPortItem>>;
	/** Stops forwarding a port without stopping the server that listens on it. */
	stopForwardingPort(environmentId: string, port: number): Promise<CloudSandboxPortOperationResult<void>>;
}

const MIN_PORT = 1;
const MAX_PORT = 65535;

/** Parses a TCP port a sandbox can forward, or returns `undefined`. */
export function parseCloudSandboxPort(value: string): number | undefined {
	const trimmed = value.trim();
	if (!/^\d{1,5}$/.test(trimmed)) {
		return undefined;
	}
	const port = Number(trimmed);
	return port >= MIN_PORT && port <= MAX_PORT ? port : undefined;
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

function sortPorts(ports: readonly ICloudSandboxPortItem[]): readonly ICloudSandboxPortItem[] {
	return [...ports].sort((a, b) => a.port - b.port);
}

const NONE: CloudSandboxPortsState = { kind: 'none' };
const LOADING: CloudSandboxPortsState = { kind: 'loading' };
const UNAVAILABLE: CloudSandboxPortsState = { kind: 'unavailable' };
const ERROR: CloudSandboxPortsState = { kind: 'error' };

interface ISnapshot {
	readonly environmentId: string | undefined;
	readonly state: CloudSandboxPortsState;
}

interface IListing {
	readonly environmentId: string;
	readonly source: CancellationTokenSource;
}

export class CloudSandboxPortsService extends Disposable implements ICloudSandboxPortsService {

	declare readonly _serviceBrand: undefined;

	readonly environmentId: IObservable<string | undefined>;
	readonly state: IObservable<CloudSandboxPortsState>;
	readonly busy: IObservable<boolean>;

	private readonly _session: IObservable<ISession | undefined>;
	private readonly _snapshot = observableValue<ISnapshot>(this, { environmentId: undefined, state: NONE });
	private readonly _operations = observableValue(this, 0);
	private readonly _lifetime = new CancellationTokenSource();
	private readonly _watch = this._register(new MutableDisposable<DisposableStore>());
	private _watchers = 0;
	private _listing: IListing | undefined;

	constructor(
		@ICloudSandboxApiService private readonly _apiService: ICloudSandboxApiService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@ISessionsProvidersService providersService: ISessionsProvidersService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => {
			this._listing?.source.dispose(true);
			this._listing = undefined;
			this._lifetime.dispose(true);
		}));

		this._session = getMainWindowHost(sessionHostService).session;
		const providersChanged = observableSignalFromEvent(this, providersService.onDidChangeProviders);
		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);
		this.environmentId = derived(this, reader => {
			const session = this._session.read(reader);
			if (session?.providerId !== CLOUD_SANDBOX_TASK_PROVIDER_ID) {
				return undefined;
			}
			// A task's sandbox attaches to the task catalog without changing the registered providers.
			providersChanged.read(reader);
			sessionsChanged.read(reader);
			const provider = providersService.getProvider(session.providerId, session.sessionId);
			const environmentId = provider && isAgentHostProvider(provider) && provider.remoteAddress ? cloudSandboxEnvironmentId(provider.remoteAddress) : undefined;
			return environmentId !== CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID ? environmentId : undefined;
		});
		this.state = derived(this, reader => {
			const environmentId = this.environmentId.read(reader);
			if (!environmentId) {
				return NONE;
			}
			const snapshot = this._snapshot.read(reader);
			return snapshot.environmentId === environmentId ? snapshot.state : LOADING;
		});
		this.busy = derived(this, reader => this._operations.read(reader) > 0);
	}

	watch(): IDisposable {
		if (this._watchers++ === 0) {
			const store = new DisposableStore();
			store.add(autorun(reader => {
				this.environmentId.read(reader);
				this.refresh();
			}));
			// Agents start servers during a turn, so its end is when new ports are most likely.
			let previous: { readonly sessionId: string; readonly inProgress: boolean } | undefined;
			store.add(autorun(reader => {
				const session = this._session.read(reader);
				const inProgress = session?.status.read(reader) === SessionStatus.InProgress;
				const turnEnded = !!session && previous?.sessionId === session.sessionId && previous.inProgress && !inProgress;
				previous = session ? { sessionId: session.sessionId, inProgress } : undefined;
				if (turnEnded) {
					this.refresh();
				}
			}));
			this._watch.value = store;
		}
		let watching = true;
		return toDisposable(() => {
			if (watching) {
				watching = false;
				if (--this._watchers === 0) {
					this._watch.clear();
				}
			}
		});
	}

	/**
	 * TODO: The live session feed should publish port changes and drive this read, replacing the reads on
	 * watch and at the end of a turn, once GitHub sends them. The list endpoint is an interim source.
	 */
	refresh(): void {
		this._listing?.source.dispose(true);
		this._listing = undefined;
		const environmentId = this.environmentId.get();
		if (!environmentId || this._store.isDisposed) {
			return;
		}
		const snapshot = this._snapshot.get();
		if (snapshot.environmentId !== environmentId || snapshot.state.kind !== 'loaded') {
			this._snapshot.set({ environmentId, state: LOADING }, undefined);
		}
		const listing: IListing = { environmentId, source: new CancellationTokenSource(this._lifetime.token) };
		this._listing = listing;
		this._list(listing);
	}

	forwardPort(environmentId: string, port: number): Promise<CloudSandboxPortOperationResult<ICloudSandboxPortItem>> {
		return this._mutate('forward port', environmentId, async token => {
			const forwarded = await this._apiService.forwardPort(environmentId, port, token);
			return { environmentId, port: forwarded.port, url: forwarded.url };
		}, (ports, item) => [...ports.filter(existing => existing.port !== item.port), item]);
	}

	stopForwardingPort(environmentId: string, port: number): Promise<CloudSandboxPortOperationResult<void>> {
		return this._mutate('stop forwarding port', environmentId,
			token => this._apiService.stopForwardingPort(environmentId, port, token),
			ports => ports.filter(existing => existing.port !== port));
	}

	private async _list(listing: IListing): Promise<void> {
		this._operations.set(this._operations.get() + 1, undefined);
		try {
			const ports = await this._apiService.listPorts(listing.environmentId, listing.source.token);
			if (this._listing === listing) {
				const items = ports.map(({ port, url }) => ({ environmentId: listing.environmentId, port, url }));
				this._snapshot.set({ environmentId: listing.environmentId, state: { kind: 'loaded', ports: sortPorts(items) } }, undefined);
			}
		} catch (error) {
			if (this._listing === listing && !isCancellationError(error)) {
				const kind = classifyPortError(error);
				this._log('list ports', kind, error);
				this._snapshot.set({ environmentId: listing.environmentId, state: kind === 'unavailable' ? UNAVAILABLE : ERROR }, undefined);
			}
		} finally {
			if (this._listing === listing) {
				this._listing = undefined;
			}
			listing.source.dispose();
			this._operations.set(this._operations.get() - 1, undefined);
		}
	}

	private async _mutate<T>(operation: string, environmentId: string, run: (token: CancellationToken) => Promise<T>, update: (ports: readonly ICloudSandboxPortItem[], value: T) => readonly ICloudSandboxPortItem[]): Promise<CloudSandboxPortOperationResult<T>> {
		if (this._store.isDisposed) {
			return { kind: 'cancelled' };
		}
		this._operations.set(this._operations.get() + 1, undefined);
		try {
			const value = await run(this._lifetime.token);
			const snapshot = this._snapshot.get();
			// A read in flight may have started before the operation, so read again instead.
			if (!this._listing && snapshot.environmentId === environmentId && snapshot.state.kind === 'loaded') {
				this._snapshot.set({ environmentId, state: { kind: 'loaded', ports: sortPorts(update(snapshot.state.ports, value)) } }, undefined);
			} else {
				this._refreshIfWatched(environmentId);
			}
			return { kind: 'done', value };
		} catch (error) {
			if (isCancellationError(error)) {
				return { kind: 'cancelled' };
			}
			const kind = classifyPortError(error);
			this._log(operation, kind, error);
			this._refreshIfWatched(environmentId);
			return { kind };
		} finally {
			this._operations.set(this._operations.get() - 1, undefined);
		}
	}

	private _refreshIfWatched(environmentId: string): void {
		if (this._watchers > 0 && this.environmentId.get() === environmentId) {
			this.refresh();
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
