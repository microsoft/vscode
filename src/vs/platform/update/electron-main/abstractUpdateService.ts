/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'os';
import { CancelablePromise, IntervalTimer, Throttler, timeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { getWindowsReleaseSync } from '../../../base/node/windowsVersion.js';
import { IMeteredConnectionService } from '../../meteredConnection/common/meteredConnection.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService, LifecycleMainPhase } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { IRequestService } from '../../request/common/request.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AvailableForDownload, DisablementReason, IQuitAndInstallOptions, IUpdate, IUpdateService, State, StateType, UpdateType } from '../common/update.js';

const LAST_KNOWN_VERSION_STORAGE_KEY = 'abstractUpdateService/lastKnownVersion';

export interface IUpdateURLOptions {
	readonly background?: boolean;
	readonly internalOrg?: string;
}

export function createUpdateURL(baseUpdateUrl: string, platform: string, quality: string, commit: string, options?: IUpdateURLOptions): string {
	const url = new URL(`${baseUpdateUrl}/api/update/${platform}/${quality}/${commit}`);

	if (options?.background) {
		url.searchParams.set('bg', 'true');
	}

	url.searchParams.set('u', options?.internalOrg ?? 'none');

	return url.toString();
}

/**
 * Builds common headers for update requests, including those issued
 * via Electron's auto-updater (e.g. setFeedURL({ url, headers })) and
 * manual HTTP requests that bypass the auto-updater. The headers include
 * OS version information which the update server uses for EOL detection.
 *
 * On macOS, the User-Agent includes the Darwin kernel version.
 * On Windows, the User-Agent includes accurate Windows version from the registry.
 */
export function getUpdateRequestHeaders(productVersion: string): Record<string, string> | undefined {
	if (isMacintosh) {
		const darwinVersion = os.release();
		return {
			'User-Agent': `Code/${productVersion} Darwin/${darwinVersion}`
		};
	}

	if (isWindows) {
		const match = getWindowsReleaseSync().match(/^(\d+\.\d+)/);
		if (match) {
			return {
				'User-Agent': `Code/${productVersion} Electron/${process.versions.electron} Windows NT ${match[1]}`
			};
		}
	}

	return undefined;
}

export type UpdateErrorCategory =
	| 'earlyStagingTimeout'
	| 'earlyStagingPreparationError'
	| 'codeSignature'
	| 'shipItLaunch'
	| 'network'
	| 'filesystem'
	| 'updater';

export type UpdateErrorEvent = {
	messageHash: string;
	state?: string;
	earlyStaging?: boolean;
	downloadId?: string;
	errorCategory?: UpdateErrorCategory;
	errorDomain?: string;
	errorCode?: number;
	durationMs?: number;
	isOverwrite?: boolean;
};

export type UpdateErrorClassification = {
	owner: 'joaomoreno';
	messageHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The hash of the error message.' };
	state?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The update service state when the error occurred.' };
	earlyStaging?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether macOS early update staging was enabled for the active update attempt.' };
	downloadId?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Random, per-download correlation ID matching update:downloadStarted for a macOS download error.' };
	errorCategory?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted updater error category classifying macOS update failures.' };
	errorDomain?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted native macOS or Squirrel error domain, or other when unrecognized.' };
	errorCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Numeric native error code paired with errorDomain.' };
	durationMs?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Monotonic milliseconds elapsed since update:downloadStarted when the error occurred.' };
	isOverwrite?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the failed download was overwriting a previously ready update.' };
	comment: 'This is used to know how often VS Code updates have failed.';
};

/**
 * States representing in-flight or pending update work that takes time to tear down when updates
 * are disabled at runtime. Used to decide whether to surface a transient `Cancelling` state.
 */
function isCancellableState(type: StateType): boolean {
	switch (type) {
		case StateType.CheckingForUpdates:
		case StateType.AvailableForDownload:
		case StateType.Downloading:
		case StateType.Downloaded:
		case StateType.Updating:
		case StateType.Ready:
		case StateType.Overwriting:
			return true;
		default:
			return false;
	}
}

interface IInternalUpdateState {
	readonly state: State;
	readonly deferred: boolean;
}

export abstract class AbstractUpdateService extends Disposable implements IUpdateService {

	declare readonly _serviceBrand: undefined;

	protected quality: string | undefined;

