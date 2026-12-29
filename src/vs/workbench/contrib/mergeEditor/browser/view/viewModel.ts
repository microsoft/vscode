/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findLast } from '../../../../../base/common/arraysFind.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { derived, derivedObservableWithWritableCache, IObservable, IReader, ITransaction, observableValue, transaction } from '../../../../../base/common/observable.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ScrollType } from '../../../../../editor/common/editorCommon.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { MergeEditorLineRange } from '../model/lineRange.js';
import { MergeEditorModel } from '../model/mergeEditorModel.js';
import { InputNumber, ModifiedBaseRange, ModifiedBaseRangeState, ModifiedBaseRangeStateKind } from '../model/modifiedBaseRange.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { BaseCodeEditorView } from './editors/baseCodeEditorView.js';
import { CodeEditorView } from './editors/codeEditorView.js';
import { InputCodeEditorView } from './editors/inputCodeEditorView.js';
import { ResultCodeEditorView } from './editors/resultCodeEditorView.js';

export class MergeEditorViewModel extends Disposable {
	private readonly manuallySetActiveModifiedBaseRange;

	private readonly attachedHistory;

	constructor(
		public readonly model: MergeEditorModel,
		public readonly inputCodeEditorView1: InputCodeEditorView,
		public readonly inputCodeEditorView2: InputCodeEditorView,
		public readonly resultCodeEditorView: ResultCodeEditorView,
		public readonly baseCodeEditorView: IObservable<BaseCodeEditorView | undefined>,
		public readonly showNonConflictingChanges: IObservable<boolean>,
		public readonly curvedConnectors: IObservable<boolean>,
		private readonly currentInput: InputNumber,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.manuallySetActiveModifiedBaseRange = observableValue<
			{ range: ModifiedBaseRange | undefined; counter: number }
		>(this, { range: undefined, counter: 0 });
		this.attachedHistory = this._register(new AttachedHistory(this.model.resultTextModel));
		this.shouldUseAppendInsteadOfAccept = observableConfigValue<boolean>(
			'mergeEditor.shouldUseAppendInsteadOfAccept',
			false,
			this.configurationService,
		);
		this.counter = 0;
		this.lastFocusedEditor = derivedObservableWithWritableCache<
			{ view: CodeEditorView | undefined; counter: number }
		>(this, (reader, lastValue) => {
			const editors = [
				this.inputCodeEditorView1,
				this.inputCodeEditorView2,
				this.resultCodeEditorView,
				this.baseCodeEditorView.read(reader),
			];
			const view = editors.find((e) => e && e.isFocused.read(reader));
			return view ? { view, counter: this.counter++ } : lastValue || { view: undefined, counter: this.counter++ };
		});
		this.baseShowDiffAgainst = derived<1 | 2 | undefined>(this, reader => {
			const lastFocusedEditor = this.lastFocusedEditor.read(reader);
			if (lastFocusedEditor.view === this.inputCodeEditorView1) {
				return 1;
			} else if (lastFocusedEditor.view === this.inputCodeEditorView2) {
				return 2;
			}
			return undefined;
		});
		this.focusedEditorType = derived<MergeEditorType | undefined>(this, reader => {
			const lastFocusedEditor = this.lastFocusedEditor.read(reader);

			if (!lastFocusedEditor.view) {
				return undefined;
			}

			if (lastFocusedEditor.view === this.inputCodeEditorView1) {
				return 'input1';
			} else if (lastFocusedEditor.view === this.inputCodeEditorView2) {
				return 'input2';
			} else if (lastFocusedEditor.view === this.resultCodeEditorView) {
				return 'result';
			} else if (lastFocusedEditor.view === this.baseCodeEditorView.read(reader)) {
				return 'base';
			}

			return undefined;
		});
		this.selectionInBase = derived(this, reader => {
			const sourceEditor = this.lastFocusedEditor.read(reader).view;
			if (!sourceEditor) {
				return undefined;
			}
			const selections = sourceEditor.selection.read(reader) || [];

			const rangesInBase = selections.map((selection) => {
				if (sourceEditor === this.inputCodeEditorView1) {
					return this.model.translateInputRangeToBase(1, selection);
				} else if (sourceEditor === this.inputCodeEditorView2) {
					return this.model.translateInputRangeToBase(2, selection);
				} else if (sourceEditor === this.resultCodeEditorView) {
					return this.model.translateResultRangeToBase(selection);
				} else if (sourceEditor === this.baseCodeEditorView.read(reader)) {
					return selection;
				} else {
					return selection;
				}
			});

			return {
				rangesInBase,
				sourceEditor
			};
		});
		this.activeModifiedBaseRange = derived(this,
			(reader) => {
				/** @description activeModifiedBaseRange */
				const focusedEditor = this.lastFocusedEditor.read(reader);
				const manualRange = this.manuallySetActiveModifiedBaseRange.read(reader);
				if (manualRange.counter > focusedEditor.counter) {
					return manualRange.range;
				}

				if (!focusedEditor.view) {
					return;
				}
				const cursorLineNumber = focusedEditor.view.cursorLineNumber.read(reader);
				if (!cursorLineNumber) {
					return undefined;
				}

				const modifiedBaseRanges = this.model.modifiedBaseRanges.read(reader);
				return modifiedBaseRanges.find((r) => {
					const range = this.getRangeOfModifiedBaseRange(focusedEditor.view!, r, reader);
					return range.isEmpty
						? range.startLineNumber === cursorLineNumber
						: range.contains(cursorLineNumber);
				});
			}
		);

		let lastVersion = this.model.resultTextModel.getAlternativeVersionId();
		this._register(resultCodeEditorView.editor.onDidChangeModelContent(e => {
			const before = lastVersion;
			lastVersion = this.model.resultTextModel.getAlternativeVersionId();
			if (this.model.isApplyingEditInResult || e.isRedoing || e.isUndoing) {
				return;
			}

			const curved = this.curvedConnectors.get();
			const baseRangeStates = new Map<ModifiedBaseRange, { input1: boolean; input2: boolean }>();

			for (const change of e.changes) {
				const rangeInBase = this.model.translateResultRangeToBase(Range.lift(change.range));
				const baseRanges = this.model.findModifiedBaseRangesInRange(MergeEditorLineRange.fromLength(rangeInBase.startLineNumber, rangeInBase.endLineNumber - rangeInBase.startLineNumber));
				if (baseRanges.length === 1) {
					const isHandled = this.model.isHandled(baseRanges[0]).get();
					if (!isHandled) {
						const range = baseRanges[0];
						baseRangeStates.set(range, {
							input1: curved && this.model.isInputHandled(range, 1).get(),
							input2: curved && this.model.isInputHandled(range, 2).get(),
						});
					}
				}
			}

			if (baseRangeStates.size === 0) {
				return;
			}

			const element = {
				model: this.model,
				redo() {
					transaction(tx => {
						/** @description Mark conflicts touched by manual edits as handled */
						for (const r of baseRangeStates.keys()) {
							if (this.model.hasBaseRange(r)) { this.model.setHandled(r, true, tx); }
						}
					});
				},
				undo() {
					transaction(tx => {
						/** @description Mark conflicts touched by manual edits as handled */
						for (const [r, previous] of baseRangeStates) {
							if (this.model.hasBaseRange(r)) { this.model.setHandled(r, previous, tx); }
						}
					});
				},
			};
			// One typing event can contain several undo stops. A manual decision
			// persists until the first edit in that event is undone.
			this.attachedHistory.pushAttachedHistoryElement(element, curved ? before + 1 : lastVersion);
			element.redo();
		}));
	}

