/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IIdentityProvider } from '../list/list.js';
import { forEachNodeInSubtree, ICollapseStateChangeEvent, ITreeElement, ITreeFilter, ITreeFilterDataResult, ITreeListSpliceData, ITreeModel, ITreeModelSpliceEvent, ITreeNode, TreeError, TreeVisibility } from './tree.js';
import { splice, tail } from '../../../common/arrays.js';
import { Delayer } from '../../../common/async.js';
import { MicrotaskDelay } from '../../../common/symbols.js';
import { LcsDiff } from '../../../common/diff/diff.js';
import { Emitter, Event, EventBufferer } from '../../../common/event.js';
import { Iterable } from '../../../common/iterator.js';

// Exported for tests
export interface IIndexTreeNode<T, TFilterData = void> extends ITreeNode<T, TFilterData> {
	readonly parent: IIndexTreeNode<T, TFilterData> | undefined;
	readonly children: IIndexTreeNode<T, TFilterData>[];
	visibleChildrenCount: number;
	visibleChildIndex: number;
	collapsible: boolean;
	collapsed: boolean;
	renderNodeCount: number;
	visibility: TreeVisibility;
	visible: boolean;
	filterData: TFilterData | undefined;
	lastDiffIds?: string[];
}

export function isFilterResult<T>(obj: unknown): obj is ITreeFilterDataResult<T> {
	return !!obj && (<ITreeFilterDataResult<T>>obj).visibility !== undefined;
}

export function getVisibleState(visibility: boolean | TreeVisibility): TreeVisibility {
	switch (visibility) {
		case true: return TreeVisibility.Visible;
		case false: return TreeVisibility.Hidden;
		default: return visibility;
	}
}

export interface IIndexTreeModelOptions<T, TFilterData> {
	readonly collapseByDefault?: boolean; // defaults to false
	readonly allowNonCollapsibleParents?: boolean; // defaults to false
	readonly filter?: ITreeFilter<T, TFilterData>;
	readonly autoExpandSingleChildren?: boolean;
}

export interface IIndexTreeModelSpliceOptions<T, TFilterData> {
	/**
	 * If set, child updates will recurse the given number of levels even if
	 * items in the splice operation are unchanged. `Infinity` is a valid value.
	 */
	readonly diffDepth?: number;

	/**
	 * Identity provider used to optimize splice() calls in the IndexTree. If
	 * this is not present, optimized splicing is not enabled.
	 *
	 * Warning: if this is present, calls to `setChildren()` will not replace
	 * or update nodes if their identity is the same, even if the elements are
	 * different. For this, you should call `rerender()`.
	 */
	readonly diffIdentityProvider?: IIdentityProvider<T>;

	/**
	 * Callback for when a node is created.
	 */
	onDidCreateNode?: (node: ITreeNode<T, TFilterData>) => void;

	/**
	 * Callback for when a node is deleted.
	 */
	onDidDeleteNode?: (node: ITreeNode<T, TFilterData>) => void;
}

interface CollapsibleStateUpdate {
	readonly collapsible: boolean;
}

interface CollapsedStateUpdate {
	readonly collapsed: boolean;
	readonly recursive: boolean;
}

type CollapseStateUpdate = CollapsibleStateUpdate | CollapsedStateUpdate;

function isCollapsibleStateUpdate(update: CollapseStateUpdate): update is CollapsibleStateUpdate {
	return 'collapsible' in update;
}

export class IndexTreeModel<T extends Exclude<unknown, undefined>, TFilterData = void> implements ITreeModel<T, TFilterData, number[]> {

	readonly rootRef = [];

	private root: IIndexTreeNode<T, TFilterData>;
	private eventBufferer = new EventBufferer();

	private readonly _onDidSpliceModel = new Emitter<ITreeModelSpliceEvent<T, TFilterData>>();
	readonly onDidSpliceModel = this._onDidSpliceModel.event;

	private readonly _onDidSpliceRenderedNodes = new Emitter<ITreeListSpliceData<T, TFilterData>>();
	readonly onDidSpliceRenderedNodes = this._onDidSpliceRenderedNodes.event;

	private readonly _onDidChangeCollapseState = new Emitter<ICollapseStateChangeEvent<T, TFilterData>>();
	readonly onDidChangeCollapseState: Event<ICollapseStateChangeEvent<T, TFilterData>> = this.eventBufferer.wrapEvent(this._onDidChangeCollapseState.event);

