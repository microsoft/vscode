/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';

interface IStep {
	readonly id?: string;
	readonly name?: string;
	readonly if?: string;
	readonly uses?: string;
	readonly env?: Record<string, string>;
	readonly with?: Record<string, string>;
}

interface IJob {
	readonly if?: string;
	readonly environment?: unknown;
	readonly permissions?: Record<string, string>;
	readonly steps?: readonly IStep[];
}

interface ILock {
	readonly permissions: Record<string, string>;
	readonly concurrency: { readonly group: string };
	readonly jobs: Record<string, IJob>;
}

const lock = load(readFileSync(new URL('../../../.github/workflows/build-fix.lock.yml', import.meta.url), 'utf8')) as ILock;

const handlers = JSON.parse(lock.jobs.safe_outputs.steps!.find(step => step.id === 'process_safe_outputs')!.env!.GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG);

/** Whether gh-aw would publish a change to the file: its allowed files match it, git doesn't cut it from the patch, and it isn't a protected file. */
function publishable(file: string): boolean {
	const pullRequest = handlers.create_pull_request;
	// gh-aw's glob: `**` matches across folders, `*` within one.
	const allowed = (pullRequest.allowed_files as string[]).some(glob => new RegExp(`^${glob.replace(/\./g, '\\.').replace(/\*\*|\*/g, wildcard => wildcard === '**' ? '.*' : '[^/]*')}$`).test(file));
	// git's `:(exclude)` pathspec, where `*` also matches `/`.
	const excluded = ((pullRequest.excluded_files ?? []) as string[]).some(pattern => new RegExp(`^${pattern.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`).test(file));
	const protectedFile = (pullRequest.protected_files as string[]).includes(path.posix.basename(file)) || /^\.[^/]*\//.test(file);
	return allowed && !excluded && !protectedFile;
}

const gate = `github.event_name == 'workflow_dispatch' || github.event.label.name == '*build-fix'`;

interface IIssue {
	readonly number: number;
	readonly state: string;
	readonly labels: readonly (string | { readonly name: string })[];
	readonly user: { readonly login: string };
	readonly pull_request?: object;
}

interface ICandidate {
	readonly number: number;
	readonly body: string | null;
	readonly pull_request?: object;
}

/** Runs the check job's script against a fake repository and returns the issue number it accepts, if any. */
async function check(issue: IIssue, candidates: readonly ICandidate[] = []): Promise<{ issue?: string; notices: string[] }> {
	const script = lock.jobs.check.steps!.find(step => step.id === 'check')!.with!.script;
	const outputs: Record<string, string> = {};
	const notices: string[] = [];
	const permissions: Record<string, string> = { writer: 'write', maintainer: 'maintain', admin: 'admin', reader: 'read', 'some-app[bot]': 'none' };
	const listForRepo = Symbol('listForRepo');
	const github = {
		rest: {
			issues: {
				get: async ({ issue_number }: { issue_number: number }) => {
					assert.equal(issue_number, issue.number);
					return { data: issue };
				},
				listForRepo,
			},
			repos: {
				getCollaboratorPermissionLevel: async ({ username }: { username: string }) => {
					if (username === 'other-app[bot]' || username === 'outage') {
						throw Object.assign(new Error(username === 'outage' ? 'Server Error' : 'Not Found'), { status: username === 'outage' ? 502 : 404 });
					}
					return { data: { permission: permissions[username] ?? 'read' } };
				},
			},
		},
		paginate: async (method: symbol, parameters: Record<string, unknown>) => {
			assert.equal(method, listForRepo);
			assert.deepEqual({ state: parameters.state, labels: parameters.labels }, { state: 'open', labels: 'build-fix' });
			return candidates;
		},
	};
	const core = {
		setOutput: (name: string, value: string) => outputs[name] = value,
		notice: (message: string) => notices.push(message),
	};
	const context = { repo: { owner: 'microsoft', repo: 'vscode' } };
	const previous = process.env.ISSUE_NUMBER;
	process.env.ISSUE_NUMBER = String(issue.number);
	try {
		const AsyncFunction = Object.getPrototypeOf(async () => { }).constructor;
		await new AsyncFunction('github', 'context', 'core', script)(github, context, core);
	} finally {
		process.env.ISSUE_NUMBER = previous;
	}
	return { issue: outputs.issue_number, notices };
}

function issue(overrides: Partial<IIssue> = {}): IIssue {
	return { number: 123, state: 'open', labels: [{ name: '*build-fix' }, 'vscode-build'], user: { login: 'writer' }, ...overrides };
}

