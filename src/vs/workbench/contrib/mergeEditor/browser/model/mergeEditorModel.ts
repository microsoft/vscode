/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CompareResult, equals } from '../../../../../base/common/arrays.js';
import { BugIndicatingError } from '../../../../../base/common/errors.js';
import { hash } from '../../../../../base/common/hash.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, autorunHandleChanges, derived, IObservable, IReader, ISettableObservable, ITransaction, keepObserved, observableValue, transaction, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ISerializedLineRange, LineRange } from '../../../../../editor/common/core/ranges/lineRange.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ITextModel, TrackedRangeStickiness } from '../../../../../editor/common/model.js';
import { localize } from '../../../../../nls.js';
import { IResourceUndoRedoElement, IUndoRedoService, UndoRedoElementType, UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { EditorModel } from '../../../../common/editor/editorModel.js';
import { IMergeDiffComputer } from './diffComputer.js';
import { LineEdits, LineRangeEdit } from './editing.js';
import { MergeEditorLineRange } from './lineRange.js';
import { DetailedLineRangeMapping, DocumentLineRangeMap, DocumentRangeMap, LineRangeMapping } from './mapping.js';
import { TextModelDiffChangeReason, TextModelDiffs, TextModelDiffState } from './textModelDiffs.js';
import { MergeEditorTelemetry } from '../telemetry.js';
import { leftJoin } from '../utils.js';
import { InputNumber, ModifiedBaseRange, ModifiedBaseRangeState, ModifiedBaseRangeStateKind } from './modifiedBaseRange.js';

export interface InputData {
	readonly textModel: ITextModel;
	readonly title: string | undefined;
	readonly detail: string | undefined;
	readonly description: string | undefined;
}

type HandledState = { input1: boolean; input2: boolean };

export interface MergeReviewState {
	readonly fingerprint: number;
	readonly decisions: readonly (HandledState & { index: number; resultRange?: ISerializedLineRange })[];
}

export class MergeEditorModel extends EditorModel {
	private readonly input1TextModelDiffs;
	private readonly input2TextModelDiffs;
	private readonly resultTextModelDiffs;
	public readonly modifiedBaseRanges;

	private readonly modifiedBaseRangeResultStates;

	private readonly resultSnapshot;

	constructor(
		readonly base: ITextModel,
		readonly input1: InputData,
		readonly input2: InputData,
		readonly resultTextModel: ITextModel,
		private readonly diffComputer: IMergeDiffComputer,
		private readonly options: { resetResult: boolean | 'conflictMarkers'; reviewChanges?: boolean },
		public readonly telemetry: MergeEditorTelemetry,
		@ILanguageService private readonly languageService: ILanguageService,
		@IUndoRedoService private readonly undoRedoService: IUndoRedoService,
	) {
		super();
		this.input1TextModelDiffs = this._register(new TextModelDiffs(this.base, this.input1.textModel, this.diffComputer));
		this.input2TextModelDiffs = this._register(new TextModelDiffs(this.base, this.input2.textModel, this.diffComputer));
		this.resultTextModelDiffs = this._register(new TextModelDiffs(this.base, this.resultTextModel, this.diffComputer));
		this.modifiedBaseRanges = derived<ModifiedBaseRange[]>(this, (reader) => {
			const input1Diffs = this.input1TextModelDiffs.diffs.read(reader);
			const input2Diffs = this.input2TextModelDiffs.diffs.read(reader);
			return ModifiedBaseRange.fromDiffs(input1Diffs, input2Diffs, this.base, this.input1.textModel, this.input2.textModel);
		});
		this.modifiedBaseRangeResultStates = derived(this, reader => {
			const map = new Map<ModifiedBaseRange, ModifiedBaseRangeData>(
				this.modifiedBaseRanges.read(reader).map<[ModifiedBaseRange, ModifiedBaseRangeData]>((s) => [
					s, new ModifiedBaseRangeData(s)
				])
			);
			return map;
		});
		this.resultSnapshot = this.resultTextModel.createSnapshot();
		this.baseInput1Diffs = this.input1TextModelDiffs.diffs;
		this.baseInput2Diffs = this.input2TextModelDiffs.diffs;
		this.baseResultDiffs = this.resultTextModelDiffs.diffs;
		this.input1ResultMapping = derived(this, reader => {
			return this.getInputResultMapping(
				this.baseInput1Diffs.read(reader),
				this.baseResultDiffs.read(reader),
				this.input1.textModel.getLineCount(),
			);
		});
		this.resultInput1Mapping = derived(this, reader => this.input1ResultMapping.read(reader).reverse());
		this.input2ResultMapping = derived(this, reader => {
			return this.getInputResultMapping(
				this.baseInput2Diffs.read(reader),
				this.baseResultDiffs.read(reader),
				this.input2.textModel.getLineCount(),
			);
		});
		this.resultInput2Mapping = derived(this, reader => this.input2ResultMapping.read(reader).reverse());
		this.baseResultMapping = derived(this, reader => {
			const map = new DocumentLineRangeMap(this.baseResultDiffs.read(reader), -1);
			return new DocumentLineRangeMap(
				map.lineRangeMappings.map((m) =>
					m.inputRange.isEmpty || m.outputRange.isEmpty
						? new LineRangeMapping(
							// We can do this because two adjacent diffs have one line in between.
							m.inputRange.deltaStart(-1),
							m.outputRange.deltaStart(-1)
						)
						: m
				),
				map.inputLineCount
			);
		});
		this.resultBaseMapping = derived(this, reader => this.baseResultMapping.read(reader).reverse());
		this.diffComputingState = derived(this, reader => {
			const states = [
				this.input1TextModelDiffs,
				this.input2TextModelDiffs,
				this.resultTextModelDiffs,
			].map((s) => s.state.read(reader));

			if (states.some((s) => s === TextModelDiffState.initializing)) {
				return MergeEditorModelState.initializing;
			}
			if (states.some((s) => s === TextModelDiffState.updating)) {
				return MergeEditorModelState.updating;
			}
			return MergeEditorModelState.upToDate;
		});
		this.inputDiffComputingState = derived(this, reader => {
			const states = [
				this.input1TextModelDiffs,
				this.input2TextModelDiffs,
			].map((s) => s.state.read(reader));

			if (states.some((s) => s === TextModelDiffState.initializing)) {
				return MergeEditorModelState.initializing;
			}
			if (states.some((s) => s === TextModelDiffState.updating)) {
				return MergeEditorModelState.updating;
			}
			return MergeEditorModelState.upToDate;
		});
		this.isUpToDate = derived(this, reader => this.diffComputingState.read(reader) === MergeEditorModelState.upToDate);

		this.firstRun = true;
		const remaining = derived(this, reader => {
			const review = this.reviewChanges.read(reader);
			let conflicts = 0;
			let changes = 0;
			for (const [range, state] of this.modifiedBaseRangeResultStates.read(reader)) {
				if (!state.handled.read(reader)) {
					if (review && range.isNonConflicting) { changes++; }
					else { conflicts++; }
				}
			}
			return { conflicts, changes };
		});
		this.unhandledConflictsCount = remaining.map(r => r.conflicts);
		this.pendingChangesCount = remaining.map(r => r.changes);
		this.hasUnhandledConflicts = remaining.map(r => r.conflicts > 0);

		this._register(keepObserved(this.modifiedBaseRangeResultStates));
		this._register(keepObserved(this.input1ResultMapping));
		this._register(keepObserved(this.input2ResultMapping));

		const initializePromise = this.initialize();

		this.onInitialized = waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate).then(async () => {
			await initializePromise;
		});

		initializePromise.then(() => {
			if (this.isDisposed()) { return; }
			let shouldRecomputeHandledFromAccepted = true;
			this._register(
				autorunHandleChanges(
					{
						changeTracker: {
							createChangeSummary: () => undefined,
							handleChange: (ctx) => {
								if (ctx.didChange(this.modifiedBaseRangeResultStates)) {
									shouldRecomputeHandledFromAccepted = true;
								}
								return ctx.didChange(this.resultTextModelDiffs.diffs)
									// Ignore non-text changes as we update the state directly
									? ctx.change === TextModelDiffChangeReason.textChange
									: true;
							},
						}
					},
					(reader) => {
						/** @description Merge Editor Model: Recompute State From Result */
						const states = this.modifiedBaseRangeResultStates.read(reader);
						if (!this.isUpToDate.read(reader)) {
							return;
						}
						const resultDiffs = this.resultTextModelDiffs.diffs.read(reader);
						transaction(tx => {
							/** @description Merge Editor Model: Recompute State */

							this.updateBaseRangeAcceptedState(resultDiffs, states, tx);

							if (shouldRecomputeHandledFromAccepted) {
								shouldRecomputeHandledFromAccepted = false;
								for (const [range, observableState] of states) {
									const state = observableState.accepted.read(undefined);
									const handled = state.kind === ModifiedBaseRangeStateKind.unrecognized
										? this.hasManualResolution(range, reader)
										: state.kind !== ModifiedBaseRangeStateKind.base;
									observableState.handledInput1.set(handled, tx);
									observableState.handledInput2.set(handled, tx);
								}
							}
						});
					}
				)
			);
		});
	}

	private hasManualResolution(range: ModifiedBaseRange, reader: IReader): boolean {
		if (this.options.resetResult !== 'conflictMarkers') { return false; }
		const result = this.resultTextModelDiffs.getExactResultLineRange(range, this.getTrackedResultRange(range.baseRange), reader);
		if (!result) { return false; }
		const lines = result.getLines(this.resultTextModel);
		return !equals(lines, range.baseRange.getLines(this.base)) && !lines.some(line => line.startsWith('<<<<<<<'));
	}

	private async initialize(): Promise<void> {
		if (this.options.reviewChanges) { this.startReview(); }
		if (this.options.resetResult === 'conflictMarkers') {
			await waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate);
			this.replaceConflictMarkers();
			await waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate);
		} else if (this.options.resetResult) {
			await this.reset(undefined, this.options.reviewChanges);
		}
	}

	/**
	 * A working file can already contain partial resolutions and unrelated edits.
	 * Only replace a marker block whose contents still match both inputs exactly.
	 * Unrecognized blocks remain editable, including any edits inside the markers.
	 */
	private replaceConflictMarkers(): void {
		const edits: LineRangeEdit[] = [];
		const cleanChanges: LineRangeEdit[] = [];
		let conflicts = 0;
		let previousEnd = 0;
		for (const range of this.modifiedBaseRanges.get()) {
			if (range.isNonConflicting) {
				if (this.options.reviewChanges && !this.hasEditsAcrossBoundary(range)) {
					const result = this.getLineRangeInResult(range.baseRange);
					const input = range.getInputLines(range.input1Diffs.length ? 1 : 2);
					if (equals(result.getLines(this.resultTextModel), input)) {
						cleanChanges.push(new LineRangeEdit(result, range.baseRange.getLines(this.base)));
					}
				}
				continue;
			}
			conflicts++;
			// Either input can retain a base line, splitting the marker block
			// across two diffs. Search the full projection, including both edges.
			const projected = this.resultTextModelDiffs.getResultLineRange(range.baseRange);
			const lines = projected.getLines(this.resultTextModel);
			const start = lines.findIndex(l => /^<{7,}(?: |$)/.test(l));
			if (start < 0) { continue; }
			this.hadConflictMarkers = true;
			if (projected.startLineNumber + start < previousEnd) { continue; }
			const separator = lines.findIndex(l => /^={7,}$/.test(l));
			const end = lines.findIndex(l => /^>{7,}(?: |$)/.test(l));
			if (start >= separator || separator >= end) { continue; }
			const ancestor = lines.findIndex(l => /^\|{7,}(?: |$)/.test(l));
			const base = range.baseRange.getLines(this.base);
			if (ancestor >= 0 && (ancestor <= start || ancestor >= separator || !equals(lines.slice(ancestor + 1, separator), base))) { continue; }
			const ours = lines.slice(start + 1, ancestor < 0 ? separator : ancestor);
			const theirs = lines.slice(separator + 1, end);
			const first = range.getInputLines(1);
			const second = range.getInputLines(2);
			if ((equals(ours, first) && equals(theirs, second)) || (equals(ours, second) && equals(theirs, first))) {
				const block = MergeEditorLineRange.fromLength(projected.startLineNumber + start, end - start + 1);
				// The markers give us exact boundaries even when the next diff
				// groups the replacement with an adjacent manual edit.
				if (this.isReviewing) { this.trackResultRange(range.baseRange, block); }
				edits.push(new LineRangeEdit(block, base));
				previousEnd = block.endLineNumberExclusive;
			}
		}
		if (edits.length) {
			// Git has already applied clean changes to a fresh working file. Only
			// put exact matches back up for review when every conflict is intact.
			// Never unwind decisions when reopening a partially resolved result.
			if (edits.length === conflicts) {
				edits.push(...cleanChanges);
			}
			this.resultTextModel.pushStackElement();
			this.resultTextModel.pushEditOperations(null, new LineEdits(edits).toEdits(this.resultTextModel.getLineCount()), () => null);
			this.resultTextModel.pushStackElement();
		}
	}

	private applyingResultEdit = false;

	public async reset(confirmedVersion?: number, reviewChanges = false): Promise<void> {
		await waitForState(this.inputDiffComputingState, state => state === MergeEditorModelState.upToDate);
		// The result may have changed during confirmation or while waiting for the input diffs.
		if (this.isDisposed() || (confirmedVersion !== undefined && this.resultTextModel.getVersionId() !== confirmedVersion)) {
			return;
		}
		const states = this.modifiedBaseRangeResultStates.get();
		// An explicit reset is a separate user edit. Keep initialization out of
		// the decision history, and use one undo element for all changed flags.
		const undo = confirmedVersion === undefined ? undefined : new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		const group = undo && new UndoRedoGroup();

		transaction(tx => {
			/** @description Set initial state */

			for (const [range, state] of states) {
				let newState: ModifiedBaseRangeState;
				let handled = false;
				if (reviewChanges) {
					newState = ModifiedBaseRangeState.base;
				} else if (range.input1Diffs.length === 0) {
					newState = ModifiedBaseRangeState.base.withInputValue(2, true);
					handled = true;
				} else if (range.input2Diffs.length === 0) {
					newState = ModifiedBaseRangeState.base.withInputValue(1, true);
					handled = true;
				} else if (range.isEqualChange) {
					newState = ModifiedBaseRangeState.base.withInputValue(1, true);
					handled = true;
				} else {
					newState = ModifiedBaseRangeState.base;
					handled = false;
				}

				undo?.record(state, handled);
				state.setAccepted(newState, tx);
				state.handledInput1.set(handled, tx);
				state.handledInput2.set(handled, tx);
			}

			if (undo) {
				this.resultTextModel.pushStackElement();
				if (!undo.isEmpty) {
					this.undoRedoService.pushElement(undo, group);
				}
			}
			this.applyingResultEdit = !!undo;
			try {
				this.resultTextModel.pushEditOperations(null, [{
					range: new Range(1, 1, Number.MAX_SAFE_INTEGER, 1),
					text: reviewChanges ? this.base.getValue() : this.computeAutoMergedResult()
				}], () => null, group);
			} finally {
				this.applyingResultEdit = false;
				if (undo) {
					this.resultTextModel.pushStackElement();
				}
			}
		});
	}

	private computeAutoMergedResult(): string {
		const baseRanges = this.modifiedBaseRanges.get();

		const baseLines = this.base.getLinesContent();
		const input1Lines = this.input1.textModel.getLinesContent();
		const input2Lines = this.input2.textModel.getLinesContent();

		const resultLines: string[] = [];
		function appendLinesToResult(source: string[], lineRange: MergeEditorLineRange) {
			for (let i = lineRange.startLineNumber; i < lineRange.endLineNumberExclusive; i++) {
				resultLines.push(source[i - 1]);
			}
		}

		let baseStartLineNumber = 1;

		for (const baseRange of baseRanges) {
			appendLinesToResult(baseLines, MergeEditorLineRange.fromLineNumbers(baseStartLineNumber, baseRange.baseRange.startLineNumber));
			baseStartLineNumber = baseRange.baseRange.endLineNumberExclusive;

			if (baseRange.input1Diffs.length === 0) {
				appendLinesToResult(input2Lines, baseRange.input2Range);
			} else if (baseRange.input2Diffs.length === 0) {
				appendLinesToResult(input1Lines, baseRange.input1Range);
			} else if (baseRange.isEqualChange) {
				appendLinesToResult(input1Lines, baseRange.input1Range);
			} else {
				appendLinesToResult(baseLines, baseRange.baseRange);
			}
		}

		appendLinesToResult(baseLines, MergeEditorLineRange.fromLineNumbers(baseStartLineNumber, baseLines.length + 1));

		return resultLines.join(this.resultTextModel.getEOL());
	}

	public hasBaseRange(baseRange: ModifiedBaseRange): boolean {
		return this.modifiedBaseRangeResultStates.get().has(baseRange);
	}

	public readonly baseInput1Diffs;

	public readonly baseInput2Diffs;
	public readonly baseResultDiffs;
	public get isApplyingEditInResult(): boolean { return this.applyingResultEdit || this.resultTextModelDiffs.isApplyingChange; }
	public readonly input1ResultMapping;

	public readonly resultInput1Mapping;

	public readonly input2ResultMapping;

	public readonly resultInput2Mapping;

	private getInputResultMapping(inputLinesDiffs: DetailedLineRangeMapping[], resultDiffs: DetailedLineRangeMapping[], inputLineCount: number) {
		const map = DocumentLineRangeMap.betweenOutputs(inputLinesDiffs, resultDiffs, inputLineCount);
		return new DocumentLineRangeMap(
			map.lineRangeMappings.map((m) =>
				m.inputRange.isEmpty || m.outputRange.isEmpty
					? new LineRangeMapping(
						// We can do this because two adjacent diffs have one line in between.
						m.inputRange.deltaStart(-1),
						m.outputRange.deltaStart(-1)
					)
					: m
			),
			map.inputLineCount
		);
	}

	public readonly baseResultMapping;

	public readonly resultBaseMapping;

	public translateInputRangeToBase(input: 1 | 2, range: Range): Range {
		const baseInputDiffs = input === 1 ? this.baseInput1Diffs.get() : this.baseInput2Diffs.get();
		const map = new DocumentRangeMap(baseInputDiffs.flatMap(d => d.rangeMappings), 0).reverse();
		return map.projectRange(range).outputRange;
	}

	public translateBaseRangeToInput(input: 1 | 2, range: Range): Range {
		const baseInputDiffs = input === 1 ? this.baseInput1Diffs.get() : this.baseInput2Diffs.get();
		const map = new DocumentRangeMap(baseInputDiffs.flatMap(d => d.rangeMappings), 0);
		return map.projectRange(range).outputRange;
	}

	private hadConflictMarkers = false;
	private readonly reviewChanges = observableValue(this, false);
	public get isReviewing(): boolean { return this.reviewChanges.get(); }
	private readonly resultMarkers = new Map<MergeEditorLineRange, string>();

	private reviewFingerprint(): number {
		return hash([this.base, this.input1.textModel, this.input2.textModel, this.resultTextModel].map(model => model.getValue()));
	}

	/** Text alone can't distinguish a pending alternative from an ignored one.
	 * Keep just the exceptions to the decisions inferred from the saved file. */
	public saveReviewState(): MergeReviewState | undefined {
		if (!this.reviewChanges.get() || !this.isUpToDate.get()) { return undefined; }
		const decisions = [];
		for (const [index, range] of this.modifiedBaseRanges.get().entries()) {
			const input1 = this.isInputHandled(range, 1).get();
			const input2 = this.isInputHandled(range, 2).get();
			const resultRange = this.hasEditsAcrossBoundary(range) ? this.getTrackedResultRange(range.baseRange)?.serialize() : undefined;
			if (resultRange || input1 !== input2 || (input1 && this.getState(range).get().kind === ModifiedBaseRangeStateKind.base)) {
				decisions.push({ index, input1, input2, resultRange });
			}
		}
		return decisions.length ? { fingerprint: this.reviewFingerprint(), decisions } : undefined;
	}

	public restoreReviewState(state: MergeReviewState): void {
		// The layout can change while a review is in progress. A regular merge
		// opened with the experiment disabled must still use its inferred state.
		if (!this.isReviewing && this.options.resetResult !== 'conflictMarkers') { return; }
		// Stripping markers can recreate the text of a previous review, even
		// when the temporary result is considered clean after initialization.
		if (this.hadConflictMarkers || !this.isUpToDate.get() || state.fingerprint !== this.reviewFingerprint()) { return; }
		this.startReview();
		const ranges = this.modifiedBaseRanges.get();
		transaction(tx => {
			let restoredRanges = false;
			for (const decision of state.decisions) {
				const range = ranges[decision.index];
				if (!range) { continue; }
				if (decision.resultRange) {
					this.trackResultRange(range.baseRange, LineRange.deserialize(decision.resultRange));
					restoredRanges = true;
				}
				this.setHandled(range, decision, tx);
			}
			if (restoredRanges) {
				this.updateBaseRangeAcceptedState(this.resultTextModelDiffs.diffs.get(), this.modifiedBaseRangeResultStates.get(), tx);
			}
		});
	}

	/** Re-anchor after a decision. When a new diff spans neighboring edits, the
	 * editor's tracked range still identifies exactly which lines belong to us. */
	public startReview(): void {
		if (this.reviewChanges.get() || this.isDisposed()) { return; }
		this.reviewChanges.set(true, undefined);
		this._register(autorun(reader => {
			const ranges = this.modifiedBaseRanges.read(reader);
			reader.store.add(toDisposable(() => {
				if (!this.resultTextModel.isDisposed()) {
					this.resultTextModel.deltaDecorations([...this.resultMarkers.values()], []);
				}
				this.resultMarkers.clear();
			}));
			reader.store.add(autorun(reader => {
				if (!this.isUpToDate.read(reader)) { return; }
				for (const range of ranges) {
					const lines = this.resultTextModelDiffs.getExactResultLineRange(range, this.getTrackedResultRange(range.baseRange), reader);
					if (lines) { this.trackResultRange(range.baseRange, lines); }
				}
			}));
		}));
	}

	private trackResultRange(key: MergeEditorLineRange, lines: LineRange): void {
		const id = this.resultMarkers.get(key) ?? null;
		const marker = new Range(lines.startLineNumber, 1, lines.endLineNumberExclusive, 1);
		if (id && this.resultTextModel._getTrackedRange(id)?.equalsRange(marker)) { return; }
		this.resultMarkers.set(key, this.resultTextModel._setTrackedRange(id, marker, TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges));
	}

	private getTrackedResultRange(baseRange: MergeEditorLineRange): MergeEditorLineRange | undefined {
		const id = this.resultMarkers.get(baseRange);
		const marker = id && this.resultTextModel._getTrackedRange(id);
		if (!marker) { return undefined; }
		// The boundary after the final line is represented by its last column.
		const lastLine = this.resultTextModel.getLineCount();
		const atEnd = marker.endLineNumber === lastLine && marker.endColumn > 1 && marker.endColumn === this.resultTextModel.getLineMaxColumn(lastLine);
		const start = marker.startLineNumber + (atEnd && marker.isEmpty() ? 1 : 0);
		const end = marker.endLineNumber + (atEnd ? 1 : 0);
		return MergeEditorLineRange.fromLineNumbers(start, end);
	}

	public getLineRangeInResult(baseRange: MergeEditorLineRange, reader?: IReader): MergeEditorLineRange {
		const projected = this.resultTextModelDiffs.getResultLineRange(baseRange, reader);
		const tracked = this.getTrackedResultRange(baseRange);
		return tracked && projected.containsRange(tracked) ? tracked : projected;
	}

	public hasEditsAcrossBoundary(range: ModifiedBaseRange, reader?: IReader): boolean {
		return this.resultTextModelDiffs.hasEditsAcrossBoundary(range.baseRange, this.getTrackedResultRange(range.baseRange), reader);
	}

	public translateResultRangeToBase(range: Range): Range {
		const map = new DocumentRangeMap(this.baseResultDiffs.get().flatMap(d => d.rangeMappings), 0).reverse();
		return map.projectRange(range).outputRange;
	}

	public translateBaseRangeToResult(range: Range): Range {
		const map = new DocumentRangeMap(this.baseResultDiffs.get().flatMap(d => d.rangeMappings), 0);
		return map.projectRange(range).outputRange;
	}

	public findModifiedBaseRangesInRange(rangeInBase: MergeEditorLineRange): ModifiedBaseRange[] {
		// TODO use binary search
		return this.modifiedBaseRanges.get().filter(r => r.baseRange.intersectsOrTouches(rangeInBase));
	}

	public readonly diffComputingState;

	public readonly inputDiffComputingState;

	public readonly isUpToDate;

	public readonly onInitialized;

	private firstRun;
	private updateBaseRangeAcceptedState(resultDiffs: DetailedLineRangeMapping[], states: Map<ModifiedBaseRange, ModifiedBaseRangeData>, tx: ITransaction): void {
		const baseRangeWithStoreAndTouchingDiffs = leftJoin(
			states,
			resultDiffs,
			(baseRange, diff) =>
				baseRange[0].baseRange.intersectsOrTouches(diff.inputRange)
					? CompareResult.neitherLessOrGreaterThan
					: MergeEditorLineRange.compareByStart(
						baseRange[0].baseRange,
						diff.inputRange
					)
		);

		for (const row of baseRangeWithStoreAndTouchingDiffs) {
			const newState = this.computeState(row.left[0], row.rights);
			const data = row.left[1];
			const oldState = data.accepted.get();
			if (!oldState.equals(newState)) {
				if (!this.firstRun && !data.computedFromDiffing) {
					// Don't set this on the first run - the first run might be used to restore state.
					data.computedFromDiffing = true;
					data.previousNonDiffingState = oldState;
				}
				data.accepted.set(newState, tx);
			}
		}

		if (this.firstRun) {
			this.firstRun = false;
		}
	}

	private computeState(baseRange: ModifiedBaseRange, conflictingDiffs: DetailedLineRangeMapping[]): ModifiedBaseRangeState {
		if (conflictingDiffs.length === 0) {
			return ModifiedBaseRangeState.base;
		}
		if (this.resultMarkers.has(baseRange.baseRange) && this.hasEditsAcrossBoundary(baseRange)) {
			const lines = this.getLineRangeInResult(baseRange.baseRange).getLines(this.resultTextModel);
			if (equals(lines, baseRange.baseRange.getLines(this.base))) { return ModifiedBaseRangeState.base; }
			if (equals(lines, baseRange.getInputLines(1))) { return ModifiedBaseRangeState.base.withInputValue(1, true); }
			if (equals(lines, baseRange.getInputLines(2))) { return ModifiedBaseRangeState.base.withInputValue(2, true); }
		}
		const conflictingEdits = conflictingDiffs.map((d) => d.getLineEdit());

		function editsAgreeWithDiffs(diffs: readonly DetailedLineRangeMapping[]): boolean {
			return equals(
				conflictingEdits,
				diffs.map((d) => d.getLineEdit()),
				(a, b) => a.equals(b)
			);
		}

		if (editsAgreeWithDiffs(baseRange.input1Diffs)) {
			return ModifiedBaseRangeState.base.withInputValue(1, true);
		}
		if (editsAgreeWithDiffs(baseRange.input2Diffs)) {
			return ModifiedBaseRangeState.base.withInputValue(2, true);
		}

		const states = [
			ModifiedBaseRangeState.base.withInputValue(1, true).withInputValue(2, true, true),
			ModifiedBaseRangeState.base.withInputValue(2, true).withInputValue(1, true, true),
			ModifiedBaseRangeState.base.withInputValue(1, true).withInputValue(2, true, false),
			ModifiedBaseRangeState.base.withInputValue(2, true).withInputValue(1, true, false),
		];

		for (const s of states) {
			const { edit } = baseRange.getEditForBase(s);
			if (edit) {
				const resultRange = this.getLineRangeInResult(baseRange.baseRange);
				const existingLines = resultRange.getLines(this.resultTextModel);

				if (equals(edit.newLines, existingLines, (a, b) => a === b)) {
					return s;
				}
			}
		}

		return ModifiedBaseRangeState.unrecognized;
	}

	public getState(baseRange: ModifiedBaseRange): IObservable<ModifiedBaseRangeState> {
		const existingState = this.modifiedBaseRangeResultStates.get().get(baseRange);
		if (!existingState) {
			throw new BugIndicatingError('object must be from this instance');
		}
		return existingState.accepted;
	}

	public setState(
		baseRange: ModifiedBaseRange,
		state: ModifiedBaseRangeState,
		_markInputAsHandled: boolean | InputNumber,
		tx: ITransaction,
		_pushStackElement: boolean = false
	): void {
		if (!this.isUpToDate.get()) {
			throw new BugIndicatingError('Cannot set state while updating');
		}

		const existingState = this.modifiedBaseRangeResultStates.get().get(baseRange);
		if (!existingState) {
			throw new BugIndicatingError('object must be from this instance');
		}

		const conflictingDiffs = this.resultTextModelDiffs.findTouchingDiffs(
			baseRange.baseRange
		);
		const group = new UndoRedoGroup();
		if (conflictingDiffs) {
			this.resultTextModelDiffs.removeDiffs(conflictingDiffs, tx, group);
		}

		const { edit, effectiveState } = baseRange.getEditForBase(state);

		existingState.setAccepted(effectiveState, tx);

		const undo = new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		undo.record(existingState, true);
		if (!undo.isEmpty) {
			this.undoRedoService.pushElement(undo, group);
		}

		if (edit) {
			this.resultTextModel.pushStackElement();
			this.resultTextModelDiffs.applyEditRelativeToOriginal(edit, tx, group);
			this.resultTextModel.pushStackElement();
		}

		this.setHandled(baseRange, true, tx);
	}

	/** A batch is one native editor edit, with one undo element for the input
	 * decisions. Only replace the projected lines, even when Git's change and
	 * a neighboring manual edit are part of a single base-to-result diff. */
	public applyDecisions(ranges: readonly ModifiedBaseRange[], choice: InputNumber | 'resolve', tx: ITransaction): void {
		const edits: LineRangeEdit[] = [];
		const undo = new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		for (const range of ranges) {
			if (!(choice === 'resolve' ? this.canResolveSimpleConflict(range) : this.canAcceptInput(range, choice))) { continue; }
			const data = this.modifiedBaseRangeResultStates.get().get(range)!;
			// Only the wand combines word edits. A second chevron appends after
			// the first choice, regardless of which pane was accepted first.
			const state = choice === 'resolve'
				? ModifiedBaseRangeState.base.withInputValue(1, true).withInputValue(2, true, true)
				: data.accepted.get().withInputValue(choice, true, false);
			const { edit, effectiveState } = range.getEditForBase(state);
			if (!edit) { continue; }
			// A one-sided line edit can cover only part of the shared base range,
			// e.g. an insertion before a line replaced by the other input.
			const lines = effectiveState.kind === ModifiedBaseRangeStateKind.both ? edit.newLines
				: range.getInputLines(effectiveState.includesInput1 ? 1 : 2);
			const target = this.getLineRangeInResult(range.baseRange);
			if (!equals(lines, target.getLines(this.resultTextModel))) {
				edits.push(new LineRangeEdit(target, lines));
			}
			const handled = choice === 'resolve' ? true : this.handledAfterDecision(range, choice);
			undo.record(data, handled);
			data.setAccepted(effectiveState, tx);
			this.setHandled(range, handled, tx);
		}
		this.applyReviewEdits(edits, undo);
	}

	private applyReviewEdits(edits: LineRangeEdit[], undo: MarkAsHandledUndoRedoElement): void {
		if (!edits.length && undo.isEmpty) { return; }
		const group = new UndoRedoGroup();
		this.resultTextModel.pushStackElement();
		if (!undo.isEmpty) {
			this.undoRedoService.pushElement(undo, group);
		}
		if (edits.length) {
			this.applyingResultEdit = true;
			try {
				this.resultTextModel.pushEditOperations(null, new LineEdits(edits).toEdits(this.resultTextModel.getLineCount()), () => null, group);
			} finally {
				this.applyingResultEdit = false;
				this.resultTextModel.pushStackElement();
			}
		}
	}

	public canAcceptInput(range: ModifiedBaseRange, input: InputNumber, reader?: IReader): boolean {
		return this.isUpToDate.read(reader) && this.hasBaseRange(range) && range.getInputDiffs(input).length > 0
			&& !this.isInputHandled(range, input).read(reader)
			&& this.getState(range).read(reader).kind !== ModifiedBaseRangeStateKind.unrecognized
			&& (!this.hasEditsAcrossBoundary(range, reader) || this.resultMarkers.has(range.baseRange));
	}

	private handledAfterDecision(range: ModifiedBaseRange, input: InputNumber): HandledState {
		const both = this.isReviewing && range.isNonConflicting;
		return {
			input1: both || input === 1 || this.isInputHandled(range, 1).get(),
			input2: both || input === 2 || this.isInputHandled(range, 2).get(),
		};
	}

	public canResolveSimpleConflict(range: ModifiedBaseRange, reader?: IReader): boolean {
		return range.isSimpleConflict && this.canAcceptInput(range, 1, reader) && !this.isInputHandled(range, 2).read(reader);
	}

	public canResetConflict(range: ModifiedBaseRange): boolean {
		return this.isUpToDate.get() && this.hasBaseRange(range) && (!this.hasEditsAcrossBoundary(range)
			|| (this.resultMarkers.has(range.baseRange) && this.getState(range).get().kind !== ModifiedBaseRangeStateKind.unrecognized));
	}

	/** Reset only the tracked lines. Removing the whole touching diff could also
	 * remove a manual edit immediately before or after the conflict. */
	public resetConflict(range: ModifiedBaseRange, tx: ITransaction): void {
		if (!this.canResetConflict(range)) { return; }
		const data = this.modifiedBaseRangeResultStates.get().get(range)!;
		const target = this.getLineRangeInResult(range.baseRange);
		const lines = range.baseRange.getLines(this.base);
		const undo = new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		undo.record(data, false);
		data.setAccepted(ModifiedBaseRangeState.base, tx);
		this.setHandled(range, false, tx);
		this.applyReviewEdits(equals(lines, target.getLines(this.resultTextModel)) ? [] : [new LineRangeEdit(target, lines)], undo);
	}

	public resetDirtyConflictsToBase(): void {
		transaction(tx => {
			/** @description Reset Unknown Base Range States */
			this.resultTextModel.pushStackElement();
			for (const range of this.modifiedBaseRanges.get()) {
				if (this.getState(range).get().kind === ModifiedBaseRangeStateKind.unrecognized) {
					this.setState(range, ModifiedBaseRangeState.base, false, tx, false);
				}
			}
			this.resultTextModel.pushStackElement();
		});
	}

	public isHandled(baseRange: ModifiedBaseRange): IObservable<boolean> {
		return this.modifiedBaseRangeResultStates.get().get(baseRange)!.handled;
	}

	public isInputHandled(baseRange: ModifiedBaseRange, inputNumber: InputNumber): IObservable<boolean> {
		const state = this.modifiedBaseRangeResultStates.get().get(baseRange)!;
		return inputNumber === 1 ? state.handledInput1 : state.handledInput2;
	}

	public setInputHandled(baseRange: ModifiedBaseRange, inputNumber: InputNumber, handled: boolean, tx: ITransaction): void {
		const state = this.modifiedBaseRangeResultStates.get().get(baseRange)!;
		const next = handled ? this.handledAfterDecision(baseRange, inputNumber) : {
			input1: inputNumber !== 1 && state.handledInput1.get(),
			input2: inputNumber !== 2 && state.handledInput2.get(),
		};
		const undo = new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		undo.record(state, next);
		if (!undo.isEmpty) {
			this.undoRedoService.pushElement(undo);
			this.setHandled(baseRange, next, tx);
		}
	}

	public setHandled(baseRange: ModifiedBaseRange, handled: boolean | HandledState, tx: ITransaction): void {
		const state = this.modifiedBaseRangeResultStates.get().get(baseRange)!;
		state.handledInput1.set(typeof handled === 'boolean' ? handled : handled.input1, tx);
		state.handledInput2.set(typeof handled === 'boolean' ? handled : handled.input2, tx);
	}

	public readonly unhandledConflictsCount;
	public readonly pendingChangesCount;

	public readonly hasUnhandledConflicts;

	public setLanguageId(languageId: string, source?: string): void {
		const language = this.languageService.createById(languageId);
		this.base.setLanguage(language, source);
		this.input1.textModel.setLanguage(language, source);
		this.input2.textModel.setLanguage(language, source);
		this.resultTextModel.setLanguage(language, source);
	}

	public getInitialResultValue(): string {
		const chunks: string[] = [];
		while (true) {
			const chunk = this.resultSnapshot.read();
			if (chunk === null) {
				break;
			}
			chunks.push(chunk);
		}
		return chunks.join();
	}

	public async getResultValueWithConflictMarkers(): Promise<string> {
		await waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate);

		if (this.unhandledConflictsCount.get() === 0) {
			return this.resultTextModel.getValue();
		}

		const resultLines = this.resultTextModel.getLinesContent();
		const input1Lines = this.input1.textModel.getLinesContent();
		const input2Lines = this.input2.textModel.getLinesContent();

		const states = this.modifiedBaseRangeResultStates.get();

		const outputLines: string[] = [];
		function appendLinesToResult(source: string[], lineRange: MergeEditorLineRange) {
			for (let i = lineRange.startLineNumber; i < lineRange.endLineNumberExclusive; i++) {
				outputLines.push(source[i - 1]);
			}
		}

		let resultStartLineNumber = 1;

		for (const [range, state] of states) {
			if (state.handled.get() || (this.reviewChanges.get() && range.isNonConflicting)) {
				continue;
			}
			const resultRange = this.getLineRangeInResult(range.baseRange);

			appendLinesToResult(resultLines, MergeEditorLineRange.fromLineNumbers(resultStartLineNumber, Math.max(resultStartLineNumber, resultRange.startLineNumber)));
			resultStartLineNumber = resultRange.endLineNumberExclusive;

			outputLines.push('<<<<<<<');
			if (state.accepted.get().kind === ModifiedBaseRangeStateKind.unrecognized) {
				// to prevent loss of data, use modified result as "ours"
				appendLinesToResult(resultLines, resultRange);
			} else {
				appendLinesToResult(input1Lines, range.input1Range);
			}
			outputLines.push('=======');
			appendLinesToResult(input2Lines, range.input2Range);
			outputLines.push('>>>>>>>');
		}

		appendLinesToResult(resultLines, MergeEditorLineRange.fromLineNumbers(resultStartLineNumber, resultLines.length + 1));
		return outputLines.join('\n');
	}

	public get conflictCount(): number {
		return arrayCount(this.modifiedBaseRanges.get(), r => r.isConflicting);
	}
	public get combinableConflictCount(): number {
		return arrayCount(this.modifiedBaseRanges.get(), r => r.isConflicting && r.canBeCombined);
	}

	public get conflictsResolvedWithBase(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]) =>
				r.isConflicting &&
				s.accepted.get().kind === ModifiedBaseRangeStateKind.base
		);
	}
	public get conflictsResolvedWithInput1(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]) =>
				r.isConflicting &&
				s.accepted.get().kind === ModifiedBaseRangeStateKind.input1
		);
	}
	public get conflictsResolvedWithInput2(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]) =>
				r.isConflicting &&
				s.accepted.get().kind === ModifiedBaseRangeStateKind.input2
		);
	}
	public get conflictsResolvedWithSmartCombination(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.both && state.smartCombination;
			}
		);
	}

	public get manuallySolvedConflictCountThatEqualNone(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]) =>
				r.isConflicting &&
				s.accepted.get().kind === ModifiedBaseRangeStateKind.unrecognized
		);
	}
	public get manuallySolvedConflictCountThatEqualSmartCombine(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && s.computedFromDiffing && state.kind === ModifiedBaseRangeStateKind.both && state.smartCombination;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualInput1(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && s.computedFromDiffing && state.kind === ModifiedBaseRangeStateKind.input1;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualInput2(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && s.computedFromDiffing && state.kind === ModifiedBaseRangeStateKind.input2;
			}
		);
	}

	public get manuallySolvedConflictCountThatEqualNoneAndStartedWithBase(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.unrecognized && s.previousNonDiffingState?.kind === ModifiedBaseRangeStateKind.base;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualNoneAndStartedWithInput1(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.unrecognized && s.previousNonDiffingState?.kind === ModifiedBaseRangeStateKind.input1;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualNoneAndStartedWithInput2(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.unrecognized && s.previousNonDiffingState?.kind === ModifiedBaseRangeStateKind.input2;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualNoneAndStartedWithBothNonSmart(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.unrecognized && s.previousNonDiffingState?.kind === ModifiedBaseRangeStateKind.both && !s.previousNonDiffingState?.smartCombination;
			}
		);
	}
	public get manuallySolvedConflictCountThatEqualNoneAndStartedWithBothSmart(): number {
		return arrayCount(
			this.modifiedBaseRangeResultStates.get().entries(),
			([r, s]: [ModifiedBaseRange, ModifiedBaseRangeData]) => {
				const state = s.accepted.get();
				return r.isConflicting && state.kind === ModifiedBaseRangeStateKind.unrecognized && s.previousNonDiffingState?.kind === ModifiedBaseRangeStateKind.both && s.previousNonDiffingState?.smartCombination;
			}
		);
	}
}

