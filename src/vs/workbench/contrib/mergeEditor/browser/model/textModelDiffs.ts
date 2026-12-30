/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compareBy, numberComparator } from '../../../../../base/common/arrays.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { BugIndicatingError } from '../../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { DetailedLineRangeMapping } from './mapping.js';
import { LineRangeEdit } from './editing.js';
import { MergeEditorLineRange } from './lineRange.js';
import { ModifiedBaseRange } from './modifiedBaseRange.js';
import { ReentrancyBarrier } from '../../../../../base/common/controlFlow.js';
import { IMergeDiffComputer } from './diffComputer.js';
import { autorun, IObservableWithChange, IReader, ITransaction, observableSignal, observableValue, transaction } from '../../../../../base/common/observable.js';
import { UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';

export class TextModelDiffs extends Disposable {
	private _recomputeCount = 0;
	private readonly _state = observableValue<TextModelDiffState, TextModelDiffChangeReason>(this, TextModelDiffState.initializing);
	private readonly _diffs = observableValue<DetailedLineRangeMapping[], TextModelDiffChangeReason>(this, []);

	private readonly _barrier = new ReentrancyBarrier();
	private _isDisposed = false;

	public get isApplyingChange() {
		return this._barrier.isOccupied;
	}

	constructor(
		private readonly baseTextModel: ITextModel,
		private readonly textModel: ITextModel,
		private readonly diffComputer: IMergeDiffComputer,
	) {
		super();

		const recomputeSignal = observableSignal('recompute');

		this._register(autorun(reader => {
			/** @description Update diff state */
			recomputeSignal.read(reader);
			this._recompute(reader);
		}));

		this._register(
			baseTextModel.onDidChangeContent(
				this._barrier.makeExclusiveOrSkip(() => {
					recomputeSignal.trigger(undefined);
				})
			)
		);
		this._register(
			textModel.onDidChangeContent(
				this._barrier.makeExclusiveOrSkip(() => {
					recomputeSignal.trigger(undefined);
				})
			)
		);
		this._register(toDisposable(() => {
			this._isDisposed = true;
		}));
	}

	public get state(): IObservableWithChange<TextModelDiffState, TextModelDiffChangeReason> {
		return this._state;
	}

	/**
	 * Diffs from base to input.
	*/
	public get diffs(): IObservableWithChange<DetailedLineRangeMapping[], TextModelDiffChangeReason> {
		return this._diffs;
	}

	private _isInitializing = true;

	private _recompute(reader: IReader): void {
		this._recomputeCount++;
		const currentRecomputeIdx = this._recomputeCount;

		if (this._state.get() === TextModelDiffState.initializing) {
			this._isInitializing = true;
		}

		transaction(tx => {
			/** @description Starting Diff Computation. */
			this._state.set(
				this._isInitializing ? TextModelDiffState.initializing : TextModelDiffState.updating,
				tx,
				TextModelDiffChangeReason.other
			);
		});

		const result = this.diffComputer.computeDiff(this.baseTextModel, this.textModel, reader);

		result.then((result) => {
			if (this._isDisposed) {
				return;
			}

			if (currentRecomputeIdx !== this._recomputeCount) {
				// There is a newer recompute call
				return;
			}

			transaction(tx => {
				/** @description Completed Diff Computation */
				if (result.diffs) {
					this._state.set(TextModelDiffState.upToDate, tx, TextModelDiffChangeReason.textChange);
					this._diffs.set(result.diffs, tx, TextModelDiffChangeReason.textChange);
				} else {
					this._state.set(TextModelDiffState.error, tx, TextModelDiffChangeReason.textChange);
				}
				this._isInitializing = false;
			});
		});
	}

	private ensureUpToDate(): void {
		if (this.state.get() !== TextModelDiffState.upToDate) {
			throw new BugIndicatingError('Cannot remove diffs when the model is not up to date');
		}
	}

	public removeDiffs(diffToRemoves: DetailedLineRangeMapping[], transaction: ITransaction | undefined, group?: UndoRedoGroup): void {
		this.ensureUpToDate();

		diffToRemoves.sort(compareBy((d) => d.inputRange.startLineNumber, numberComparator));
		diffToRemoves.reverse(); // process from bottom of document upward

		const diffs = this._diffs.get();

		// Validate all diffs-to-remove exist using Set for O(1) lookup
		const toRemoveSet = new Set(diffToRemoves);
		if (toRemoveSet.size !== diffToRemoves.length) {
			throw new BugIndicatingError(); // duplicate entries
		}
		const diffsSet = new Set(diffs);
		for (const d of diffToRemoves) {
			if (!diffsSet.has(d)) {
				throw new BugIndicatingError();
			}
		}

		// Apply text model edits in reverse document order (bottom-up, safe for line shifting)
		for (const diffToRemove of diffToRemoves) {
			this._barrier.runExclusivelyOrThrow(() => {
				const edits = diffToRemove.getReverseLineEdit().toEdits(this.textModel.getLineCount());
				this.textModel.pushEditOperations(null, edits, () => null, group);
			});
		}

		// Single forward pass: accumulate delta from removed diffs above, apply to remaining diffs below
		let cumulativeDelta = 0;
		const newDiffs: DetailedLineRangeMapping[] = [];

		for (const d of diffs) {
			if (toRemoveSet.has(d)) {
				cumulativeDelta += d.inputRange.length - d.outputRange.length;
			} else {
				newDiffs.push(cumulativeDelta !== 0 ? d.addOutputLineDelta(cumulativeDelta) : d);
			}
		}

		this._diffs.set(newDiffs, transaction, TextModelDiffChangeReason.other);
	}

	/**
	 * Edit must be conflict free.
	 */
	public applyEditRelativeToOriginal(edit: LineRangeEdit, transaction: ITransaction | undefined, group?: UndoRedoGroup): void {
		this.ensureUpToDate();

		const editMapping = new DetailedLineRangeMapping(
			edit.range,
			this.baseTextModel,
			MergeEditorLineRange.fromLength(edit.range.startLineNumber, edit.newLines.length),
			this.textModel
		);

		let firstAfter = false;
		let delta = 0;
		const newDiffs = new Array<DetailedLineRangeMapping>();
		for (const diff of this.diffs.get()) {
			if (diff.inputRange.intersectsOrTouches(edit.range)) {
				throw new BugIndicatingError('Edit must be conflict free.');
			} else if (diff.inputRange.isAfter(edit.range)) {
				if (!firstAfter) {
					firstAfter = true;
					newDiffs.push(editMapping.addOutputLineDelta(delta));
				}

				newDiffs.push(diff.addOutputLineDelta(edit.newLines.length - edit.range.length));
			} else {
				newDiffs.push(diff);
			}

			if (!firstAfter) {
				delta += diff.outputRange.length - diff.inputRange.length;
			}
		}

		if (!firstAfter) {
			firstAfter = true;
			newDiffs.push(editMapping.addOutputLineDelta(delta));
		}

		this._barrier.runExclusivelyOrThrow(() => {
			const edits = new LineRangeEdit(edit.range.delta(delta), edit.newLines).toEdits(this.textModel.getLineCount());
			this.textModel.pushEditOperations(null, edits, () => null, group);
		});
		this._diffs.set(newDiffs, transaction, TextModelDiffChangeReason.other);
	}

	public findTouchingDiffs(baseRange: MergeEditorLineRange): DetailedLineRangeMapping[] {
		return this.diffs.get().filter(d => d.inputRange.intersectsOrTouches(baseRange));
	}

	private getResultLine(lineNumber: number, reader?: IReader): number | DetailedLineRangeMapping {
		const diffs = reader ? this.diffs.read(reader) : this.diffs.get();
		// A line exactly on the end boundary still belongs to that change.
		const index = findFirstIdxMonotonousOrArrLen(diffs, d => d.inputRange.endLineNumberExclusive >= lineNumber);
		if (index < diffs.length && diffs[index].inputRange.startLineNumber <= lineNumber) {
			return diffs[index];
		}
		return lineNumber + (diffs[index - 1]?.resultingDeltaFromOriginalToModified ?? 0);
	}

	private crossesBoundary(diff: number | DetailedLineRangeMapping, range: MergeEditorLineRange, tracked: MergeEditorLineRange | undefined): boolean {
		// A neighboring insertion can be absorbed into the same diff after an
		// accept. Check both the base and the tracked result boundaries.
		return typeof diff !== 'number' && (!range.containsRange(diff.inputRange)
			|| (tracked !== undefined && !tracked.containsRange(diff.outputRange)));
	}

	/** Replacing the touching diffs would also replace text outside this block. */
	public hasEditsAcrossBoundary(range: MergeEditorLineRange, tracked: MergeEditorLineRange | undefined, reader?: IReader): boolean {
		return this.crossesBoundary(this.getResultLine(range.startLineNumber, reader), range, tracked)
			|| this.crossesBoundary(this.getResultLine(range.endLineNumberExclusive, reader), range, tracked);
	}

	/** A diff touching a boundary has an exact endpoint. A diff spanning it needs an existing tracked range. */
	public getExactResultLineRange(change: ModifiedBaseRange, tracked: MergeEditorLineRange | undefined, reader: IReader): MergeEditorLineRange | undefined {
		const range = change.baseRange;
		const start = this.getResultLine(range.startLineNumber, reader);
		const end = this.getResultLine(range.endLineNumberExclusive, reader);
		const keepTracked = tracked && (this.crossesBoundary(start, range, tracked) || this.crossesBoundary(end, range, tracked));
		const boundary = (diff: number | DetailedLineRangeMapping, isStart: boolean): number | undefined => {
			const previous = keepTracked ? (isStart ? tracked.startLineNumber : tracked.endLineNumberExclusive) : undefined;
			if (typeof diff === 'number') { return previous ?? diff; }
			if (diff.inputRange.isEmpty) {
				// An input may insert beside a retained base line. After appending
				// the other input, both edges can belong to the resolution.
				const inserts = (input: DetailedLineRangeMapping) => input.inputRange.isEmpty;
				if (!change.input1Diffs.some(inserts) && !change.input2Diffs.some(inserts)) {
					return isStart ? diff.outputRange.endLineNumberExclusive : diff.outputRange.startLineNumber;
				}
				return previous ?? (isStart ? diff.outputRange.startLineNumber : diff.outputRange.endLineNumberExclusive);
			}
			if (previous !== undefined) { return previous; }
			const line = isStart ? range.startLineNumber : range.endLineNumberExclusive;
			if (line === diff.inputRange.startLineNumber) { return diff.outputRange.startLineNumber; }
			if (line === diff.inputRange.endLineNumberExclusive) { return diff.outputRange.endLineNumberExclusive; }
			return undefined;
		};
		const from = boundary(start, true);
		const to = boundary(end, false);
		return from === undefined || to === undefined ? undefined : MergeEditorLineRange.fromLineNumbers(from, to);
	}

	public getResultLineRange(baseRange: MergeEditorLineRange, reader?: IReader): MergeEditorLineRange {
		let start = this.getResultLine(baseRange.startLineNumber, reader);
		if (typeof start !== 'number') {
			start = start.outputRange.startLineNumber;
		}
		let endExclusive = this.getResultLine(baseRange.endLineNumberExclusive, reader);
		if (typeof endExclusive !== 'number') {
			endExclusive = endExclusive.outputRange.endLineNumberExclusive;
		}

		return MergeEditorLineRange.fromLineNumbers(start, endExclusive);
	}
}

export const enum TextModelDiffChangeReason {
	other = 0,
	textChange = 1,
}

export const enum TextModelDiffState {
	initializing = 1,
	upToDate = 2,
	updating = 3,
	error = 4,
}

export interface ITextModelDiffsState {
	state: TextModelDiffState;
	diffs: DetailedLineRangeMapping[];
}
