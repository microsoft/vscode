/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDiffComputer as IExternalDiffComputer } from '@vscode/diff';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { IPackageDiffComputer } from '../diff/externalLinesDiffComputer.js';
import { IChange } from '../diff/legacyLinesDiffComputer.js';

/*
 * `$computeDirtyDiff` and `$computeMoreMinimalEdits` still default to the old algorithms.
 * An experiment switches them to `@vscode/diff`, and a sample of calls in every arm reports its timing.
 * See https://github.com/microsoft/vscode/issues/348904.
 */

export type DiffCaller = 'dirtyDiff' | 'minimalEdits';

export interface IDiffAlgorithmOptions {
	/** Use `@vscode/diff` instead of the old algorithm. Falls back to the old algorithm if the package fails. */
	readonly usePackage: boolean;
	/** If set, the worker records an {@link IDiffTiming} that `$takeDiffTiming` returns. */
	readonly measureId?: number;
}

/**
 * Timing and edit statistics of one call. Contains no text.
 */
export interface IDiffTiming {
	readonly caller: DiffCaller;
	readonly algorithm: 'legacy' | 'package';
	/** Time of the diff computation in the worker, without loading the package. */
	readonly computeMs: number;
	/** Time spent waiting for `@vscode/diff` to load, 0 if it was loaded already or not used. */
	readonly loadMs: number;
	/** Length of the original text, summed over all diffed edits for `minimalEdits`. */
	readonly originalLength: number;
	/** Length of the modified text, summed over all diffed edits for `minimalEdits`. */
	readonly modifiedLength: number;
	/** Number of diffs computed: 1 for `dirtyDiff`, the number of diffed edits for `minimalEdits`. */
	readonly diffCount: number;
	readonly changes: number;
	/** Removed plus inserted characters. For `dirtyDiff`, the characters of the changed lines. */
	readonly changedChars: number;
	readonly timedOut: boolean;
	/** The package was requested, but failed to load or to compute, so the old algorithm was used. */
	readonly packageFailed: boolean;
	readonly wasm: boolean;
}

/**
 * The package diff computer requested by {@link IDiffAlgorithmOptions.usePackage}, if it loaded.
 */
export interface IResolvedPackageDiffComputer {
	readonly computer: IPackageDiffComputer | undefined;
	readonly loadMs: number;
	readonly failed: boolean;
}

export const noPackageDiffComputer: IResolvedPackageDiffComputer = { computer: undefined, loadMs: 0, failed: false };

/**
 * A change between two strings, in the shape of the old character diff's changes.
 */
export interface IStringDiffChange {
	readonly originalStart: number;
	readonly originalLength: number;
	readonly modifiedStart: number;
	readonly modifiedLength: number;
}

export function computePackageStringDiff(computer: IExternalDiffComputer, original: string, modified: string, maxComputationTimeMs: number, pretty: boolean): { changes: IStringDiffChange[]; hitTimeout: boolean } {
	const result = computer.computeDiff(original, modified, { maxComputationTimeMs, mode: pretty ? 'readable' : 'raw', computeMoves: false, extendToSubwords: false });
	const changes: IStringDiffChange[] = [];
	let delta = 0;
	for (const r of result.edits.replacements) {
		const originalLength = r.range.endExclusive - r.range.start;
		changes.push({ originalStart: r.range.start, originalLength, modifiedStart: r.range.start + delta, modifiedLength: r.newText.length });
		delta += r.newText.length - originalLength;
	}
	return { changes, hitTimeout: result.hitTimeout };
}

/**
 * Accumulates the statistics of one call. Its stopwatch starts at construction.
 */
export class DiffTimingRecorder {
	private readonly _stopWatch = StopWatch.create();
	private _originalLength = 0;
	private _modifiedLength = 0;
	private _diffCount = 0;
	private _changes = 0;
	private _changedChars = 0;

	addStringDiff(original: string, modified: string, changes: readonly IStringDiffChange[]): void {
		let changedChars = 0;
		for (const c of changes) {
			changedChars += c.originalLength + c.modifiedLength;
		}
		this._add(original.length, modified.length, changes.length, changedChars);
	}

	addLinesDiff(originalLines: readonly string[], modifiedLines: readonly string[], changes: readonly IChange[]): void {
		let changedChars = 0;
		for (const c of changes) {
			changedChars += linesLength(originalLines, c.originalStartLineNumber, c.originalEndLineNumber === 0 ? c.originalStartLineNumber : c.originalEndLineNumber + 1);
			changedChars += linesLength(modifiedLines, c.modifiedStartLineNumber, c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber : c.modifiedEndLineNumber + 1);
		}
		this._add(totalLength(originalLines), totalLength(modifiedLines), changes.length, changedChars);
	}

	finish(caller: DiffCaller, resolved: IResolvedPackageDiffComputer, packageFailed: boolean, timedOut: boolean): IDiffTiming {
		const usedPackage = resolved.computer !== undefined && !packageFailed;
		return {
			caller,
			algorithm: usedPackage ? 'package' : 'legacy',
			computeMs: this._stopWatch.elapsed(),
			loadMs: resolved.loadMs,
			originalLength: this._originalLength,
			modifiedLength: this._modifiedLength,
			diffCount: this._diffCount,
			changes: this._changes,
			changedChars: this._changedChars,
			timedOut,
			packageFailed,
			wasm: usedPackage && resolved.computer.wasm,
		};
	}

	private _add(originalLength: number, modifiedLength: number, changes: number, changedChars: number): void {
		this._originalLength += originalLength;
		this._modifiedLength += modifiedLength;
		this._diffCount++;
		this._changes += changes;
		this._changedChars += changedChars;
	}
}

/**
 * Holds the timings of measured calls until the main thread takes them, right after the call returned.
 */
export class DiffTimings {
	private static readonly _maxSize = 16;
	private readonly _timings = new Map<number, IDiffTiming>();

	set(id: number, timing: IDiffTiming): void {
		if (this._timings.size >= DiffTimings._maxSize) {
			this._timings.delete(this._timings.keys().next().value!);
		}
		this._timings.set(id, timing);
	}

	take(id: number): IDiffTiming | undefined {
		const timing = this._timings.get(id);
		this._timings.delete(id);
		return timing;
	}
}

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