function arrayCount<T>(array: Iterable<T>, predicate: (value: T) => boolean): number {
	let count = 0;
	for (const value of array) {
		if (predicate(value)) {
			count++;
		}
	}
	return count;
}

class ModifiedBaseRangeData {
	constructor(private readonly baseRange: ModifiedBaseRange) {
		this.accepted = observableValue(`BaseRangeState${this.baseRange.baseRange}`, ModifiedBaseRangeState.base);
		this.handledInput1 = observableValue(`BaseRangeHandledState${this.baseRange.baseRange}.Input1`, false);
		this.handledInput2 = observableValue(`BaseRangeHandledState${this.baseRange.baseRange}.Input2`, false);
		this.computedFromDiffing = false;
		this.previousNonDiffingState = undefined;
		this.handled = derived(this, reader => this.handledInput1.read(reader) && this.handledInput2.read(reader));
	}

	public accepted: ISettableObservable<ModifiedBaseRangeState>;
	public handledInput1: ISettableObservable<boolean>;
	public handledInput2: ISettableObservable<boolean>;

	public computedFromDiffing;
	public previousNonDiffingState: ModifiedBaseRangeState | undefined;

	public readonly handled;

	public setAccepted(state: ModifiedBaseRangeState, tx: ITransaction): void {
		this.accepted.set(state, tx);
		this.previousNonDiffingState = undefined;
		this.computedFromDiffing = false;
	}
}

