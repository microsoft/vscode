/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import { Selection, workspace } from 'vscode';
import { toLineRanges } from '../staging';

suite('git staging', () => {
	test('toLineRanges merges selections that share a line', async () => {
		const document = await workspace.openTextDocument({ content: ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6'].join('\n') });
		const toLines = (selections: Selection[]) => toLineRanges(selections, document).map(range => [range.start.line, range.end.line]);

		assert.deepStrictEqual({
			cursorOnLastLineOfSelection: toLines([new Selection(0, 0, 2, 3), new Selection(2, 5, 2, 5)]),
			selectionsSharingLine: toLines([new Selection(0, 0, 2, 2), new Selection(2, 4, 4, 1)]),
			adjacentSelections: toLines([new Selection(0, 0, 1, 2), new Selection(2, 0, 3, 1)]),
			separateSelections: toLines([new Selection(0, 0, 0, 2), new Selection(4, 0, 5, 1)])
		}, {
			cursorOnLastLineOfSelection: [[0, 2]],
			selectionsSharingLine: [[0, 4]],
			adjacentSelections: [[0, 3]],
			separateSelections: [[0, 0], [4, 5]]
		});
	});
});