	public readonly shouldUseAppendInsteadOfAccept;

	private counter;
	private readonly lastFocusedEditor;

	public readonly baseShowDiffAgainst;

	/**
	 * Returns an observable that tracks which editor type is currently focused
	 */
	public readonly focusedEditorType;

	public readonly selectionInBase;

	public get leftInput(): InputCodeEditorView {
		return this.curvedConnectors.get() && this.currentInput === 2 ? this.inputCodeEditorView2 : this.inputCodeEditorView1;
	}

	public get rightInput(): InputCodeEditorView {
		return this.curvedConnectors.get() && this.currentInput === 2 ? this.inputCodeEditorView1 : this.inputCodeEditorView2;
	}

	/** Result edits outside the merge regions have no input actions. The last
	 * region before each edit gives the line offset in the unchanged gap. */
	public readonly resultOnlyChanges = derived(this, reader => {
		const regions = this.model.modifiedBaseRanges.read(reader);
		const changes = [];
		let index = 0;
		for (const diff of this.model.baseResultDiffs.read(reader)) {
			while (index < regions.length && regions[index].baseRange.endLineNumberExclusive < diff.inputRange.startLineNumber) {
				index++;
			}
			if (regions[index]?.baseRange.intersectsOrTouches(diff.inputRange)) { continue; }
			const previous = regions[index - 1];
			const inputRange = (side: InputNumber) => diff.inputRange.delta(previous
				? previous.getInputRange(side).endLineNumberExclusive - previous.baseRange.endLineNumberExclusive : 0);
			changes.push({ result: diff.outputRange, input1: inputRange(1), input2: inputRange(2) });
		}
		return changes;
	});

