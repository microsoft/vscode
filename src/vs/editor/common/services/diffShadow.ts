/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../base/common/lifecycle.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { ExternalLinesDiffComputer, getLoadedExternalDiffComputer } from '../diff/externalLinesDiffComputer.js';
import { IChange } from '../diff/legacyLinesDiffComputer.js';
import { ILinesDiffComputer } from '../diff/linesDiffComputer.js';

/*
 * Shadow runs compare a diff caller's current algorithm with its `@vscode/diff` candidate.
 * The worker measures the current algorithm while computing the real result, returns that result,
 * and runs the candidate on the same input later. See https://github.com/microsoft/vscode/issues/348904.
 */

export type DiffShadowCaller = 'dirtyDiff' | 'minimalEdits';

/**
 * Timings and edit statistics of one shadow run. Contains no text.
 */
export interface IDiffShadowMeasurement {
	readonly caller: DiffShadowCaller;
	readonly currentMs: number;
	readonly candidateMs: number;
	/** Length of the original text, summed over all diffed edits for `minimalEdits`. */
	readonly originalLength: number;
	/** Length of the modified text, summed over all diffed edits for `minimalEdits`. */
	readonly modifiedLength: number;
	/** Number of diffs computed: 1 for `dirtyDiff`, the number of diffed edits for `minimalEdits`. */
	readonly diffCount: number;
	readonly currentChanges: number;
	readonly candidateChanges: number;
	/** Removed plus inserted characters. For `dirtyDiff`, the characters of the changed lines. */
	readonly changedCharsCurrent: number;
	readonly changedCharsCandidate: number;
	readonly candidateTimedOut: boolean;
	readonly candidateError: boolean;
	readonly wasm: boolean;
}

/**
 * Budgets of the worker side. Sample rates and per-session caps are in `diffShadowTelemetry.ts`.
 */
export const diffShadowLimits = {
	/** Skip inputs whose original and modified texts are longer than this in total. */
	maxInputLength: 100_000,
	/** Skip if the current algorithm took longer than this, so slow cases do not get slower. */
	maxCurrentMs: 200,
	/** Time limit of the candidate, for all diffs of one shadow run together. */
	candidateMaxComputationTimeMs: 250,
	/** Delay after the real result is returned, so that follow-up worker requests go first. */
	delayMs: 1000,
	/** At most this many measurements wait in the worker. */
	maxPending: 4,
};

export interface IDiffShadowStringDiff {
	readonly changes: number;
	readonly changedChars: number;
	readonly hitTimeout: boolean;
}

/**
 * The `@vscode/diff` implementation that a shadow run measures.
 */
export interface IDiffShadowCandidate {
	readonly wasm: boolean;
	readonly linesDiffComputer: ILinesDiffComputer;
	computeStringDiff(original: string, modified: string, maxComputationTimeMs: number): IDiffShadowStringDiff;
}

/**
 * The candidate only exists if a diff already loaded `@vscode/diff`; measuring never loads it.
 * Prefers wasm, and falls back to the TypeScript backend that is used where wasm cannot be loaded.
 */
export function getLoadedDiffShadowCandidate(): IDiffShadowCandidate | undefined {
	for (const wasm of [true, false]) {
		const computer = getLoadedExternalDiffComputer(wasm);
		if (computer) {
			return {
				wasm,
				linesDiffComputer: new ExternalLinesDiffComputer(computer),
				computeStringDiff: (original, modified, maxComputationTimeMs) => {
					const result = computer.computeDiff(original, modified, { maxComputationTimeMs, computeMoves: false, extendToSubwords: false });
					let changedChars = 0;
					for (const r of result.edits.replacements) {
						changedChars += r.range.endExclusive - r.range.start + r.newText.length;
					}
					return { changes: result.edits.replacements.length, changedChars, hitTimeout: result.hitTimeout };
				},
			};
		}
	}
	return undefined;
}

