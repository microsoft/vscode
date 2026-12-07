/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, getActiveElement, getWindow, isAncestor, isHTMLElement, runAtThisOrScheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { Direction, GridNode, IGridStyles, ISerializableView, ISerializedGrid, ISerializedNode, IView, IViewSize, SerializableGrid, Sizing, isGridBranchNode } from '../../../../base/browser/ui/grid/grid.js';
import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { isSessionGridLeafData, projectSessionGrid, ISessionGridPlacement } from './sessionGridState.js';
import { Color } from '../../../../base/common/color.js';
import { getGridBottomCornerViews, getGridEdgeInsets, IGridEdgeInsets, NO_GRID_EDGE_INSETS, updateGridGapSashes } from '../partGrid/partGridGap.js';
import { updateSashEndpoints } from '../../part.js';

export interface ISessionGridView extends IView {
	/** Applies the allocated geometry without laying out descendants. */
	layoutContainer(width: number, height: number, top: number, left: number): void;
	/** Lays out descendants using the most recently applied geometry. */
	layoutContents(gap?: number): void;
}

export interface ISessionGridEntry {
	readonly id: string;
	readonly view: ISessionGridView;
	readonly placement?: ISessionGridPlacement;
}

interface ILayout {
	readonly width: number;
	readonly height: number;
	readonly top: number;
	readonly left: number;
}

/** A host keeps grid identity stable while its content is projected onto the desktop surface. */
class SessionGridLeaf extends Disposable implements ISerializableView {
	readonly element = $('.session-grid-leaf');
	private insets = NO_GRID_EDGE_INSETS;
	private readonly _onDidChange = this._register(new Emitter<IViewSize | undefined>());
	readonly onDidChange = this._onDidChange.event;
	private readonly viewListener = this._register(new MutableDisposable());
	private projected = false;
	private active = false;
	private visible = true;
	private lastLayout: ILayout | undefined;
	private projectedLayout: ILayout | undefined;
	private appliedLayout: ILayout | undefined;
	private appliedInsets: IGridEdgeInsets | undefined;
	private appliedGap: number | undefined;
	private appliedVisible: boolean | undefined;
	private contentsDirty = false;

	constructor(
		public id: string,
		public view: ISessionGridView,
		private readonly requestLayout: (leaf: SessionGridLeaf) => void,
	) {
		super();
		this.show(id, view);
	}

	/** Shows `view` as the pane `id` in this leaf's place, which keeps its size: two panes swap places by swapping leaves. */
	show(id: string, view: ISessionGridView): void {
		this.id = id;
		this.view = view;
		this.viewListener.value = view.onDidChange(size => this._onDidChange.fire(size && {
			width: size.width + this.insets.left + this.insets.right,
			height: size.height + this.insets.top + this.insets.bottom,
		}));
		this.element.appendChild(view.element);
		this.appliedLayout = this.appliedVisible = undefined;
		this.notifyConstraintsChanged();
	}

	get minimumWidth() { return this.view.minimumWidth + this.insets.left + this.insets.right; }
	get maximumWidth() { return this.view.maximumWidth + this.insets.left + this.insets.right; }
	get minimumHeight() { return this.view.minimumHeight + this.insets.top + this.insets.bottom; }
	get maximumHeight() { return this.view.maximumHeight + this.insets.top + this.insets.bottom; }
	get preferredWidth() { return this.view.preferredWidth === undefined ? undefined : this.view.preferredWidth + this.insets.left + this.insets.right; }
	get preferredHeight() { return this.view.preferredHeight === undefined ? undefined : this.view.preferredHeight + this.insets.top + this.insets.bottom; }

	setInsets(insets: IGridEdgeInsets): boolean {
		if (this.insets.top === insets.top && this.insets.right === insets.right && this.insets.bottom === insets.bottom && this.insets.left === insets.left) {
			return false;
		}
		this.insets = insets;
		return true;
	}

	notifyConstraintsChanged(): void {
		this._onDidChange.fire(undefined);
	}

