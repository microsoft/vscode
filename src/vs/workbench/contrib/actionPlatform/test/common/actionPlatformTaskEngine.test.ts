/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildTaskGitCommand } from '../../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { resolveDefaults, RECOMMENDED_SETTINGS, ActionPlatformTaskSettings, routeCandidates } from '../../common/actionPlatformDefaults.js';
import { IActionPlatformPipelineRun } from '../../common/actionPlatformPipelines.js';
import { ICheckpoint, ICheckpointPort } from '../../common/contextEngine/checkpoints.js';
import { guardEvent, IGuardStep } from '../../common/contextEngine/executionGuard.js';
import { IMemoryPort, IMemoryState } from '../../common/contextEngine/memory.js';
import { branchName, CHECKPOINT_SKIPPED, detectInstallCommand, detectTestCommand, stripAiAttribution, IEngineAgentRun, IEnginePorts, IEnginePullRequestState, isConventionalCommit, slugify, TaskEngine } from '../../common/actionPlatformTaskEngine.js';
import { deriveTaskState, draftLane, ITask, LaneStage, lanesReadyToStart, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

interface IScenario {
	readonly tests?: number[];
	readonly ci?: string[];
	readonly write?: boolean;
	readonly existingPullRequest?: boolean;
	readonly issuePullRequests?: readonly { number: number; url: string; draft: boolean; branch: string }[];
	readonly agentText?: string;
	readonly commits?: string[];
	readonly cancelOnAgent?: CancellationTokenSource;
	readonly autoReview?: boolean;
	readonly reviews?: string[];
	readonly quality?: { readonly commands: string[][]; readonly codes: number[] };
	readonly deploy?: { readonly scope: string; readonly failOn?: string; readonly listing?: string };
	readonly testOutput?: string;
	readonly tokenBudget?: number;
	readonly guardStopped?: string;
	readonly agentFailure?: Partial<IEngineAgentRun>;
	readonly installCommand?: readonly string[];
	readonly installs?: string[];
	readonly checkpoints?: ICheckpointPort;
	readonly head?: { sha: string };
	readonly memory?: IMemoryPort;
	readonly autoRoute?: boolean;
	readonly initiative?: IEnginePorts['initiative'];
	readonly pullRequestStates?: IEnginePullRequestState[];
	readonly maxRetries?: number;
	readonly headMessage?: { readonly text: string; readonly amended: string[] };
}

function makeTask(apps = ['api']): ITask {
	const lanes = apps.map(name => draftLane({ appId: name, appName: name }, 'claude'));

	return { id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 'Add a health endpoint', description: 'Return 200 on /health.', organizationId: 'o', projectId: 'p', apps: lanes, state: TaskState.Draft, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false };
}

function harness(initial: ITask, scenario: IScenario = {}) {
	let task = initial;
	const calls: string[] = [];
	const prompts: string[] = [];
	const warnings: string[] = [];
	const events: string[] = [];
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
			log: async () => (scenario.commits ?? ['feat: add health endpoint']).map((subject, index) => ({ sha: index === 0 && scenario.head ? scenario.head.sha : `sha${index}`, subject })),
			currentBranch: async () => task.apps.find(app => app.branch)?.branch ?? '',
			bundle: async () => ({ bundle: 'QUJD', size: 3 }),
			addExclude: async (_repo, entry) => { calls.push(`exclude ${entry}`); },
			headMessage: scenario.headMessage ? async () => scenario.headMessage!.text : undefined,
			amendHead: scenario.headMessage ? async (_path, text) => { scenario.headMessage!.amended.push(text); } : undefined,
		},
		platform: {
			canWrite: async () => scenario.write !== false,
			createIssue: async () => {
				calls.push('createIssue');

				return { number: 12, url: 'https://git/12' };
			},
			findIssuePullRequests: async () => scenario.issuePullRequests ?? [],
			pullRequestState: scenario.pullRequestStates ? async () => {
				const states = scenario.pullRequestStates!;

				calls.push(`prState ${states[0].state}`);

				return states.length > 1 ? states.shift() : states[0];
			} : undefined,
			findPullRequest: async () => scenario.existingPullRequest ? { number: 7, url: 'https://git/pr/7', draft: true } : undefined,
			push: async (_task, appId, body) => {
				calls.push(`push ${appId} ${body.branch} pr=${body.pull_request}`);
				ciRuns.set(appId, [{ job: 'ci', number: ++ciNumber, status: ci.shift() ?? 'success', branch: body.branch, sha: scenario.head?.sha ?? 'sha0', started_at: String(ciNumber) }]);

				return { number: 7, url: 'https://git/pr/7', draft: true };
			},
			ciRuns: async (_task, appId, branch) => ciRuns.get(appId) ?? [{ job: 'ci', number: 1, status: 'success', branch, sha: 'sha0' }],
			ciPrompt: async (_task, _appId, run) => `fix run ${run}`,
			contextNotes: async () => [{ id: 'n', title: 'Note', body: 'Body' }],
			gitflowRules: async () => undefined,
		},
		cli: {
			appRef: (_task, appId) => appId,
			run: async (_cwd, argv) => {
				const words = argv.slice(1).filter((word, index, all) => word !== '--app' && all[index - 1] !== '--app');
				const key = words[0] === 'releases' || words[0] === 'deployments' ? `${words[0]} ${words[1]}` : words[0];

				calls.push(`cli ${key}`);

				return { code: scenario.deploy?.failOn === key ? 1 : 0, output: key === 'releases create' ? (argv.includes('--stable') ? 'tag v1.0.0' : 'tag v1.0.0-rc.1') : key === 'deployments list' ? scenario.deploy?.listing ?? '' : 'ok' };
			},
			pullRequestMerged: async () => false,
		},
		agent: {
			run: async request => {
				prompts.push(request.prompt);
				calls.push(`agent ${request.lane.appId}${request.resumeSessionId ? ' resume' : ''}${request.prompt.startsWith('# Automatic review') ? ' review' : ''}`);

				if (request.prompt.startsWith('# Automatic review')) {
					return { ...agentRun, resultText: scenario.reviews?.shift() ?? 'REVIEW_RESULT: PASS' };
				}

				if (scenario.cancelOnAgent) {
					scenario.cancelOnAgent.cancel();

					return { ...agentRun, stopped: true };
				}

				if (scenario.agentText) {
					return { ...agentRun, resultText: scenario.agentText };
				}

				if (scenario.agentFailure) {
					return { ...agentRun, isError: true, resultText: '', ...scenario.agentFailure };
				}

				if (scenario.guardStopped) {
					return { ...agentRun, guardStopped: scenario.guardStopped };
				}

				return agentRun;
			},
			allowOncePattern: call => call.name,
		},
		tests: {
			command: async () => ['pnpm', 'test'],
			qualityCommands: async () => scenario.quality?.commands ?? [],
			installCommand: async () => scenario.installCommand,
			run: async (_worktree, argv) => {
				if (scenario.installCommand && argv.join(' ') === scenario.installCommand.join(' ')) {
					calls.push(`install ${argv.join(' ')}`);
					scenario.installs?.push(argv.join(' '));

					return { code: 0, output: 'ok' };
				}

				if (argv[1] === 'run') {
					const quality = scenario.quality!.codes.length > 1 ? scenario.quality!.codes.shift()! : scenario.quality!.codes[0];

					calls.push(`quality ${argv.join(' ')} ${quality}`);

					return { code: quality, output: quality ? 'lint error' : 'ok' };
				}

				const code = tests.length > 1 ? tests.shift()! : tests[0];

				calls.push(`tests ${code}`);

				return { code, output: code ? scenario.testOutput ?? 'FAIL' : 'ok' };
			},
		},
		checkpoints: scenario.checkpoints,
		memory: scenario.memory,
		routeCandidates: () => routeCandidates([{ id: 'claude', installed: true }]),
		event: (_taskId, appId, kind, text) => { events.push(`${appId} ${kind} ${text}`); },
		store: {
			get: () => task,
			update: async (_id, change) => {
				const next = change(task);

				task = { ...next, state: deriveTaskState(next) };

				return task;
			},
		},
		app: (_task, lane) => ({ repo: `/root/o/p/${lane.appName}`, defaultBranch: 'develop' }),
		defaults: () => resolveDefaults(key => key === ActionPlatformTaskSettings.AutoRoute ? scenario.autoRoute === true : key === ActionPlatformTaskSettings.AutoReview ? scenario.autoReview === true : key === ActionPlatformTaskSettings.AutoDeploy ? !!scenario.deploy : key === ActionPlatformTaskSettings.DeployScope ? scenario.deploy?.scope : key === ActionPlatformTaskSettings.TokenBudget ? scenario.tokenBudget ?? 0 : key === ActionPlatformTaskSettings.MaxRetries && scenario.maxRetries !== undefined ? scenario.maxRetries : RECOMMENDED_SETTINGS[key as ActionPlatformTaskSettings], [{ id: 'claude', installed: true }]),
		sleep: async () => undefined,
		initiative: scenario.initiative,
		warn: (_taskId, _appId, message) => { warnings.push(message); },
	};

	return { engine: new TaskEngine(ports), calls, prompts, warnings, events, get task() { return task; } };
}

