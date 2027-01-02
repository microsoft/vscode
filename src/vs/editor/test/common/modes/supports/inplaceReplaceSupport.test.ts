/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../common/core/range.js';
import { BasicInplaceReplace } from '../../../../common/languages/supports/inplaceReplaceSupport.js';

suite('BasicInplaceReplace', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function navigate(text: string, up: boolean): string | undefined {
		const range = new Range(1, 1, 1, text.length + 1);
		return BasicInplaceReplace.INSTANCE.navigateValueSet(range, text, range, null, up)?.value;
	}

	test('numbers', () => {
		assert.deepStrictEqual(
			[navigate('1', true), navigate('2', false), navigate('1.5', true), navigate('0', false)],
			['2', '1', '2.5', undefined]
		);
	});

	test('decimals whose scaled value is not exact in floating point', () => {
		// 1.15 * 100 === 114.99999999999999
		assert.deepStrictEqual(
			['1.15', '0.29', '4.35', '-1.12'].map(value => [value, navigate(value, true), navigate(value, false)]),
			[
				['1.15', '2.15', '0.15'],
				['0.29', '1.29', '-0.71'],
				['4.35', '5.35', '3.35'],
				['-1.12', '-0.12', '-2.12'],
			]
		);
	});

	test('value sets', () => {
		assert.deepStrictEqual(
			[navigate('true', true), navigate('public', false)],
			['false', 'private']
		);
	});
});