	private _state: IInternalUpdateState = { state: State.Uninitialized, deferred: false };
	protected _overwrite: boolean = false;
	private _hasCheckedForOverwriteOnQuit: boolean = false;
	private readonly overwriteUpdatesCheckInterval = this._register(new IntervalTimer());
	private _internalOrg: string | undefined = undefined;

	/** Disabled for a non-reversible reason (e.g. not built, missing config); ignores `update.mode` changes. */
	private _disabledPermanently: boolean = false;
	/** Whether one-time platform init (e.g. background update GC, pending update resume) has run. */
	private _postInitialized: boolean = false;
	/** Cancels the pending scheduled update check, if any. */
	private readonly scheduler = this._register(new MutableDisposable<IDisposable>());
	/** Serializes reconfiguration so overlapping `update.mode` changes settle on the latest value. */
	private readonly reconfigureThrottler = this._register(new Throttler());

	private readonly _onStateChange = this._register(new Emitter<State>());
	readonly onStateChange: Event<State> = this._onStateChange.event;

	get state(): State {
		return this._state.state;
	}

	protected get updatesDisabledByEnvironment(): boolean {
		return this.environmentMainService.disableUpdates;
	}

	protected get supportsUpdateOverwrite(): boolean {
		return this._supportsUpdateOverwrite;
	}

	protected setState(state: State, options?: { deferred?: boolean }): void {
		if (state.type === StateType.Updating) {
			this.logService.trace('update#setState', state.type);
		} else {
			this.logService.info('update#setState', state.type);
		}
		this._state = { state, deferred: options?.deferred ?? false };
		this._onStateChange.fire(state);

		// Clear transient one-time properties from Idle state after delivering the event.
		// This prevents new windows from seeing stale error/notAvailable messages.
		if (state.type === StateType.Idle && (state.error || state.notAvailable)) {
			this._state = { state: State.Idle(state.updateType), deferred: false };
		}

		// Schedule 5-minute checks when in Ready state and overwrite is supported
		if (state.type === StateType.Ready && this.supportsUpdateOverwrite) {
			this.overwriteUpdatesCheckInterval.cancelAndSet(() => this.checkForOverwriteUpdates(), 5 * 60 * 1000);
		} else {
			this.overwriteUpdatesCheckInterval.cancel();
		}
	}

	private setDeferred(deferred: boolean): void {
		if (this._state.deferred !== deferred) {
			this._state = { ...this._state, deferred };
		}
	}

	constructor(
		@ILifecycleMainService protected readonly lifecycleMainService: ILifecycleMainService,
		@IConfigurationService protected configurationService: IConfigurationService,
		@IEnvironmentMainService protected environmentMainService: IEnvironmentMainService,
		@IRequestService protected requestService: IRequestService,
		@ILogService protected logService: ILogService,
		@IProductService protected readonly productService: IProductService,
		@ITelemetryService protected readonly telemetryService: ITelemetryService,
		@IApplicationStorageMainService protected readonly applicationStorageMainService: IApplicationStorageMainService,
		@IMeteredConnectionService protected readonly meteredConnectionService: IMeteredConnectionService,
		private readonly _supportsUpdateOverwrite: boolean,
	) {
		super();

		lifecycleMainService.when(LifecycleMainPhase.AfterWindowOpen)
			.finally(() => this.initialize());

		this._register(this.meteredConnectionService.onDidChangeIsConnectionMetered(isMetered => {
			if (!isMetered) {
				this.resumeAutomaticUpdates();
			}
		}));
	}

