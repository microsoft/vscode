/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { escapeHtmlTags, formatCommitMessage } from '../hover';

suite('git hover', () => {
	test('escapeHtmlTags escapes HTML tags outside of code and autolinks', () => {
		const messages = [
			'Fix the <div> wrapper',
			'Add <b>bold</b> support',
			'Generic Foo<T> type',
			'Use `Promise<void>` and [#1](https://github.com/o/r/issues/1)',
			'See <https://example.com> and <a@b.com>, a < b',
			'Body\r\n```\nArray<T>\n```\n    at Object.<anonymous> (x.js)',
			'~~~\n~~~example\nFoo<T>\n~~~\n<b>',
			'Fix \\<div> \\\\<b> \\\\\\<i>'
		];

		assert.deepStrictEqual(messages.map(escapeHtmlTags), [
			'Fix the &lt;div> wrapper',
			'Add &lt;b>bold&lt;/b> support',
			'Generic Foo&lt;T> type',
			'Use `Promise<void>` and [#1](https://github.com/o/r/issues/1)',
			'See <https://example.com> and <a@b.com>, a < b',
			'Body\n```\nArray<T>\n```\n    at Object.<anonymous> (x.js)',
			'~~~\n~~~example\nFoo<T>\n~~~\n&lt;b>',
			'Fix \\<div> \\\\&lt;b> \\\\\\<i>'
		]);
	});

	test('formatCommitMessage keeps hard-wrapped body lines in the same paragraph', () => {
		const message = 'Subject\n\nThe request queue retried failed requests immediately and without limit,\nso a single unreachable endpoint could keep a worker busy indefinitely.\n\nFixes [#42](https://example.com/42)';

		assert.strictEqual(formatCommitMessage(message), 'Subject\n\nThe request queue retried failed requests immediately and without limit,  \nso a single unreachable endpoint could keep a worker busy indefinitely.\n\nFixes [#42](https://example.com/42)');
	});

	test('formatCommitMessage keeps wrapped bullets in a tight list', () => {
		const messages = [
			'Subject\n\n- First line\n  continued\n  and again\n- Second `item`\n  continued',
			'- First line\n    continued\n    and again',
			'1. First line\n    continued <b>\n    and again'
		];

		assert.deepStrictEqual(messages.map(formatCommitMessage), [
			'Subject\n\n- First line  \n  continued  \n  and again  \n- Second `item`  \n  continued',
			'- First line  \n    continued  \n    and again',
			'1. First line  \n    continued &lt;b>  \n    and again'
		]);
	});

	test('formatCommitMessage measures code indentation relative to the enclosing list item', () => {
		const messages = [
			'- Item\n    continued\n\n      first<T>\n      second<T>\n\nBody\n\n    code<T>',
			'- Parent\n  - Child\n      continued\n\n  Parent\n    and again',
			'- Item\n\n    ```\n    first<T>\n    second<T>\n    ```'
		];

		assert.deepStrictEqual(messages.map(formatCommitMessage), [
			'- Item  \n    continued\n\n      first<T>\n      second<T>\n\nBody\n\n    code<T>',
			'- Parent  \n  - Child  \n      continued\n\n  Parent  \n    and again',
			'- Item\n\n    ```\n    first<T>\n    second<T>\n    ```'
		]);
	});

	test('formatCommitMessage preserves blank lines between paragraphs', () => {
		const messages = [
			'Subject',
			'Subject\n\nFirst line\nsecond line\n\n\nLast <b> ![img](x)\n',
			'\r\nSubject\r\n  \r\nBody\r\n'
		];

		assert.deepStrictEqual(messages.map(formatCommitMessage), [
			'Subject',
			'Subject\n\nFirst line  \nsecond line\n\n&nbsp;\n\nLast &lt;b> &#33;&#91;img](x)',
			'Subject\n\nBody'
		]);
	});

	test('formatCommitMessage preserves line breaks inside code blocks', () => {
		const messages = [
			'Subject\n\n```\na\n\nb\n```',
			'Subject\n    first\n    second\nBody',
			'Subject\n\n    first\n\n    second\n    \nBody'
		];

		assert.deepStrictEqual(messages.map(formatCommitMessage), [
			'Subject\n\n```\na\n\nb\n```',
			'Subject\n\n    first\n    second\nBody',
			'Subject\n\n    first\n\n    second\n\nBody'
		]);
	});
});
