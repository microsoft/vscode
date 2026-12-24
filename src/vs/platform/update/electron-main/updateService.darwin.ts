/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { createHash } from 'crypto';
import * as electron from 'electron';
import { constants as fsConstants, writeFileSync } from 'fs';
import { access, mkdir, open, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'fs/promises';
import * as os from 'os';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { memoize } from '../../../base/common/decorators.js';
import { Event } from '../../../base/common/event.js';
import { hash } from '../../../base/common/hash.js';
import * as path from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService, IRelaunchHandler, IRelaunchOptions, ShutdownReason } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { asJson, IRequestService } from '../../request/common/request.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { CheckingForUpdates, ENABLE_EARLY_STAGING_SETTING, IQuitAndInstallOptions, IUpdate, State, StateType, UpdateType } from '../common/update.js';
import { IMeteredConnectionService } from '../../meteredConnection/common/meteredConnection.js';
import { AbstractUpdateService, createUpdateURL, getUpdateRequestHeaders, IUpdateURLOptions, UpdateErrorCategory, UpdateErrorClassification, UpdateErrorEvent } from './abstractUpdateService.js';

type DarwinRestartOutcome = 'updated' | 'unexpectedCommit' | 'sameCommit' | 'unknownCommit' | 'vetoed' | 'hostError';
type ShipItStateFileStatus = 'missing' | 'earlyStagingOn' | 'earlyStagingOff' | 'unreadable';
type ShipItPreparedFileStatus = 'missing' | 'matched' | 'mismatched' | 'hasError' | 'unreadable';
type ShipItJobState = 'notFound' | 'running' | 'waiting' | 'spawnScheduled' | 'notRunning' | 'probeError' | 'unknown';
type ShipItLogStage = 'noLog' | 'staleLog' | 'writeStatusFailed' | 'preparationFailed' | 'preparedBundle' | 'cloneFailed' | 'installError' | 'aborted' | 'exited' | 'detectedInstall' | 'other';

type DownloadEvent = {
	readonly downloadId: string;
	readonly earlyStaging: boolean;
	readonly isOverwrite: boolean;
	readonly durationMs?: number;
};

type DownloadClassification = {
	owner: 'deepak1556';
	comment: 'Tracks when a macOS update download starts or reaches Ready, with and without early staging. A download can instead report update:error or have no observed outcome.';
	downloadId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Random, per-download correlation ID shared by update:downloadStarted, update:downloadReady, and download errors.' };
	earlyStaging: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether early staging was enabled for this download.' };
	isOverwrite: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether this download is overwriting a previously ready update.' };
	durationMs?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Monotonic milliseconds from update:downloadStarted to update:downloadReady.' };
};

export interface IEarlyStagingDiagnosticSnapshot {
	readonly privilegedInstall: boolean;
	readonly stateDirHasSymlink: boolean;
	readonly targetAppHasSymlink: boolean;
	readonly stateFileStatus: ShipItStateFileStatus;
	readonly preparedFileStatus: ShipItPreparedFileStatus;
	readonly shipItJobState: ShipItJobState;
	readonly otherShipItJobState: ShipItJobState;
	readonly shipItLastExitCode: number;
	readonly shipItRuns: number;
	readonly shipItLogStage: ShipItLogStage;
	readonly shipItLogErrorCode: number;
}

type EarlyStagingDiagnosticEvent = IEarlyStagingDiagnosticSnapshot & {
	readonly downloadId: string;
	readonly errorCategory: 'earlyStagingTimeout' | 'earlyStagingPreparationError';
	readonly durationMs: number;
	readonly attemptInSession: number;
	readonly isOverwrite: boolean;
};

type EarlyStagingDiagnosticClassification = {
	owner: 'deepak1556';
	comment: 'Bounded ShipIt state captured when early-staging preparation times out or reports a preparation error.';
	downloadId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Correlation ID matching update:downloadStarted and update:error.' };
	errorCategory: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether this diagnostic was triggered by earlyStagingTimeout or earlyStagingPreparationError.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Monotonic milliseconds elapsed from download start until the failure.' };
	attemptInSession: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: '1-based count of early-staging preparation failures in this main-process session.' };
	isOverwrite: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the failed download was overwriting an already-ready update.' };
	privilegedInstall: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the target app bundle or its parent directory is not writable by the current user.' };
	stateDirHasSymlink: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the ShipIt cache directory path traverses a symbolic link.' };
	targetAppHasSymlink: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the target app bundle path traverses a symbolic link.' };
	stateFileStatus: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'State of ShipItState.plist on disk: missing, earlyStagingOn, earlyStagingOff, or unreadable.' };
	preparedFileStatus: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'State of ShipItState.plist.prepared relative to ShipItState.plist: missing, matched, mismatched, hasError, or unreadable.' };
	shipItJobState: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'launchd job state for ShipIt in the expected domain: notFound, running, waiting, spawnScheduled, notRunning, probeError, or unknown.' };
	otherShipItJobState: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'launchd job state for ShipIt in the alternate domain (gui vs system), detecting dual-ShipIt coexistence.' };
	shipItLastExitCode: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Last launchd exit code reported for the ShipIt job, or -1 if unavailable.' };
	shipItRuns: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of launchd runs reported for the ShipIt job, or -1 if unavailable.' };
	shipItLogStage: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Latest classified ShipIt_stderr.log milestone written during this download attempt.' };
	shipItLogErrorCode: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Deepest numeric error code logged in the latest ShipIt_stderr.log error entry, or -1 if unavailable.' };
};

const MAX_EARLY_STAGING_DIAGNOSTICS_PER_SESSION = 3;
const MAX_SHIPIT_STATE_FILE_BYTES = 64 * 1024;
const MAX_SHIPIT_LOG_TAIL_BYTES = 16 * 1024;
const MAX_LAUNCHCTL_OUTPUT_BYTES = 64 * 1024;

const LAUNCHCTL_STATE_REGEX = /^\tstate = (?<state>.+)$/m;
const LAUNCHCTL_RUNS_REGEX = /^\truns = (?<runs>\d+)/m;
const LAUNCHCTL_EXIT_CODE_REGEX = /^\tlast exit code = (?<exitCode>-?\d+)/m;
const SHIPIT_ERROR_CODE_REGEX = /(?:code:\s*|Code=)(?<code>-?\d+)/g;

