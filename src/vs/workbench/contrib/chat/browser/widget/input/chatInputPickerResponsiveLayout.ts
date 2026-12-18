/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';

const WIDTH_TOLERANCE = 1;

export interface IChatInputPickerResponsiveLayoutDelegate {
	getItems(): readonly IChatInputPickerResponsiveLayoutItem[];
	/** Size a content-fitting lane against its intrinsic width, ignoring animated item bounds. */
	readonly usePreferredWidth?: boolean;
	isCompactionEnabled?(): boolean;
	hasOverflow?(): boolean;
	relayout?(): void;
}

export interface IChatInputPickerResponsiveState {
	isCompact(): boolean;
	setCompact(compact: boolean): void;
	isMinimal?(): boolean;
	setMinimal?(minimal: boolean): void;
}

export interface IChatInputPickerResponsiveLayoutItem extends IChatInputPickerResponsiveState {
	readonly element: HTMLElement | undefined;
	/** Let the item's CSS minimum width determine when its expanded form compacts. */
	readonly canShrink?: boolean;
	/** Compact the item only once the others are compact, wherever it is in the lane. */
	readonly compactsLast?: boolean;
}

export function isChatInputPickerResponsiveState(candidate: object | undefined): candidate is IChatInputPickerResponsiveState {
	return !!candidate
		&& 'isCompact' in candidate
		&& typeof candidate.isCompact === 'function'
		&& 'setCompact' in candidate
		&& typeof candidate.setCompact === 'function';
}

/**
 * Compacts a picker lane only when its expanded contents no longer fit the width assigned by its surrounding layout.
 */
export class ChatInputPickerResponsiveLayout extends Disposable {

	private readonly _mutationObserver: MutationObserver;
	private readonly _scheduledLayout = this._register(new MutableDisposable());
	private _isLayouting = false;
	/** The {@link _getLayoutKey key} recorded when the last layout pass finished. */
	private _lastLayoutKey: string | undefined;

	constructor(
		name: string,
		private readonly _element: HTMLElement,
		private readonly _delegate: IChatInputPickerResponsiveLayoutDelegate,
	) {
		super();

		const targetWindow = dom.getWindow(_element);
		// Resize notifications arrive at most once per frame, before paint, so lay out right away.
		const resizeObserver = this._register(new dom.DisposableResizeObserver(name, () => this._layout(true), targetWindow));
		this._register(resizeObserver.observe(_element));

		this._mutationObserver = new targetWindow.MutationObserver(() => this._scheduleLayout());
		this._observeMutations();
		this._register(toDisposable(() => this._mutationObserver.disconnect()));
	}

	/**
	 * Lays out the lane immediately. Unlike passes triggered by the lane's own
	 * resize and mutation observers, this always runs, so callers can react to
	 * changes the observers cannot see, such as ancestor styles that change the
	 * pickers' widths.
	 */
	layout(): void {
		this._layout(false);
	}

	/**
	 * Every pass forces several synchronous layouts while it expands and
	 * recompacts the pickers. Mutations often arrive in bursts, or leave the
	 * lane exactly as the last pass did (for example, a toolbar re-rendering
	 * identical actions), so run at most one mutation-triggered pass per
	 * animation frame, and skip it when nothing it depends on has changed.
	 */
	private _scheduleLayout(): void {
		if (this._scheduledLayout.value) {
			return;
		}
		this._scheduledLayout.value = dom.runAtThisOrScheduleAtNextAnimationFrame(dom.getWindow(this._element), () => {
			this._scheduledLayout.clear();
			this._layout(true);
		});
	}

