/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, derivedOpts, IObservable, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { localize } from '../../../../../nls.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxEnvironmentId } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import type { IAgentHostDevTunnel } from '../../../../../platform/agentHost/common/meta/agentHostDevTunnelMeta.js';
import { GitHubEnvironmentDevTunnelAvailability, IGitHubEnvironmentDevTunnelService, IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';

/** The Dev Tunnels shared next to GitHub environments, by environment ID, so they stay listed by their environments across reloads. */
const pairsStorageKey = 'agentHost.gitHubEnvironmentDevTunnels';
/** How long to wait for a computer to confirm that it stopped its Dev Tunnel before offering to retry. */
const STOP_TIMEOUT = 10 * 1000;

type IDevTunnelConnection = IAgentConnection & Required<Pick<IAgentConnection, 'devTunnel' | 'shareDevTunnel' | 'stopDevTunnel'>>;

function isDevTunnelConnection(connection: IAgentConnection | undefined): connection is IDevTunnelConnection {
	return !!connection?.devTunnel && !!connection.shareDevTunnel && !!connection.stopDevTunnel;
}

function setEquals<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
	return a.size === b.size && [...a].every(value => b.has(value));
}

function unavailableError(): Error {
	return new Error(localize('gitHubEnvironmentDevTunnel.unavailable', "This window isn't connected to the GitHub environment, or the agent host on the environment's computer doesn't support Dev Tunnels."));
}

export class GitHubEnvironmentDevTunnelService extends Disposable implements IGitHubEnvironmentDevTunnelService {
	declare readonly _serviceBrand: undefined;

	/** Dev Tunnel IDs by GitHub environment ID. */
	private readonly _pairs = observableValue<ReadonlyMap<string, string>>(this, new Map());
	/** Environments the user disconnects after deciding about their tunnels, which their connections report until they close. */
	private readonly _released = new Set<string>();
	private readonly _keepTunnelHandlers = new Set<(address: string, tunnelId: string) => void>();

	readonly tunnelIds: IObservable<ReadonlySet<string>>;
	readonly pairedTunnelIds: IObservable<ReadonlySet<string>>;