	layout(width: number, height: number, top: number, left: number): void {
		this.lastLayout = { width, height, top, left };
		if (!this.projected) {
			this.requestLayout(this);
		}
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!this.projected) {
			this.requestLayout(this);
		}
	}

	project(host: HTMLElement | undefined, active: boolean): void {
		const changed = this.projected !== !!host || this.active !== active;
		this.projected = !!host;
		this.active = active;
		const parent = host && active ? host : this.element;
		if (this.view.element.parentElement !== parent) {
			parent.appendChild(this.view.element);
		}
		if (changed) {
			this.requestLayout(this);
		}
	}

	layoutProjected(dimensions: ILayout): void {
		this.projectedLayout = dimensions;
		this.requestLayout(this);
	}

	applyGeometry(gap: number): void {
		const dimensions = this.projected ? this.projectedLayout : this.lastLayout;
		if (!(this.projected ? this.active : this.visible) || !dimensions) {
			return;
		}
		const insets = this.insets;
		const layout = {
			width: Math.max(0, dimensions.width - insets.left - insets.right),
			height: Math.max(0, dimensions.height - insets.top - insets.bottom),
			top: dimensions.top + insets.top,
			left: dimensions.left + insets.left,
		};
		const previous = this.appliedLayout;
		const previousInsets = this.appliedInsets;
		const geometryChanged = !(
			previous?.width === layout.width && previous.height === layout.height && previous.top === layout.top && previous.left === layout.left
			&& previousInsets?.top === insets.top && previousInsets.right === insets.right
			&& previousInsets.bottom === insets.bottom && previousInsets.left === insets.left
		);
		if (!geometryChanged && this.appliedGap === gap) {
			return;
		}
		this.appliedGap = gap;
		this.contentsDirty = true;
		if (!geometryChanged) {
			return;
		}
		this.appliedLayout = layout;
		this.appliedInsets = insets;
		this.element.style.borderTopWidth = `${insets.top}px`;
		this.element.style.borderRightWidth = `${insets.right}px`;
		this.element.style.borderBottomWidth = `${insets.bottom}px`;
		this.element.style.borderLeftWidth = `${insets.left}px`;
		this.view.layoutContainer(layout.width, layout.height, layout.top, layout.left);
	}

	applyContents(isCurrent: () => boolean): void {
		const visible = this.projected ? this.active : this.visible;
		const visibilityChanged = this.appliedVisible !== visible;
		const layout = this.contentsDirty || visibilityChanged;
		this.contentsDirty = false;
		this.appliedVisible = visible;
		if (visibilityChanged) {
			this.view.setVisible?.(visible);
		}
		if (visible && this.appliedLayout && layout && isCurrent()) {
			this.view.layoutContents(this.appliedGap);
		}
	}

	toJSON(): object { return { id: this.id }; }
}

/** Sessions geometry only; the caller owns membership, bindings, and view lifetime. */
export class SessionGridLayout extends Disposable {
	readonly element = $('.session-grid');
	private readonly projectionHost = $('.session-grid-projection');
	private readonly grid = this._register(new MutableDisposable<SerializableGrid<SessionGridLeaf>>());
	private gridLaidOut = false;
	private readonly leaves = new Map<string, SessionGridLeaf>();
	private readonly placements = new Map<string, ISessionGridPlacement | undefined>();
	private entryOrder: readonly string[] = [];
	private readonly _onDidChangeMaximized = this._register(new Emitter<void>());
	readonly onDidChangeMaximized = this._onDidChangeMaximized.event;
	private dimensions: { width: number; height: number; top: number; left: number } | undefined;
	private phoneDimensions: { width: number; height: number; top: number; left: number } | undefined;
	private phone = false;
	private active: string | undefined;
	private styles: IGridStyles = { separatorBorder: Color.transparent };
	private gap = 0;
	private maximizedId: string | undefined;
	private readonly _maximizedPane = observableValue<string | undefined>(this, undefined);
	/**
	 * The pane the grid shows maximized, which the phone layout keeps. It is maximized before the other panes hide, and stops
	 * being maximized only once they show again, so that what the grid shows never reads as one pane while it only projects
	 * one.
	 */
	readonly maximizedPane: IObservable<string | undefined> = this._maximizedPane;
	private updatingLayout = false;
	private flushingLayout = false;
	private readonly pendingLayouts = new Set<SessionGridLeaf>();
	private readonly layoutFrame = this._register(new MutableDisposable<IDisposable>());

	constructor(private readonly scheduleLayout: (callback: () => void) => IDisposable = callback => runAtThisOrScheduleAtNextAnimationFrame(getWindow(this.element), callback)) {
		super();
		this.element.appendChild(this.projectionHost);
		this.projectionHost.style.display = 'none';
	}

