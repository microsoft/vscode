/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getMultiDiffDocumentName, isMultiDiffDocument, parseMultiDiffDocument } from '../../common/multiDiffDocument.js';

suite('MultiDiffDocument', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const documentUri = URI.parse('vscode-remote://host/repo/reviews/review.multiDiff.json');

	function parse(content: string) {
		const document = parseMultiDiffDocument(content, documentUri, undefined);
		return {
			title: document.title,
			items: document.items.map(item => [item.original?.toString(), item.modified?.toString(), item.goToFile?.toString()]),
		};
	}

	function parseError(content: string): string {
		try {
			parseMultiDiffDocument(content, documentUri, undefined);
		} catch (error) {
			return error.message;
		}
		return 'no error';
	}

	test('resolves references against the document and ignores unknown properties', () => {
		assert.deepStrictEqual(parse(`{
			// Comments and trailing commas are allowed.
			"contentType": "vscode.multiDiff",
			"version": 1,
			"title": "Review",
			"commit": { "sha": "abc" },
			"items": [
				{ "original": "../before/a.ts", "modified": "../after/a.ts", "goToFile": "/repo/a.ts" },
				{ "modified": "git:/repo/b.ts?ref=abc" },
				{ "original": "deleted.ts", "extra": true },
			],
		}`), {
			title: 'Review',
			items: [
				['vscode-remote://host/repo/before/a.ts', 'vscode-remote://host/repo/after/a.ts', 'vscode-remote://host/repo/a.ts'],
				[undefined, 'git:/repo/b.ts?ref%3Dabc', undefined],
				['vscode-remote://host/repo/reviews/deleted.ts', undefined, undefined],
			],
		});
	});

	test('accepts arbitrary URIs when trusted without leaking document query parameters into relative paths', () => {
		const document = parseMultiDiffDocument('{"items":[{"original":"custom:/old?rev=1","modified":"./after.ts","goToFile":"https://example.org/file"}]}', documentUri.with({ query: 'repo=demo' }), undefined);
		assert.deepStrictEqual(document.items.map(item => [item.original?.toString(true), item.modified?.toString(true), item.goToFile?.toString(true)]), [
			['custom:/old?rev=1', 'vscode-remote://host/repo/reviews/after.ts', 'https://example.org/file'],
		]);
	});

	test('restricted references stay inside the allowed folder on the same provider', () => {
		const root = URI.parse('vscode-remote://host/repo');
		const read = (reference: string) => parseMultiDiffDocument(JSON.stringify({ items: [{ modified: '../a.ts', goToFile: reference }] }), documentUri, root);
		assert.strictEqual(read('../b.ts').items[0].modified?.path, '/repo/a.ts');
		for (const reference of ['../../a.ts', 'vscode-remote://host/repo/../a.ts', 'vscode-remote://other/repo/a.ts', 'file:///repo/a.ts', 'command:example']) {
			assert.throws(() => read(reference), /Restricted Mode/);
		}
	});

	test('rejects repeated comparisons and excessive item counts', () => {
		assert.throws(() => parse('{"items":[{"modified":"a"},{"modified":"./a"}]}'), /repeats a comparison/);
		assert.throws(() => parse(JSON.stringify({ items: Array.from({ length: 501 }, (_, i) => ({ modified: String(i) })) })), /at most 500/);
	});

	test('rejects invalid documents', () => {
		assert.deepStrictEqual([
			parseError('{ "items": [ }'),
			parseError('[]'),
			parseError('{ "contentType": "other", "items": [] }'),
			parseError('{ "version": 2, "items": [] }'),
			parseError('{ "title": 1, "items": [] }'),
			parseError('{}'),
			parseError('{ "items": [1] }'),
			parseError('{ "items": [{ "goToFile": "a.ts" }] }'),
			parseError('{ "items": [{ "modified": "" }] }'),
		], [
			'The multi diff document is not valid JSON: Value expected at offset 13.',
			'The multi diff document must be a JSON object.',
			'The multi diff document has the content type \'other\', expected \'vscode.multiDiff\'.',
			'The multi diff document has the unsupported version \'2\'.',
			'The \'title\' of the multi diff document must be a string.',
			'The multi diff document must have an \'items\' array.',
			'Item 0 of the multi diff document must be an object.',
			'Item 0 of the multi diff document needs an \'original\' or a \'modified\' resource.',
			'The \'modified\' of item 0 of the multi diff document must be a non-empty string.',
		]);
	});

	test('recognizes documents by their file name, case-insensitively', () => {
		assert.deepStrictEqual(
			['file:///a/Review.multiDiff.json', 'file:///a/review.MULTIDIFF.JSON', 'file:///a/review.json', 'file:///a/.multiDiff.json']
				.map(uri => [isMultiDiffDocument(URI.parse(uri)), getMultiDiffDocumentName(URI.parse(uri))]),
			[[true, 'Review'], [true, 'review'], [false, 'review.json'], [true, '.multiDiff.json']],
		);
	});
});