	/**
	 * This must be called before any other call. This is a performance
	 * optimization, to avoid using extra CPU cycles before first window open.
	 * https://github.com/microsoft/vscode/issues/89784
	 */
	protected async initialize(): Promise<void> {
		if (!this.environmentMainService.isBuilt) {
			this.setDisabledPermanently(DisablementReason.NotBuilt);
			return; // updates are never enabled when running out of sources
		}

		await this.trackVersionChange();

		if (this.updatesDisabledByEnvironment) {
			this.setDisabledPermanently(DisablementReason.DisabledByEnvironment);
			this.logService.info('update#ctor - updates are disabled by the environment');
			return;
		}

		if (!this.productService.updateUrl || !this.productService.commit) {
			this.setDisabledPermanently(DisablementReason.MissingConfiguration);
			this.logService.info('update#ctor - updates are disabled as there is no update URL');
			return;
		}

		await this.meteredConnectionService.whenConnectionStateInitialized;

		// React to runtime `update.mode`/policy changes so switching to/from `none` applies without a restart.
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('update.mode')) {
				this.reconfigure().catch(err => this.logService.error('update#reconfigure - failed to apply update mode change', err));
			}
		}));

		// Apply the currently configured update mode.
		await this.reconfigure();
	}

	/**
	 * Evaluates the current `update.mode` setting (and its policy) and brings the service into the matching state.
	 * Runs on startup and on every change, enabling or disabling updates without a restart.
	 */
	private reconfigure(): Promise<void> {
		return this.reconfigureThrottler.queue(() => this.doReconfigure());
	}

	private async doReconfigure(): Promise<void> {
		if (this._disabledPermanently) {
			return;
		}

		const updateMode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');
		const updateModeInspection = this.configurationService.inspect<'none' | 'manual' | 'start' | 'default'>('update.mode');
		const policyDisablesUpdates = updateModeInspection.policyValue !== undefined && !this.getProductQuality(updateModeInspection.policyValue);
		const quality = this.getProductQuality(updateMode);

		if (!quality) {
			const reason = policyDisablesUpdates ? DisablementReason.Policy : DisablementReason.ManuallyDisabled;

			// Skip if already disabled for this reason, so a repeated write or policy refresh is a no-op.
			if (this.state.type === StateType.Disabled && this.state.reason === reason) {
				return;
			}

			await this.disable(reason);
			return;
		}

		if (!this.buildUpdateFeedUrl(quality, this.productService.commit!)) {
			this.setDisabledPermanently(DisablementReason.InvalidConfiguration);
			this.logService.info('update#ctor - updates are disabled as the update URL is badly formed');
			return;
		}

		this.quality = quality;

		// Move to Idle so one-time platform init (which may resume a pending update) can act; it requires Idle.
		if (this.state.type === StateType.Disabled || this.state.type === StateType.Uninitialized) {
			this.setState(State.Idle(this.getUpdateType()));
		}

		// One-time platform init, gated behind updates being enabled so a pending update is never resumed under `none`.
		if (!this._postInitialized) {
			await this.postInitialize();
			this._postInitialized = true;
		}

		this.scheduleAccordingToMode(updateMode);
	}

	/**
	 * Disables updates for a reversible reason (user preference or policy), cancelling the scheduled check loop
	 * and any in-flight or pending update before moving to Disabled.
	 */
	private async disable(reason: DisablementReason): Promise<void> {
		this.scheduler.clear();

		// Show a transient Cancelling state only when there is in-flight or pending work to tear down.
		if (isCancellableState(this.state.type)) {
			this.setState(State.Cancelling);
		}

		try {
			await this.cancelUpdate();
		} catch (err) {
			this.logService.warn('update#disable - failed to cancel pending update', err);
		}

		this.quality = undefined;

		if (reason === DisablementReason.Policy) {
			this.logService.info('update#disable - updates are disabled by policy');
		} else {
			this.logService.info('update#disable - updates are disabled by user preference');
		}

		this.setState(State.Disabled(reason));
	}

	/** Disables updates for a non-reversible reason; subsequent `update.mode` changes are ignored. */
	private setDisabledPermanently(reason: DisablementReason): void {
		this._disabledPermanently = true;
		this.scheduler.clear();
		this.setState(State.Disabled(reason));
	}

	private get waitingForElevation(): boolean {
		return this.state.type === StateType.AvailableForDownload && !!this.state.requiresElevation;
	}

	private scheduleAccordingToMode(updateMode: 'none' | 'manual' | 'start' | 'default'): void {
		this.scheduler.clear();

		if (updateMode === 'manual') {
			this.logService.info('update#ctor - manual checks only; automatic updates are disabled by user preference');
			return;
		}

		if (this._state.deferred && !this.meteredConnectionService.isConnectionMetered) {
			this.resumeAutomaticUpdates();
			return;
		}

		if (this.state.type !== StateType.Idle && !this.waitingForElevation) {
			return;
		}
		this.setDeferred(false);

		if (updateMode === 'start') {
			this.logService.info('update#ctor - startup checks only; automatic updates are disabled by user preference');

			// Check for updates only once after 30 seconds
			this.scheduleCheckForUpdates(30 * 1000, false);
		} else {
			// Start checking for updates after 30 seconds
			this.scheduleCheckForUpdates(30 * 1000, true);
		}
	}

	private resumeAutomaticUpdates(): void {
		if (this._disabledPermanently || !this._postInitialized || !this.quality) {
			return;
		}

		const updateMode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');
		if (updateMode === 'none' || updateMode === 'manual') {
			return;
		}

		if (this.state.type === StateType.AvailableForDownload) {
			if (this._state.deferred) {
				if (this.waitingForElevation) {
					void this.checkForUpdates(false);
				} else {
					this.resumeDeferredDownload();
				}
			}
			return;
		}

		if (this.state.type === StateType.Ready) {
			if (this._state.deferred) {
				void this.checkForOverwriteUpdates();
			}
			return;
		}

		if (this.state.type !== StateType.Idle) {
			return;
		}

		if (updateMode === 'start' && !this._state.deferred) {
			return;
		}
		this.setDeferred(false);
		this.scheduleCheckForUpdates(0, updateMode === 'default');
	}

	private async trackVersionChange(): Promise<void> {
		await this.applicationStorageMainService.whenReady;

		interface ILastKnownVersion {
			readonly version: string;
			readonly commit: string | undefined;
			readonly timestamp: number;
		}

		let from: ILastKnownVersion | undefined;
		const raw = this.applicationStorageMainService.get(LAST_KNOWN_VERSION_STORAGE_KEY, StorageScope.APPLICATION);
		if (typeof raw === 'string') {
			try {
				from = JSON.parse(raw);
			} catch (error) {
				// ignore
			}
		}

		const to: ILastKnownVersion = {
			version: this.productService.version,
			commit: this.productService.commit,
			timestamp: Date.now(),
		};

		if (from?.commit === to.commit) {
			return;
		}

		this.applicationStorageMainService.store(LAST_KNOWN_VERSION_STORAGE_KEY, JSON.stringify(to), StorageScope.APPLICATION, StorageTarget.MACHINE);

		if (!from) {
			return;
		}

		type VersionChangeEvent = {
			fromVersion: string | undefined;
			fromCommit: string | undefined;
			fromVersionTime: number | undefined;
			toVersion: string;
			toCommit: string | undefined;
			timeToUpdateMs: number | undefined;
			updateMode: string | undefined;
		};

		type VersionChangeClassification = {
			owner: 'dmitriv';
			comment: 'Fired when VS Code detects a version change on startup.';
			fromVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The previous version of VS Code.' };
			fromCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The commit hash of the previous version.' };
			fromVersionTime: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Timestamp when the previous version was first detected.' };
			toVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The current version of VS Code.' };
			toCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The commit hash of the current version.' };
			timeToUpdateMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Milliseconds between the previous version install and this version install.' };
			updateMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The update mode configured by the user.' };
		};

		this.telemetryService.publicLog2<VersionChangeEvent, VersionChangeClassification>('update:versionChanged', {
			fromVersion: from.version,
			fromCommit: from.commit,
			fromVersionTime: from.timestamp,
			toVersion: to.version,
			toCommit: to.commit,
			timeToUpdateMs: to.timestamp - from.timestamp,
			updateMode: this.configurationService.getValue<string>('update.mode'),
		});
	}

	private getProductQuality(updateMode: string): string | undefined {
		return updateMode === 'none' ? undefined : this.productService.quality;
	}

	private scheduleCheckForUpdates(delay = 60 * 60 * 1000, repeat = true): void {
		const promise: CancelablePromise<void> = timeout(delay);
		const scheduled = toDisposable(() => promise.cancel());
		this.scheduler.value = scheduled;

		promise
			.then(() => this.checkForUpdates(false))
			.then(() => {
				if (repeat && this.scheduler.value === scheduled) {
					// Check again after 1 hour
					this.scheduleCheckForUpdates(60 * 60 * 1000, true);
				}
			})
			.catch(err => {
				if (!isCancellationError(err)) {
					this.logService.error(err);
				}
			});
	}

	async checkForUpdates(explicit: boolean): Promise<void> {
		this.logService.trace('update#checkForUpdates, state = ', this.state.type);

		if (this.state.type !== StateType.Idle && (explicit || !this.waitingForElevation)) {
			return;
		}

		if (!explicit && this.meteredConnectionService.isConnectionMetered) {
			this.setDeferred(true);
			this.logService.info('update#checkForUpdates - skipping automatic check because connection is metered');
			return;
		}

		this.setDeferred(false);
		return this.doCheckForUpdates(explicit);
	}

	async downloadUpdate(explicit: boolean): Promise<void> {
		this.logService.trace('update#downloadUpdate, state = ', this.state.type);

		if (this.state.type !== StateType.AvailableForDownload) {
			return;
		}

		if (!explicit && this.state.requiresElevation) {
			this.logService.info('update#downloadUpdate - skipping automatic download because installing requires administrator privileges');
			return;
		}

		if (!explicit && this.meteredConnectionService.isConnectionMetered) {
			this.setDeferred(true);
			this.logService.info('update#downloadUpdate - skipping download because connection is metered');
			return;
		}

		this.setDeferred(false);
		await this.doDownloadUpdate(this.state);
	}

	protected async doDownloadUpdate(state: AvailableForDownload): Promise<void> {
		// noop
	}

	protected resumeDeferredDownload(): void {
		void this.downloadUpdate(false);
	}

	protected deferAutomaticDownload(update: IUpdate, explicit: boolean): boolean {
		if (explicit || !this.meteredConnectionService.isConnectionMetered) {
			return false;
		}

		this.logService.info('update#deferAutomaticDownload - deferring download because connection is metered');
		this.setState(State.AvailableForDownload(update), { deferred: true });
		return true;
	}

	async applyUpdate(): Promise<void> {
		this.logService.trace('update#applyUpdate, state = ', this.state.type);

		if (this.state.type !== StateType.Downloaded) {
			return;
		}

		await this.doApplyUpdate();
	}

	protected async doApplyUpdate(): Promise<void> {
		// noop
	}

	async quitAndInstall(options?: IQuitAndInstallOptions): Promise<void> {
		this.logService.trace('update#quitAndInstall, state = ', this.state.type);

		if (this.state.type !== StateType.Ready) {
			return undefined;
		}

		if (this.supportsUpdateOverwrite && !this._hasCheckedForOverwriteOnQuit) {
			this._hasCheckedForOverwriteOnQuit = true;
			const ready = this.state;
			const didOverwrite = await this.checkForOverwriteUpdates(!options?.unattended);

			if (didOverwrite) {
				this.logService.info('update#quitAndInstall(): overwrite update detected, postponing quitAndInstall');
				return;
			}
			if (this.state !== ready) {
				return;
			}
		}

		if (options?.token?.isCancellationRequested) {
			this.logService.info('update#quitAndInstall(): cancelled before shutting down');
			return;
		}

		// Remember the Ready state so we can restore it if the quit is vetoed
		const readyState = this.state;

		this.setState(State.Restarting(this.state.update));
		this.logService.trace('update#quitAndInstall(): before lifecycle quit()');

		this.lifecycleMainService.quit(true /* will restart */).then(vetod => {
			this.logService.trace(`update#quitAndInstall(): after lifecycle quit() with veto: ${vetod}`);
			if (vetod) {
				this.logService.info('update#quitAndInstall(): quit was vetoed, restoring Ready state');
				this.setState(readyState);
				return;
			}

			this.logService.trace('update#quitAndInstall(): running raw#quitAndInstall()');
			this.doQuitAndInstall(options);
		});

		return Promise.resolve(undefined);
	}

	private async checkForOverwriteUpdates(explicit: boolean = false): Promise<boolean> {
		if (this.state.type !== StateType.Ready) {
			return false;
		}

		if (this.deferOverwriteCheckIfMetered(explicit)) {
			return false;
		}

		this.setDeferred(false);
		const ready = this.state;
		const pendingUpdateCommit = ready.update.version;

		if (!pendingUpdateCommit || pendingUpdateCommit === 'unknown') {
			return false;
		}

		let isLatest: boolean | undefined;

		const cts = new CancellationTokenSource();
		try {
			const timeoutPromise = timeout(2000, cts.token).then(() => { cts.cancel(); return undefined; });
			isLatest = await Promise.race([this.doIsLatestVersion(pendingUpdateCommit, cts.token), timeoutPromise]);
		} catch (error) {
			this.logService.warn('update#checkForOverwriteUpdates(): failed to check for updates, proceeding with restart');
			this.logService.warn(error);
			return false;
		} finally {
			cts.dispose(true);
		}

		if (isLatest === false && this.state === ready) {
			if (!await this.canOverwriteUpdate() || this.state !== ready || this.deferOverwriteCheckIfMetered(explicit)) {
				return false;
			}

			this.logService.info('update#readyStateCheck: newer update available, restarting update machinery');

			try {
				await this.cancelPendingUpdate();
			} catch (error) {
				this.logService.error('update#checkForOverwriteUpdates(): failed to cancel pending update, aborting overwrite');
				this.logService.error(error);
				return false;
			}

			if (this.state !== ready || this.deferOverwriteCheckIfMetered(explicit)) {
				return false;
			}

			this._overwrite = true;
			this.setState(State.Overwriting(this.state.update, explicit));
			await this.doCheckForUpdates(explicit, pendingUpdateCommit);
			return true;
		}

		return false;
	}

	private deferOverwriteCheckIfMetered(explicit: boolean): boolean {
		if (explicit || !this.meteredConnectionService.isConnectionMetered) {
			return false;
		}

		this.setDeferred(true);
		this.logService.info('update#checkForOverwriteUpdates - deferring overwrite because connection is metered');
		return true;
	}

	async isLatestVersion(commit?: string, token: CancellationToken = CancellationToken.None): Promise<boolean | undefined> {
		if (this.meteredConnectionService.isConnectionMetered) {
			this.logService.info('update#isLatestVersion - skipping automatic check because connection is metered');
			return undefined;
		}

		return this.doIsLatestVersion(commit, token);
	}

	protected async doIsLatestVersion(commit?: string, token: CancellationToken = CancellationToken.None): Promise<boolean | undefined> {
		if (!this.quality) {
			return undefined;
		}

		const mode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');

		if (mode === 'none') {
			return undefined;
		}

		const url = this.getUpdateFeedUrl(this.quality, commit ?? this.productService.commit!, { internalOrg: this.getInternalOrg() });

		if (!url) {
			return undefined;
		}

		const headers = getUpdateRequestHeaders(this.productService.version);
		this.logService.trace('update#isLatestVersion() - checking update server', { url, headers });

		try {
			const context = await this.requestService.request({ url, headers, callSite: 'updateService.isLatestVersion' }, token);
			const statusCode = context.res.statusCode;
			this.logService.trace('update#isLatestVersion() - response', { statusCode });
			// The update server replies with 204 (No Content) when no update is available.
			return statusCode === 204;

		} catch (error) {
			this.logService.error('update#isLatestVersion(): failed to check for updates');
			this.logService.error(error);
			return undefined;
		}
	}

	async _applySpecificUpdate(packagePath: string): Promise<void> {
		// noop
	}

	async setInternalOrg(internalOrg: string | undefined): Promise<void> {
		if (this._internalOrg === internalOrg) {
			return;
		}

		this.logService.info('update#setInternalOrg', internalOrg);
		this._internalOrg = internalOrg;
	}

	protected getInternalOrg(): string | undefined {
		return this._internalOrg;
	}

	async setEarlyStagingDefault(_enabled: boolean): Promise<void> {
		// noop
	}

	protected getUpdateType(): UpdateType {
		return UpdateType.Archive;
	}

	protected doQuitAndInstall(options?: IQuitAndInstallOptions): void {
		// noop
	}

	protected async postInitialize(): Promise<void> {
		// noop
	}

	protected async canOverwriteUpdate(): Promise<boolean> {
		return true;
	}

	protected async cancelPendingUpdate(): Promise<void> {
		// noop
	}

	/**
	 * Aborts in-flight or pending update work when updates are being disabled at runtime. The default cancels a
	 * pending update; platform services override this to also abort in-flight checks/downloads.
	 */
	protected async cancelUpdate(): Promise<void> {
		await this.cancelPendingUpdate();
	}

	protected getUpdateFeedUrl(quality: string, commit: string, options?: IUpdateURLOptions): string | undefined {
		return this.buildUpdateFeedUrl(quality, commit, options);
	}

	protected abstract buildUpdateFeedUrl(quality: string, commit: string, options?: IUpdateURLOptions): string | undefined;
	protected abstract doCheckForUpdates(explicit: boolean, pendingCommit?: string): void | Promise<void>;
}
