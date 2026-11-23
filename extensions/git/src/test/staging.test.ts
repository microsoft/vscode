/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import assert from 'assert';
import { applyLineChanges, areLineChangesUpToDate, LineChange } from '../staging';

suite('staging', () => {
	const change = (originalStartLineNumber: number, originalEndLineNumber: number, modifiedStartLineNumber: number, modifiedEndLineNumber: number): LineChange =>
		({ originalStartLineNumber, originalEndLineNumber, modifiedStartLineNumber, modifiedEndLineNumber });

	suite('applyLineChanges', () => {
		test('applies a modification in the middle of the file', () => {
			assert.strictEqual(
				applyLineChanges('a\nb\nc\n', 'a\nB\nc\n', [change(2, 2, 2, 2)]),
				'a\nB\nc\n');
		});

		test('applies an insertion at the end of the file (#59670)', () => {
			assert.strictEqual(
				applyLineChanges('a\nb', 'a\nb\nc', [change(2, 0, 3, 3)]),
				'a\nb\nc');
		});

		test('applies a deletion at the end of the file (#59670)', () => {
			// No trailing newline, so the deleted line is the last line and the end-of-file
			// branch (originalEndLineNumber === lineCount) is exercised.
			assert.strictEqual(
				applyLineChanges('a\nb\nc', 'a\nb', [change(3, 3, 2, 0)]),
				'a\nb');
		});

		test('preserves CRLF line endings', () => {
			assert.strictEqual(
				applyLineChanges('a\r\nb\r\nc\r\n', 'a\r\nB\r\nc\r\n', [change(2, 2, 2, 2)]),
				'a\r\nB\r\nc\r\n');
		});

		test('applies multiple selected changes in a single call', () => {
			assert.strictEqual(
				applyLineChanges('a\nb\nc\nd\n', 'A\nb\nc\nD\n', [change(1, 1, 1, 1), change(4, 4, 4, 4)]),
				'A\nb\nc\nD\n');
		});
	});

	suite('areLineChangesUpToDate', () => {
		// Insert line A and change line 6 of '1\n2\n3\n4\n5\n6\n'
		const changes = [change(0, 0, 1, 1), change(6, 6, 7, 7)];
		const modified = 'A\n1\n2\n3\n4\n5\n6x\n';

		test('accepts changes computed against the original', () => {
			assert.strictEqual(areLineChangesUpToDate('1\n2\n3\n4\n5\n6\n', modified, changes), true);
		});

		test('ignores line endings', () => {
			assert.strictEqual(areLineChangesUpToDate('1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n', modified, changes), true);
		});

		test('ignores leading and trailing whitespace', () => {
			assert.strictEqual(areLineChangesUpToDate('1\n2 \n3\n4\n5\n6\n', modified, changes), true);
		});

		test('rejects changes computed against an older original', () => {
			assert.strictEqual(areLineChangesUpToDate('A\n1\n2\n3\n4\n5\n6\n', modified, changes), false);
		});

		test('rejects outdated changes that land on the last line', () => {
			// Delete line 3 and change line 5 of 'function f() {\n\tif (a) {\n\t\tfoo();\n\t}\n}\n', with the deletion already applied
			assert.strictEqual(areLineChangesUpToDate('function f() {\n\tif (a) {\n\t}\n}\n', 'function f() {\n\tif (a) {\n\t}\n};\n', [change(3, 3, 2, 0), change(5, 5, 4, 4)]), false);
		});
	});
});
