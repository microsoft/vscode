/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnimationFrameScheduler } from '../../../../../base/browser/dom.js';
import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { ReentrancyBarrier } from '../../../../../base/common/controlFlow.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { clamp } from '../../../../../base/common/numbers.js';
import { autorun, IObservable } from '../../../../../base/common/observable.js';
import { LineRangeMapping } from '../../../../common/diff/rangeMapping.js';
import { ScrollType } from '../../../../common/editorCommon.js';
import { ICodeEditor } from '../../../editorBrowser.js';

export type EditorMapping = Pick<LineRangeMapping, 'original' | 'modified'>;

export interface EditorPair {
	readonly original: ICodeEditor;
	readonly modified: ICodeEditor;
	readonly mappings: IObservable<readonly EditorMapping[]>;
}

interface ScrollGeometry {
	readonly height: number;
	readonly maxScrollTop: number;
	readonly lineCount: number;
	boundary(line: number): number;
}

interface ScrollAnchor {
	readonly source: number;
	readonly target: number;
}

/** The boundary before a model line, including the one just beyond EOF. */
export function lineBoundary(editor: ICodeEditor, line: number): number {
	return line <= 1 ? editor.getTopForLineNumber(1, true) : editor.getBottomForLineNumber(line - 1);
}

function geometry(editor: ICodeEditor): ScrollGeometry {
	const height = editor.getLayoutInfo().height;
	return {
		height,
		maxScrollTop: Math.max(0, editor.getScrollHeight() - height),
		lineCount: editor.getModel()?.getLineCount() ?? 0,
		boundary: line => lineBoundary(editor, line),
	};
}

/**
 * Project a viewport through sorted, non-overlapping line mappings. In unchanged gaps
 * use the actual line under the anchor, so wrapping and view zones don't skew the
 * projection of the rest of the gap. No per-line table needs to be built or invalidated.
 */
export function projectScrollTop(
	source: ScrollGeometry, target: ScrollGeometry, mappings: readonly EditorMapping[],
	reverse: boolean, scrollTop: number, anchor?: ScrollAnchor,
): number {
	if (source.maxScrollTop <= 0 || target.maxScrollTop <= 0) {
		return 0;
	}

	const from = reverse ? 'modified' : 'original';
	const to = reverse ? 'original' : 'modified';
	function project(top: number): number {
		if (top <= 0) { return 0; }
		if (top >= source.maxScrollTop) { return target.maxScrollTop; }
		const y = top + source.height / 2;
		const index = findFirstIdxMonotonousOrArrLen(mappings, m => source.boundary(m[from].endLineNumberExclusive) > y);
		const next = mappings[index];
		let start: number;
		let end: number;
		let targetStart: number;
		let targetEnd: number;
		if (next && source.boundary(next[from].startLineNumber) <= y) {
			start = next[from].startLineNumber;
			end = next[from].endLineNumberExclusive;
			targetStart = next[to].startLineNumber;
			targetEnd = next[to].endLineNumberExclusive;
		} else {
			const previous = mappings[index - 1];
			const gapStart = previous?.[from].endLineNumberExclusive ?? 1;
			const delta = (previous?.[to].endLineNumberExclusive ?? 1) - gapStart;
			start = gapStart;
			end = next?.[from].startLineNumber ?? source.lineCount + 1;
			while (end - start > 1) {
				const mid = Math.floor((start + end) / 2);
				if (source.boundary(mid) <= y) {
					start = mid;
				} else {
					end = mid;
				}
			}
			targetStart = start + delta;
			targetEnd = end + delta;
		}

		const a = source.boundary(start);
		const b = source.boundary(end);
		const c = target.boundary(targetStart);
		const d = target.boundary(targetEnd);
		const projected = y >= b ? d + y - b : c + (d - c) * (y - a) / Math.max(1, b - a);
		return clamp(projected - target.height / 2, 0, target.maxScrollTop);
	}

	// A zero-length insertion has no inverse. Interpolate expanding spans between
	// fixed samples to spread a step over part of the viewport. In the other
	// direction use the exact geometry, including the entire stationary interval.
	const steps = Math.ceil(source.maxScrollTop / Math.max(1, source.height / 4));
	const step = source.maxScrollTop / steps;
	function sample(x: number): number {
		if (x <= 0) { return 0; }
		if (x >= source.maxScrollTop) { return target.maxScrollTop; }
		const index = Math.floor(x / step);
		const lower = index * step;
		const upper = (index + 1) * step;
		const start = project(lower);
		const end = index + 1 === steps ? target.maxScrollTop : project(upper);

		// Distribute large expansions across the two neighboring intervals too.
		// Each interval gives away at most a third of its rise per neighbor,
		// so even consecutive insertions cannot make the follower go backwards.
		const excess = (rise: number) => Math.max(0, rise - 2 * step) / 3;
		const extra = excess(end - start);
		const a = index === 0 ? 0 : start + extra - excess(start - project((index - 1) * step));
		const b = index + 1 === steps ? end : end - extra + excess(project((index + 2) * step) - end);
		if (a === start && b === end && end - start < step - 0.01 && end !== start) {
			return project(x);
		}
		return a + (b - a) * ((x - lower) / step);
	}

	// On changing the driving pane, retain the actual pair of scroll positions.
	// This matters in particular when taking over from the middle of a long insert.
	if (anchor) {
		const forward = scrollTop >= anchor.source;
		const edge = clamp(anchor.source + (forward ? step : -step), 0, source.maxScrollTop);
		const t = edge === anchor.source ? 1 : (scrollTop - anchor.source) / (edge - anchor.source);
		const value = t < 1 ? anchor.target + t * (sample(edge) - anchor.target) : sample(scrollTop);
		return forward ? Math.max(anchor.target, value) : Math.min(anchor.target, value);
	}
	return sample(scrollTop);
}