	/** Shows `entries`, sizing the row or column that a pane opens in, moves within or into, or leaves with `sizing`. */
	reconcile(entries: readonly ISessionGridEntry[], active: string, sizing: Sizing = Sizing.Split): void {
		if (!entries.length) {
			throw new Error('A Sessions grid must have at least one leaf');
		}
		this.preserveFocus(() => {
			const orderChanged = this.entryOrder.length !== entries.length || entries.some((entry, index) => entry.id !== this.entryOrder[index]);
			const placementChanged = entries.some(entry => entry.placement && entry.placement !== this.placements.get(entry.id));
			const retainedOrder = entries.filter(entry => this.leaves.has(entry.id)).map(entry => entry.id);
			const retainedIds = new Set(retainedOrder);
			const previousOrder = this.entryOrder.filter(id => retainedIds.has(id));
			const retainedOrderChanged = retainedOrder.some((id, index) => id !== previousOrder[index]);
			const reorder = orderChanged && !placementChanged && (retainedOrderChanged
				|| entries.some(entry => !this.leaves.has(entry.id)) && entries.every(entry => !entry.placement));
			const structureChanged = orderChanged || placementChanged;
			this.entryOrder = entries.map(entry => entry.id);
			if (structureChanged || (this.active !== active && this.maximized !== active)) {
				this.setMaximized(undefined);
			}
			const desired = new Set(entries.map(entry => entry.id));
			for (const entry of entries) {
				if (!this.leaves.has(entry.id)) {
					const leaf = new SessionGridLeaf(entry.id, entry.view, leaf => this.requestLayout(leaf));
					this.leaves.set(entry.id, leaf);
					leaf.project(this.phone ? this.projectionHost : undefined, entry.id === active);
					if (!this.grid.value) {
						this.setGrid(new SerializableGrid(leaf));
					} else {
						const reference = entry.placement && this.leaves.get(entry.placement.reference);
						this.grid.value.addView(leaf, sizing, reference ?? this.orderedLeaves().at(-1)!, entry.placement?.direction ?? Direction.Right);
					}
					this.placements.set(entry.id, entry.placement && this.leaves.has(entry.placement.reference) ? entry.placement : undefined);
				}
			}
			for (const [id, leaf] of this.leaves) {
				if (!desired.has(id)) {
					this.leaves.delete(id);
					this.pendingLayouts.delete(leaf);
					leaf.project(undefined, false);
					this.grid.value!.removeView(leaf, sizing);
					leaf.dispose();
					this.placements.delete(id);
				}
			}
			for (const entry of entries) {
				if (entry.placement && this.placements.get(entry.id) !== entry.placement) {
					const reference = this.leaves.get(entry.placement.reference);
					const leaf = this.leaves.get(entry.id)!;
					if (reference && reference !== leaf) {
						if (sizing === Sizing.Distribute) {
							// Moving within a row or column keeps its sizes: removing and adding evens it as well.
							this.grid.value!.removeView(leaf, sizing);
							this.grid.value!.addView(leaf, sizing, reference, entry.placement.direction);
						} else {
							this.grid.value!.moveView(leaf, sizing, reference, entry.placement.direction);
						}
					}
				}
				this.placements.set(entry.id, entry.placement);
			}
			// Explicit placement owns topology; only a separate order request may swap leaves.
			if (reorder) {
				for (let i = 0; i < entries.length; i++) {
					const current = this.orderedLeaves()[i];
					if (current.id !== entries[i].id) {
						this.grid.value!.swapViews(current, this.leaves.get(entries[i].id)!);
					}
				}
			}
			this.active = active;
			this.layoutViews();
		});
	}

	private orderedLeaves(): SessionGridLeaf[] {
		const collect = (node: GridNode<SessionGridLeaf>): SessionGridLeaf[] => isGridBranchNode(node) ? node.children.flatMap(collect) : [node.view];
		return this.grid.value ? collect(this.grid.value.getViews()) : [];
	}

	get order(): readonly string[] { return this.orderedLeaves().map(leaf => leaf.id); }
	get maximized(): string | undefined { return this.maximizedId; }