function laneSummary(task: ITask) {
	return task.apps.map(lane => ({ stage: lane.stage, status: lane.status, attempt: lane.attempt, reason: lane.blockedReason, pr: lane.pullRequest?.number, stages: (lane.stages ?? []).map(record => `${record.stage}:${record.status}`) }));
}

suite('ActionPlatform task engine', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('task memory records stage facts and feeds the retry prompt', async () => {
		const saved = new Map<string, IMemoryState>();
		const memory: IMemoryPort = { load: async id => saved.get(id), save: async (id, state) => { saved.set(id, state); } };
		const h = harness(makeTask(), { tests: [1, 0], memory });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		const texts = (saved.get('T-1')?.facts ?? []).map(fact => fact.text);

		assert.deepStrictEqual({
			first: [h.prompts[0].includes('- api: worktree done (worktree)'), h.prompts[0].includes('tests failed')],
			retryHasMemory: h.prompts[1].includes('# Task memory\n\n- api: issue done (issue)') && h.prompts[1].includes('- api: tests failed: pnpm test exited with 1 (tests)'),
			facts: texts.filter(text => /failed|commit|pull request/.test(text)),
		}, {
			first: [true, false],
			retryHasMemory: true,
			facts: ['api: tests failed: pnpm test exited with 1', 'api: commit sha0 feat: add health endpoint', 'api: pull request https://git/pr/7'],
		});
	});

	test('auto route picks the cheapest fitting model only when enabled and records the choice', async () => {
		const routed = harness(makeTask(), { autoRoute: true });
		const manual = harness(makeTask());

		await routed.engine.runLane('T-1', 'api', CancellationToken.None);
		await manual.engine.runLane('T-1', 'api', CancellationToken.None);
		[routed, manual].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([routed, manual].map(h => ({ provider: h.task.apps[0].provider, model: h.task.apps[0].model, events: h.events })), [
			{ provider: 'claude', model: 'haiku', events: ['api route Auto route: claude (haiku) for a low complexity task, estimated $0.0120 for 12000 briefing tokens.'] },
			{ provider: 'claude', model: undefined, events: [] },
		]);
	});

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
				'push api feature/add-a-health-endpoint pr=false',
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
				'push api feature/12-add-a-health-endpoint pr=false',
			],
			lanes: [{ stage: LaneStage.Review, status: 'done', attempt: 0, reason: undefined, pr: 7, stages: ['issue:done', 'worktree:done', 'agent:done', 'tests:done', 'quality:done', 'commit:done', 'push:done', 'pullRequest:done', 'ci:done'] }],
			state: TaskState.ReadyForReview,
			branch: 'feature/12-add-a-health-endpoint',
			updates: 1,
			usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 0, costEstimate: undefined },
		});
	});

	test('a resumed lane skips checkpointed stages while the inputs are unchanged', async () => {
		const saved = new Map<string, ICheckpoint>();
		const checkpoints: ICheckpointPort = { load: async (_id, stage) => saved.get(stage), save: async checkpoint => { saved.set(checkpoint.stage, checkpoint); } };
		const head = { sha: 'sha0' };
		const h = harness(makeTask(), { checkpoints, head });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		await h.engine.setLane('T-1', 'api', lane => ({ ...lane, stage: LaneStage.Tests, stages: [] }));
		h.calls.length = 0;
		await h.engine.runLane('T-1', 'api', CancellationToken.None);

		const skipped = { calls: [...h.calls], skipped: (h.task.apps[0].stages ?? []).filter(record => record.input === CHECKPOINT_SKIPPED).map(record => record.stage) };

		head.sha = 'sha9';
		await h.engine.setLane('T-1', 'api', lane => ({ ...lane, stage: LaneStage.Tests, stages: [] }));
		h.calls.length = 0;
		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({ saved: [...saved.keys()].sort(), skipped, changed: { calls: h.calls, status: h.task.apps[0].status } }, {
			saved: [LaneStage.Quality, LaneStage.Tests].sort(),
			skipped: { calls: ['push api feature/12-add-a-health-endpoint pr=false'], skipped: [LaneStage.Tests, LaneStage.Quality] },
			changed: { calls: ['tests 0', 'push api feature/12-add-a-health-endpoint pr=false'], status: 'done' },
		});
	});

	test('checkpoints never skip the agent or CI stages', async () => {
		const loaded: string[] = [];
		const checkpoints: ICheckpointPort = {
			load: async (taskId, stage) => {
				loaded.push(stage);

				return { taskId, stage, inputHash: 'any', state: { next: LaneStage.Tests, output: '' }, savedAt: 1 };
			},
			save: async () => undefined,
		};
		const h = harness(makeTask(), { checkpoints });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		await h.engine.setLane('T-1', 'api', lane => ({ ...lane, stage: LaneStage.Agent, stages: [] }));
		h.calls.length = 0;
		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({ agent: h.calls.filter(call => call.startsWith('agent')).length, loaded: [...new Set(loaded)].sort(), skipped: (h.task.apps[0].stages ?? []).filter(record => record.input === CHECKPOINT_SKIPPED).length }, {
			agent: 1,
			loaded: [LaneStage.Quality, LaneStage.Tests].sort(),
			skipped: 0,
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
			always.calls.includes('push api feature/12-add-a-health-endpoint pr=false'),
		], [
			['done', 1, 2],
			['blocked', 6, 7, 'Tests still failing after 6 automatic retries', TaskState.Blocked],
			false,
		]);
	});

	test('quality checks run before the commit and a failure goes back to the agent', async () => {
		const clean = harness(makeTask(), { quality: { commands: [['pnpm', 'run', 'lint']], codes: [0] } });
		const failing = harness(makeTask(), { quality: { commands: [['pnpm', 'run', 'lint']], codes: [1, 0] } });

		await clean.engine.runLane('T-1', 'api', CancellationToken.None);
		await failing.engine.runLane('T-1', 'api', CancellationToken.None);
		[clean, failing].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([clean, failing].map(h => [laneSummary(h.task)[0].status, laneSummary(h.task)[0].attempt, h.calls.filter(call => call.startsWith('quality')), h.calls.filter(call => call.startsWith('agent')).length]), [
			['done', 0, ['quality pnpm run lint 0'], 1],
			['done', 1, ['quality pnpm run lint 1', 'quality pnpm run lint 0'], 2],
		]);
	});

	test('the automatic review passes, or fixes and runs the pipeline again, or blocks', async () => {
		const pass = harness(makeTask(), { autoReview: true });
		const fixed = harness(makeTask(), { autoReview: true, reviews: ['REVIEW_RESULT: FIXED null check added'] });
		const blocked = harness(makeTask(), { autoReview: true, reviews: ['REVIEW_RESULT: BLOCKED needs a product decision'] });

		for (const h of [pass, fixed, blocked]) {
			await h.engine.runLane('T-1', 'api', CancellationToken.None);
			h.engine.dispose();
		}

		assert.deepStrictEqual([pass, fixed, blocked].map(h => [laneSummary(h.task)[0].stage, laneSummary(h.task)[0].status, laneSummary(h.task)[0].reason, h.calls.filter(call => call.endsWith('review')).length, h.calls.filter(call => call.startsWith('push')).length]), [
			[LaneStage.Review, 'done', undefined, 1, 1],
			[LaneStage.Review, 'done', undefined, 2, 2],
			[LaneStage.AutoReview, 'blocked', 'The automatic review needs a decision: needs a product decision', 1, 1],
		]);
	});

	test('automatic delivery releases and deploys to dev, merges, then releases and deploys to production, and stops at the failing step', async () => {
		const ok = harness(makeTask(), { autoReview: true, deploy: { scope: 'dev' } });
		const refused = harness(makeTask(), { deploy: { scope: 'dev', failOn: 'merge' } });
		const off = harness(makeTask(), { deploy: undefined });

		for (const h of [ok, refused, off]) {
			await h.engine.runLane('T-1', 'api', CancellationToken.None);
			h.engine.dispose();
		}

		assert.deepStrictEqual([ok, refused, off].map(h => [laneSummary(h.task)[0].stage, h.calls.filter(call => call.startsWith('cli'))]), [
			[LaneStage.Merged, ['cli releases create', 'cli releases notes', 'cli deployments create', 'cli deployments wait', 'cli merge', 'cli releases create', 'cli releases notes', 'cli deployments create', 'cli deployments wait', 'cli issue']],
			[LaneStage.Merge, ['cli releases create', 'cli releases notes', 'cli deployments create', 'cli deployments wait', 'cli merge', 'cli merge', 'cli merge', 'cli merge', 'cli merge', 'cli merge', 'cli merge']],
			[LaneStage.Review, []],
		]);
	});

	test('a pipeline preset stops before its stage and a gate waits for approval', async () => {
		const withPipeline = (pipeline: ITask['pipeline']) => harness({ ...makeTask(), pipeline }, { autoReview: true, deploy: { scope: 'dev' } });
		const testRelease = withPipeline({ preset: 'testRelease' });
		const pullRequest = withPipeline({ preset: 'pullRequest' });
		const agentOnly = withPipeline({ preset: 'agentOnly' });
		const gated = withPipeline({ preset: 'full', ask: [LaneStage.Merge] });

		for (const h of [testRelease, pullRequest, agentOnly, gated]) {
			await h.engine.runLane('T-1', 'api', CancellationToken.None);
		}

		const waiting = [laneSummary(gated.task)[0].stage, laneSummary(gated.task)[0].status];

		await gated.engine.approveGate('T-1', 'api');
		await gated.engine.runLane('T-1', 'api', CancellationToken.None);
		[testRelease, pullRequest, agentOnly, gated].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([testRelease, pullRequest, agentOnly].map(h => [laneSummary(h.task)[0].stage, laneSummary(h.task)[0].status]).concat([waiting, [laneSummary(gated.task)[0].stage, laneSummary(gated.task)[0].status]]), [
			[LaneStage.Merge, 'done'],
			[LaneStage.Review, 'done'],
			[LaneStage.Commit, 'done'],
			[LaneStage.Merge, 'waiting'],
			[LaneStage.Merged, 'done'],
		]);
	});

	test('an open pull request for the same issue stops a duplicate, and an agent that needs no change ends the lane', async () => {
		const duplicate = harness(makeTask(), { issuePullRequests: [{ number: 5, url: 'https://git/pr/5', draft: true, branch: 'feature/other' }] });
		const unchanged = harness(makeTask(), { commits: [], agentText: 'Already fixed in develop.\nNO_CHANGES_NEEDED: the method exists' });

		for (const h of [duplicate, unchanged]) {
			await h.engine.runLane('T-1', 'api', CancellationToken.None);
			h.engine.dispose();
		}

		assert.deepStrictEqual([
			duplicate.calls.filter(call => call.includes('pr=true')).length,
			laneSummary(unchanged.task)[0].stage,
			laneSummary(unchanged.task)[0].status,
		], [0, LaneStage.Merged, 'done']);
	});

	test('a deploy that the platform already started is followed instead of failing on a transient error', async () => {
		const started = harness(makeTask(), { autoReview: true, deploy: { scope: 'dev', failOn: 'deployments create', listing: '  amplify-prod 1.0.0 prod  running  platform  2026-12-15T01:21:00Z\n  amplify-dev 1.0.0-rc.1 dev  running  platform  2026-12-15T01:20:38Z' } });
		const absent = harness(makeTask(), { deploy: { scope: 'dev', failOn: 'deployments create', listing: '  amplify-dev 0.9.0 dev  success  platform  2026-12-15T01:20:38Z' } });

		for (const h of [started, absent]) {
			await h.engine.runLane('T-1', 'api', CancellationToken.None);
			h.engine.dispose();
		}

		assert.deepStrictEqual([started, absent].map(h => [laneSummary(h.task)[0].stage, h.calls.filter(call => call.startsWith('cli deployments'))]), [
			[LaneStage.Merged, ['cli deployments create', 'cli deployments list', 'cli deployments wait', 'cli deployments create', 'cli deployments list', 'cli deployments wait']],
			[LaneStage.DeployDev, ['cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list', 'cli deployments create', 'cli deployments list']],
		]);
	});

	test('CI failure feeds the fix prompt back and retries', async () => {
		const h = harness(makeTask(), { ci: ['failed', 'success'] });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([laneSummary(h.task)[0].status, laneSummary(h.task)[0].attempt, h.calls.filter(call => call.startsWith('push')).length, h.calls.filter(call => call.startsWith('agent')), h.task.apps[0].ci], ['done', 1, 2, ['agent api', 'agent api resume'], { runNumber: 2, status: 'success' }]);
	});

	test('a pull request merged while CI waits moves the lane to merged without CI or review', async () => {
		const h = harness(makeTask(), { ci: ['running'], autoReview: true, pullRequestStates: [{ state: 'open' }, { state: 'open' }, { state: 'merged' }] });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		const lane = laneSummary(h.task)[0];

		assert.deepStrictEqual({ stage: lane.stage, status: lane.status, tail: lane.stages.slice(-2), agents: h.calls.filter(call => call.startsWith('agent')), events: h.events.filter(event => event.includes('reconcile')) }, {
			stage: LaneStage.Merged,
			status: 'done',
			tail: ['pullRequest:done', 'ci:done'],
			agents: ['agent api'],
			events: ['api reconcile Pull request #7 is already merged: ci is skipped and the lane moves to merged.'],
		});
	});

	test('a pull request closed without merging is handed to the agent instead of waiting', async () => {
		const h = harness(makeTask(), { pullRequestStates: [{ state: 'closed' }, { state: 'open' }] });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([laneSummary(h.task)[0].status, laneSummary(h.task)[0].attempt, h.prompts.filter(prompt => prompt.includes('was closed without being merged')).length], ['done', 1, 1]);
	});

	test('a stalled CI wait is analyzed by the agent once, then blocks at the retry cap or when the agent needs the developer', async () => {
		const capped = harness(makeTask(), { ci: ['running'], maxRetries: 1, pullRequestStates: [{ state: 'open' }] });
		const needsUser = harness(makeTask(), { ci: ['running'], agentText: 'Done\nNEEDS_USER: approve the workflow run', pullRequestStates: [{ state: 'open' }] });

		await capped.engine.runLane('T-1', 'api', CancellationToken.None);
		await needsUser.engine.runLane('T-1', 'api', CancellationToken.None);
		[capped, needsUser].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([capped, needsUser].map(h => ({
			status: h.task.apps[0].status,
			attempt: h.task.apps[0].attempt,
			reason: h.task.apps[0].blockedReason?.split('\n')[0],
			analyses: h.prompts.filter(prompt => prompt.includes('# Stuck stage analysis')).length,
			events: h.events.filter(event => event.includes(' analysis ')).length,
		})), [
			{ status: 'blocked', attempt: 1, reason: '# Stuck stage analysis', analyses: 1, events: 2 },
			{ status: 'blocked', attempt: 1, reason: 'The agent needs you at ci: approve the workflow run', analyses: 1, events: 2 },
		]);
	});

	test('AI attribution is stripped from messages and the head commit is amended', async () => {
		const message = 'feat: add health\n\nBody\n\n\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n';
		const amended: string[] = [];
		const h = harness(makeTask(), { headMessage: { text: message, amended } });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({
			amended,
			plain: stripAiAttribution('fix: x\n\nGenerated with Claude Code\nCo-Authored-By: Bob <b@x.io>\n\n'),
		}, {
			amended: ['feat: add health\n\nBody'],
			plain: 'fix: x\n\nCo-Authored-By: Bob <b@x.io>',
		});
	});

	test('retry feedback is optimized and keeps the error line', async () => {
		const lines = Array.from({ length: 150 }, (_, index) => index === 80 ? 'Error: expected 200 got 500' : `pass ${index}`);
		const h = harness(makeTask(), { tests: [1, 0], testOutput: lines.join('\n') });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		const retry = h.prompts[1];

		assert.deepStrictEqual([h.prompts.length, retry.includes('Error: expected 200 got 500'), retry.includes('[49 lines omitted]'), retry.includes('pass 60\n'), retry.includes('pass 149')], [2, true, true, false, true]);
	});

	test('an agent failure names the denied tool and skips hook noise', async () => {
		const denied = harness(makeTask(), { agentFailure: { denied: { id: '1', name: 'Bash', input: { command: './node_modules/.bin/jest' } }, lastLines: ['{"type":"system","subtype":"hook_started"}'] } });
		const noisy = harness(makeTask(), { agentFailure: { lastLines: ['{"type":"system","subtype":"hook_started"}', 'boom'] } });

		await denied.engine.runLane('T-1', 'api', CancellationToken.None);
		await noisy.engine.runLane('T-1', 'api', CancellationToken.None);
		[denied, noisy].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([denied, noisy].map(h => laneSummary(h.task)[0].reason), [
			'The agent failed: permission for Bash was not granted (./node_modules/.bin/jest). Allow it and retry, or set the permission policy to allowAll.',
			'The agent failed: boom',
		]);
	});

	test('dependencies are installed in the worktree before the agent runs', async () => {
		const installs: string[] = [];
		const h = harness(makeTask(), { installCommand: ['npm', 'ci'], installs });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([installs, h.calls.indexOf('install npm ci') < h.calls.findIndex(call => call.startsWith('agent'))], [['npm ci'], true]);
		assert.deepStrictEqual([
			detectInstallCommand({ packageJson: '{}', lockfiles: [], packageLock: true, nodeModules: false }),
			detectInstallCommand({ packageJson: '{}', lockfiles: ['pnpm-lock.yaml'], packageLock: false, nodeModules: false }),
			detectInstallCommand({ packageJson: '{}', lockfiles: [], packageLock: false, nodeModules: true }),
			detectInstallCommand({ lockfiles: [], packageLock: false, nodeModules: false }),
		], [['npm', 'ci'], ['pnpm', 'install', '--frozen-lockfile'], undefined, undefined]);
	});

	test('the token budget warns, then stops new agent runs and blocks the lane', async () => {
		const warned = harness(makeTask(), { tests: [1, 0], tokenBudget: 18 });
		const stopped = harness(makeTask(), { tests: [1], tokenBudget: 10 });

		await warned.engine.runLane('T-1', 'api', CancellationToken.None);
		await stopped.engine.runLane('T-1', 'api', CancellationToken.None);
		[warned, stopped].forEach(h => h.engine.dispose());

		assert.deepStrictEqual([warned, stopped].map(h => [laneSummary(h.task)[0].status, laneSummary(h.task)[0].reason, h.calls.filter(call => call.startsWith('agent')).length, h.warnings]), [
			['done', undefined, 2, ['The task used 15 of its 18 token budget.']],
			['blocked', 'The task reached its token budget (15 of 10 tokens). Raise actionPlatform.tasks.tokenBudget to continue.', 1, []],
		]);
	});

	test('the execution guard warns on repeated steps, stops at five and blocks the lane', async () => {
		let steps: readonly IGuardStep[] = [];
		const actions: string[] = [];

		for (let index = 0; index < 5; index++) {
			const result = guardEvent(steps, { kind: 'toolCall', call: { id: String(index), name: 'Bash', input: { command: 'pnpm test' } } });

			steps = result.steps;
			actions.push(result.decision.action);
		}

		const h = harness(makeTask(), { guardStopped: 'loop: command "pnpm test" repeated 5 times' });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([actions, laneSummary(h.task)[0].status, laneSummary(h.task)[0].reason], [
			['continue', 'continue', 'warn', 'warn', 'stop'],
			'blocked',
			'The execution guard stopped the agent: loop: command "pnpm test" repeated 5 times',
		]);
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

		assert.deepStrictEqual([h.calls, laneSummary(h.task)[0].pr, twoApps.calls.filter(call => call === 'createIssue').length, twoApps.task.state], [['fetch develop'], 7, 1, TaskState.ReadyForReview]);
	});

	test('a lane waits for its dependency, never heals, and starts once the dependency is merged', async () => {
		const initial = makeTask(['api', 'web']);
		const h = harness({ ...initial, apps: [initial.apps[0], { ...initial.apps[1], after: { appKey: 'api' } }] });

		await h.engine.runLane('T-1', 'web', CancellationToken.None);

		const waiting = { lane: laneSummary(h.task)[1], calls: [...h.calls], state: h.task.state, ready: lanesReadyToStart([h.task]) };

		await h.engine.setLane('T-1', 'api', lane => ({ ...lane, stage: LaneStage.Merged, status: 'done' }));

		const ready = lanesReadyToStart([h.task]);

		await h.engine.runLane('T-1', 'web', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual({ waiting, ready, after: { stage: h.task.apps[1].stage, wait: h.task.apps[1].dependencyWait } }, {
			waiting: { lane: { stage: LaneStage.Draft, status: 'blocked', attempt: 0, reason: 'Waiting for api merged', pr: undefined, stages: [] }, calls: [], state: TaskState.Running, ready: [] },
			ready: [{ taskId: 'T-1', appId: 'web' }],
			after: { stage: LaneStage.Review, wait: undefined },
		});
	});

	test('the initiative briefing reaches the agent prompt', async () => {
		const initiative = { id: 'I-1', name: 'Billing v2', description: 'Move billing.', organizationId: 'o', projectId: 'p', contextNotes: [{ id: 'n', title: 'Contract', body: 'Use cents.' }], contextFiles: [], createdAt: 1, updatedAt: 1, archived: false };
		const h = harness({ ...makeTask(), initiativeId: 'I-1' }, { initiative: task => ({ initiative, tasks: [task] }) });

		await h.engine.runLane('T-1', 'api', CancellationToken.None);
		h.engine.dispose();

		assert.deepStrictEqual([h.prompts[0].includes('# Initiative: Billing v2'), h.prompts[0].includes('Use cents.')], [true, true]);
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