	private readonly _onDidChangeRenderNodeCount = new Emitter<ITreeNode<T, TFilterData>>();
	readonly onDidChangeRenderNodeCount: Event<ITreeNode<T, TFilterData>> = this.eventBufferer.wrapEvent(this._onDidChangeRenderNodeCount.event);

	private collapseByDefault: boolean;
	private allowNonCollapsibleParents: boolean;
	private filter?: ITreeFilter<T, TFilterData>;
	private autoExpandSingleChildren: boolean;

	private readonly refilterDelayer = new Delayer(MicrotaskDelay);

	constructor(
		private user: string,
		rootElement: T,
		options: IIndexTreeModelOptions<T, TFilterData> = {}
	) {
		this.collapseByDefault = typeof options.collapseByDefault === 'undefined' ? false : options.collapseByDefault;
		this.allowNonCollapsibleParents = options.allowNonCollapsibleParents ?? false;
		this.filter = options.filter;
		this.autoExpandSingleChildren = typeof options.autoExpandSingleChildren === 'undefined' ? false : options.autoExpandSingleChildren;

		this.root = {
			parent: undefined,
			element: rootElement,
			children: [],
			depth: 0,
			visibleChildrenCount: 0,
			visibleChildIndex: -1,
			collapsible: false,
			collapsed: false,
			renderNodeCount: 0,
			visibility: TreeVisibility.Visible,
			visible: true,
			filterData: undefined
		};
	}

	splice(
		location: number[],
		deleteCount: number,
		toInsert: Iterable<ITreeElement<T>> = Iterable.empty(),
		options: IIndexTreeModelSpliceOptions<T, TFilterData> = {},
	): void {
		if (location.length === 0) {
			throw new TreeError(this.user, 'Invalid tree location');
		}

		if (options.diffIdentityProvider) {
			this.spliceSmart(options.diffIdentityProvider, location, deleteCount, toInsert, options);
		} else {
			this.spliceSimple(location, deleteCount, toInsert, options);
		}
	}

	private spliceSmart(
		identity: IIdentityProvider<T>,
		location: number[],
		deleteCount: number,
		toInsertIterable: Iterable<ITreeElement<T>> = Iterable.empty(),
		options: IIndexTreeModelSpliceOptions<T, TFilterData>,
		recurseLevels = options.diffDepth ?? 0,
	) {
		const { parentNode } = this.getParentNodeWithListIndex(location);
		if (!parentNode.lastDiffIds) {
			return this.spliceSimple(location, deleteCount, toInsertIterable, options);
		}

		const toInsert = [...toInsertIterable];
		const index = location[location.length - 1];
		const diff = new LcsDiff(
			{ getElements: () => parentNode.lastDiffIds! },
			{
				getElements: () => [
					...parentNode.children.slice(0, index),
					...toInsert,
					...parentNode.children.slice(index + deleteCount),
				].map(e => identity.getId(e.element).toString())
			},
		).ComputeDiff(false);

		// if we were given a 'best effort' diff, use default behavior
		if (diff.quitEarly) {
			parentNode.lastDiffIds = undefined;
			return this.spliceSimple(location, deleteCount, toInsert, options);
		}

		const locationPrefix = location.slice(0, -1);
		const recurseSplice = (fromOriginal: number, fromModified: number, count: number) => {
			if (recurseLevels > 0) {
				for (let i = 0; i < count; i++) {
					fromOriginal--;
					fromModified--;
					this.spliceSmart(
						identity,
						[...locationPrefix, fromOriginal, 0],
						Number.MAX_SAFE_INTEGER,
						toInsert[fromModified].children,
						options,
						recurseLevels - 1,
					);
				}
			}
		};

		let lastStartO = Math.min(parentNode.children.length, index + deleteCount);
		let lastStartM = toInsert.length;
		for (const change of diff.changes.sort((a, b) => b.originalStart - a.originalStart)) {
			recurseSplice(lastStartO, lastStartM, lastStartO - (change.originalStart + change.originalLength));
			lastStartO = change.originalStart;
			lastStartM = change.modifiedStart - index;

			this.spliceSimple(
				[...locationPrefix, lastStartO],
				change.originalLength,
				Iterable.slice(toInsert, lastStartM, lastStartM + change.modifiedLength),
				options,
			);
		}

		// at this point, startO === startM === count since any remaining prefix should match
		recurseSplice(lastStartO, lastStartM, lastStartO);
	}