	toggleMaximized(id: string): boolean | undefined {
		const leaf = this.leaves.get(id);
		if (!leaf || this.leaves.size < 2 || this.phone) {
			return undefined;
		}
		this.setMaximized(this.maximized === id ? undefined : id);
		return this.maximized === id;
	}

	private setMaximized(id: string | undefined): void {
		if (this.maximizedId !== id) {
			if (id !== undefined) {
				this._maximizedPane.set(id, undefined);
			}
			this.preserveFocus(() => {
				this.maximizedId = id;
				this.layoutViews();
			});
			this._onDidChangeMaximized.fire();
		}
	}

	neighbor(id: string, direction: Direction): string | undefined {
		const leaf = this.leaves.get(id);
		if (!leaf || !this.dimensions || this.phone) {
			return undefined;
		}
		return this.grid.value!.getNeighborViews(leaf, direction, false)[0]?.id;
	}

	placement(id: string): ISessionGridPlacement | undefined {
		const edgeLeaf = (node: GridNode<SessionGridLeaf>, last: boolean): SessionGridLeaf => isGridBranchNode(node)
			? edgeLeaf(last ? node.children[node.children.length - 1] : node.children[0], last) : node.view;
		const find = (node: GridNode<SessionGridLeaf>, orientation: Orientation): ISessionGridPlacement | undefined => {
			if (!isGridBranchNode(node)) {
				return undefined;
			}
			const index = node.children.findIndex(child => !isGridBranchNode(child) && child.view.id === id);
			if (index >= 0 && node.children.length > 1) {
				const previous = index > 0;
				const sibling = node.children[previous ? index - 1 : index + 1];
				return {
					reference: edgeLeaf(sibling, previous).id,
					direction: orientation === Orientation.HORIZONTAL
						? previous ? Direction.Right : Direction.Left
						: previous ? Direction.Down : Direction.Up,
				};
			}
			for (const child of node.children) {
				const result = find(child, orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL);
				if (result) {
					return result;
				}
			}
			return undefined;
		};
		return this.grid.value && find(this.grid.value.getViews(), this.grid.value.orientation);
	}

	resize(id: string, width: number, height: number): void {
		const leaf = this.leaves.get(id);
		if (leaf && !this.phone) {
			this.preserveFocus(() => {
				this.setMaximized(undefined);
				this.grid.value!.resizeView(leaf, { width, height });
			});
		}
	}

	getSize(id: string): { width: number; height: number } | undefined {
		const leaf = this.leaves.get(id);
		return leaf && this.grid.value!.getViewSize(leaf);
	}

	expand(id: string): void {
		const leaf = this.leaves.get(id);
		const size = leaf && this.grid.value!.getViewSize(leaf);
		if (leaf && size && !this.phone && !this.maximized && !this.updatingLayout && size.width === leaf.minimumWidth) {
			this.preserveFocus(() => this.grid.value!.expandView(leaf));
		}
	}

	arrange(): void {
		const leaves = this.orderedLeaves();
		if (!leaves.length) {
			return;
		}
		const columns = Math.ceil(Math.sqrt(leaves.length));
		const rows = Math.ceil(leaves.length / columns);
		this.preserveFocus(() => {
			this.setMaximized(undefined);
			this.setGrid(SerializableGrid.from({
				orientation: Orientation.VERTICAL,
				groups: Array.from({ length: rows }, (_, row) => {
					const items = leaves.slice(row * columns, (row + 1) * columns);
					return items.length === 1
						? { data: items[0], size: 1 }
						: { groups: items.map(data => ({ data, size: 1 })), size: 1 };
				})
			}));
		});
	}

	/** Gives the panes of each row and column equal sizes, keeping their arrangement. */
	evenSizes(): void {
		if (!this.grid.value || this.phone) {
			return;
		}
		this.preserveFocus(() => {
			this.setMaximized(undefined);
			this.grid.value!.distributeViewSizes();
		});
	}

	/**
	 * Swaps the places of the panes `first` and `second`, each place keeping its size and every other pane its view. With
	 * `reordered`, their recorded order swaps too, so an update that gives them in their new order does not reorder the grid.
	 */
	swap(first: string, second: string, reordered: boolean): void {
		const a = this.leaves.get(first);
		const b = this.leaves.get(second);
		if (!a || !b || a === b) {
			return;
		}
		this.preserveFocus(() => {
			this.setMaximized(undefined);
			this.leaves.set(first, b).set(second, a);
			const view = a.view;
			a.show(second, b.view);
			b.show(first, view);
			if (reordered) {
				this.entryOrder = this.entryOrder.map(id => id === first ? second : id === second ? first : id);
			}
			this.layoutViews();
		});
	}

