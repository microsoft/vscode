/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseWorktreeList } from '../../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { EventRing, IActionPlatformEvent, isExpired, laneTransitions, orphanWorktrees, REDACTED, redactSecrets, shouldRotate } from '../../common/actionPlatformEvents.js';
import { draftLane, LaneStage } from '../../common/actionPlatformTasks.js';

function event(id: number, taskId: string, appId: string, kind: string, text: string, at = id): IActionPlatformEvent {
	return { id, at, taskId, appId, kind, text };
}

suite('ActionPlatform events', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('ring buffer keeps the newest events per lane in order', () => {
		const ring = new EventRing(2);

		ring.push(event(1, 'T-1', 'api', 'message', 'a'));
		ring.push(event(2, 'T-1', 'web', 'message', 'b'));
		ring.push(event(3, 'T-1', 'api', 'message', 'c'));
		ring.push(event(4, 'T-1', 'api', 'command', 'd'));

		assert.deepStrictEqual([ring.size, ring.query({}, 10).map(e => e.text), ring.query({}, 2).map(e => e.text)], [3, ['b', 'c', 'd'], ['c', 'd']]);
	});

	test('query filters by task, app, kind and text', () => {
		const ring = new EventRing(10);

		ring.push(event(1, 'T-1', 'api', 'message', 'Hello'));
		ring.push(event(2, 'T-2', 'api', 'command', 'npm test'));
		ring.push(event(3, 'T-2', 'web', 'message', 'other'));

		assert.deepStrictEqual([
			ring.query({ taskId: 'T-2' }, 10).map(e => e.id),
			ring.query({ appId: 'api' }, 10).map(e => e.id),
			ring.query({ kinds: ['command'] }, 10).map(e => e.id),
			ring.query({ text: 'hello' }, 10).map(e => e.id),
		], [[2, 3], [1, 2], [2], [1]]);
	});

	test('redacts fake secrets', () => {
		assert.deepStrictEqual(redactSecrets('ok\nAPI_TOKEN=abcd1234EFGH5678'), `ok\n${REDACTED}`);
	});

	test('rotation and pruning decisions', () => {
		const day = 24 * 60 * 60 * 1000;

		assert.deepStrictEqual([shouldRotate(5 * 1024 * 1024 - 1), shouldRotate(5 * 1024 * 1024), isExpired(0, 15 * day, 14), isExpired(0, 13 * day, 14)], [false, true, true, false]);
	});

	test('orphan worktrees from porcelain output', () => {
		const entries = parseWorktreeList('worktree /r/api\nHEAD a\nbranch refs/heads/develop\n\nworktree /r/api/.worktrees/12-x\nHEAD b\nbranch refs/heads/feature/12-x\n\nworktree /r/api/.worktrees/old\nHEAD c\nbranch refs/heads/feature/old\n');

		assert.deepStrictEqual(orphanWorktrees(entries, '/r/api/', ['/r/api/.worktrees/12-x']).map(entry => entry.path), ['/r/api/.worktrees/old']);
	});

	test('timeline transitions of a lane', () => {
		const base = { ...draftLane({ appId: 'api', appName: 'api' }, 'claude'), stage: LaneStage.Push, status: 'running' as const, branch: 'feature/x', worktreePath: '/w' };
		const next = { ...base, stage: LaneStage.PullRequest, pullRequest: { number: 7, url: 'u', draft: true }, attempt: 1 };

		assert.deepStrictEqual(laneTransitions(base, next).map(change => change.kind), ['push', 'pullRequest', 'retry']);
	});
});
