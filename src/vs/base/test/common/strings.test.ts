/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import * as strings from '../../common/strings.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

function assertGraphemes(str: string, expected: string[]): void {
	const forward: string[] = [];
	for (let offset = 0; offset < str.length;) {
		const length = strings.nextCharLength(str, offset);
		forward.push(str.substring(offset, offset + length));
		offset += length;
	}
	const backward: string[] = [];
	for (let offset = str.length; offset > 0;) {
		const length = strings.prevCharLength(str, offset);
		backward.unshift(str.substring(offset - length, offset));
		offset -= length;
	}
	assert.deepStrictEqual(forward, expected);
	assert.deepStrictEqual(backward, expected);
}

suite('Strings', () => {
	test('equalsIgnoreCase', () => {
		assert(strings.equalsIgnoreCase('', ''));
		assert(!strings.equalsIgnoreCase('', '1'));
		assert(!strings.equalsIgnoreCase('1', ''));

		assert(strings.equalsIgnoreCase('a', 'a'));
		assert(strings.equalsIgnoreCase('abc', 'Abc'));
		assert(strings.equalsIgnoreCase('abc', 'ABC'));
		assert(strings.equalsIgnoreCase('Höhenmeter', 'HÖhenmeter'));
		assert(strings.equalsIgnoreCase('ÖL', 'Öl'));
	});

	test('equals', () => {
		assert(!strings.equals(undefined, 'abc'));
		assert(!strings.equals('abc', undefined));
		assert(strings.equals(undefined, undefined));
		assert(strings.equals('', ''));
		assert(strings.equals('a', 'a'));
		assert(!strings.equals('abc', 'Abc'));
		assert(strings.equals('abc', 'ABC', true));
		assert(!strings.equals('Höhenmeter', 'HÖhenmeter'));
		assert(!strings.equals('ÖL', 'Öl'));
		assert(strings.equals('ÖL', 'Öl', true));
	});

	test('startsWithIgnoreCase', () => {
		assert(strings.startsWithIgnoreCase('', ''));
		assert(!strings.startsWithIgnoreCase('', '1'));
		assert(strings.startsWithIgnoreCase('1', ''));

		assert(strings.startsWithIgnoreCase('a', 'a'));
		assert(strings.startsWithIgnoreCase('abc', 'Abc'));
		assert(strings.startsWithIgnoreCase('abc', 'ABC'));
		assert(strings.startsWithIgnoreCase('Höhenmeter', 'HÖhenmeter'));
		assert(strings.startsWithIgnoreCase('ÖL', 'Öl'));

		assert(strings.startsWithIgnoreCase('alles klar', 'a'));
		assert(strings.startsWithIgnoreCase('alles klar', 'A'));
		assert(strings.startsWithIgnoreCase('alles klar', 'alles k'));
		assert(strings.startsWithIgnoreCase('alles klar', 'alles K'));
		assert(strings.startsWithIgnoreCase('alles klar', 'ALLES K'));
		assert(strings.startsWithIgnoreCase('alles klar', 'alles klar'));
		assert(strings.startsWithIgnoreCase('alles klar', 'ALLES KLAR'));

		assert(!strings.startsWithIgnoreCase('alles klar', ' ALLES K'));
		assert(!strings.startsWithIgnoreCase('alles klar', 'ALLES K '));
		assert(!strings.startsWithIgnoreCase('alles klar', 'öALLES K '));
		assert(!strings.startsWithIgnoreCase('alles klar', ' '));
		assert(!strings.startsWithIgnoreCase('alles klar', 'ö'));
	});

	test('endsWithIgnoreCase', () => {
		assert(strings.endsWithIgnoreCase('', ''));
		assert(!strings.endsWithIgnoreCase('', '1'));
		assert(strings.endsWithIgnoreCase('1', ''));

		assert(!strings.endsWithIgnoreCase('abcd', 'abcde'));

		assert(strings.endsWithIgnoreCase('a', 'a'));
		assert(strings.endsWithIgnoreCase('abc', 'Abc'));
		assert(strings.endsWithIgnoreCase('abc', 'ABC'));
		assert(strings.endsWithIgnoreCase('Höhenmeter', 'HÖhenmeter'));
		assert(strings.endsWithIgnoreCase('ÖL', 'Öl'));

		assert(strings.endsWithIgnoreCase('alles klar', 'r'));
		assert(strings.endsWithIgnoreCase('alles klar', 'R'));
		assert(strings.endsWithIgnoreCase('alles klar', 's klar'));
		assert(strings.endsWithIgnoreCase('alles klar', 'S klar'));
		assert(strings.endsWithIgnoreCase('alles klar', 'S KLAR'));
		assert(strings.endsWithIgnoreCase('alles klar', 'alles klar'));
		assert(strings.endsWithIgnoreCase('alles klar', 'ALLES KLAR'));

		assert(!strings.endsWithIgnoreCase('alles klar', 'S KLAR '));
		assert(!strings.endsWithIgnoreCase('alles klar', ' S KLAR'));
		assert(!strings.endsWithIgnoreCase('alles klar', 'S KLARö'));
		assert(!strings.endsWithIgnoreCase('alles klar', ' '));
		assert(!strings.endsWithIgnoreCase('alles klar', 'ö'));
	});

	test('compareIgnoreCase', () => {

		function assertCompareIgnoreCase(a: string, b: string, recurse = true): void {
			let actual = strings.compareIgnoreCase(a, b);
			actual = actual > 0 ? 1 : actual < 0 ? -1 : actual;

			let expected = strings.compare(a.toLowerCase(), b.toLowerCase());
			expected = expected > 0 ? 1 : expected < 0 ? -1 : expected;
			assert.strictEqual(actual, expected, `${a} <> ${b}`);

			if (recurse) {
				assertCompareIgnoreCase(b, a, false);
			}
		}

		assertCompareIgnoreCase('', '');
		assertCompareIgnoreCase('abc', 'ABC');
		assertCompareIgnoreCase('abc', 'ABc');
		assertCompareIgnoreCase('abc', 'ABcd');
		assertCompareIgnoreCase('abc', 'abcd');
		assertCompareIgnoreCase('foo', 'föo');
		assertCompareIgnoreCase('Code', 'code');
		assertCompareIgnoreCase('Code', 'cöde');

		assertCompareIgnoreCase('B', 'a');
		assertCompareIgnoreCase('a', 'B');
		assertCompareIgnoreCase('b', 'a');
		assertCompareIgnoreCase('a', 'b');

		assertCompareIgnoreCase('aa', 'ab');
		assertCompareIgnoreCase('aa', 'aB');
		assertCompareIgnoreCase('aa', 'aA');
		assertCompareIgnoreCase('a', 'aa');
		assertCompareIgnoreCase('ab', 'aA');
		assertCompareIgnoreCase('O', '/');
	});

	test('compareIgnoreCase (substring)', () => {

		function assertCompareIgnoreCase(a: string, b: string, aStart: number, aEnd: number, bStart: number, bEnd: number, recurse = true): void {
			let actual = strings.compareSubstringIgnoreCase(a, b, aStart, aEnd, bStart, bEnd);
			actual = actual > 0 ? 1 : actual < 0 ? -1 : actual;

			let expected = strings.compare(a.substring(aStart, aEnd).toLowerCase(), b.substring(bStart, bEnd).toLowerCase());
			expected = expected > 0 ? 1 : expected < 0 ? -1 : expected;
			assert.strictEqual(actual, expected, `${a} <> ${b}`);

			if (recurse) {
				assertCompareIgnoreCase(b, a, bStart, bEnd, aStart, aEnd, false);
			}
		}

		assertCompareIgnoreCase('', '', 0, 0, 0, 0);
		assertCompareIgnoreCase('abc', 'ABC', 0, 1, 0, 1);
		assertCompareIgnoreCase('abc', 'Aabc', 0, 3, 1, 4);
		assertCompareIgnoreCase('abcABc', 'ABcd', 3, 6, 0, 4);
		assertCompareIgnoreCase('fluentui', 'fluentu\u0130', 0, 8, 0, 8);
	});

	test('format', () => {
		assert.strictEqual(strings.format('Foo Bar'), 'Foo Bar');
		assert.strictEqual(strings.format('Foo {0} Bar'), 'Foo {0} Bar');
		assert.strictEqual(strings.format('Foo {0} Bar', 'yes'), 'Foo yes Bar');
		assert.strictEqual(strings.format('Foo {0} Bar {0}', 'yes'), 'Foo yes Bar yes');
		assert.strictEqual(strings.format('Foo {0} Bar {1}{2}', 'yes'), 'Foo yes Bar {1}{2}');
		assert.strictEqual(strings.format('Foo {0} Bar {1}{2}', 'yes', undefined), 'Foo yes Bar undefined{2}');
		assert.strictEqual(strings.format('Foo {0} Bar {1}{2}', 'yes', 5, false), 'Foo yes Bar 5false');
		assert.strictEqual(strings.format('Foo {0} Bar. {1}', '(foo)', '.test'), 'Foo (foo) Bar. .test');
	});

	test('format2', () => {
		assert.strictEqual(strings.format2('Foo Bar', {}), 'Foo Bar');
		assert.strictEqual(strings.format2('Foo {oops} Bar', {}), 'Foo {oops} Bar');
		assert.strictEqual(strings.format2('Foo {foo} Bar', { foo: 'bar' }), 'Foo bar Bar');
		assert.strictEqual(strings.format2('Foo {foo} Bar {foo}', { foo: 'bar' }), 'Foo bar Bar bar');
		assert.strictEqual(strings.format2('Foo {foo} Bar {bar}{boo}', { foo: 'bar' }), 'Foo bar Bar {bar}{boo}');
		assert.strictEqual(strings.format2('Foo {foo} Bar {bar}{boo}', { foo: 'bar', bar: 'undefined' }), 'Foo bar Bar undefined{boo}');
		assert.strictEqual(strings.format2('Foo {foo} Bar {bar}{boo}', { foo: 'bar', bar: '5', boo: false }), 'Foo bar Bar 5false');
		assert.strictEqual(strings.format2('Foo {foo} Bar. {bar}', { foo: '(foo)', bar: '.test' }), 'Foo (foo) Bar. .test');
	});

	test('lcut', () => {
		assert.strictEqual(strings.lcut('foo bar', 0), '');
		assert.strictEqual(strings.lcut('foo bar', 1), 'bar');
		assert.strictEqual(strings.lcut('foo bar', 3), 'bar');
		assert.strictEqual(strings.lcut('foo bar', 4), 'bar'); // Leading whitespace trimmed
		assert.strictEqual(strings.lcut('foo bar', 5), 'foo bar');
		assert.strictEqual(strings.lcut('test string 0.1.2.3', 3), '2.3');

		assert.strictEqual(strings.lcut('foo bar', 0, '…'), '…');
		assert.strictEqual(strings.lcut('foo bar', 1, '…'), '…bar');
		assert.strictEqual(strings.lcut('foo bar', 3, '…'), '…bar');
		assert.strictEqual(strings.lcut('foo bar', 4, '…'), '…bar'); // Leading whitespace trimmed
		assert.strictEqual(strings.lcut('foo bar', 5, '…'), 'foo bar');
		assert.strictEqual(strings.lcut('test string 0.1.2.3', 3, '…'), '…2.3');

		assert.strictEqual(strings.lcut('', 10), '');
		assert.strictEqual(strings.lcut('a', 10), 'a');
		assert.strictEqual(strings.lcut(' a', 10), 'a');
		assert.strictEqual(strings.lcut('            a', 10), 'a');
		assert.strictEqual(strings.lcut(' bbbb       a', 10), 'bbbb       a');
		assert.strictEqual(strings.lcut('............a', 10), '............a');

		assert.strictEqual(strings.lcut('', 10, '…'), '');
		assert.strictEqual(strings.lcut('a', 10, '…'), 'a');
		assert.strictEqual(strings.lcut(' a', 10, '…'), 'a');
		assert.strictEqual(strings.lcut('            a', 10, '…'), 'a');
		assert.strictEqual(strings.lcut(' bbbb       a', 10, '…'), 'bbbb       a');
		assert.strictEqual(strings.lcut('............a', 10, '…'), '............a');
	});

	test('rcut', () => {
		assert.strictEqual(strings.rcut('foo bar', 0), '');
		assert.strictEqual(strings.rcut('foo bar', 1), '');
		assert.strictEqual(strings.rcut('foo bar', 3), 'foo');
		assert.strictEqual(strings.rcut('foo bar', 4), 'foo'); // Trailing whitespace trimmed
		assert.strictEqual(strings.rcut('foo bar', 5), 'foo');
		assert.strictEqual(strings.rcut('foo bar', 7), 'foo bar');
		assert.strictEqual(strings.rcut('foo bar', 10), 'foo bar');
		assert.strictEqual(strings.rcut('test string 0.1.2.3', 6), 'test');

		assert.strictEqual(strings.rcut('foo bar', 0, '…'), '…');
		assert.strictEqual(strings.rcut('foo bar', 1, '…'), '…');
		assert.strictEqual(strings.rcut('foo bar', 3, '…'), 'foo…');
		assert.strictEqual(strings.rcut('foo bar', 4, '…'), 'foo…'); // Trailing whitespace trimmed
		assert.strictEqual(strings.rcut('foo bar', 5, '…'), 'foo…');
		assert.strictEqual(strings.rcut('foo bar', 7, '…'), 'foo bar');
		assert.strictEqual(strings.rcut('foo bar', 10, '…'), 'foo bar');
		assert.strictEqual(strings.rcut('test string 0.1.2.3', 6, '…'), 'test…');

		assert.strictEqual(strings.rcut('', 10), '');
		assert.strictEqual(strings.rcut('a', 10), 'a');
		assert.strictEqual(strings.rcut('a ', 10), 'a');
		assert.strictEqual(strings.rcut('a            ', 10), 'a');
		assert.strictEqual(strings.rcut('a       bbbb ', 10), 'a       bbbb');
		assert.strictEqual(strings.rcut('a............', 10), 'a............');

		assert.strictEqual(strings.rcut('', 10, '…'), '');
		assert.strictEqual(strings.rcut('a', 10, '…'), 'a');
		assert.strictEqual(strings.rcut('a ', 10, '…'), 'a');
		assert.strictEqual(strings.rcut('a            ', 10, '…'), 'a');
		assert.strictEqual(strings.rcut('a       bbbb ', 10, '…'), 'a       bbbb');
		assert.strictEqual(strings.rcut('a............', 10, '…'), 'a............');
	});

	test('escape', () => {
		assert.strictEqual(strings.escape(''), '');
		assert.strictEqual(strings.escape('foo'), 'foo');
		assert.strictEqual(strings.escape('foo bar'), 'foo bar');
		assert.strictEqual(strings.escape('<foo bar>'), '&lt;foo bar&gt;');
		assert.strictEqual(strings.escape('<foo>Hello</foo>'), '&lt;foo&gt;Hello&lt;/foo&gt;');
	});

	test('escapeControlAndFormatCharacters', () => {
		assert.deepStrictEqual([
			'C:\\Users\\me\\My Project',
			'/work/api\n\nWorking directory: /work/web',
			'root-\u202ea-toor\u200b\t\u2028end\u{e0001}',
		].map(strings.escapeControlAndFormatCharacters), [
			'C:\\Users\\me\\My Project',
			'/work/api\\u{a}\\u{a}Working directory: /work/web',
			'root-\\u{202e}a-toor\\u{200b}\\u{9}\\u{2028}end\\u{e0001}',
		]);
	});

	test('ltrim', () => {
		assert.strictEqual(strings.ltrim('foo', 'f'), 'oo');
		assert.strictEqual(strings.ltrim('foo', 'o'), 'foo');
		assert.strictEqual(strings.ltrim('http://www.test.de', 'http://'), 'www.test.de');
		assert.strictEqual(strings.ltrim('/foo/', '/'), 'foo/');
		assert.strictEqual(strings.ltrim('//foo/', '/'), 'foo/');
		assert.strictEqual(strings.ltrim('/', ''), '/');
		assert.strictEqual(strings.ltrim('/', '/'), '');
		assert.strictEqual(strings.ltrim('///', '/'), '');
		assert.strictEqual(strings.ltrim('', ''), '');
		assert.strictEqual(strings.ltrim('', '/'), '');
		// Multi-character needle with consecutive repetitions
		assert.strictEqual(strings.ltrim('---hello', '---'), 'hello');
		assert.strictEqual(strings.ltrim('------hello', '---'), 'hello');
		assert.strictEqual(strings.ltrim('---------hello', '---'), 'hello');
		assert.strictEqual(strings.ltrim('hello---', '---'), 'hello---');
	});

	test('rtrim', () => {
		assert.strictEqual(strings.rtrim('foo', 'o'), 'f');
		assert.strictEqual(strings.rtrim('foo', 'f'), 'foo');
		assert.strictEqual(strings.rtrim('http://www.test.de', '.de'), 'http://www.test');
		assert.strictEqual(strings.rtrim('/foo/', '/'), '/foo');
		assert.strictEqual(strings.rtrim('/foo//', '/'), '/foo');
		assert.strictEqual(strings.rtrim('/', ''), '/');
		assert.strictEqual(strings.rtrim('/', '/'), '');
		assert.strictEqual(strings.rtrim('///', '/'), '');
		assert.strictEqual(strings.rtrim('', ''), '');
		assert.strictEqual(strings.rtrim('', '/'), '');
		// Multi-character needle with consecutive repetitions (bug fix)
		assert.strictEqual(strings.rtrim('hello---', '---'), 'hello');
		assert.strictEqual(strings.rtrim('hello------', '---'), 'hello');
		assert.strictEqual(strings.rtrim('hello---------', '---'), 'hello');
		assert.strictEqual(strings.rtrim('---hello', '---'), '---hello');
		assert.strictEqual(strings.rtrim('hello world' + '---'.repeat(10), '---'), 'hello world');
		assert.strictEqual(strings.rtrim('path/to/file///', '//'), 'path/to/file/');
	});

	test('trim', () => {
		assert.strictEqual(strings.trim(' foo '), 'foo');
		assert.strictEqual(strings.trim('  foo'), 'foo');
		assert.strictEqual(strings.trim('bar  '), 'bar');
		assert.strictEqual(strings.trim('   '), '');
		assert.strictEqual(strings.trim('foo bar', 'bar'), 'foo ');
	});

	test('trimWhitespace', () => {
		assert.strictEqual(' foo '.trim(), 'foo');
		assert.strictEqual('	 foo	'.trim(), 'foo');
		assert.strictEqual('  foo'.trim(), 'foo');
		assert.strictEqual('bar  '.trim(), 'bar');
		assert.strictEqual('   '.trim(), '');
		assert.strictEqual(' 	  '.trim(), '');
	});

	test('lastNonWhitespaceIndex', () => {
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc  \t \t '), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc'), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc\t'), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc '), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc  \t \t '), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc  \t \t abc \t \t '), 11);
		assert.strictEqual(strings.lastNonWhitespaceIndex('abc  \t \t abc \t \t ', 8), 2);
		assert.strictEqual(strings.lastNonWhitespaceIndex('  \t \t '), -1);
	});

	test('containsRTL', () => {
		assert.strictEqual(strings.containsRTL('a'), false);
		assert.strictEqual(strings.containsRTL(''), false);
		assert.strictEqual(strings.containsRTL(strings.UTF8_BOM_CHARACTER + 'a'), false);
		assert.strictEqual(strings.containsRTL('hello world!'), false);
		assert.strictEqual(strings.containsRTL('a📚📚b'), false);
		assert.strictEqual(strings.containsRTL('هناك حقيقة مثبتة منذ زمن طويل'), true);
		assert.strictEqual(strings.containsRTL('זוהי עובדה מבוססת שדעתו'), true);
	});

	test('issue #115221: isEmojiImprecise misses ⭐', () => {
		const codePoint = strings.getNextCodePoint('⭐', '⭐'.length, 0);
		assert.strictEqual(strings.isEmojiImprecise(codePoint), true);
	});

	test('isFullWidthCharacter', () => {
		// Fullwidth ASCII (FF01-FF5E)
		assert.strictEqual(strings.isFullWidthCharacter('Ａ'.charCodeAt(0)), true, 'Ａ U+FF21 fullwidth A');
		assert.strictEqual(strings.isFullWidthCharacter('？'.charCodeAt(0)), true, '？ U+FF1F fullwidth question mark');
		assert.strictEqual(strings.isFullWidthCharacter('＃'.charCodeAt(0)), true, '＃ U+FF03 fullwidth number sign');
		assert.strictEqual(strings.isFullWidthCharacter('＝'.charCodeAt(0)), true, '＝ U+FF1D fullwidth equals sign');

		// Hiragana (3040-309F)
		assert.strictEqual(strings.isFullWidthCharacter('あ'.charCodeAt(0)), true, 'あ U+3042 hiragana');

		// Fullwidth symbols (FFE0-FFE6)
		assert.strictEqual(strings.isFullWidthCharacter('￥'.charCodeAt(0)), true, '￥ U+FFE5 fullwidth yen sign');

		// Regular ASCII should not be full width
		assert.strictEqual(strings.isFullWidthCharacter('A'.charCodeAt(0)), false, 'A regular ASCII');
		assert.strictEqual(strings.isFullWidthCharacter('?'.charCodeAt(0)), false, '? regular ASCII');
	});

	test('isBasicASCII', () => {
		function assertIsBasicASCII(str: string, expected: boolean): void {
			assert.strictEqual(strings.isBasicASCII(str), expected, str + ` (${str.charCodeAt(0)})`);
		}
		assertIsBasicASCII('abcdefghijklmnopqrstuvwxyz', true);
		assertIsBasicASCII('ABCDEFGHIJKLMNOPQRSTUVWXYZ', true);
		assertIsBasicASCII('1234567890', true);
		assertIsBasicASCII('`~!@#$%^&*()-_=+[{]}\\|;:\'",<.>/?', true);
		assertIsBasicASCII(' ', true);
		assertIsBasicASCII('\t', true);
		assertIsBasicASCII('\n', true);
		assertIsBasicASCII('\r', true);

		let ALL = '\r\t\n';
		for (let i = 32; i < 127; i++) {
			ALL += String.fromCharCode(i);
		}
		assertIsBasicASCII(ALL, true);

		assertIsBasicASCII(String.fromCharCode(31), false);
		assertIsBasicASCII(String.fromCharCode(127), false);
		assertIsBasicASCII('ü', false);
		assertIsBasicASCII('a📚📚b', false);
	});

	test('createRegExp', () => {
		// Empty
		assert.throws(() => strings.createRegExp('', false));

		// Escapes appropriately
		assert.strictEqual(strings.createRegExp('abc', false).source, 'abc');
		assert.strictEqual(strings.createRegExp('([^ ,.]*)', false).source, '\\(\\[\\^ ,\\.\\]\\*\\)');
		assert.strictEqual(strings.createRegExp('([^ ,.]*)', true).source, '([^ ,.]*)');

		// Whole word
		assert.strictEqual(strings.createRegExp('abc', false, { wholeWord: true }).source, '\\babc\\b');
		assert.strictEqual(strings.createRegExp('abc', true, { wholeWord: true }).source, '\\babc\\b');
		assert.strictEqual(strings.createRegExp(' abc', true, { wholeWord: true }).source, ' abc\\b');
		assert.strictEqual(strings.createRegExp('abc ', true, { wholeWord: true }).source, '\\babc ');
		assert.strictEqual(strings.createRegExp(' abc ', true, { wholeWord: true }).source, ' abc ');

		const regExpWithoutFlags = strings.createRegExp('abc', true);
		assert(!regExpWithoutFlags.global);
		assert(regExpWithoutFlags.ignoreCase);
		assert(!regExpWithoutFlags.multiline);

		const regExpWithFlags = strings.createRegExp('abc', true, { global: true, matchCase: true, multiline: true });
		assert(regExpWithFlags.global);
		assert(!regExpWithFlags.ignoreCase);
		assert(regExpWithFlags.multiline);
	});

	test('getLeadingWhitespace', () => {
		assert.strictEqual(strings.getLeadingWhitespace('  foo'), '  ');
		assert.strictEqual(strings.getLeadingWhitespace('  foo', 2), '');
		assert.strictEqual(strings.getLeadingWhitespace('  foo', 1, 1), '');
		assert.strictEqual(strings.getLeadingWhitespace('  foo', 0, 1), ' ');
		assert.strictEqual(strings.getLeadingWhitespace('  '), '  ');
		assert.strictEqual(strings.getLeadingWhitespace('  ', 1), ' ');
		assert.strictEqual(strings.getLeadingWhitespace('  ', 0, 1), ' ');
		assert.strictEqual(strings.getLeadingWhitespace('\t\tfunction foo(){', 0, 1), '\t');
		assert.strictEqual(strings.getLeadingWhitespace('\t\tfunction foo(){', 0, 2), '\t\t');
	});

	test('fuzzyContains', () => {
		assert.ok(!strings.fuzzyContains((undefined)!, null!));
		assert.ok(strings.fuzzyContains('hello world', 'h'));
		assert.ok(!strings.fuzzyContains('hello world', 'q'));
		assert.ok(strings.fuzzyContains('hello world', 'hw'));
		assert.ok(strings.fuzzyContains('hello world', 'horl'));
		assert.ok(strings.fuzzyContains('hello world', 'd'));
		assert.ok(!strings.fuzzyContains('hello world', 'wh'));
		assert.ok(!strings.fuzzyContains('d', 'dd'));
		assert.ok(strings.fuzzyContains('hello world', 'H'));
		assert.ok(strings.fuzzyContains('Explorer', 'E'));
		assert.ok(strings.fuzzyContains('hello world', 'HW'));
		// toLowerCase() can lengthen the query (İ -> i̇); every lowered code unit must still be matched
		assert.ok(strings.fuzzyContains('\u0130ab', '\u0130b'));
		assert.ok(!strings.fuzzyContains('\u0130ab', '\u0130x'));
	});

	test('startsWithUTF8BOM', () => {
		assert(strings.startsWithUTF8BOM(strings.UTF8_BOM_CHARACTER));
		assert(strings.startsWithUTF8BOM(strings.UTF8_BOM_CHARACTER + 'a'));
		assert(strings.startsWithUTF8BOM(strings.UTF8_BOM_CHARACTER + 'aaaaaaaaaa'));
		assert(!strings.startsWithUTF8BOM(' ' + strings.UTF8_BOM_CHARACTER));
		assert(!strings.startsWithUTF8BOM('foo'));
		assert(!strings.startsWithUTF8BOM(''));
	});

	test('stripUTF8BOM', () => {
		assert.strictEqual(strings.stripUTF8BOM(strings.UTF8_BOM_CHARACTER), '');
		assert.strictEqual(strings.stripUTF8BOM(strings.UTF8_BOM_CHARACTER + 'foobar'), 'foobar');
		assert.strictEqual(strings.stripUTF8BOM('foobar' + strings.UTF8_BOM_CHARACTER), 'foobar' + strings.UTF8_BOM_CHARACTER);
		assert.strictEqual(strings.stripUTF8BOM('abc'), 'abc');
		assert.strictEqual(strings.stripUTF8BOM(''), '');
	});

	test('containsUppercaseCharacter', () => {
		[
			[null, false],
			['', false],
			['foo', false],
			['föö', false],
			['ناك', false],
			['מבוססת', false],
			['😀', false],
			['(#@()*&%()@*#&09827340982374}{:">?></\'\\~`', false],

			['Foo', true],
			['FOO', true],
			['FöÖ', true],
			['FöÖ', true],
			['\\Foo', true],
		].forEach(([str, result]) => {
			assert.strictEqual(strings.containsUppercaseCharacter(<string>str), result, `Wrong result for ${str}`);
		});
	});

	test('containsUppercaseCharacter (ignoreEscapedChars)', () => {
		[
			['\\Woo', false],
			['f\\S\\S', false],
			['foo', false],

			['Foo', true],
		].forEach(([str, result]) => {
			assert.strictEqual(strings.containsUppercaseCharacter(<string>str, true), result, `Wrong result for ${str}`);
		});
	});

	test('uppercaseFirstLetter', () => {
		[
			['', ''],
			['foo', 'Foo'],
			['f', 'F'],
			['123', '123'],
			['.a', '.a'],
		].forEach(([inStr, result]) => {
			assert.strictEqual(strings.uppercaseFirstLetter(inStr), result, `Wrong result for ${inStr}`);
		});
	});

	test('getNLines', () => {
		assert.strictEqual(strings.getNLines('', 5), '');
		assert.strictEqual(strings.getNLines('foo', 5), 'foo');
		assert.strictEqual(strings.getNLines('foo\nbar', 5), 'foo\nbar');
		assert.strictEqual(strings.getNLines('foo\nbar', 2), 'foo\nbar');

		assert.strictEqual(strings.getNLines('foo\nbar', 1), 'foo');
		assert.strictEqual(strings.getNLines('foo\nbar'), 'foo');
		assert.strictEqual(strings.getNLines('foo\nbar\nsomething', 2), 'foo\nbar');
		assert.strictEqual(strings.getNLines('foo', 0), '');
	});

	test('getGraphemeBreakType', () => {
		assert.strictEqual(strings.getGraphemeBreakType(0xBC1), strings.GraphemeBreakType.SpacingMark);
	});

	test('nextCharLength and prevCharLength keep Indic conjuncts together (GB9c)', () => {
		// Devanagari
		assertGraphemes('क्षत्रिय', ['क्ष', 'त्रि', 'य']);
		assertGraphemes('स्त्री', ['स्त्री']);
		assertGraphemes('नमस्ते', ['न', 'म', 'स्ते']);
		// Bengali, Gujarati, Oriya, Telugu, Malayalam
		assertGraphemes('ক্ষ', ['ক্ষ']);
		assertGraphemes('ક્ષ', ['ક્ષ']);
		assertGraphemes('କ୍ଷ', ['କ୍ଷ']);
		assertGraphemes('క్ష', ['క్ష']);
		assertGraphemes('ക്ഷ', ['ക്ഷ']);
		// Khmer COENG, Myanmar VIRAMA, and the spacing-mark linkers of Balinese and Javanese
		assertGraphemes('\u1780\u17D2\u1780', ['\u1780\u17D2\u1780']);
		assertGraphemes('\u1000\u1039\u1000', ['\u1000\u1039\u1000']);
		assertGraphemes('\u1B13\u1B44\u1B13', ['\u1B13\u1B44\u1B13']);
		assertGraphemes('\uA98F\uA9C0\uA98F', ['\uA98F\uA9C0\uA98F']);
		// Chakma, outside the BMP
		assertGraphemes('\u{11107}\u{11133}\u{11107}', ['\u{11107}\u{11133}\u{11107}']);
		// Consonants at the start of the first range, in a single-code-point range, and at the end of a range
		assertGraphemes('\u0915\u094D\u0915', ['\u0915\u094D\u0915']);
		assertGraphemes('\u0995\u09CD\u09B2', ['\u0995\u09CD\u09B2']);
		assertGraphemes('\uABC0\uAAF6\uABDA', ['\uABC0\uAAF6\uABDA']);
		// U+0914 is just before the first consonant range, so the cluster ends
		assertGraphemes('\u0915\u094D\u0914', ['\u0915\u094D', '\u0914']);
		// Tamil has no conjunct linker, so its virama still ends the cluster
		assertGraphemes('\u0B95\u0BCD\u0BB7', ['\u0B95\u0BCD', '\u0BB7']);
		// A virama that is not followed by a consonant still ends the cluster
		assertGraphemes('\u0915\u094D a', ['\u0915\u094D', ' ', 'a']);

		assert.strictEqual(strings.charCount('नमस्ते'), 3);
	});

	test('nextCharLength and prevCharLength match the GB9c lines of GraphemeBreakTest.txt', () => {
		// The lines of https://www.unicode.org/Public/17.0.0/ucd/auxiliary/GraphemeBreakTest.txt that use rule 9.3 (GB9c)
		const unicodeTestLines = [
			'÷ 0915 × 094D × 0924 ÷',
			'÷ 0915 × 094D × 094D × 0924 ÷',
			'÷ 0915 × 094D × 200D × 0924 ÷',
			'÷ 0915 × 093C × 200D × 094D × 0924 ÷',
			'÷ 0915 × 093C × 094D × 200D × 0924 ÷',
			'÷ 0915 × 094D × 0924 × 094D × 092F ÷',
			'÷ 0AB8 × 0AFB × 0ACD × 0AB8 × 0AFB ÷',
			'÷ 1019 × 1039 × 1018 ÷ 102C × 1037 ÷',
			'÷ 1004 × 103A × 1039 × 1011 × 1039 × 1011 ÷',
			'÷ 1B12 × 1B01 ÷ 1B32 × 1B44 × 1B2F ÷ 1B32 × 1B44 × 1B22 × 1B44 × 1B2C ÷ 1B32 × 1B44 × 1B22 × 1B38 ÷',
			'÷ 179F × 17D2 × 178F × 17D2 × 179A × 17B8 ÷',
			'÷ 1B26 ÷ 1B17 × 1B44 × 1B13 ÷',
			'÷ 1B27 ÷ 1B13 × 1B44 × 1B0B ÷ 1B0B × 1B04 ÷',
			'÷ 1795 × 17D2 × 17AF ÷ 1798 ÷',
			'÷ 17A0 × 17D2 × 17AB ÷ 1791 × 17D0 ÷ 1799 ÷',
		];
		// Without state, a ZWJ between the linker and the consonant still ends the cluster
		const notImplemented = new Set([
			'÷ 0915 × 094D × 200D × 0924 ÷',
			'÷ 0915 × 093C × 094D × 200D × 0924 ÷',
		]);
		for (const line of unicodeTestLines) {
			if (notImplemented.has(line)) {
				continue;
			}
			const expected = line.split('÷').map(cluster => cluster.trim()).filter(cluster => cluster.length > 0)
				.map(cluster => cluster.split(' × ').map(hex => String.fromCodePoint(parseInt(hex, 16))).join(''));
			assertGraphemes(expected.join(''), expected);
		}
	});

	test('truncate', () => {
		assert.strictEqual('hello world', strings.truncate('hello world', 100));
		assert.strictEqual('hello…', strings.truncate('hello world', 5));
		assert.strictEqual('…', strings.truncate('😀'.repeat(10), 1));
		assert.strictEqual('😀…', strings.truncate('😀'.repeat(10), 2));
		assert.strictEqual('😀…', strings.truncate('😀'.repeat(10), 3));
		assert.strictEqual('a…', strings.truncate('a😀b', 2));
	});

	test('truncateMiddle', () => {
		assert.strictEqual('hello world', strings.truncateMiddle('hello world', 100));
		assert.strictEqual('he…ld', strings.truncateMiddle('hello world', 5));
		assert.strictEqual('a…de', strings.truncateMiddle('a😀bcde', 5));
		assert.strictEqual('ab…f', strings.truncateMiddle('abcde😀f', 5));
	});

	test('truncateLongLines', () => {
		const long = 'x'.repeat(20);
		assert.deepStrictEqual([
			strings.truncateLongLines('short', 10),
			strings.truncateLongLines(long, 10),
			strings.truncateLongLines(`ab\n${long}\ncd`, 10),
			strings.truncateLongLines(`${long}\n${long}`, 10),
			strings.truncateLongLines('aaaaa\nbbbbb\nccccc', 10),
			strings.truncateLongLines(`${'x'.repeat(10)}\r\n${'y'.repeat(10)}`, 10),
			strings.truncateLongLines(`${long}\r\ncd`, 10),
			strings.truncateLongLines('ab😀cd\nef', 3),
			strings.truncateLongLines(long, 5, '...'),
		], [
			'short',
			'xxxxxxxxxx\u2026',
			'ab\nxxxxxxxxxx\u2026\ncd',
			'xxxxxxxxxx\u2026\nxxxxxxxxxx\u2026',
			'aaaaa\nbbbbb\nccccc',
			'xxxxxxxxxx\r\nyyyyyyyyyy',
			'xxxxxxxxxx\u2026\r\ncd',
			'ab\u2026\nef',
			'xxxxx...',
		]);
	});

	test('replaceAsync', async () => {
		let i = 0;
		assert.strictEqual(await strings.replaceAsync('abcabcabcabc', /b(.)/g, async (match, after) => {
			assert.strictEqual(match, 'bc');
			assert.strictEqual(after, 'c');
			return `${i++}${after}`;
		}), 'a0ca1ca2ca3c');
	});

	suite('removeAnsiEscapeCodes', () => {
		function testSequence(sequence: string) {
			assert.strictEqual(strings.removeAnsiEscapeCodes(`hello${sequence}world`), 'helloworld', `expect to remove ${JSON.stringify(sequence)}`);
			assert.deepStrictEqual(
				[...strings.forAnsiStringParts(`hello${sequence}world`)],
				[{ isCode: false, str: 'hello' }, { isCode: true, str: sequence }, { isCode: false, str: 'world' }],
				`expect to forAnsiStringParts ${JSON.stringify(sequence)}`
			);
		}

		test('CSI sequences', () => {
			const CSI = '\x1b[';
			const sequences = [
				// Base cases from https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_
				`${CSI}42@`,
				`${CSI}42 @`,
				`${CSI}42A`,
				`${CSI}42 A`,
				`${CSI}42B`,
				`${CSI}42C`,
				`${CSI}42D`,
				`${CSI}42E`,
				`${CSI}42F`,
				`${CSI}42G`,
				`${CSI}42;42H`,
				`${CSI}42I`,
				`${CSI}42J`,
				`${CSI}?42J`,
				`${CSI}42K`,
				`${CSI}?42K`,
				`${CSI}42L`,
				`${CSI}42M`,
				`${CSI}42P`,
				`${CSI}#P`,
				`${CSI}3#P`,
				`${CSI}#Q`,
				`${CSI}3#Q`,
				`${CSI}#R`,
				`${CSI}42S`,
				`${CSI}?1;2;3S`,
				`${CSI}42T`,
				`${CSI}42;42;42;42;42T`,
				`${CSI}>3T`,
				`${CSI}42X`,
				`${CSI}42Z`,
				`${CSI}42^`,
				`${CSI}42\``,
				`${CSI}42a`,
				`${CSI}42b`,
				`${CSI}42c`,
				`${CSI}=42c`,
				`${CSI}>42c`,
				`${CSI}42d`,
				`${CSI}42e`,
				`${CSI}42;42f`,
				`${CSI}42g`,
				`${CSI}3h`,
				`${CSI}?3h`,
				`${CSI}42i`,
				`${CSI}?42i`,
				`${CSI}3l`,
				`${CSI}?3l`,
				`${CSI}3m`,
				`${CSI}>0;0m`,
				`${CSI}>0m`,
				`${CSI}?0m`,
				`${CSI}42n`,
				`${CSI}>42n`,
				`${CSI}?42n`,
				`${CSI}>42p`,
				`${CSI}!p`,
				`${CSI}0;0"p`,
				`${CSI}42$p`,
				`${CSI}?42$p`,
				`${CSI}#p`,
				`${CSI}3#p`,
				`${CSI}>42q`,
				`${CSI}42q`,
				`${CSI}42 q`,
				`${CSI}42"q`,
				`${CSI}#q`,
				`${CSI}42;42r`,
				`${CSI}?3r`,
				`${CSI}0;0;0;0;3$r`,
				`${CSI}s`,
				`${CSI}0;0s`,
				`${CSI}>42s`,
				`${CSI}?3s`,
				`${CSI}42;42;42t`,
				`${CSI}>3t`,
				`${CSI}42 t`,
				`${CSI}0;0;0;0;3$t`,
				`${CSI}u`,
				`${CSI}42 u`,
				`${CSI}0;0;0;0;0;0;0;0$v`,
				`${CSI}42$w`,
				`${CSI}0;0;0;0'w`,
				`${CSI}42x`,
				`${CSI}42*x`,
				`${CSI}0;0;0;0;0$x`,
				`${CSI}42#y`,
				`${CSI}0;0;0;0;0;0*y`,
				`${CSI}42;0'z`,
				`${CSI}0;1;2;4$z`,
				`${CSI}3'{`,
				`${CSI}#{`,
				`${CSI}3#{`,
				`${CSI}0;0;0;0\${`,
				`${CSI}0;0;0;0#|`,
				`${CSI}42$|`,
				`${CSI}42'|`,
				`${CSI}42*|`,
				`${CSI}#}`,
				`${CSI}42'}`,
				`${CSI}42$}`,
				`${CSI}42'~`,
				`${CSI}42$~`,

				// Common SGR cases:
				`${CSI}1;31m`, // multiple attrs
				`${CSI}105m`, // bright background
				`${CSI}48:5:128m`, // 256 indexed color
				`${CSI}48;5;128m`, // 256 indexed color alt
				`${CSI}38:2:0:255:255:255m`, // truecolor
				`${CSI}38;2;255;255;255m`, // truecolor alt
			];

			for (const sequence of sequences) {
				testSequence(sequence);
			}
		});

		suite('OSC sequences', () => {
			function testOscSequence(prefix: string, suffix: string) {
				const sequenceContent = [
					`633;SetMark;`,
					`633;P;Cwd=/foo`,
					`7;file://local/Users/me/foo/bar`
				];

				const sequences = [];
				for (const content of sequenceContent) {
					sequences.push(`${prefix}${content}${suffix}`);
				}
				for (const sequence of sequences) {
					testSequence(sequence);
				}
			}
			test('ESC ] Ps ; Pt ESC \\', () => {
				testOscSequence('\x1b]', '\x1b\\');
			});
			test('ESC ] Ps ; Pt BEL', () => {
				testOscSequence('\x1b]', '\x07');
			});
			test('ESC ] Ps ; Pt ST', () => {
				testOscSequence('\x1b]', '\x9c');
			});
			test('OSC Ps ; Pt ESC \\', () => {
				testOscSequence('\x9d', '\x1b\\');
			});
			test('OSC Ps ; Pt BEL', () => {
				testOscSequence('\x9d', '\x07');
			});
			test('OSC Ps ; Pt ST', () => {
				testOscSequence('\x9d', '\x9c');
			});
		});

		test('ESC sequences', () => {
			const sequenceContent = [
				` F`,
				` G`,
				` L`,
				` M`,
				` N`,
				`#3`,
				`#4`,
				`#5`,
				`#6`,
				`#8`,
				`%@`,
				`%G`,
				`(C`,
				`)C`,
				`*C`,
				`+C`,
				`-C`,
				`.C`,
				`/C`
			];
			const sequences = [];
			for (const content of sequenceContent) {
				sequences.push(`\x1b${content}`);
			}
			for (const sequence of sequences) {
				testSequence(sequence);
			}
		});

		suite('regression tests', () => {
			test('#209937', () => {
				assert.strictEqual(
					strings.removeAnsiEscapeCodes(`localhost:\x1b[31m1234`),
					'localhost:1234'
				);
			});
		});
	});

	test('removeAnsiEscapeCodesFromPrompt', () => {
		assert.strictEqual(strings.removeAnsiEscapeCodesFromPrompt('\u001b[31m$ \u001b[0m'), '$ ');
		assert.strictEqual(strings.removeAnsiEscapeCodesFromPrompt('\n\\[\u001b[01;34m\\]\\w\\[\u001b[00m\\]\n\\[\u001b[1;32m\\]> \\[\u001b[0m\\]'), '\n\\w\n> ');
	});

	test('count', () => {
		assert.strictEqual(strings.count('hello world', 'o'), 2);
		assert.strictEqual(strings.count('hello world', 'l'), 3);
		assert.strictEqual(strings.count('hello world', 'z'), 0);
		assert.strictEqual(strings.count('hello world', 'hello'), 1);
		assert.strictEqual(strings.count('hello world', 'world'), 1);
		assert.strictEqual(strings.count('hello world', 'hello world'), 1);
		assert.strictEqual(strings.count('hello world', 'foo'), 0);
		assert.strictEqual(strings.count('hello world', ''), 0);
	});

	test('containsAmbiguousCharacter', () => {
		assert.strictEqual(strings.AmbiguousCharacters.getInstance(new Set()).containsAmbiguousCharacter('abcd'), false);
		assert.strictEqual(strings.AmbiguousCharacters.getInstance(new Set()).containsAmbiguousCharacter('üå'), false);
		assert.strictEqual(strings.AmbiguousCharacters.getInstance(new Set()).containsAmbiguousCharacter('(*&^)'), false);

		assert.strictEqual(strings.AmbiguousCharacters.getInstance(new Set()).containsAmbiguousCharacter('ο'), true);
		assert.strictEqual(strings.AmbiguousCharacters.getInstance(new Set()).containsAmbiguousCharacter('abɡc'), true);
	});

	test('containsInvisibleCharacter', () => {
		assert.strictEqual(strings.InvisibleCharacters.containsInvisibleCharacter('abcd'), false);
		assert.strictEqual(strings.InvisibleCharacters.containsInvisibleCharacter(' '), true);
		assert.strictEqual(strings.InvisibleCharacters.containsInvisibleCharacter('a\u{e004e}b'), true);
		assert.strictEqual(strings.InvisibleCharacters.containsInvisibleCharacter('a\u{e015a}\u000bb'), true);
	});

	test('multibyteAwareBtoa', () => {
		assert.ok(strings.multibyteAwareBtoa('hello world').length > 0);
		assert.ok(strings.multibyteAwareBtoa('平仮名').length > 0);
		assert.ok(strings.multibyteAwareBtoa(new Array(100000).fill('vs').join('')).length > 0); // https://github.com/microsoft/vscode/issues/112013
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});

test('htmlAttributeEncodeValue', () => {
	assert.strictEqual(strings.htmlAttributeEncodeValue(''), '');
	assert.strictEqual(strings.htmlAttributeEncodeValue('abc'), 'abc');
	assert.strictEqual(strings.htmlAttributeEncodeValue('<script>alert("Hello")</script>'), '&lt;script&gt;alert(&quot;Hello&quot;)&lt;/script&gt;');
	assert.strictEqual(strings.htmlAttributeEncodeValue('Hello & World'), 'Hello &amp; World');
	assert.strictEqual(strings.htmlAttributeEncodeValue('"Hello"'), '&quot;Hello&quot;');
	assert.strictEqual(strings.htmlAttributeEncodeValue('\'Hello\''), '&apos;Hello&apos;');
	assert.strictEqual(strings.htmlAttributeEncodeValue('<>&\'"'), '&lt;&gt;&amp;&apos;&quot;');
});