	serialize(): ISerializedGrid | undefined {
		const state = this.grid.value?.serialize();
		if (state && this.maximized) {
			const mark = (node: ISerializedNode): void => {
				if (node.type === 'branch') {
					node.data.forEach(mark);
				} else if (isSessionGridLeafData(node.data) && node.data.id === this.maximized) {
					node.maximized = true;
				}
			};
			mark(state.root);
		}
		return state;
	}

	restore(state: ISerializedGrid): void {
		const projected = projectSessionGrid(state, id => this.leaves.has(id) ? id : undefined);
		if (!projected) {
			return;
		}
		if (this.phone || !this.dimensions) {
			this.dimensions = { width: Math.max(1, state.width), height: Math.max(1, state.height), top: 0, left: 0 };
		}
		let maximized: string | undefined;
		let leafCount = 0;
		const unmaximize = (node: ISerializedNode): void => {
			if (node.type === 'branch') {
				node.data.forEach(unmaximize);
			} else {
				leafCount++;
				if (node.maximized) {
					if (isSessionGridLeafData(node.data)) {
						maximized = node.data.id;
					}
					delete node.maximized;
				}
			}
		};
		unmaximize(projected.root);
		this.preserveFocus(() => {
			this.setMaximized(undefined);
			this.setGrid(SerializableGrid.deserialize(projected, {
				fromJSON: (data: { id: string }) => this.leaves.get(data.id)!
			}));
			// As when toggled, a pane maximizes only beside another: one the saved grid maximized over panes it no longer has
			// shows unmaximized, and maximizes again when a later restore finds those panes.
			this.setMaximized(leafCount > 1 ? maximized : undefined);
		});
	}

	private setGrid(grid: SerializableGrid<SessionGridLeaf>): void {
		const previous = this.grid.value;
		previous?.element.remove();
		this.grid.value = grid;
		this.gridLaidOut = false;
		this.applyStyles();
		this.element.prepend(grid.element);
		this.layoutViews();
	}

	layout(width: number, height: number, top: number, left: number, phone: boolean, gap = 0): void {
		this.preserveFocus(() => {
			this.phone = phone;
			this.gap = phone ? 0 : Math.max(0, gap);
			this.applyStyles();
			this.phoneDimensions = phone ? { width, height, top, left } : undefined;
			const initialLayout = !this.dimensions;
			if (!phone || initialLayout) {
				// A phone-born grid gets a desktop reference size, never phone-sized sash allocations.
				this.dimensions = { width: phone ? Math.max(1000, this.grid.value?.width ?? 0) : width, height: phone ? Math.max(800, this.grid.value?.height ?? 0) : height, top, left };
			}
			this.layoutViews();
		});
	}

	private get projectedId(): string | undefined {
		return this.phone ? this.active : this.maximized;
	}