	private spliceSimple(
		location: number[],
		deleteCount: number,
		toInsert: Iterable<ITreeElement<T>> = Iterable.empty(),
		{ onDidCreateNode, onDidDeleteNode, diffIdentityProvider }: IIndexTreeModelSpliceOptions<T, TFilterData>,
	) {
		const { parentNode, listIndex, revealed, visible } = this.getParentNodeWithListIndex(location);
		const treeListElementsToInsert: ITreeNode<T, TFilterData>[] = [];
		const nodesToInsertIterator = Iterable.map(toInsert, el => this.createTreeNode(el, parentNode, parentNode.visible ? TreeVisibility.Visible : TreeVisibility.Hidden, revealed, treeListElementsToInsert, onDidCreateNode));

		const lastIndex = location[location.length - 1];

		// figure out what's the visible child start index right before the
		// splice point
		let visibleChildStartIndex = 0;

		for (let i = lastIndex; i >= 0 && i < parentNode.children.length; i--) {
			const child = parentNode.children[i];

			if (child.visible) {
				visibleChildStartIndex = child.visibleChildIndex;
				break;
			}
		}

		const nodesToInsert: IIndexTreeNode<T, TFilterData>[] = [];
		let insertedVisibleChildrenCount = 0;
		let renderNodeCount = 0;

		for (const child of nodesToInsertIterator) {
			nodesToInsert.push(child);
			renderNodeCount += child.renderNodeCount;

			if (child.visible) {
				child.visibleChildIndex = visibleChildStartIndex + insertedVisibleChildrenCount++;
			}
		}

		const deletedNodes = splice(parentNode.children, lastIndex, deleteCount, nodesToInsert);

		if (!diffIdentityProvider) {
			parentNode.lastDiffIds = undefined;
		} else if (parentNode.lastDiffIds) {
			splice(parentNode.lastDiffIds, lastIndex, deleteCount, nodesToInsert.map(n => diffIdentityProvider.getId(n.element).toString()));
		} else {
			parentNode.lastDiffIds = parentNode.children.map(n => diffIdentityProvider.getId(n.element).toString());
		}

		// figure out what is the count of deleted visible children
		let deletedVisibleChildrenCount = 0;

		for (const child of deletedNodes) {
			if (child.visible) {
				deletedVisibleChildrenCount++;
			}
		}

		// and adjust for all visible children after the splice point
		if (deletedVisibleChildrenCount !== 0) {
			for (let i = lastIndex + nodesToInsert.length; i < parentNode.children.length; i++) {
				const child = parentNode.children[i];

				if (child.visible) {
					child.visibleChildIndex -= deletedVisibleChildrenCount;
				}
			}
		}

		// update parent's visible children count
		parentNode.visibleChildrenCount += insertedVisibleChildrenCount - deletedVisibleChildrenCount;

		if (deletedNodes.length > 0 && onDidDeleteNode) {
			for (const deletedNode of deletedNodes) {
				forEachNodeInSubtree(deletedNode, onDidDeleteNode);
			}
		}

		if (revealed && visible) {
			const visibleDeleteCount = deletedNodes.reduce((r, node) => r + (node.visible ? node.renderNodeCount : 0), 0);

			this._updateAncestorsRenderNodeCount(parentNode, renderNodeCount - visibleDeleteCount);
			this._onDidSpliceRenderedNodes.fire({ start: listIndex, deleteCount: visibleDeleteCount, elements: treeListElementsToInsert });
		}

		this._onDidSpliceModel.fire({ insertedNodes: nodesToInsert, deletedNodes });

		let node: IIndexTreeNode<T, TFilterData> | undefined = parentNode;

		while (node) {
			if (node.visibility === TreeVisibility.Recurse) {
				// delayed to avoid excessive refiltering, see #135941
				this.refilterDelayer.trigger(() => this.refilter());
				break;
			}

			node = node.parent;
		}
	}

	rerender(location: number[]): void {
		if (location.length === 0) {
			throw new TreeError(this.user, 'Invalid tree location');
		}

		const { node, listIndex, revealed } = this.getTreeNodeWithListIndex(location);

		if (node.visible && revealed) {
			this._onDidSpliceRenderedNodes.fire({ start: listIndex, deleteCount: 1, elements: [node] });
		}
	}

	has(location: number[]): boolean {
		return this.findTreeNode(location) !== undefined;
	}

	getListIndex(location: number[]): number {
		const { listIndex, visible, revealed } = this.getTreeNodeWithListIndex(location);
		return visible && revealed ? listIndex : -1;
	}

