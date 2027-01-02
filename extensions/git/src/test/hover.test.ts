/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { escapeHtmlTags, formatCommitMessage, getCoAuthorAvatars, getHistoryItemHover, removeCoAuthorTrailers } from '../hover';

suite('git hover', () => {
	suite('history item co-author avatars', () => {
		const commits = [
			{ hash: 'a', authorName: 'Alice', authorEmail: 'alice@example.com' },
			{ hash: 'b', authorName: 'Robert', authorEmail: 'bob@example.com' }
		];
		const coAuthors = [{ name: 'Bob', email: 'bob@example.com' }, { name: 'Robert', email: 'other@example.com' }];

		test('reuses the avatar for an exact email, not a matching name', () => {
			const avatars = new Map([['a', 'https://example.com/alice'], ['b', 'https://example.com/bob']]);
			const hover = getHistoryItemHover(avatars.get('a'), 'Alice', 'alice@example.com', undefined, 'Update', undefined, undefined, coAuthors, getCoAuthorAvatars(commits, avatars));

			assert.deepStrictEqual(hover[0].value.split('\n\n').slice(0, 3), [
				'![Alice](https://example.com/alice|width=20,height=20) [**Alice**](mailto:alice@example.com)',
				'![Bob](https://example.com/bob|width=20,height=20) [**Bob**](mailto:bob@example.com) _(Co-author)_',
				'$(account) [**Robert**](mailto:other@example.com) _(Co-author)_'
			]);
		});

		test('escapes Markdown syntax in the co-author name, email and avatar URL', () => {
			const coAuthor = { name: 'Bob[dev]', email: 'bob+dev@example.com' };
			const avatars = new Map([[coAuthor.email, 'https://example.com/bob(1)']]);
			const hover = getHistoryItemHover(undefined, 'Alice', undefined, undefined, 'Update', undefined, undefined, [coAuthor], avatars);

			assert.strictEqual(hover[0].value.split('\n\n')[1], '![Bob\\[dev\\]](https://example.com/bob\\(1\\)|width=20,height=20) [**Bob\\[dev\\]**](mailto:bob\\+dev@example.com) _(Co-author)_');
		});

		test('keeps the account icon for unavailable or conflicting avatars', () => {
			const history = [...commits, { ...commits[1], hash: 'c' }, { ...commits[1], hash: 'd' }];
			const conflicting = new Map([['b', 'https://example.com/bob'], ['c', 'https://example.com/another'], ['d', 'https://example.com/bob']]);

			for (const avatars of [undefined, conflicting]) {
				const hover = getHistoryItemHover(undefined, 'Alice', undefined, undefined, 'Update', undefined, undefined, coAuthors, getCoAuthorAvatars(history, avatars));
				assert.strictEqual(hover[0].value.split('\n\n')[1], '$(account) [**Bob**](mailto:bob@example.com) _(Co-author)_');
			}
		});
	});

	test('removeCoAuthorTrailers only removes the trailers of the listed co-authors', () => {
		const jane = { name: 'Jane Doe', email: 'jane@example.com' };
		const message = 'Subject\r\n\r\nBody\r\n\r\nCo-authored-by: Jane Doe <jane@example.com>\r\nco-authored-by: Jane <JANE@example.com>\r\nCo-authored-by: Bob Smith\r\nSigned-off-by: Al <al@example.com>';

		assert.strictEqual(removeCoAuthorTrailers(message, [jane]), 'Subject\n\nBody\n\nCo-authored-by: Bob Smith\nSigned-off-by: Al <al@example.com>');
		assert.strictEqual(removeCoAuthorTrailers(message, []), message);
		assert.strictEqual(removeCoAuthorTrailers(message, undefined), message);
	});

	test('history item hover shows a co-author once', () => {
		const coAuthors = [{ name: 'Jane Doe', email: 'jane@example.com' }];
		const hover = getHistoryItemHover(undefined, 'Alice', undefined, undefined, 'Subject\n\nCo-authored-by: Jane Doe <jane@example.com>\n', undefined, undefined, coAuthors);

		assert.strictEqual(hover[0].value.match(/jane@example\.com/g)?.length, 1);
		assert.ok(hover[0].value.includes('Subject'));
	});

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