	private layoutViews(): void {
		const projectedId = this.projectedId;
		const host = projectedId === undefined ? undefined : this.projectionHost;
		const hasGaps = this.gap > 0 && this.leaves.size > 1 && projectedId === undefined;
		this.element.classList.toggle('session-grid-has-gaps', hasGaps);
		if (this.grid.value) {
			updateGridGapSashes(this.grid.value, hasGaps, this.gap);
		}
		let bottomLeftId = projectedId;
		let bottomRightId = projectedId;
		if (projectedId === undefined && this.grid.value) {
			const corners = getGridBottomCornerViews(this.grid.value);
			bottomLeftId = corners.bottomLeft.id;
			bottomRightId = corners.bottomRight.id;
		}
		if (this.grid.value) {
			this.grid.value.element.style.display = host ? 'none' : '';
		}
		this.projectionHost.style.display = host ? '' : 'none';
		if (hasGaps && this.dimensions && this.grid.value && !this.gridLaidOut) {
			const { width, height, top, left } = this.dimensions;
			this.grid.value.layout(width, height, top, left);
			this.gridLaidOut = true;
		}
		const constraintChanges: SessionGridLeaf[] = [];
		for (const leaf of this.leaves.values()) {
			if (leaf.setInsets(hasGaps ? this.getInsets(leaf) : NO_GRID_EDGE_INSETS)) {
				constraintChanges.push(leaf);
			}
			leaf.project(host, leaf.id === projectedId);
			leaf.view.element.classList.toggle('session-grid-bottom-left', leaf.id === bottomLeftId);
			leaf.view.element.classList.toggle('session-grid-bottom-right', leaf.id === bottomRightId);
			this.requestLayout(leaf);
		}
		for (const leaf of constraintChanges) {
			leaf.notifyConstraintsChanged();
		}
		if (this.dimensions) {
			const { width, height, top, left } = this.dimensions;
			this.grid.value?.layout(width, height, top, left);
			this.gridLaidOut = true;
		}
		if (this.grid.value) {
			updateSashEndpoints(this.grid.value.element, hasGaps);
		}
		const projected = projectedId && this.leaves.get(projectedId);
		const dimensions = this.phone ? this.phoneDimensions : this.dimensions;
		if (projected && dimensions) {
			const { width, height, top, left } = dimensions;
			this.projectionHost.style.width = `${width}px`;
			this.projectionHost.style.height = `${height}px`;
			projected.layoutProjected({ width, height, top, left });
		}
	}

	private getInsets(leaf: SessionGridLeaf): IGridEdgeInsets {
		const grid = this.grid.value;
		if (!grid || this.leaves.size < 2) {
			return NO_GRID_EDGE_INSETS;
		}
		return getGridEdgeInsets(grid, leaf, this.gap);
	}

	private requestLayout(leaf: SessionGridLeaf): void {
		if (this._store.isDisposed || this.leaves.get(leaf.id) !== leaf) {
			return;
		}
		this.pendingLayouts.add(leaf);
		if (!this.updatingLayout && !this.flushingLayout && !this.layoutFrame.value) {
			this.layoutFrame.value = this.scheduleLayout(() => this.flushLayouts());
		}
	}

	private flushLayouts(): void {
		if (this.flushingLayout) {
			return;
		}
		this.layoutFrame.clear();
		this.flushingLayout = true;
		try {
			while (this.pendingLayouts.size > 0) {
				const leaves = [...this.pendingLayouts];
				this.pendingLayouts.clear();
				for (const leaf of leaves) {
					if (this.leaves.get(leaf.id) === leaf) {
						leaf.applyGeometry(this.gap);
					}
				}
				for (const leaf of leaves) {
					if (this.leaves.get(leaf.id) !== leaf) {
						continue;
					}
					if (this.pendingLayouts.size > 0) {
						this.pendingLayouts.add(leaf);
					} else {
						leaf.applyContents(() => this.leaves.get(leaf.id) === leaf);
					}
				}
			}
		} finally {
			this.flushingLayout = false;
		}
	}

	style(styles: IGridStyles): void {
		this.styles = styles;
		this.applyStyles();
	}

	private applyStyles(): void {
		this.grid.value?.style({
			...this.styles,
			separatorBorder: this.gap > 0 ? Color.transparent : this.styles.separatorBorder,
		});
	}

	private preserveFocus(fn: () => void): void {
		const focused = getActiveElement();
		const owned = isHTMLElement(focused) && isAncestor(focused, this.element);
		const updatingLayout = this.updatingLayout;
		this.updatingLayout = true;
		try {
			fn();
			if (!updatingLayout) {
				// Structural operations finish child layout before restoring focus; sash callbacks share one frame.
				this.flushLayouts();
				// The panes a maximized pane hid show again before it stops being maximized. The phone layout keeps the pane it
				// maximized, so that the grid it returns to is still maximized as soon as the layout of the window resumes.
				this._maximizedPane.set(this.maximizedId, undefined);
			}
			if (owned && focused.isConnected && (this.projectedId === undefined || isAncestor(focused, this.projectionHost)) && getActiveElement() !== focused) {
				focused.focus();
			}
		} finally {
			this.updatingLayout = updatingLayout;
		}
	}

	override dispose(): void {
		this.layoutFrame.clear();
		this.pendingLayouts.clear();
		for (const leaf of this.leaves.values()) {
			leaf.view.element.remove();
			leaf.dispose();
		}
		this.leaves.clear();
		this.placements.clear();
		this.element.remove();
		super.dispose();
	}
}