	private _layout(skipIfUnchanged: boolean): void {
		if (this._isLayouting || !this._element.isConnected) {
			return;
		}

		const availableWidth = this._element.getBoundingClientRect().width;
		if (availableWidth <= 0) {
			return;
		}

		if (skipIfUnchanged && this._lastLayoutKey === this._getLayoutKey(availableWidth)) {
			return;
		}

		this._scheduledLayout.clear();
		this._isLayouting = true;
		this._mutationObserver.disconnect();
		try {
			if (!this._restoreCompactItems()) {
				return;
			}

			const items = this._getVisibleItemBounds()
				.sort((a, b) => Number(!!a.item.compactsLast) - Number(!!b.item.compactsLast) || b.bounds.left - a.bounds.left)
				.map(({ item }) => item);
			for (const item of items) {
				item.setMinimal?.(false);
				item.setCompact(false);
			}
			this._delegate.relayout?.();
			if (this._delegate.isCompactionEnabled?.() === false) {
				return;
			}

			for (const item of items) {
				if (this._fitsAvailableWidth(availableWidth)) {
					break;
				}
				item.setCompact(true);
				this._delegate.relayout?.();
				if (this._fitsAvailableWidth(availableWidth)) {
					break;
				}
				item.setMinimal?.(true);
				this._delegate.relayout?.();
			}
		} finally {
			this._lastLayoutKey = this._getLayoutKey(availableWidth);
			this._observeMutations();
			this._isLayouting = false;
		}
	}

	/**
	 * Describes everything a pass depends on: the width it lays out against,
	 * the lane's computed font (which stands in for inherited styles that resize
	 * its contents), the lane's markup including its own attributes (such as an
	 * inline gap), and each item's state (including items rendered outside the
	 * lane, such as overflowed actions). A pass expands every item before
	 * compacting, so starting a new pass from the state a previous pass ended
	 * in, against the same width, produces that same state again.
	 */
	private _getLayoutKey(availableWidth: number): string {
		const items = this._delegate.getItems().map(item => [
			item.isCompact(),
			item.isMinimal?.() ?? false,
			item.element && !this._element.contains(item.element) ? item.element.outerHTML : '',
		]);
		return JSON.stringify([
			availableWidth,
			dom.getWindow(this._element).getComputedStyle(this._element).font,
			this._delegate.hasOverflow?.() ?? false,
			this._delegate.isCompactionEnabled?.() ?? true,
			this._element.outerHTML,
			items,
		]);
	}

	areAllItemsCompact(): boolean {
		return this._delegate.getItems().every(item => item.isCompact() && (!item.isMinimal || item.isMinimal()));
	}

	private _restoreCompactItems(): boolean {
		if (!this._delegate.hasOverflow?.()) {
			return true;
		}

		let visibleItemCount = this._getVisibleItemBounds().length;
		while (true) {
			this._setHiddenItemsCompact();
			this._delegate.relayout?.();
			if (!this._delegate.hasOverflow?.()) {
				return true;
			}

			const nextVisibleItemCount = this._getVisibleItemBounds().length;
			if (nextVisibleItemCount <= visibleItemCount) {
				return false;
			}
			visibleItemCount = nextVisibleItemCount;
		}
	}

	private _setHiddenItemsCompact(): void {
		for (const item of this._delegate.getItems()) {
			if (!item.element?.isConnected) {
				item.setCompact(true);
				item.setMinimal?.(true);
			}
		}
	}

	private _getVisibleItemBounds(): { item: IChatInputPickerResponsiveLayoutItem; bounds: DOMRect }[] {
		const items: { item: IChatInputPickerResponsiveLayoutItem; bounds: DOMRect }[] = [];
		for (const item of this._delegate.getItems()) {
			const element = item.element;
			if (element?.isConnected && element.getClientRects().length > 0) {
				items.push({ item, bounds: element.getBoundingClientRect() });
			}
		}
		return items;
	}

