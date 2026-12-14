/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IQualityFiles {
	readonly packageJson?: string;
	readonly lockfiles: readonly string[];
	readonly goMod?: boolean;
	readonly cargo?: boolean;
	readonly makefile?: string;
}

const QUALITY_SCRIPTS: readonly string[] = ['lint', 'typecheck', 'type-check', 'check-types', 'format:check', 'prettier:check'];

/**
 * Commands that check code quality before a push: lint, type check and format check, only the ones the project defines.
 */
export function detectQualityCommands(files: IQualityFiles): string[][] {
	const commands: string[][] = [];

	if (files.packageJson) {
		try {
			const scripts = (JSON.parse(files.packageJson) as { scripts?: Record<string, unknown> }).scripts ?? {};
			const manager = files.lockfiles.includes('pnpm-lock.yaml') ? 'pnpm' : files.lockfiles.includes('yarn.lock') ? 'yarn' : files.lockfiles.includes('bun.lockb') ? 'bun' : 'npm';

			for (const name of QUALITY_SCRIPTS) {
				if (typeof scripts[name] === 'string') {
					commands.push(manager === 'npm' ? ['npm', 'run', name] : [manager, 'run', name]);
				}
			}
		} catch {
			return commands;
		}
	}

	if (files.goMod) {
		commands.push(['go', 'vet', './...']);
	}

	if (files.cargo) {
		commands.push(['cargo', 'clippy', '--all-targets']);
	}

	if (files.makefile) {
		for (const target of ['lint', 'typecheck']) {
			if (new RegExp(`^${target}:`, 'm').test(files.makefile)) {
				commands.push(['make', target]);
			}
		}
	}

	return commands;
}

export type ReviewVerdict = 'pass' | 'fixed' | 'blocked';

export interface IReviewResult {
	readonly verdict: ReviewVerdict;
	readonly summary: string;
}

/**
 * Prompt of the automatic review: the smart-review-pr procedure, run by the task agent on its own pull request.
 */
export function buildReviewPrompt(request: { readonly base: string; readonly branch: string; readonly pullRequest?: number; readonly issue?: number }): string {
	const target = request.pullRequest ? `pull request #${request.pullRequest}` : `branch ${request.branch}`;

	return [
		`# Automatic review of ${target}`,
		'',
		`Review everything this branch changes against \`${request.base}\`. First invoke the \`smart-review-pr\` skill with the Skill tool and follow it. When the skill does not exist in this environment, follow the method below, which is the same one. Make a todo list and track every step. Never ask for approval or confirmation: apply every needed fix yourself.`,
		'',
		'## Method',
		'',
		'1. Action Platform: when the `action-platform` MCP tools are available, run `gitflow_audit` for the branch name, base and commit messages, and fix what it reports.',
		'2. Eligibility: there are code changes worth reviewing.',
		`3. Context, in parallel: the paths of every CLAUDE.md in the repository root and in the changed directories; a summary of the diff (\`git diff ${request.base}...HEAD\`) and the commit messages; the structure of the change (clear title and description that say what and why, tests for new or changed behavior, no unrelated concerns mixed, no more than about 500 lines across unrelated concerns).`,
		'4. Analyse the diff in five independent passes:',
		'   - CLAUDE.md compliance: only explicit violations.',
		'   - Bugs, code quality and security. Correctness: inverted conditions, off-by-one, null and empty handling, race conditions, missing awaits, swallowed errors. Security (OWASP Top 10): injection, broken authentication, secrets in code, logs or errors, broken access control, XSS, insecure deserialization, SSRF, path traversal. Architecture: logic in the wrong layer, mixed concerns, circular dependencies, hardcoded config, dead code. Design: SOLID, DRY, KISS, god classes, magic numbers. Quality: misleading names, long functions, deep nesting. Performance: N+1 queries, missing pagination, blocking I/O in async code.',
		'   - Git history: `git blame` and recent commits of the touched files, for regressions that only make sense with that context.',
		'   - Earlier pull requests that touched the same files: comments raised there that also apply here.',
		'   - Code comments in the touched files that state invariants the change must respect.',
		'5. Score every finding from 0 to 100: 0 false positive or pre-existing, 25 uncertain or a style issue not in CLAUDE.md, 50 real but minor, 75 highly likely and important or explicit in CLAUDE.md, 100 confirmed and frequent. Discard everything below 75.',
		'6. Do not report: pre-existing issues, what a linter, compiler or type checker catches, nitpicks a senior engineer would skip, issues silenced by a lint-ignore comment, intentional changes that are the goal of the branch.',
		'7. Fix every finding that remains. Change the code, run the tests and the quality checks again, and commit with a Conventional Commit message, one commit per concern. Never commit on main, master or develop.',
		'8. When a pull request exists and `gh` is authenticated, update its description from `.github/PULL_REQUEST_TEMPLATE.md` (or a Description, Motivation and Context, Types of changes, Checklist layout) when it is incomplete, and apply only labels that already exist in the repository. Skip this silently when `gh` is not available.',
		'',
		'Do not post review comments to GitHub, do not push and do not add any AI attribution to commits or descriptions. The task engine pushes after you finish.',
		'',
		'Finish with exactly one line:',
		'- `REVIEW_RESULT: PASS` when nothing needed a change.',
		'- `REVIEW_RESULT: FIXED <one sentence>` when you committed fixes.',
		'- `REVIEW_RESULT: BLOCKED <one sentence>` only when a finding cannot be fixed without a human decision.',
	].join('\n');
}

