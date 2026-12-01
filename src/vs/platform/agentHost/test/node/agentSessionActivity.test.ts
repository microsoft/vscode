/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { summarizeAgentSessionActivity } from '../../node/agentSessionActivity.js';

suite('summarizeAgentSessionActivity', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('counts recent sessions per provider and which were created outside VS Code', () => {
		const day = 24 * 60 * 60 * 1000;
		const now = 30 * day;
		const session = (provider: string, createdDaysAgo: number, modifiedDaysAgo: number, external = false, source: 'explicit' | 'restore' | 'discovery' = 'explicit') =>
			({ provider, startTime: now - createdDaysAgo * day, modifiedTime: now - modifiedDaysAgo * day, external, source });

		assert.deepStrictEqual(summarizeAgentSessionActivity([
			session('claude', 0.5, 0.1),
			session('claude', 20, 3, true, 'discovery'),
			session('claude', 10, 2, false, 'discovery'),
			session('claude', 20, 20, true, 'discovery'),
			session('codex', 6, 6),
			session('copilotcli', 40, 40),
		], now), [
			{ provider: 'claude', created7d: 1, active1d: 1, active7d: 3, external7d: 2 },
			{ provider: 'codex', created7d: 1, active1d: 0, active7d: 1, external7d: 0 },
		]);
	});

	test('does not count creation or activity before since', () => {
		const day = 24 * 60 * 60 * 1000;
		const now = 30 * day;
		const session = (createdDaysAgo: number, modifiedDaysAgo: number) =>
			({ provider: 'claude', startTime: now - createdDaysAgo * day, modifiedTime: now - modifiedDaysAgo * day, external: true, source: 'discovery' as const });

		assert.deepStrictEqual(summarizeAgentSessionActivity([
			session(5, 0.5),
			session(4, 3),
			session(1.5, 1.5),
		], now, now - 2 * day), [
			{ provider: 'claude', created7d: 1, active1d: 1, active7d: 2, external7d: 2 },
		]);
	});
});
