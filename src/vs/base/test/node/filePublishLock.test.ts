/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { timeout } from '../../common/async.js';
import { CancellationToken } from '../../common/cancellation.js';
import { join } from '../../common/path.js';
import { withFilePublishLock } from '../../node/filePublishLock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('File publish lock', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let directory: string;

	setup(async () => {
		directory = await fs.promises.mkdtemp(join(os.tmpdir(), 'file-publish-lock-test-'));
	});

	teardown(async () => {
		await fs.promises.rm(directory, { recursive: true, force: true });
	});

	test('simultaneous stale-lock recoverers serialize publication', async () => {
		const lockPath = join(directory, 'publish.lock');
		await fs.promises.writeFile(lockPath, 'invalid\n');
		const old = new Date(Date.now() - 60_000);
		await fs.promises.utimes(lockPath, old, old);

		let active = 0;
		let peak = 0;
		let completed = 0;
		await Promise.all(Array.from({ length: 8 }, () => withFilePublishLock(lockPath, CancellationToken.None, async () => {
			peak = Math.max(peak, ++active);
			await timeout(10);
			active--;
			completed++;
		})));

		assert.deepStrictEqual({ peak, completed, remaining: await fs.promises.readdir(directory) }, {
			peak: 1,
			completed: 8,
			remaining: [],
		});
	});

	test('does not release a lock whose ownership changed', async () => {
		const lockPath = join(directory, 'publish.lock');
		const replacement = `${process.pid}:replacement\n`;
		await assert.rejects(
			withFilePublishLock(lockPath, CancellationToken.None, async () => {
				await fs.promises.writeFile(lockPath, replacement);
			}),
			/Publication lock ownership changed/,
		);
		assert.strictEqual(await fs.promises.readFile(lockPath, 'utf8'), replacement);
	});
});
