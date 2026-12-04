/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import { logSettingExperimentTrigger } from '../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService, TelemetryLevel } from '../../../platform/telemetry/common/telemetry.js';
import { DiffCaller, IDiffAlgorithmOptions, IDiffTiming } from '../../common/services/diffTiming.js';
import { ITextResourceConfigurationService } from '../../common/services/textResourceConfiguration.js';

/**
 * Experiment-controlled settings that switch a caller from its old diff algorithm to `@vscode/diff`.
 * Registered in `editorConfigurationSchema.ts`.
 */
export const diffPackageSettingIds: Readonly<Record<DiffCaller, string>> = {
	dirtyDiff: 'editor.dirtyDiff.useDiffPackage',
	minimalEdits: 'editor.minimalEdits.useDiffPackage',
};

export interface IDiffTimingSamplingOptions {
	/** Probability that a call is measured. */
	readonly sampleRate: Readonly<Record<DiffCaller, number>>;
	/** Measured calls per caller and session. */
	readonly maxPerSession: number;
	/** Minimum time between two measured calls, of any caller. */
	readonly minIntervalMs: number;
}

/**
 * `minimalEdits` runs on every format, bulk edit and chat edit, so it is sampled rarely.
 * `dirtyDiff` only runs for "Format Modified Lines". The same rates apply in every experiment arm.
 */
export const defaultDiffTimingSamplingOptions: IDiffTimingSamplingOptions = {
	sampleRate: { dirtyDiff: 0.2, minimalEdits: 0.01 },
	maxPerSession: 10,
	minIntervalMs: 30_000,
};

/**
 * Decides which calls are measured. Costs a counter check and a random number per call.
 */
export class DiffTimingSampler {
	private readonly _measured = new Map<DiffCaller, number>();
	private _lastStart: number | undefined;
	private _nextId = 0;

	constructor(
		private readonly _options: IDiffTimingSamplingOptions = defaultDiffTimingSamplingOptions,
		private readonly _random: () => number = Math.random,
		private readonly _now: () => number = Date.now,
	) { }

	/**
	 * Returns a measure id if the call should be measured.
	 */
	tryStart(caller: DiffCaller): number | undefined {
		const measured = this._measured.get(caller) ?? 0;
		if (measured >= this._options.maxPerSession) {
			return undefined;
		}
		if (this._random() >= this._options.sampleRate[caller]) {
			return undefined;
		}
		const now = this._now();
		if (this._lastStart !== undefined && now - this._lastStart < this._options.minIntervalMs) {
			return undefined;
		}
		this._lastStart = now;
		this._measured.set(caller, measured + 1);
		return this._nextId++;
	}
}

type DiffTimingEvent = IDiffTiming & { totalMs: number };

type DiffTimingClassification = {
	owner: 'hediet';
	comment: 'Timing of a sample of diffs of callers that an experiment switches from their old diff algorithm to @vscode/diff, to decide whether they can switch.';
	caller: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Which diff caller was measured: dirtyDiff (Format Modified Lines) or minimalEdits (formatting and other edits).' };
	algorithm: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The algorithm that computed the diff: legacy or package (@vscode/diff).' };
	totalMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time from the request on the main thread until the worker returned the result, in milliseconds.' };
	computeMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time of the diff computation in the worker, in milliseconds.' };
	loadMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time waiting for @vscode/diff to load, in milliseconds. 0 if it was loaded already or not used.' };
	originalLength: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Length of the original text in characters.' };
	modifiedLength: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Length of the modified text in characters.' };
	diffCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of diffs computed in this call (edits for minimalEdits).' };
	changes: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of changes found.' };
	changedChars: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Removed plus inserted characters of the changes (characters of changed lines for dirtyDiff).' };
	timedOut: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the diff hit its time limit.' };
	packageFailed: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether @vscode/diff was requested but failed to load or compute, so the old algorithm was used.' };
	wasm: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the diff used the wasm backend of @vscode/diff.' };
};

/**
 * Chooses the diff algorithm of a call and reports the timings of sampled calls.
 */
export class DiffAlgorithmRollout {
	constructor(
		private readonly _configurationService: ITextResourceConfigurationService,
		private readonly _telemetryService: ITelemetryService,
		private readonly _sampler: DiffTimingSampler = new DiffTimingSampler(),
	) { }

	start(caller: DiffCaller, resource: URI): IDiffAlgorithmOptions {
		const settingId = diffPackageSettingIds[caller];
		logSettingExperimentTrigger(this._telemetryService, settingId);
		const usePackage = this._configurationService.getValue<boolean>(resource, settingId) === true;
		// Without usage telemetry the event would be dropped, so do not measure.
		const measureId = this._telemetryService.telemetryLevel >= TelemetryLevel.USAGE ? this._sampler.tryStart(caller) : undefined;
		return { usePackage, measureId };
	}

	report(timing: IDiffTiming | undefined, totalMs: number): void {
		if (!timing) {
			return;
		}
		this._telemetryService.publicLog2<DiffTimingEvent, DiffTimingClassification>('editorWorker.diffTiming', {
			caller: timing.caller,
			algorithm: timing.algorithm,
			totalMs: round(totalMs),
			computeMs: round(timing.computeMs),
			loadMs: round(timing.loadMs),
			originalLength: timing.originalLength,
			modifiedLength: timing.modifiedLength,
			diffCount: timing.diffCount,
			changes: timing.changes,
			changedChars: timing.changedChars,
			timedOut: timing.timedOut,
			packageFailed: timing.packageFailed,
			wasm: timing.wasm,
		});
	}
}

function round(ms: number): number {
	return Math.round(ms * 100) / 100;
}
