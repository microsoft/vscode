/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

interface PositionedNode<T> {
	compareDocumentPosition(other: T): number;
}

/**
 * Value of `Node.DOCUMENT_POSITION_FOLLOWING`. It is also set for descendants.
 */
const documentPositionFollowing = 0x04;

/**
 * Find the source line entry that a fragment target belongs to: the last entry, in document order,
 * whose element is the target, contains it, or comes before it.
 *
 * This covers targets that are code line elements themselves (headings), targets inside a code line
 * element (an inline `<a id>` in a paragraph or list item), and targets inside raw html blocks, whose
 * code line marker is rendered just before the block.
 *
 * @param entries Entries sorted in document order.
 */
export function findSourceLineEntryForTarget<TNode extends PositionedNode<TNode>, TEntry extends { readonly element: TNode }>(
	entries: readonly TEntry[],
	target: TNode,
): TEntry | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.element === target || entry.element.compareDocumentPosition(target) & documentPositionFollowing) {
			return entry;
		}
	}
	return undefined;
}
