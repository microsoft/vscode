/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';

interface IStep {
	readonly id?: string;
	readonly name?: string;
	readonly if?: string;
	readonly uses?: string;
	readonly run?: string;
	readonly env?: Record<string, string>;
	readonly with?: Record<string, string>;
}

interface IJob {
	readonly if?: string;
	readonly needs?: string | readonly string[];
	readonly environment?: unknown;
	readonly permissions?: Record<string, string>;
	readonly steps?: readonly IStep[];
}

interface ILock {
	readonly permissions: Record<string, string>;
	readonly concurrency: { readonly group: string };
	readonly jobs: Record<string, IJob>;
}

const lock = load(readFileSync(new URL('../../../.github/workflows/error-fix.lock.yml', import.meta.url), 'utf8')) as ILock;

const handlers = JSON.parse(lock.jobs.safe_outputs.steps!.find(step => step.id === 'process_safe_outputs')!.env!.GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG);

/** Whether gh-aw would publish a change to the file: its allowed files match it, and it isn't a protected file. */
function publishable(file: string): boolean {
	const pullRequest = handlers.create_pull_request;
	// gh-aw's glob: `**` matches across folders, `*` within one.
	const allowed = (pullRequest.allowed_files as string[]).some(glob => new RegExp(`^${glob.replace(/\./g, '\\.').replace(/\*\*|\*/g, wildcard => wildcard === '**' ? '.*' : '[^/]*')}$`).test(file));
	const protectedFile = (pullRequest.protected_files as string[]).includes(path.posix.basename(file)) || /^\.[^/]*\//.test(file);
	return allowed && !protectedFile;
}

const gate = `github.event_name == 'workflow_dispatch' || github.event.label.name == 'error-fix-ready'`;
const bot = 'vs-code-issue-moderation[bot]';
const base = 'a'.repeat(40);
const change = [
	'diff --git a/src/vs/editor/browser/widget.ts b/src/vs/editor/browser/widget.ts',
	'index 1234567..89abcde 100644',
	'--- a/src/vs/editor/browser/widget.ts',
	'+++ b/src/vs/editor/browser/widget.ts',
	'@@ -5,3 +5,3 @@ export function clamp(value: number, max: number): number {',
	' export function width(available: number): number {',
	'-\treturn available - 20;',
	'+\treturn Math.max(0, available - 20);',
	' }',
	'',
].join('\n');

/** The suggested-change comment as the automation renders it: the marker, then the change in a fence longer than any backtick run in it. */
function suggestion(diff = change, overrides: { readonly sha256?: string; readonly fence?: string; readonly extra?: string } = {}): string {
	const sha256 = overrides.sha256 ?? createHash('sha256').update(diff, 'utf8').digest('hex');
	const fence = overrides.fence ?? '```';
	return [`<!-- vscode-engineering-automations:error-fix v=1 base=${base} sha256=${sha256} -->`, '### Suggested fix', '', '**Change**', '', `${fence}diff`, `${diff}${fence}`, overrides.extra ?? '', '**Checks**: passed'].join('\n');
}

interface IIssue {
	readonly number: number;
	readonly state: string;
	readonly title?: string;
	readonly body?: string | null;
	readonly labels: readonly (string | { readonly name: string })[];
	readonly assignees?: readonly { readonly login: string }[];
	readonly pull_request?: object;
}

interface IComment {
	readonly body: string;
	readonly user: { readonly login: string; readonly type: string };
	readonly performed_via_github_app?: { readonly slug: string } | null;
}

interface IRepository {
	readonly issue: IIssue;
	readonly events?: readonly object[];
	readonly comments?: readonly IComment[];
	readonly candidates?: readonly { readonly number: number; readonly body: string | null; readonly pull_request?: object }[];
}