	private _fitsAvailableWidth(availableWidth: number): boolean {
		const laneBounds = this._element.getBoundingClientRect();
		const itemBounds = this._getVisibleItemBounds()
			.sort((a, b) => a.bounds.left - b.bounds.left);
		if (this._delegate.usePreferredWidth) {
			return this._measurePreferredLayout(itemBounds.map(({ item }) => item)).width <= availableWidth + WIDTH_TOLERANCE;
		}
		for (let index = 0; index < itemBounds.length; index++) {
			const { bounds } = itemBounds[index];
			if (bounds.left < laneBounds.left - WIDTH_TOLERANCE || bounds.right > laneBounds.right + WIDTH_TOLERANCE) {
				return false;
			}
			if (index > 0 && bounds.left < itemBounds[index - 1].bounds.right - WIDTH_TOLERANCE) {
				return false;
			}
		}

		const preferredLayout = this._measurePreferredLayout(itemBounds.map(({ item }) => item));
		if (!itemBounds.some(({ item }) => item.canShrink) && preferredLayout.width > availableWidth + WIDTH_TOLERANCE) {
			return false;
		}
		for (const { item, bounds } of itemBounds) {
			const preferredWidth = preferredLayout.itemWidths.get(item);
			if (!item.canShrink && preferredWidth !== undefined && bounds.width < preferredWidth - WIDTH_TOLERANCE) {
				return false;
			}
		}
		return true;
	}

	private _measurePreferredLayout(items: readonly IChatInputPickerResponsiveLayoutItem[]): { width: number; itemWidths: ReadonlyMap<IChatInputPickerResponsiveLayoutItem, number> } {
		const parent = this._element.parentElement;
		if (!parent) {
			return { width: 0, itemWidths: new Map() };
		}

		const measurementHost = dom.$('.chat-input-picker-measurement-host');
		measurementHost.style.position = 'fixed';
		measurementHost.style.inset = '0 auto auto 0';
		measurementHost.style.width = '0';
		measurementHost.style.height = '0';
		measurementHost.style.overflow = 'hidden';
		measurementHost.style.contain = 'strict';
		measurementHost.style.visibility = 'hidden';
		measurementHost.style.pointerEvents = 'none';

		const measurement = this._element.cloneNode(true) as HTMLElement;
		measurement.setAttribute('aria-hidden', 'true');
		measurement.setAttribute('inert', '');
		measurement.style.position = 'absolute';
		measurement.style.left = '0';
		measurement.style.top = '0';
		measurement.style.width = 'max-content';
		measurement.style.minWidth = 'max-content';
		measurement.style.maxWidth = 'none';
		measurement.style.flex = 'none';
		measurementHost.appendChild(measurement);

		const measuredItems = new Map<IChatInputPickerResponsiveLayoutItem, HTMLElement>();
		for (const item of items) {
			const path = item.element ? this._getElementPath(item.element) : undefined;
			const measuredItem = path ? this._getElementAtPath(measurement, path) : undefined;
			if (measuredItem) {
				measuredItem.style.flex = 'none';
				measuredItem.style.width = 'max-content';
				measuredItem.style.minWidth = 'max-content';
				measuredItem.style.maxWidth = 'none';
				measuredItems.set(item, measuredItem);
			}
		}

		// Prepare the detached clone before reading any geometry to avoid a layout per picker.
		parent.appendChild(measurementHost);
		try {
			const itemWidths = new Map<IChatInputPickerResponsiveLayoutItem, number>();
			for (const [item, measuredItem] of measuredItems) {
				itemWidths.set(item, measuredItem.getBoundingClientRect().width);
			}
			return { width: measurement.getBoundingClientRect().width, itemWidths };
		} finally {
			measurementHost.remove();
		}
	}

	private _getElementPath(element: HTMLElement): readonly number[] | undefined {
		const path: number[] = [];
		let current: HTMLElement | null = element;
		while (current && current !== this._element) {
			const parent: HTMLElement | null = current.parentElement;
			if (!parent) {
				return undefined;
			}
			const index = Array.from(parent.children).indexOf(current);
			if (index < 0) {
				return undefined;
			}
			path.unshift(index);
			current = parent;
		}
		return current === this._element ? path : undefined;
	}

	private _getElementAtPath(root: HTMLElement, path: readonly number[]): HTMLElement | undefined {
		let current: Element = root;
		for (const index of path) {
			const child = current.children.item(index);
			if (!child) {
				return undefined;
			}
			current = child;
		}
		return dom.isHTMLElement(current) ? current : undefined;
	}

	private _observeMutations(): void {
		this._mutationObserver.observe(this._element, {
			attributes: true,
			attributeFilter: ['class', 'hidden', 'style'],
			characterData: true,
			childList: true,
			subtree: true,
		});
	}
}