	getListRenderCount(location: number[]): number {
		return this.getTreeNode(location).renderNodeCount;
	}

	isCollapsible(location: number[]): boolean {
		return this.getTreeNode(location).collapsible;
	}

	setCollapsible(location: number[], collapsible?: boolean): boolean {
		const node = this.getTreeNode(location);

		if (typeof collapsible === 'undefined') {
			collapsible = !node.collapsible;
		}

		const update: CollapsibleStateUpdate = { collapsible };
		return this.eventBufferer.bufferEvents(() => this._setCollapseState(location, update));
	}

	isCollapsed(location: number[]): boolean {
		return this.getTreeNode(location).collapsed;
	}

	setCollapsed(location: number[], collapsed?: boolean, recursive?: boolean): boolean {
		const node = this.getTreeNode(location);

		if (typeof collapsed === 'undefined') {
			collapsed = !node.collapsed;
		}

		const update: CollapsedStateUpdate = { collapsed, recursive: recursive || false };
		return this.eventBufferer.bufferEvents(() => this._setCollapseState(location, update));
	}

	private _setCollapseState(location: number[], update: CollapseStateUpdate): boolean {
		const { node, listIndex, revealed } = this.getTreeNodeWithListIndex(location);

		const result = this._setListNodeCollapseState(node, listIndex, revealed, update);

		if (result && this.autoExpandSingleChildren && node !== this.root && !isCollapsibleStateUpdate(update) && !update.collapsed && !update.recursive) {
			let parent = node;
			let childListIndex = listIndex + 1;
			while (parent.visibleChildrenCount === 1) {
				const child = parent.children.find(child => child.visible);
				if (!child || !this._setListNodeCollapseState(child, childListIndex, revealed, update)) {
					break;
				}

				// The only visible child immediately follows its expanded parent in the list.
				parent = child;
				childListIndex++;
			}
		}

		return result;
	}

	private _setListNodeCollapseState(node: IIndexTreeNode<T, TFilterData>, listIndex: number, revealed: boolean, update: CollapseStateUpdate): boolean {
		const result = this._setNodeCollapseState(node, update, false);

		if (!revealed || !node.visible || !result) {
			return result;
		}

		const previousRenderNodeCount = node.renderNodeCount;
		const toInsert = this.updateNodeAfterCollapseChange(node);
		const deleteCount = previousRenderNodeCount - (listIndex === -1 ? 0 : 1);
		this._onDidSpliceRenderedNodes.fire({ start: listIndex + 1, deleteCount: deleteCount, elements: toInsert.slice(1) });

		return result;
	}

	private _setNodeCollapseState(node: IIndexTreeNode<T, TFilterData>, update: CollapseStateUpdate, deep: boolean): boolean {
		let result = this._setSingleNodeCollapseState(node, update, deep);

		if (isCollapsibleStateUpdate(update) || !update.recursive) {
			return result;
		}

		// Iterative pre-order traversal, so that deeply nested trees don't overflow the call stack. Only the nodes whose
		// children are being visited are on the stack, so that visiting leaves, which most nodes are, doesn't allocate.
		// Unlike `forEachNodeInSubtree`, it doesn't call a callback for each node, which is measurably slower.
		const parents: IIndexTreeNode<T, TFilterData>[] = [];
		const indexes: number[] = [];
		let parent = node;
		let index = 0;

		while (true) {
			if (index < parent.children.length) {
				const child = parent.children[index++];
				result = this._setSingleNodeCollapseState(child, update, true) || result;

				if (child.children.length > 0) {
					parents.push(parent);
					indexes.push(index);
					parent = child;
					index = 0;
				}
			} else if (parents.length > 0) {
				parent = parents.pop()!;
				index = indexes.pop()!;
			} else {
				return result;
			}
		}
	}

	private _setSingleNodeCollapseState(node: IIndexTreeNode<T, TFilterData>, update: CollapseStateUpdate, deep: boolean): boolean {
		let result: boolean;

		if (node === this.root) {
			result = false;
		} else {
			if (isCollapsibleStateUpdate(update)) {
				result = node.collapsible !== update.collapsible;
				node.collapsible = update.collapsible;
			} else if (!node.collapsible) {
				result = false;
			} else {
				result = node.collapsed !== update.collapsed;
				node.collapsed = update.collapsed;
			}

			if (result) {
				this._onDidChangeCollapseState.fire({ node, deep });
			}
		}

		return result;
	}

