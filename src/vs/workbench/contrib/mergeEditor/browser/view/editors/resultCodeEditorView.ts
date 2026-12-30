/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { reset } from '../../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { renderLabelWithIcons } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { CompareResult } from '../../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { BugIndicatingError } from '../../../../../../base/common/errors.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, autorunWithStore, derived, IObservable, observableFromEvent } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { addConnectorLineStarts } from '../../../../../../editor/browser/widget/diffEditor/features/curvedConnectors.js';
import { IModelDeltaDecoration } from '../../../../../../editor/common/model.js';
import { localize } from '../../../../../../nls.js';
import { MenuId } from '../../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { MergeEditorLineRange } from '../../model/lineRange.js';
import { applyObservableDecorations, join } from '../../utils.js';
import { EditorGutter } from '../editorGutter.js';
import { MergeEditorViewModel } from '../viewModel.js';
import { ctxIsMergeResultEditor } from '../../../common/mergeEditor.js';
import { CodeEditorView, createSelectionsAutorun, TitleMenu } from './codeEditorView.js';

export class ResultCodeEditorView extends CodeEditorView {
	constructor(
		viewModel: IObservable<MergeEditorViewModel | undefined>,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILabelService private readonly _labelService: ILabelService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super(instantiationService, viewModel, configurationService);

		this.editor.invokeWithinContext(accessor => {
			const contextKeyService = accessor.get(IContextKeyService);
			const isMergeResultEditor = ctxIsMergeResultEditor.bindTo(contextKeyService);
			isMergeResultEditor.set(true);
			this._register(toDisposable(() => isMergeResultEditor.reset()));
		});

		this.htmlElements.gutterDiv.style.width = '5px';
		this.htmlElements.root.classList.add(`result`);

		this._register(
			autorunWithStore((reader, store) => {
				/** @description update checkboxes */
				if (this.checkboxesVisible.read(reader)) {
					store.add(new EditorGutter(this.editor, this.htmlElements.gutterDiv, {
						getIntersectingGutterItems: (range, reader) => [],
						createView: (item, target) => { throw new BugIndicatingError(); },
					}));
				}
			})
		);

		this._register(autorun(reader => {
			/** @description update labels & text model */
			const vm = this.viewModel.read(reader);
			if (!vm) {
				return;
			}
			this.editor.setModel(vm.model.resultTextModel);
			reset(this.htmlElements.title, ...renderLabelWithIcons(localize('result', 'Result')));
			reset(this.htmlElements.description, ...renderLabelWithIcons(this._labelService.getUriLabel(vm.model.resultTextModel.uri, { relative: true })));
		}));

		this.addReviewAction('mergeEditor.resolveSimpleConflicts', Codicon.wand, localize('resolveSimple', "Resolve Simple Conflicts"),
			(vm, reader) => {
				const ranges = vm.model.modifiedBaseRanges.read(reader);
				return ranges.some(r => r.isSimpleConflict) ? ranges.some(r => vm.model.canResolveSimpleConflict(r, reader)) : undefined;
			}, vm => vm.resolveSimpleConflicts());

		const remainingConflictsActionBar = this._register(new ActionBar(this.htmlElements.detail));
		const narrow = observableFromEvent(this, this.editor.onDidLayoutChange, () => this.editor.getLayoutInfo().width < 350);

		this._register(autorun(reader => {
			/** @description update remainingConflicts label */
			const vm = this.viewModel.read(reader);
			if (!vm) {
				return;
			}

			const model = vm.model;
			if (!model) {
				return;
			}
			const pending = model.pendingChangesCount.read(reader);
			const count = model.unhandledConflictsCount.read(reader);
			const compact = vm.curvedConnectors.read(reader) && narrow.read(reader);

			const text = count === 1
				? localize(
					'mergeEditor.remainingConflicts',
					'{0} Conflict Remaining',
					count
				)
				: localize(
					'mergeEditor.remainingConflict',
					'{0} Conflicts Remaining ',
					count
				);

			remainingConflictsActionBar.clear();
			if (pending) {
				const changes = pending === 1 ? localize('oneChange', "1 Change") : localize('changes', "{0} Changes", pending);
				remainingConflictsActionBar.push({
					class: compact ? ThemeIcon.asClassName(Codicon.diffModified) : undefined,
					enabled: true,
					id: 'nextChange',
					label: compact ? String(pending) : changes,
					tooltip: localize('nextChange', "{0} — Go to Next Non-Conflicting Change", changes),
					run: () => vm.goToNextModifiedBaseRange(r => r.isNonConflicting && !model.isHandled(r).read(undefined))
				}, { icon: compact, label: true });
			}
			remainingConflictsActionBar.push({
				class: compact ? ThemeIcon.asClassName(Codicon.gitMerge) : undefined,
				enabled: count > 0,
				id: 'nextConflict',
				label: compact ? String(count) : text,
				run() {
					vm.model.telemetry.reportConflictCounterClicked();
					vm.goToNextModifiedBaseRange(m => vm.isPendingConflict(m));
				},
				tooltip: count > 0
					? compact ? localize('nextCompactConflict', "{0} — Go to Next Conflict", text.trim()) : localize('goToNextConflict', 'Go to next conflict')
					: pending ? localize('pending', "Review the remaining non-conflicting changes.") : localize('allConflictHandled', 'All conflicts handled, the merge can be completed now.'),
			}, { icon: compact, label: true });
		}));


		this._register(applyObservableDecorations(this.editor, this.decorations));

		this._register(
			createSelectionsAutorun(this, (baseRange, viewModel) =>
				viewModel.model.translateBaseRangeToResult(baseRange)
			)
		);

		this._register(
			instantiationService.createInstance(
				TitleMenu,
				MenuId.MergeInputResultToolbar,
				this.htmlElements.toolbar
			)
		);
	}

