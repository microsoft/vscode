/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Range } from '../../core/range.js';
import * as model from '../../model.js';
import { IDecorationsTrees, IDecorationsTreesHost, isNodeInjectedText, isNodeInOverviewRuler } from '../decorationsTrees.js';
import { IntervalNode } from '../intervalTree.js';
import { ModelDecorationOptions } from '../textModel.js';
import { RustDecorationsTrees as RustTrees } from './rustEditorCoreTypes.js';
import { decorationOptionsKeys } from './rustDecorationKeys.js';

const enum Tree {
	NotInOverviewRuler = 0,
	InOverviewRuler = 1,
	InjectedText = 2,
}

const enum TreeMask {
	NotInOverviewRuler = 1 << Tree.NotInOverviewRuler,
	InOverviewRuler = 1 << Tree.InOverviewRuler,
	InjectedText = 1 << Tree.InjectedText,
	All = NotInOverviewRuler | InOverviewRuler | InjectedText,
}

/** The option bits of `IntervalNode.metadata`; the others are the TypeScript tree's own. */
const OPTION_BITS = 0b11111100;

function treeOf(node: IntervalNode): Tree {
	if (isNodeInjectedText(node)) {
		return Tree.InjectedText;
	}
	return isNodeInOverviewRuler(node) ? Tree.InOverviewRuler : Tree.NotInOverviewRuler;
}

/**
 * Decorations kept in the interval trees of the Rust editor core. The `IntervalNode`s stay the
 * decorations, with their ids, options and ranges; Rust keeps their offsets.
 */
export class RustDecorationsTrees implements IDecorationsTrees {

	private readonly _nodes: (IntervalNode | undefined)[] = [];
	private readonly _ids = new Map<IntervalNode, number>();

	constructor(private readonly _trees: RustTrees) { }

	/** The Rust trees, for a renderer of the same `@vscode/editor-view` module to read in place. */
	public getRustSource(): RustTrees {
		return this._trees;
	}

	public dispose(): void {
		this._trees.dispose();
	}

	public ensureAllNodesHaveRanges(host: IDecorationsTreesHost): void {
		this.getAll(host, 0, false, false, false, false);
	}

