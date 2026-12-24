/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
import { checkDistroCommit, getLocalHttpAuthEnv, getMergeBaseDistroCommit } from '../../azure-pipelines/common/checkDistroCommit.ts';

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';

function git(cwd: string, args: readonly string[]): string {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	}).trim();
}

suite('checkDistroCommit', () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(tmpdir(), 'check-distro-commit-'));
		mkdirSync(path.join(root, '.build', 'distro', '.git'), { recursive: true });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function writePackageJson(distro: string, targetDir = root): void {
		writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'code-oss-dev', version: '1.109.3', distro }, null, 2));
	}

	test('passes when distro commit matches branch HEAD', () => {
		writePackageJson(SHA_A);
		const logs: string[] = [];
		const result = checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: SHA_A,
			distroCommitOnBranch: 'true',
			isPublish: true,
			log: msg => logs.push(msg),
		});
		assert.strictEqual(result, 'ok');
		assert.ok(logs.some(l => l.includes('matches branch HEAD')));
	});

	test('warns on publish builds when distro commit is an ancestor behind branch HEAD', () => {
		writePackageJson(SHA_A);
		const logs: string[] = [];
		const result = checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: SHA_B,
			distroCommitOnBranch: 'true',
			isPublish: true,
			log: msg => logs.push(msg),
		});
		assert.strictEqual(result, 'warning');
		assert.ok(logs.some(l => l.includes('##vso[task.complete result=SucceededWithIssues;]')));
	});

	test('passes without warning on CI builds when distro commit is an ancestor behind branch HEAD', () => {
		writePackageJson(SHA_A);
		const logs: string[] = [];
		const result = checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: SHA_B,
			distroCommitOnBranch: 'true',
			isPublish: false,
			log: msg => logs.push(msg),
		});
		assert.strictEqual(result, 'ok');
		assert.ok(!logs.some(l => l.includes('SucceededWithIssues')));
	});

	test('fails when release branch distro commit is not reachable from the distro release branch', () => {
		writePackageJson(SHA_C);
		const logs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: SHA_B,
			distroCommitOnBranch: 'false',
			isPublish: true,
			log: msg => logs.push(msg),
		}), /not reachable from branch 'release\/1\.109'/);
		assert.ok(logs.some(l => l.includes('##vso[task.logissue type=error]')));
	});

	test('fails when main distro commit is not reachable from distro main', () => {
		writePackageJson(SHA_C);
		const logs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/main',
			distroBranchHead: SHA_B,
			distroCommitOnBranch: 'false',
			isPublish: true,
			log: msg => logs.push(msg),
		}), /not reachable from branch 'main'/);
		assert.ok(logs.some(l => l.includes('##vso[task.logissue type=error]')));
	});

	test('skips missing distro branch for non-release feature branches', () => {
		writePackageJson(SHA_A);
		const result = checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/feature/something',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			log: () => { },
		});
		assert.strictEqual(result, 'skipped');
	});

	test('skips missing distro release branch when package.json#distro still matches merge-base with main', () => {
		writePackageJson(SHA_A);
		const result = checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.152',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			getMergeBaseDistro: () => ({ mergeBase: SHA_B, distro: SHA_A }),
			log: () => { },
		});
		assert.strictEqual(result, 'skipped');
	});

	test('fails when distro release branch is missing and package.json#distro was modified on the release branch', () => {
		writePackageJson(SHA_C);
		const logs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.152',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			getMergeBaseDistro: () => ({ mergeBase: SHA_B, distro: SHA_A }),
			log: msg => logs.push(msg),
		}), /was modified on 'release\/1\.152'.*does not exist in microsoft\/vscode-distro/);
		assert.ok(logs.some(l => l.includes('##vso[task.logissue type=error]')));
	});

	test('fails closed when branch-head, ancestry, or merge-base verification fails', () => {
		writePackageJson(SHA_A);
		const headFailedLogs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: 'query-failed',
			distroCommitOnBranch: 'query-failed',
			isPublish: true,
			log: msg => headFailedLogs.push(msg),
		}), /Could not query vscode-distro/);
		assert.ok(headFailedLogs.some(l => l.includes('##vso[task.logissue type=error]')));

		const ancestryFailedLogs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.109',
			distroBranchHead: SHA_B,
			distroCommitOnBranch: 'query-failed',
			isPublish: true,
			log: msg => ancestryFailedLogs.push(msg),
		}), /Could not verify whether distro commit/);
		assert.ok(ancestryFailedLogs.some(l => l.includes('##vso[task.logissue type=error]')));

		const mergeBaseFailedLogs: string[] = [];
		assert.throws(() => checkDistroCommit({
			root,
			sourceBranch: 'refs/heads/release/1.152',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			getMergeBaseDistro: () => { throw new Error('network error'); },
			log: msg => mergeBaseFailedLogs.push(msg),
		}), /could not verify merge-base with main/);
		assert.ok(mergeBaseFailedLogs.some(l => l.includes('##vso[task.logissue type=error]')));
	});

	test('fails when package.json#distro is missing, differently cased, or malformed', () => {
		for (const payload of [
			{ name: 'code-oss-dev', version: '1.109.3' },
			{ name: 'code-oss-dev', version: '1.109.3', DISTRO: SHA_A },
			{ name: 'code-oss-dev', version: '1.109.3', distro: SHA_A.toUpperCase() },
			{ name: 'code-oss-dev', version: '1.109.3', distro: 'not-a-sha' },
		]) {
			writeFileSync(path.join(root, 'package.json'), JSON.stringify(payload, null, 2));
			const logs: string[] = [];
			assert.throws(() => checkDistroCommit({
				root,
				sourceBranch: 'refs/heads/release/1.109',
				distroBranchHead: SHA_A,
				distroCommitOnBranch: 'true',
				isPublish: true,
				log: msg => logs.push(msg),
			}), /Missing or invalid lowercase 'distro' commit/);
			assert.ok(logs.some(l => l.includes('##vso[task.logissue type=error]')));
		}
	});

	test('extracts non-empty local http extraheader config as GIT_CONFIG_* env vars', () => {
		const repo = path.join(root, 'auth-repo');
		mkdirSync(repo, { recursive: true });
		git(repo, ['init']);
		git(repo, ['config', '--local', 'http.https://dev.azure.com/org/proj/_git/vscode.extraheader', 'AUTHORIZATION: bearer secret-token']);
		git(repo, ['config', '--local', 'http.extraheader', '']);

		assert.deepStrictEqual(getLocalHttpAuthEnv(repo), {
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'http.https://dev.azure.com/org/proj/_git/vscode.extraheader',
			GIT_CONFIG_VALUE_0: 'AUTHORIZATION: bearer secret-token',
		});
	});

	test('resolves merge-base package.json#distro on both full and shallow (depth 1) checkouts', () => {
		const origin = path.join(root, 'origin.git');
		const work = path.join(root, 'work');
		const shallowUntouched = path.join(root, 'shallow-untouched');
		const shallowModified = path.join(root, 'shallow-modified');

		git(root, ['init', '--bare', origin]);
		git(root, ['--git-dir', origin, 'config', 'uploadpack.allowFilter', 'true']);
		git(root, ['--git-dir', origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true']);

		git(root, ['clone', `file://${origin}`, work]);
		git(work, ['config', 'user.email', 'test@example.com']);
		git(work, ['config', 'user.name', 'Test']);
		git(work, ['checkout', '-b', 'main']);

		// Commit at branch-off point
		writePackageJson(SHA_A, work);
		git(work, ['add', 'package.json']);
		git(work, ['commit', '-m', 'branch point']);
		const branchPoint = git(work, ['rev-parse', 'HEAD']);

		// Release branch with only a non-distro fix
		git(work, ['checkout', '-b', 'release/1.152']);
		writeFileSync(path.join(work, 'fix.txt'), 'fix');
		git(work, ['add', 'fix.txt']);
		git(work, ['commit', '-m', 'non-distro fix']);

		// Release branch where package.json#distro was modified after branching
		git(work, ['checkout', '-b', 'release/1.153', branchPoint]);
		writePackageJson(SHA_C, work);
		git(work, ['add', 'package.json']);
		git(work, ['commit', '-m', 'update distro on release']);

		// Advance main with a different distro commit
		git(work, ['checkout', 'main']);
		writePackageJson(SHA_B, work);
		git(work, ['add', 'package.json']);
		git(work, ['commit', '-m', 'advance main distro']);

		git(work, ['push', 'origin', 'main', 'release/1.152', 'release/1.153']);

		// Full clone check (fast local path)
		git(work, ['checkout', 'release/1.152']);
		assert.deepStrictEqual(getMergeBaseDistroCommit(work), { mergeBase: branchPoint, distro: SHA_A });

		// Shallow depth-1 clone of untouched release branch (Azure Pipelines checkout.yml simulation)
		git(root, ['clone', '--depth', '1', '--no-tags', '--branch', 'release/1.152', `file://${origin}`, shallowUntouched]);
		mkdirSync(path.join(shallowUntouched, '.build', 'distro', '.git'), { recursive: true });
		assert.deepStrictEqual(getMergeBaseDistroCommit(shallowUntouched), { mergeBase: branchPoint, distro: SHA_A });
		assert.strictEqual(git(shallowUntouched, ['rev-parse', '--is-shallow-repository']), 'true');
		assert.strictEqual(checkDistroCommit({
			root: shallowUntouched,
			sourceBranch: 'refs/heads/release/1.152',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			log: () => { },
		}), 'skipped');

		// Shallow depth-1 clone of release branch where package.json#distro was modified
		git(root, ['clone', '--depth', '1', '--no-tags', '--branch', 'release/1.153', `file://${origin}`, shallowModified]);
		mkdirSync(path.join(shallowModified, '.build', 'distro', '.git'), { recursive: true });
		assert.throws(() => checkDistroCommit({
			root: shallowModified,
			sourceBranch: 'refs/heads/release/1.153',
			distroBranchHead: 'not-found',
			distroCommitOnBranch: 'not-applicable',
			isPublish: true,
			log: () => { },
		}), /was modified on 'release\/1\.153'/);
	});
});