	private readonly decorations = derived(this, reader => {
		const viewModel = this.viewModel.read(reader);
		if (!viewModel) {
			return [];
		}
		const model = viewModel.model;
		const textModel = model.resultTextModel;
		const result: IModelDeltaDecoration[] = [];
		const curved = viewModel.curvedConnectors.read(reader);

		const baseRangeWithStoreAndTouchingDiffs = join(
			model.modifiedBaseRanges.read(reader),
			model.baseResultDiffs.read(reader),
			(baseRange, diff) => baseRange.baseRange.intersectsOrTouches(diff.inputRange)
				? CompareResult.neitherLessOrGreaterThan
				: MergeEditorLineRange.compareByStart(
					baseRange.baseRange,
					diff.inputRange
				)
		);

		const activeModifiedBaseRange = viewModel.activeModifiedBaseRange.read(reader);

		const showNonConflictingChanges = viewModel.showNonConflictingChanges.read(reader);

		for (const m of baseRangeWithStoreAndTouchingDiffs) {
			const modifiedBaseRange = m.left;

			if (modifiedBaseRange) {
				const blockClassNames = ['merge-editor-block'];
				let blockPadding: [top: number, right: number, bottom: number, left: number] = [0, 0, 0, 0];
				const isHandled = model.isHandled(modifiedBaseRange).read(reader);
				if (isHandled) {
					blockClassNames.push('handled');
				}
				if (modifiedBaseRange === activeModifiedBaseRange) {
					blockClassNames.push('focused');
					blockPadding = [0, 2, 0, 2];
				}
				const conflicting = curved ? !modifiedBaseRange.isNonConflicting : modifiedBaseRange.isConflicting;
				if (conflicting) {
					blockClassNames.push('conflicting');
				}
				blockClassNames.push('result');

				if (!conflicting && !showNonConflictingChanges && isHandled) {
					continue;
				}

				const range = model.getLineRangeInResult(modifiedBaseRange.baseRange, reader);
				if (curved && range.isEmpty) {
					blockClassNames.push('empty');
				}
				result.push({
					range: range.toInclusiveRangeOrEmpty(),
					options: {
						showIfCollapsed: true,
						blockClassName: blockClassNames.join(' '),
						blockDoesNotCollapse: curved && !range.isEmpty,
						blockPadding: curved ? this.connectorPadding.read(reader) : blockPadding,
						blockIsAfterEnd: range.startLineNumber > textModel.getLineCount(),
						description: 'Result Diff',
						...this.getChangeMarkers(isHandled, conflicting, curved),
					}
				});
			}

			if (curved ? modifiedBaseRange && !model.isHandled(modifiedBaseRange).read(reader) && !model.hasEditsAcrossBoundary(modifiedBaseRange, reader) : !modifiedBaseRange || modifiedBaseRange.isConflicting) {
				const wordClass = curved && !modifiedBaseRange?.isNonConflicting ? ' conflicting' : '';
				for (const diff of m.rights) {
					const range = diff.outputRange.toInclusiveRange();
					if (range) {
						result.push({
							range,
							options: {
								className: `merge-editor-diff result`,
								description: 'Merge Editor',
								isWholeLine: true,
							}
						});
					}

					if (diff.rangeMappings) {
						for (const d of diff.rangeMappings) {
							if (curved) {
								addConnectorLineStarts(result, d.outputRange, wordClass);
							}
							result.push({
								range: d.outputRange,
								options: {
									className: `merge-editor-diff-word result${wordClass}`,
									description: 'Merge Editor'
								}
							});
						}
					}
				}
			}
		}
		return result;
	});
}
