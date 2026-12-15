/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { deriveTaskState, draftLane, ITask, LaneStage, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';
import { appSummary, DEFAULT_TASK_LIST_FILTER, filterTaskList, groupAppsByProject, groupByPeriod, groupTaskListByInitiative, periodOf, relativeAge, selectionState, TaskPeriod } from '../../common/actionPlatformTaskList.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

function task(id: string, updatedAt: number, extra: Partial<ITask> = {}): ITask {
	const base: ITask = { id, schemaVersion: TASK_SCHEMA_VERSION, title: `Task ${id}`, description: 'Do it', organizationId: 'o', projectId: 'p', apps: [{ ...draftLane({ appId: 'api', appName: 'api', appKey: 'k-api' }, 'claude') }], state: TaskState.Draft, createdAt: updatedAt, updatedAt, createdBy: 'me', defaultsSnapshot: {}, archived: false, ...extra };

	return { ...base, state: deriveTaskState(base) };
}

const I1 = { id: 'I-1', name: 'One', description: '', organizationId: 'o', projectId: 'p', contextNotes: [], contextFiles: [], createdAt: 1, updatedAt: 1, archived: false };
const I2 = { ...I1, id: 'I-2', name: 'Two' };

suite('ActionPlatform task list', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('periods by local calendar day', () => {
		const now = new Date(2026, 5, 15, 10, 0, 0).getTime();
		const times = [now - MINUTE, new Date(2026, 5, 15, 0, 1).getTime(), new Date(2026, 5, 14, 23, 59).getTime(), now - 3 * DAY, now - 20 * DAY, now - 90 * DAY];

		assert.deepStrictEqual(times.map(time => periodOf(time, now)), [TaskPeriod.Today, TaskPeriod.Today, TaskPeriod.Yesterday, TaskPeriod.Week, TaskPeriod.Month, TaskPeriod.Older]);
	});

	test('grouping keeps order and skips empty periods', () => {
		const now = new Date(2026, 5, 15, 10, 0, 0).getTime();
		const groups = groupByPeriod([task('T-1', now), task('T-2', now - 100 * DAY), task('T-3', now - MINUTE)], now);

		assert.deepStrictEqual(groups.map(group => [group.period, group.tasks.map(item => item.id)]), [[TaskPeriod.Today, ['T-1', 'T-3']], [TaskPeriod.Older, ['T-2']]]);
	});

	test('relative age', () => {
		const now = 1000 * DAY;
		const ages = [now + MINUTE, now - 30 * 1000, now - 3 * MINUTE, now - 2 * 60 * MINUTE, now - 2 * DAY, now - 15 * DAY, now - 61 * DAY, now - 800 * DAY].map(time => relativeAge(time, now));

		assert.deepStrictEqual(ages, [
			{ unit: 'now', value: 0 },
			{ unit: 'now', value: 0 },
			{ unit: 'minutes', value: 3 },
			{ unit: 'hours', value: 2 },
			{ unit: 'days', value: 2 },
			{ unit: 'weeks', value: 2 },
			{ unit: 'months', value: 2 },
			{ unit: 'years', value: 2 },
		]);
	});

	test('app summary, selection state and app groups', () => {
		const apps = [
			{ key: 'a', projectName: 'Core', appName: 'api' },
			{ key: 'b', projectName: 'Web', appName: 'site' },
			{ key: 'c', projectName: 'Core', appName: 'worker' },
		];

		assert.deepStrictEqual({
			summaries: [appSummary([]), appSummary(['ci-github']), appSummary(['ci-github', 'a', 'b', 'a'])],
			states: [selectionState(['a', 'c'], new Set()), selectionState(['a', 'c'], new Set(['a'])), selectionState(['a', 'c'], new Set(['a', 'c']))],
			all: groupAppsByProject(apps, '', new Set()).map(group => [group.project, group.apps.map(app => app.key)]),
			searched: groupAppsByProject(apps, 'work', new Set(['b'])).map(group => [group.project, group.apps.map(app => app.key)]),
		}, {
			summaries: ['', 'ci-github', 'ci-github +2'],
			states: ['none', 'some', 'all'],
			all: [['Core', ['a', 'c']], ['Web', ['b']]],
			searched: [['Web', ['b']], ['Core', ['c']]],
		});
	});

	test('list filter by state, app, search and sort', () => {
		const running = task('T-2', 20, { apps: [{ ...draftLane({ appId: 'web', appName: 'web', appKey: 'k-web' }, 'claude'), stage: LaneStage.Agent, status: 'running' }] });
		const tasks = [task('T-1', 10, { createdAt: 30 }), running, task('T-3', 5, { archived: true })];
		const ids = (filter: Partial<typeof DEFAULT_TASK_LIST_FILTER>) => filterTaskList(tasks, { ...DEFAULT_TASK_LIST_FILTER, ...filter }).map(item => item.id);

		assert.deepStrictEqual([
			ids({}),
			ids({ sort: 'created' }),
			ids({ state: TaskState.Running }),
			ids({ state: TaskState.Archived }),
			ids({ appKey: 'k-api' }),
			ids({ search: 'web' }),
		], [['T-2', 'T-1'], ['T-1', 'T-2'], ['T-2'], ['T-3'], ['T-1'], ['T-2']]);
	});

	test('grouping by initiative keeps standalone tasks apart and counts all tasks for progress', () => {
		const initiatives = [I1, I2];
		const merged = [{ ...task('T-1', 10).apps[0], stage: LaneStage.Merged, status: 'done' as const }];
		const all = [task('T-1', 10, { initiativeId: 'I-1', createdAt: 2, apps: merged }), task('T-2', 20, { initiativeId: 'I-1', createdAt: 1 }), task('T-3', 30)];
		const shown = all.slice(0, 1).concat(all.slice(2));
		const ids = (keepEmpty: boolean) => groupTaskListByInitiative(shown, all, initiatives, keepEmpty);

		assert.deepStrictEqual([ids(false), ids(true)].map(group => ({ initiatives: group.initiatives.map(entry => [entry.initiative.id, entry.tasks.map(item => item.id), entry.progress]), standalone: group.standalone.map(item => item.id) })), [
			{ initiatives: [['I-1', ['T-1'], 50]], standalone: ['T-3'] },
			{ initiatives: [['I-1', ['T-1'], 50], ['I-2', [], 0]], standalone: ['T-3'] },
		]);
	});
});
