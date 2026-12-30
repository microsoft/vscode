/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, AnimationFrameScheduler, EventType } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { Orientation, Sash } from '../../../../../base/browser/ui/sash/sash.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { clamp } from '../../../../../base/common/numbers.js';
import { autorun, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { EditorLayoutInfo, EditorOption } from '../../../../common/config/editorOptions.js';
import { Range } from '../../../../common/core/range.js';
import { LineRange } from '../../../../common/core/ranges/lineRange.js';
import { IModelDeltaDecoration } from '../../../../common/model.js';
import { ICodeEditor } from '../../../editorBrowser.js';
import { CodeEditorWidget } from '../../codeEditor/codeEditorWidget.js';
import { PlaceholderViewZone, setEditorControlInert } from '../utils.js';
import { EditorMapping, lineBoundary } from '../utils/mappedScrolling.js';
import './curvedConnectors.css';

/** Includes the pixel occupied by the separator on unchanged rows. */
export const connectorTextGap = 6;

/** Extend word highlights into the gap only where they reach column one. */
export function addConnectorLineStarts(decorations: IModelDeltaDecoration[], range: Range, className = ''): void {
	const first = range.startLineNumber + (range.startColumn === 1 ? 0 : 1);
	const last = range.endLineNumber - (range.endColumn === 1 ? 1 : 0);
	if (first <= last) {
		decorations.push({
			range: new Range(first, 1, last, last === range.endLineNumber ? range.endColumn : Number.MAX_SAFE_INTEGER),
			options: { description: 'connector line starts', marginClassName: 'connector-line-start' + className }
		});
	}
}

/** Block decorations normally stop at the text column and before the scrollbar. */
export function connectorPadding(layout: EditorLayoutInfo): [number, number, number, number] {
	return [0, layout.width - layout.contentLeft - layout.contentWidth + layout.verticalScrollbarWidth, 0, layout.contentLeft];
}

interface CollapsedRegions {
	readonly origViewZones: readonly PlaceholderViewZone[];
	readonly modViewZones: readonly PlaceholderViewZone[];
}

interface ConnectorLayout {
	readonly width: number;
	/** Controls may sit in the gutter or in the margins of the adjoining editors. */
	readonly controls: 'left' | 'right' | 'both' | 'margins';
	readonly actionHost?: HTMLElement;
	readonly oppositeActionHost?: HTMLElement;
}

/** Visible extent of a change, excluding view zones just outside it. */
function extent(editor: ICodeEditor, range: LineRange): [number, number] {
	const scrollTop = editor.getScrollTop();
	const bottom = lineBoundary(editor, range.endLineNumberExclusive) - scrollTop;
	if (range.isEmpty || range.startLineNumber > editor.getModel()!.getLineCount()) { return [bottom, bottom]; }
	const line = range.startLineNumber;
	const top = editor.getLineHeightForPosition({ lineNumber: line, column: 1 }) === 0
		? lineBoundary(editor, line)
		: editor.getTopForLineNumber(line);
	return [Math.min(top - scrollTop, bottom), bottom];
}

export type VisibleEndpoints = 'left' | 'right' | 'both' | 'none';

class Connector extends Disposable {
	readonly path = $.SVG('path');
	readonly edges = $.SVG('path', { class: 'connector-edges' });
	readonly actions = $('div.connector-actions');
	readonly oppositeActions?: HTMLElement;
	readonly visibleEndpoints = observableValue<VisibleEndpoints>(this, 'both');

	constructor(svg: SVGElement, container: HTMLElement, oppositeActionHost?: HTMLElement) {
		super();
		svg.appendChild(this.path);
		this._register(toDisposable(() => this.path.remove()));
		svg.appendChild(this.edges);
		this._register(toDisposable(() => this.edges.remove()));
		container.appendChild(this.actions);
		this._register(toDisposable(() => this.actions.remove()));
		if (oppositeActionHost) {
			this.oppositeActions = oppositeActionHost.appendChild($('div.connector-actions'));
			this._register(toDisposable(() => this.oppositeActions?.remove()));
		}
	}

	readonly store = this._store;
}

/**
 * Draw only bands with a visible endpoint. The SVG viewport clips the actual Béziers;
 * clamping endpoints instead would distort the curves while scrolling past a hunk.
 */
export class CurvedConnectors<T extends EditorMapping> extends Disposable {
	readonly element = $('div.curved-connectors');
	private readonly svg = $.SVG('svg', { 'aria-hidden': 'true', preserveAspectRatio: 'none' });
	private readonly collapsed = $.SVG('path', { class: 'collapsed-region' });
	private readonly collapsedEdges = $.SVG('path', { class: 'collapsed-region-edges' });
	private readonly visible = this._register(new DisposableMap<T, Connector>());
	private leftMargin = 0;
	private rightMargin = 0;
	private readonly leftDivider;
	private readonly rightDivider;

	/** Only the unchanged portions of the code edge have a divider. */
	private createDivider(editor: ICodeEditor, before: boolean): HTMLElement {
		const divider = editor.getContainerDomNode().appendChild($('div.connector-divider', { 'aria-hidden': 'true' }));
		this._register(toDisposable(() => divider.remove()));
		const layout = () => {
			const { contentLeft, contentWidth, lineNumbersLeft } = editor.getLayoutInfo();
			const onRight = before && (this.layout.controls !== 'left' || lineNumbersLeft > contentLeft);
			divider.style.left = (onRight ? contentLeft + contentWidth - 1 : contentLeft - connectorTextGap) + 'px';
		};
		this._register(editor.onDidLayoutChange(layout));
		layout();
		return divider;
	}

	/** Forward drags and double-clicks to the editor's existing split view. */
	public linkSash(target: Sash): Sash {
		const size = this.layout.width;
		const sash = new Sash(this.element, { getVerticalSashLeft: () => size / 2 }, { orientation: Orientation.VERTICAL, size });
		sash.linkedSash = target;
		return sash;
	}

	public setMargins(left: number, right: number): void {
		this.leftMargin = left;
		this.rightMargin = right;
		this.element.style.setProperty('--diff-connector-left', left + 'px');
		this.element.style.setProperty('--diff-connector-right', right + 'px');
	}

	constructor(
		private readonly left: CodeEditorWidget,
		private readonly right: CodeEditorWidget,
		readonly layout: ConnectorLayout,
		private readonly changes: IObservable<readonly T[]>,
		private readonly collapsedRegions: IObservable<CollapsedRegions>,
		private readonly create: (item: T, connector: Connector) => void,
	) {
		super();
		this.element.style.width = layout.width + 'px';
		this.element.classList.add('controls-' + layout.controls);
		this.element.appendChild(this.svg);
		this.leftDivider = this.createDivider(left, true);
		this.rightDivider = this.createDivider(right, false);
		this._register(toDisposable(() => this.element.remove()));
		for (const [editor, className] of [[left, 'before-connector'], [right, 'after-connector']] as const) {
			const container = editor.getContainerDomNode();
			container.classList.add(className);
			this._register(toDisposable(() => container.classList.remove(className)));
		}
		const margin = right.getContainerDomNode().style;
		margin.setProperty('--diff-connector-text-gap', connectorTextGap + 'px');
		this._register(toDisposable(() => margin.removeProperty('--diff-connector-text-gap')));

		const redraw = this._register(new AnimationFrameScheduler(this.element, () => this.render()));
		for (const editor of [left, right]) {
			this._register(editor.onDidScrollChange(e => {
				if (e.scrollTopChanged) { redraw.schedule(); }
			}));
			this._register(editor.onDidLayoutChange(() => redraw.schedule()));
			this._register(editor.onDidChangeHiddenAreas(() => redraw.schedule()));
			this._register(editor.onDidChangeViewZones(() => redraw.schedule()));
			this._register(editor.onDidContentSizeChange(() => redraw.schedule()));
			this._register(editor.onDidChangeModelContent(() => redraw.schedule()));
		}
		this._register(autorun(reader => {
			this.changes.read(reader);
			this.collapsedRegions.read(reader);
			redraw.schedule();
		}));
		this._register(addDisposableListener(this.element, EventType.MOUSE_WHEEL, (e: IMouseWheelEvent) => {
			const bounds = this.element.getBoundingClientRect();
			const editor = e.clientX - bounds.left < bounds.width / 2 ? left : right;
			if (editor.getOption(EditorOption.scrollbar).handleMouseWheel) {
				editor.delegateScrollFromMouseWheelEvent(e);
			}
		}, { passive: false }));
	}

	private render(): void {
		const changes = this.changes.get();
		const height = this.left.getLayoutInfo().height;
		if (!this.left.hasModel() || !this.right.hasModel() || !height) {
			this.visible.clearAndDisposeAll();
			this.collapsed.remove();
			this.collapsedEdges.remove();
			this.leftDivider.style.clipPath = this.rightDivider.style.clipPath = '';
			return;
		}

		const leftTop = this.left.getScrollTop();
		const rightTop = this.right.getScrollTop();
		const firstLeft = findFirstIdxMonotonousOrArrLen(changes, m => lineBoundary(this.left, m.original.endLineNumberExclusive) >= leftTop);
		const firstRight = findFirstIdxMonotonousOrArrLen(changes, m => lineBoundary(this.right, m.modified.endLineNumberExclusive) >= rightTop);
		const stale = new Set(this.visible.keys());
		const { width: w, controls } = this.layout;
		const isDiff = controls === 'both' || controls === 'margins';
		const actionEditor = controls === 'right' ? this.right : this.left;
		const oppositeEditor = controls === 'right' ? this.left : this.right;
		// Center the stroke on the adjacent 1px diff edge or 2px dotted merge border.
		const inset = isDiff ? 0.5 : 1;
		this.svg.setAttribute('viewBox', `0 0 ${w} ${height}`);
		const start = controls === 'both' ? 22 : 0;
		const end = w - start;
		const mid = (start + end) / 2;
		const upper = (left: number, right: number) => `H${start} C${mid} ${left} ${mid} ${right} ${end} ${right}`;
		const lower = (left: number, right: number) => `H${end} C${mid} ${right} ${mid} ${left} ${start} ${left}`;
		const leftHeight = this.left.getOption(EditorOption.lineHeight);
		const rightHeight = this.right.getOption(EditorOption.lineHeight);
		// Reuse the rendered extents, including folds and view zones. Cut out
		// changed rows instead of trying to reproduce their translucent colors.
		const rectangle = (top: number, bottom: number) => `M0 ${top}H1V${bottom}H0Z`;
		let leftClip = rectangle(0, height);
		let rightClip = leftClip;
		for (let i = Math.min(firstLeft, firstRight); i < changes.length; i++) {
			const item = changes[i];
			const [a, b] = extent(this.left, item.original);
			const [c, d] = extent(this.right, item.modified);
			if (Math.min(a, c) > height) { break; }
			// With independent scrolling the two visible ranges can be far apart.
			// Skip the gap without constructing paths or action bars for it.
			if ((a > height && i < firstRight) || (c > height && i < firstLeft)) {
				i = Math.max(firstLeft, firstRight) - 1;
				continue;
			}
			if (a === b && c === d && (!item.original.isEmpty || !item.modified.isEmpty)) { continue; }

			stale.delete(item);
			let connector = this.visible.get(item);
			if (!connector) {
				connector = new Connector(this.svg, this.layout.actionHost ?? this.element, this.layout.oppositeActionHost);
				this.visible.set(item, connector);
				this.create(item, connector);
			}
			const topLeft = isDiff && item.original.isEmpty && item.original.startLineNumber > 1 ? a - 1 : a;
			const topRight = isDiff && item.modified.isEmpty && item.modified.startLineNumber > 1 ? c - 1 : c;
			const bottomLeft = item.original.isEmpty ? topLeft + 2 : b;
			const bottomRight = item.modified.isEmpty ? topRight + 2 : d;
			leftClip += rectangle(topLeft, Math.max(bottomLeft, topLeft + 1));
			rightClip += rectangle(topRight, Math.max(bottomRight, topRight + 1));
			connector.path.setAttribute('d', `M0 ${topLeft} ${upper(topLeft, topRight)} H${w} V${bottomRight} ${lower(bottomLeft, bottomRight)} H0 Z`);
			// Open paths continue through the number columns without outlining the
			// vertical joins. Empty endpoints already have a full-width decoration.
			const x1 = item.original.isEmpty ? 0 : -this.leftMargin;
			const x2 = item.modified.isEmpty ? w : w + this.rightMargin;
			connector.edges.setAttribute('d',
				`M${x1} ${topLeft + inset} ${upper(topLeft + inset, topRight + inset)} H${x2} ` +
				`M${x2} ${bottomRight - inset} ${lower(bottomLeft - inset, bottomRight - inset)} H${x1}`);

			// A band can be visible on just one side. Its two sets of actions
			// must follow their own endpoints, including for keyboard navigation.
			const left = actionPosition(a, b, leftHeight, height);
			const right = actionPosition(c, d, rightHeight, height);
			const leftVisible = b >= 0 && left >= 0 && left < height;
			const rightVisible = d >= 0 && right >= 0 && right < height;
			connector.actions.style.top = (controls === 'right' ? right : left) + 'px';
			if (connector.oppositeActions) {
				connector.oppositeActions.style.top = (controls === 'right' ? left : right) + 'px';
				setEditorControlInert(connector.actions, controls === 'right' ? !rightVisible : !leftVisible, actionEditor);
				setEditorControlInert(connector.oppositeActions, controls === 'right' ? !leftVisible : !rightVisible, oppositeEditor);
			}
			if (isDiff) {
				connector.actions.style.setProperty('--diff-connector-action-offset', (right - left) + 'px');
				connector.visibleEndpoints.set(leftVisible ? (rightVisible ? 'both' : 'left') : (rightVisible ? 'right' : 'none'), undefined);
			}
		}
		// A collapsed region has a real view zone in each editor. Reuse the
		// controls' rendered positions, even when the adjacent changes differ in height.
		const { origViewZones, modViewZones } = this.collapsedRegions.get();
		let folds = '';
		let edges = '';
		const visibleZones = new Set<number>();
		const collect = (editor: ICodeEditor, zones: readonly PlaceholderViewZone[], scrollTop: number) => {
			const first = findFirstIdxMonotonousOrArrLen(zones, z => lineBoundary(editor, z.afterLineNumber + 1) + z.heightInPx >= scrollTop);
			for (let i = first; i < zones.length && lineBoundary(editor, zones[i].afterLineNumber + 1) <= scrollTop + height; i++) {
				visibleZones.add(i);
			}
		};
		collect(this.left, origViewZones, leftTop);
		collect(this.right, modViewZones, rightTop);
		for (const i of visibleZones) {
			const left = origViewZones[i];
			const right = modViewZones[i];
			if (!left || !right) { continue; }
			const a = zoneTop(this.left, left);
			const b = a + left.heightInPx;
			const c = zoneTop(this.right, right);
			const d = c + right.heightInPx;
			leftClip += rectangle(a, b);
			rightClip += rectangle(c, d);
			folds += `M0 ${a} ${upper(a, c)} H${w} V${d} ${lower(b, d)} H0 Z`;
			edges += `M0 ${a + 0.5} ${upper(a + 0.5, c + 0.5)} H${w} M${w} ${d - 0.5} ${lower(b - 0.5, d - 0.5)} H0`;
		}
		if (folds) {
			this.collapsed.setAttribute('d', folds);
			this.collapsedEdges.setAttribute('d', edges);
			if (!this.collapsed.parentNode) { this.svg.append(this.collapsed, this.collapsedEdges); }
		} else {
			this.collapsed.remove();
			this.collapsedEdges.remove();
		}

		this.leftDivider.style.clipPath = `path(evenodd, "${leftClip}")`;
		this.rightDivider.style.clipPath = `path(evenodd, "${rightClip}")`;
		for (const item of stale) {
			const connector = this.visible.get(item)!;
			setEditorControlInert(connector.actions, true, actionEditor);
			if (connector.oppositeActions) {
				setEditorControlInert(connector.oppositeActions, true, oppositeEditor);
			}
			this.visible.deleteAndDispose(item);
		}
	}
}

function zoneTop(editor: ICodeEditor, zone: PlaceholderViewZone): number {
	// Offscreen zones are parked outside the viewport by the editor.
	const top = zone.actualTop.get();
	return top !== undefined && top >= -zone.heightInPx ? top : lineBoundary(editor, zone.afterLineNumber + 1) - editor.getScrollTop();
}

function actionPosition(top: number, bottom: number, lineHeight: number, height: number): number {
	const half = lineHeight / 2;
	if (top === bottom && top >= 0 && top <= height) {
		// A change after the final line has no following row to host a button.
		return Math.min(top + half, height - half);
	}
	return bottom - top > lineHeight ? clamp(half, top + half, bottom - half) : top + half;
}
