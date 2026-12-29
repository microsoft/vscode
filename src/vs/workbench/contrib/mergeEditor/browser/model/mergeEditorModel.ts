/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CompareResult, equals } from '../../../../../base/common/arrays.js';
import { BugIndicatingError } from '../../../../../base/common/errors.js';
import { autorunHandleChanges, derived, IObservable, IReader, ISettableObservable, ITransaction, keepObserved, observableValue, transaction, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ITextModel } from '../../../../../editor/common/model.js';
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
		private readonly options: { resetResult: boolean | 'conflictMarkers' },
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
		this.unhandledConflictsCount = derived(this, reader => {
			const map = this.modifiedBaseRangeResultStates.read(reader);
			let unhandledCount = 0;
			for (const [_key, value] of map) {
				if (!value.handled.read(reader)) {
					unhandledCount++;
				}
			}
			return unhandledCount;
		});
		this.hasUnhandledConflicts = this.unhandledConflictsCount.map(value => /** @description hasUnhandledConflicts */ value > 0);

		this._register(keepObserved(this.modifiedBaseRangeResultStates));
		this._register(keepObserved(this.input1ResultMapping));
		this._register(keepObserved(this.input2ResultMapping));

		const initializePromise = this.initialize();

		this.onInitialized = waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate).then(async () => {
			await initializePromise;
		});

		initializePromise.then(() => {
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
									// Treat a hand resolution already in the working file just like an
									// edit made inside the result pane. Never count raw markers as done.
									const manual = this.options.resetResult === 'conflictMarkers' && state.kind === ModifiedBaseRangeStateKind.unrecognized
										&& !this.getLineRangeInResult(range.baseRange).getLines(this.resultTextModel).some(line => line.startsWith('<<<<<<<'));
									const handled = manual || (state.kind !== ModifiedBaseRangeStateKind.base && state.kind !== ModifiedBaseRangeStateKind.unrecognized);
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

	private async initialize(): Promise<void> {
		if (this.options.resetResult === 'conflictMarkers') {
			await waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate);
			this.replaceConflictMarkers();
			await waitForState(this.diffComputingState, state => state === MergeEditorModelState.upToDate);
		} else if (this.options.resetResult) {
			await this.reset();
		}
	}

	/**
	 * A working file can already contain partial resolutions and unrelated edits.
	 * Only replace a marker block whose contents still match both inputs exactly.
	 * Unrecognized blocks remain editable, including any edits inside the markers.
	 */
	private replaceConflictMarkers(): void {
		const edits: LineRangeEdit[] = [];
		let previousEnd = 0;
		for (const range of this.modifiedBaseRanges.get()) {
			if (!range.isConflicting || range.isEqualChange) { continue; }
			const projected = this.getLineRangeInResult(range.baseRange);
			const lines = projected.getLines(this.resultTextModel);
			const start = lines.findIndex(l => /^<{7,}(?: |$)/.test(l));
			if (start < 0 || projected.startLineNumber + start < previousEnd) { continue; }
			const separator = lines.findIndex(l => /^={7,}$/.test(l));
			const end = lines.findIndex(l => /^>{7,}(?: |$)/.test(l));
			if (start >= separator || separator >= end) { continue; }
			const ancestor = lines.findIndex(l => /^\|{7,}(?: |$)/.test(l));
			const base = range.baseRange.getLines(this.base);
			if (ancestor >= 0 && (ancestor <= start || ancestor >= separator || !equals(lines.slice(ancestor + 1, separator), base))) { continue; }
			const ours = lines.slice(start + 1, ancestor < 0 ? separator : ancestor);
			const theirs = lines.slice(separator + 1, end);
			const first = range.input1Range.getLines(this.input1.textModel);
			const second = range.input2Range.getLines(this.input2.textModel);
			if ((equals(ours, first) && equals(theirs, second)) || (equals(ours, second) && equals(theirs, first))) {
				const block = MergeEditorLineRange.fromLength(projected.startLineNumber + start, end - start + 1);
				edits.push(new LineRangeEdit(block, base));
				previousEnd = block.endLineNumberExclusive;
			}
		}
		if (edits.length) {
			this.resultTextModel.pushStackElement();
			this.resultTextModel.pushEditOperations(null, new LineEdits(edits).toEdits(this.resultTextModel.getLineCount()), () => null);
			this.resultTextModel.pushStackElement();
		}
	}

	private resettingResult = false;

	public async reset(confirmedVersion?: number): Promise<void> {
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
				if (range.input1Diffs.length === 0) {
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
				state.accepted.set(newState, tx);
				state.computedFromDiffing = false;
				state.previousNonDiffingState = undefined;
				state.handledInput1.set(handled, tx);
				state.handledInput2.set(handled, tx);
			}

			if (undo) {
				this.resultTextModel.pushStackElement();
				if (!undo.isEmpty) {
					this.undoRedoService.pushElement(undo, group);
				}
			}
			this.resettingResult = !!undo;
			try {
				this.resultTextModel.pushEditOperations(null, [{
					range: new Range(1, 1, Number.MAX_SAFE_INTEGER, 1),
					text: this.computeAutoMergedResult()
				}], () => null, group);
			} finally {
				this.resettingResult = false;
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
	public get isApplyingEditInResult(): boolean { return this.resettingResult || this.resultTextModelDiffs.isApplyingChange; }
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

	public getLineRangeInResult(baseRange: MergeEditorLineRange, reader?: IReader): MergeEditorLineRange {
		return this.resultTextModelDiffs.getResultLineRange(baseRange, reader);
	}

	public hasEditsAcrossBoundary(range: ModifiedBaseRange, reader?: IReader): boolean {
		return this.resultTextModelDiffs.hasEditsAcrossBoundary(range.baseRange, reader);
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
				const resultRange = this.resultTextModelDiffs.getResultLineRange(baseRange.baseRange);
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
		this.applyState(baseRange, state, true, tx);
	}

	/** Reopen just this conflict. Group the content and both handled flags for undo/redo. */
	public resetConflict(baseRange: ModifiedBaseRange, tx: ITransaction): void {
		this.resultTextModel.pushStackElement();
		this.applyState(baseRange, ModifiedBaseRangeState.base, false, tx);
		this.resultTextModel.pushStackElement();
	}

	private applyState(baseRange: ModifiedBaseRange, state: ModifiedBaseRangeState, handled: boolean, tx: ITransaction): void {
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

		existingState.accepted.set(effectiveState, tx);
		existingState.previousNonDiffingState = undefined;
		existingState.computedFromDiffing = false;

		const undo = new MarkAsHandledUndoRedoElement(this.resultTextModel.uri, new WeakRef(this));
		undo.record(existingState, handled);
		if (!undo.isEmpty) {
			this.undoRedoService.pushElement(undo, group);
		}

		if (edit) {
			this.resultTextModel.pushStackElement();
			this.resultTextModelDiffs.applyEditRelativeToOriginal(edit, tx, group);
			this.resultTextModel.pushStackElement();
		}

		existingState.handledInput1.set(handled, tx);
		existingState.handledInput2.set(handled, tx);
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
		if (state.handled.get() === handled) {
			return;
		}

		const dataRef = new WeakRef(ModifiedBaseRangeData);
		const modelRef = new WeakRef(this);

		this.undoRedoService.pushElement({
			type: UndoRedoElementType.Resource,
			resource: this.resultTextModel.uri,
			code: 'setInputHandled',
			label: localize('setInputHandled', "Set Input Handled"),
			redo() {
				const model = modelRef.deref();
				const data = dataRef.deref();
				if (model && !model.isDisposed() && data) {
					transaction(tx => {
						if (inputNumber === 1) {
							state.handledInput1.set(handled, tx);
						} else {
							state.handledInput2.set(handled, tx);
						}
					});
				}
			},
			undo() {
				const model = modelRef.deref();
				const data = dataRef.deref();
				if (model && !model.isDisposed() && data) {
					transaction(tx => {
						if (inputNumber === 1) {
							state.handledInput1.set(!handled, tx);
						} else {
							state.handledInput2.set(!handled, tx);
						}
					});
				}
			},
		});

		if (inputNumber === 1) {
			state.handledInput1.set(handled, tx);
		} else {
			state.handledInput2.set(handled, tx);
		}
	}

	public setHandled(baseRange: ModifiedBaseRange, handled: boolean | { input1: boolean; input2: boolean }, tx: ITransaction): void {
		const state = this.modifiedBaseRangeResultStates.get().get(baseRange)!;
		state.handledInput1.set(typeof handled === 'boolean' ? handled : handled.input1, tx);
		state.handledInput2.set(typeof handled === 'boolean' ? handled : handled.input2, tx);
	}

	public readonly unhandledConflictsCount;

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
			if (state.handled.get()) {
				continue;
			}
			const resultRange = this.resultTextModelDiffs.getResultLineRange(range.baseRange);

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
	private readonly changes: { state: WeakRef<ModifiedBaseRangeData>; input1: boolean; input2: boolean; handled: boolean }[] = [];

	constructor(
		public readonly resource: URI,
		private readonly mergeEditorModelRef: WeakRef<MergeEditorModel>,
	) { }

	public get isEmpty(): boolean { return this.changes.length === 0; }

	public record(state: ModifiedBaseRangeData, handled: boolean): void {
		const input1 = state.handledInput1.get();
		const input2 = state.handledInput2.get();
		if (input1 !== handled || input2 !== handled) {
			this.changes.push({ state: new WeakRef(state), input1, input2, handled });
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
					state.handledInput1.set(redo ? change.handled : change.input1, tx);
					state.handledInput2.set(redo ? change.handled : change.input2, tx);
				}
			}
		});
	}
}
