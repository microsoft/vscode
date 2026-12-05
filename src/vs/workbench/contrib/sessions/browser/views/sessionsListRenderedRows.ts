/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObjectTreeElement, ITreeNode, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { URI } from '../../../../../base/common/uri.js';
import { isSessionChatItem, isSessionItem, SessionListItem } from './sessionsListCommon.js';

/** The parts of the tree that tell which rows it shows and how. */
export interface ISessionsListRenderedRowsTree {
	getNode(element?: SessionListItem | null): ITreeNode<SessionListItem | null, unknown>;
}

/** How deep {@link isSameRowData} compares plain data before it assumes that the data differs. */
const MAX_DATA_DEPTH = 4;

/**
 * Whether two values that a row shows are interchangeable: the same instance, or equal plain data, such as arrays,
 * URIs and object literals. Instances of classes, such as sessions and observables, and functions are equal only when
 * they are the same instance.
 */
function isSameRowData(a: unknown, b: unknown, depth = 0): boolean {
	if (a === b) {
		return true;
	}
	if (depth >= MAX_DATA_DEPTH || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
		return false;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => isSameRowData(item, b[index], depth + 1));
	}
	if (URI.isUri(a) || URI.isUri(b)) {
		return URI.isUri(a) && URI.isUri(b) && a.toString() === b.toString();
	}
	if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) {
		return false;
	}
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length
		&& keys.every(key => Object.hasOwn(b, key) && isSameRowData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1));
}

/** Whether the row of `rendered` shows `element`, which the list built again for the same row. */
function isSameElement(rendered: SessionListItem, element: SessionListItem): boolean {
	if (isSessionItem(rendered) || isSessionItem(element)) {
		// The list and its callers find rows by the provider's session objects
		return rendered === element;
	}
	if (isSessionChatItem(rendered) || isSessionChatItem(element)) {
		return isSessionChatItem(rendered) && isSessionChatItem(element)
			&& rendered.session === element.session && rendered.chat === element.chat && rendered.isLast === element.isLast
			&& rendered.standalone === element.standalone && rendered.movingFrom === element.movingFrom;
	}
	return isSameRowData(rendered, element);
}

/**
 * Whether the tree would leave the collapse state of `node` as it is when it sets `element` as a child.
 * Mirrors how the tree applies the collapse state of an element to a node it already has.
 */
function keepsCollapseState(element: IObjectTreeElement<SessionListItem>, node: ITreeNode<SessionListItem | null, unknown>): boolean {
	const collapsible = typeof element.collapsible === 'boolean' ? element.collapsible : node.collapsible;
	const requested = element.collapsed;
	if (requested === undefined || requested === ObjectTreeElementCollapseState.PreserveOrCollapsed || requested === ObjectTreeElementCollapseState.PreserveOrExpanded) {
		return collapsible === node.collapsible;
	}
	const collapsed = requested === ObjectTreeElementCollapseState.Collapsed ? true : requested === ObjectTreeElementCollapseState.Expanded ? false : Boolean(requested);
	return collapsible === node.collapsible && collapsed === node.collapsed;
}

/**
 * Tells whether the children that an update of the Sessions list built would render the rows that the tree already
 * shows, so that an update that only session data caused can leave the tree as it is: its rows observe session data
 * themselves. Any other difference, including state that a row shows but does not observe (see `getRowState`), calls
 * for setting the children, which renders every row again as before.
 */
export class SessionsListRenderedRows {

	/** What each row showed of state that it does not observe when the list last set its children, by element. */
	private rowStates = new WeakMap<SessionListItem, string>();

	/**
	 * @param getItemId the identity of the row of an element, which stays the same when the list builds the element again
	 * @param getRowState what the row of an element shows of state that it does not observe, given how many rows are
	 * under its parent
	 */
	constructor(
		private readonly tree: ISessionsListRenderedRowsTree,
		private readonly getItemId: (element: SessionListItem) => string,
		private readonly getRowState: (element: SessionListItem, siblings: number) => string,
	) { }

	/** Records what the rows that the tree shows show, once the list set its children. */
	record(): void {
		this.rowStates = new WeakMap();
		// A row below a collapsed row renders from scratch when its parent expands, so only rows that the tree shows need their state
		const visit = (node: ITreeNode<SessionListItem | null, unknown>): void => {
			if (node.collapsed) {
				return;
			}
			for (const child of node.children) {
				if (child.element !== null) {
					this.rowStates.set(child.element, this.getRowState(child.element, node.children.length));
					visit(child);
				}
			}
		};
		visit(this.tree.getNode(null));
	}

	/** Whether the tree shows `children` as they are, with equal elements and the same state and collapse state in every row. */
	isRendered(children: readonly IObjectTreeElement<SessionListItem>[]): boolean {
		const matches = (node: ITreeNode<SessionListItem | null, unknown>, elements: readonly IObjectTreeElement<SessionListItem>[], shown: boolean): boolean => {
			if (node.children.length !== elements.length) {
				return false;
			}
			return elements.every((child, index) => {
				const rendered = node.children[index];
				return rendered.element !== null
					&& this.getItemId(rendered.element) === this.getItemId(child.element)
					&& isSameElement(rendered.element, child.element)
					&& (!shown || this.rowStates.get(rendered.element) === this.getRowState(rendered.element, elements.length))
					&& keepsCollapseState(child, rendered)
					&& matches(rendered, child.children ? [...child.children] : [], shown && !rendered.collapsed);
			});
		};
		return matches(this.tree.getNode(null), children, true);
	}
}
