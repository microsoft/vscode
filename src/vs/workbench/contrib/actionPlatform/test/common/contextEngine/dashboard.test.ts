/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { draftLane, ITask, TASK_SCHEMA_VERSION, TaskState } from '../../../common/actionPlatformTasks.js';
import { buildUsageDashboard, taskUsageRecords } from '../../../common/contextEngine/dashboard.js';

suite('ActionPlatform usage dashboard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('aggregates usage and estimated savings per task, provider and day', () => {
		const dashboard = buildUsageDashboard([
			{ taskId: 't1', provider: 'claude', day: '2026-12-13', usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheCreationTokens: 5, requests: 2, costEstimate: 0.1 }, originalOutputTokens: 400, optimizedOutputTokens: 100 },
			{ taskId: 't2', provider: 'codex', day: '2026-12-14', usage: { inputTokens: 200, outputTokens: 20, requests: 1 } },
			{ taskId: 't1', provider: 'codex', day: '2026-12-14', usage: { inputTokens: 1, outputTokens: 1 } },
		]);
		const claude = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 5, requests: 2, cost: 0.1, savedTokens: 300 };
		const codex = { inputTokens: 201, outputTokens: 21, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1, cost: 0, savedTokens: 0 };

		assert.deepStrictEqual(dashboard, {
			total: { key: 'total', inputTokens: 301, outputTokens: 31, cacheReadTokens: 50, cacheWriteTokens: 5, requests: 3, cost: 0.1, savedTokens: 300 },
			byTask: [
				{ key: 't1', inputTokens: 101, outputTokens: 11, cacheReadTokens: 50, cacheWriteTokens: 5, requests: 2, cost: 0.1, savedTokens: 300 },
				{ key: 't2', inputTokens: 200, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1, cost: 0, savedTokens: 0 },
			],
			byProvider: [{ key: 'claude', ...claude }, { key: 'codex', ...codex }],
			byDay: [{ key: '2026-12-13', ...claude }, { key: '2026-12-14', ...codex }],
		});
	});

	test('turns lane usage into records dated by the task update', () => {
		const used = { ...draftLane({ appId: 'api', appName: 'api' }, 'claude'), usage: { inputTokens: 3, outputTokens: 2 } };
		const idle = draftLane({ appId: 'web', appName: 'web' }, 'codex');
		const task: ITask = { id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 't', description: 'd', organizationId: 'o', projectId: 'p', apps: [used, idle], state: TaskState.Running, createdAt: 1, updatedAt: Date.UTC(2026, 11, 14, 10), createdBy: 'me', defaultsSnapshot: {}, archived: false };

		assert.deepStrictEqual(taskUsageRecords([task]), [{ taskId: 'T-1', provider: 'claude', day: '2026-12-14', usage: { inputTokens: 3, outputTokens: 2 } }]);
	});
});
