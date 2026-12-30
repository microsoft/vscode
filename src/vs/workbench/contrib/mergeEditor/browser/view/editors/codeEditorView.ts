/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, h } from '../../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { IView, IViewSize } from '../../../../../../base/browser/ui/grid/grid.js';
import { IBoundarySashes } from '../../../../../../base/browser/ui/sash/sash.js';
import { Action } from '../../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { IObservable, IReader, autorun, derived, observableFromEvent, observableValue } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { EditorExtensionsRegistry, IEditorContributionDescription } from '../../../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { connectorPadding } from '../../../../../../editor/browser/widget/diffEditor/features/curvedConnectors.js';
import { IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../../editor/common/core/selection.js';
import { IModelDecorationOptions, MinimapPosition, OverviewRulerLane } from '../../../../../../editor/common/model.js';
import { CodeLensContribution } from '../../../../../../editor/contrib/codelens/browser/codelensController.js';
import { FoldingController } from '../../../../../../editor/contrib/folding/browser/folding.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { DEFAULT_EDITOR_MAX_DIMENSIONS, DEFAULT_EDITOR_MIN_DIMENSIONS } from '../../../../../browser/parts/editor/editor.js';
import { minimapGutterDeletedBackground, minimapGutterModifiedBackground, overviewRulerDeletedForeground } from '../../../../scm/common/quickDiff.js';
import { handledConflictMinimapOverViewRulerColor, unhandledConflictMinimapOverViewRulerColor } from '../colors.js';
import { setStyle } from '../../utils.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { MergeEditorViewModel } from '../viewModel.js';

export abstract class CodeEditorView extends Disposable {
	readonly model;

	protected readonly htmlElements;

	private readonly _onDidViewChange;

	public readonly view: IView;
	public readonly boundarySashes = observableValue<IBoundarySashes>(this, {});

	protected readonly checkboxesVisible;
	protected readonly showDeletionMarkers;
	protected readonly useSimplifiedDecorations;
	protected readonly connectorPadding;

	public readonly editor;

	public updateOptions(newOptions: Readonly<IEditorOptions>): void {
		this.editor.updateOptions(newOptions);
	}

	public readonly isFocused;

	public readonly cursorPosition;

	public readonly selection;

	public readonly cursorLineNumber;

	constructor(
		private readonly instantiationService: IInstantiationService,
		public readonly viewModel: IObservable<undefined | MergeEditorViewModel>,
		private readonly configurationService: IConfigurationService,
	) {
		super();
		this.model = this.viewModel.map(m => /** @description model */ m?.model);
		this.htmlElements = h('div.code-view', [
			h('div.header@header', [
				h('span.title@title'),
				h('span.description@description'),
				h('span.detail@detail'),
				h('span.toolbar@toolbar'),
			]),
			h('div.container', [
				h('div.gutter@gutterDiv'),
				h('div@editor'),
			]),
		]);
		this._onDidViewChange = this._register(new Emitter<IViewSize | undefined>());
		this.view = {
			element: this.htmlElements.root,
			minimumWidth: DEFAULT_EDITOR_MIN_DIMENSIONS.width,
			maximumWidth: DEFAULT_EDITOR_MAX_DIMENSIONS.width,
			minimumHeight: DEFAULT_EDITOR_MIN_DIMENSIONS.height,
			maximumHeight: DEFAULT_EDITOR_MAX_DIMENSIONS.height,
			onDidChange: this._onDidViewChange.event,
			setBoundarySashes: sashes => this.boundarySashes.set(sashes, undefined),
			layout: (width: number, height: number, top: number, left: number) => {
				setStyle(this.htmlElements.root, { width, height, top, left });
				this.editor.layout({
					width: width - this.htmlElements.gutterDiv.clientWidth,
					height: height - this.htmlElements.header.clientHeight,
				});
			}
			// preferredWidth?: number | undefined;
			// preferredHeight?: number | undefined;
			// priority?: LayoutPriority | undefined;
			// snap?: boolean | undefined;
		};
		this.checkboxesVisible = observableConfigValue<boolean>('mergeEditor.showCheckboxes', false, this.configurationService);
		this.showDeletionMarkers = observableConfigValue<boolean>('mergeEditor.showDeletionMarkers', true, this.configurationService);
		this.useSimplifiedDecorations = observableConfigValue<boolean>('mergeEditor.useSimplifiedDecorations', false, this.configurationService);
		this.editor = this.instantiationService.createInstance(
			CodeEditorWidget,
			this.htmlElements.editor,
			{},
			{
				contributions: this.getEditorContributions(),
			}
		);
		this.connectorPadding = observableFromEvent(this, this.editor.onDidLayoutChange, () => connectorPadding(this.editor.getLayoutInfo()));
		this.isFocused = observableFromEvent(this,
			Event.any(this.editor.onDidBlurEditorWidget, this.editor.onDidFocusEditorWidget),
			() => /** @description editor.hasWidgetFocus */ this.editor.hasWidgetFocus()
		);
		this.cursorPosition = observableFromEvent(this,
			this.editor.onDidChangeCursorPosition,
			() => /** @description editor.getPosition */ this.editor.getPosition()
		);
		this.selection = observableFromEvent(this,
			this.editor.onDidChangeCursorSelection,
			() => /** @description editor.getSelections */ this.editor.getSelections()
		);
		this.cursorLineNumber = this.cursorPosition.map(p => /** @description cursorPosition.lineNumber */ p?.lineNumber);

	}

	protected addReviewAction(
		id: string, icon: ThemeIcon, label: string,
		enabled: (vm: MergeEditorViewModel, reader: IReader) => boolean | undefined,
		run: (vm: MergeEditorViewModel) => void,
	): void {
		this._register(autorun(reader => {
			const vm = this.viewModel.read(reader);
			if (!vm?.curvedConnectors.read(reader)) { return; }
			const target = $('div.review-action');
			this.htmlElements.toolbar.prepend(target);
			reader.store.add(toDisposable(() => target.remove()));
			const bar = reader.store.add(new ActionBar(target));
			const action = reader.store.add(new Action(id, label, ThemeIcon.asClassName(icon), false, async () => {
				vm.resultCodeEditorView.editor.focus();
				run(vm);
			}));
			bar.push(action, { icon: true, label: false });
			reader.store.add(autorun(reader => {
				const available = enabled(vm, reader);
				target.hidden = available === undefined;
				action.enabled = !!available;
			}));
		}));
	}

	protected getChangeMarkers(handled: boolean, conflicting: boolean, curved: boolean): Pick<IModelDecorationOptions, 'minimap' | 'overviewRuler'> {
		const color = handled ? handledConflictMinimapOverViewRulerColor : unhandledConflictMinimapOverViewRulerColor;
		const pending = curved && !handled;
		return {
			minimap: {
				position: MinimapPosition.Gutter,
				color: { id: pending ? (conflicting ? minimapGutterDeletedBackground : minimapGutterModifiedBackground) : color },
			},
			overviewRuler: conflicting ? {
				position: OverviewRulerLane.Center,
				color: { id: pending ? overviewRulerDeletedForeground : color },
			} : undefined
		};
	}

	protected getEditorContributions(): IEditorContributionDescription[] {
		return EditorExtensionsRegistry.getEditorContributions().filter(c => c.id !== FoldingController.ID && c.id !== CodeLensContribution.ID);
	}
}

export function createSelectionsAutorun(
	codeEditorView: CodeEditorView,
	translateRange: (baseRange: Range, viewModel: MergeEditorViewModel) => Range
): IDisposable {
	const selections = derived(reader => {
		/** @description selections */
		const viewModel = codeEditorView.viewModel.read(reader);
		if (!viewModel) {
			return [];
		}
		const baseRange = viewModel.selectionInBase.read(reader);
		if (!baseRange || baseRange.sourceEditor === codeEditorView) {
			return [];
		}
		return baseRange.rangesInBase.map(r => translateRange(r, viewModel));
	});

	return autorun(reader => {
		/** @description set selections */
		const ranges = selections.read(reader);
		if (ranges.length === 0) {
			return;
		}
		codeEditorView.editor.setSelections(ranges.map(r => new Selection(r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn)));
	});
}

export class TitleMenu extends Disposable {
	constructor(
		menuId: MenuId,
		targetHtmlElement: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const toolbar = instantiationService.createInstance(MenuWorkbenchToolBar, targetHtmlElement, menuId, {
			menuOptions: { renderShortTitle: true },
			toolbarOptions: { primaryGroup: (g) => g === 'primary' }
		});
		this._store.add(toolbar);
	}
}
