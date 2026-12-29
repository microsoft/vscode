/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, AnimationFrameScheduler, EventType } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { Orientation, Sash } from '../../../../../base/browser/ui/sash/sash.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { clamp } from '../../../../../base/common/numbers.js';
import { autorun, IObservable } from '../../../../../base/common/observable.js';
import { EditorLayoutInfo, EditorOption } from '../../../../common/config/editorOptions.js';
import { LineRange } from '../../../../common/core/ranges/lineRange.js';
import { ICodeEditor } from '../../../editorBrowser.js';
import { CodeEditorWidget } from '../../codeEditor/codeEditorWidget.js';
import { EditorMapping, lineBoundary } from '../utils/mappedScrolling.js';
import './curvedConnectors.css';

/** Block decorations normally stop at the text column and before the scrollbar. */
export function connectorPadding(layout: EditorLayoutInfo): [number, number, number, number] {
	return [0, layout.width - layout.contentLeft - layout.contentWidth + layout.verticalScrollbarWidth, 0, layout.contentLeft];
}

interface ConnectorLayout {
	readonly width: number;
	/** Reserve straight runs under the native controls. */
	readonly controls: 'left' | 'right' | 'both' | 'margins';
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

class Connector extends Disposable {
	readonly path = $.SVG('path');
	readonly edges?: SVGPathElement;
	readonly actions = $('div.connector-actions');

	constructor(svg: SVGElement, container: HTMLElement, drawEdges: boolean) {
		super();
		svg.appendChild(this.path);
		this._register(toDisposable(() => this.path.remove()));
		if (drawEdges) {
			this.edges = $.SVG('path', { class: 'connector-edges' });
			svg.appendChild(this.edges);
			this._register(toDisposable(() => this.edges?.remove()));
		}
		container.appendChild(this.actions);
		this._register(toDisposable(() => this.actions.remove()));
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
	private readonly visible = this._register(new DisposableMap<T, Connector>());
	private leftMargin = 0;
	private rightMargin = 0;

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
		private readonly create: (item: T, path: SVGElement, actions: HTMLElement, store: DisposableStore) => void,
	) {
		super();
		this.element.style.width = layout.width + 'px';
		this.element.classList.add('controls-' + layout.controls);
		this.element.appendChild(this.svg);
		this._register(toDisposable(() => this.element.remove()));
		for (const [editor, className] of [[left, 'before-connector'], [right, 'after-connector']] as const) {
			const container = editor.getContainerDomNode();
			container.classList.add(className);
			this._register(toDisposable(() => container.classList.remove(className)));
		}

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
		if (!this.left.hasModel() || !this.right.hasModel() || !height || !changes.length) {
			this.visible.clearAndDisposeAll();
			return;
		}

		const leftTop = this.left.getScrollTop();
		const rightTop = this.right.getScrollTop();
		const firstLeft = findFirstIdxMonotonousOrArrLen(changes, m => lineBoundary(this.left, m.original.endLineNumberExclusive) >= leftTop);
		const firstRight = findFirstIdxMonotonousOrArrLen(changes, m => lineBoundary(this.right, m.modified.endLineNumberExclusive) >= rightTop);
		const stale = new Set(this.visible.keys());
		const { width: w, controls } = this.layout;
		const isDiff = controls === 'both' || controls === 'margins';
		this.svg.setAttribute('viewBox', `0 0 ${w} ${height}`);
		const start = controls === 'both' ? 22 : controls === 'left' ? 40 : 0;
		const end = controls === 'both' ? w - 22 : controls === 'right' ? w - 40 : w;
		const mid = (start + end) / 2;
		const upper = (left: number, right: number) => `H${start} C${mid} ${left} ${mid} ${right} ${end} ${right}`;
		const lower = (left: number, right: number) => `H${end} C${mid} ${right} ${mid} ${left} ${start} ${left}`;
		const leftHeight = this.left.getOption(EditorOption.lineHeight);
		const rightHeight = this.right.getOption(EditorOption.lineHeight);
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
				connector = new Connector(this.svg, this.element, isDiff);
				this.visible.set(item, connector);
				this.create(item, connector.path, connector.actions, connector.store);
			}
			const topLeft = isDiff && item.original.isEmpty && item.original.startLineNumber > 1 ? a - 1 : a;
			const topRight = isDiff && item.modified.isEmpty && item.modified.startLineNumber > 1 ? c - 1 : c;
			const bottomLeft = isDiff && item.original.isEmpty ? topLeft + 2 : b;
			const bottomRight = isDiff && item.modified.isEmpty ? topRight + 2 : d;
			connector.path.setAttribute('d', `M0 ${topLeft} ${upper(topLeft, topRight)} H${w} V${bottomRight} ${lower(bottomLeft, bottomRight)} H0 Z`);
			if (connector.edges) {
				// Open paths continue through the number columns without outlining the
				// vertical joins. Empty endpoints already have a full-width decoration.
				const x1 = item.original.isEmpty ? 0 : -this.leftMargin;
				const x2 = item.modified.isEmpty ? w : w + this.rightMargin;
				connector.edges.setAttribute('d',
					`M${x1} ${topLeft + 0.5} ${upper(topLeft + 0.5, topRight + 0.5)} H${x2} ` +
					`M${x2} ${bottomRight - 0.5} ${lower(bottomLeft - 0.5, bottomRight - 0.5)} H${x1}`);
			}

			// The actions follow their own first line, including when the other
			// endpoint is offscreen. Pin only within the extent of a tall hunk.
			const left = actionPosition(a, b, leftHeight, height);
			const right = actionPosition(c, d, rightHeight, height);
			connector.actions.style.top = (controls === 'right' ? right : left) + 'px';
			if (isDiff) {
				connector.actions.style.setProperty('--diff-connector-action-offset', (right - left) + 'px');
			}
		}
		for (const item of stale) {
			this.visible.deleteAndDispose(item);
		}
	}
}

function actionPosition(top: number, bottom: number, lineHeight: number, height: number): number {
	const half = lineHeight / 2;
	if (top === bottom && top >= 0 && top <= height) {
		// A change after the final line has no following row to host a button.
		return Math.min(top + half, height - half);
	}
	return bottom - top > lineHeight ? clamp(half, top + half, bottom - half) : top + half;
}
