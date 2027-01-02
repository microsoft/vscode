/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { connectorTextGap, CurvedConnectors } from '../../../../../editor/browser/widget/diffEditor/features/curvedConnectors.js';
import { EditorPair, MappedEditorScrolling } from '../../../../../editor/browser/widget/diffEditor/utils/mappedScrolling.js';
import { localize } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { LineRangeMapping, MappingAlignment } from '../model/mapping.js';
import { ModifiedBaseRange, ModifiedBaseRangeStateKind } from '../model/modifiedBaseRange.js';
import { InputCodeEditorView } from './editors/inputCodeEditorView.js';
import { MergeEditorUnchangedRegions } from './mergeEditorUnchangedRegions.js';
import { MergeEditorViewModel } from './viewModel.js';

// Two 20px actions per input and one in the result, with 4px on either side.
export const inputActionsWidth = 48;
export const resultActionsWidth = 28;

export class MergeEditorConnectors extends Disposable {
	constructor(
		private readonly viewModel: MergeEditorViewModel,
		private readonly regions: MergeEditorUnchangedRegions,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		const resultMargin = this.createActionMargin(viewModel.resultCodeEditorView.editor, resultActionsWidth);
		this.addGutter(viewModel.leftInput, true, resultMargin);
		this.addGutter(viewModel.rightInput, false, resultMargin);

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

	private createActionMargin(editor: ICodeEditor, width: number): HTMLElement {
		const margin = editor.getContainerDomNode().appendChild($('div.merge-connector-margin'));
		this._register(toDisposable(() => margin.remove()));
		const layout = () => {
			const { lineNumbersLeft, contentLeft, contentWidth } = editor.getLayoutInfo();
			const innerNumbers = lineNumbersLeft > contentLeft;
			const start = innerNumbers ? contentLeft + contentWidth : contentLeft - connectorTextGap - width;
			margin.style.left = start + 'px';
			margin.style.width = width + 'px';
		};
		this._register(editor.onDidLayoutChange(layout));
		layout();
		return margin;
	}

	private addGutter(input: InputCodeEditorView, left: boolean, resultMargin: HTMLElement): void {
		const { model, resultCodeEditorView, showNonConflictingChanges } = this.viewModel;
		const changes = derived(reader => {
			const showAll = showNonConflictingChanges.read(reader);
			return model.modifiedBaseRanges.read(reader)
				.filter(range => range.getInputDiffs(input.inputNumber).length && (showAll || !range.isNonConflicting || !model.isHandled(range).read(reader)))
				.map(range => {
					const side = range.getInputRange(input.inputNumber);
					// Both inputs track the full result, including an appended alternative.
					const result = model.getLineRangeInResult(range.baseRange, reader);
					return { range, original: left ? side : result, modified: left ? result : side };
				});
		});

		const result = resultCodeEditorView.editor;
		const original = left ? input.editor : result;
		const modified = left ? result : input.editor;
		const connectors = this._register(new CurvedConnectors(
			original, modified, {
				width: 34,
				controls: left ? 'left' : 'right',
				actionHost: this.createActionMargin(input.editor, inputActionsWidth),
				oppositeActionHost: resultMargin,
			}, changes, this.regions.between(original, modified),
			(item, { path, actions, store, oppositeActions }) => {
				const ownsResult = left || !item.range.getInputDiffs(input.otherInputNumber).length;
				this.createActions(item.range, input, left, path, actions, ownsResult ? oppositeActions : undefined, store);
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

	private createActions(range: ModifiedBaseRange, input: InputCodeEditorView, left: boolean, path: SVGElement, container: HTMLElement, resultContainer: HTMLElement | undefined, store: DisposableStore): void {
		const vm = this.viewModel;
		const { model } = vm;
		const side = input.inputNumber;
		const bar = store.add(new ActionBar(container, { ariaLabel: localize('resolutionActions', "Resolve change at line {0}", range.getInputRange(side).startLineNumber) }));
		const resultBar = resultContainer && store.add(new ActionBar(resultContainer, { ariaLabel: localize('resultActions', "Result actions") }));
		path.classList.add('merge-change');
		path.classList.toggle('conflicting', !range.isNonConflicting);

		store.add(autorun(reader => {
			bar.clear();
			resultBar?.clear();
			if (!model.hasBaseRange(range)) { return; }

			const state = model.getState(range).read(reader);
			const handled = model.isInputHandled(range, side).read(reader);
			const otherHandled = model.isInputHandled(range, input.otherInputNumber).read(reader);
			const enabled = model.isUpToDate.read(reader);
			const manual = state.kind === ModifiedBaseRangeStateKind.unrecognized;
			path.classList.toggle('handled', handled);
			container.classList.toggle('unresolved', !handled);
			const action = (id: string, icon: ThemeIcon, label: string, run: () => void) => toAction({
				id: 'mergeEditor.' + id, label, tooltip: label, class: ThemeIcon.asClassName(icon), enabled,
				run: () => {
					if (!model.isDisposed() && model.isUpToDate.read(undefined) && model.hasBaseRange(range)) {
						vm.resultCodeEditorView.editor.focus();
						return run();
					}
				}
			});
			const options = { icon: true, label: false };
			if (!handled && !manual) {
				const ignore = action('ignore', Codicon.close, localize('ignore', "Ignore This Change"), () => {
					transaction(tx => {
						vm.setActiveModifiedBaseRange(range, tx);
						model.setInputHandled(range, side, true, tx);
					});
				});
				const accept = () => transaction(tx => {
					vm.setActiveModifiedBaseRange(range, tx);
					model.applyDecisions([range], side, tx);
				});
				const take = state.includesInput(input.otherInputNumber)
					? action('append', Codicon.newLine, left ? localize('appendLeft', "Append from Left") : localize('appendRight', "Append from Right"), accept)
					: action('accept', left ? Codicon.chevronRight : Codicon.chevronLeft, left ? localize('left', "Accept from Left") : localize('right', "Accept from Right"), accept);
				bar.push(left ? [ignore, take] : [take, ignore], options);
			}

			if (resultBar) {
				if (handled || otherHandled || manual) {
					resultBar.push(action('resetConflict', Codicon.discard, range.isNonConflicting
						? localize('resetChange', "Reset Change") : localize('resetConflict', "Reset Conflict"), () => this.reset(range)), options);
				} else if (range.isSimpleConflict) {
					resultBar.push(action('resolve', Codicon.wand, localize('resolve', "Resolve"), () => {
						transaction(tx => {
							vm.setActiveModifiedBaseRange(range, tx);
							model.applyDecisions([range], 'resolve', tx);
						});
					}), options);
				}
			}
		}));
	}

	private async reset(range: ModifiedBaseRange): Promise<void> {
		const { model } = this.viewModel;
		const version = model.resultTextModel.getVersionId();
		if (!model.canResetConflict(range)) {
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
