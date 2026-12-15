/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyMarkdownAction } from '../../common/actionPlatformMarkdownEdit.js';

suite('ActionPlatform markdown edit', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('bold wraps the selection and toggles it off', () => {
		const on = applyMarkdownAction('bold', 'a word b', 2, 6);

		assert.deepStrictEqual(on, { text: 'a **word** b', selectionStart: 4, selectionEnd: 8 });
		assert.deepStrictEqual(applyMarkdownAction('bold', on.text, on.selectionStart, on.selectionEnd), { text: 'a word b', selectionStart: 2, selectionEnd: 6 });
	});

	test('an empty selection inserts a selected placeholder', () => {
		assert.deepStrictEqual(applyMarkdownAction('code', 'x ', 2, 2), { text: 'x `code`', selectionStart: 3, selectionEnd: 7 });
	});

	test('link selects the url of a selected label', () => {
		const edit = applyMarkdownAction('link', 'see docs', 4, 8);

		assert.strictEqual(edit.text, 'see [docs](https://)');
		assert.strictEqual(edit.text.slice(edit.selectionStart, edit.selectionEnd), 'https://');
	});

	test('code block surrounds the selection on its own lines', () => {
		const edit = applyMarkdownAction('codeBlock', 'run ls now', 4, 6);

		assert.strictEqual(edit.text, 'run \n```\nls\n```\n now');
		assert.strictEqual(edit.text.slice(edit.selectionStart, edit.selectionEnd), 'ls');
	});

	test('lists prefix every selected line and toggle off', () => {
		const bullets = applyMarkdownAction('bulletList', 'one\ntwo\nthree', 0, 7);

		assert.strictEqual(bullets.text, '- one\n- two\nthree');
		assert.strictEqual(applyMarkdownAction('bulletList', bullets.text, bullets.selectionStart, bullets.selectionEnd).text, 'one\ntwo\nthree');
		assert.strictEqual(applyMarkdownAction('numberedList', 'one\ntwo', 0, 7).text, '1. one\n2. two');
		assert.strictEqual(applyMarkdownAction('taskList', 'one', 1, 1).text, '- [ ] one');
		assert.strictEqual(applyMarkdownAction('quote', 'a\nb', 2, 2).text, 'a\n> b');
		assert.strictEqual(applyMarkdownAction('heading', 'title', 0, 0).text, '### title');
	});

	test('a list action replaces another list prefix', () => {
		assert.strictEqual(applyMarkdownAction('numberedList', '- one\n- two', 0, 11).text, '1. one\n2. two');
	});
});