	public getResolution(range: ModifiedBaseRange, input: InputNumber | undefined, reader: IReader): 'unresolved' | 'accepted' | 'ignored' | 'automatic' | 'manual' {
		const state = this.model.getState(range).read(reader);
		if (state.kind === ModifiedBaseRangeStateKind.unrecognized || this.model.hasEditsAcrossBoundary(range, reader)) { return 'manual'; }
		if (!(input ? this.model.isInputHandled(range, input) : this.model.isHandled(range)).read(reader)) { return 'unresolved'; }
		if (!range.isConflicting || range.isEqualChange) { return 'automatic'; }
		return (input ? state.includesInput(input) : state.kind !== ModifiedBaseRangeStateKind.base) ? 'accepted' : 'ignored';
	}

	private getRangeOfModifiedBaseRange(editor: CodeEditorView, modifiedBaseRange: ModifiedBaseRange, reader: IReader | undefined): MergeEditorLineRange {
		if (editor === this.resultCodeEditorView) {
			return this.model.getLineRangeInResult(modifiedBaseRange.baseRange, reader);
		} else if (editor === this.baseCodeEditorView.get()) {
			return modifiedBaseRange.baseRange;
		} else {
			const input = editor === this.inputCodeEditorView1 ? 1 : 2;
			return modifiedBaseRange.getInputRange(input);
		}
	}

	public readonly activeModifiedBaseRange;

	public setActiveModifiedBaseRange(range: ModifiedBaseRange | undefined, tx: ITransaction): void {
		this.manuallySetActiveModifiedBaseRange.set({ range, counter: this.counter++ }, tx);
	}

	public setState(
		baseRange: ModifiedBaseRange,
		state: ModifiedBaseRangeState,
		tx: ITransaction,
		inputNumber: InputNumber,
	): void {
		this.manuallySetActiveModifiedBaseRange.set({ range: baseRange, counter: this.counter++ }, tx);
		this.model.setState(baseRange, state, inputNumber, tx);
		this.lastFocusedEditor.clearCache(tx);
	}

	private goToConflict(getModifiedBaseRange: (editor: CodeEditorView, curLineNumber: number) => ModifiedBaseRange | undefined): void {
		let editor = this.lastFocusedEditor.get().view;
		if (!editor) {
			editor = this.resultCodeEditorView;
		}
		const curLineNumber = editor.editor.getPosition()?.lineNumber;
		if (curLineNumber === undefined) {
			return;
		}
		const modifiedBaseRange = getModifiedBaseRange(editor, curLineNumber);
		if (modifiedBaseRange) {
			const range = this.getRangeOfModifiedBaseRange(editor, modifiedBaseRange, undefined);
			editor.editor.focus();

			let startLineNumber = range.startLineNumber;
			let endLineNumberExclusive = range.endLineNumberExclusive;
			if (range.startLineNumber > editor.editor.getModel()!.getLineCount()) {
				transaction(tx => {
					this.setActiveModifiedBaseRange(modifiedBaseRange, tx);
				});
				startLineNumber = endLineNumberExclusive = editor.editor.getModel()!.getLineCount();
			}

			editor.editor.setPosition({
				lineNumber: startLineNumber,
				column: editor.editor.getModel()!.getLineFirstNonWhitespaceColumn(startLineNumber),
			});
			editor.editor.revealLinesNearTop(startLineNumber, endLineNumberExclusive, ScrollType.Smooth);
		}
	}

