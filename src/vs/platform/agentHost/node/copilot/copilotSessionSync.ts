/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession } from '@microsoft/copilot-sdk';
import { DeferredPromise, raceCancellationError, raceTimeout, Sequencer, timeout } from '../../../../base/common/async.js';
import { cancelOnDispose, type CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { Event } from '../../../../base/common/event.js';
import { match } from '../../../../base/common/glob.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { getGitHubRepositoryId } from '../../../github/common/githubUrls.js';
import type { ILogService } from '../../../log/common/log.js';
import { AgentSession } from '../../common/agent.js';
import type { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { CopilotCliConfigKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';
import type { ISessionDataService } from '../../common/sessionDataService.js';
import type { IAgentConfigurationService } from '../agentConfigurationService.js';

// Forks can copy metadata, but they must not inherit the source session's export gate.
function syncStateKey(resource: URI): string {
	return `copilot.historySync.${AgentSession.id(resource)}`;
}

const registrationTimeoutMs = 10_000;
const registrationPollIntervalMs = 250;
// Persist the attempt before calling the SDK: a restart must not mirror an unverified registration.
type SyncState = 'reserved' | 'registering' | 'verified' | 'mirror-only' | 'blocked';
type SyncSession = Pick<CopilotSession, 'sessionId' | 'rpc'>;
type Registration = 'verified' | 'mismatch' | 'pending';
interface ExportActivation {
	mayBeActive: boolean;
	disable(): Promise<void>;
}

/** Coordinates SDK export and the VS Code environment mirror without starting a second host. */
export class CopilotSessionSync {
	private readonly _waiters = new Map<string, Set<DeferredPromise<boolean>>>();
	private readonly _exports = new WeakMap<SyncSession, { start(): void; stop(): Promise<void> }>();

	constructor(
		private readonly _configuration: IAgentConfigurationService,
		private readonly _data: ISessionDataService,
		private readonly _git: IAgentHostGitService,
		private readonly _log: ILogService,
	) { }

	async reserve(resource: URI): Promise<boolean> {
		if (!this._isEnabled() || !this._hasSharedIdentity(resource)) {
			return false;
		}
		await this._writeState(resource, 'reserved');
		return true;
	}

	async prepareForPublication(resource: URI, token: CancellationToken): Promise<void> {
		if (!this._hasSharedIdentity(resource)) {
			return;
		}
		const key = resource.toString();
		const waiter = new DeferredPromise<boolean>();
		let waiters = this._waiters.get(key);
		if (!waiters) {
			waiters = new Set();
			this._waiters.set(key, waiters);
		}
		waiters.add(waiter);
		try {
			const state = await this._readState(resource);
			const ready = state === 'reserved' || state === 'registering'
				? await raceCancellationError(waiter.p, token)
				: state !== 'blocked';
			if (!ready) {
				throw new Error('Copilot history registration did not confirm the environment session ID');
			}
		} finally {
			waiters.delete(waiter);
			if (waiters.size === 0) {
				this._waiters.delete(key);
			}
		}
	}

	start(resource: URI, sdk: SyncSession, wrapperLifetime: DisposableStore, isCurrentOwner: () => boolean, onDidChangeOwner: Event<unknown>, isEligibleRuntime: boolean): void {
		if (!this._hasSharedIdentity(resource) || sdk.sessionId !== AgentSession.id(resource)) {
			return;
		}
		const existing = this._exports.get(sdk);
		if (existing) {
			existing.start();
			return;
		}
		const lifetime = wrapperLifetime.add(new DisposableStore());
		const lifetimeToken = cancelOnDispose(lifetime);
		const confirmation = new CancellationTokenSource(lifetimeToken);
		lifetime.add(toDisposable(() => confirmation.dispose(true)));
		let repositories: readonly string[] = [];
		let stopped = false;
		let pending = true;
		const eligible = () => !stopped && !lifetime.isDisposed && isCurrentOwner() && isEligibleRuntime;
		const queue = new Sequencer();
		const activation: ExportActivation = {
			mayBeActive: false,
			async disable() {
				if (activation.mayBeActive) {
					await sdk.rpc.remote.disable();
					activation.mayBeActive = false;
				}
			},
		};
		const stop = () => {
			stopped = true;
			confirmation.cancel();
			return queue.queue(async () => {
				await activation.disable();
				if (lifetimeToken.isCancellationRequested) {
					return;
				}
				try {
					if (await this._readState(resource) === 'registering') {
						const registration = await raceTimeout(raceCancellationError(this._readRegistration(sdk), lifetimeToken), registrationTimeoutMs);
						if (lifetimeToken.isCancellationRequested) {
							return;
						}
						const ready = await this._recordRegistration(resource, registration);
						if (ready !== undefined) {
							this._finishPublicationWait(resource, ready);
						}
					}
				} catch (error) {
					if (!isCancellationError(error)) {
						this._log.warn('[Copilot session sync] Could not reconcile the prior history registration after stopping export', error);
					}
				}
			});
		};
		const start = () => {
			if (!pending || confirmation.token.isCancellationRequested) {
				return;
			}
			pending = false;
			void queue.queue(async () => {
				pending = await this._start(resource, sdk, eligible, ids => { repositories = ids; }, activation, confirmation.token) === undefined;
			});
		};
		const onConsentChanged = () => {
			if (!stopped && (!isCurrentOwner() || !this._isEnabled() || (repositories.length > 0 && !this._canExport(repositories)))) {
				void stop().catch(error => this._log.error('[Copilot session sync] Failed to stop SDK history export', error));
			}
		};
		this._exports.set(sdk, { start, stop });
		lifetime.add(toDisposable(() => this._exports.delete(sdk)));
		lifetime.add(this._configuration.onDidRootConfigChange(onConsentChanged));
		lifetime.add(onDidChangeOwner(onConsentChanged));
		start();
	}

	async stop(sdk: SyncSession): Promise<void> {
		await this._exports.get(sdk)?.stop();
	}

	private async _start(resource: URI, sdk: SyncSession, isEligible: () => boolean, setRepositories: (ids: readonly string[]) => void, activation: ExportActivation, token: CancellationToken): Promise<boolean | undefined> {
		let state: SyncState | undefined;
		let ready: boolean | undefined;
		try {
			state = await this._readState(resource);
			if (!state || state === 'mirror-only') {
				return ready = true;
			}
			if (state === 'blocked') {
				return ready = false;
			}
			if (state === 'registering') {
				// A lost response is not a refusal. Recover the ID before considering any reattachment.
				ready = await this._confirm(resource, sdk, activation, token);
				if (ready !== true || activation.mayBeActive) {
					return ready;
				}
				state = 'verified';
			}
			const metadata = isEligible() && this._isEnabled() ? await sdk.rpc.metadata.snapshot() : undefined;
			const runtimeRepository = !metadata?.isRemote ? metadata?.workspace?.repository : undefined;
			const repository = runtimeRepository ? getGitHubRepositoryId(runtimeRepository) : undefined;
			const remotes = !metadata?.isRemote && metadata?.workingDirectory ? await this._git.getFetchRemoteUrls(URI.file(metadata.workingDirectory)) : undefined;
			const repositories = runtimeRepository && !repository ? [] : [...new Set([repository, ...(remotes?.map(getGitHubRepositoryId) ?? [])].filter(id => id !== undefined))];
			setRepositories(repositories);
			const firstRegistration = state === 'reserved';
			const canExport = () => isEligible() && this._canExport(repositories);
			if (!canExport()) {
				if (firstRegistration) {
					await this._writeState(resource, 'mirror-only');
				}
				return ready = true;
			}
			if (!firstRegistration && await this._readRegistration(sdk) !== 'verified') {
				this._log.warn('[Copilot session sync] Not restarting export without the existing shared session UUID');
				return ready = true;
			}
			await this._writeState(resource, 'registering');
			if (!canExport()) {
				await this._writeState(resource, firstRegistration ? 'mirror-only' : 'verified');
				return ready = true;
			}
			state = 'registering';
			activation.mayBeActive = true;
			let result: Awaited<ReturnType<SyncSession['rpc']['remote']['enable']>>;
			try {
				result = await sdk.rpc.remote.enable({ mode: 'export' });
			} catch (error) {
				this._log.warn('[Copilot session sync] SDK history export outcome is unknown; checking for registration', error);
				return ready = await this._confirm(resource, sdk, activation, token);
			}
			if (result.started === false && !result.remoteSteerable) {
				this._log.warn('[Copilot session sync] SDK declined read-only history export');
				activation.mayBeActive = false;
				await this._writeState(resource, firstRegistration ? 'mirror-only' : 'verified');
				return ready = true;
			}
			if (result.remoteSteerable) {
				await activation.disable();
				throw new Error('SDK did not confirm read-only history export');
			}
			return ready = await this._confirm(resource, sdk, activation, token);
		} catch (error) {
			if (!isCancellationError(error)) {
				this._log.warn('[Copilot session sync] Could not verify SDK history registration', error);
			}
			if (state === 'reserved') {
				try {
					await this._writeState(resource, 'mirror-only');
					return ready = true;
				} catch (writeError) {
					this._log.error('[Copilot session sync] Failed to record that history registration was not attempted', writeError);
				}
			}
		} finally {
			if (ready !== undefined) {
				this._finishPublicationWait(resource, ready);
			}
		}
		return ready;
	}

	private async _readRegistration(sdk: SyncSession): Promise<Registration> {
		const { workspace } = await sdk.rpc.workspaces.getWorkspace();
		if (workspace?.mc_session_id && workspace.mc_session_id !== sdk.sessionId) {
			return 'mismatch';
		}
		return workspace?.mc_session_id && workspace.mc_task_id ? 'verified' : 'pending';
	}

	private async _confirm(resource: URI, sdk: SyncSession, activation: ExportActivation, token: CancellationToken): Promise<boolean | undefined> {
		const clock = StopWatch.create();
		while (!token.isCancellationRequested && clock.elapsed() < registrationTimeoutMs) {
			const registration = await raceTimeout(raceCancellationError(this._readRegistration(sdk), token), registrationTimeoutMs - clock.elapsed());
			if (token.isCancellationRequested) {
				return undefined;
			}
			const ready = await this._recordRegistration(resource, registration);
			if (ready === false) {
				try {
					await activation.disable();
				} catch (error) {
					this._log.error('[Copilot session sync] Failed to stop SDK history export after an ID mismatch', error);
				}
			}
			if (ready !== undefined) {
				return ready;
			}
			await timeout(registrationPollIntervalMs, token);
		}
		if (!token.isCancellationRequested) {
			this._log.warn('[Copilot session sync] History registration is still unconfirmed; deferring environment publication');
		}
		return undefined;
	}

	private async _recordRegistration(resource: URI, registration: Registration | undefined): Promise<boolean | undefined> {
		if (registration === 'verified') {
			await this._writeState(resource, 'verified');
			return true;
		}
		if (registration === 'mismatch') {
			this._log.warn('[Copilot session sync] SDK history export did not claim the shared session UUID');
			await this._writeState(resource, 'blocked');
			return false;
		}
		// Stopping export does not prove that the server never created a record.
		return undefined;
	}

	private _finishPublicationWait(resource: URI, ready: boolean): void {
		for (const waiter of this._waiters.get(resource.toString()) ?? []) {
			void waiter.complete(ready);
		}
	}

	private _hasSharedIdentity(resource: URI): boolean {
		return resource.scheme === 'ahp-session' && AgentSession.isCanonical(resource) && isUUID(AgentSession.id(resource));
	}

	private _isEnabled(): boolean {
		return this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SessionSyncEnabled) === true
			&& this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalIndexEnabled) !== false;
	}

	private _canExport(repositories: readonly string[]): boolean {
		const excludes = this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SessionSyncExcludeRepositories) ?? [];
		return this._isEnabled() && repositories.length > 0
			&& !repositories.some(repo => excludes.some(pattern => pattern.toLowerCase() === repo.toLowerCase() || match(pattern, repo, { ignoreCase: true })));
	}

	private async _readState(resource: URI): Promise<SyncState | undefined> {
		const database = await this._data.tryOpenDatabase(resource);
		try {
			const value = await database?.object.getMetadata(syncStateKey(resource));
			switch (value) {
				case undefined:
				case 'reserved':
				case 'registering':
				case 'verified':
				case 'mirror-only':
				case 'blocked':
					return value;
				default:
					throw new Error('Invalid Copilot history registration state');
			}
		} finally {
			database?.dispose();
		}
	}

	private async _writeState(resource: URI, state: SyncState): Promise<void> {
		const database = this._data.openDatabase(resource);
		try {
			await database.object.setMetadata(syncStateKey(resource), state);
		} finally {
			database.dispose();
		}
	}
}
