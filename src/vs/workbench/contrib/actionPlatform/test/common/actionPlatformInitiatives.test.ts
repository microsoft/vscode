/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { groupTasksByInitiative, IInitiative, initiativeBriefingSection, initiativeCounts, initiativeLaneGraph, initiativeLaneRows, initiativeProgress, laneStageSegments, laneViewState, nextInitiativeId, slugifyBranchPrefix, taskLaneRelations } from '../../common/actionPlatformInitiatives.js';
import { readJsonWithBackup } from '../../common/actionPlatformSafeJson.js';
import { draftLane, ITask, ITaskApp, LaneStage, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

function lane(appKey: string, change: Partial<ITaskApp> = {}): ITaskApp {
	return { ...draftLane({ appId: appKey, appName: appKey, appKey }, 'claude'), ...change };
}

function task(id: string, apps: readonly ITaskApp[], initiativeId?: string): ITask {
	return { id, schemaVersion: TASK_SCHEMA_VERSION, title: `Task ${id}`, description: 'd', organizationId: 'o', projectId: 'p', initiativeId, apps, state: TaskState.Running, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false };
}

const initiative: IInitiative = { id: 'I-1', name: 'Billing v2', description: 'Move billing to cents.', organizationId: 'o', projectId: 'p', contextNotes: [{ id: 'n', title: 'Contract', body: 'Amounts are integers.' }], contextFiles: [{ appKey: 'api', path: 'docs/billing.md' }], createdAt: 1, updatedAt: 1, archived: false };

suite('ActionPlatform initiatives', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('progress, counts, grouping and ids', () => {
		const tasks = [
			task('T-1', [lane('api', { stage: LaneStage.Merged, status: 'done' }), lane('web', { status: 'blocked', dependencyWait: true })], 'I-1'),
			task('T-2', [lane('sdk', { status: 'failed', stage: LaneStage.Tests }), lane('docs', { status: 'running', stage: LaneStage.Agent })], 'I-1'),
			task('T-3', [lane('api')]),
		];
		const groups = groupTasksByInitiative(tasks, [initiative]);

		assert.deepStrictEqual({
			progress: initiativeProgress(tasks.slice(0, 2)),
			empty: initiativeProgress([]),
			counts: initiativeCounts(tasks.slice(0, 2)),
			groups: { initiatives: groups.initiatives.map(group => group.tasks.map(entry => entry.id)), standalone: groups.standalone.map(entry => entry.id) },
			id: nextInitiativeId(['I-2', 'I-9', 'T-40']),
			prefix: slugifyBranchPrefix(' Billing V2 / Ação! '),
		}, {
			progress: 25,
			empty: 0,
			counts: { apps: 4, merged: 1, running: 2, blocked: 1 },
			groups: { initiatives: [['T-1', 'T-2']], standalone: ['T-3'] },
			id: 'I-10',
			prefix: 'billing-v2/acao',
		});
	});

	test('the briefing section lists notes, files and the other tasks', () => {
		const section = initiativeBriefingSection(initiative, [task('T-1', [lane('api')], 'I-1'), task('T-2', [lane('web', { stage: LaneStage.Ci })], 'I-1')], 'T-1');

		assert.strictEqual(section, [
			'# Initiative: Billing v2',
			'',
			'This task is one part of a larger goal shared with other tasks and repositories.',
			'',
			'Move billing to cents.',
			'',
			'## Shared notes',
			'',
			'### Contract',
			'',
			'Amounts are integers.',
			'',
			'## Read these files first',
			'',
			'- api: `docs/billing.md`',
			'',
			'## Other tasks of this initiative (read-only)',
			'',
			'Do not change their repositories; read them when you need their contracts.',
			'',
			'- T-2 Task T-2 (web: ci; running)',
			'',
		].join('\n'));
	});

	test('a corrupt JSON file falls back to its backup', async () => {
		const files = new Map([['/t/I-1.json', '{"id":'], ['/t/I-1.json.bak', '{"id":"I-1"}'], ['/t/I-2.json', '{"id":"I-2"}']]);
		const read = async (resource: URI) => {
			const content = files.get(resource.path);

			if (content === undefined) {
				throw new Error('missing');
			}

			return content;
		};

		assert.deepStrictEqual([
			await readJsonWithBackup(read, URI.file('/t/I-1.json')),
			await readJsonWithBackup(read, URI.file('/t/I-2.json')),
			await readJsonWithBackup(read, URI.file('/t/I-3.json')).catch((err: Error) => err.message),
		], [{ id: 'I-1' }, { id: 'I-2' }, 'missing']);
	});

	test('lane view state, segments, rows and graph', () => {
		const api = lane('api', { stage: LaneStage.Merged, status: 'done' });
		const web = lane('web', { stage: LaneStage.Agent, status: 'running', after: { appKey: 'api', stage: LaneStage.Merged } });
		const docs = lane('docs', { status: 'blocked', dependencyWait: true, after: { appKey: 'web', stage: LaneStage.PullRequest } });
		const tasks = [{ ...task('T-1', [api, web], 'I-1'), createdAt: 1 }, { ...task('T-2', [docs], 'I-1'), createdAt: 2 }];
		const graph = initiativeLaneGraph(tasks);

		assert.deepStrictEqual({
			states: [api, web, docs, lane('x', { status: 'blocked' }), lane('y', { status: 'idle' })].map(laneViewState),
			segments: [api, web, docs].map(item => laneStageSegments(item)),
			rows: initiativeLaneRows(tasks).map(row => [row.lane.appKey, row.after?.name, row.after?.stage]),
			columns: graph.nodes.map(node => [node.id, node.column, node.row]),
			edges: graph.edges.map(edge => [edge.from.id, edge.to.id, edge.satisfied]),
			relations: [taskLaneRelations('T-1', graph).waitingOn.length, taskLaneRelations('T-1', graph).blocking.length, taskLaneRelations('T-2', graph).waitingOn.length],
		}, {
			states: ['merged', 'running', 'blocked', 'failed', 'blocked'],
			segments: [{ total: 16, done: 16, active: -1 }, { total: 16, done: 2, active: 2 }, { total: 16, done: 0, active: -1 }],
			rows: [['api', undefined, undefined], ['web', 'api', LaneStage.Merged], ['docs', 'web', LaneStage.PullRequest]],
			columns: [['T-1/api', 0, 0], ['T-1/web', 1, 0], ['T-2/docs', 2, 0]],
			edges: [['T-1/api', 'T-1/web', true], ['T-1/web', 'T-2/docs', false]],
			relations: [1, 2, 1],
		});
	});
});
