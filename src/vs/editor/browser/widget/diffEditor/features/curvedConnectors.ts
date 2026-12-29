/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, AnimationFrameScheduler, EventType } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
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
	readonly actions = $('div.connector-actions');

	constructor(svg: SVGElement, container: HTMLElement) {
		super();
		svg.appendChild(this.path);
		this._register(toDisposable(() => this.path.remove()));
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
	private static nextGradientId = 0;

	/** Keep a replacement as one native hunk, with the theme's removal and addition colors at its ends. */
	public useDiffColors(): void {
		const id = 'diff-change-' + CurvedConnectors.nextGradientId++;
		this.svg.prepend($.SVG('defs', {}, $.SVG('linearGradient', { id },
			$.SVG('stop', { offset: '0%', class: 'removed' }),
			$.SVG('stop', { offset: '100%', class: 'added' }),
		)));
		this.element.style.setProperty('--diff-connector-fill', `url(#${id})`);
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
		this.svg.setAttribute('viewBox', `0 0 ${w} ${height}`);
		const start = controls === 'both' ? 22 : controls === 'left' ? 40 : 0;
		const end = controls === 'both' ? w - 22 : controls === 'right' ? w - 40 : w;
		const mid = (start + end) / 2;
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
				connector = new Connector(this.svg, this.element);
				this.visible.set(item, connector);
				this.create(item, connector.path, connector.actions, connector.store);
			}
			connector.path.setAttribute('d', `M0 ${a} H${start} C${mid} ${a} ${mid} ${c} ${end} ${c} H${w} V${d} H${end} C${mid} ${d} ${mid} ${b} ${start} ${b} H0 Z`);

			// The actions follow their own first line, including when the other
			// endpoint is offscreen. Pin only within the extent of a tall hunk.
			const left = actionPosition(a, b, leftHeight, height);
			const right = actionPosition(c, d, rightHeight, height);
			connector.actions.style.top = (controls === 'right' ? right : left) + 'px';
			if (controls === 'both' || controls === 'margins') {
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
