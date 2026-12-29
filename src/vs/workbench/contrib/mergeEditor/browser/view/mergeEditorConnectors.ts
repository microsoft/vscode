/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { CurvedConnectors } from '../../../../../editor/browser/widget/diffEditor/features/curvedConnectors.js';
import { EditorPair, MappedEditorScrolling } from '../../../../../editor/browser/widget/diffEditor/utils/mappedScrolling.js';
import { LineRange } from '../../../../../editor/common/core/ranges/lineRange.js';
import { localize } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { LineRangeMapping, MappingAlignment } from '../model/mapping.js';
import { ModifiedBaseRange, ModifiedBaseRangeState, ModifiedBaseRangeStateKind } from '../model/modifiedBaseRange.js';
import { InputCodeEditorView } from './editors/inputCodeEditorView.js';
import { MergeEditorViewModel } from './viewModel.js';

export class MergeEditorConnectors extends Disposable {
	constructor(
		private readonly viewModel: MergeEditorViewModel,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.addGutter(viewModel.leftInput, true);
		this.addGutter(viewModel.rightInput, false);

		this._register(autorun(reader => {
			const { model, inputCodeEditorView1, inputCodeEditorView2, resultCodeEditorView } = viewModel;
			const base = viewModel.baseCodeEditorView.read(reader);
			const panes: { editor: ICodeEditor; diffs: IObservable<readonly LineRangeMapping[]> }[] = [
				{ editor: inputCodeEditorView1.editor, diffs: model.baseInput1Diffs },
				{ editor: inputCodeEditorView2.editor, diffs: model.baseInput2Diffs },
				{ editor: resultCodeEditorView.editor, diffs: model.baseResultDiffs },
			];
			if (base) {
				panes.push({ editor: base.editor, diffs: constObservable([]) });
			}

			// Project each pair through the common base. Preserve zero-length ranges
			// (the regular view-zone alignment expands them to include a neighbor).
			const pairs: EditorPair[] = [];
			for (const [i, a] of panes.entries()) {
				for (const b of panes.slice(i + 1)) {
					pairs.push({
						original: a.editor,
						modified: b.editor,
						mappings: derived(reader => MappingAlignment.compute(a.diffs.read(reader), b.diffs.read(reader))
							.map(m => ({ original: m.output1Range, modified: m.output2Range }))),
					});
				}
			}
			reader.store.add(new MappedEditorScrolling(resultCodeEditorView.editor, pairs));
		}));
	}

	private addGutter(input: InputCodeEditorView, left: boolean): void {
		const { model, resultCodeEditorView, showNonConflictingChanges } = this.viewModel;
		const changes = derived(reader => {
			const showAll = showNonConflictingChanges.read(reader);
			const items: { range?: ModifiedBaseRange; original: LineRange; modified: LineRange }[] = model.modifiedBaseRanges.read(reader)
				.filter(range => range.getInputDiffs(input.inputNumber).length && (showAll || range.isConflicting || !model.isHandled(range).read(reader)))
				.map(range => {
					const side = range.getInputRange(input.inputNumber);
					let result: LineRange = model.getLineRangeInResult(range.baseRange, reader);
					const state = model.getState(range).read(reader);
					if (this.viewModel.getResolution(range, input.inputNumber, reader) === 'ignored') {
						const boundary = left ? result.startLineNumber : result.endLineNumberExclusive;
						result = new LineRange(boundary, boundary);
					} else if (state.kind === ModifiedBaseRangeStateKind.both && (!state.smartCombination || range.baseRange.isEmpty)
						&& result.length === range.input1Range.length + range.input2Range.length) {
						// For two concatenated changes, point each band at its own lines.
						const start = state.firstInput === input.inputNumber ? result.startLineNumber : result.endLineNumberExclusive - side.length;
						result = LineRange.ofLength(start, side.length);
					}
					return { range, original: left ? side : result, modified: left ? result : side };
				});
			const manual = this.viewModel.resultOnlyChanges.read(reader);
			for (const edit of manual) {
				const side = input.inputNumber === 1 ? edit.input1 : edit.input2;
				items.push({ original: left ? side : edit.result, modified: left ? edit.result : side });
			}
			return manual.length ? items.sort((a, b) => LineRange.compareByStart(a.original, b.original)) : items;
		});

		const result = resultCodeEditorView.editor;
		const connectors = this._register(new CurvedConnectors(
			left ? input.editor : result, left ? result : input.editor, { width: 70, controls: left ? 'left' : 'right' }, changes,
			(item, path, actions, store) => {
				if (item.range) {
					this.createActions(item.range, input, left, path, actions, store);
				} else {
					path.classList.add('manual');
				}
			}
		));
		input.gutter.appendChild(connectors.element);
		this._register(autorun(reader => {
			const sashes = input.boundarySashes.read(reader);
			const sash = left ? sashes.right : sashes.left;
			if (sash) {
				reader.store.add(connectors.linkSash(sash));
			}
		}));
	}