	expandTo(location: number[]): void {
		this.eventBufferer.bufferEvents(() => {
			let node = this.getTreeNode(location);

			while (node.parent) {
				node = node.parent;
				location = location.slice(0, location.length - 1);

				if (node.collapsed) {
					this._setCollapseState(location, { collapsed: false, recursive: false });
				}
			}
		});
	}

	refilter(): void {
		const previousRenderNodeCount = this.root.renderNodeCount;
		const toInsert = this.updateNodeAfterFilterChange(this.root);
		this._onDidSpliceRenderedNodes.fire({ start: 0, deleteCount: previousRenderNodeCount, elements: toInsert });
		this.refilterDelayer.cancel();
	}

	private createTreeNode(
		treeElement: ITreeElement<T>,
		parent: IIndexTreeNode<T, TFilterData>,
		parentVisibility: TreeVisibility,
		revealed: boolean,
		treeListElements: ITreeNode<T, TFilterData>[],
		onDidCreateNode?: (node: ITreeNode<T, TFilterData>) => void
	): IIndexTreeNode<T, TFilterData> {
		const node = this._createSingleTreeNode(treeElement, parent, parentVisibility, revealed, treeListElements);
		const children = treeElement.children?.[Symbol.iterator]();

		if (children) {
			const next = children.next;
			const first = next.call(children);
			if (!first.done) {
				this._createTreeNodeDescendants(node, revealed, children, next, first.value, treeListElements, onDidCreateNode);
				return node;
			}
		}

		this._finishCreatedTreeNode(node, revealed, 1, 0, treeListElements, onDidCreateNode);
		return node;
	}

	/**
	 * Creates the descendants of `node`, whose `children` iterator has already returned `firstChild`, and then finishes `node`.
	 */
	private _createTreeNodeDescendants(
		node: IIndexTreeNode<T, TFilterData>,
		revealed: boolean,
		children: Iterator<ITreeElement<T>>,
		next: Iterator<ITreeElement<T>>['next'],
		firstChild: ITreeElement<T>,
		treeListElements: ITreeNode<T, TFilterData>[],
		onDidCreateNode?: (node: ITreeNode<T, TFilterData>) => void
	): void {
		interface ICreateTreeNodeFrame {
			readonly node: IIndexTreeNode<T, TFilterData>;
			readonly revealed: boolean;
			readonly childRevealed: boolean;
			readonly children: Iterator<ITreeElement<T>>;
			readonly next: Iterator<ITreeElement<T>>['next'];
			renderNodeCount: number;
			visibleChildrenCount: number;
		}

		// Iterative depth-first traversal, so that deeply nested trees don't overflow the call stack. Only the nodes whose
		// children are being created have a frame, so that creating leaves, which most nodes are, doesn't allocate one.
		// Each iteration creates `treeElement` as a child of the node of the frame on top of the stack.
		const stack: ICreateTreeNodeFrame[] = [{ node, revealed, childRevealed: revealed && node.visibility !== TreeVisibility.Hidden && !node.collapsed, children, next, renderNodeCount: 1, visibleChildrenCount: 0 }];
		let treeElement = firstChild;
		let advancing = false;

		try {
			while (true) {
				const parentFrame = stack[stack.length - 1];
				const childRevealed = parentFrame.childRevealed;
				let child = this._createSingleTreeNode(treeElement, parentFrame.node, parentFrame.node.visibility, childRevealed, treeListElements);
				const grandchildren = treeElement.children?.[Symbol.iterator]();
				if (grandchildren) {
					const next = grandchildren.next;
					const first = next.call(grandchildren);
					if (!first.done) {
						treeElement = first.value;
						const grandchildRevealed = childRevealed && child.visibility !== TreeVisibility.Hidden && !child.collapsed;
						stack.push({ node: child, revealed: childRevealed, childRevealed: grandchildRevealed, children: grandchildren, next, renderNodeCount: 1, visibleChildrenCount: 0 });
						continue;
					}
				}

				// `child` has no children. Finish it, and then each ancestor that it, or a finished ancestor, was the last child of.
				this._finishCreatedTreeNode(child, childRevealed, 1, 0, treeListElements, onDidCreateNode);

				while (true) {
					const frame = stack[stack.length - 1];
					frame.node.children.push(child);
					frame.renderNodeCount += child.renderNodeCount;

					if (child.visible) {
						child.visibleChildIndex = frame.visibleChildrenCount++;
					}

					advancing = true;
					const result = frame.next.call(frame.children);
					if (!result.done) {
						treeElement = result.value;
						advancing = false;
						break;
					}
					advancing = false;

					stack.pop();
					this._finishCreatedTreeNode(frame.node, frame.revealed, frame.renderNodeCount, frame.visibleChildrenCount, treeListElements, onDidCreateNode);

					if (stack.length === 0) {
						return;
					}

					child = frame.node;
				}
			}
		} catch (error) {
			// Like `for...of`, don't close the iterator if advancing it or reading its result threw.
			if (advancing) {
				stack.pop();
			}

			for (let i = stack.length - 1; i >= 0; i--) {
				try {
					stack[i].children.return?.();
				} catch {
					// Keep the original error and continue closing the remaining iterators.
				}
			}

			throw error;
		}
	}

