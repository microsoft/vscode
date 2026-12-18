/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { getAppearanceColorKind, getAppearanceIconKind, getNumberedDefaultName, getRandomAppearance, isSingleEmoji, normalizeHexColor, toSingleEmoji } from '../../common/appearanceCustomization/appearanceValue.js';

suite('Appearance values', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('recognizes one emoji, including compound graphemes, but not ordinary or adjacent characters', () => {
		const valid = ['🚀', '🇨🇦', '👩🏽‍💻', '👨‍👩‍👧‍👦', '1️⃣', '☀'];
		const invalid = ['', '1', 'e\u0301', 'A🚀', '🚀🚀', '🇨', '🚀\n'];
		assert.deepStrictEqual([...valid.filter(text => !isSingleEmoji(text)), ...invalid.filter(isSingleEmoji)], []);
	});

	test('reads one typed emoji leniently and returns its fully-qualified form', () => {
		const typed = [' 🚀 ', '❤', '❤\uFE0F', '🚀\uFE0F', '❤\u200D🔥', '1\u20E3', '☝🏽', '\n🇨🇦\t', '', ' ', '\uFE0F', '1', '#', 'rocket', '🚀🚀', 'A🚀'];
		assert.deepStrictEqual(typed.map(toSingleEmoji), ['🚀', '❤\uFE0F', '❤\uFE0F', '🚀', '❤\uFE0F\u200D🔥', '1\uFE0F\u20E3', '☝🏽', '🇨🇦', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});

	test('classifies stored icon ids rather than CSS classes or inline markdown', () => {
		assert.deepStrictEqual([undefined, 'rocket', 'git-pull-request', '🚀', '$(rocket)', 'future-icon', 'constructor'].map(getAppearanceIconKind),
			['default', 'codicon', 'codicon', 'emoji', 'other', 'other', 'other']);
	});

	test('recognizes ANSI theme ids and normalizes only complete opaque hex colors', () => {
		assert.deepStrictEqual([undefined, 'terminal.ansiRed', 'terminal.ansiBrightBlue', '#aB45Ef', 'terminal.ansiFuture', 'editor.foreground'].map(getAppearanceColorKind),
			['default', 'ansi', 'ansi', 'hex', 'other', 'other']);
		assert.deepStrictEqual(['#aB45Ef', '#abc', 'abcdef', '#abcdef00', '#abcdef\n'].map(normalizeHexColor),
			['#ab45ef', undefined, undefined, undefined, undefined]);
	});

	test('the random appearance picks an icon and a color from curated pools', () => {
		assert.deepStrictEqual({
			first: getRandomAppearance(undefined, () => 0),
			last: getRandomAppearance(undefined, () => 0.9999),
		}, {
			first: { icon: 'rocket', color: 'terminal.ansiBrightRed' },
			last: { icon: 'book', color: 'terminal.ansiCyan' },
		});
	});

	test('successive suggestions change the icon and the color family even with identical rolls', () => {
		const first = getRandomAppearance(undefined, () => 0);
		assert.deepStrictEqual({
			next: getRandomAppearance(first, () => 0),
			redAfterRed: Array.from({ length: 12 }, (_, index) => getRandomAppearance(first, () => (index + 0.5) / 12).color).some(color => /ansi(Bright)?Red$/.test(color)),
		}, {
			next: { icon: 'beaker', color: 'terminal.ansiBrightYellow' },
			redAfterRed: false,
		});
	});

	test('the twelve theme hues, and no neutral, are reachable as random appearances', () => {
		const colors = new Set(Array.from({ length: 12 }, (_, index) => getRandomAppearance(undefined, () => (index + 0.5) / 12).color));
		assert.deepStrictEqual({ size: colors.size, neutrals: ['terminal.ansiBlack', 'terminal.ansiBrightBlack', 'terminal.ansiWhite', 'terminal.ansiBrightWhite'].filter(color => colors.has(color)) }, { size: 12, neutrals: [] });
	});

	test('numbers a default name with the first two-digit number not in use, ignoring case and surrounding whitespace', () => {
		assert.strictEqual(getNumberedDefaultName([' new group 01 ', 'New Group 02', 'New Group 04'], number => `New Group ${number}`), 'New Group 03');
	});
});