	private createActions(range: ModifiedBaseRange, input: InputCodeEditorView, left: boolean, path: SVGElement, container: HTMLElement, store: DisposableStore): void {
		const vm = this.viewModel;
		const { model } = vm;
		const side = input.inputNumber;
		const bar = store.add(new ActionBar(container, { ariaLabel: localize('resolutionActions', "Resolve change at line {0}", range.getInputRange(side).startLineNumber) }));

		store.add(autorun(reader => {
			bar.clear();
			if (!model.hasBaseRange(range)) { return; }

			const state = model.getState(range).read(reader);
			const resolution = vm.getResolution(range, side, reader);
			const enabled = model.isUpToDate.read(reader);
			path.setAttribute('class', resolution);
			reader.store.add(autorun(reader => {
				path.classList.toggle('focused', vm.activeModifiedBaseRange.read(reader) === range);
			}));
			container.className = 'connector-actions ' + resolution;

			const action = (id: string, icon: ThemeIcon, label: string, run?: () => void) => toAction({
				id: 'mergeEditor.' + id, label, tooltip: label, class: ThemeIcon.asClassName(icon),
				enabled: enabled && !!run,
				run: () => {
					if (!model.isDisposed() && model.isUpToDate.read(undefined) && model.hasBaseRange(range)) {
						vm.resultCodeEditorView.editor.focus();
						return run?.();
					}
				}
			});
			const accept = (newState: ModifiedBaseRangeState) => {
				if (!vm.canApplyChange(range)) { return; }
				model.resultTextModel.pushStackElement();
				transaction(tx => vm.setState(range, newState, tx, side));
			};
			const arrow = left ? Codicon.chevronRight : Codicon.chevronLeft;
			const acceptBoth = () => accept(ModifiedBaseRangeState.base.withInputValue(vm.leftInput.inputNumber, true)
				.withInputValue(vm.rightInput.inputNumber, true, range.canBeCombined));
			const actions = [];
			if (resolution === 'unresolved') {
				actions.push(action('ignore', Codicon.close, localize('ignore', "Ignore This Change"), () => {
					transaction(tx => {
						vm.setActiveModifiedBaseRange(range, tx);
						model.setInputHandled(range, side, true, tx);
					});
				}));
				if (left && range.canBeCombined) {
					actions.push(action('combine', Codicon.gitMerge, range.isOrderRelevant
						? localize('both', "Accept Both (Left First)") : localize('combine', "Combine Compatible Changes"),
					acceptBoth));
				}
				actions.push(action('accept', arrow, left ? localize('left', "Accept from Left") : localize('right', "Accept from Right"),
					() => accept(ModifiedBaseRangeState.base.withInputValue(side, true))));
			} else if (resolution === 'automatic') {
				actions.push(action('automatic', Codicon.gitMerge, localize('automatic', "Automatically Merged")));
			} else {
				const status = resolution === 'manual'
					? action('manual', Codicon.edit, localize('manual', "Manually Edited"))
					: resolution === 'accepted'
						? action('accepted', Codicon.check, localize('accepted', "Accepted"))
						: action('ignored', Codicon.circleSlash, localize('ignored', "Ignored"));
				actions.push(status);
				if (resolution === 'ignored' && state.includesInput(input.otherInputNumber)) {
					actions.push(action('add', arrow, range.canBeCombined
						? localize('combineOther', "Combine with Accepted Change") : localize('both', "Accept Both (Left First)"),
					acceptBoth));
				} else if (range.isConflicting && (resolution !== 'manual' || left)) {
					actions.push(action('resetConflict', Codicon.discard, localize('resetConflict', "Reset Conflict"), () => this.reset(range)));
				}
			}
			bar.push(left ? actions : actions.reverse(), { icon: true, label: false });
		}));
	}

	private async reset(range: ModifiedBaseRange): Promise<void> {
		const { model } = this.viewModel;
		const version = model.resultTextModel.getVersionId();
		if (model.hasEditsAcrossBoundary(range)) {
			this.notificationService.info(localize('overlap', "This edit extends outside the conflict. Edit the result directly to keep the surrounding changes."));
			return;
		}
		if (model.getState(range).get().kind === ModifiedBaseRangeStateKind.unrecognized) {
			const { confirmed } = await this.dialogService.confirm({
				message: localize('confirmReset', "Discard manual edits in this conflict?"),
				detail: localize('confirmResetDetail', "The result for this conflict will be restored to the common base."),
				primaryButton: localize('resetConflict', "Reset Conflict"),
			});
			if (!confirmed) { return; }
		}
		if (this._store.isDisposed || model.isDisposed() || !model.isUpToDate.get() || version !== model.resultTextModel.getVersionId() || !model.hasBaseRange(range)) { return; }
		transaction(tx => {
			this.viewModel.setActiveModifiedBaseRange(range, tx);
			model.resetConflict(range, tx);
		});
	}
}