	/**
	 * Creates the node for `treeElement`, without its children, and filters it.
	 */
	private _createSingleTreeNode(
		treeElement: ITreeElement<T>,
		parent: IIndexTreeNode<T, TFilterData>,
		parentVisibility: TreeVisibility,
		revealed: boolean,
		treeListElements: ITreeNode<T, TFilterData>[]
	): IIndexTreeNode<T, TFilterData> {
		const node: IIndexTreeNode<T, TFilterData> = {
			parent,
			element: treeElement.element,
			children: [],
			depth: parent.depth + 1,
			visibleChildrenCount: 0,
			visibleChildIndex: -1,
			collapsible: typeof treeElement.collapsible === 'boolean' ? treeElement.collapsible : (typeof treeElement.collapsed !== 'undefined'),
			collapsed: typeof treeElement.collapsed === 'undefined' ? this.collapseByDefault : treeElement.collapsed,
			renderNodeCount: 1,
			visibility: TreeVisibility.Visible,
			visible: true,
			filterData: undefined
		};

		node.visibility = this._filterNode(node, parentVisibility);

		if (revealed) {
			treeListElements.push(node);
		}

		return node;
	}

	private _finishCreatedTreeNode(
		node: IIndexTreeNode<T, TFilterData>,
		revealed: boolean,
		renderNodeCount: number,
		visibleChildrenCount: number,
		treeListElements: ITreeNode<T, TFilterData>[],
		onDidCreateNode?: (node: ITreeNode<T, TFilterData>) => void
	): void {
		if (!this.allowNonCollapsibleParents) {
			node.collapsible = node.collapsible || node.children.length > 0;
		}

		node.visibleChildrenCount = visibleChildrenCount;
		node.visible = node.visibility === TreeVisibility.Recurse ? visibleChildrenCount > 0 : (node.visibility === TreeVisibility.Visible);

		if (!node.visible) {
			node.renderNodeCount = 0;

			if (revealed) {
				treeListElements.pop();
			}
		} else if (!node.collapsed) {
			node.renderNodeCount = renderNodeCount;
		}

		onDidCreateNode?.(node);
	}

	private updateNodeAfterCollapseChange(node: IIndexTreeNode<T, TFilterData>): ITreeNode<T, TFilterData>[] {
		const previousRenderNodeCount = node.renderNodeCount;
		const result: ITreeNode<T, TFilterData>[] = [];

		this._updateNodeAfterCollapseChange(node, result);
		this._updateAncestorsRenderNodeCount(node.parent, result.length - previousRenderNodeCount);

		return result;
	}

	private _updateNodeAfterCollapseChange(node: IIndexTreeNode<T, TFilterData>, result: ITreeNode<T, TFilterData>[]): number {
		if (node.visible === false) {
			return 0;
		}

		result.push(node);
		node.renderNodeCount = 1;

		if (node.collapsed || node.children.length === 0) {
			this._onDidChangeRenderNodeCount.fire(node);
			return 1;
		}

		// Iterative depth-first traversal, so that deeply nested trees don't overflow the call stack. Only the nodes whose
		// children are being visited have a frame, so that visiting leaves, which most nodes are, doesn't allocate one.
		const stack: { node: IIndexTreeNode<T, TFilterData>; index: number }[] = [{ node, index: 0 }];

		while (stack.length > 0) {
			const frame = stack[stack.length - 1];

			if (frame.index < frame.node.children.length) {
				const child = frame.node.children[frame.index++];

				if (child.visible !== false) {
					result.push(child);
					child.renderNodeCount = 1;

					if (!child.collapsed && child.children.length > 0) {
						stack.push({ node: child, index: 0 });
					} else {
						this._onDidChangeRenderNodeCount.fire(child);
						frame.node.renderNodeCount++;
					}
				}

				continue;
			}

			stack.pop();
			this._onDidChangeRenderNodeCount.fire(frame.node);

			const parentFrame = stack[stack.length - 1];

			if (parentFrame) {
				parentFrame.node.renderNodeCount += frame.node.renderNodeCount;
			}
		}

		return node.renderNodeCount;
	}

