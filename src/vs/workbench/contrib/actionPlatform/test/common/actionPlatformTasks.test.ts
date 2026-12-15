/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	bulkTargets,
	canRunAction,
	deriveTaskState,
	draftLane,
	filterCounts,
	filterTasks,
	findTaskForIssue,
	generateTitle,
	groupTasks,
	ITask,
	ITaskApp,
	LaneStage,
	LaneStatus,
	laneDependencyState,
	validateLaneOrder,
	migrateTask,
	nextTaskId,
	pageOf,
	quickFilterStates,
	readyToSend,
	sortTasks,
	TASK_SCHEMA_VERSION,
	TaskAction,
	TaskState,
} from '../../common/actionPlatformTasks.js';

function lane(stage: LaneStage, status: LaneStatus, name = 'api', provider: ITaskApp['provider'] = 'claude'): ITaskApp {
	return { ...draftLane({ appId: name, appName: name }, provider), stage, status };
}

function task(id: string, apps: ITaskApp[], extra: Partial<ITask> = {}): ITask {
	const base: ITask = { id, schemaVersion: TASK_SCHEMA_VERSION, title: `Task ${id}`, description: 'Do it', organizationId: 'o', projectId: 'p', apps, state: TaskState.Draft, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false, ...extra };

	return { ...base, state: deriveTaskState(base) };
}