export interface IDirtyDiffShadowInput {
	readonly originalLines: string[];
	readonly modifiedLines: string[];
	readonly ignoreTrimWhitespace: boolean;
	readonly currentMs: number;
	readonly currentChanges: readonly IChange[];
}

export interface IMinimalEditsShadowInput {
	readonly diffs: readonly { readonly original: string; readonly modified: string }[];
	readonly currentMs: number;
	readonly currentChanges: number;
	readonly changedCharsCurrent: number;
}

/**
 * Accumulates the current algorithm's result for a `minimalEdits` shadow run.
 */
export class MinimalEditsShadowRecorder {
	private readonly _diffs: { original: string; modified: string }[] = [];
	private readonly _stopWatch = StopWatch.create();
	private _currentMs = 0;
	private _currentChanges = 0;
	private _changedChars = 0;

	measure<T extends readonly { readonly originalLength: number; readonly modifiedLength: number }[]>(original: string, modified: string, diff: () => T): T {
		this._stopWatch.reset();
		const changes = diff();
		this._currentMs += this._stopWatch.elapsed();
		this._diffs.push({ original, modified });
		this._currentChanges += changes.length;
		for (const c of changes) {
			this._changedChars += c.originalLength + c.modifiedLength;
		}
		return changes;
	}

	toInput(): IMinimalEditsShadowInput {
		return { diffs: this._diffs, currentMs: this._currentMs, currentChanges: this._currentChanges, changedCharsCurrent: this._changedChars };
	}
}

/**
 * Runs candidates in the worker after the real results were returned, and holds the measurements until taken.
 */
export class DiffShadowRuns implements IDisposable {
	private readonly _pending = new Map<number, Promise<IDiffShadowMeasurement | undefined>>();
	private readonly _cancellations = new Set<() => void>();

	constructor(
		private readonly _getCandidate: () => IDiffShadowCandidate | undefined,
	) { }

	scheduleDirtyDiff(id: number, input: IDirtyDiffShadowInput): void {
		const originalLength = totalLength(input.originalLines);
		const modifiedLength = totalLength(input.modifiedLines);
		this._schedule(id, originalLength + modifiedLength, input.currentMs, () => {
			let changedCharsCurrent = 0;
			for (const c of input.currentChanges) {
				changedCharsCurrent += linesLength(input.originalLines, c.originalStartLineNumber, c.originalEndLineNumber === 0 ? c.originalStartLineNumber : c.originalEndLineNumber + 1);
				changedCharsCurrent += linesLength(input.modifiedLines, c.modifiedStartLineNumber, c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber : c.modifiedEndLineNumber + 1);
			}
			return { caller: 'dirtyDiff', currentMs: input.currentMs, originalLength, modifiedLength, diffCount: 1, currentChanges: input.currentChanges.length, changedCharsCurrent };
		}, candidate => {
			const sw = StopWatch.create();
			const result = candidate.linesDiffComputer.computeDiff(input.originalLines, input.modifiedLines, {
				ignoreTrimWhitespace: input.ignoreTrimWhitespace,
				maxComputationTimeMs: diffShadowLimits.candidateMaxComputationTimeMs,
				computeMoves: false,
				extendToSubwords: false,
			});
			const candidateMs = sw.elapsed();
			let changedCharsCandidate = 0;
			for (const c of result.changes) {
				changedCharsCandidate += linesLength(input.originalLines, c.original.startLineNumber, c.original.endLineNumberExclusive);
				changedCharsCandidate += linesLength(input.modifiedLines, c.modified.startLineNumber, c.modified.endLineNumberExclusive);
			}
			return { candidateMs, candidateChanges: result.changes.length, changedCharsCandidate, candidateTimedOut: result.hitTimeout };
		});
	}

