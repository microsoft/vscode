/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IActionPlatformGitStatus {
	readonly exists: boolean;
	readonly repository: boolean;
	readonly branch?: string;
	readonly upstream?: string;
	readonly ahead: number;
	readonly behind: number;
	readonly dirty: boolean;
}

export interface IActionPlatformGitStatusRequest {
	readonly dir: string;
	readonly fetch?: boolean;
}

export interface IActionPlatformGitCloneRequest {
	readonly url: string;
	readonly dir: string;
}

export type ActionPlatformPullOutcome = 'updated' | 'upToDate' | 'dirty' | 'diverged' | 'noUpstream' | 'notRepository';

export interface IActionPlatformGitPullResult {
	readonly outcome: ActionPlatformPullOutcome;
	readonly status: IActionPlatformGitStatus;
}

export const MISSING_GIT_STATUS: IActionPlatformGitStatus = { exists: false, repository: false, ahead: 0, behind: 0, dirty: false };

const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/;

export function isAllowedCloneUrl(value: string): boolean {
	if (!value || value.startsWith('-') || /\s/.test(value)) {
		return false;
	}

	if (SCP_LIKE.test(value)) {
		return true;
	}

	try {
		const url = new URL(value);

		return url.protocol === 'https:' || url.protocol === 'ssh:';
	} catch {
		return false;
	}
}

export function isAbsoluteFolder(value: string): boolean {
	return typeof value === 'string' && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !value.split(/[\\/]/).includes('..');
}

export function parsePorcelainStatus(output: string): Omit<IActionPlatformGitStatus, 'exists' | 'repository'> {
	let branch: string | undefined;
	let upstream: string | undefined;
	let ahead = 0;
	let behind = 0;
	let dirty = false;

	for (const line of output.split('\n')) {
		if (line.startsWith('# branch.head ')) {
			const head = line.slice('# branch.head '.length).trim();

			branch = head === '(detached)' ? undefined : head;
		} else if (line.startsWith('# branch.upstream ')) {
			upstream = line.slice('# branch.upstream '.length).trim();
		} else if (line.startsWith('# branch.ab ')) {
			const match = /\+(?<ahead>\d+) -(?<behind>\d+)/.exec(line);

			ahead = Number(match?.groups?.ahead ?? 0);
			behind = Number(match?.groups?.behind ?? 0);
		} else if (line.trim() && !line.startsWith('#')) {
			dirty = true;
		}
	}

	return { branch, upstream, ahead, behind, dirty };
}

export function pullDecision(status: IActionPlatformGitStatus): ActionPlatformPullOutcome | undefined {
	if (!status.repository) {
		return 'notRepository';
	}

	if (status.dirty) {
		return 'dirty';
	}

	if (!status.upstream) {
		return 'noUpstream';
	}

	if (status.ahead > 0 && status.behind > 0) {
		return 'diverged';
	}

	if (status.behind === 0) {
		return 'upToDate';
	}

	return undefined;
}

export const BUNDLE_LIMIT = 1_900_000;

export type TaskGitRequest =
	| { readonly op: 'fetch'; readonly repo: string; readonly branch: string }
	| { readonly op: 'branchExists'; readonly repo: string; readonly branch: string; readonly remote: boolean }
	| { readonly op: 'worktreeAdd'; readonly repo: string; readonly path: string; readonly branch: string; readonly base: string; readonly existing: boolean }
	| { readonly op: 'worktreeList'; readonly repo: string }
	| { readonly op: 'worktreeRemove'; readonly repo: string; readonly path: string; readonly confirmed: boolean }
	| { readonly op: 'branchDelete'; readonly repo: string; readonly branch: string; readonly confirmed: boolean }
	| { readonly op: 'status'; readonly repo: string; readonly path: string }
	| { readonly op: 'log'; readonly repo: string; readonly path: string; readonly base: string }
	| { readonly op: 'diffStat'; readonly repo: string; readonly path: string; readonly base: string }
	| { readonly op: 'diffStatSince'; readonly repo: string; readonly since: 'upstream' | 'parent' }
	| { readonly op: 'currentBranch'; readonly repo: string; readonly path: string }
	| { readonly op: 'bundle'; readonly repo: string; readonly path: string; readonly branch: string; readonly base: string; readonly file: string }
	| { readonly op: 'push'; readonly repo: string; readonly path: string; readonly branch: string; readonly confirmed: boolean };

export interface ITaskGitCommand {
	readonly cwd: string;
	readonly args: readonly string[];
}

export interface ITaskGitResult {
	readonly ok: boolean;
	readonly stdout: string;
	readonly stderr: string;
	readonly bundle?: string;
	readonly bundleSize?: number;
}

