/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IIdentityProvider } from '../../../../../base/browser/ui/list/list.js';
import { IObjectTreeElement, ITreeNode, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { equals } from '../../../../../base/common/arrays.js';
import { URI } from '../../../../../base/common/uri.js';
import { isSessionChatItem, isSessionItem, SessionListItem } from './sessionsListCommon.js';

/** The parts of the tree that tell which rows it shows and how. */
export interface ISessionsListRowDiffTree {
	hasElement(element: SessionListItem): boolean;
	getNode(element?: SessionListItem | null): ITreeNode<SessionListItem | null, unknown>;
}

/** Where a row is: below the row with `parentId`, or at the top level. */
interface IRowPlace {
	readonly parentId: string | undefined;
	readonly id: string;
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

/** Whether the row of `rendered` can show `element`, which the list built again for the same row. */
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
 * Whether the tree would leave the collapse state of `node` as it is when it sets `element` as a child, as it does for
 * a node that it keeps. Mirrors how the tree applies the collapse state of an element to a node it already has.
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
 * Lets an update of the Sessions list keep the rows that would render as they are, instead of rendering every row
 * again, for updates that only session data caused, which the rows observe themselves.
 *
 * The tree keeps a node, and does not render its row again, while the node's diff identity stays the same. A row's
 * identity changes, so that it renders again, when its element is another object than the one it rendered, when state
 * that it shows but does not observe changed (see `getRowState`), or when the update changes its collapse state.
 * Elements that the list builds again on each update, such as section headers, are swapped for the elements their rows
 * rendered while they are equal, so that their rows, and the rows below them, can stay.
 */
export class SessionsListRowDiff {

	private readonly ids = new WeakMap<SessionListItem, string>();
	private lastId = 0;
	/** The state that each row showed in the last {@link prepare}, by element. */
	private rowStates = new WeakMap<SessionListItem, string>();

	readonly identityProvider: IIdentityProvider<SessionListItem> = { getId: element => this.getId(element) };

	/**
	 * @param getItemId the identity of the row of an element, which stays the same when the list builds the element again
	 * @param getRowState what the row of an element shows of state that it does not observe, given how many rows are
	 * under its parent
	 */
	constructor(
		private readonly tree: ISessionsListRowDiffTree,
		private readonly getItemId: (element: SessionListItem) => string,
		private readonly getRowState: (element: SessionListItem, siblings: number) => string,
	) { }

	/** Forgets what the rows show, once the list rendered all rows again without {@link identityProvider}. */
	reset(): void {
		this.rowStates = new WeakMap();
	}

	/**
	 * Returns `children` for the tree to set with {@link identityProvider}: with the elements that its rows show where
	 * they are equal, and with a new identity for each row that must render again. Returns `undefined` when a row moves
	 * relative to the others, which only setting all rows again keeps focused and selected: the tree's focus and
	 * selection follow a row that it removes and adds again only within one splice, and the diff splices a move in two.
	 */
	prepare(children: readonly IObjectTreeElement<SessionListItem>[]): IObjectTreeElement<SessionListItem>[] | undefined {
		const rendered = new Map<string, SessionListItem>();
		const renderedOrder: IRowPlace[] = [];
		const collect = (node: ITreeNode<SessionListItem | null, unknown>, parentId: string | undefined): void => {
			for (const child of node.children) {
				if (child.element !== null) {
					const id = this.getItemId(child.element);
					rendered.set(id, child.element);
					renderedOrder.push({ parentId, id });
					collect(child, id);
				}
			}
		};
		collect(this.tree.getNode(null), undefined);

		const listed = new Set<string>();
		const order: IRowPlace[] = [];
		const states = new WeakMap<SessionListItem, string>();
		// A row below a collapsed row renders from scratch when its parent expands, so only rows that the tree shows need their state
		const visit = (elements: readonly IObjectTreeElement<SessionListItem>[], parentId: string | undefined, shown: boolean): IObjectTreeElement<SessionListItem>[] => elements.map(child => {
			const id = this.getItemId(child.element);
			listed.add(id);
			const previous = rendered.get(id);
			if (previous !== undefined) {
				order.push({ parentId, id });
			}
			const element = previous !== undefined && isSameElement(previous, child.element) ? previous : child.element;
			const node = this.tree.hasElement(element) ? this.tree.getNode(element) : undefined;
			const state = shown ? this.getRowState(element, elements.length) : undefined;
			if (!node || (state !== undefined && this.rowStates.get(element) !== state) || !keepsCollapseState(child, node)) {
				this.ids.set(element, String(++this.lastId));
			}
			if (state !== undefined) {
				states.set(element, state);
			}
			const grandchildren = child.children && visit([...child.children], id, shown && !!node && !node.collapsed);
			return { ...child, element, children: grandchildren };
		});
		const prepared = visit(children, undefined, true);
		if (!equals(renderedOrder.filter(place => listed.has(place.id)), order, (a, b) => a.parentId === b.parentId && a.id === b.id)) {
			this.reset();
			return undefined;
		}
		this.rowStates = states;
		return prepared;
	}

	private getId(element: SessionListItem): string {
		let id = this.ids.get(element);
		if (id === undefined) {
			id = String(++this.lastId);
			this.ids.set(element, id);
		}
		return id;
	}
}
