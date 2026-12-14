/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { selectContext } from '../../../common/contextEngine/contextEngine.js';

suite('ActionPlatform context engine', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('ranks by overlap and recency and never exceeds the budget', () => {
		const day = 86400000;
		const now = 10 * day;
		const candidates = [
			{ id: 'b', text: 'deploy pipeline notes', updatedAt: now - 7 * day },
			{ id: 'c', text: 'login page styles', updatedAt: now - 14 * day },
			{ id: 'a', text: 'login token refresh bug', updatedAt: now },
		];

		assert.deepStrictEqual(selectContext('fix login refresh', candidates, 11, now), {
			selected: [{ id: 'a', score: 0.917, tokens: 6 }, { id: 'c', score: 0.396, tokens: 5 }],
			skipped: [{ id: 'b', score: 0.125, tokens: 6 }],
			tokens: 11,
		});
	});
});
