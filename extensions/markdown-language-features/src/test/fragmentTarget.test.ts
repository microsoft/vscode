/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { findSourceLineEntryForTarget } from '../util/fragmentTarget';

const documentPositionPreceding = 0x02;
const documentPositionFollowing = 0x04;
const documentPositionContains = 0x08;
const documentPositionContainedBy = 0x10;

class FakeNode {
	#start = 0;
	#end = 0;
	readonly children: FakeNode[];

	constructor(
		readonly name: string,
		readonly line: number | undefined,
		children: FakeNode[],
	) {
		this.children = children;
	}

	/** Numbers the tree in document order so that positions can be compared. */
	index(start = 0): number {
		this.#start = start;
		let next = start + 1;
		for (const child of this.children) {
			next = child.index(next);
		}
		this.#end = next;
		return next;
	}

	* descendants(): Iterable<FakeNode> {
		yield this;
		for (const child of this.children) {
			yield* child.descendants();
		}
	}

	compareDocumentPosition(other: FakeNode): number {
		if (other === this) {
			return 0;
		}
		if (other.#start > this.#start && other.#end <= this.#end) {
			return documentPositionContainedBy | documentPositionFollowing;
		}
		if (this.#start > other.#start && this.#end <= other.#end) {
			return documentPositionContains | documentPositionPreceding;
		}
		return other.#start > this.#start ? documentPositionFollowing : documentPositionPreceding;
	}
}

function node(name: string, ...children: FakeNode[]): FakeNode {
	return new FakeNode(name, undefined, children);
}

function codeLine(name: string, line: number, ...children: FakeNode[]): FakeNode {
	return new FakeNode(name, line, children);
}

suite('markdown.fragmentTarget', () => {
	test('finds the source line of a fragment target', () => {
		// Shaped like the preview html for:
		//
		// ## Heading                  (line 0)
		//
		// - <a id="user"></a>User     (line 2)
		//
		// <div id="block">            (line 4)
		// <a id="inBlock"></a>
		// </div>
		//
		// text                        (line 8)
		const body = node('body',
			codeLine('heading', 0),
			node('ul',
				codeLine('li', 2,
					node('user'))),
			codeLine('htmlBlockMarker', 4),
			node('block',
				node('inBlock')),
			codeLine('text', 8));
		body.index();

		const nodes = new Map(Array.from(body.descendants(), n => [n.name, n]));
		const entries = Array.from(body.descendants())
			.filter(n => n.line !== undefined)
			.map(n => ({ element: n, line: n.line! }));

		const lineFor = (name: string) => findSourceLineEntryForTarget(entries, nodes.get(name)!)?.line;
		assert.deepStrictEqual({
			heading: lineFor('heading'),
			inlineAnchorInListItem: lineFor('user'),
			htmlBlock: lineFor('block'),
			anchorInHtmlBlock: lineFor('inBlock'),
			text: lineFor('text'),
			beforeAnyLine: lineFor('body'),
		}, {
			heading: 0,
			inlineAnchorInListItem: 2,
			htmlBlock: 4,
			anchorInHtmlBlock: 4,
			text: 8,
			beforeAnyLine: undefined,
		});
	});
});
