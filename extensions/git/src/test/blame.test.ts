/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { TextEditorChange, TextEditorChangeKind, Uri } from 'vscode';
import { GitBlameController, mapModifiedLineNumberToOriginalLineNumber } from '../blame';

suite('git blame', () => {
	test('formats absolute and relative author and committer dates independently', () => {
		const hour = 60 * 60 * 1000;
		const now = Date.now();
		const authorDate = now - 3 * 24 * hour;
		const committerDate = now - 2 * hour;
		const template = '${authorDate} (${authorDateAgo}) / ${committerDate} (${committerDateAgo}) / ${unknown}';
		const message = GitBlameController.prototype.formatBlameInformationMessage(Uri.file('/f.txt'), template, {
			hash: 'a'.repeat(40), authorDate, committerDate, ranges: []
		});

		assert.strictEqual(message, `${new Date(authorDate).toLocaleString()} (3 days ago) / ${new Date(committerDate).toLocaleString()} (2 hours ago) / \${unknown}`);
	});

	test('preserves unknown placeholders and formats hashShort with Windows-style URIs', () => {
		const timestamp = 1_700_000_000_000;
		const hash = 'b'.repeat(40);
		const template = '${hashShort} / ${customToken}';
		const message = GitBlameController.prototype.formatBlameInformationMessage(
			Uri.file('C:\\repo\\src\\app.ts'),
			template,
			{ hash, authorDate: timestamp, committerDate: timestamp, ranges: [] }
		);

		assert.strictEqual(message, `${hash.slice(0, 8)} / \${customToken}`);
	});

	test('maps line numbers past several changes to the committed file', () => {
		// The first 3 committed lines are deleted and 2 lines are added after the committed line 6
		const changes: TextEditorChange[] = [
			{ original: { startLineNumber: 1, endLineNumberExclusive: 4 }, modified: { startLineNumber: 1, endLineNumberExclusive: 1 }, kind: TextEditorChangeKind.Deletion },
			{ original: { startLineNumber: 7, endLineNumberExclusive: 7 }, modified: { startLineNumber: 4, endLineNumberExclusive: 6 }, kind: TextEditorChangeKind.Addition }
		];

		assert.deepStrictEqual([1, 2, 3, 6, 9].map(lineNumber => mapModifiedLineNumberToOriginalLineNumber(lineNumber, changes)), [4, 5, 6, 7, 10]);
	});

	test('returns original line numbers when changes list is empty', () => {
		assert.deepStrictEqual(
			[1, 2, 5, 10].map(lineNumber => mapModifiedLineNumberToOriginalLineNumber(lineNumber, [])),
			[1, 2, 5, 10]
		);
	});

	test('handles adjacent deletion and addition blocks in line mapping', () => {
		const changes: TextEditorChange[] = [
			{ original: { startLineNumber: 2, endLineNumberExclusive: 4 }, modified: { startLineNumber: 2, endLineNumberExclusive: 2 }, kind: TextEditorChangeKind.Deletion },
			{ original: { startLineNumber: 4, endLineNumberExclusive: 4 }, modified: { startLineNumber: 2, endLineNumberExclusive: 4 }, kind: TextEditorChangeKind.Addition }
		];

		assert.deepStrictEqual(
			[1, 2, 3, 4, 5].map(lineNumber => mapModifiedLineNumberToOriginalLineNumber(lineNumber, changes)),
			[1, 2, 3, 4, 5]
		);
	});
});
