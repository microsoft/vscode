/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCssUrl, isInsideCssUrl } from '../dropOrPaste/resourceUrls';

test('quotes relative paths with parentheses, spaces and Unicode', () => {
	assert.strictEqual(formatCssUrl('../assets/image(one).png'), 'url("../assets/image(one).png")');
	const filename = '../assets/image with spaces ' + String.fromCodePoint(0x6587, 0x4ef6) + '.png';
	assert.strictEqual(formatCssUrl(filename), 'url("' + filename + '")');
});

test('escapes CSS string delimiters and line breaks', () => {
	assert.strictEqual(formatCssUrl("image\"'\\name.png"), 'url("image\\"\'\\\\name.png")');
	assert.strictEqual(formatCssUrl('a\nb\rc\fd'), 'url("a\\a b\\d c\\c d")');
});

test('does not rewrite an encoded URI', () => {
	assert.strictEqual(formatCssUrl('https://example.com/a%20b.png?size=1#icon'), 'url("https://example.com/a%20b.png?size=1#icon")');
});

test('prefers plain paths inside existing URL functions', () => {
	const line = 'a { background: URL("../image(one).png"); }';
	assert.strictEqual(isInsideCssUrl(line, line.indexOf('.png')), true);
	assert.strictEqual(isInsideCssUrl(line, line.indexOf(';')), false);
	const empty = 'a { background: url(); }';
	assert.strictEqual(isInsideCssUrl(empty, empty.indexOf(')')), true);
});

test('does not treat a closed unquoted URL as a comment', () => {
	const line = 'a { background: url(/images/*/icon.png); color: red; }';
	assert.strictEqual(isInsideCssUrl(line, line.indexOf('icon')), true);
	assert.strictEqual(isInsideCssUrl(line, line.indexOf('red')), false);
});