	public goToNextModifiedBaseRange(predicate: (m: ModifiedBaseRange) => boolean): void {
		this.goToConflict(
			(e, l) =>
				this.model.modifiedBaseRanges
					.get()
					.find(
						(r) =>
							predicate(r) &&
							this.getRangeOfModifiedBaseRange(e, r, undefined).startLineNumber > l
					) ||
				this.model.modifiedBaseRanges
					.get()
					.find((r) => predicate(r))
		);
	}

	public goToPreviousModifiedBaseRange(predicate: (m: ModifiedBaseRange) => boolean): void {
		this.goToConflict(
			(e, l) =>
				findLast(
					this.model.modifiedBaseRanges.get(),
					(r) =>
						predicate(r) &&
						this.getRangeOfModifiedBaseRange(e, r, undefined).endLineNumberExclusive < l
				) ||
				findLast(
					this.model.modifiedBaseRanges.get(),
					(r) => predicate(r)
				)
		);
	}

	public canApplyChange(range: ModifiedBaseRange): boolean {
		return !this.curvedConnectors.get() || (this.model.isUpToDate.get() && this.model.hasBaseRange(range)
			&& this.model.getState(range).get().kind !== ModifiedBaseRangeStateKind.unrecognized && !this.model.hasEditsAcrossBoundary(range));
	}

	public toggleActiveConflict(inputNumber: 1 | 2): void {
		const activeModifiedBaseRange = this.activeModifiedBaseRange.get();
		if (!activeModifiedBaseRange) {
			this.notificationService.error(localize('noConflictMessage', "There is currently no conflict focused that can be toggled."));
			return;
		}
		if (!this.canApplyChange(activeModifiedBaseRange)) {
			this.notificationService.info(localize('manualConflict', "Use Reset Conflict before replacing a manual edit."));
			return;
		}
		transaction(tx => {
			/** @description Toggle Active Conflict */
			this.setState(
				activeModifiedBaseRange,
				this.model.getState(activeModifiedBaseRange).get().toggle(inputNumber),
				tx,
				inputNumber,
			);
		});
	}

	public acceptAll(inputNumber: 1 | 2): void {
		transaction(tx => {
			/** @description Toggle Active Conflict */
			for (const range of this.model.modifiedBaseRanges.get()) {
				if (!this.canApplyChange(range) || (this.curvedConnectors.get() && !range.getInputDiffs(inputNumber).length)) {
					continue;
				}
				this.setState(
					range,
					this.model.getState(range).get().withInputValue(inputNumber, true),
					tx,
					inputNumber
				);
			}
		});
	}
}

class AttachedHistory extends Disposable {
	private readonly attachedHistory: { element: IAttachedHistoryElement; altId: number }[];
	private previousAltId: number;

	constructor(model: ITextModel) {
		super();
		this.attachedHistory = [];
		this.previousAltId = model.getAlternativeVersionId();

		this._register(model.onDidChangeContent((e) => {
			const currentAltId = model.getAlternativeVersionId();

			if (e.isRedoing) {
				for (const item of this.attachedHistory) {
					if (this.previousAltId < item.altId && item.altId <= currentAltId) {
						item.element.redo();
					}
				}
			} else if (e.isUndoing) {
				for (let i = this.attachedHistory.length - 1; i >= 0; i--) {
					const item = this.attachedHistory[i];
					if (currentAltId < item.altId && item.altId <= this.previousAltId) {
						item.element.undo();
					}
				}

			} else {
				// The user destroyed the redo stack by performing a non redo/undo operation.
				// Thus we also need to remove all history elements after the last version id.
				while (
					this.attachedHistory.length > 0
					&& this.attachedHistory[this.attachedHistory.length - 1]!.altId > this.previousAltId
				) {
					this.attachedHistory.pop();
				}
			}

			this.previousAltId = currentAltId;
		}));
	}

	/**
	 * Pushes an history item that is tied to the last text edit (or an extension of it).
	 * When the last text edit is undone/redone, so is is this history item.
	 */
	public pushAttachedHistoryElement(element: IAttachedHistoryElement, altId: number): void {
		this.attachedHistory.push({ altId, element });
	}
}

interface IAttachedHistoryElement {
	undo(): void;
	redo(): void;
}

export type MergeEditorType = 'input1' | 'input2' | 'result' | 'base';