	public getAllInInterval(host: IDecorationsTreesHost, start: number, end: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, onlyMarginDecorations: boolean): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.intervalSearch(TreeMask.All, start, end, filterOwnerId, filterOutValidation, filterFontDecorations, versionId, onlyMarginDecorations);
		return this._decorations(host, result, versionId);
	}

	public getInjectedTextInInterval(host: IDecorationsTreesHost, start: number, end: number, filterOwnerId: number): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.intervalSearch(TreeMask.InjectedText, start, end, filterOwnerId, false, false, versionId, false);
		return this._decorations(host, result, versionId).filter(i => i.options.showIfCollapsed || !i.range.isEmpty());
	}

	public getFontDecorationsInInterval(host: IDecorationsTreesHost, start: number, end: number, filterOwnerId: number): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.intervalSearch(TreeMask.NotInOverviewRuler, start, end, filterOwnerId, false, false, versionId, false);
		return this._decorations(host, result, versionId).filter(i => i.options.affectsFont);
	}

	public getAllInjectedText(host: IDecorationsTreesHost, filterOwnerId: number): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.search(TreeMask.InjectedText, filterOwnerId, false, false, versionId, false);
		return this._decorations(host, result, versionId).filter(i => i.options.showIfCollapsed || !i.range.isEmpty());
	}

	public getAllCustomLineHeights(host: IDecorationsTreesHost, filterOwnerId: number): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.search(TreeMask.All, filterOwnerId, false, false, versionId, false);
		return this._decorations(host, result, versionId).filter(i => typeof i.options.lineHeight === 'number');
	}

	public getCustomLineHeightsInInterval(host: IDecorationsTreesHost, start: number, end: number, filterOwnerId: number): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const result = this._trees.intervalSearch(TreeMask.All, start, end, filterOwnerId, false, false, versionId, false);
		return this._decorations(host, result, versionId).filter(i => typeof i.options.lineHeight === 'number');
	}

	public getAll(host: IDecorationsTreesHost, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, overviewRulerOnly: boolean, onlyMarginDecorations: boolean): model.IModelDecoration[] {
		const versionId = host.getVersionId();
		const treeMask = overviewRulerOnly ? TreeMask.InOverviewRuler : TreeMask.All;
		const result = this._trees.search(treeMask, filterOwnerId, filterOutValidation, filterFontDecorations, versionId, onlyMarginDecorations);
		return this._decorations(host, result, versionId);
	}

	public collectNodesFromOwner(ownerId: number): IntervalNode[] {
		return this._nodesOf(this._trees.collectNodesFromOwner(ownerId));
	}

	public collectNodesPostOrder(): IntervalNode[] {
		return this._nodesOf(this._trees.collectNodesPostOrder());
	}

	public insert(node: IntervalNode): void {
		const id = this._trees.insert(treeOf(node), node.start, node.end, node.ownerId, node.metadata & OPTION_BITS, node.cachedVersionId, decorationOptionsKeys.keyOf(node.options));
		this._nodes[id] = node;
		this._ids.set(node, id);
	}

	public delete(node: IntervalNode): void {
		const id = this._ids.get(node);
		if (id === undefined) {
			return;
		}
		this._trees.remove(treeOf(node), id, node.cachedVersionId);
		this._nodes[id] = undefined;
		this._ids.delete(node);
		// Like a reset node, so inserting it again without a reset keeps its place.
		node.start = this._trees.resolvedStart;
		node.end = this._trees.resolvedEnd;
	}

	public setNodeOptions(node: IntervalNode, options: ModelDecorationOptions): void {
		node.setOptions(options);
		const id = this._ids.get(node);
		if (id !== undefined) {
			this._trees.setOptions(id, node.metadata & OPTION_BITS, decorationOptionsKeys.keyOf(options));
		}
	}

	public getNodeRange(host: IDecorationsTreesHost, node: IntervalNode): Range {
		const versionId = host.getVersionId();
		if (node.cachedVersionId !== versionId) {
			const id = this._ids.get(node);
			if (id !== undefined) {
				this._trees.resolve(treeOf(node), id, versionId);
				node.setCachedOffsets(this._trees.resolvedStart, this._trees.resolvedEnd, versionId);
			}
		}
		if (node.range === null) {
			node.range = host.getRangeAt(node.cachedAbsoluteStart, node.cachedAbsoluteEnd);
		}
		return node.range;
	}

	public acceptReplace(offset: number, length: number, textLength: number, forceMoveMarkers: boolean): void {
		this._trees.acceptReplace(offset, length, textLength, forceMoveMarkers);
	}

	public acceptEOLChange(versionId: number, getOffsetAt: (lineNumber: number, column: number) => number): void {
		const ids = this._trees.collectNodesPostOrder();
		const starts = new Float64Array(ids.length);
		const ends = new Float64Array(ids.length);
		for (let i = 0; i < ids.length; i++) {
			const node = this._nodes[ids[i]]!;
			const range = node.range!; // the range is defined due to `ensureAllNodesHaveRanges` before the EOL change
			const start = getOffsetAt(range.startLineNumber, range.startColumn);
			const end = getOffsetAt(range.endLineNumber, range.endColumn);
			node.cachedAbsoluteStart = starts[i] = start;
			node.cachedAbsoluteEnd = ends[i] = end;
			node.cachedVersionId = versionId;
		}
		this._trees.acceptEOLChange(ids, starts, ends, versionId);
	}

	private _nodesOf(ids: Uint32Array): IntervalNode[] {
		const nodes: IntervalNode[] = new Array(ids.length);
		for (let i = 0; i < ids.length; i++) {
			nodes[i] = this._nodes[ids[i]]!;
		}
		return nodes;
	}

	/** The nodes of `[nodeId, start, end]` triples, with their offsets cached and ranges computed. */
	private _decorations(host: IDecorationsTreesHost, triples: Float64Array, versionId: number): model.IModelDecoration[] {
		const nodes: IntervalNode[] = new Array(triples.length / 3);
		let stale = 0;
		for (let i = 0, j = 0; i < triples.length; i += 3, j++) {
			const node = this._nodes[triples[i]]!;
			node.setCachedOffsets(triples[i + 1], triples[i + 2], versionId);
			if (node.range === null) {
				stale++;
			}
			nodes[j] = node;
		}
		if (stale > 0) {
			this._computeRanges(host, nodes, stale);
		}
		return <model.IModelDecoration[]>nodes;
	}

	/** The ranges of the `stale` nodes without one, in one call when the host's buffer computes them so. */
	private _computeRanges(host: IDecorationsTreesHost, nodes: IntervalNode[], stale: number): void {
		let ranges: Float64Array | undefined;
		if (stale > 1 && host.getRangesAt) {
			const offsets = new Float64Array(2 * stale);
			for (let i = 0, k = 0; i < nodes.length; i++) {
				if (nodes[i].range === null) {
					offsets[k++] = nodes[i].cachedAbsoluteStart;
					offsets[k++] = nodes[i].cachedAbsoluteEnd;
				}
			}
			ranges = host.getRangesAt(offsets);
		}
		for (let i = 0, k = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (node.range === null) {
				node.range = ranges
					? new Range(ranges[k], ranges[k + 1], ranges[k + 2], ranges[k + 3])
					: host.getRangeAt(node.cachedAbsoluteStart, node.cachedAbsoluteEnd);
				k += 4;
			}
		}
	}
}