	private updateNodeAfterFilterChange(node: IIndexTreeNode<T, TFilterData>): ITreeNode<T, TFilterData>[] {
		const previousRenderNodeCount = node.renderNodeCount;
		const result: ITreeNode<T, TFilterData>[] = [];

		this._updateNodeAfterFilterChange(node, node.visible ? TreeVisibility.Visible : TreeVisibility.Hidden, result);
		this._updateAncestorsRenderNodeCount(node.parent, result.length - previousRenderNodeCount);

		return result;
	}

	private _updateNodeAfterFilterChange(node: IIndexTreeNode<T, TFilterData>, parentVisibility: TreeVisibility, result: ITreeNode<T, TFilterData>[], revealed = true): boolean {
		interface IFilterChangeFrame {
			readonly node: IIndexTreeNode<T, TFilterData>;
			readonly visibility: TreeVisibility | undefined;
			readonly revealed: boolean;
			readonly resultStartLength: number;
			index: number;
			visibleChildrenCount: number;
		}

		let visibility: TreeVisibility | undefined;

		if (node !== this.root) {
			visibility = this._filterNode(node, parentVisibility);

			if (visibility === TreeVisibility.Hidden) {
				node.visible = false;
				node.renderNodeCount = 0;
				return false;
			}

			if (revealed) {
				result.push(node);
			}
		}

		node.renderNodeCount = node === this.root ? 0 : 1;

		// Iterative depth-first traversal, so that deeply nested trees don't overflow the call stack. Only the nodes whose
		// children are being visited have a frame, so that visiting leaves, which most nodes are, doesn't allocate one.
		const stack: IFilterChangeFrame[] = [{ node, visibility, revealed, resultStartLength: result.length, index: 0, visibleChildrenCount: 0 }];
		let visible = false;

		while (stack.length > 0) {
			const frame = stack[stack.length - 1];

			if (frame.index < frame.node.children.length) {
				const child = frame.node.children[frame.index++];
				const childVisibility = this._filterNode(child, frame.visibility!);

				if (childVisibility === TreeVisibility.Hidden) {
					child.visible = false;
					child.renderNodeCount = 0;
					continue;
				}

				const childRevealed = frame.revealed && !frame.node.collapsed;

				if (childRevealed) {
					result.push(child);
				}

				child.renderNodeCount = 1;

				if (child.children.length > 0) {
					stack.push({ node: child, visibility: childVisibility, revealed: childRevealed, resultStartLength: result.length, index: 0, visibleChildrenCount: 0 });
				} else if (this._finishNodeAfterFilterChange(child, childVisibility, childRevealed, 0, result.length, result)) {
					child.visibleChildIndex = frame.visibleChildrenCount++;
				}

				continue;
			}

			stack.pop();
			visible = this._finishNodeAfterFilterChange(frame.node, frame.visibility, frame.revealed, frame.visibleChildrenCount, frame.resultStartLength, result);

			const parentFrame = stack[stack.length - 1];

			if (parentFrame && visible) {
				frame.node.visibleChildIndex = parentFrame.visibleChildrenCount++;
			}
		}

		return visible;
	}

	private _finishNodeAfterFilterChange(node: IIndexTreeNode<T, TFilterData>, visibility: TreeVisibility | undefined, revealed: boolean, visibleChildrenCount: number, resultStartLength: number, result: ITreeNode<T, TFilterData>[]): boolean {
		node.visibleChildrenCount = visibleChildrenCount;

		if (node !== this.root) {
			node.visible = visibility === TreeVisibility.Recurse ? visibleChildrenCount > 0 : (visibility === TreeVisibility.Visible);
			node.visibility = visibility!;
		}

		if (!node.visible) {
			node.renderNodeCount = 0;

			if (revealed) {
				result.pop();
			}
		} else if (!node.collapsed) {
			node.renderNodeCount += result.length - resultStartLength;
		}

		this._onDidChangeRenderNodeCount.fire(node);
		return node.visible;
	}