suite('ActionPlatform tasks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('state derivation from lanes', () => {
		const cases: [ITaskApp[], boolean][] = [
			[[], false],
			[[lane(LaneStage.Draft, 'idle')], false],
			[[lane(LaneStage.Agent, 'running'), lane(LaneStage.Tests, 'waiting')], false],
			[[lane(LaneStage.Agent, 'running'), lane(LaneStage.Review, 'done')], false],
			[[lane(LaneStage.Review, 'done'), lane(LaneStage.Review, 'done')], false],
			[[lane(LaneStage.Review, 'done'), lane(LaneStage.Merged, 'done')], false],
			[[lane(LaneStage.Merged, 'done'), lane(LaneStage.Merged, 'done')], false],
			[[lane(LaneStage.Tests, 'blocked'), lane(LaneStage.Review, 'done')], false],
			[[lane(LaneStage.Agent, 'failed')], false],
			[[lane(LaneStage.Agent, 'stopped')], false],
			[[lane(LaneStage.Agent, 'running')], true],
		];

		assert.deepStrictEqual(cases.map(([apps, archived]) => deriveTaskState({ apps, archived })), [
			TaskState.Draft, TaskState.Draft, TaskState.Waiting, TaskState.Running, TaskState.ReadyForReview, TaskState.ReadyForReview, TaskState.Done, TaskState.Blocked, TaskState.Failed, TaskState.Blocked, TaskState.Archived
		]);
	});

	test('an open task for the same issue is found', () => {
		const issue = { number: 7, url: 'https://github.com/o/r/issues/7' };
		const tasks = [
			task('T-1', [lane(LaneStage.Agent, 'running')], { issue }),
			task('T-2', [lane(LaneStage.Merged, 'done')], { issue: { number: 8, url: 'https://github.com/o/r/issues/8' } }),
			task('T-3', [lane(LaneStage.Agent, 'running')], { issue: { number: 9, url: 'https://github.com/o/r/issues/9' }, archived: true }),
		];

		assert.deepStrictEqual([
			findTaskForIssue(tasks, 'https://GitHub.com/o/r/issues/7 ')?.id,
			findTaskForIssue(tasks, 'https://github.com/o/r/issues/8')?.id,
			findTaskForIssue(tasks, 'https://github.com/o/r/issues/9')?.id,
			findTaskForIssue(tasks, ''),
		], ['T-1', undefined, undefined, undefined]);
	});

	test('migrations from v1 and future versions', () => {
		const v1 = migrateTask({ id: 'T-1', description: 'x', title: 'x', apps: [{ appId: 'a', appName: 'a', provider: 'claude' }], state: 'archived', createdAt: 1, updatedAt: 1 });
		const future = migrateTask({ id: 'T-2', description: 'x', schemaVersion: 99 });

		assert.deepStrictEqual([v1.task?.schemaVersion, v1.task?.archived, v1.task?.apps[0].status, v1.task?.state, v1.readOnly, future.readOnly, migrateTask(null).task], [TASK_SCHEMA_VERSION, true, 'idle', TaskState.Archived, false, true, undefined]);
	});

	test('filters, counts, sort and group-by', () => {
		const tasks = [
			task('T-1', [lane(LaneStage.Agent, 'running', 'api')], { updatedAt: 5, createdAt: 1 }),
			task('T-2', [lane(LaneStage.Draft, 'idle', 'web', 'codex')], { updatedAt: 3, createdAt: 3, title: 'Fix login' }),
			task('T-3', [lane(LaneStage.Tests, 'waiting', 'api'), lane(LaneStage.Review, 'done', 'web', 'codex')], { updatedAt: 9, createdAt: 2 }),
			task('T-4', [], { archived: true }),
		];

		assert.deepStrictEqual({
			running: filterTasks(tasks, { filter: TaskState.Running, search: '' }).map(t => t.id),
			search: filterTasks(tasks, { filter: 'all', search: 'login' }).map(t => t.id),
			counts: filterCounts(tasks, ''),
			updated: sortTasks(tasks, 'updated').map(t => t.id),
			created: sortTasks(tasks, 'created').map(t => t.id),
			status: sortTasks(tasks, 'status').map(t => t.id),
			byApp: groupTasks(tasks.slice(0, 3), 'app').map(g => `${g.key}:${g.tasks.map(t => t.id).join(',')}`),
			byAgent: groupTasks(tasks.slice(0, 3), 'agent').map(g => `${g.key}:${g.tasks.length}`),
		}, {
			running: ['T-1'],
			search: ['T-2'],
			counts: { all: 3, draft: 1, running: 1, waiting: 1, readyForReview: 0, blocked: 0, failed: 0, done: 0 },
			updated: ['T-3', 'T-1', 'T-2', 'T-4'],
			created: ['T-2', 'T-3', 'T-4', 'T-1'],
			status: ['T-3', 'T-1', 'T-2', 'T-4'],
			byApp: ['api:T-1,T-3', 'web:T-2,T-3'],
			byAgent: ['claude:2', 'codex:2'],
		});
	});

	test('title generation', () => {
		assert.deepStrictEqual([
			generateTitle('Add a health endpoint to the API. It should return 200.'),
			generateTitle('please fix the flaky login test'),
			generateTitle('We need to migrate the billing worker to the new queue because the old one is being retired next month and nobody owns it'),
			generateTitle('   '),
		], [
			'Add a health endpoint to the API',
			'Fix the flaky login test',
			'Migrate the billing worker to the new queue because the old one is',
			'',
		]);
	});

	test('bulk action availability and ready to send', () => {
		const states = [TaskState.Draft, TaskState.Running, TaskState.Waiting, TaskState.ReadyForReview, TaskState.Blocked, TaskState.Failed, TaskState.Done, TaskState.Archived];
		const actions = [TaskAction.Send, TaskAction.Stop, TaskAction.Retry, TaskAction.Archive];

		assert.deepStrictEqual(states.map(state => actions.filter(action => canRunAction(action, state)).join(',')), [
			'send,archive', 'stop', 'stop', 'archive', 'retry,archive', 'retry,archive', 'archive', ''
		]);
		assert.deepStrictEqual(bulkTargets([task('T-1', []), task('T-2', [lane(LaneStage.Agent, 'running')])], TaskAction.Send).map(t => t.id), ['T-1']);
		assert.deepStrictEqual(readyToSend(task('T-1', [lane(LaneStage.Draft, 'idle'), lane(LaneStage.Draft, 'idle', 'web')])), { issues: 1, worktrees: 2, branches: 2, agents: 2 });
		assert.deepStrictEqual(readyToSend({ ...task('T-2', [lane(LaneStage.Draft, 'idle')]), createIssue: false }), { issues: 0, worktrees: 1, branches: 1, agents: 1 });
		assert.deepStrictEqual([nextTaskId([]), nextTaskId(['T-2', 'T-10', 'x'])], ['T-1', 'T-11']);
	});
	test('quick filters and paging', () => {
		const page = pageOf([1, 2, 3, 4, 5], 9, 2);

		assert.deepStrictEqual([quickFilterStates('all'), quickFilterStates('needsYou'), quickFilterStates('done'), page], [
			undefined,
			[TaskState.Waiting, TaskState.Blocked, TaskState.Failed, TaskState.Draft],
			[TaskState.ReadyForReview, TaskState.Done],
			{ items: [5], page: 2, pages: 3 },
		]);
	});
	test('an old task without initiative or lane order still loads and runs free', () => {
		const { task } = migrateTask({ id: 'T-9', schemaVersion: 1, title: 'Old', description: 'Old task', apps: [{ appId: 'api', appName: 'api', provider: 'claude' }] });

		assert.deepStrictEqual({ initiative: task?.initiativeId, state: task?.state, dependency: task && laneDependencyState(task, task.apps[0]).state }, { initiative: undefined, state: TaskState.Draft, dependency: 'free' });
	});

	test('lane dependencies resolve in the task or the initiative and reject cycles', () => {
		const api = { ...draftLane({ appId: 'a', appName: 'stackin-api', appKey: 'api' }, 'claude'), stage: LaneStage.Ci };
		const web = { ...draftLane({ appId: 'w', appName: 'web', appKey: 'web' }, 'claude'), after: { appKey: 'api' } };
		const docs = { ...draftLane({ appId: 'd', appName: 'docs', appKey: 'docs' }, 'claude'), after: { appKey: 'sdk', stage: LaneStage.PullRequest as const } };
		const sdk = { ...draftLane({ appId: 's', appName: 'sdk', appKey: 'sdk' }, 'claude'), stage: LaneStage.Ci };

		assert.deepStrictEqual({
			blocked: laneDependencyState({ apps: [api, web] }, web),
			merged: laneDependencyState({ apps: [{ ...api, stage: LaneStage.Merged }, web] }, web).state,
			external: laneDependencyState({ apps: [docs] }, docs, [sdk]).state,
			ok: validateLaneOrder([api, web, docs], key => key === 'sdk'),
			unknown: validateLaneOrder([web]),
			cycle: validateLaneOrder([{ ...api, after: { appKey: 'web' } }, web]),
		}, {
			blocked: { state: 'blocked', reason: 'after stackin-api merged', waitingFor: 'Waiting for stackin-api merged' },
			merged: 'satisfied',
			external: 'satisfied',
			ok: undefined,
			unknown: 'web waits for api, which is not part of this task or its initiative.',
			cycle: 'The order of stackin-api forms a cycle.',
		});
	});
});