suite('Build fix workflow', () => {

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

	test('opens a protected draft pull request from the fork with the App tokens, and comments with the job token', () => {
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
		}, {
			draft: true,
			max: 1,
			labels: ['build-fix'],
			headRepo: 'microsoft/vscode-mirror',
			allowedRepos: ['microsoft/vscode-mirror'],
			token: '${{ steps.pr-opener-token.outputs.token }}',
			headToken: '${{ steps.fork-owner-token.outputs.token }}',
			fallbackAsIssue: false,
			protectedFiles: 'blocked',
			protectDotFolders: true,
		});
		assert.deepEqual(handlers.add_comment, { discussions: false, max: 1, target: '${{ needs.check.outputs.issue_number }}' });
		// Every pull request names its issue the same way, for a label event or a dispatch, so the check job finds it.
		assert.equal(pullRequest.auto_close_issue, false);
		assert.equal(pullRequest.body_footer, 'Fixes #${{ needs.check.outputs.issue_number }}');
	});

	test('publishes source, test and build code, but no file that defines dependencies or what installs run', () => {
		const files = execFileSync('git', ['ls-files'], { cwd: new URL('../../../', import.meta.url), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n').filter(Boolean);
		const dependencies = files.filter(file => /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.[cm]?js|\.npmrc|\.nvmrc|Cargo\.(toml|lock)|rust-toolchain(\.toml)?)$|^build\/checksums\/|^build\/setup-npm-registry\.ts$/.test(file));
		assert.ok(dependencies.some(file => file.endsWith('Cargo.lock')) && dependencies.some(file => file.endsWith('pnpm-workspace.yaml')));
		assert.deepEqual(dependencies.filter(publishable), []);
		// New dependency files in the allowed folders too, not only the ones that exist today.
		const added = ['cli/src/Cargo.toml', 'cli/src/build/Cargo.lock', 'cli/src/rust-toolchain', 'build/lib/rust-toolchain.toml', 'extensions/copilot/chat-lib/pnpm-workspace.yaml', 'extensions/git/src/.pnpmfile.cjs', 'scripts/.npmrc', 'src/vs/.nvmrc', 'src/vs/package.json', 'test/unit/pnpm-lock.yaml'];
		assert.ok(added.every(file => !files.includes(file)));
		assert.deepEqual(added.filter(publishable), []);
		// .github/ and the other dot folders, and the root files of the repository and of each extension.
		assert.deepEqual(files.filter(file => file.startsWith('.') || !file.includes('/') || /^extensions\/[^/]+\/[^/]+$/.test(file)).filter(publishable), []);
		for (const file of ['src/vs/base/common/strings.ts', 'test/unit/node/index.ts', 'scripts/test.sh', 'extensions/git/src/git.ts', 'cli/src/lib.rs', 'build/lib/compilation.ts', 'build/azure-pipelines/product-build.yml', 'build/gulpfile.vscode.ts', 'build/ripple/src/main.rs']) {
			assert.ok(files.includes(file) && publishable(file), file);
		}
	});

	test('starts for the *build-fix label only, one run per issue', () => {
		assert.equal(lock.jobs.check.if, gate);
		assert.deepEqual(lock.jobs.check.permissions, { issues: 'read', 'pull-requests': 'read' });
		assert.equal(lock.concurrency.group, `\${{ (${gate}) && format('build-fix-{0}', github.event.issue.number || inputs.issue) || format('build-fix-run-{0}', github.run_id) }}`);
		for (const job of ['activation', 'agent']) {
			assert.ok(lock.jobs[job].if?.includes(`needs.check.outputs.issue_number != ''`), job);
		}
	});

	test('accepts an open, labeled issue that someone with write access opened', async () => {
		for (const login of ['writer', 'maintainer', 'admin']) {
			assert.deepEqual(await check(issue({ user: { login } })), { issue: '123', notices: [] });
		}
		// Pull requests for other issues, and issues that mention it, are not fixes.
		assert.deepEqual(await check(issue(), [
			{ number: 1, pull_request: {}, body: 'Fixes #1234' },
			{ number: 2, pull_request: {}, body: 'Fixes microsoft/vscode-engineering#123' },
			{ number: 5, pull_request: {}, body: 'Fixes https://github.com/microsoft/vscode/issues/1234 and https://github.com/microsoft/vscode/pull/123' },
			{ number: 3, body: 'Fixes #123' },
			{ number: 4, pull_request: {}, body: null },
		]), { issue: '123', notices: [] });
	});

	test('skips pull requests, closed or unlabeled issues, other authors and issues with an open fix', async () => {
		const cases: Record<string, [IIssue, ICandidate[]]> = {
			'it is a pull request': [issue({ pull_request: {} }), []],
			'it is closed': [issue({ state: 'closed' }), []],
			'it does not have the *build-fix label': [issue({ labels: ['vscode-build'] }), []],
			'its author reader can\'t write to microsoft/vscode': [issue({ user: { login: 'reader' } }), []],
			'its author some-app[bot] can\'t write to microsoft/vscode': [issue({ user: { login: 'some-app[bot]' } }), []],
			'its author other-app[bot] can\'t write to microsoft/vscode': [issue({ user: { login: 'other-app[bot]' } }), []],
			'pull request #7 already fixes it': [issue(), [{ number: 7, pull_request: {}, body: 'Some text\n\nResolves #123.' }]],
			'pull request #8 already fixes it': [issue(), [{ number: 8, pull_request: {}, body: 'Fixes microsoft/vscode#123' }]],
			'pull request #9 already fixes it': [issue(), [{ number: 9, pull_request: {}, body: 'closes: https://github.com/microsoft/vscode/issues/123' }]],
			// A pull request that this workflow opened, with the footer it adds.
			'pull request #10 already fixes it': [issue(), [{ number: 10, pull_request: {}, body: `## Failure\n\nThe build broke.\n\n${handlers.create_pull_request.body_footer.replace('${{ needs.check.outputs.issue_number }}', '123')}\n` }]],
		};
		for (const [reason, [skipped, candidates]] of Object.entries(cases)) {
			assert.deepEqual(await check(skipped, candidates), { issue: undefined, notices: [`Not fixing #123: ${reason}.`] }, reason);
		}
		// When the permission can't be read, the job fails rather than guess.
		await assert.rejects(check(issue({ user: { login: 'outage' } })), /Server Error/);
	});
});