export interface IWorktreeEntry {
	readonly path: string;
	readonly branch?: string;
	readonly head?: string;
}

const REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]+(?<![./])$/;

export function isSafeRef(value: string): boolean {
	return typeof value === 'string' && value.length <= 200 && REF.test(value) && !value.endsWith('.lock');
}

function trimSlash(value: string): string {
	return value.replace(/[\\/]+$/, '');
}

export function isInsideRepo(repo: string, path: string): boolean {
	const root = trimSlash(repo);
	const target = trimSlash(path);

	return isAbsoluteFolder(root) && isAbsoluteFolder(target) && target !== root && (target.startsWith(`${root}/`) || target.startsWith(`${root}\\`));
}

function requireRef(value: string): string {
	if (!isSafeRef(value)) {
		throw new Error(`Invalid ref: ${value}`);
	}

	return value;
}

function requireWorktree(repo: string, path: string): string {
	if (!isInsideRepo(repo, path)) {
		throw new Error('Operation refused outside a task worktree');
	}

	return trimSlash(path);
}

function requireConfirmed(confirmed: boolean): void {
	if (confirmed !== true) {
		throw new Error('This operation needs an explicit confirmation');
	}
}

export function buildTaskGitCommand(request: TaskGitRequest): ITaskGitCommand {
	if (!request || !isAbsoluteFolder(request.repo)) {
		throw new Error('Folder not allowed');
	}

	const repo = trimSlash(request.repo);

	switch (request.op) {
		case 'fetch':
			return { cwd: repo, args: ['fetch', '--quiet', 'origin', requireRef(request.branch)] };
		case 'branchExists':
			return { cwd: repo, args: ['rev-parse', '--verify', '--quiet', request.remote ? `refs/remotes/origin/${requireRef(request.branch)}` : `refs/heads/${requireRef(request.branch)}`] };
		case 'worktreeAdd': {
			const path = requireWorktree(repo, request.path);

			return request.existing
				? { cwd: repo, args: ['worktree', 'add', '--', path, requireRef(request.branch)] }
				: { cwd: repo, args: ['worktree', 'add', '-b', requireRef(request.branch), '--', path, `origin/${requireRef(request.base)}`] };
		}
		case 'worktreeList':
			return { cwd: repo, args: ['worktree', 'list', '--porcelain'] };
		case 'worktreeRemove':
			requireConfirmed(request.confirmed);

			return { cwd: repo, args: ['worktree', 'remove', '--', requireWorktree(repo, request.path)] };
		case 'branchDelete':
			requireConfirmed(request.confirmed);

			return { cwd: repo, args: ['branch', '-d', '--', requireRef(request.branch)] };
		case 'status':
			return { cwd: requireWorktree(repo, request.path), args: ['status', '--porcelain=v2', '--branch'] };
		case 'log':
			return { cwd: requireWorktree(repo, request.path), args: ['log', '--format=%H%x09%s', `origin/${requireRef(request.base)}..HEAD`] };
		case 'diffStat':
			return { cwd: requireWorktree(repo, request.path), args: ['diff', '--stat', `origin/${requireRef(request.base)}...HEAD`] };
		case 'diffStatSince':
			return { cwd: repo, args: request.since === 'upstream' ? ['diff', '--stat', '--merge-base', '@{upstream}'] : ['diff', '--stat', 'HEAD~'] };
		case 'currentBranch':
			return { cwd: requireWorktree(repo, request.path), args: ['rev-parse', '--abbrev-ref', 'HEAD'] };
		case 'bundle':
			return { cwd: requireWorktree(repo, request.path), args: ['bundle', 'create', request.file, requireRef(request.branch), `^origin/${requireRef(request.base)}`] };
		case 'push':
			requireConfirmed(request.confirmed);

			return { cwd: requireWorktree(repo, request.path), args: ['push', '--set-upstream', 'origin', `${requireRef(request.branch)}:${requireRef(request.branch)}`] };
		default:
			throw new Error('Unknown git operation');
	}
}

export function parseWorktreeList(output: string): IWorktreeEntry[] {
	const entries: IWorktreeEntry[] = [];
	let current: { path?: string; branch?: string; head?: string } = {};

	for (const line of `${output}\n`.split('\n')) {
		if (!line.trim()) {
			if (current.path) {
				entries.push({ path: current.path, branch: current.branch, head: current.head });
			}

			current = {};
		} else if (line.startsWith('worktree ')) {
			current.path = line.slice('worktree '.length);
		} else if (line.startsWith('branch ')) {
			current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
		} else if (line.startsWith('HEAD ')) {
			current.head = line.slice('HEAD '.length);
		}
	}

	return entries;
}