	private _updateAncestorsRenderNodeCount(node: IIndexTreeNode<T, TFilterData> | undefined, diff: number): void {
		if (diff === 0) {
			return;
		}

		while (node) {
			node.renderNodeCount += diff;
			this._onDidChangeRenderNodeCount.fire(node);
			node = node.parent;
		}
	}

	private _filterNode(node: IIndexTreeNode<T, TFilterData>, parentVisibility: TreeVisibility): TreeVisibility {
		const result = this.filter ? this.filter.filter(node.element, parentVisibility) : TreeVisibility.Visible;

		if (typeof result === 'boolean') {
			node.filterData = undefined;
			return result ? TreeVisibility.Visible : TreeVisibility.Hidden;
		} else if (isFilterResult<TFilterData>(result)) {
			node.filterData = result.data;
			return getVisibleState(result.visibility);
		} else {
			node.filterData = undefined;
			return getVisibleState(result);
		}
	}

	// cheap
	private findTreeNode(location: number[]): IIndexTreeNode<T, TFilterData> | undefined {
		let node = this.root;

		for (const index of location ?? []) {
			node = node.children[index];
			if (!node) {
				return undefined;
			}
		}

		return node;
	}

	// cheap
	private getTreeNode(location: number[]): IIndexTreeNode<T, TFilterData> {
		const node = this.findTreeNode(location);
		if (!node) {
			throw new TreeError(this.user, 'Invalid tree location');
		}

		return node;
	}

	// expensive
	private getTreeNodeWithListIndex(location: number[]): { node: IIndexTreeNode<T, TFilterData>; listIndex: number; revealed: boolean; visible: boolean } {
		if (location.length === 0) {
			return { node: this.root, listIndex: -1, revealed: true, visible: false };
		}

		const { parentNode, listIndex, revealed, visible } = this.getParentNodeWithListIndex(location);
		const node = parentNode.children[location[location.length - 1]];
		if (!node) {
			throw new TreeError(this.user, 'Invalid tree location');
		}

		return { node, listIndex, revealed, visible: visible && node.visible };
	}

	private getParentNodeWithListIndex(location: number[]): { parentNode: IIndexTreeNode<T, TFilterData>; listIndex: number; revealed: boolean; visible: boolean } {
		let node = this.root;
		let listIndex = 0;
		let revealed = true;
		let visible = true;

		for (let depth = 0; ; depth++) {
			const index = location[depth];

			if (!node || index < 0 || index > node.children.length) {
				throw new TreeError(this.user, 'Invalid tree location');
			}

			// TODO@joao perf!
			for (let i = 0; i < index; i++) {
				listIndex += node.children[i].renderNodeCount;
			}

			revealed = revealed && !node.collapsed;
			visible = visible && node.visible;

			if (depth >= location.length - 1) {
				return { parentNode: node, listIndex, revealed, visible };
			}

			node = node.children[index];
			listIndex++;
		}
	}

	getNode(location: number[] = []): ITreeNode<T, TFilterData> {
		return this.getTreeNode(location);
	}

	getParentNode(node: ITreeNode<T, TFilterData>): ITreeNode<T, TFilterData> | undefined {
		return (node as IIndexTreeNode<T, TFilterData>).parent;
	}

	// TODO@joao perf!
	getNodeLocation(node: ITreeNode<T, TFilterData>): number[] {
		const location: number[] = [];
		let indexTreeNode = node as IIndexTreeNode<T, TFilterData>; // typing woes

		while (indexTreeNode.parent) {
			location.push(indexTreeNode.parent.children.indexOf(indexTreeNode));
			indexTreeNode = indexTreeNode.parent;
		}

		return location.reverse();
	}

	getParentNodeLocation(location: number[]): number[] | undefined {
		if (location.length === 0) {
			return undefined;
		} else if (location.length === 1) {
			return [];
		} else {
			return tail(location)[0];
		}
	}

	getFirstElementChild(location: number[]): T | undefined {
		const node = this.getTreeNode(location);

		if (node.children.length === 0) {
			return undefined;
		}

		return node.children[0].element;
	}

	getLastElementAncestor(location: number[] = []): T | undefined {
		const node = this.getTreeNode(location);

		if (node.children.length === 0) {
			return undefined;
		}

		return this._getLastElementAncestor(node);
	}

	private _getLastElementAncestor(node: ITreeNode<T, TFilterData>): T {
		while (node.children.length > 0) {
			node = node.children[node.children.length - 1];
		}

		return node.element;
	}
}