const DARWIN_ERROR_DOMAIN_CATEGORY: Readonly<Record<string, UpdateErrorCategory | undefined>> = {
	RACSignalErrorDomain: undefined,
	SQRLUpdaterErrorDomain: 'updater',
	SQRLShipItRequestErrorDomain: 'updater',
	SQRLShipItLauncherErrorDomain: 'shipItLaunch',
	SQRLInstallerErrorDomain: 'updater',
	SQRLCodeSignatureErrorDomain: 'codeSignature',
	SQRLZipArchiverErrorDomain: 'updater',
	NSURLErrorDomain: 'network',
	NSPOSIXErrorDomain: 'filesystem',
	NSCocoaErrorDomain: 'filesystem',
	NSOSStatusErrorDomain: 'shipItLaunch',
	CFErrorDomainLaunchd: 'shipItLaunch',
	kSMErrorDomainLaunchd: 'shipItLaunch',
};

const LAUNCHCTL_STATE_MAP: Readonly<Record<string, ShipItJobState>> = {
	'running': 'running',
	'waiting': 'waiting',
	'spawn scheduled': 'spawnScheduled',
	'not running': 'notRunning',
};

export function normalizeDarwinErrorDomain(domain: string | undefined): string | undefined {
	if (!domain) {
		return undefined;
	}
	return Object.hasOwn(DARWIN_ERROR_DOMAIN_CATEGORY, domain) ? domain : 'other';
}

export function classifyDarwinUpdateError(domain: string | undefined, code: number | undefined, earlyStagingDownload: boolean): UpdateErrorCategory | undefined {
	if (!domain) {
		return undefined;
	}
	if (earlyStagingDownload && domain === 'RACSignalErrorDomain' && code === 1) {
		return 'earlyStagingTimeout';
	}
	if (earlyStagingDownload && domain === 'SQRLShipItRequestErrorDomain' && code === 2) {
		return 'earlyStagingPreparationError';
	}
	return Object.hasOwn(DARWIN_ERROR_DOMAIN_CATEGORY, domain) ? DARWIN_ERROR_DOMAIN_CATEGORY[domain] : undefined;
}

export function parseLaunchctlPrintOutput(output: string): { readonly shipItJobState: ShipItJobState; readonly shipItLastExitCode: number; readonly shipItRuns: number } {
	const rawState = LAUNCHCTL_STATE_REGEX.exec(output)?.groups?.state.trim().toLowerCase();
	const runs = LAUNCHCTL_RUNS_REGEX.exec(output)?.groups?.runs;
	const exitCode = LAUNCHCTL_EXIT_CODE_REGEX.exec(output)?.groups?.exitCode;

	return {
		shipItJobState: rawState && Object.hasOwn(LAUNCHCTL_STATE_MAP, rawState) ? LAUNCHCTL_STATE_MAP[rawState] : 'unknown',
		shipItLastExitCode: exitCode ? Number.parseInt(exitCode, 10) : -1,
		shipItRuns: runs ? Number.parseInt(runs, 10) : -1,
	};
}

export function classifyShipItLogTail(tail: string): ShipItLogStage {
	const lastInstallIndex = tail.lastIndexOf('Detected this as an install request');
	const relevant = lastInstallIndex >= 0 ? tail.slice(lastInstallIndex) : tail;

	if (relevant.includes('Installation completed successfully')) {
		return 'staleLog';
	}
	if (relevant.includes('Could not write preparation status')) {
		return 'writeStatusFailed';
	}
	if (relevant.includes('Preparation failed:')) {
		return 'preparationFailed';
	}
	if (relevant.includes('Installation error:')) {
		return 'installError';
	}
	if (relevant.includes('aborting update') || relevant.includes('Could not restore bundle') || relevant.includes('Installation cancelled:')) {
		return 'aborted';
	}
	if (relevant.includes('Prepared bundle for')) {
		return 'preparedBundle';
	}
	if (relevant.includes('Clone/copy failed')) {
		return 'cloneFailed';
	}
	if (relevant.includes('ShipIt quitting')) {
		return 'exited';
	}
	return lastInstallIndex >= 0 ? 'detectedInstall' : 'other';
}

export function extractShipItLogErrorCode(tail: string, stage: ShipItLogStage): number {
	if (stage !== 'writeStatusFailed' && stage !== 'preparationFailed' && stage !== 'installError' && stage !== 'aborted') {
		return -1;
	}
	const lastInstallIndex = tail.lastIndexOf('Detected this as an install request');
	const relevant = lastInstallIndex >= 0 ? tail.slice(lastInstallIndex) : tail;
	SHIPIT_ERROR_CODE_REGEX.lastIndex = 0;
	let deepestCode = -1;
	let match: RegExpExecArray | null;
	while ((match = SHIPIT_ERROR_CODE_REGEX.exec(relevant)) !== null) {
		if (match.groups?.code !== undefined) {
			deepestCode = Number.parseInt(match.groups.code, 10);
		}
	}
	return deepestCode;
}

interface IParsedShipItRequest {
	readonly updateBundleURL?: unknown;
	readonly targetBundleURL?: unknown;
	readonly bundleIdentifier?: unknown;
	readonly useUpdateBundleName?: unknown;
	readonly earlyStaging?: unknown;
	readonly preparationError?: unknown;
}

export function classifyShipItStateObjects(stateObj: IParsedShipItRequest | null | undefined, preparedObj: IParsedShipItRequest | null | undefined): { readonly stateFileStatus: ShipItStateFileStatus; readonly preparedFileStatus: ShipItPreparedFileStatus } {
	const stateFileStatus: ShipItStateFileStatus = stateObj === undefined
		? 'missing'
		: stateObj === null
			? 'unreadable'
			: stateObj.earlyStaging === true ? 'earlyStagingOn' : 'earlyStagingOff';

	let preparedFileStatus: ShipItPreparedFileStatus;
	if (preparedObj === undefined) {
		preparedFileStatus = 'missing';
	} else if (preparedObj === null) {
		preparedFileStatus = 'unreadable';
	} else if (typeof preparedObj.preparationError === 'string' && preparedObj.preparationError.length > 0) {
		preparedFileStatus = 'hasError';
	} else if (stateObj
		&& stateObj.updateBundleURL === preparedObj.updateBundleURL
		&& stateObj.targetBundleURL === preparedObj.targetBundleURL
		&& (stateObj.bundleIdentifier ?? null) === (preparedObj.bundleIdentifier ?? null)
		&& Boolean(stateObj.useUpdateBundleName) === Boolean(preparedObj.useUpdateBundleName)
		&& Boolean(stateObj.earlyStaging) === Boolean(preparedObj.earlyStaging)) {
		preparedFileStatus = 'matched';
	} else {
		preparedFileStatus = 'mismatched';
	}

	return { stateFileStatus, preparedFileStatus };
}

