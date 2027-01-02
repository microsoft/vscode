/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Range } from '../../../common/core/range.js';
import { UnicodeHighlighterOptions, UnicodeTextModelHighlighter } from '../../../common/services/unicodeTextModelHighlighter.js';
import { createTextModel } from '../testTextModel.js';

suite('UnicodeTextModelHighlighter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function t(text: string, options: UnicodeHighlighterOptions): unknown {
		const m = createTextModel(text);
		const r = UnicodeTextModelHighlighter.computeUnicodeHighlights(m, options);
		m.dispose();

		return {
			...r,
			ranges: r.ranges.map(r => Range.lift(r).toString())
		};
	}

	test('computeUnicodeHighlights (#168068)', () => {
		assert.deepStrictEqual(
			t(`
	For å gi et eksempel
`, {
				allowedCodePoints: [],
				allowedLocales: [],
				ambiguousCharacters: true,
				invisibleCharacters: true,
				includeComments: false,
				includeStrings: false,
				nonBasicASCII: false
			}),
			{
				ambiguousCharacterCount: 0,
				hasMore: false,
				invisibleCharacterCount: 4,
				nonBasicAsciiCharacterCount: 0,
				ranges: [
					'[2,5 -> 2,6]',
					'[2,7 -> 2,8]',
					'[2,10 -> 2,11]',
					'[2,13 -> 2,14]'
				]
			}
		);
	});

	test('matches whole code points when highlighting non-basic ASCII (#269591)', () => {
		assert.deepStrictEqual(
			t(['𝑈', '𝑈a', '𝑈𝜃', '‘°', '𝑈😀😀', '\uD835a\uDC48'].join('\n'), {
				allowedCodePoints: [0x1D448, 0x1D703, 0x2018, 0x00B0],
				allowedLocales: [],
				ambiguousCharacters: true,
				invisibleCharacters: true,
				includeComments: true,
				includeStrings: true,
				nonBasicASCII: true
			}),
			{
				ambiguousCharacterCount: 0,
				hasMore: false,
				invisibleCharacterCount: 0,
				nonBasicAsciiCharacterCount: 4,
				ranges: ['[5,3 -> 5,5]', '[5,5 -> 5,7]', '[6,1 -> 6,2]', '[6,3 -> 6,4]']
			}
		);
	});

	test('matches supplementary ambiguous characters once in the candidate scan', () => {
		assert.deepStrictEqual(
			t('a𝑈𝐀b', {
				allowedCodePoints: [0x1D448],
				allowedLocales: [],
				ambiguousCharacters: true,
				invisibleCharacters: false,
				includeComments: true,
				includeStrings: true,
				nonBasicASCII: false
			}),
			{
				ambiguousCharacterCount: 1,
				hasMore: false,
				invisibleCharacterCount: 0,
				nonBasicAsciiCharacterCount: 0,
				ranges: ['[1,4 -> 1,6]']
			}
		);
	});

	suite('invisible supplementary characters on a long line (#355170)', () => {
		const options: UnicodeHighlighterOptions = {
			allowedCodePoints: [],
			allowedLocales: [],
			ambiguousCharacters: true,
			invisibleCharacters: true,
			includeComments: false,
			includeStrings: true,
			nonBasicASCII: false
		};

		function counts(text: string) {
			const m = createTextModel(text);
			const r = UnicodeTextModelHighlighter.computeUnicodeHighlights(m, options);
			m.dispose();
			return { ranges: r.ranges.length, hasMore: r.hasMore, invisible: r.invisibleCharacterCount };
		}

		test('highlights every character', () => {
			assert.deepStrictEqual(
				counts(`const s = "${'\u{E0151}'.repeat(600)}";`),
				{ ranges: 600, hasMore: false, invisible: 600 }
			);
		});

		test('highlights characters of mixed UTF-16 length', () => {
			assert.deepStrictEqual(
				counts(`const s = "${('\u{E0151}'.repeat(56) + '\uFE0A').repeat(12)}";`),
				{ ranges: 684, hasMore: false, invisible: 684 }
			);
		});

		test('reports when there are more characters than the limit', () => {
			assert.deepStrictEqual(
				counts(`const s = "${'\u{E0151}'.repeat(3000)}";`),
				{ ranges: 1000, hasMore: true, invisible: 1001 }
			);
		});
	});
});
