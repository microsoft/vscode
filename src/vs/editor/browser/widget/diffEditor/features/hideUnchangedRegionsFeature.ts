/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, EventType, getWindow, h, reset } from '../../../../../base/browser/dom.js';
import { renderIcon, renderLabelWithIcons } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { combinedDisposable, Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable, IReader, autorun, derived, derivedDisposable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { isDefined } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { EditorOption } from '../../../../common/config/editorOptions.js';
import { Range } from '../../../../common/core/range.js';
import { LineRange } from '../../../../common/core/ranges/lineRange.js';
import { CursorChangeReason } from '../../../../common/cursorEvents.js';
import { SymbolKind, SymbolKinds } from '../../../../common/languages.js';
import { IModelDecorationOptions, IModelDeltaDecoration, ITextModel } from '../../../../common/model.js';
import { ICodeEditor } from '../../../editorBrowser.js';
import { observableCodeEditor } from '../../../observableCodeEditor.js';
import { DiffEditorEditors } from '../components/diffEditorEditors.js';
import { DiffEditorOptions, DiffEditorVariant } from '../diffEditorOptions.js';
import { DiffEditorViewModel, RevealPreference, UnchangedRegion } from '../diffEditorViewModel.js';
import { PlaceholderViewZone, ViewZoneOverlayWidget, applyObservableDecorations, setEditorControlInert } from '../utils.js';

/**
 * Make sure to add the view zones to the editor!
 */
export class HideUnchangedRegionsFeature extends Disposable {
	public static readonly _breadcrumbsSourceFactory = observableValue<((textModel: ITextModel, instantiationService: IInstantiationService) => IDiffEditorBreadcrumbsSource)>(
		this, () => ({
			dispose() {
			},
			getBreadcrumbItems(startRange, reader) {
				return [];
			},
			getAt: () => [],
		}));
	public static setBreadcrumbsSourceFactory(factory: (textModel: ITextModel, instantiationService: IInstantiationService) => IDiffEditorBreadcrumbsSource) {
		this._breadcrumbsSourceFactory.set(factory, undefined);
	}

	private readonly _modifiedOutlineSource = derivedDisposable(this, (reader) => {
		const m = this._editors.modifiedModel.read(reader);
		const factory = HideUnchangedRegionsFeature._breadcrumbsSourceFactory.read(reader);
		return (!m || !factory) ? undefined : factory(m, this._instantiationService);
	});

	public readonly viewZones: IObservable<{
		origViewZones: PlaceholderViewZone[];
		modViewZones: PlaceholderViewZone[];
	}>;

	private _isUpdatingHiddenAreas = false;
	public get isUpdatingHiddenAreas() { return this._isUpdatingHiddenAreas; }

	constructor(
		private readonly _editors: DiffEditorEditors,
		private readonly _diffModel: IObservable<DiffEditorViewModel | undefined>,
		private readonly _options: DiffEditorOptions,
		private readonly _runWithOriginalEditorScrollAnchor: ((anchorLineNumber: number, update: () => void) => void) | undefined,
		private readonly _runWithModifiedEditorScrollAnchor: ((anchorLineNumber: number, update: () => void) => void) | undefined,
		private readonly _variant: DiffEditorVariant,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();

		this._register(this._editors.original.onDidChangeCursorPosition(e => {
			if (e.reason === CursorChangeReason.ContentFlush) { return; }
			const m = this._diffModel.get();
			transaction(tx => {
				for (const s of this._editors.original.getSelections() || []) {
					m?.ensureOriginalLineIsVisible(s.getStartPosition().lineNumber, RevealPreference.FromCloserSide, tx);
					m?.ensureOriginalLineIsVisible(s.getEndPosition().lineNumber, RevealPreference.FromCloserSide, tx);
				}
			});
		}));

		this._register(this._editors.modified.onDidChangeCursorPosition(e => {
			if (e.reason === CursorChangeReason.ContentFlush) { return; }
			const m = this._diffModel.get();
			transaction(tx => {
				for (const s of this._editors.modified.getSelections() || []) {
					m?.ensureModifiedLineIsVisible(s.getStartPosition().lineNumber, RevealPreference.FromCloserSide, tx);
					m?.ensureModifiedLineIsVisible(s.getEndPosition().lineNumber, RevealPreference.FromCloserSide, tx);
				}
			});
		}));

		const unchangedRegions = this._diffModel.map((m, reader) => {
			const regions = m?.unchangedRegions.read(reader) ?? [];
			if (regions.length === 1 && regions[0].modifiedLineNumber === 1 && regions[0].lineCount === this._editors.modifiedModel.read(reader)?.getLineCount()) {
				return [];
			}
			return regions;
		});

		this.viewZones = derived(this, (reader) => {
			/** @description view Zones */
			const modifiedOutlineSource = this._modifiedOutlineSource.read(reader);
			if (!modifiedOutlineSource) { return { origViewZones: [], modViewZones: [] }; }

			const origViewZones: PlaceholderViewZone[] = [];
			const modViewZones: PlaceholderViewZone[] = [];
			const sideBySide = this._options.renderSideBySide.read(reader);

			const compactControl = this._variant === 'compact';
			const compactMode = !compactControl && this._options.compactMode.read(reader);

			const curUnchangedRegions = unchangedRegions.read(reader);
			for (let i = 0; i < curUnchangedRegions.length; i++) {
				const r = curUnchangedRegions[i];
				if (!compactControl && r.shouldHideControls(reader)) {
					continue;
				}

				if (compactMode && (i === 0 || i === curUnchangedRegions.length - 1)) {
					continue;
				}

				if (compactMode) {
					{
						const d = derived(this, reader => /** @description hiddenOriginalRangeStart */ r.getHiddenOriginalRange(reader).startLineNumber - 1);
						const origVz = new PlaceholderViewZone(d, 12);
						origViewZones.push(origVz);
						reader.store.add(new CompactCollapsedCodeOverlayWidget(
							this._editors.original,
							origVz,
							r,
							!sideBySide,
						));
					}
					{
						const d = derived(this, reader => /** @description hiddenModifiedRangeStart */ r.getHiddenModifiedRange(reader).startLineNumber - 1);
						const modViewZone = new PlaceholderViewZone(d, 12);
						modViewZones.push(modViewZone);
						reader.store.add(new CompactCollapsedCodeOverlayWidget(
							this._editors.modified,
							modViewZone,
							r,
						));
					}
				} else {
					{
						const d = derived(this, reader => /** @description hiddenOriginalRangeStart */ r.getHiddenOriginalRange(reader).startLineNumber - 1);
						const origVz = new PlaceholderViewZone(d, compactControl ? 40 : CollapsedCodeOverlayWidget.height);
						origViewZones.push(origVz);
						reader.store.add(this._instantiationService.createInstance(CollapsedCodeOverlayWidget,
							this._editors.original,
							origVz,
							r,
							r.originalUnchangedRange,
							!sideBySide,
							modifiedOutlineSource,
							l => this._diffModel.get()!.ensureModifiedLineIsVisible(l, RevealPreference.FromBottom, undefined),
							this._options.hideUnchangedRegionsRevealLineCount,
							this._runWithOriginalEditorScrollAnchor,
							compactControl,
						));
					}
					{
						const d = derived(this, reader => /** @description hiddenModifiedRangeStart */ r.getHiddenModifiedRange(reader).startLineNumber - 1);
						const modViewZone = new PlaceholderViewZone(d, compactControl ? 40 : CollapsedCodeOverlayWidget.height);
						modViewZones.push(modViewZone);
						reader.store.add(this._instantiationService.createInstance(CollapsedCodeOverlayWidget,
							this._editors.modified,
							modViewZone,
							r,
							r.modifiedUnchangedRange,
							false,
							modifiedOutlineSource,
							l => this._diffModel.get()!.ensureModifiedLineIsVisible(l, RevealPreference.FromBottom, undefined),
							this._options.hideUnchangedRegionsRevealLineCount,
							this._runWithModifiedEditorScrollAnchor,
							compactControl,
						));
					}
				}
			}

			return { origViewZones, modViewZones, };
		});

		this._register(bindUnchangedRegionControls(this._editors.original,
			unchangedRegions.map(regions => regions.map(region => ({ region, range: region.originalUnchangedRange }))), this._options.curvedConnectors, this._variant === 'compact'));
		this._register(bindUnchangedRegionControls(this._editors.modified,
			unchangedRegions.map(regions => regions.map(region => ({ region, range: region.modifiedUnchangedRange }))), this._options.curvedConnectors, this._variant === 'compact'));

		this._register(autorun((reader) => {
			/** @description update folded unchanged regions */
			const curUnchangedRegions = unchangedRegions.read(reader);
			this._isUpdatingHiddenAreas = true;
			try {
				this._editors.original.setHiddenAreas(curUnchangedRegions.map(r => r.getHiddenOriginalRange(reader).toInclusiveRange()).filter(isDefined));
				this._editors.modified.setHiddenAreas(curUnchangedRegions.map(r => r.getHiddenModifiedRange(reader).toInclusiveRange()).filter(isDefined));
			} finally {
				this._isUpdatingHiddenAreas = false;
			}
		}));
	}
}

/** Use the same line decoration and refold affordance for each projection of an unchanged region. */
export function bindUnchangedRegionControls(
	editor: ICodeEditor,
	regions: IObservable<readonly { region: UnchangedRegion; range: LineRange }[]>,
	useLineDecorations: IObservable<boolean>,
	compactControl = false,
): IDisposable {
	const store = new DisposableStore();
	const unchangedLinesDecoration: IModelDecorationOptions = {
		description: 'unchanged lines',
		className: 'diff-unchanged-lines',
		isWholeLine: true,
	};
	const foldIcon = 'fold-unchanged ' + ThemeIcon.asClassName(Codicon.fold);
	const foldLabel = localize('foldUnchanged', 'Fold Unchanged Region');
	const foldGlyph: IModelDecorationOptions = {
		description: 'Fold Unchanged',
		glyphMarginHoverMessage: new MarkdownString().appendText(foldLabel),
		glyphMarginClassName: foldIcon,
		zIndex: 10001,
	};
	// The action column is free on unchanged lines. Reuse it instead of
	// reserving an additional glyph margin just for the refold control.
	const foldDecoration: IModelDecorationOptions = {
		description: 'Fold Unchanged',
		linesDecorationsTooltip: foldLabel,
		firstLineDecorationClassName: foldIcon,
		zIndex: 10001,
	};

	store.add(applyObservableDecorations(editor, derived(reader => {
		const fold = useLineDecorations.read(reader) ? foldDecoration : foldGlyph;
		const decorations: IModelDeltaDecoration[] = [];
		for (const { region, range } of regions.read(reader)) {
			decorations.push({ range: range.toInclusiveRange()!, options: unchangedLinesDecoration });
			if (!compactControl && region.shouldHideControls(reader)) {
				// A whole-line glyph would repeat on every wrapped segment.
				decorations.push({ range: new Range(range.startLineNumber, 1, range.startLineNumber, 1), options: fold });
			}
		}
		return decorations;
	})));
	store.add(editor.onMouseUp(event => {
		if (!event.event.rightButton && event.target.position && event.target.element?.classList.contains('fold-unchanged')) {
			const lineNumber = event.target.position.lineNumber;
			const item = regions.get().find(r => r.range.contains(lineNumber));
			if (!item) { return; }
			item.region.collapseAll(undefined);
			event.event.stopPropagation();
			event.event.preventDefault();
		}
	}));
	return store;
}

class CompactCollapsedCodeOverlayWidget extends ViewZoneOverlayWidget {
	private readonly _nodes = h('div.diff-hidden-lines-compact', [
		h('div.line-left', []),
		h('div.text@text', []),
		h('div.line-right', [])
	]);

	constructor(
		editor: ICodeEditor,
		_viewZone: PlaceholderViewZone,
		private readonly _unchangedRegion: UnchangedRegion,
		private readonly _hide: boolean = false,
	) {
		const root = h('div.diff-hidden-lines-widget');
		super(editor, _viewZone, root.root);
		root.root.appendChild(this._nodes.root);

		if (this._hide) {
			this._nodes.root.replaceChildren();
		}

		this._register(autorun(reader => {
			/** @description update labels */

			if (!this._hide) {
				const lineCount = this._unchangedRegion.getHiddenModifiedRange(reader).length;
				const linesHiddenText = localize('hiddenLines', '{0} hidden lines', lineCount);
				this._nodes.text.innerText = linesHiddenText;
			}
		}));
	}
}

export class CollapsedCodeOverlayWidget extends ViewZoneOverlayWidget {
	public static readonly height = 24;

	private readonly _nodes = h('div.diff-hidden-lines', [
		h('div.top@top', { title: localize('diff.hiddenLines.top', 'Click or drag to show more above') }),
		h('div.center@content', { style: { display: 'flex' } }, [
			h('div.disclosure-toggle@toggle'),
			h('div.first@first', { style: { display: 'flex', alignItems: 'center', flexShrink: '0' } },
				[
					h('span.line-number-control@lineNumberControl', { 'aria-hidden': 'true' }),
					h('a.default-control@defaultControl', [renderIcon(Codicon.unfold)])]
			),
			h('div.content-row@others', { style: { display: 'flex', justifyContent: 'center', alignItems: 'center' } }),
		]),
		h('div.bottom@bottom', { title: localize('diff.bottom', 'Click or drag to show more below'), role: 'button' }),
	]);

	constructor(
		private readonly _editor: ICodeEditor,
		_viewZone: PlaceholderViewZone,
		private readonly _unchangedRegion: UnchangedRegion,
		private readonly _unchangedRegionRange: LineRange,
		private readonly _hide: boolean,
		private readonly _modifiedOutlineSource: IDiffEditorBreadcrumbsSource,
		private readonly _revealModifiedHiddenLine: (lineNumber: number) => void,
		private readonly _revealLineCount: IObservable<number>,
		private readonly _runWithScrollAnchor: ((anchorLineNumber: number, update: () => void) => void) | undefined,
		private readonly _compactControl: boolean,
		@IHoverService private readonly _hoverService: IHoverService,
	) {
		const root = h('div.diff-hidden-lines-widget');
		super(_editor, _viewZone, root.root);
		root.root.appendChild(this._nodes.root);
		this._nodes.root.classList.toggle('diff-hidden-lines-disclosure', this._compactControl);

		const toggle = this._compactControl ? this._nodes.toggle : this._nodes.defaultControl;
		if (!this._hide) {
			const editorLayout = observableCodeEditor(this._editor);
			this._register(autorun(reader => {
				const { contentLeft, lineNumbersLeft, lineNumbersWidth, width } = editorLayout.layoutInfo.read(reader);
				const onRight = !this._compactControl && lineNumbersLeft > contentLeft;
				this._nodes.content.classList.toggle('numbers-on-right', onRight);
				this._nodes.first.style.width = `${onRight ? lineNumbersWidth : contentLeft}px`;
				this._nodes.first.style.marginRight = onRight ? `${width - lineNumbersLeft - lineNumbersWidth}px` : '';
				this._nodes.others.style.marginLeft = onRight ? `${contentLeft}px` : '';
				if (this._compactControl) {
					this._nodes.lineNumberControl.style.left = `${lineNumbersLeft}px`;
					this._nodes.lineNumberControl.style.width = `${lineNumbersWidth}px`;
				}
			}));
			this._register(autorun(reader => {
				const top = _viewZone.actualTop.read(reader);
				// Offscreen view zones are parked outside the viewport, but still in the DOM.
				const outside = top !== undefined && (top + _viewZone.heightInPx <= 0 || top >= editorLayout.layoutInfo.read(reader).height);
				setEditorControlInert(root.root, outside, this._editor);
			}));
			this._register(this._hoverService.setupDelayedHover(toggle, () => ({
				content: toggle.getAttribute('aria-label')!,
			})));
			this._register(bindDisclosureButton(toggle, keyboard => {
				const firstHidden = this._unchangedRegion.getHiddenModifiedRange(undefined).startLineNumber;
				this._toggleAll();
				if (keyboard && !this._compactControl) {
					// The standard disclosure disappears when the region opens.
					this._focusRevealedLine(firstHidden);
				}
			}));
		} else {
			reset(this._nodes.first);
		}

		this._register(autorun(reader => {
			/** @description Update CollapsedCodeOverlayWidget canMove* css classes */
			const isFullyRevealed = this._unchangedRegion.visibleLineCountTop.read(reader) + this._unchangedRegion.visibleLineCountBottom.read(reader) === this._unchangedRegion.lineCount;

			if (!this._hide) {
				const actionLabel = isFullyRevealed
					? localize('diff.hiddenLines.collapse', 'Collapse unchanged lines')
					: localize('diff.hiddenLines.expand', 'Show {0} hidden lines', this._unchangedRegion.getHiddenModifiedRange(reader).length);
				toggle.setAttribute('aria-expanded', String(isFullyRevealed));
				toggle.setAttribute('aria-label', actionLabel);
				if (this._compactControl) {
					reset(this._nodes.lineNumberControl, ...renderLabelWithIcons(isFullyRevealed ? '$(fold)' : '$(unfold)'));
				}
			}
			this._nodes.bottom.classList.toggle('canMoveTop', !isFullyRevealed);
			this._nodes.bottom.classList.toggle('canMoveBottom', this._unchangedRegion.visibleLineCountBottom.read(reader) > 0);
			this._nodes.top.classList.toggle('canMoveTop', this._unchangedRegion.visibleLineCountTop.read(reader) > 0);
			this._nodes.top.classList.toggle('canMoveBottom', !isFullyRevealed);
			const isDragged = this._unchangedRegion.isDragged.read(reader);
			const domNode = this._editor.getDomNode();
			if (domNode) {
				domNode.classList.toggle('draggingUnchangedRegion', !!isDragged);
				if (isDragged === 'top') {
					domNode.classList.toggle('canMoveTop', this._unchangedRegion.visibleLineCountTop.read(reader) > 0);
					domNode.classList.toggle('canMoveBottom', !isFullyRevealed);
				} else if (isDragged === 'bottom') {
					domNode.classList.toggle('canMoveTop', !isFullyRevealed);
					domNode.classList.toggle('canMoveBottom', this._unchangedRegion.visibleLineCountBottom.read(reader) > 0);
				} else {
					domNode.classList.toggle('canMoveTop', false);
					domNode.classList.toggle('canMoveBottom', false);
				}
			}
		}));

		const editor = this._editor;

		this._register(addDisposableListener(this._nodes.top, 'mousedown', e => {
			if (e.button !== 0) {
				return;
			}
			this._nodes.top.classList.toggle('dragging', true);
			this._nodes.root.classList.toggle('dragging', true);
			e.preventDefault();
			const startTop = e.clientY;
			let didMove = false;
			const cur = this._unchangedRegion.visibleLineCountTop.get();
			this._unchangedRegion.isDragged.set('top', undefined);

			const window = getWindow(this._nodes.top);

			const mouseMoveListener = addDisposableListener(window, 'mousemove', e => {
				const currentTop = e.clientY;
				const delta = currentTop - startTop;
				didMove = didMove || Math.abs(delta) > 2;
				const lineDelta = Math.round(delta / editor.getOption(EditorOption.lineHeight));
				const newVal = Math.max(0, Math.min(cur + lineDelta, this._unchangedRegion.getMaxVisibleLineCountTop()));
				this._unchangedRegion.visibleLineCountTop.set(newVal, undefined);
			});

			const mouseUpListener = addDisposableListener(window, 'mouseup', e => {
				if (!didMove) {
					if (this._compactControl && this._isFullyRevealed()) {
						this._unchangedRegion.collapseAll(undefined);
					} else {
						this._unchangedRegion.showMoreAbove(this._revealLineCount.get(), undefined);
					}
				}
				this._nodes.top.classList.toggle('dragging', false);
				this._nodes.root.classList.toggle('dragging', false);
				this._unchangedRegion.isDragged.set(undefined, undefined);
				mouseMoveListener.dispose();
				mouseUpListener.dispose();
			});
		}));

		this._register(addDisposableListener(this._nodes.bottom, 'mousedown', e => {
			if (e.button !== 0) {
				return;
			}
			this._nodes.bottom.classList.toggle('dragging', true);
			this._nodes.root.classList.toggle('dragging', true);
			e.preventDefault();
			const startTop = e.clientY;
			let didMove = false;
			const cur = this._unchangedRegion.visibleLineCountBottom.get();
			this._unchangedRegion.isDragged.set('bottom', undefined);

			const window = getWindow(this._nodes.bottom);

			const mouseMoveListener = addDisposableListener(window, 'mousemove', e => {
				const currentTop = e.clientY;
				const delta = currentTop - startTop;
				didMove = didMove || Math.abs(delta) > 2;
				const lineDelta = Math.round(delta / editor.getOption(EditorOption.lineHeight));
				const newVal = Math.max(0, Math.min(cur - lineDelta, this._unchangedRegion.getMaxVisibleLineCountBottom()));
				if (newVal === this._unchangedRegion.visibleLineCountBottom.get()) {
					return;
				}
				this._runWithLowerScrollAnchor(() => this._unchangedRegion.visibleLineCountBottom.set(newVal, undefined));
			});

			const mouseUpListener = addDisposableListener(window, 'mouseup', e => {
				this._unchangedRegion.isDragged.set(undefined, undefined);

				if (!didMove) {
					if (this._compactControl && this._isFullyRevealed()) {
						this._unchangedRegion.collapseAll(undefined);
					} else {
						this._runWithLowerScrollAnchor(() => this._unchangedRegion.showMoreBelow(this._revealLineCount.get(), undefined));
					}
				}
				this._nodes.bottom.classList.toggle('dragging', false);
				this._nodes.root.classList.toggle('dragging', false);
				mouseMoveListener.dispose();
				mouseUpListener.dispose();
			});
		}));

		this._register(autorun(reader => {
			/** @description update labels */

			const children: HTMLElement[] = [];
			if (!this._hide) {
				const isFullyRevealed = this._isFullyRevealed(reader);
				const lineCount = _unchangedRegion.getHiddenModifiedRange(reader).length;
				const linesHiddenText = localize('hiddenLines', '{0} hidden lines', lineCount);
				const span = $('span', this._compactControl ? undefined : { title: localize('diff.hiddenLines.expandAll', 'Double click to unfold') },
					this._compactControl && isFullyRevealed ? localize('diff.hiddenLines.collapse', 'Collapse unchanged lines') : linesHiddenText);
				if (!this._compactControl) {
					reader.store.add(addDisposableListener(span, EventType.DBLCLICK, e => {
						if (e.button !== 0) { return; }
						e.preventDefault();
						this._unchangedRegion.showAll(undefined);
					}));
				}
				children.push(span);

				const range = this._unchangedRegion.getHiddenModifiedRange(reader);
				const items = isFullyRevealed ? [] : this._modifiedOutlineSource.getBreadcrumbItems(range, reader);

				if (items.length > 0) {
					children.push($('span', undefined, this._compactControl ? '\u00a0\u00b7\u00a0' : '\u00a0\u00a0|\u00a0\u00a0'));

					for (let i = 0; i < items.length; i++) {
						const item = items[i];
						const icon = SymbolKinds.toIcon(item.kind);
						const divItem = h('div.breadcrumb-item', {
							style: { display: 'flex', alignItems: 'center' },
						}, [
							renderIcon(icon),
							'\u00a0',
							h('span.breadcrumb-label', [item.name]).root,
							...(i === items.length - 1
								? []
								: [renderIcon(Codicon.chevronRight)]
							)
						]).root;
						children.push(divItem);
						const label = localize('diff.hiddenLines.breadcrumb', 'Go to {0}', item.name);
						divItem.setAttribute('aria-label', label);
						reader.store.add(this._hoverService.setupDelayedHover(divItem, { content: label }));
						reader.store.add(bindDisclosureButton(divItem, keyboard => {
							this._revealModifiedHiddenLine(item.startLineNumber);
							if (keyboard) {
								this._focusRevealedLine(item.startLineNumber);
							}
						}));
					}
				}
			}

			if (this._compactControl && children.length > 0) {
				const content = h('div.disclosure-content', children).root;
				reader.store.add(this._hoverService.setupDelayedHover(content, { content: content.textContent ?? '' }));
				reset(this._nodes.others, h('div.line-left').root, content, h('div.line-right').root);
			} else {
				reset(this._nodes.others, ...children);
			}
		}));
	}

	private _focusRevealedLine(modifiedLine: number): void {
		const lineNumber = modifiedLine + this._unchangedRegionRange.startLineNumber - this._unchangedRegion.modifiedLineNumber;
		this._editor.setPosition({ lineNumber, column: 1 });
		this._editor.revealLine(lineNumber);
		this._editor.focus();
	}

	private _toggleAll(): void {
		if (this._isFullyRevealed()) {
			this._unchangedRegion.collapseAll(undefined);
		} else {
			this._unchangedRegion.showAll(undefined);
		}
	}

	private _isFullyRevealed(reader?: IReader): boolean {
		return this._unchangedRegion.visibleLineCountTop.read(reader)
			+ this._unchangedRegion.visibleLineCountBottom.read(reader)
			=== this._unchangedRegion.lineCount;
	}

	private _runWithLowerScrollAnchor(update: () => void): void {
		const anchorLineNumber = this._unchangedRegionRange.endLineNumberExclusive;
		if (this._runWithScrollAnchor) {
			this._runWithScrollAnchor(anchorLineNumber, update);
			return;
		}

		const scrollTop = this._editor.getScrollTop();
		const top = this._getTopForLineNumber(anchorLineNumber);
		update();
		this._editor.setScrollTop(scrollTop + this._getTopForLineNumber(anchorLineNumber) - top);
	}

	private _getTopForLineNumber(lineNumber: number): number {
		return lineNumber > this._editor.getModel()!.getLineCount()
			? this._editor.getContentHeight()
			: this._editor.getTopForLineNumber(lineNumber);
	}
}

function bindDisclosureButton(element: HTMLElement, activate: (keyboard: boolean) => void): IDisposable {
	element.tabIndex = 0;
	element.setAttribute('role', 'button');
	return combinedDisposable(
		addDisposableListener(element, EventType.CLICK, e => {
			e.stopPropagation();
			activate(false);
		}),
		addDisposableListener(element, EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				e.stopPropagation();
				if (!e.repeat) { activate(true); }
			}
		}),
	);
}

export interface IDiffEditorBreadcrumbsSource extends IDisposable {
	getBreadcrumbItems(startRange: LineRange, reader: IReader): { name: string; kind: SymbolKind; startLineNumber: number }[];

	getAt(lineNumber: number, reader: IReader): { name: string; kind: SymbolKind; startLineNumber: number }[];
}