export const enum MergeEditorModelState {
	initializing = 1,
	upToDate = 2,
	updating = 3,
}

class MarkAsHandledUndoRedoElement implements IResourceUndoRedoElement {
	public readonly code = 'undoMarkAsHandled';
	public readonly label = localize('undoMarkAsHandled', 'Undo Mark As Handled');

	public readonly type = UndoRedoElementType.Resource;
	private readonly changes: { state: WeakRef<ModifiedBaseRangeData>; before: HandledState; after: HandledState }[] = [];

	constructor(
		public readonly resource: URI,
		private readonly mergeEditorModelRef: WeakRef<MergeEditorModel>,
	) { }

	public get isEmpty(): boolean { return this.changes.length === 0; }

	public record(state: ModifiedBaseRangeData, handled: boolean | HandledState): void {
		const before = { input1: state.handledInput1.get(), input2: state.handledInput2.get() };
		const after = typeof handled === 'boolean' ? { input1: handled, input2: handled } : handled;
		if (before.input1 !== after.input1 || before.input2 !== after.input2) {
			this.changes.push({ state: new WeakRef(state), before, after });
		}
	}

	public redo(): void { this.apply(true); }
	public undo(): void { this.apply(false); }

	private apply(redo: boolean): void {
		const mergeEditorModel = this.mergeEditorModelRef.deref();
		if (!mergeEditorModel || mergeEditorModel.isDisposed()) {
			return;
		}
		transaction(tx => {
			for (const change of this.changes) {
				const state = change.state.deref();
				if (state) {
					const handled = redo ? change.after : change.before;
					state.handledInput1.set(handled.input1, tx);
					state.handledInput2.set(handled.input2, tx);
				}
			}
		});
	}
}
