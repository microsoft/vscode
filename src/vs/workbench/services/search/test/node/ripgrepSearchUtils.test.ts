/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as sinon from 'sinon';
import { FileAccess } from '../../../../../base/common/network.js';
import { rgDiskPath } from '../../../../../base/node/ripgrep.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MAX_RIPGREP_SYMLINK_LOOPS, RipgrepSymlinkLoopDetector, spawnRipgrep } from '../../node/ripgrepSearchUtils.js';

suite('RipgrepSymlinkLoopDetector', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports once more loops than allowed were found, including loops split across chunks', () => {
		const detector = new RipgrepSymlinkLoopDetector();
		const loop = 'rg: File system loop found: a/link points to an ancestor a\n';

		assert.deepStrictEqual([
			detector.handleStderr(loop.repeat(MAX_RIPGREP_SYMLINK_LOOPS - 1) + 'rg: ./unreadable: Permission denied (os error 13)\n'),
			detector.handleStderr(loop + loop.slice(0, 20)),
			detector.handleStderr(loop.slice(20)),
		], [false, false, true]);
	});
});

suite('spawnRipgrep', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let unlink: sinon.SinonSpy<Parameters<typeof fs.promises.unlink>, Promise<void>>;
	setup(() => unlink = sinon.spy(fs.promises, 'unlink'));
	teardown(() => unlink.restore());

	const cwd = FileAccess.asFileUri('vs/workbench/services/search/test/node/fixtures').fsPath;
	const longGlobs = Array.from({ length: 20 }, (_, i) => `!missing-${i}`);
	const toArgs = (globs: string[]) => ['--files', ...globs.flatMap(glob => ['-g', glob]), '--no-config'];

	/** Behaves like an operating system with a short command line limit and records the calls that are within it. */
	function createSpawn(command?: string) {
		const calls: { args: readonly string[]; configPath: string; config: string }[] = [];
		const spawn = (rgPath: string, args: readonly string[], options: cp.SpawnOptions) => {
			if (args.join(' ').length > 200) {
				throw Object.assign(new Error('spawn ENAMETOOLONG'), { code: 'ENAMETOOLONG' });
			}
			const configPath = options.env!.RIPGREP_CONFIG_PATH!;
			calls.push({ args, configPath, config: fs.readFileSync(configPath, 'utf8') });
			return cp.spawn(command ?? rgPath, args, options);
		};
		return { calls, spawn };
	}

	function readOutput(child: cp.ChildProcess): Promise<string[]> {
		let output = '';
		child.stdout!.on('data', data => output += data);
		return new Promise(resolve => {
			child.on('error', () => { });
			child.on('close', () => resolve(output.split('\n').filter(line => !!line).sort()));
		});
	}

	/** To be called after ripgrep closed, which is when the file gets deleted. */
	async function isDeleted(path: string): Promise<boolean> {
		await Promise.allSettled(unlink.returnValues);
		return !fs.existsSync(path);
	}

	test('passes the globs of a too long command line in a config file', async () => {
		const rgPath = await rgDiskPath();
		const args = toArgs([...longGlobs, '!*.css', '!**/company.js']);
		const { calls, spawn } = createSpawn();

		const expected = await readOutput(cp.spawn(rgPath, args, { cwd }));
		const actual = await readOutput(await spawnRipgrep(rgPath, args, cwd, spawn));

		assert.deepStrictEqual(
			{ files: actual, args: calls[0].args, deleted: await isDeleted(calls[0].configPath) },
			{ files: expected, args: ['--files'], deleted: true });
	});

	test('keeps globs that a config file cannot hold on the command line', async () => {
		const rgPath = await rgDiskPath();
		const results = [];
		for (const unsafe of ['!a\n--pre=program', '!a\\ ']) {
			const { calls, spawn } = createSpawn();
			await readOutput(await spawnRipgrep(rgPath, toArgs([...longGlobs, unsafe, '!b']), cwd, spawn));
			results.push({ args: calls[0].args, config: calls[0].config });
		}

		const config = longGlobs.map(glob => `--glob=${glob}\n`).join('');
		assert.deepStrictEqual(results, [
			{ args: ['--files', '-g', '!a\n--pre=program', '-g', '!b'], config },
			{ args: ['--files', '-g', '!a\\ ', '-g', '!b'], config }
		]);
	});

	test('deletes the config file when ripgrep cannot start', async () => {
		const { calls, spawn } = createSpawn('missing-ripgrep');

		await readOutput(await spawnRipgrep('rg', toArgs(longGlobs), cwd, spawn));

		assert.strictEqual(await isDeleted(calls[0].configPath), true);
	});
});
