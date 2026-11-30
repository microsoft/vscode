/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITelemetryService, TelemetryLevel } from '../../../platform/telemetry/common/telemetry.js';
import { DiffShadowCaller, IDiffShadowMeasurement } from '../../common/services/diffShadow.js';

export interface IDiffShadowSamplingOptions {
	/** Probability that a call is shadowed. */
	readonly sampleRate: Readonly<Record<DiffShadowCaller, number>>;
	/** Shadow runs reported per caller and session. */
	readonly maxRunsPerSession: number;
	/** Minimum time between two shadow runs, of any caller. */
	readonly minIntervalMs: number;
}

/**
 * `minimalEdits` runs on every format, bulk edit and chat edit, so it is sampled rarely.
 * `dirtyDiff` only runs for "Format Modified Lines".
 */
export const defaultDiffShadowSamplingOptions: IDiffShadowSamplingOptions = {
	sampleRate: { dirtyDiff: 0.2, minimalEdits: 0.01 },
	maxRunsPerSession: 10,
	minIntervalMs: 30_000,
};

/**
 * Decides which calls get a shadow run. Costs a counter check and a random number per call.
 */
export class DiffShadowSampler {
	private readonly _reportedRuns = new Map<DiffShadowCaller, number>();
	private _lastStart: number | undefined;
	private _nextId = 0;

	constructor(
		private readonly _options: IDiffShadowSamplingOptions = defaultDiffShadowSamplingOptions,
		private readonly _random: () => number = Math.random,
		private readonly _now: () => number = Date.now,
	) { }

	/**
	 * Returns a shadow id if the call should be shadowed.
	 */
	tryStart(caller: DiffShadowCaller): number | undefined {
		if ((this._reportedRuns.get(caller) ?? 0) >= this._options.maxRunsPerSession) {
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
		return this._nextId++;
	}

	/**
	 * Only reported runs count towards the cap: the worker skips runs, e.g. while `@vscode/diff` is not loaded.
	 */
	recordReported(caller: DiffShadowCaller): void {
		this._reportedRuns.set(caller, (this._reportedRuns.get(caller) ?? 0) + 1);
	}
}

type DiffShadowEvent = IDiffShadowMeasurement;

type DiffShadowClassification = {
	owner: 'hediet';
	comment: 'Compares the current diff algorithm of a caller with the @vscode/diff candidate on a sample of inputs, to decide whether the caller can switch.';
	caller: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Which diff caller was shadowed: dirtyDiff (Format Modified Lines) or minimalEdits (formatting and other edits).' };
	currentMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time of the current algorithm in milliseconds.' };
	candidateMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time of the @vscode/diff candidate in milliseconds, -1 on error.' };
	originalLength: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Length of the original text in characters.' };
	modifiedLength: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Length of the modified text in characters.' };
	diffCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of diffs computed in this run (edits for minimalEdits).' };
	currentChanges: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of changes found by the current algorithm.' };
	candidateChanges: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of changes found by the candidate, -1 on error.' };
	changedCharsCurrent: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Removed plus inserted characters of the current changes (characters of changed lines for dirtyDiff).' };
	changedCharsCandidate: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Removed plus inserted characters of the candidate changes (characters of changed lines for dirtyDiff), -1 on error.' };
	candidateTimedOut: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the candidate hit its time limit.' };
	candidateError: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the candidate threw.' };
	wasm: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the candidate used the wasm backend of @vscode/diff.' };
};

/**
 * Samples diff calls for shadow runs and reports their measurements.
 */
export class DiffShadowTelemetry {
	constructor(
		private readonly _telemetryService: ITelemetryService,
		private readonly _sampler: DiffShadowSampler = new DiffShadowSampler(),
	) { }

	tryStart(caller: DiffShadowCaller): number | undefined {
		// The event would be dropped, so do not spend worker time on it.
		if (this._telemetryService.telemetryLevel < TelemetryLevel.USAGE) {
			return undefined;
		}
		return this._sampler.tryStart(caller);
	}

	async report(measurement: Promise<IDiffShadowMeasurement | undefined>): Promise<void> {
		let m: IDiffShadowMeasurement | undefined;
		try {
			m = await measurement;
		} catch {
			return; // e.g. the worker was stopped
		}
		if (!m) {
			return;
		}
		this._sampler.recordReported(m.caller);
		this._telemetryService.publicLog2<DiffShadowEvent, DiffShadowClassification>('editorWorker.diffShadow', {
			caller: m.caller,
			currentMs: round(m.currentMs),
			candidateMs: round(m.candidateMs),
			originalLength: m.originalLength,
			modifiedLength: m.modifiedLength,
			diffCount: m.diffCount,
			currentChanges: m.currentChanges,
			candidateChanges: m.candidateChanges,
			changedCharsCurrent: m.changedCharsCurrent,
			changedCharsCandidate: m.changedCharsCandidate,
			candidateTimedOut: m.candidateTimedOut,
			candidateError: m.candidateError,
			wasm: m.wasm,
		});
	}
}

function round(ms: number): number {
	return Math.round(ms * 100) / 100;
}