/** Synchronize all peers directly from the pane that scrolled, never via a follower. */
export class MappedEditorScrolling extends Disposable {
	private readonly barrier = new ReentrancyBarrier();
	private readonly positions = new Map<ICodeEditor, number>();
	private readonly anchors = new Map<ICodeEditor, ScrollAnchor>();
	private source: ICodeEditor;

	constructor(initialSource: ICodeEditor, private readonly pairs: readonly EditorPair[]) {
		super();
		this.source = initialSource;
		const refresh = this._register(new AnimationFrameScheduler(initialSource.getContainerDomNode(), () => {
			this.anchors.clear();
			this.align(this.source);
		}));
		this._register(autorun(reader => {
			for (const pair of pairs) {
				pair.mappings.read(reader);
			}
			refresh.schedule();
		}));

		for (const editor of new Set(pairs.flatMap(p => [p.original, p.modified]))) {
			this.positions.set(editor, editor.getScrollTop());
			this._register(editor.onDidScrollChange(e => {
				if (e.scrollTopChanged && !e.scrollHeightChanged && e.scrollTop !== this.positions.get(editor)) {
					this.align(editor);
				}
			}));
			this._register(editor.onDidLayoutChange(() => refresh.schedule()));
			this._register(editor.onDidChangeViewZones(() => refresh.schedule()));
			this._register(editor.onDidChangeHiddenAreas(() => refresh.schedule()));
			this._register(editor.onDidContentSizeChange(e => {
				if (e.contentHeightChanged) { refresh.schedule(); }
			}));
		}
	}

	private align(source: ICodeEditor): void {
		this.barrier.runExclusivelyOrSkip(() => {
			if (!source.hasModel()) { return; }
			const switching = this.source !== source;
			const previous = this.positions.get(source)!;
			if (switching) {
				this.source = source;
				this.anchors.clear();
			}
			const top = source.getScrollTop();
			const sourceGeometry = geometry(source);
			this.positions.set(source, top);
			for (const pair of this.pairs) {
				const reverse = source === pair.modified;
				if (!reverse && source !== pair.original) { continue; }
				const target = reverse ? pair.original : pair.modified;
				if (!target.hasModel()) { continue; }
				const targetGeometry = geometry(target);
				const mappings = pair.mappings.get();
				// Only capture a hand-off when the mapping has no exact inverse.
				// Re-anchoring subpixel rounding errors causes drift on repeated switches.
				if (switching && Math.abs(projectScrollTop(sourceGeometry, targetGeometry, mappings, reverse, previous) - target.getScrollTop()) > 1) {
					this.anchors.set(target, { source: previous, target: target.getScrollTop() });
				}
				const mapped = Math.round(projectScrollTop(sourceGeometry, targetGeometry, mappings, reverse, top, this.anchors.get(target)));
				if (mapped !== target.getScrollTop()) {
					target.setScrollTop(mapped, ScrollType.Immediate);
				}
				this.positions.set(target, target.getScrollTop());
			}
		});
	}
}
