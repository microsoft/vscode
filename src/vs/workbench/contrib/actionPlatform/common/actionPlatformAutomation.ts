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
		`Review everything this branch changes against \`${request.base}\`. If the \`smart-review-pr\` skill is available, use it. Otherwise follow these steps and make a todo list.`,
		'',
		'1. Eligibility: there are code changes worth reviewing.',
		`2. Context: read every CLAUDE.md in the repository root and in the changed directories, the diff (\`git diff ${request.base}...HEAD\`) and the commit messages.`,
		'3. Structure: title and description explain what and why, the change has tests for new behavior, no unrelated concerns are mixed.',
		'4. Analyse the diff in five passes: CLAUDE.md compliance; bugs, code quality and security (OWASP Top 10, secrets, injection, access control, async and error handling, N+1 queries); git history and blame of the touched files; earlier pull requests that touched the same files; code comments that state invariants the change must respect.',
		'5. Score every finding from 0 to 100. Discard everything below 75, every false positive and everything that already existed before this branch.',
		'6. Fix every finding that remains: change the code, run the tests and the quality checks again, and commit with a Conventional Commit message, one commit per concern. Never commit on main, master or develop.',
		'',
		'Do not post comments to GitHub and do not push. The task engine pushes after you finish.',
		'',
		'Finish with exactly one line:',
		'- `REVIEW_RESULT: PASS` when nothing needed a change.',
		'- `REVIEW_RESULT: FIXED <one sentence>` when you committed fixes.',
		'- `REVIEW_RESULT: BLOCKED <one sentence>` when a finding needs a human decision.',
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
 * Prompt of the automatic delivery: merge the pull request, then deploy it to the configured scope through the platform tools.
 */
export function buildDeployPrompt(request: { readonly branch: string; readonly pullRequest?: number; readonly scope: string; readonly app: string }): string {
	const target = request.pullRequest ? `pull request #${request.pullRequest}` : `the pull request of ${request.branch}`;

	return [
		`# Deliver ${request.app}`,
		'',
		'Use only the Action Platform tools. Never call the platform HTTP API, never push and never run a deploy command by hand.',
		'',
		`1. Merge ${target}: \`pull_requests_status\`, then \`pull_requests_merge\` as a dry run, then again with \`dry_run=false\`. Stop at the first refusal.`,
		`2. \`apps_sync\` for ${request.app}, then \`releases_readiness\` for scope \`${request.scope}\`.`,
		`3. Deploy: \`deployments_create\` for scope \`${request.scope}\` as a dry run, then with \`dry_run=false\` and \`background=true\`, and follow it with \`deployments_wait\` until it finishes.`,
		'4. If a step is refused or fails, report the exact reason and stop. Never look for another way around a refusal.',
		'',
		'Finish with exactly one line:',
		'- `DEPLOY_RESULT: DONE <one sentence>` when the pull request is merged and the deployment succeeded.',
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