function findAppBundlePath(appRoot: string | undefined): string | undefined {
	if (!appRoot) {
		return undefined;
	}
	let current = appRoot;
	while (true) {
		if (current.endsWith('.app')) {
			return current;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}

async function pathTraversesSymlink(targetPath: string | undefined): Promise<boolean> {
	if (!targetPath) {
		return false;
	}
	try {
		return (await realpath(targetPath)) !== path.resolve(targetPath);
	} catch {
		return false;
	}
}

function checkWriteAccess(targetPath: string): Promise<void> {
	return access(targetPath, fsConstants.W_OK);
}

async function isPathWritable(targetPath: string): Promise<boolean> {
	try {
		await checkWriteAccess(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function readJsonFileStatus(filePath: string): Promise<IParsedShipItRequest | null | undefined> {
	let raw: string;
	try {
		const info = await stat(filePath);
		if (!info.isFile() || info.size > MAX_SHIPIT_STATE_FILE_BYTES) {
			return null;
		}
		raw = await readFile(filePath, 'utf8');
	} catch (err) {
		const code = (err as NodeJS.ErrnoException | undefined)?.code;
		return code === 'ENOENT' ? undefined : null;
	}
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? parsed as IParsedShipItRequest : null;
	} catch {
		return null;
	}
}

async function readShipItLogDiagnostic(stateDir: string, sinceWallMs: number): Promise<{ readonly shipItLogStage: ShipItLogStage; readonly shipItLogErrorCode: number }> {
	let entries: string[];
	try {
		entries = await readdir(stateDir);
	} catch {
		return { shipItLogStage: 'noLog', shipItLogErrorCode: -1 };
	}

	let latestPath: string | undefined;
	let latestMtimeMs = -1;
	let latestSize = 0;
	for (const entry of entries) {
		if (entry !== 'ShipIt_stderr.log' && !entry.startsWith('ShipIt_stderr.log.')) {
			continue;
		}
		const fullPath = path.join(stateDir, entry);
		try {
			const info = await stat(fullPath);
			if (info.isFile() && info.mtimeMs > latestMtimeMs) {
				latestMtimeMs = info.mtimeMs;
				latestSize = info.size;
				latestPath = fullPath;
			}
		} catch {
			continue;
		}
	}

	if (!latestPath) {
		return { shipItLogStage: 'noLog', shipItLogErrorCode: -1 };
	}
	if (latestMtimeMs < sinceWallMs - 2000) {
		return { shipItLogStage: 'staleLog', shipItLogErrorCode: -1 };
	}

	const readLength = Math.min(latestSize, MAX_SHIPIT_LOG_TAIL_BYTES);
	if (readLength <= 0) {
		return { shipItLogStage: 'other', shipItLogErrorCode: -1 };
	}
	const offset = latestSize - readLength;
	try {
		const handle = await open(latestPath, 'r');
		try {
			const buffer = Buffer.allocUnsafe(readLength);
			const { bytesRead } = await handle.read(buffer, 0, readLength, offset);
			const tail = buffer.toString('utf8', 0, bytesRead);
			const shipItLogStage = classifyShipItLogTail(tail);
			return { shipItLogStage, shipItLogErrorCode: extractShipItLogErrorCode(tail, shipItLogStage) };
		} finally {
			await handle.close();
		}
	} catch {
		return { shipItLogStage: 'other', shipItLogErrorCode: -1 };
	}
}

function probeLaunchctlJob(jobLabel: string, privileged: boolean): Promise<{ readonly shipItJobState: ShipItJobState; readonly shipItLastExitCode: number; readonly shipItRuns: number }> {
	const uid = process.getuid?.();
	const target = privileged ? `system/${jobLabel}` : (uid !== undefined ? `gui/${uid}/${jobLabel}` : undefined);
	if (!target) {
		return Promise.resolve({ shipItJobState: 'probeError', shipItLastExitCode: -1, shipItRuns: -1 });
	}
	return new Promise(resolve => {
		execFile('/bin/launchctl', ['print', target], { encoding: 'utf8', timeout: 2000, maxBuffer: MAX_LAUNCHCTL_OUTPUT_BYTES }, (err, stdout, stderr) => {
			if (err) {
				const combined = `${stdout ?? ''}\n${stderr ?? ''}`;
				if (combined.includes('Could not find service')) {
					resolve({ shipItJobState: 'notFound', shipItLastExitCode: -1, shipItRuns: -1 });
				} else {
					resolve({ shipItJobState: 'probeError', shipItLastExitCode: -1, shipItRuns: -1 });
				}
				return;
			}
			resolve(parseLaunchctlPrintOutput(stdout));
		});
	});
}

async function collectEarlyStagingDiagnosticSnapshot(bundleIdentifier: string | undefined, appRoot: string | undefined, downloadStartWallMs: number): Promise<IEarlyStagingDiagnosticSnapshot> {
	const appBundlePath = findAppBundlePath(appRoot);
	const [bundleWritable, parentWritable, targetAppHasSymlink] = await Promise.all([
		appBundlePath ? isPathWritable(appBundlePath) : Promise.resolve(true),
		appBundlePath ? isPathWritable(path.dirname(appBundlePath)) : Promise.resolve(true),
		pathTraversesSymlink(appBundlePath),
	]);
	const privilegedInstall = !bundleWritable || !parentWritable;

	if (!bundleIdentifier) {
		return {
			privilegedInstall,
			stateDirHasSymlink: false,
			targetAppHasSymlink,
			stateFileStatus: 'missing',
			preparedFileStatus: 'missing',
			shipItJobState: 'probeError',
			otherShipItJobState: 'probeError',
			shipItLastExitCode: -1,
			shipItRuns: -1,
			shipItLogStage: 'noLog',
			shipItLogErrorCode: -1,
		};
	}

	const jobLabel = `${bundleIdentifier}.ShipIt`;
	const stateDir = path.join(os.homedir(), 'Library', 'Caches', jobLabel);
	const statePath = path.join(stateDir, 'ShipItState.plist');
	const preparedPath = `${statePath}.prepared`;

	const [stateDirHasSymlink, stateObj, preparedObj, launchctl, otherLaunchctl, shipItLog] = await Promise.all([
		pathTraversesSymlink(stateDir),
		readJsonFileStatus(statePath),
		readJsonFileStatus(preparedPath),
		probeLaunchctlJob(jobLabel, privilegedInstall),
		probeLaunchctlJob(jobLabel, !privilegedInstall),
		readShipItLogDiagnostic(stateDir, downloadStartWallMs),
	]);

	const { stateFileStatus, preparedFileStatus } = classifyShipItStateObjects(stateObj, preparedObj);
	return {
		privilegedInstall,
		stateDirHasSymlink,
		targetAppHasSymlink,
		stateFileStatus,
		preparedFileStatus,
		shipItJobState: launchctl.shipItJobState,
		otherShipItJobState: otherLaunchctl.shipItJobState,
		shipItLastExitCode: launchctl.shipItLastExitCode,
		shipItRuns: launchctl.shipItRuns,
		shipItLogStage: shipItLog.shipItLogStage,
		shipItLogErrorCode: shipItLog.shipItLogErrorCode,
	};
}

interface IPendingRestartBreadcrumb {
	readonly restartId: string;
	readonly installRoot: string;
	readonly fromCommit: string;
	readonly expectedCommit: string;
	readonly quitWallMs: number;
	readonly quitMonotonicNs: string;
	readonly quitBootSessionId?: string;
	readonly quitBootTimeSec: number;
	readonly earlyStaging: boolean;
	readonly unattended: boolean;
	readonly hostError?: boolean;
}

type RestartAttemptEvent = {
	restartId: string;
	fromCommit: string;
	expectedCommit: string;
	earlyStaging: boolean;
	unattended: boolean;
};

type RestartAttemptClassification = {
	owner: 'deepak1556';
	comment: 'Fired on macOS before shutdown starts for an update restart, providing the denominator for restart outcomes.';
	restartId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique correlation ID for this restart attempt.' };
	fromCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'VS Code commit before restart.' };
	expectedCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Target update commit.' };
	earlyStaging: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether early update staging was enabled when the update downloaded.' };
	unattended: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether this restart was triggered by unattended restart.' };
};

type RestartCompletedEvent = {
	restartId: string;
	outcome: DarwinRestartOutcome;
	fromCommit: string;
	expectedCommit: string;
	monotonicExitToMainStartMs: number;
	wallExitToMainStartMs: number;
	clockSkewMs: number;
	sameBoot: boolean;
	cleanInterval: boolean;
	earlyStaging: boolean;
	unattended: boolean;
};

type RestartCompletedClassification = {
	owner: 'deepak1556';
	comment: 'Fired on macOS when an update restart completes on next startup (or aborts via veto/host error) to measure reliability and exit-to-relaunch latency.';
	restartId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Correlation ID matching update:restartAttempt.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Outcome of the restart: updated, unexpectedCommit, sameCommit, unknownCommit, vetoed, or hostError.' };
	fromCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'VS Code commit before restart.' };
	expectedCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Target update commit.' };
	monotonicExitToMainStartMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Continuous monotonic milliseconds from shutdown to new main process start (-1 if rebooted or aborted). Includes sleep if any occurred.' };
	wallExitToMainStartMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Wall-clock milliseconds from shutdown to new main process timeOrigin (-1 if aborted).' };
	clockSkewMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Difference between wall-clock delta and continuous monotonic delta (-1 if rebooted or aborted).' };
	sameBoot: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the new launch occurred in the same macOS boot session.' };
	cleanInterval: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the interval stayed in the same boot without a detected wall-clock jump (>2s).' };
	earlyStaging: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether early update staging was enabled when the update downloaded.' };
	unattended: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether this restart was triggered by unattended restart.' };
};

function getBreadcrumbPath(userDataPath: string, installRoot: string): string {
	const digest = createHash('sha256').update(installRoot).digest('hex').slice(0, 32);
	return path.join(userDataPath, `darwin-update-restart-${digest}.json`);
}

function readBootSessionId(): Promise<string | undefined> {
	return new Promise(resolve => {
		execFile('sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 2000 }, (err, stdout) => {
			resolve(err ? undefined : stdout.trim() || undefined);
		});
	});
}

function classifyRestartOutcome(fromCommit: string, toCommit: string, expectedCommit: string): DarwinRestartOutcome {
	if (!fromCommit || !toCommit || !expectedCommit) {
		return 'unknownCommit';
	}
	if (toCommit === fromCommit) {
		return 'sameCommit';
	}
	return toCommit === expectedCommit ? 'updated' : 'unexpectedCommit';
}

interface IDarwinUpdateError {
	readonly message: string;
	readonly domain?: string;
	readonly code?: number;
}

interface IActiveDownload {
	readonly downloadId: string;
	readonly earlyStaging: boolean;
	readonly isOverwrite: boolean;
	readonly startMonotonicMs: number;
	readonly startWallMs: number;
}

export interface IDarwinUpdateHost {
	readonly onError: Event<IDarwinUpdateError>;
	readonly onCheckingForUpdate: Event<void>;
	readonly onUpdateNotAvailable: Event<void>;
	readonly onUpdateAvailable: Event<void>;
	readonly onUpdateDownloaded: Event<IUpdate>;
	readonly updateChecksDisabled: boolean;
	checkWriteAccess(targetPath: string): Promise<void>;
	isDirectContentsWriteEnabled(): boolean;
	registerEarlyStaging(enabled: boolean): void;
	setFeedURL(url: string, headers: Record<string, string> | undefined): void;
	checkForUpdates(): void;
	quitAndInstall(): void;
	collectEarlyStagingDiagnostic?(bundleIdentifier: string | undefined, appRoot: string | undefined, downloadStartWallMs: number): Promise<IEarlyStagingDiagnosticSnapshot>;
}

function createElectronHost(): IDarwinUpdateHost {
	return {
		onError: Event.fromNodeEventEmitter(electron.autoUpdater, 'error', (error: IDarwinUpdateError | undefined, message: string | undefined) => ({
			message: typeof message === 'string' ? message : String(error?.message ?? error ?? ''),
			domain: typeof error?.domain === 'string' ? error.domain : undefined,
			code: typeof error?.code === 'number' ? error.code : undefined,
		})),
		onCheckingForUpdate: Event.fromNodeEventEmitter<void>(electron.autoUpdater, 'checking-for-update'),
		onUpdateNotAvailable: Event.fromNodeEventEmitter<void>(electron.autoUpdater, 'update-not-available'),
		onUpdateAvailable: Event.fromNodeEventEmitter<void>(electron.autoUpdater, 'update-available'),
		onUpdateDownloaded: Event.fromNodeEventEmitter(electron.autoUpdater, 'update-downloaded', (_, version: string, productVersion: string, releaseDate: Date | number) => ({
			version,
			productVersion,
			timestamp: releaseDate instanceof Date ? releaseDate.getTime() || undefined : releaseDate,
		})),
		updateChecksDisabled: process.env['DISABLE_UPDATE_CHECK'] !== undefined,
		checkWriteAccess,
		isDirectContentsWriteEnabled: () => electron.systemPreferences.getUserDefault('SquirrelMacEnableDirectContentsWrite', 'boolean'),
		registerEarlyStaging: enabled => electron.systemPreferences.registerDefaults({ SquirrelMacEnableEarlyStaging: enabled }),
		setFeedURL: (url, headers) => electron.autoUpdater.setFeedURL({ url, headers }),
		checkForUpdates: () => electron.autoUpdater.checkForUpdates(),
		quitAndInstall: () => electron.autoUpdater.quitAndInstall(),
		collectEarlyStagingDiagnostic: collectEarlyStagingDiagnosticSnapshot,
	};
}

export class DarwinUpdateService extends AbstractUpdateService implements IRelaunchHandler {

	private downloadRequiresElevation = false;
	private earlyStagingDefault: boolean | undefined;
	private pendingCheckEarlyStaging: boolean | undefined;
	private activeDownload: IActiveDownload | undefined;
	private readyEarlyStaging: boolean | undefined;
	private earlyStagingFailureCount = 0;
	private bootSessionIdPromise: Promise<string | undefined> | undefined;
	private nextQuitUnattended = false;
	private pendingRestart: { readonly restartId: string; readonly expectedCommit: string; readonly earlyStaging: boolean; readonly unattended: boolean } | undefined;
	private writtenBreadcrumb: IPendingRestartBreadcrumb | undefined;

	@memoize protected get host(): IDarwinUpdateHost { return createElectronHost(); }

	constructor(
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IRequestService requestService: IRequestService,
		@ILogService logService: ILogService,
		@IProductService productService: IProductService,
		@IApplicationStorageMainService applicationStorageMainService: IApplicationStorageMainService,
		@IMeteredConnectionService meteredConnectionService: IMeteredConnectionService,
	) {
		super(lifecycleMainService, configurationService, environmentMainService, requestService, logService, productService, telemetryService, applicationStorageMainService, meteredConnectionService, true);

		lifecycleMainService.setRelaunchHandler(this);
		this._register(lifecycleMainService.onWillShutdown(e => {
			if (e.reason === ShutdownReason.QUIT && this.pendingRestart) {
				e.join('darwinUpdateRestartBreadcrumb', this.writeRestartBreadcrumb(this.pendingRestart));
			}
		}));
	}

	private get breadcrumbPath(): string | undefined {
		const { userDataPath, appRoot } = this.environmentMainService;
		return userDataPath && appRoot ? getBreadcrumbPath(userDataPath, appRoot) : undefined;
	}

	private getBootSessionId(): Promise<string | undefined> {
		return this.bootSessionIdPromise ??= readBootSessionId();
	}

	private async writeRestartBreadcrumb(restart: NonNullable<DarwinUpdateService['pendingRestart']>): Promise<void> {
		const filePath = this.breadcrumbPath;
		if (!filePath) {
			return;
		}
		const quitBootSessionId = await this.getBootSessionId();
		const quitWallMs = Date.now();
		const record: IPendingRestartBreadcrumb = {
			restartId: restart.restartId,
			installRoot: this.environmentMainService.appRoot,
			fromCommit: this.productService.commit ?? '',
			expectedCommit: restart.expectedCommit,
			quitWallMs,
			quitMonotonicNs: process.hrtime.bigint().toString(),
			quitBootSessionId,
			quitBootTimeSec: Math.round(quitWallMs / 1000 - os.uptime()),
			earlyStaging: restart.earlyStaging,
			unattended: restart.unattended,
		};
		const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
		try {
			await mkdir(path.dirname(filePath), { recursive: true });
			await writeFile(tmpPath, JSON.stringify(record), 'utf8');
			await rename(tmpPath, filePath);
			this.writtenBreadcrumb = record;
		} catch (e) {
			this.logService.error('Failed to write update restart breadcrumb', e);
			try { await unlink(tmpPath); } catch { /* ignore */ }
		}
	}

	private markBreadcrumbHostError(restartId: string): void {
		const filePath = this.breadcrumbPath;
		if (!filePath || this.writtenBreadcrumb?.restartId !== restartId) {
			return;
		}
		const updated: IPendingRestartBreadcrumb = { ...this.writtenBreadcrumb, hostError: true };
		this.writtenBreadcrumb = updated;
		try {
			// eslint-disable-next-line local/code-no-sync-fs -- The synchronous post-shutdown quit-and-install error path cannot await async I/O while Electron is exiting, and the shared process telemetry channel is already shutting down; persist hostError for reliable startup reporting.
			writeFileSync(filePath, JSON.stringify(updated), 'utf8');
		} catch (e) {
			this.logService.error('Failed to update restart breadcrumb with hostError', e);
		}
	}

	private async reportCompletedRestart(): Promise<void> {
		const filePath = this.breadcrumbPath;
		if (!filePath) {
			return;
		}
		let raw: string;
		try {
			raw = await readFile(filePath, 'utf8');
		} catch {
			return;
		}
		try { await unlink(filePath); } catch { /* ignore */ }

		let pending: Partial<IPendingRestartBreadcrumb>;
		try {
			pending = JSON.parse(raw);
		} catch {
			return;
		}
		if (!pending || typeof pending.restartId !== 'string' || pending.installRoot !== this.environmentMainService.appRoot
			|| typeof pending.quitWallMs !== 'number' || typeof pending.quitMonotonicNs !== 'string' || !/^\d+$/.test(pending.quitMonotonicNs)
			|| typeof pending.quitBootTimeSec !== 'number' || typeof pending.earlyStaging !== 'boolean' || typeof pending.unattended !== 'boolean') {
			return;
		}

		if (pending.hostError) {
			this.telemetryService.publicLog2<RestartCompletedEvent, RestartCompletedClassification>('update:restartCompleted', {
				restartId: pending.restartId,
				outcome: 'hostError',
				fromCommit: pending.fromCommit ?? '',
				expectedCommit: pending.expectedCommit ?? '',
				monotonicExitToMainStartMs: -1,
				wallExitToMainStartMs: -1,
				clockSkewMs: -1,
				sameBoot: true,
				cleanInterval: false,
				earlyStaging: pending.earlyStaging,
				unattended: pending.unattended,
			});
			return;
		}

		const bootSessionId = await this.getBootSessionId();
		const nowWallMs = Date.now();
		const nowMonotonicNs = process.hrtime.bigint();
		const mainStartWallMs = Math.round(performance.timeOrigin);
		const nowBootTimeSec = Math.round(nowWallMs / 1000 - os.uptime());
		const quitMonotonicNs = BigInt(pending.quitMonotonicNs);

		const sameBoot = (bootSessionId !== undefined && pending.quitBootSessionId !== undefined)
			? bootSessionId === pending.quitBootSessionId
			: (nowMonotonicNs >= quitMonotonicNs && Math.abs(nowBootTimeSec - pending.quitBootTimeSec) <= 5);

		const mainStartMonotonicNs = nowMonotonicNs - BigInt(Math.round(performance.now() * 1e6));
		const monotonicExitToMainStartMs = sameBoot ? Math.round(Number(mainStartMonotonicNs - quitMonotonicNs) / 1e6) : -1;
		const wallExitToMainStartMs = mainStartWallMs - pending.quitWallMs;
		const clockSkewMs = sameBoot ? (nowWallMs - pending.quitWallMs) - Math.round(Number(nowMonotonicNs - quitMonotonicNs) / 1e6) : -1;
		const cleanInterval = sameBoot && Math.abs(clockSkewMs) <= 2000 && monotonicExitToMainStartMs >= 0 && wallExitToMainStartMs >= 0;

		this.telemetryService.publicLog2<RestartCompletedEvent, RestartCompletedClassification>('update:restartCompleted', {
			restartId: pending.restartId,
			outcome: classifyRestartOutcome(pending.fromCommit ?? '', this.productService.commit ?? '', pending.expectedCommit ?? ''),
			fromCommit: pending.fromCommit ?? '',
			expectedCommit: pending.expectedCommit ?? '',
			monotonicExitToMainStartMs,
			wallExitToMainStartMs,
			clockSkewMs,
			sameBoot,
			cleanInterval,
			earlyStaging: pending.earlyStaging,
			unattended: pending.unattended,
		});
	}

	private abortPendingRestart(outcome: 'vetoed' | 'hostError'): void {
		const restart = this.pendingRestart;
		if (!restart) {
			return;
		}
		this.pendingRestart = undefined;
		if (outcome === 'hostError' && this.writtenBreadcrumb?.restartId === restart.restartId) {
			this.markBreadcrumbHostError(restart.restartId);
			return;
		}
		this.telemetryService.publicLog2<RestartCompletedEvent, RestartCompletedClassification>('update:restartCompleted', {
			restartId: restart.restartId,
			outcome,
			fromCommit: this.productService.commit ?? '',
			expectedCommit: restart.expectedCommit,
			monotonicExitToMainStartMs: -1,
			wallExitToMainStartMs: -1,
			clockSkewMs: -1,
			sameBoot: true,
			cleanInterval: false,
			earlyStaging: restart.earlyStaging,
			unattended: restart.unattended,
		});
	}

	override async quitAndInstall(options?: IQuitAndInstallOptions): Promise<void> {
		this.nextQuitUnattended = Boolean(options?.unattended);
		return super.quitAndInstall(options);
	}

	protected override setState(state: State, options?: { deferred?: boolean }): void {
		const prevType = this.state.type;
		if (prevType === StateType.Downloading && state.type !== StateType.Downloading) {
			this.activeDownload = undefined;
		}
		super.setState(state, options);

		if (state.type === StateType.Restarting && prevType !== StateType.Restarting) {
			const restart = {
				restartId: generateUuid(),
				expectedCommit: state.update.version,
				earlyStaging: this.readyEarlyStaging ?? this.isEarlyStagingEnabled(),
				unattended: this.nextQuitUnattended,
			};
			this.pendingRestart = restart;
			this.telemetryService.publicLog2<RestartAttemptEvent, RestartAttemptClassification>('update:restartAttempt', {
				restartId: restart.restartId,
				fromCommit: this.productService.commit ?? '',
				expectedCommit: restart.expectedCommit,
				earlyStaging: restart.earlyStaging,
				unattended: restart.unattended,
			});
		} else if (prevType === StateType.Restarting && state.type === StateType.Ready) {
			this.abortPendingRestart('vetoed');
		}
	}

	handleRelaunch(options?: IRelaunchOptions): boolean {
		if (options?.addArgs || options?.removeArgs) {
			return false; // we cannot apply an update and restart with different args
		}

		if (this.state.type !== StateType.Ready) {
			return false; // we only handle the relaunch when we have a pending update
		}

		this.logService.trace('update#handleRelaunch(): running raw#quitAndInstall()');
		this.doQuitAndInstall();

		return true;
	}

	protected override async initialize(): Promise<void> {
		if (this.environmentMainService.isBuilt) {
			await this.reportCompletedRestart();
		}

		await super.initialize();

		this.host.onError(this.onError, this, this._store);
		this.host.onCheckingForUpdate(this.onCheckingForUpdate, this, this._store);
		this.host.onUpdateAvailable(this.onUpdateAvailable, this, this._store);
		this.host.onUpdateDownloaded(this.onUpdateDownloaded, this, this._store);
		this.host.onUpdateNotAvailable(this.onUpdateNotAvailable, this, this._store);
	}

	override async setEarlyStagingDefault(enabled: boolean): Promise<void> {
		this.logService.trace('update#setEarlyStagingDefault', { enabled });
		this.earlyStagingDefault = enabled;
	}

	private isEarlyStagingEnabled(): boolean {
		const { policyValue, userValue, defaultValue } = this.configurationService.inspect<boolean>(ENABLE_EARLY_STAGING_SETTING);
		if (typeof policyValue === 'boolean') {
			return policyValue;
		}
		if (typeof userValue === 'boolean') {
			return userValue;
		}

		return this.earlyStagingDefault ?? defaultValue ?? false;
	}

	protected override get updatesDisabledByEnvironment(): boolean {
		return super.updatesDisabledByEnvironment || this.host.updateChecksDisabled;
	}

	private async getInstallAccess(): Promise<'writable' | 'requiresElevation' | 'unavailable'> {
		const bundlePath = findAppBundlePath(this.environmentMainService.appRoot);
		if (!bundlePath) {
			this.logService.warn('update#getInstallAccess - failed to locate application bundle');
			return 'unavailable';
		}

		try {
			const target = await realpath(bundlePath);
			await this.host.checkWriteAccess(target);
			if (!this.host.isDirectContentsWriteEnabled()) {
				await this.host.checkWriteAccess(path.dirname(target));
			}
			return 'writable';
		} catch (error) {
			if (error.code === 'EACCES' || error.code === 'EPERM') {
				return 'requiresElevation';
			}

			// Squirrel rejects read-only volumes before it considers launching a privileged helper.
			if (error.code === 'EROFS') {
				this.logService.trace('update#getInstallAccess - application is on a read-only volume');
			} else {
				this.logService.warn('update#getInstallAccess - failed to check application permissions', error);
			}
			return 'unavailable';
		}
	}

	protected override get supportsUpdateOverwrite(): boolean {
		// Replacing a pending update would prompt for administrator credentials again.
		return super.supportsUpdateOverwrite && !this.downloadRequiresElevation;
	}

	protected override async canOverwriteUpdate(): Promise<boolean> {
		return await this.getInstallAccess() === 'writable';
	}

	private onCheckingForUpdate(): void {
		this.logService.trace('update#onCheckingForUpdate - Electron autoUpdater is checking for updates');
	}

	private onError({ message, domain, code }: IDarwinUpdateError): void {
		const download = this.activeDownload;
		const earlyStaging = this.pendingRestart?.earlyStaging
			?? (this.state.type === StateType.Downloading ? download?.earlyStaging : this.pendingCheckEarlyStaging)
			?? this.readyEarlyStaging;
		const errorCategory = classifyDarwinUpdateError(domain, code, Boolean(download?.earlyStaging));
		const errorDomain = normalizeDarwinErrorDomain(domain);
		const durationMs = download ? Math.max(0, Math.round(performance.now() - download.startMonotonicMs)) : undefined;
		this.telemetryService.publicLog2<UpdateErrorEvent, UpdateErrorClassification>('update:error', {
			messageHash: String(hash(message)),
			state: this.state.type,
			earlyStaging,
			downloadId: download?.downloadId,
			errorCategory,
			errorDomain,
			errorCode: code,
			durationMs,
			isOverwrite: download?.isOverwrite,
		});
		this.logService.error('UpdateService error:', message, { domain, code, errorCategory, durationMs });

		if (download && (errorCategory === 'earlyStagingTimeout' || errorCategory === 'earlyStagingPreparationError')) {
			const attemptInSession = ++this.earlyStagingFailureCount;
			if (attemptInSession <= MAX_EARLY_STAGING_DIAGNOSTICS_PER_SESSION) {
				void this.reportEarlyStagingDiagnostic(download, errorCategory, durationMs ?? 0, attemptInSession);
			}
		}

		if (this.pendingRestart) {
			this.abortPendingRestart('hostError');
			return;
		}

		// Only react while actively checking/downloading; a late error must not clobber Disabled or Ready.
		if (this.state.type !== StateType.CheckingForUpdates && this.state.type !== StateType.Downloading && this.state.type !== StateType.Overwriting) {
			return;
		}

		// only show message when explicitly checking for updates
		const explicitError = (this.state.type === StateType.CheckingForUpdates && this.state.explicit) ? message : undefined;
		this.setState(State.Idle(UpdateType.Archive, explicitError));
	}

	private async reportEarlyStagingDiagnostic(
		download: IActiveDownload,
		errorCategory: 'earlyStagingTimeout' | 'earlyStagingPreparationError',
		durationMs: number,
		attemptInSession: number,
	): Promise<void> {
		const collect = this.host.collectEarlyStagingDiagnostic;
		if (!collect) {
			return;
		}
		try {
			const snapshot = await collect(this.productService.darwinBundleIdentifier, this.environmentMainService.appRoot, download.startWallMs);
			if (this._store.isDisposed) {
				return;
			}
			this.telemetryService.publicLog2<EarlyStagingDiagnosticEvent, EarlyStagingDiagnosticClassification>('update:earlyStagingDiagnostic', {
				downloadId: download.downloadId,
				errorCategory,
				durationMs,
				attemptInSession,
				isOverwrite: download.isOverwrite,
				...snapshot,
			});
		} catch (err) {
			this.logService.trace('update#reportEarlyStagingDiagnostic failed', err);
		}
	}

	protected override getUpdateFeedUrl(quality: string, commit: string, options?: IUpdateURLOptions): string | undefined {
		const assetID = this.productService.darwinUniversalAssetId ?? (process.arch === 'x64' ? 'darwin' : 'darwin-arm64');
		return createUpdateURL(this.productService.updateUrl!, assetID, quality, commit, options);
	}

	protected buildUpdateFeedUrl(quality: string, commit: string, options?: IUpdateURLOptions): string | undefined {
		const url = this.getUpdateFeedUrl(quality, commit, options);
		if (!url) {
			return undefined;
		}
		const headers = getUpdateRequestHeaders(this.productService.version);
		const earlyStaging = this.isEarlyStagingEnabled();
		let registered = false;
		try {
			this.host.registerEarlyStaging(earlyStaging);
			registered = true;
		} catch (e) {
			this.logService.error('Failed to update SquirrelMacEnableEarlyStaging default', e);
		}
		try {
			this.logService.trace('update#buildUpdateFeedUrl - setting feed URL for Electron autoUpdater', { url, quality, commit, headers, earlyStaging });
			this.host.setFeedURL(url, headers);
		} catch (e) {
			// application is very likely not signed
			this.logService.error('Failed to set update feed URL', e);
			return undefined;
		}
		this.pendingCheckEarlyStaging = earlyStaging && registered;
		return url;
	}

	protected async doCheckForUpdates(explicit: boolean, pendingCommit?: string): Promise<void> {
		const previous = this.state;
		// Overwrites already checked access before discarding the pending update.
		const access = pendingCommit ? 'writable' : await this.getInstallAccess();
		if (this.state !== previous || !this.quality || this._store.isDisposed) {
			return;
		}

		if (!explicit && access === 'unavailable') {
			if (previous.type === StateType.AvailableForDownload) {
				this.setState(State.Idle(UpdateType.Archive));
			}
			return;
		}

		const requiresElevation = access === 'requiresElevation';
		if (!explicit && previous.type === StateType.AvailableForDownload && requiresElevation) {
			return;
		}

		const check = State.CheckingForUpdates(explicit);
		this.setState(check);

		const internalOrg = this.getInternalOrg();
		const background = !explicit && !internalOrg;
		const commit = pendingCommit ?? this.productService.commit!;

		// Electron automatically downloads the update and can prompt for credentials before restart.
		const checkOnly = !explicit && (requiresElevation || this.meteredConnectionService.isConnectionMetered);
		const url = checkOnly
			? this.getUpdateFeedUrl(this.quality, commit, { background, internalOrg })
			: this.buildUpdateFeedUrl(this.quality, commit, { background, internalOrg });
		if (!url) {
			this.setState(State.Idle(UpdateType.Archive));
			return;
		}

		if (checkOnly) {
			this.logService.info('update#doCheckForUpdates - checking without auto-download', { requiresElevation });
			void this.checkForUpdateNoDownload(url, check, requiresElevation);
			return;
		}

		this.logService.trace('update#doCheckForUpdates - using Electron autoUpdater', { url, explicit, background });
		this.downloadRequiresElevation = access !== 'writable';
		this.host.checkForUpdates();
	}

	private async checkForUpdateNoDownload(url: string, check: CheckingForUpdates, requiresElevation: boolean): Promise<void> {
		const headers = getUpdateRequestHeaders(this.productService.version);
		this.logService.trace('update#checkForUpdateNoDownload - checking update server', { url, headers });

		try {
			const context = await this.requestService.request({ url, headers, callSite: 'updateService.darwin.checkForUpdates' }, CancellationToken.None);
			const statusCode = context.res.statusCode;
			this.logService.trace('update#checkForUpdateNoDownload - response', { statusCode });

			const update = await asJson<IUpdate>(context);

			// Disabling and re-enabling updates can start a new check while this request is in flight.
			if (this.state !== check) {
				return;
			}

			if (!update || !update.url || !update.version || !update.productVersion) {
				this.logService.trace('update#checkForUpdateNoDownload - no update available');
				this.setState(State.Idle(UpdateType.Archive));
			} else {
				this.logService.trace('update#checkForUpdateNoDownload - update available', { version: update.version, productVersion: update.productVersion });
				this.setState(State.AvailableForDownload(update, requiresElevation));
			}
		} catch (err) {
			this.logService.error('update#checkForUpdateNoDownload - failed to check for update', err);

			if (this.state === check) {
				this.setState(State.Idle(UpdateType.Archive));
			}
		}
	}

	private onUpdateAvailable(): void {
		this.logService.trace('update#onUpdateAvailable - Electron autoUpdater reported update available');

		if (this.state.type !== StateType.CheckingForUpdates && this.state.type !== StateType.Overwriting) {
			return;
		}

		this.activeDownload = {
			downloadId: generateUuid(),
			earlyStaging: this.pendingCheckEarlyStaging ?? this.isEarlyStagingEnabled(),
			isOverwrite: this._overwrite,
			startMonotonicMs: performance.now(),
			startWallMs: Date.now(),
		};
		this.telemetryService.publicLog2<DownloadEvent, DownloadClassification>('update:downloadStarted', {
			downloadId: this.activeDownload.downloadId,
			earlyStaging: this.activeDownload.earlyStaging,
			isOverwrite: this.activeDownload.isOverwrite,
		});
		this.setState(State.Downloading(this.state.type === StateType.Overwriting ? this.state.update : undefined, this.state.explicit, this._overwrite));
	}

	private onUpdateDownloaded(update: IUpdate): void {
		if (this.state.type !== StateType.Downloading) {
			return;
		}

		const download = this.activeDownload;
		this.readyEarlyStaging = download?.earlyStaging ?? this.pendingCheckEarlyStaging ?? this.isEarlyStagingEnabled();

		this.setState(State.Downloaded(update, this.state.explicit, this._overwrite));
		this.logService.info(`Update downloaded: ${JSON.stringify(update)}`);

		this.setState(State.Ready(update, this.state.explicit, this._overwrite));
		if (download) {
			this.telemetryService.publicLog2<DownloadEvent, DownloadClassification>('update:downloadReady', {
				downloadId: download.downloadId,
				earlyStaging: download.earlyStaging,
				isOverwrite: download.isOverwrite,
				durationMs: Math.max(0, Math.round(performance.now() - download.startMonotonicMs)),
			});
		}
	}

	private onUpdateNotAvailable(): void {
		this.logService.trace('update#onUpdateNotAvailable - Electron autoUpdater reported no update available');

		if (this.state.type !== StateType.CheckingForUpdates) {
			return;
		}

		const notAvailable = this.state.explicit;
		this.setState(State.Idle(UpdateType.Archive, undefined, notAvailable || undefined));
	}

	protected override async doDownloadUpdate(): Promise<void> {
		// The feed must be relative to the running build, not the update we just found.
		await this.doCheckForUpdates(true);
	}

	protected override doQuitAndInstall(options?: IQuitAndInstallOptions): void {
		// TODO(deepak1556): in Squirrel.Mac, (1) pass `options?.relaunchInBackground` so ShipIt
		// launches with `NSWorkspaceLaunchWithoutActivation`, and (2) extend ShipIt's `Updating`
		// IOPMAssertion transaction to cover the helper spawn so the sleep assertion is tied to
		// the exact install+relaunch lifetime without external timers.
		this.logService.trace('update#quitAndInstall(): running raw#quitAndInstall()', { unattended: options?.unattended, relaunchInBackground: options?.relaunchInBackground });
		try {
			this.host.quitAndInstall();
		} catch (e) {
			this.logService.error('update#quitAndInstall(): host.quitAndInstall() failed', e);
			this.telemetryService.publicLog2<UpdateErrorEvent, UpdateErrorClassification>('update:error', {
				messageHash: String(hash(String(e))),
				state: StateType.Restarting,
				earlyStaging: this.pendingRestart?.earlyStaging,
			});
			this.abortPendingRestart('hostError');
		}
	}
}
