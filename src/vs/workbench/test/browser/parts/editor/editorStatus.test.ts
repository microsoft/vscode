/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { selectionIntersectsChanges } from '../../../../browser/parts/editor/editorStatus.js';

suite('Editor status - selection intersections', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('finds an interior edit in an unordered batch of immutable selections and changes', () => {
		const selections = Object.freeze([new Selection(8, 1, 8, 4), new Selection(4, 2, 2, 3), new Selection(6, 1, 6, 2)]);
		const changes = Object.freeze([{ range: new Range(9, 1, 9, 3) }, { range: new Range(3, 2, 3, 2) }, { range: new Range(5, 1, 5, 4) }]);

		assert.strictEqual(selectionIntersectsChanges(selections, changes), true);
	});

	test('distinguishes replacement from insertion and excludes touching endpoints', () => {
		const cursors = [new Range(1, 2, 1, 2), new Range(2, 2, 2, 2)];
		const replacements = [{ range: new Range(2, 1, 2, 8) }, { range: new Range(1, 1, 1, 8) }];
		const insertions = [{ range: new Range(2, 1, 2, 1) }, { range: new Range(1, 1, 1, 1) }];
		const touching = [{ range: new Range(1, 1, 1, 2) }, { range: new Range(2, 2, 3, 1) }];

		assert.deepStrictEqual([replacements, insertions, touching].map(changes => selectionIntersectsChanges(cursors, changes)), [true, false, false]);
	});

	test('does not rescan every change for every cursor on insertion', () => {
		const cursors = Array.from({ length: 256 }, (_, i) => new Range(i + 1, 3, i + 1, 3));
		let reads = 0;
		const changes = cursors.map(cursor => ({
			range: {
				get startLineNumber() { reads++; return cursor.startLineNumber; },
				startColumn: 2,
				endLineNumber: cursor.startLineNumber,
				endColumn: 2
			}
		})).reverse();

		assert.strictEqual(selectionIntersectsChanges(cursors, changes), false);
		// Allow sorting and scanning, but not a comparison of every pair.
		assert.ok(reads < 32 * cursors.length, `Read change positions ${reads} times`);
	});
});
