/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { suite, test } from 'node:test';
import assert from 'node:assert/strict';
import { ClientCapabilities, getLanguageModes, Range, TextDocument } from '../modes/languageModes.js';
import { getNodeFileFS } from '../node/nodeFs.js';

async function getCSSDiagnostics(value: string) {
	const document = TextDocument.create('test://test/test.html', 'html', 0, value);
	const languageModes = getLanguageModes({ css: true }, { settings: {}, folders: [] }, ClientCapabilities.LATEST, getNodeFileFS());
	try {
		const diagnostics = await languageModes.getMode('css')!.doValidation!(document);
		return diagnostics.map(({ code, range }) => ({ code, range }));
	} finally {
		languageModes.dispose();
	}
}

suite('HTML CSS Validation', () => {
	test('reports a missing brace at the end of the CSS before trailing HTML', async () => {
		const diagnostics = await getCSSDiagnostics('<style>\n  p {\n    text-align: right;\n  </style>\n<p>words</p>');
		assert.deepStrictEqual(diagnostics, [
			{ code: 'css-rcurlyexpected', range: Range.create(2, 22, 2, 22) }
		]);
	});

	test('keeps diagnostics in their own style elements', async () => {
		const diagnostics = await getCSSDiagnostics('<style>p { color: red;</style>\n<p>words</p>\n<style>b { coloor: blue; }</style>');
		assert.deepStrictEqual(diagnostics, [
			{ code: 'css-rcurlyexpected', range: Range.create(0, 22, 0, 22) },
			{ code: 'unknownProperties', range: Range.create(2, 11, 2, 17) }
		]);
	});

	test('accepts separate style elements and a style attribute', async () => {
		const diagnostics = await getCSSDiagnostics('<style>p { color: red; }</style><p style="color: blue"></p><style>b { color: green; }</style>');
		assert.deepStrictEqual(diagnostics, []);
	});

	test('keeps diagnostics within style attribute values', async () => {
		const diagnostics = await getCSSDiagnostics('<p style="color:"></p>');
		assert.deepStrictEqual(diagnostics, [
			{ code: 'css-propertyvalueexpected', range: Range.create(0, 16, 0, 16) }
		]);
	});

	test('reports a missing brace in an unclosed style element', async () => {
		const diagnostics = await getCSSDiagnostics('<style>p { color: red;\n  ');
		assert.deepStrictEqual(diagnostics, [
			{ code: 'css-rcurlyexpected', range: Range.create(1, 2, 1, 2) }
		]);
	});
});
