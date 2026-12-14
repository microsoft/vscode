/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildUsageDashboard } from '../../../common/contextEngine/dashboard.js';

suite('ActionPlatform usage dashboard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('aggregates usage and estimated savings per task, provider and day', () => {
		const dashboard = buildUsageDashboard([
			{ taskId: 't1', provider: 'claude', day: '2026-12-13', usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, costEstimate: 0.1 }, originalOutputTokens: 400, optimizedOutputTokens: 100 },
			{ taskId: 't2', provider: 'codex', day: '2026-12-14', usage: { inputTokens: 200, outputTokens: 20 } },
			{ taskId: 't1', provider: 'codex', day: '2026-12-14', usage: { inputTokens: 1, outputTokens: 1 } },
		]);
		const claude = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cost: 0.1, savedTokens: 300 };
		const codex = { inputTokens: 201, outputTokens: 21, cacheReadTokens: 0, cost: 0, savedTokens: 0 };

		assert.deepStrictEqual(dashboard, {
			total: { key: 'total', inputTokens: 301, outputTokens: 31, cacheReadTokens: 50, cost: 0.1, savedTokens: 300 },
			byTask: [
				{ key: 't1', inputTokens: 101, outputTokens: 11, cacheReadTokens: 50, cost: 0.1, savedTokens: 300 },
				{ key: 't2', inputTokens: 200, outputTokens: 20, cacheReadTokens: 0, cost: 0, savedTokens: 0 },
			],
			byProvider: [{ key: 'claude', ...claude }, { key: 'codex', ...codex }],
			byDay: [{ key: '2026-12-13', ...claude }, { key: '2026-12-14', ...codex }],
		});
	});
});
