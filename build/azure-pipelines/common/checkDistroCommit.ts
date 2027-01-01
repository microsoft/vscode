/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const defaultRoot = path.dirname(path.dirname(path.dirname(import.meta.dirname)));

const SHA_RE = /^[0-9a-f]{40}$/;
const MERGE_BASE_FETCH_DEPTHS = [200, 1000, 5000, 20000];
const GIT_FETCH_ATTEMPTS = 3;

export type CheckDistroCommitResult = 'ok' | 'warning' | 'skipped';

export interface IMergeBaseDistro {
	readonly mergeBase: string;
	readonly distro: string | undefined;
}

export interface ICheckDistroCommitOptions {
	readonly root: string;
	readonly distroPath?: string;
	readonly sourceBranch: string;
	readonly distroBranchHead: string;
	readonly distroCommitOnBranch: string;
	readonly isPublish: boolean;
	readonly getMergeBaseDistro?: (repoPath: string) => IMergeBaseDistro;
	readonly log?: (message: string) => void;
}

function getEnv(name: string): string {
	const result = process.env[name];

	if (typeof result === 'undefined') {
		throw new Error('Missing env: ' + name);
	}

	return result;
}

function escapeAdoCommand(value: string): string {
	return value.replaceAll('%', '%AZP25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function assertDistroCheckout(distroPath: string): void {
	if (!fs.existsSync(path.join(distroPath, '.git'))) {
		throw new Error(`Expected a vscode-distro checkout at ${distroPath} but found none. Ensure download-distro.yml ran before this check.`);
	}
}

function parseDistroBranchHead(branchHead: string): string | undefined {
	if (branchHead === 'not-found') {
		return undefined;
	}
	if (branchHead === 'query-failed') {
		throw new Error('Authenticated branch-head query failed');
	}
	if (!SHA_RE.test(branchHead)) {
		throw new Error('Invalid distro branch head');
	}
	return branchHead;
}

function execGit(args: readonly string[], cwd?: string, extraEnv?: Record<string, string>): string {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 60_000,
	}).trim();
}

export function getLocalHttpAuthEnv(repoPath: string): Record<string, string> {
	let output: string;
	try {
		output = execFileSync('git', ['-C', repoPath, 'config', '--local', '--null', '--get-regexp', '^http(\\..*)?\\.extraheader$'], {
			encoding: 'utf8',
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 15_000,
		});
	} catch {
		return {};
	}

	const entries = output.split('\0').filter(Boolean);
	if (entries.length === 0) {
		return {};
	}

	// Pass checkout-local auth headers via GIT_CONFIG_* env vars so they never
	// appear in argv or persist on disk in the temporary repository.
	const env: Record<string, string> = {};
	let count = 0;
	for (const entry of entries) {
		const newlineIdx = entry.indexOf('\n');
		if (newlineIdx === -1) {
			continue;
		}
		const key = entry.slice(0, newlineIdx);
		const value = entry.slice(newlineIdx + 1);
		if (!value) {
			continue;
		}
		env[`GIT_CONFIG_KEY_${count}`] = key;
		env[`GIT_CONFIG_VALUE_${count}`] = value;
		count++;
	}
	if (count > 0) {
		env.GIT_CONFIG_COUNT = String(count);
	}
	return env;
}

function readPackageJsonDistro(content: string): string | undefined {
	const parsed: unknown = JSON.parse(content);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.prototype.hasOwnProperty.call(parsed, 'distro')) {
		return undefined;
	}
	const value = (parsed as { distro?: unknown }).distro;
	return typeof value === 'string' && SHA_RE.test(value) ? value : undefined;
}

function readRequiredPackageJsonDistro(packageJsonPath: string): string {
	const distro = readPackageJsonDistro(fs.readFileSync(packageJsonPath, 'utf8'));
	if (!distro) {
		throw new Error(`Missing or invalid lowercase 'distro' commit (expected 40-char lowercase hex SHA) in ${packageJsonPath}`);
	}
	return distro;
}