function comment(body = suggestion(), login = bot, slug: string | null = 'vs-code-issue-moderation'): IComment {
	return { body, user: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' }, performed_via_github_app: slug ? { slug } : null };
}

function repository(overrides: Partial<IRepository> = {}): IRepository {
	return {
		issue: { number: 123, state: 'open', title: 'Invalid range', body: 'The stack.', labels: ['bug', { name: 'error-telemetry' }, { name: 'error-fix-ready' }], assignees: [{ login: 'owner' }] },
		events: [{ event: 'labeled', label: { name: 'error-fix-ready' }, actor: { login: bot, type: 'Bot' } }],
		comments: [comment('A person wrote this.', 'someone'), comment()],
		candidates: [],
		...overrides,
	};
}

/** Runs a github-script step of the lock against a fake repository, the way actions/github-script calls it. */
async function runScript(script: string, github: object, env: Record<string, string>): Promise<{ outputs: Record<string, string>; notices: string[]; failure?: string }> {
	const outputs: Record<string, string> = {};
	const notices: string[] = [];
	let failure: string | undefined;
	const core = {
		setOutput: (name: string, value: string) => outputs[name] = value,
		notice: (message: string) => notices.push(message),
		setFailed: (message: string) => failure = message,
	};
	const context = { repo: { owner: 'microsoft', repo: 'vscode' } };
	const previous = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
	Object.assign(process.env, env);
	try {
		const AsyncFunction = Object.getPrototypeOf(async () => { }).constructor;
		await new AsyncFunction('github', 'context', 'core', 'require', script)(github, context, core, createRequire(import.meta.url));
	} finally {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	}
	return { outputs, notices, failure };
}

async function check(repo: IRepository) {
	const script = lock.jobs.check.steps!.find(step => step.id === 'check')!.with!.script;
	const listEvents = Symbol('listEvents');
	const listComments = Symbol('listComments');
	const listForRepo = Symbol('listForRepo');
	const github = {
		rest: {
			issues: {
				get: async ({ issue_number }: { issue_number: number }) => {
					assert.equal(issue_number, repo.issue.number);
					return { data: repo.issue };
				},
				listEvents,
				listComments,
				listForRepo,
			},
		},
		paginate: async (method: symbol, parameters: Record<string, unknown>) => {
			if (method === listForRepo) {
				assert.deepEqual({ state: parameters.state, labels: parameters.labels }, { state: 'open', labels: 'errors-fix' });
				return repo.candidates ?? [];
			}
			assert.equal(parameters.issue_number, repo.issue.number);
			return method === listEvents ? repo.events ?? [] : repo.comments ?? [];
		},
	};
	return runScript(script, github, { ISSUE_NUMBER: String(repo.issue.number) });
}

interface IPull {
	readonly user: { readonly login: string };
	readonly head: { readonly sha: string; readonly repo: { readonly full_name: string } };
	readonly base: { readonly ref: string };
	readonly state: string;
	readonly draft: boolean;
	readonly body: string;
}

const head = 'c'.repeat(40);

function followUpStep(): IStep {
	return lock.jobs.follow_up.steps!.find(step => step.uses?.startsWith('actions/github-script@'))!;
}

function pull(overrides: Partial<IPull> = {}): IPull {
	return {
		user: { login: 'vs-code-pr-opener[bot]' },
		head: { sha: head, repo: { full_name: 'microsoft/vscode-mirror' } },
		base: { ref: 'main' },
		state: 'open',
		draft: true,
		body: '## Error\n\nIt throws.\n\nFixes #123',
		...overrides,
	};
}

async function followUp(pr: IPull, files: readonly object[], env: Record<string, string> = {}) {
	const script = followUpStep().with!.script;
	const listFiles = Symbol('listFiles');
	const listRuns = Symbol('listRuns');
	const assigned: string[][] = [];
	const approved: number[] = [];
	const runs = [
		{ id: 1, head_sha: head, head_repository: { full_name: 'microsoft/vscode-mirror' }, conclusion: 'action_required' },
		{ id: 2, head_sha: head, head_repository: { full_name: 'microsoft/vscode-mirror' }, conclusion: 'action_required' },
		{ id: 3, head_sha: head, head_repository: { full_name: 'microsoft/vscode-mirror' }, conclusion: 'success' },
		{ id: 4, head_sha: 'd'.repeat(40), head_repository: { full_name: 'microsoft/vscode-mirror' }, conclusion: 'action_required' },
		{ id: 5, head_sha: head, head_repository: { full_name: 'someone/vscode' }, conclusion: 'action_required' },
	];
	const github = {
		rest: {
			pulls: { get: async () => ({ data: pr }), listFiles },
			issues: { addAssignees: async ({ assignees }: { assignees: string[] }) => void assigned.push(assignees) },
			actions: {
				listWorkflowRunsForRepo: listRuns,
				approveWorkflowRun: async ({ run_id }: { run_id: number }) => void approved.push(run_id),
			},
		},
		paginate: async (method: symbol, parameters: Record<string, unknown>) => {
			if (method === listRuns) {
				assert.deepEqual({ head_sha: parameters.head_sha, event: parameters.event }, { head_sha: head, event: 'pull_request' });
				return runs;
			}
			return files;
		},
	};
	// The script waits for the runs to appear; the test doesn't.
	const setTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((callback: () => void) => setTimeout(callback, 0)) as typeof globalThis.setTimeout;
	try {
		const result = await runScript(script, github, { PR_NUMBER: '456', ISSUE_NUMBER: '123', ASSIGNEE: 'owner', APPROVE_CI: '', ...env });
		return { ...result, assigned, approved };
	} finally {
		globalThis.setTimeout = setTimeout;
	}
}

suite('Error fix workflow', () => {

	test('keeps the App keys and write access to the jobs that need them', () => {
		// A job without its own permissions gets none, rather than the repository's default token permissions.
		assert.deepEqual(lock.permissions, {});
		const writes = Object.fromEntries(Object.entries(lock.jobs).map(([name, job]) => [name, Object.entries(job.permissions ?? {}).filter(([, access]) => access === 'write').map(([scope]) => scope)]));
		assert.deepEqual(writes, {
			// gh-aw's activation job, which runs no repository or agent code, mints OIDC tokens for its own checks.
			activation: ['id-token'],
			agent: ['copilot-requests'],
			check: [],
			conclusion: [],
			detection: ['copilot-requests'],
			// Assigns the owner to the pull request and, when the repository allows it, approves its runs.
			follow_up: ['actions', 'pull-requests'],
			pre_activation: [],
			// The comment on the issue. The App tokens push the branch and open the pull request.
			safe_outputs: ['issues'],
		});
		assert.deepEqual(lock.jobs.conclusion.permissions, { actions: 'read' });
		assert.deepEqual(lock.jobs.safe_outputs.permissions, { contents: 'read', issues: 'write' });

		// Only the two token steps of safe_outputs read the keys, and only when the agent proposes a pull request.
		for (const [name, job] of Object.entries(lock.jobs)) {
			const readers = (job.steps ?? []).filter(step => JSON.stringify(step).includes('VS_CODE_')).map(step => step.id);
			assert.deepEqual(readers, name === 'safe_outputs' ? ['pr-opener-token', 'fork-owner-token'] : [], name);
		}
		assert.equal(lock.jobs.agent.environment, undefined);
		assert.equal(lock.jobs.follow_up.environment, undefined);
		assert.deepEqual(lock.jobs.safe_outputs.environment, { name: 'agent-prs', deployment: false });
		const tokenStep = (id: string) => lock.jobs.safe_outputs.steps!.find(step => step.id === id)!;
		for (const id of ['pr-opener-token', 'fork-owner-token']) {
			assert.equal(tokenStep(id).uses, 'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc');
			assert.equal(tokenStep(id).if, `contains(needs.agent.outputs.output_types, 'create_pull_request')`);
		}
		assert.deepEqual(tokenStep('pr-opener-token').with, {
			'client-id': 'Iv23ct6Mgog3QzCQH6Xn',
			'private-key': '${{ secrets.VS_CODE_PR_OPENER_KEY }}',
			owner: 'microsoft',
			repositories: 'vscode,vscode-mirror',
			'permission-pull-requests': 'write',
		});
		assert.deepEqual(tokenStep('fork-owner-token').with, {
			'client-id': 'Iv23ctrXPBdTpmbuXHFu',
			'private-key': '${{ secrets.VS_CODE_FORK_OWNER_KEY }}',
			owner: 'microsoft',
			repositories: 'vscode-mirror',
			'permission-contents': 'write',
			'permission-workflows': 'write',
		});
	});

	test('opens a protected draft pull request from the fork that changes only src/vs, and comments with the job token', () => {
		const steps = lock.jobs.safe_outputs.steps!;
		const processStep = steps.find(step => step.id === 'process_safe_outputs')!;
		assert.ok(steps.indexOf(processStep) > steps.findIndex(step => step.id === 'fork-owner-token'));
		assert.equal(processStep.with!['github-token'], '${{ secrets.GITHUB_TOKEN }}');
		assert.deepEqual(Object.keys(handlers).filter(name => !name.startsWith('report_') && name !== 'noop').sort(), ['add_comment', 'create_pull_request']);
		const pullRequest = handlers.create_pull_request;
		assert.deepEqual({
			draft: pullRequest.draft,
			max: pullRequest.max,
			labels: pullRequest.labels,
			headRepo: pullRequest['head-repo'],
			allowedRepos: pullRequest.allowed_repos,
			token: pullRequest['github-token'],
			headToken: pullRequest['head-github-token'],
			fallbackAsIssue: pullRequest.fallback_as_issue,
			protectedFiles: pullRequest.protected_files_policy,
			protectDotFolders: pullRequest.protect_top_level_dot_folders,
			allowedFiles: pullRequest.allowed_files,
		}, {
			draft: true,
			max: 1,
			labels: ['errors-fix'],
			headRepo: 'microsoft/vscode-mirror',
			allowedRepos: ['microsoft/vscode-mirror'],
			token: '${{ steps.pr-opener-token.outputs.token }}',
			headToken: '${{ steps.fork-owner-token.outputs.token }}',
			fallbackAsIssue: false,
			protectedFiles: 'blocked',
			protectDotFolders: true,
			allowedFiles: ['src/vs/**'],
		});
		assert.deepEqual(handlers.add_comment, { discussions: false, max: 1, target: '${{ needs.check.outputs.issue_number }}' });
		// Every pull request names its issue the same way, so the check job finds it and follow_up checks it.
		assert.equal(pullRequest.auto_close_issue, false);
		assert.equal(pullRequest.body_footer, 'Fixes #${{ needs.check.outputs.issue_number }}');

		const files = execFileSync('git', ['ls-files'], { cwd: new URL('../../../', import.meta.url), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n').filter(Boolean);
		assert.deepEqual(files.filter(publishable).filter(file => !file.startsWith('src/vs/')), []);
		assert.ok(publishable('src/vs/base/common/strings.ts'));
	});

	test('starts for the error-fix-ready label only, from the automation, one run per issue', () => {
		assert.equal(lock.jobs.check.if, gate);
		assert.deepEqual(lock.jobs.check.permissions, { issues: 'read', 'pull-requests': 'read' });
		assert.equal(lock.concurrency.group, `\${{ (${gate}) && format('error-fix-{0}', github.event.issue.number || inputs.issue) || format('error-fix-run-{0}', github.run_id) }}`);
		for (const job of ['activation', 'agent']) {
			assert.ok(lock.jobs[job].if?.includes(`needs.check.outputs.issue_number != ''`), job);
		}
		assert.ok(lock.jobs.pre_activation.steps!.some(step => step.env?.GH_AW_ALLOWED_BOTS === bot));
	});

	test('passes the verified change to the agent job, and checks its hash again before applying it', async () => {
		const result = await check(repository());
		assert.deepEqual(result.notices, []);
		assert.deepEqual({ ...result.outputs, diff_b64: undefined, issue_b64: undefined }, {
			issue_number: '123',
			base,
			sha256: createHash('sha256').update(change, 'utf8').digest('hex'),
			diff_b64: undefined,
			issue_b64: undefined,
			assignee: 'owner',
		});
		assert.equal(Buffer.from(result.outputs.diff_b64, 'base64').toString('utf8'), change);

		const apply = lock.jobs.agent.steps!.find(step => step.name === 'Apply the suggested change')!;
		assert.deepEqual(apply.env, {
			DIFF_B64: '${{ needs.check.outputs.diff_b64 }}',
			DIFF_SHA256: '${{ needs.check.outputs.sha256 }}',
			BASE: '${{ needs.check.outputs.base }}',
			ISSUE: '${{ needs.check.outputs.issue_number }}',
			ISSUE_B64: '${{ needs.check.outputs.issue_b64 }}',
		});
		assert.ok(apply.run!.includes('sha256sum -c -'));
		// No output reaches the script except through the environment.
		assert.ok(!apply.run!.includes('${{'));
		assert.equal(Buffer.from(result.outputs.issue_b64, 'base64').toString('utf8'), '# Invalid range\n\nThe stack.\n');
	});

	test('takes a change whose fence is longer because of backticks in it, and a body GitHub stored with CRLF', async () => {
		const diff = change.replace('+\treturn Math.max(0, available - 20);', '+\treturn Math.max(0, available - 20); // ```');
		assert.equal(Buffer.from((await check(repository({ comments: [comment(suggestion(diff, { fence: '````' }))] }))).outputs.diff_b64, 'base64').toString('utf8'), diff);
		assert.equal((await check(repository({ comments: [comment(suggestion().replace(/\n/g, '\r\n'))] }))).outputs.issue_number, '123');
	});

	test('skips anything but a checked change the automation posted and labeled', async () => {
		const other = suggestion(change.replaceAll('src/vs/editor/browser/widget.ts', 'build/lib/compilation.ts'));
		const cases: Record<string, IRepository> = {
			'it is a pull request': repository({ issue: { ...repository().issue, pull_request: {} } }),
			'it is closed': repository({ issue: { ...repository().issue, state: 'closed' } }),
			'it does not have the error-telemetry label': repository({ issue: { ...repository().issue, labels: ['error-fix-ready'] } }),
			'error-fix-ready was not added by vs-code-issue-moderation[bot]': repository({ events: [{ event: 'labeled', label: { name: 'error-fix-ready' }, actor: { login: 'writer', type: 'User' } }] }),
			'it has 0 suggested changes from vs-code-issue-moderation[bot], not 1': repository({ comments: [comment(suggestion(), 'someone-else[bot]', 'someone-else'), comment(suggestion(), 'writer', null)] }),
			'it has 2 suggested changes from vs-code-issue-moderation[bot], not 1': repository({ comments: [comment(), comment()] }),
			'its suggested change does not match the hash in its marker': repository({ comments: [comment(suggestion(change, { sha256: 'f'.repeat(64) }))] }),
			'its suggested change is malformed': repository({ comments: [comment(suggestion(change, { extra: '```diff\n+more\n```' }))] }),
			'its suggested change renames files or changes files outside src/vs': repository({ comments: [comment(other)] }),
			'pull request #7 already fixes it': repository({ candidates: [{ number: 7, pull_request: {}, body: `## Error\n\n${handlers.create_pull_request.body_footer.replace('${{ needs.check.outputs.issue_number }}', '123')}\n` }] }),
		};
		for (const [reason, repo] of Object.entries(cases)) {
			assert.deepEqual(await check(repo), { outputs: {}, notices: [`Not fixing #123: ${reason}.`], failure: undefined }, reason);
		}
	});

	test('assigns the owner to the pull request it opened, and approves its runs only when the repository allows it', async () => {
		const files = [{ filename: 'src/vs/editor/browser/widget.ts', status: 'modified' }];
		assert.equal(followUpStep().env!.APPROVE_CI, '${{ vars.ERROR_FIX_APPROVE_CI }}');
		assert.ok(lock.jobs.follow_up.if?.includes(`needs.safe_outputs.outputs.created_pr_number != ''`));

		const waiting = await followUp(pull(), files);
		assert.deepEqual({ assigned: waiting.assigned, approved: waiting.approved, failure: waiting.failure }, { assigned: [['owner']], approved: [], failure: undefined });

		// Only the runs of this head from the fork that wait for approval, each once.
		const approving = await followUp(pull(), files, { APPROVE_CI: 'true' });
		assert.deepEqual({ assigned: approving.assigned, approved: approving.approved }, { assigned: [['owner']], approved: [1, 2] });
	});

	test('approves nothing for a pull request that is not the one this run opened', async () => {
		const files = [{ filename: 'src/vs/editor/browser/widget.ts', status: 'modified' }];
		const cases: [IPull, readonly object[]][] = [
			[pull({ user: { login: 'someone' } }), files],
			[pull({ head: { sha: head, repo: { full_name: 'someone/vscode' } } }), files],
			[pull({ draft: false }), files],
			[pull({ body: 'Fixes #999' }), files],
			[pull(), [...files, { filename: '.github/workflows/pr.yml', status: 'modified' }]],
			[pull(), [{ filename: 'src/vs/editor/browser/widget.ts', status: 'removed' }]],
		];
		for (const [pr, prFiles] of cases) {
			const result = await followUp(pr, prFiles, { APPROVE_CI: 'true' });
			assert.ok(result.failure, JSON.stringify(pr));
			assert.deepEqual({ assigned: result.assigned, approved: result.approved }, { assigned: [], approved: [] });
		}
	});
});
