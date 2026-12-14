/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildTaskGitCommand } from '../../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { resolveDefaults, RECOMMENDED_SETTINGS, ActionPlatformTaskSettings } from '../../common/actionPlatformDefaults.js';
import { IActionPlatformPipelineRun } from '../../common/actionPlatformPipelines.js';
import { branchName, detectTestCommand, IEngineAgentRun, IEnginePorts, isConventionalCommit, slugify, TaskEngine } from '../../common/actionPlatformTaskEngine.js';
import { deriveTaskState, draftLane, ITask, LaneStage, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

interface IScenario {
	readonly tests?: number[];
	readonly ci?: string[];
	readonly write?: boolean;
	readonly existingPullRequest?: boolean;
	readonly commits?: string[];
	readonly cancelOnAgent?: CancellationTokenSource;
}

function makeTask(apps = ['api']): ITask {
	const lanes = apps.map(name => draftLane({ appId: name, appName: name }, 'claude'));

	return { id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 'Add a health endpoint', description: 'Return 200 on /health.', organizationId: 'o', projectId: 'p', apps: lanes, state: TaskState.Draft, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false };
}

function harness(initial: ITask, scenario: IScenario = {}) {
	let task = initial;
	const calls: string[] = [];
	const tests = [...(scenario.tests ?? [0])];
	const ci = [...(scenario.ci ?? ['success'])];
	const ciRuns = new Map<string, IActionPlatformPipelineRun[]>();
	let ciNumber = 0;
	const worktrees: string[] = [];
	const agentRun: IEngineAgentRun = { isError: false, stopped: false, timedOut: false, resultText: 'Done', transcript: '```context-updates\n[{"kind":"add","title":"Health","body":"src/health.ts","tags":[]}]\n```', sessionId: 's', usage: { inputTokens: 10, outputTokens: 5 }, lastLines: [] };
	const ports: IEnginePorts = {
		git: {
			fetch: async (_repo, branch) => { calls.push(`fetch ${branch}`); },
			branchExists: async (_repo, branch, remote) => remote && branch === 'develop',
			worktreeList: async () => worktrees.map(path => ({ path })),
			worktreeAdd: async (_repo, path, branch, base, existing) => {
				calls.push(`worktree ${path} ${branch} ${base} ${existing}`);
				worktrees.push(path);
			},
			isDirty: async () => false,
			log: async () => (scenario.commits ?? ['feat: add health endpoint']).map((subject, index) => ({ sha: `sha${index}`, subject })),
			currentBranch: async () => task.apps[0].branch ?? '',
			bundle: async () => ({ bundle: 'QUJD', size: 3 }),
			addExclude: async (_repo, entry) => { calls.push(`exclude ${entry}`); },
		},
		platform: {
			canWrite: async () => scenario.write !== false,
			createIssue: async () => {
				calls.push('createIssue');

				return { number: 12, url: 'https://git/12' };
			},
			findPullRequest: async () => scenario.existingPullRequest ? { number: 7, url: 'https://git/pr/7', draft: true } : undefined,
			push: async (_task, appId, body) => {
				calls.push(`push ${appId} ${body.branch} draft=${body.draft}`);
				ciRuns.set(appId, [{ job: 'ci', number: ++ciNumber, status: ci.shift() ?? 'success', branch: body.branch, sha: 'sha0', started_at: String(ciNumber) }]);

				return { number: 7, url: 'https://git/pr/7', draft: true };
			},
			ciRuns: async (_task, appId, branch) => ciRuns.get(appId) ?? [{ job: 'ci', number: 1, status: 'success', branch, sha: 'sha0' }],
			ciPrompt: async (_task, _appId, run) => `fix run ${run}`,
			contextNotes: async () => [{ id: 'n', title: 'Note', body: 'Body' }],
			gitflowRules: async () => undefined,
		},
		agent: {
			run: async request => {
				calls.push(`agent ${request.lane.appId}${request.resumeSessionId ? ' resume' : ''}`);

				if (scenario.cancelOnAgent) {
					scenario.cancelOnAgent.cancel();

					return { ...agentRun, stopped: true };
				}

				return agentRun;
			},
			allowOncePattern: call => call.name,
		},
		tests: {
			command: async () => ['pnpm', 'test'],
			run: async () => {
				const code = tests.length > 1 ? tests.shift()! : tests[0];

				calls.push(`tests ${code}`);

				return { code, output: code ? 'FAIL' : 'ok' };
			},
		},
		store: {
			get: () => task,
			update: async (_id, change) => {
				const next = change(task);

				task = { ...next, state: deriveTaskState(next) };

				return task;
			},
		},
		app: (_task, lane) => ({ repo: `/root/o/p/${lane.appName}`, defaultBranch: 'develop' }),
		defaults: () => resolveDefaults(key => RECOMMENDED_SETTINGS[key as ActionPlatformTaskSettings], [{ id: 'claude', installed: true }]),
		sleep: async () => undefined,
	};

	return { engine: new TaskEngine(ports), calls, get task() { return task; } };
}

function laneSummary(task: ITask) {
	return task.apps.map(lane => ({ stage: lane.stage, status: lane.status, attempt: lane.attempt, reason: lane.blockedReason, pr: lane.pullRequest?.number, stages: (lane.stages ?? []).map(record => `${record.stage}:${record.status}`) }));
}

suite('ActionPlatform task engine', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a task without issue skips the issue stage and uses the slug branch', async () => {
		const h = harness({ ...makeTask(), createIssue: false });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({ calls: h.calls, state: h.task.state, issue: h.task.issue }, {
			calls: [
				'exclude /.worktrees/',
				'fetch develop',
				'worktree /root/o/p/api/.worktrees/add-a-health-endpoint feature/add-a-health-endpoint develop false',
				'agent api',
				'tests 0',
				'push api feature/add-a-health-endpoint draft=true',
			],
			state: TaskState.ReadyForReview,
			issue: undefined,
		});
	});

	test('success path reaches Ready for review with a draft pull request', async () => {
		const h = harness(makeTask());

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({ calls: h.calls, lanes: laneSummary(h.task), state: h.task.state, branch: h.task.apps[0].branch, updates: h.task.apps[0].contextUpdates?.length, usage: h.task.apps[0].usage }, {
			calls: [
				'createIssue',
				'exclude /.worktrees/',
				'fetch develop',
				'worktree /root/o/p/api/.worktrees/12-add-a-health-endpoint feature/12-add-a-health-endpoint develop false',
				'agent api',
				'tests 0',
				'push api feature/12-add-a-health-endpoint draft=true',
			],
			lanes: [{ stage: LaneStage.Review, status: 'done', attempt: 0, reason: undefined, pr: 7, stages: ['issue:done', 'worktree:done', 'agent:done', 'tests:done', 'commit:done', 'push:done', 'ci:done'] }],
			state: TaskState.ReadyForReview,
			branch: 'feature/12-add-a-health-endpoint',
			updates: 1,
			usage: { inputTokens: 10, outputTokens: 5, costEstimate: undefined },
		});
	});

	test('failing tests trigger retries then block', async () => {
		const once = harness(makeTask(), { tests: [1, 0] });
		const always = harness(makeTask(), { tests: [1] });

		await once.engine.runLane('T-1', 'api', CancellationToken.None);
		await always.engine.runLane('T-1', 'api', CancellationToken.None);
		once.engine.dispose();
		always.engine.dispose();

		assert.deepStrictEqual([
			[laneSummary(once.task)[0].status, laneSummary(once.task)[0].attempt, once.calls.filter(call => call.startsWith('agent')).length],
			[laneSummary(always.task)[0].status, laneSummary(always.task)[0].attempt, always.calls.filter(call => call.startsWith('agent')).length, laneSummary(always.task)[0].reason, always.task.state],
			always.calls.includes('push api feature/12-add-a-health-endpoint draft=true'),
		], [
			['done', 1, 2],
			['blocked', 2, 3, 'Tests still failing after 2 automatic retries', TaskState.Blocked],
			false,
		]);
	});

	test('CI failure feeds the fix prompt back and retries', async () => {
		const h = harness(makeTask(), { ci: ['failed', 'success'] });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([laneSummary(h.task)[0].status, laneSummary(h.task)[0].attempt, h.calls.filter(call => call.startsWith('push')).length, h.calls.filter(call => call.startsWith('agent')), h.task.apps[0].ci], ['done', 1, 2, ['agent api', 'agent api resume'], { runNumber: 2, status: 'success' }]);
	});

	test('read-only scope, bad commits and stop', async () => {
		const readOnly = harness(makeTask(), { write: false });
		const badCommits = harness(makeTask(), { commits: ['wip'] });
		const cts = new CancellationTokenSource();
		const stopped = harness(makeTask(), { cancelOnAgent: cts });

		await readOnly.engine.runLane('T-1', 'api', CancellationToken.None);
		await badCommits.engine.runLane('T-1', 'api', CancellationToken.None);
		await stopped.engine.runLane('T-1', 'api', cts.token);
		[readOnly, badCommits, stopped].forEach(h => h.engine.dispose());
		cts.dispose();

		assert.deepStrictEqual([readOnly, badCommits, stopped].map(h => [laneSummary(h.task)[0].stage, laneSummary(h.task)[0].status, laneSummary(h.task)[0].reason]), [
			[LaneStage.Push, 'blocked', 'Needs write scope'],
			[LaneStage.Commit, 'blocked', '"wip" is not a Conventional Commit.'],
			[LaneStage.Agent, 'stopped', 'Stopped'],
		]);
	});

	test('resume never duplicates the issue or the pull request, and lanes share one issue', async () => {
		const base = makeTask();
		const resumed: ITask = {
			...base,
			issue: { number: 12, url: 'https://git/12' },
			apps: [{ ...base.apps[0], stage: LaneStage.Push, status: 'running', branch: 'feature/12-add-a-health-endpoint', worktreePath: '/root/o/p/api/.worktrees/12-add-a-health-endpoint', stages: [{ stage: LaneStage.Push, status: 'done', startedAt: 1, output: 'sha0' }] }],
		};
		const h = harness(resumed, { existingPullRequest: true });
		const twoApps = harness(makeTask(['api', 'web']));

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		await Promise.all([twoApps.engine.runLane('T-1', 'api', CancellationToken.None), twoApps.engine.runLane('T-1', 'web', CancellationToken.None)]);
		h.engine.dispose();
		twoApps.engine.dispose();

		assert.deepStrictEqual([h.calls, laneSummary(h.task)[0].pr, twoApps.calls.filter(call => call === 'createIssue').length, twoApps.task.state], [[], 7, 1, TaskState.ReadyForReview]);
	});

	test('branch names, slugs, commit messages and test commands', () => {
		assert.deepStrictEqual([
			slugify('Añadir página de ÉXITO!'),
			slugify('x'.repeat(80)).length,
			slugify('!!!'),
			branchName('feature/{issue}-{slug}', 12, 'Add health', ['feature/12-add-health']),
			branchName('feature/{issue}-{slug}', undefined, 'Add health'),
			['feat: add x', 'fix(api): y', 'feat!: drop z', 'wip', 'Feat: x', 'chore:no space'].map(isConventionalCommit),
			detectTestCommand({ packageJson: '{"scripts":{"test":"vitest"}}', lockfiles: ['pnpm-lock.yaml'] }),
			detectTestCommand({ packageJson: '{"scripts":{"test":"echo \\"Error: no test specified\\""}}', lockfiles: [], goMod: true }),
			detectTestCommand({ lockfiles: [], makefile: 'build:\n\ttrue\ntest:\n\tgo test' }),
		], [
			'anadir-pagina-de-exito',
			50,
			'task',
			'feature/12-add-health-2',
			'feature/add-health',
			[true, true, true, false, false, false],
			['pnpm', 'test'],
			['go', 'test', './...'],
			['make', 'test'],
		]);
	});

	test('git commands never target the main checkout', () => {
		const repo = '/root/o/p/api';
		const refused = (request: Parameters<typeof buildTaskGitCommand>[0]) => {
			try {
				buildTaskGitCommand(request);

				return false;
			} catch {
				return true;
			}
		};

		assert.deepStrictEqual([
			refused({ op: 'status', repo, path: repo }),
			refused({ op: 'push', repo, path: `${repo}/.worktrees/12-x`, branch: 'feature/12-x', confirmed: true }),
			refused({ op: 'push', repo, path: `${repo}/.worktrees/12-x`, branch: 'feature/12-x', confirmed: false }),
			refused({ op: 'worktreeAdd', repo, path: '/elsewhere/x', branch: 'feature/1', base: 'develop', existing: false }),
			refused({ op: 'worktreeRemove', repo, path: `${repo}/.worktrees/12-x`, confirmed: false }),
			refused({ op: 'fetch', repo, branch: '--upload-pack=evil' }),
			buildTaskGitCommand({ op: 'worktreeAdd', repo, path: `${repo}/.worktrees/12-x`, branch: 'feature/12-x', base: 'develop', existing: false }),
		], [true, false, true, true, true, true, { cwd: repo, args: ['worktree', 'add', '-b', 'feature/12-x', '--', `${repo}/.worktrees/12-x`, 'origin/develop'] }]);
	});
});