function execGitWithRetry(args: readonly string[], cwd?: string, extraEnv?: Record<string, string>): string {
	let lastError: unknown;
	for (let attempt = 1; attempt <= GIT_FETCH_ATTEMPTS; attempt++) {
		try {
			return execGit(args, cwd, extraEnv);
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError;
}

/**
 * Resolves the `package.json#distro` commit at `git merge-base origin/main HEAD`
 * for `repoPath`. Works both on full local checkouts and on Azure Pipelines
 * shallow (`fetchDepth: 1`) checkouts without mutating `repoPath`'s `.git`.
 */
export function getMergeBaseDistroCommit(repoPath: string): IMergeBaseDistro {
	// Fast path: if origin/main and enough history are already available locally,
	// avoid any network traffic.
	try {
		const mergeBase = execGit(['-C', repoPath, 'merge-base', 'origin/main', 'HEAD']);
		if (SHA_RE.test(mergeBase)) {
			const packageJsonContent = execGit(['-C', repoPath, 'show', `${mergeBase}:package.json`]);
			return { mergeBase, distro: readPackageJsonDistro(packageJsonContent) };
		}
	} catch {
		// Fall through to treeless progressive fetch in a temporary bare repo.
	}

	const headSha = execGit(['-C', repoPath, 'rev-parse', 'HEAD']);
	const originUrl = execGit(['-C', repoPath, 'remote', 'get-url', 'origin']);
	const authEnv = getLocalHttpAuthEnv(repoPath);

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-distro-check-'));
	const helperGitDir = path.join(tmpDir, 'repo.git');
	try {
		execGit(['init', '--bare', helperGitDir]);
		execGit(['--git-dir', helperGitDir, 'remote', 'add', 'origin', originUrl]);

		let mergeBase: string | undefined;
		for (const depth of MERGE_BASE_FETCH_DEPTHS) {
			execGitWithRetry([
				'--git-dir', helperGitDir,
				'fetch', '--filter=tree:0', `--depth=${depth}`, '--no-tags',
				'origin', `${headSha}:refs/tmp/head`, 'refs/heads/main:refs/tmp/main',
			], undefined, authEnv);

			try {
				const candidate = execGit(['--git-dir', helperGitDir, 'merge-base', 'refs/tmp/head', 'refs/tmp/main']);
				if (SHA_RE.test(candidate)) {
					mergeBase = candidate;
					break;
				}
			} catch (err) {
				if ((err as { status?: number }).status !== 1) {
					throw err;
				}
			}
		}

		if (!mergeBase) {
			throw new Error(`Could not find merge-base between HEAD (${headSha.substring(0, 8)}) and origin/main within ${MERGE_BASE_FETCH_DEPTHS[MERGE_BASE_FETCH_DEPTHS.length - 1]} commits`);
		}

		const packageJsonContent = execGitWithRetry(['--git-dir', helperGitDir, 'show', `${mergeBase}:package.json`], undefined, authEnv);
		return { mergeBase, distro: readPackageJsonDistro(packageJsonContent) };
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

function logBehindHeadWarning(log: (message: string) => void, branch: string, distroCommit: string, distroBranchHead: string): void {
	log(`##vso[task.logissue type=warning]Distro commit mismatch: package.json has ${distroCommit.substring(0, 8)} but ${branch} HEAD is ${distroBranchHead.substring(0, 8)}`);
	log(`##vso[task.complete result=SucceededWithIssues;]Distro commit does not match branch HEAD`);
	log('');
	log(`⚠️  WARNING: Distro commit in package.json does not match the HEAD of branch '${branch}' in vscode-distro`);
	log(`   package.json distro: ${distroCommit}`);
	log(`   ${branch} HEAD:      ${distroBranchHead}`);
	log('');
	log('   To update, run: pnpm run update-distro');
}

export function checkDistroCommit(options: ICheckDistroCommitOptions): CheckDistroCommitResult {
	const log = options.log ?? console.log;
	const distroPath = options.distroPath ?? path.join(options.root, '.build', 'distro');
	const resolveMergeBaseDistro = options.getMergeBaseDistro ?? getMergeBaseDistroCommit;

	// Require an exact lowercase 40-hex 'distro' commit in package.json (matching download-distro.yml)
	const packageJsonPath = path.join(options.root, 'package.json');
	let distroCommit: string;
	try {
		distroCommit = readRequiredPackageJsonDistro(packageJsonPath);
	} catch (error) {
		const message = `${error}`;
		log(`##vso[task.logissue type=error]${escapeAdoCommand(message)}`);
		throw error;
	}

	log(`Distro commit in package.json: ${distroCommit}`);

	// Get the current branch from Azure DevOps
	// BUILD_SOURCEBRANCH is in format refs/heads/main or refs/heads/release/1.90
	const branchMatch = options.sourceBranch.match(/^refs\/heads\/(.+)$/);

	if (!branchMatch) {
		log(`Cannot determine branch from BUILD_SOURCEBRANCH: ${options.sourceBranch}, skipping check`);
		return 'skipped';
	}

	const branch = branchMatch[1];
	const isReleaseBranch = branch.startsWith('release/');
	log(`Current branch: ${branch}`);

	// Make sure the distro repository is actually checked out before we try to
	// resolve a branch head from it; otherwise a missing checkout would be
	// indistinguishable from a branch that simply doesn't exist in distro.
	assertDistroCheckout(distroPath);

	// Use the branch head captured before download-distro.yml removed the checkout credentials.
	// Fail closed if the lookup failed or returned an unexpected value.
	let distroBranchHead: string | undefined;
	try {
		distroBranchHead = parseDistroBranchHead(options.distroBranchHead);
	} catch (error) {
		const message = `Could not query vscode-distro for branch '${branch}': ${error}`;
		log(`##vso[task.logissue type=error]${escapeAdoCommand(message)}`);
		throw new Error(message);
	}

	if (!distroBranchHead) {
		if (!isReleaseBranch) {
			// If the branch doesn't exist in distro, that's expected for feature branches
			log(`Branch '${branch}' not found in vscode-distro`);
			log('This is expected for feature branches that have not been merged to distro');
			return 'skipped';
		}

		// On a release/* branch that does not yet exist in vscode-distro, allow it
		// only after positively verifying package.json#distro is still untouched
		// from the merge-base with main (the initial branch-off state).
		let mergeBaseInfo: IMergeBaseDistro;
		try {
			mergeBaseInfo = resolveMergeBaseDistro(options.root);
		} catch (error) {
			const message = `Branch '${branch}' not found in vscode-distro and could not verify merge-base with main: ${error}`;
			log(`##vso[task.logissue type=error]${escapeAdoCommand(message)}`);
			throw new Error(message);
		}

		if (mergeBaseInfo.distro === distroCommit) {
			log(`Branch '${branch}' not found in vscode-distro, and package.json distro (${distroCommit.substring(0, 8)}) still matches the merge-base with main (${mergeBaseInfo.mergeBase.substring(0, 8)}); skipping check`);
			return 'skipped';
		}

		const message = `package.json distro (${distroCommit.substring(0, 8)}) was modified on '${branch}' relative to the merge-base with main (${mergeBaseInfo.distro?.substring(0, 8) ?? 'none'} at ${mergeBaseInfo.mergeBase.substring(0, 8)}), but branch '${branch}' does not exist in microsoft/vscode-distro.`;
		log(`##vso[task.logissue type=error]${escapeAdoCommand(message)}`);
		log('');
		log(`ERROR: ${message}`);
		log(`   Create '${branch}' in microsoft/vscode-distro and pin a commit from it in package.json.`);
		throw new Error(message);
	}

	log(`Distro branch '${branch}' HEAD: ${distroBranchHead}`);

	// Fast path: exact match with branch HEAD
	if (distroCommit === distroBranchHead) {
		log(`✓ Distro commit matches branch HEAD`);
		return 'ok';
	}

	// Verify the pinned commit is actually reachable from the matching branch in
	// vscode-distro (and not e.g. a commit from main after branching off).
	if (options.distroCommitOnBranch === 'false') {
		const message = `Distro commit ${distroCommit.substring(0, 8)} in package.json is not reachable from branch '${branch}' in microsoft/vscode-distro (HEAD: ${distroBranchHead.substring(0, 8)}). Ensure package.json#distro points to a commit on '${branch}' rather than 'main' or another branch.`;
		log(`##vso[task.logissue type=error]${escapeAdoCommand(message)}`);
		log('');
		log(`ERROR: ${message}`);
		log(`   package.json distro: ${distroCommit}`);
		log(`   ${branch} HEAD:      ${distroBranchHead}`);
		throw new Error(message);
	}

	if (options.distroCommitOnBranch === 'true') {
		if (options.isPublish) {
			logBehindHeadWarning(log, branch, distroCommit, distroBranchHead);
			return 'warning';
		}
		log(`Distro commit ${distroCommit.substring(0, 8)} is an ancestor of '${branch}' HEAD (${distroBranchHead.substring(0, 8)})`);
		return 'ok';
	}

	const ancestryError = `Could not verify whether distro commit ${distroCommit.substring(0, 8)} is an ancestor of '${branch}' in microsoft/vscode-distro (VSCODE_DISTRO_COMMIT_ON_BRANCH=${options.distroCommitOnBranch})`;
	log(`##vso[task.logissue type=error]${escapeAdoCommand(ancestryError)}`);
	throw new Error(ancestryError);
}

function isCliInvocation(): boolean {
	return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === import.meta.filename;
}

if (isCliInvocation()) {
	try {
		checkDistroCommit({
			root: defaultRoot,
			sourceBranch: getEnv('BUILD_SOURCEBRANCH'),
			distroBranchHead: getEnv('VSCODE_DISTRO_BRANCH_HEAD'),
			distroCommitOnBranch: getEnv('VSCODE_DISTRO_COMMIT_ON_BRANCH'),
			isPublish: process.env['VSCODE_PUBLISH']?.toLowerCase() === 'true',
		});
		console.log('Distro commit check completed');
		process.exit(0);
	} catch (err) {
		console.error(err);
		process.exit(1);
	}
}
