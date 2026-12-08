/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createWorktreeSymlink } from '../../node/worktreeSymlink.js';

suite('worktreeSymlink', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let tempDir: string;
	let sourceRoot: string;
	let worktree: string;
	let outsideRoot: string;

	setup(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-symlink-test-'));
		sourceRoot = path.join(tempDir, 'source');
		worktree = path.join(tempDir, 'worktree');
		outsideRoot = path.join(tempDir, 'outside');
		await Promise.all([
			fs.mkdir(path.join(sourceRoot, 'node_modules'), { recursive: true }),
			fs.mkdir(path.join(sourceRoot, 'vendor', 'cache'), { recursive: true }),
			fs.mkdir(worktree, { recursive: true }),
			fs.mkdir(outsideRoot, { recursive: true }),
		]);
		await fs.symlink(outsideRoot, path.join(sourceRoot, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');
	});

	teardown(async () => {
		await fs.rm(tempDir, { recursive: true, force: true });
	});

	test('creates symlinks for valid relative folders', async () => {
		assert.strictEqual(await createWorktreeSymlink(URI.file(sourceRoot), URI.file(worktree), 'node_modules'), true);
		assert.strictEqual(await createWorktreeSymlink(URI.file(sourceRoot), URI.file(worktree), 'vendor/cache'), true);
		const [rootStat, nestedStat] = await Promise.all([
			fs.lstat(path.join(worktree, 'node_modules')),
			fs.lstat(path.join(worktree, 'vendor', 'cache')),
		]);
		assert.strictEqual(rootStat.isSymbolicLink(), true);
		assert.strictEqual(nestedStat.isSymbolicLink(), true);
	});

	test('rejects traversing, absolute, and invalid relative folder inputs', async () => {
		for (const badFolder of ['', '.', '..', '../outside', 'a/../b', 'a//b', '/etc', 'C:\\temp', 'a\\b', 'a\0b']) {
			await assert.rejects(
				() => createWorktreeSymlink(URI.file(sourceRoot), URI.file(worktree), badFolder),
				`Expected '${badFolder}' to be rejected`,
			);
		}
	});

	test('rejects source symlinks whose realpath resolves outside sourceRoot', async () => {
		await assert.rejects(
			() => createWorktreeSymlink(URI.file(sourceRoot), URI.file(worktree), 'escape-link'),
			/outside repository root/,
		);
	});
});
