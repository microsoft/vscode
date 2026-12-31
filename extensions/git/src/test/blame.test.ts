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

	test('maps line numbers past several changes to the committed file', () => {
		// The first 3 committed lines are deleted and 2 lines are added after the committed line 6
		const changes: TextEditorChange[] = [
			{ original: { startLineNumber: 1, endLineNumberExclusive: 4 }, modified: { startLineNumber: 1, endLineNumberExclusive: 1 }, kind: TextEditorChangeKind.Deletion },
			{ original: { startLineNumber: 7, endLineNumberExclusive: 7 }, modified: { startLineNumber: 4, endLineNumberExclusive: 6 }, kind: TextEditorChangeKind.Addition }
		];

		assert.deepStrictEqual([1, 2, 3, 6, 9].map(lineNumber => mapModifiedLineNumberToOriginalLineNumber(lineNumber, changes)), [4, 5, 6, 7, 10]);
	});
});