	constructor(
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IMissionControlEnvironmentService private readonly _environmentService: IMissionControlEnvironmentService,
		@IStorageService private readonly _storageService: IStorageService,
		@IDialogService private readonly _dialogService: IDialogService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._pairs.set(this._readPairs(), undefined);
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, pairsStorageKey, this._store)(e => {
			if (e.external) {
				this._pairs.set(this._readPairs(), undefined);
			}
		}));

		// Only environments that are still listed hide their tunnels, so removing one elsewhere keeps its tunnel reachable.
		this.tunnelIds = derivedOpts<ReadonlySet<string>>({ owner: this, equalsFn: setEquals }, reader => {
			const hosts = this._environmentService.hosts.read(reader);
			const result = new Set<string>();
			for (const [environmentId, tunnelId] of this._pairs.read(reader)) {
				if (hosts.some(host => host.id === environmentId)) {
					result.add(tunnelId);
				}
			}
			return result;
		});
		this.pairedTunnelIds = derivedOpts<ReadonlySet<string>>({ owner: this, equalsFn: setEquals }, reader => new Set(this._pairs.read(reader).values()));
		// Their environments list them instead. The user can still connect them.
		this._register(this._remoteAgentHostService.registerAutoConnectExclusion(derived(this, reader => {
			const paired = this.pairedTunnelIds.read(reader);
			return (entry: IRemoteAgentHostEntry) => entry.connection.type === RemoteAgentHostEntryType.Tunnel && paired.has(entry.connection.tunnelId);
		})));

		// The tunnel a connected environment reports replaces what was remembered for it.
		const connectionsChanged = observableSignalFromEvent(this, this._remoteAgentHostService.onDidChangeConnections);
		this._register(autorun(reader => {
			connectionsChanged.read(reader);
			const connected = new Set<string>();
			for (const { address, status } of this._remoteAgentHostService.connections) {
				const environmentId = cloudSandboxEnvironmentId(address);
				const connection = this._remoteAgentHostService.getConnection(address);
				const devTunnel = environmentId !== undefined && RemoteAgentHostConnectionStatus.isConnected(status) && isDevTunnelConnection(connection) ? connection.devTunnel.read(reader) : undefined;
				if (environmentId !== undefined && devTunnel) {
					connected.add(environmentId);
					if (!this._released.has(environmentId)) {
						if (devTunnel.tunnel) {
							this._setPair(environmentId, devTunnel.tunnel.tunnelId);
						} else if (!devTunnel.shared) {
							this._setPair(environmentId, undefined);
						}
						// Otherwise the tunnel is reconnecting and stays paired.
					}
				}
			}
			for (const environmentId of [...this._released]) {
				if (!connected.has(environmentId)) {
					this._released.delete(environmentId);
				}
			}
		}));
	}

	getSharingAvailability(address: string): GitHubEnvironmentDevTunnelAvailability | undefined {
		const environmentId = cloudSandboxEnvironmentId(address);
		if (environmentId === undefined) {
			return undefined;
		}
		if (this._getConnection(address)?.devTunnel.get()) {
			return 'available';
		}
		// Only computers shared as GitHub environments are listed, not cloud sandboxes.
		if (!this._environmentService.hosts.get().some(host => host.id === environmentId)) {
			return undefined;
		}
		return RemoteAgentHostConnectionStatus.isConnected(this._remoteAgentHostService.connections.find(connection => connection.address === address)?.status) ? 'unsupported' : 'disconnected';
	}

	getTunnel(address: string): IAgentHostDevTunnel | undefined {
		return this._getConnection(address)?.devTunnel.get()?.tunnel;
	}

	async share(address: string): Promise<IAgentHostDevTunnel> {
		const connection = this._getConnection(address);
		if (!connection?.devTunnel.get()) {
			throw unavailableError();
		}
		const tunnel = await connection.shareDevTunnel();
		const environmentId = cloudSandboxEnvironmentId(address);
		if (environmentId !== undefined) {
			this._released.delete(environmentId);
			this._setPair(environmentId, tunnel.tunnelId);
		}
		return tunnel;
	}

	async requestSignIn(address: string): Promise<void> {
		const connection = this._getConnection(address);
		if (!connection?.devTunnel.get() || !connection.requestDevTunnelSignIn) {
			throw unavailableError();
		}
		await connection.requestDevTunnelSignIn();
	}

	registerKeepTunnelHandler(handler: (address: string, tunnelId: string) => void): IDisposable {
		this._keepTunnelHandlers.add(handler);
		return toDisposable(() => this._keepTunnelHandlers.delete(handler));
	}

	async confirmDisconnect(address: string, name: string): Promise<boolean> {
		const connection = this._getConnection(address);
		const status = connection?.devTunnel.get();
		const environmentId = cloudSandboxEnvironmentId(address);
		// While the tunnel reconnects, its host reports it shared without its details.
		const tunnelId = status?.tunnel?.tunnelId ?? (status?.shared && environmentId !== undefined ? this._pairs.get().get(environmentId) : undefined);
		if (!connection || tunnelId === undefined || environmentId === undefined) {
			return true;
		}
		const { result } = await this._dialogService.prompt<boolean>({
			type: 'question',
			message: localize('gitHubEnvironmentDevTunnel.keepTunnel', "Keep sharing '{0}' through a Dev Tunnel?", name),
			detail: localize('gitHubEnvironmentDevTunnel.keepTunnelDetail', "'{0}' is also shared through a Dev Tunnel, so that editor windows can connect to it. If you keep the Dev Tunnel, its sessions continue through it here. If you stop it, the computer stays shared as a GitHub environment only.", name),
			buttons: [
				{ label: localize({ key: 'gitHubEnvironmentDevTunnel.keepTunnelButton', comment: ['&& denotes a mnemonic'] }, "&&Keep Dev Tunnel"), run: () => true },
				{ label: localize({ key: 'gitHubEnvironmentDevTunnel.stopTunnelButton', comment: ['&& denotes a mnemonic'] }, "&&Stop Dev Tunnel"), run: () => false },
			],
			cancelButton: true,
		});
		if (result === undefined) {
			return false;
		}
		if (!result) {
			return this._stopBeforeDisconnect(address, environmentId, name);
		}
		// The tunnel is listed on its own from now on.
		this._release(environmentId);
		for (const handler of [...this._keepTunnelHandlers]) {
			try {
				handler(address, tunnelId);
			} catch (error) {
				this._logService.error('[GitHubEnvironmentDevTunnels] Failed to continue sessions through a kept Dev Tunnel', error);
			}
		}
		return true;
	}

	/**
	 * Stops the Dev Tunnel before the environment disconnects. Until its computer confirms, the tunnel stays listed by the
	 * environment, and the user can try again, disconnect without stopping it, or cancel the disconnect.
	 */
	private async _stopBeforeDisconnect(address: string, environmentId: string, name: string): Promise<boolean> {
		while (true) {
			const error = await this._stop(address);
			if (error === undefined) {
				this._release(environmentId);
				return true;
			}
			this._logService.warn('[GitHubEnvironmentDevTunnels] Failed to stop a Dev Tunnel', address, error);
			const { result } = await this._dialogService.prompt<'retry' | 'disconnect'>({
				type: 'error',
				message: localize('gitHubEnvironmentDevTunnel.stopFailed', "Couldn't stop sharing '{0}' through a Dev Tunnel", name),
				detail: error,
				buttons: [
					{ label: localize({ key: 'gitHubEnvironmentDevTunnel.retryStop', comment: ['&& denotes a mnemonic'] }, "&&Try Again"), run: () => 'retry' },
					{ label: localize({ key: 'gitHubEnvironmentDevTunnel.disconnectWithoutStopping', comment: ['&& denotes a mnemonic'] }, "&&Disconnect Without Stopping"), run: () => 'disconnect' },
				],
				cancelButton: true,
			});
			if (result !== 'retry') {
				return result === 'disconnect';
			}
		}
	}

	/** Resolves to why the Dev Tunnel couldn't be stopped, or `undefined` once its computer confirms. */
	private async _stop(address: string): Promise<string | undefined> {
		const connection = this._getConnection(address);
		if (!connection) {
			return localize('gitHubEnvironmentDevTunnel.stopNotConnected', "The GitHub environment is no longer connected.");
		}
		try {
			const stopped = await raceTimeout(connection.stopDevTunnel().then(() => true), STOP_TIMEOUT);
			return stopped ? undefined : localize('gitHubEnvironmentDevTunnel.stopTimeout', "The shared computer didn't confirm in time that it stopped the Dev Tunnel.");
		} catch (error) {
			return toErrorMessage(error);
		}
	}

	/** The connection reports the tunnel until it closes, which must not pair it again. */
	private _release(environmentId: string): void {
		this._released.add(environmentId);
		this._setPair(environmentId, undefined);
	}

	private _getConnection(address: string): IDevTunnelConnection | undefined {
		if (cloudSandboxEnvironmentId(address) === undefined || !RemoteAgentHostConnectionStatus.isConnected(this._remoteAgentHostService.connections.find(connection => connection.address === address)?.status)) {
			return undefined;
		}
		const connection = this._remoteAgentHostService.getConnection(address);
		return isDevTunnelConnection(connection) ? connection : undefined;
	}

	private _setPair(environmentId: string, tunnelId: string | undefined): void {
		const current = this._pairs.get();
		if (current.get(environmentId) === tunnelId) {
			return;
		}
		const next = new Map(current);
		if (tunnelId === undefined) {
			next.delete(environmentId);
		} else {
			next.set(environmentId, tunnelId);
		}
		this._pairs.set(next, undefined);
		// Updates one environment, keeping the entries other windows wrote.
		const stored = this._readPairs();
		if (tunnelId === undefined) {
			stored.delete(environmentId);
		} else {
			stored.set(environmentId, tunnelId);
		}
		if (stored.size) {
			this._storageService.store(pairsStorageKey, JSON.stringify(Object.fromEntries(stored)), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this._storageService.remove(pairsStorageKey, StorageScope.APPLICATION);
		}
	}

	private _readPairs(): Map<string, string> {
		const result = new Map<string, string>();
		try {
			const value: unknown = JSON.parse(this._storageService.get(pairsStorageKey, StorageScope.APPLICATION, '{}'));
			if (value && typeof value === 'object' && !Array.isArray(value)) {
				for (const [environmentId, tunnelId] of Object.entries(value)) {
					if (typeof tunnelId === 'string') {
						result.set(environmentId, tunnelId);
					}
				}
			}
		} catch {
			// Treated as no pairs.
		}
		return result;
	}
}
