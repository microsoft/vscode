/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aggregateStep, canRunLaneAction, classifyError, compactTokens, filterLanes, inspectStage, isNearBottom, LaneAction, laneError, laneRounds, laneStageState, laneStepState, matchesLiveFilter, missionCounters, parseDiffStat, redactSecrets, retryInfo, shortenPath, splitContextUpdates, taskStageState } from '../../common/actionPlatformMissionControl.js';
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
			api: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'],
			task: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'],
			counters: { running: 1, waiting: 0, review: 1, blocked: 0, failed: 0, worktrees: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 0, cost: 0 },
			retry: [{ attempt: 1, max: 2 }, undefined],
		});
	});

	test('going back to an earlier stage starts a new round and keeps the earlier steps', () => {
		const record = (stage: LaneStage, status: 'done' | 'failed', at: number) => ({ stage, status, startedAt: at, finishedAt: at + 1 });
		const value = lane('api', LaneStage.Tests, 'running', {
			stages: [
				record(LaneStage.Agent, 'done', 1),
				record(LaneStage.Tests, 'done', 3),
				record(LaneStage.Quality, 'done', 5),
				record(LaneStage.Commit, 'done', 7),
				record(LaneStage.Push, 'done', 9),
				record(LaneStage.PullRequest, 'done', 11),
				record(LaneStage.Ci, 'done', 13),
				record(LaneStage.AutoReview, 'done', 15),
				record(LaneStage.Review, 'done', 17),
				record(LaneStage.Agent, 'done', 19),
				{ stage: LaneStage.Tests, status: 'running', startedAt: 21 },
			],
		});
		const rounds = laneRounds(value);

		assert.deepStrictEqual({
			count: rounds.length,
			origin: [rounds[1].from, rounds[1].to],
			first: [LaneStage.Agent, LaneStage.Review, LaneStage.DeployProd].map(stage => laneStepState(rounds[0].lane, stage).state),
			second: [LaneStage.Agent, LaneStage.Tests, LaneStage.Quality].map(stage => laneStepState(rounds[1].lane, stage).state),
			single: laneRounds(lane('api', LaneStage.Tests, 'running')).length,
		}, {
			count: 2,
			origin: [{ stage: LaneStage.Review, failed: false }, LaneStage.Agent],
			first: ['done', 'done', 'skipped'],
			second: ['done', 'running', 'pending'],
			single: 1,
		});
	});

	test('inspector input and output per stage', () => {
		const value = lane('api', LaneStage.Ci, 'running', {
			briefing: 'B',
			pullRequest: { number: 3, url: 'https://x/pr/3', draft: true },
			stages: [
				{ stage: LaneStage.Tests, status: 'failed', startedAt: 1, finishedAt: 2, input: 'npm test', output: 'boom', error: { kind: 'tests', message: 'red' } },
				{ stage: LaneStage.PullRequest, status: 'done', startedAt: 3, finishedAt: 4 },
			],
		});

		assert.deepStrictEqual([LaneStage.Agent, LaneStage.Tests, LaneStage.PullRequest].map(stage => inspectStage(value, stage)), [
			{ stage: LaneStage.Agent, status: undefined, input: 'B', output: undefined, error: undefined, startedAt: undefined, finishedAt: undefined },
			{ stage: LaneStage.Tests, status: 'failed', input: 'npm test', output: 'boom', error: 'tests: red', startedAt: 1, finishedAt: 2 },
			{ stage: LaneStage.PullRequest, status: 'done', input: undefined, output: 'https://x/pr/3', error: undefined, startedAt: 3, finishedAt: 4 },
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
			[LaneAction.Merge, LaneAction.RequestChanges],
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
			matchesLiveFilter('errors', 'command', 'npm ERR! failed'),
			matchesLiveFilter('errors', 'message', 'all good'),
		], [true, true, true, false, true, false]);
		assert.deepStrictEqual(parseDiffStat(' src/a.ts | 4 +++-\n src/{old => new}/b.ts | 2 --\n img.png | Bin 0 -> 10 bytes\n 3 files changed'), [
			{ path: 'src/a.ts', added: 3, removed: 1 },
			{ path: 'src/new/b.ts', added: 0, removed: 2 },
		]);
	});

	test('pipeline steps come from stage records and aggregate across lanes', () => {
		const failed = lane('api', LaneStage.Push, 'failed', {
			stages: [
				{ stage: LaneStage.Issue, status: 'done', startedAt: 1, finishedAt: 2 },
				{ stage: LaneStage.Agent, status: 'done', startedAt: 3, finishedAt: 9 },
				{ stage: LaneStage.Push, status: 'failed', startedAt: 10, finishedAt: 11, error: { kind: 'git', message: `fatal: couldn't find remote ref develop` } },
			],
		});
		const running = lane('web', LaneStage.Tests, 'running', {
			stages: [
				{ stage: LaneStage.Issue, status: 'done', startedAt: 1, finishedAt: 2 },
				{ stage: LaneStage.Worktree, status: 'done', startedAt: 2, finishedAt: 3 },
				{ stage: LaneStage.Agent, status: 'done', startedAt: 3, finishedAt: 5 },
				{ stage: LaneStage.Tests, status: 'running', startedAt: 5 },
			],
		});
		const waiting = lane('db', LaneStage.Review, 'done');
		const step = (lanes: ITaskApp[], stage: LaneStage) => {
			const view = aggregateStep(lanes, stage);

			return `${view.state} ${view.done}/${view.total}${view.mixed ? ' mixed' : ''}`;
		};

		assert.deepStrictEqual({
			failed: LANE_STAGES.map(stage => laneStepState(failed, stage).state),
			duration: laneStepState(failed, LaneStage.Agent).duration,
			waiting: laneStepState(waiting, LaneStage.Review).state,
			both: LANE_STAGES.map(stage => step([failed, running], stage)),
			single: step([running], LaneStage.Worktree),
			none: aggregateStep([], LaneStage.Issue).state,
			filtered: [filterLanes([failed, running, waiting], 'failed', undefined), filterLanes([failed, running, waiting], undefined, LaneStage.Tests)].map(lanes => lanes.map(entry => entry.appId)),
			error: laneError(failed),
		}, {
			failed: ['done', 'skipped', 'done', 'skipped', 'skipped', 'skipped', 'failed', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'],
			duration: 6,
			waiting: 'waiting',
			both: ['done 2/2', 'done 1/2 mixed', 'done 2/2', 'running 0/2 mixed', 'pending 0/2 mixed', 'pending 0/2 mixed', 'failed 0/2 mixed', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2', 'pending 0/2'],
			single: 'done 1/1',
			none: 'pending',
			filtered: [['api'], ['web']],
			error: { stage: LaneStage.Push, kind: 'git', message: `fatal: couldn't find remote ref develop` },
		});
	});

	test('error classification, secret redaction and log following', () => {
		assert.deepStrictEqual([
			classifyError(`fatal: couldn't find remote ref develop`, 'git'),
			classifyError(`fatal: repository 'https://github.com/o/r.git/' not found`),
			classifyError('images-base is not cloned in the workspace root', 'git'),
			classifyError('remote: Invalid username or password.'),
			classifyError('Needs write scope'),
			classifyError('3 tests failed', 'tests'),
			classifyError('Stopped', 'user'),
			classifyError('something odd', 'agent'),
		], [
			{ code: 'branchNotFound', ref: 'develop' },
			{ code: 'repositoryNotFound' },
			{ code: 'appNotCloned' },
			{ code: 'authentication' },
			{ code: 'permission' },
			{ code: 'testsFailed' },
			{ code: 'stopped' },
			{ code: 'unknown' },
		]);
		assert.deepStrictEqual([
			redactSecrets('push https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/o/r.git failed'),
			redactSecrets('Authorization: Bearer abcdefghijklmnop123 token=supersecretvalue'),
			redactSecrets('key ghp_abcdefghijklmnopqrstuvwxyz0123456789 in log'),
			redactSecrets(`fatal: couldn't find remote ref develop`),
			[isNearBottom(980, 20, 1000), isNearBottom(500, 20, 1000)],
		], [
			'push https://***@github.com/o/r.git failed',
			'Authorization: Bearer *** token=***',
			'key *** in log',
			`fatal: couldn't find remote ref develop`,
			[true, false],
		]);
	});

	test('tokens and paths are shown compactly', () => {
		assert.deepStrictEqual({
			tokens: [950, 1200, 12345, 7050000, 7500000, 12000000].map(compactTokens),
			short: shortenPath('/Users/me/ActionStudio/stackin/stackin-core/stackin-frontend/.worktrees/1137-no-stackin-frontend', 40),
			fits: shortenPath('/a/b', 40),
		}, {
			tokens: ['950', '1.2k', '12k', '7.05M', '7.5M', '12M'],
			short: '\u2026/.worktrees/1137-no-stackin-frontend',
			fits: '/a/b',
		});
	});

	test('context updates are split from the message text', () => {
		const split = splitContextUpdates('Done.\n\n```context-updates\n[{"kind":"add"}]\n```\n');

		assert.deepStrictEqual([split, splitContextUpdates('plain')], [{ text: 'Done.', updates: ['[{"kind":"add"}]'] }, { text: 'plain', updates: [] }]);
	});
});