	scheduleMinimalEdits(id: number, input: IMinimalEditsShadowInput): void {
		if (input.diffs.length === 0) {
			return;
		}
		let originalLength = 0;
		let modifiedLength = 0;
		for (const d of input.diffs) {
			originalLength += d.original.length;
			modifiedLength += d.modified.length;
		}
		this._schedule(id, originalLength + modifiedLength, input.currentMs, () => ({
			caller: 'minimalEdits', currentMs: input.currentMs, originalLength, modifiedLength, diffCount: input.diffs.length, currentChanges: input.currentChanges, changedCharsCurrent: input.changedCharsCurrent,
		}), candidate => {
			const sw = StopWatch.create();
			let candidateChanges = 0;
			let changedCharsCandidate = 0;
			let candidateTimedOut = false;
			for (const d of input.diffs) {
				const remainingMs = diffShadowLimits.candidateMaxComputationTimeMs - sw.elapsed();
				if (remainingMs <= 0) {
					candidateTimedOut = true;
					break;
				}
				const result = candidate.computeStringDiff(d.original, d.modified, remainingMs);
				candidateChanges += result.changes;
				changedCharsCandidate += result.changedChars;
				candidateTimedOut ||= result.hitTimeout;
			}
			return { candidateMs: sw.elapsed(), candidateChanges, changedCharsCandidate, candidateTimedOut };
		});
	}

	/**
	 * Resolves once the candidate ran, or with `undefined` if the shadow run was skipped.
	 */
	take(id: number): Promise<IDiffShadowMeasurement | undefined> {
		const measurement = this._pending.get(id);
		this._pending.delete(id);
		return measurement ?? Promise.resolve(undefined);
	}

	dispose(): void {
		for (const cancel of [...this._cancellations]) {
			cancel();
		}
		this._pending.clear();
	}

	private _schedule(id: number, inputLength: number, currentMs: number, getCurrent: () => ICurrentResult, runCandidate: (candidate: IDiffShadowCandidate) => ICandidateResult): void {
		if (inputLength > diffShadowLimits.maxInputLength || currentMs > diffShadowLimits.maxCurrentMs || this._pending.size >= diffShadowLimits.maxPending) {
			return;
		}
		const candidate = this._getCandidate();
		if (!candidate) {
			return;
		}
		this._pending.set(id, new Promise(resolve => {
			const cancel = () => {
				clearTimeout(handle);
				this._cancellations.delete(cancel);
				resolve(undefined);
			};
			const handle = setTimeout(() => {
				this._cancellations.delete(cancel);
				const current = getCurrent();
				let result: ICandidateResult & { candidateError: boolean };
				try {
					result = { ...runCandidate(candidate), candidateError: false };
				} catch {
					// Error messages could contain user content, so only report that there was one.
					result = { candidateMs: -1, candidateChanges: -1, changedCharsCandidate: -1, candidateTimedOut: false, candidateError: true };
				}
				resolve({ ...current, ...result, wasm: candidate.wasm });
			}, diffShadowLimits.delayMs);
			this._cancellations.add(cancel);
		}));
	}
}

type ICurrentResult = Pick<IDiffShadowMeasurement, 'caller' | 'currentMs' | 'originalLength' | 'modifiedLength' | 'diffCount' | 'currentChanges' | 'changedCharsCurrent'>;
type ICandidateResult = Pick<IDiffShadowMeasurement, 'candidateMs' | 'candidateChanges' | 'changedCharsCandidate' | 'candidateTimedOut'>;

function totalLength(lines: readonly string[]): number {
	let length = 0;
	for (const line of lines) {
		length += line.length + 1;
	}
	return length;
}

/** Characters of lines `[startLineNumber, endLineNumberExclusive)`, each including its line break. */
function linesLength(lines: readonly string[], startLineNumber: number, endLineNumberExclusive: number): number {
	let length = 0;
	for (let i = startLineNumber; i < endLineNumberExclusive && i <= lines.length; i++) {
		length += lines[i - 1].length + 1;
	}
	return length;
}
