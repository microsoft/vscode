/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { EditArcTracker, IArcTextEdit } from '../../../base/common/editArcTracker.js';
import { logExperimentTrigger } from './experimentTrigger.js';
import { ITelemetryService, TelemetryLevel } from './telemetry.js';

export const arcDiffTreatment = 'editTelemetry.arcRawWasm';

export interface IArcDiffRun {
	readonly sampled: boolean;
	readonly start: number;
}

export function beginArcDiff(telemetry: ITelemetryService, assigned: boolean | undefined, initial: boolean, random = Math.random): IArcDiffRun | undefined {
	if (assigned === undefined || telemetry.telemetryLevel !== TelemetryLevel.USAGE) {
		return undefined;
	}
	logExperimentTrigger(telemetry, arcDiffTreatment);
	return assigned ? { sampled: initial && random() < 0.01, start: performance.now() } : undefined;
}

type DiffStatus = {
	phase: 'initial' | 'reconcile' | 'review' | 'shadow';
	outcome: 'wasm' | 'fallback' | 'timeout' | 'error' | 'busy' | 'stale' | 'oversize' | 'complete';
	durationMs: number;
	sampled: boolean;
};

type DiffClassification = {
	owner: 'hediet';
	comment: 'Measures actual ARC diff execution and bounded comparison work.';
	phase: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Caller or comparison work.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Backend, failure or skip reason.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Elapsed milliseconds.' };
	sampled: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Selected for paired comparison.' };
};

export function reportArcDiff(telemetry: ITelemetryService, run: IArcDiffRun, phase: DiffStatus['phase'], outcome: DiffStatus['outcome']): void {
	telemetry.publicLog2<DiffStatus, DiffClassification>('editTelemetry.arcDiff', { phase, outcome, durationMs: performance.now() - run.start, sampled: run.sampled });
}

type Pair = { timeDelayMs: number; arc: number; originalCharCount: number; controlArc: number; controlOriginalCharCount: number };
type PairClassification = {
	owner: 'hediet';
	comment: 'Paired production and built-in ARC measurements on identical edit histories.';
	timeDelayMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Scheduled observation delay.' };
	arc: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Production retained characters.' };
	originalCharCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Production original characters.' };
	controlArc: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Built-in retained characters.' };
	controlOriginalCharCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Built-in original characters.' };
};

/** Replay snapshots in production order without waiting on comparison work in the production queue. */
export class ArcShadow {
	private static _pending = 0;
	private _tail = Promise.resolve();
	private _tracker: EditArcTracker | undefined;
	private _dropped = false;

	constructor(
		private readonly _telemetry: ITelemetryService,
		private readonly _enabled: () => boolean,
	) { }

	update(before: string, after: string, compute: () => Promise<IArcTextEdit | undefined>): void {
		if (before.length + after.length > 256 * 1024) {
			this._drop('oversize');
			return;
		}
		this._queue(async () => {
			const start = performance.now();
			const edit = await compute();
			if (this._dropped || !this._enabled() || this._telemetry.telemetryLevel !== TelemetryLevel.USAGE || performance.now() - start > 1000) {
				this._drop('stale', start);
				return;
			}
			if (!edit) {
				this._drop('timeout', start);
				return;
			}
			if (this._tracker) {
				this._tracker.handleEdits(edit);
			} else {
				this._tracker = new EditArcTracker(before, edit);
			}
			reportArcDiff(this._telemetry, { sampled: true, start }, 'shadow', 'complete');
		});
	}

	sample(timeDelayMs: number, arc: number, originalCharCount: number): void {
		this._queue(async () => {
			if (this._tracker) {
				this._telemetry.publicLog2<Pair, PairClassification>('editTelemetry.arcDiffPair', {
					timeDelayMs, arc, originalCharCount,
					controlArc: this._tracker.getAcceptedRestrainedCharactersCount(),
					controlOriginalCharCount: this._tracker.getOriginalCharacterCount(),
				});
			}
		});
	}

	private _drop(reason: DiffStatus['outcome'], start = performance.now()): void {
		if (!this._dropped) {
			this._dropped = true;
			this._tracker = undefined;
			reportArcDiff(this._telemetry, { sampled: true, start }, 'shadow', reason);
		}
	}

	private _queue(work: () => Promise<void>): void {
		if (this._dropped) {
			return;
		}
		// Bound retained snapshots across all reporters, not just per resource.
		if (ArcShadow._pending >= 8) {
			this._drop('busy');
			return;
		}
		ArcShadow._pending++;
		const queued = performance.now();
		this._tail = this._tail.then(async () => {
			if (this._dropped || !this._enabled() || this._telemetry.telemetryLevel !== TelemetryLevel.USAGE || performance.now() - queued > 1000) {
				this._drop('stale', queued);
				return;
			}
			await work();
		}).catch(() => this._drop('error', queued)).finally(() => ArcShadow._pending--);
	}
}
