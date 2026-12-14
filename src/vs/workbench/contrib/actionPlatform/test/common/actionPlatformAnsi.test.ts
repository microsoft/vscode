/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseAnsi } from '../../common/actionPlatformAnsi.js';

suite('Action Platform ANSI', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('plain text is a single segment', () => {
		assert.deepStrictEqual(parseAnsi('hello'), [{ text: 'hello', classes: [] }]);
		assert.deepStrictEqual(parseAnsi(''), []);
	});

	test('foreground, bright and bold with reset', () => {
		assert.deepStrictEqual(parseAnsi('\u001b[31mred\u001b[0m plain \u001b[1;92mgo\u001b[39m bold\u001b[0m'), [
			{ text: 'red', classes: ['ap-ansi-red'] },
			{ text: ' plain ', classes: [] },
			{ text: 'go', classes: ['ap-ansi-bright-green', 'ap-ansi-bold'] },
			{ text: ' bold', classes: ['ap-ansi-bold'] },
		]);
	});

	test('empty parameters reset and equal styles merge', () => {
		assert.deepStrictEqual(parseAnsi('\u001b[34ma\u001b[34mb\u001b[mc'), [
			{ text: 'ab', classes: ['ap-ansi-blue'] },
			{ text: 'c', classes: [] },
		]);
	});

	test('unknown escape sequences are stripped', () => {
		assert.deepStrictEqual(parseAnsi('a\u001b[2Kb\u001b[1;1Hc\u001b]0;title\u0007d\u001b[38;5;196me\u001b[4mf\u001b'), [
			{ text: 'abcdef', classes: [] },
		]);
	});

	test('markup is kept as text', () => {
		assert.deepStrictEqual(parseAnsi('\u001b[33m<b>x</b>'), [{ text: '<b>x</b>', classes: ['ap-ansi-yellow'] }]);
	});
});
