/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CompareResult, numberComparator } from '../../../../../base/common/arrays.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { join } from '../../browser/utils.js';

suite('merge editor utils', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('join yields the right elements after the last left element', () => {
		const compare = (left: number, right: number): CompareResult => numberComparator(left, right);

		assert.deepStrictEqual([...join([2, 5], [1, 3, 5, 8, 9], compare)], [
			{ rights: [1] },
			{ left: 2, rights: [] },
			{ rights: [3] },
			{ left: 5, rights: [5] },
			{ rights: [8, 9] }
		]);
	});
});