export function parseReviewResult(text: string): IReviewResult | undefined {
	const matches = [...text.matchAll(/^\s*`?REVIEW_RESULT:\s*(?<verdict>PASS|FIXED|BLOCKED)\b[ \t]*(?<summary>[^`\n]*)/gm)];
	const last = matches[matches.length - 1];

	if (!last?.groups) {
		return undefined;
	}

	return { verdict: last.groups.verdict.toLowerCase() as ReviewVerdict, summary: last.groups.summary.trim() };
}

export type DeployVerdict = 'done' | 'blocked';

export interface IDeployResult {
	readonly verdict: DeployVerdict;
	readonly summary: string;
}

/**
 * Prompt of the automatic delivery: create a test release from the task branch, deploy it to the test scope, then merge the pull request, all through the platform tools.
 */
export function buildDeployPrompt(request: { readonly branch: string; readonly pullRequest?: number; readonly scope?: string; readonly app: string }): string {
	const target = request.pullRequest ? `pull request #${request.pullRequest}` : `the pull request of ${request.branch}`;

	return [
		`# Deliver ${request.app}`,
		'',
		'This delivery task lifts the earlier rule against pushing and merging yourself: you are authorized to run the release, merge and deploy tools below with dry_run=false. Follow the Action Platform workflow with its tools only. Never call the platform HTTP API, never push and never run a deploy command by hand. Never commit on main, master or develop.',
		'',
		`1. Git-flow: \`branches_audit\` for ${request.branch} and \`gitflow_audit\`. Fix what fails (rename, reword commits, rebase on the base branch) and push with \`branches_push\`.`,
		`2. \`apps_sync\` for ${request.app}.`,
		`3. Test release: create a test version from the current branch ${request.branch}, never from main. \`releases_create\` with \`branch=${request.branch}\` as a dry run, then with \`dry_run=false\`, then \`releases_notes\`. Merging comes later; the branch must still exist.`,
		`4. Deploy the test release to ${request.scope ? `the test scope \`${request.scope}\`` : 'the platform\'s test scope (the non-production scope from `scopes_list`)'} only: \`releases_readiness\` for that scope, then \`deployments_create\` as a dry run, then with \`dry_run=false\` and \`background=true\`, and follow it with \`deployments_wait\` until it finishes. On a failed deployment use \`deployments_logs\`, fix the cause, push, create a new test release and retry; \`deployments_rollback\` only when the scope is broken. Do not touch production yet.`,
		`5. After the test deployment succeeded, merge ${target}: \`pull_requests_status\`, then \`pull_requests_merge\` as a dry run, then with \`dry_run=false\`. Fix a refusal yourself (conflicts, failing checks, draft) and try again.`,
		`6. Production: with the pull request merged, run \`apps_sync\` for ${request.app}, then create the stable release from main or master with \`releases_create\` (dry run, then dry_run=false) and \`releases_notes\`. Then \`releases_readiness\` for the production scope, \`deployments_create\` as a dry run and with dry_run=false and background=true, and follow it with \`deployments_wait\`. If production needs an approval or sits behind a freeze, report it; do not bypass it. On a failed deployment use \`deployments_logs\`, fix the cause through a new branch and pull request, and retry; \`deployments_rollback\` when production is broken.`,
		'7. If a step is refused and you cannot fix the cause, report the exact reason and stop. Never look for another way around a refusal.',
		'',
		'Finish with exactly one line:',
		'- `DEPLOY_RESULT: DONE <one sentence>` when the test deployment succeeded, the pull request is merged and the production release is deployed.',
		'- `DEPLOY_RESULT: BLOCKED <one sentence>` otherwise.',
	].join('\n');
}

export function parseDeployResult(text: string): IDeployResult | undefined {
	const matches = [...text.matchAll(/^\s*`?DEPLOY_RESULT:\s*(?<verdict>DONE|BLOCKED)\b[ \t]*(?<summary>[^`\n]*)/gm)];
	const last = matches[matches.length - 1];

	if (!last?.groups) {
		return undefined;
	}

	return { verdict: last.groups.verdict.toLowerCase() as DeployVerdict, summary: last.groups.summary.trim() };
}
