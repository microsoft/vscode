/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canRunLaneAction, inspectStage, LaneAction, laneStageState, matchesLiveFilter, missionCounters, parseDiffStat, retryInfo, taskStageState } from '../../common/actionPlatformMissionControl.js';
import { deriveTaskState, draftLane, ITask, ITaskApp, LANE_STAGES, LaneStage, LaneStatus, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

function lane(appId: string, stage: LaneStage, status: LaneStatus, extra: Partial<ITaskApp> = {}): ITaskApp {
	return { ...draftLane({ appId, appName: appId }, 'claude'), stage, status, ...extra };
}

function task(apps: ITaskApp[]): ITask {
	const base: ITask = { id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 'T', description: 'd', organizationId: 'o', projectId: 'p', apps, state: TaskState.Draft, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false };

	return { ...base, state: deriveTaskState(base) };
}

suite('ActionPlatform mission control', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('lanes, counters and retry text from a recorded sequence', () => {
		const api = lane('api', LaneStage.Tests, 'running', {
			attempt: 1,
			worktreePath: '/r/.worktrees/a',
			usage: { inputTokens: 100, outputTokens: 50 },
			stages: [
				{ stage: LaneStage.Issue, status: 'done', startedAt: 1, finishedAt: 2 },
				{ stage: LaneStage.Worktree, status: 'done', startedAt: 2, finishedAt: 3 },
				{ stage: LaneStage.Agent, status: 'done', startedAt: 3, finishedAt: 4, input: 'brief', output: 'ok' },
				{ stage: LaneStage.Tests, status: 'running', startedAt: 4 },
			],
		});
		const web = lane('web', LaneStage.Review, 'done', { worktreePath: '/w/.worktrees/a', pullRequest: { number: 7, url: 'u', draft: true } });
		const value = task([api, web]);

		assert.deepStrictEqual({
			api: LANE_STAGES.map(stage => laneStageState(api, stage).state),
			task: LANE_STAGES.map(stage => taskStageState(value, stage).state),
			counters: missionCounters([value]),
			retry: [retryInfo(api, 2), retryInfo(web, 2)],
		}, {
			api: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending'],
			task: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending'],
			counters: { running: 1, waiting: 0, review: 1, blocked: 0, failed: 0, worktrees: 2, inputTokens: 100, outputTokens: 50, cost: 0 },
			retry: [{ attempt: 1, max: 2 }, undefined],
		});
	});

	test('inspector input and output per stage', () => {
		const value = lane('api', LaneStage.Ci, 'running', {
			briefing: 'B',
			pullRequest: { number: 3, url: 'https://x/pr/3', draft: true },
			stages: [
				{ stage: LaneStage.Tests, status: 'failed', startedAt: 1, finishedAt: 2, input: 'npm test', output: 'boom', error: { kind: 'tests', message: 'red' } },
				{ stage: LaneStage.Push, status: 'done', startedAt: 3, finishedAt: 4 },
			],
		});

		assert.deepStrictEqual([LaneStage.Agent, LaneStage.Tests, LaneStage.Push].map(stage => inspectStage(value, stage)), [
			{ stage: LaneStage.Agent, status: undefined, input: 'B', output: undefined, error: undefined, startedAt: undefined, finishedAt: undefined },
			{ stage: LaneStage.Tests, status: 'failed', input: 'npm test', output: 'boom', error: 'tests: red', startedAt: 1, finishedAt: 2 },
			{ stage: LaneStage.Push, status: 'done', input: undefined, output: 'https://x/pr/3', error: undefined, startedAt: 3, finishedAt: 4 },
		]);
	});

	test('button availability per lane state and scope', () => {
		const actions = [LaneAction.Retry, LaneAction.Stop, LaneAction.Pause, LaneAction.SendInstruction, LaneAction.Merge, LaneAction.RequestChanges, LaneAction.Permission];
		const running = lane('a', LaneStage.Agent, 'running', { pendingPermission: { id: '1', tool: 'Bash', reason: 'r' } });
		const review = lane('a', LaneStage.Review, 'done', { pullRequest: { number: 1, url: 'u', draft: true } });
		const context = { agentRunning: true, paused: false, canWrite: true, readOnly: false };
		const row = (value: ITaskApp, ctx: typeof context) => actions.filter(action => canRunLaneAction(action, value, ctx));

		assert.deepStrictEqual([
			row(running, context),
			row(review, { ...context, agentRunning: false }),
			row(review, { ...context, agentRunning: false, canWrite: false }),
			row(lane('a', LaneStage.Tests, 'blocked'), { ...context, agentRunning: false }),
			row(running, { ...context, readOnly: true }),
		], [
			[LaneAction.Stop, LaneAction.Pause, LaneAction.SendInstruction, LaneAction.Permission],
			[LaneAction.Merge, LaneAction.RequestChanges],
			[LaneAction.RequestChanges],
			[LaneAction.Retry],
			[],
		]);
	});

	test('live filters and diff stat parsing', () => {
		assert.deepStrictEqual([
			matchesLiveFilter('messages', 'message', 'x'),
			matchesLiveFilter('tools', 'fileEdit', 'a.ts'),
			matchesLiveFilter('tests', 'command', 'npm test'),
			matchesLiveFilter('commands', 'message', 'x'),
		], [true, true, true, false]);
		assert.deepStrictEqual(parseDiffStat(' src/a.ts | 4 +++-\n src/{old => new}/b.ts | 2 --\n img.png | Bin 0 -> 10 bytes\n 3 files changed'), [
			{ path: 'src/a.ts', added: 3, removed: 1 },
			{ path: 'src/new/b.ts', added: 0, removed: 2 },
		]);
	});
});
