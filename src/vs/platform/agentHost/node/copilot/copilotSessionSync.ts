/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession } from '@microsoft/copilot-sdk';
import { DeferredPromise, raceCancellationError, raceTimeout, Sequencer, timeout } from '../../../../base/common/async.js';
import { cancelOnDispose, type CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { match } from '../../../../base/common/glob.js';
import { parse, type ParseError } from '../../../../base/common/json.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { constObservable, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { isEqual, joinPath } from '../../../../base/common/resources.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { isObject, isStringArray } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { ConfigurationModelParser } from '../../../configuration/common/configurationModels.js';
import { FileOperationResult, toFileOperationResult, type IFileService } from '../../../files/common/files.js';
import { getGitHubRepositoryId } from '../../../github/common/githubUrls.js';
import type { ILogService } from '../../../log/common/log.js';
import type { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { AgentSession, type IAgentSessionSyncWorkspace } from '../../common/agent.js';
import type { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { CopilotCliConfigKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';
import type { ISessionDataService } from '../../common/sessionDataService.js';
import type { IAgentConfigurationService } from '../agentConfigurationService.js';
import { parseGitHubOwnerRepoFromUrl } from '../agentHostGitService.js';
import { isAgentHostTelemetryService } from '../agentHostTelemetryService.js';
import { getCopilotRuntimeWorkingDirectory, isCopilotSessionTelemetryEnabled } from './copilotSessionLauncher.js';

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

interface ICopilotSessionSyncSettings {
	readonly enabled?: boolean;
	readonly excludeRepositories?: readonly string[];
	readonly unavailable?: true;
	readonly workspaceless?: true;
}

const workspaceEnabledSetting = 'chat.sessionSync.enabled';
const workspaceExclusionsSetting = 'chat.sessionSync.excludeRepositories';

function isSettingsObject(value: unknown): value is Record<string, unknown> {
	return isObject(value);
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
		private readonly _fileService: IFileService,
		private readonly _telemetryService: ITelemetryService,
		private readonly _requireWorkspace: boolean,
	) { }

	async reserve(resource: URI, workspace?: IAgentSessionSyncWorkspace | null): Promise<boolean> {
		if (workspace === null || (this._requireWorkspace && !workspace) || !this._hasSharedIdentity(resource)) {
			return false;
		}
		const settings = workspace && workspace.kind !== 'workspaceless' ? await this._readWorkspaceSettings(workspace) : undefined;
		if (!this._isEnabled(settings)) {
			return false;
		}
		if (workspace) {
			const database = this._data.openDatabase(resource);
			try {
				const scope = workspace.kind === 'workspaceless' ? workspace : { kind: workspace.kind, uri: workspace.uri.toString() };
				await database.object.setMetadata(`${syncStateKey(resource)}.workspace`, JSON.stringify(scope));
			} finally {
				database.dispose();
			}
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

	start(resource: URI, sdk: SyncSession, wrapperLifetime: DisposableStore, isCurrentOwner: () => boolean, onDidChangeOwner: Event<unknown>, isEligibleRuntime: boolean, scratchDirectory?: URI): void {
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
		let repositories: readonly string[] | undefined;
		let stopped = false;
		let pending = true;
		let settings: IObservable<ICopilotSessionSyncSettings> | undefined;
		let settingsLoaded = false;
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
				if (!settingsLoaded) {
					try {
						settings = await this._watchWorkspaceSettings(resource, lifetime, lifetimeToken);
					} catch (error) {
						this._log.warn('[Copilot session sync] Could not watch owning workspace settings; withholding history export', error);
						settings = observableValue('copilotSessionSyncWorkspace', { unavailable: true });
					}
					if (settings && !lifetime.isDisposed) {
						lifetime.add(Event.fromObservableLight(settings)(onConsentChanged));
					}
					settingsLoaded = true;
				}
				pending = await this._start(resource, sdk, eligible, ids => { repositories = ids; }, activation, confirmation.token, settings, scratchDirectory) === undefined;
			});
		};
		const onConsentChanged = () => {
			const current = settings?.get();
			if (!stopped && (!isCurrentOwner() || (settingsLoaded && (!this._isEnabled(current) || (repositories !== undefined && !this._canExport(repositories, current)))))) {
				void stop().catch(error => this._log.error('[Copilot session sync] Failed to stop SDK history export', error));
			}
		};
		this._exports.set(sdk, { start, stop });
		lifetime.add(toDisposable(() => this._exports.delete(sdk)));
		lifetime.add(this._configuration.onDidRootConfigChange(onConsentChanged));
		if (isAgentHostTelemetryService(this._telemetryService)) {
			lifetime.add(this._telemetryService.onDidChangeTelemetryLevel(onConsentChanged));
		}
		lifetime.add(onDidChangeOwner(onConsentChanged));
		start();
	}

	async stop(sdk: SyncSession): Promise<void> {
		await this._exports.get(sdk)?.stop();
	}

	private async _start(resource: URI, sdk: SyncSession, isEligible: () => boolean, setRepositories: (ids: readonly string[]) => void, activation: ExportActivation, token: CancellationToken, settings: IObservable<ICopilotSessionSyncSettings> | undefined, scratchDirectory: URI | undefined): Promise<boolean | undefined> {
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
			const metadata = isEligible() && this._isEnabled(settings?.get()) ? await sdk.rpc.metadata.snapshot() : undefined;
			const runtimeRepository = !metadata?.isRemote ? metadata?.workspace?.repository : undefined;
			const directory = !metadata?.isRemote && metadata?.workingDirectory ? URI.file(metadata.workingDirectory) : undefined;
			const repositories = directory && await this._readRepositories(directory, runtimeRepository);
			const runtimeScratchPath = directory && scratchDirectory && await getCopilotRuntimeWorkingDirectory({ workingDirectory: scratchDirectory });
			if (repositories !== undefined) {
				setRepositories(repositories);
			}
			const firstRegistration = state === 'reserved';
			const canExport = () => {
				const current = settings?.get();
				if (current?.workspaceless) {
					// The chat may have moved into a workspace since it was reserved.
					return isEligible() && !!runtimeScratchPath && isEqual(directory, URI.file(runtimeScratchPath)) && repositories?.length === 0 && this._canExport(repositories, current);
				}
				return isEligible() && repositories !== undefined && this._canExport(repositories, current);
			};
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

	private _isEnabled(settings: ICopilotSessionSyncSettings | undefined): boolean {
		if (settings?.unavailable
			|| !isCopilotSessionTelemetryEnabled(this._configuration, this._telemetryService)
			|| this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalIndexEnabled) === false) {
			return false;
		}
		const global = this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SessionSyncEnabled);
		const policy = this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SessionSyncPolicy);
		switch (policy) {
			case 'disabled': return false;
			case 'enabled': return true;
			case 'unmanaged': return (settings?.enabled ?? global) === true;
			default: return (settings === undefined || settings.workspaceless === true) && global === true;
		}
	}

	private _canExport(repositories: readonly string[], settings: ICopilotSessionSyncSettings | undefined): boolean {
		const excludes = settings?.excludeRepositories ?? this._configuration.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SessionSyncExcludeRepositories) ?? [];
		return this._isEnabled(settings) && (repositories.length > 0 || (settings !== undefined && excludes.length === 0))
			&& !repositories.some(repo => excludes.some(pattern => pattern.toLowerCase() === repo.toLowerCase() || match(pattern, repo, { ignoreCase: true })));
	}

	/** An empty list means Git confirmed there are no GitHub repositories; `undefined` means the exclusions could not be checked. */
	private async _readRepositories(directory: URI, runtimeRepository: string | undefined): Promise<readonly string[] | undefined> {
		const repository = runtimeRepository ? getGitHubRepositoryId(runtimeRepository) : undefined;
		if (runtimeRepository && !repository) {
			this._log.warn('[Copilot session sync] Could not identify the runtime repository');
			return undefined;
		}
		const root = await this._git.getRepositoryRoot(directory, { fresh: true });
		const remotes = root ? await this._git.getFetchRemoteUrls(root) : this._git.hasGitRoot(directory).get() === false ? [] : undefined;
		if (remotes === undefined) {
			this._log.warn('[Copilot session sync] Could not check Git remotes for repository exclusions');
			return undefined;
		}
		const repositories = new Set(repository ? [repository] : []);
		for (const remote of remotes) {
			const parsed = parseGitHubOwnerRepoFromUrl(remote.replace(/\/$/, ''));
			if (parsed) {
				repositories.add(`${parsed.owner}/${parsed.repo}`);
			} else if (/(?:^|[\/@])(?:ssh\.|www\.)?github\.com(?=[:/]|$)/i.test(remote)) {
				this._log.warn('[Copilot session sync] Could not identify a GitHub remote for repository exclusions');
				return undefined;
			}
		}
		return [...repositories];
	}

	private async _watchWorkspaceSettings(resource: URI, lifetime: DisposableStore, token: CancellationToken): Promise<IObservable<ICopilotSessionSyncSettings> | undefined> {
		const database = await this._data.tryOpenDatabase(resource);
		let stored: string | undefined;
		try {
			stored = await database?.object.getMetadata(`${syncStateKey(resource)}.workspace`);
		} finally {
			database?.dispose();
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (stored === undefined) {
			return this._requireWorkspace ? constObservable({ unavailable: true }) : undefined;
		}
		const workspace = this._parseWorkspace(stored);
		if (!workspace) {
			this._log.warn('[Copilot session sync] Invalid owning workspace; withholding history export');
			return observableValue('copilotSessionSyncWorkspace', { unavailable: true });
		}
		if (workspace.kind === 'workspaceless') {
			return constObservable({ workspaceless: true });
		}
		const target = this._settingsResource(workspace);
		const settings = observableValue<ICopilotSessionSyncSettings>('copilotSessionSyncWorkspace', { unavailable: true });
		const watcher = lifetime.add(this._fileService.createWatcher(target, { recursive: false, excludes: [] }));
		let revision = 0;
		const refresh = async () => {
			const current = ++revision;
			const value = await this._readWorkspaceSettings(workspace, token);
			if (current === revision && !token.isCancellationRequested) {
				settings.set(value, undefined);
			}
		};
		let latest = refresh();
		lifetime.add(watcher.onDidChange(change => {
			if (change.contains(target)) {
				latest = refresh();
			}
		}));
		let read: Promise<void>;
		do {
			read = latest;
			await read;
		} while (read !== latest);
		return settings;
	}

	private _parseWorkspace(stored: string): IAgentSessionSyncWorkspace | undefined {
		const raw: unknown = parse(stored);
		if (!isSettingsObject(raw)) {
			return undefined;
		}
		if (raw.kind === 'workspaceless') {
			return { kind: 'workspaceless' };
		}
		if ((raw.kind !== 'folder' && raw.kind !== 'workspace') || typeof raw.uri !== 'string') {
			return undefined;
		}
		const uri = URI.parse(raw.uri);
		return uri.scheme === Schemas.file ? { kind: raw.kind, uri } : undefined;
	}

	private _settingsResource(workspace: Extract<IAgentSessionSyncWorkspace, { uri: URI }>): URI {
		return workspace.kind === 'folder' ? joinPath(workspace.uri, '.vscode', 'settings.json') : workspace.uri;
	}

	private async _readWorkspaceSettings(workspace: Extract<IAgentSessionSyncWorkspace, { uri: URI }>, token?: CancellationToken): Promise<ICopilotSessionSyncSettings> {
		try {
			if (workspace.uri.scheme !== Schemas.file) {
				throw new Error('Unsupported settings resource');
			}
			const content = await this._fileService.readFile(this._settingsResource(workspace), { atomic: true, limits: { size: 1024 * 1024 } }, token);
			const errors: ParseError[] = [];
			const raw: unknown = parse(content.value.toString(), errors, { allowTrailingComma: true, allowEmptyContent: workspace.kind === 'folder' });
			if (errors.length || (raw !== undefined && !isSettingsObject(raw))) {
				throw new Error('Invalid settings file');
			}
			const values = workspace.kind === 'workspace' ? raw?.settings : raw;
			if (values !== undefined && !isSettingsObject(values)) {
				throw new Error('Invalid workspace settings');
			}
			const parser = new ConfigurationModelParser('session sync workspace settings', this._log);
			parser.parseRaw(values ?? {});
			const enabled = parser.configurationModel.getValue(workspaceEnabledSetting);
			const excludeRepositories = parser.configurationModel.getValue(workspaceExclusionsSetting);
			if ((enabled !== undefined && typeof enabled !== 'boolean') || (excludeRepositories !== undefined && !isStringArray(excludeRepositories))) {
				throw new Error('Invalid session sync setting in workspace');
			}
			return { enabled, excludeRepositories };
		} catch (error) {
			if (workspace.kind === 'folder' && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
				return {};
			}
			if (!isCancellationError(error)) {
				this._log.warn('[Copilot session sync] Could not read owning workspace settings; withholding history export');
			}
			return { unavailable: true };
		}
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
