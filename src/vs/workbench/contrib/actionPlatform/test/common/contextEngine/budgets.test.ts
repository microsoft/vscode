/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { checkBudgets } from '../../../common/contextEngine/budgets.js';

suite('ActionPlatform budgets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the stricter of task and day budgets wins', () => {
		const task = { inputTokens: 800, outputTokens: 100, cacheReadTokens: 5000, costEstimate: 0.5 };
		const day = { inputTokens: 1000, outputTokens: 1000, costEstimate: 2 };

		assert.deepStrictEqual(checkBudgets(task, day, { tokens: 1000, warnRatio: 0.8 }, { cost: 2, warnRatio: 0.8 }), {
			task: { state: 'warn', tokens: 900, cost: 0.5, ratio: 0.9 },
			day: { state: 'stop', tokens: 2000, cost: 2, ratio: 1 },
			state: 'stop',
		});
	});
});
