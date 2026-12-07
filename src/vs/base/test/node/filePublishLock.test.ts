/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { timeout } from '../../common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../common/cancellation.js';
import { CancellationError } from '../../common/errors.js';
import { join } from '../../common/path.js';
import { generateUuid } from '../../common/uuid.js';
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

	function spawnIdleProcess(): ChildProcess {
		return spawn(process.execPath, ['-e', 'setInterval(() => { }, 1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
	}

	test('simultaneous recoverers of a crashed holder serialize publication', async () => {
		const lockPath = join(directory, 'publish.lock');
		const deadPid = spawnSync(process.execPath, ['-e', '0'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).pid;
		const crashedOwner = `2.${deadPid}.${generateUuid()}`;
		// Slot 1 was released and the holder of slot 2 crashed.
		for (const entry of ['1', '2', crashedOwner]) {
			await fs.promises.mkdir(join(lockPath, entry), { recursive: true });
		}

		let active = 0;
		let peak = 0;
		let completed = 0;
		await Promise.all(Array.from({ length: 8 }, () => withFilePublishLock(lockPath, CancellationToken.None, async () => {
			peak = Math.max(peak, ++active);
			await timeout(10);
			active--;
			completed++;
		})));

		assert.deepStrictEqual({ peak, completed, entries: (await fs.promises.readdir(lockPath)).sort() }, {
			peak: 1,
			completed: 8,
			entries: ['1', '2', crashedOwner, '3', '4', '5', '6', '7', '8', '9', '10'].sort(),
		});
	});

	test('waits for a live holder in another process', async () => {
		const holder = spawnIdleProcess();
		const cts = new CancellationTokenSource();
		try {
			const lockPath = join(directory, 'publish.lock');
			const liveOwner = `1.${holder.pid}.${generateUuid()}`;
			for (const entry of ['1', liveOwner]) {
				await fs.promises.mkdir(join(lockPath, entry), { recursive: true });
			}

			let published = false;
			const publication = withFilePublishLock(lockPath, cts.token, async () => { published = true; });
			await timeout(300);
			cts.cancel();
			await assert.rejects(publication, CancellationError);

			assert.deepStrictEqual({ published, entries: (await fs.promises.readdir(lockPath)).sort() }, {
				published: false,
				entries: ['1', liveOwner].sort(),
			});
		} finally {
			cts.dispose();
			holder.kill();
		}
	});

	test('reports and keeps a later slot claimed while the lock was held', async () => {
		const lockPath = join(directory, 'publish.lock');
		await assert.rejects(
			withFilePublishLock(lockPath, CancellationToken.None, async () => {
				await fs.promises.mkdir(join(lockPath, '2'));
			}),
			/Publication lock ownership changed/,
		);
		assert.deepStrictEqual((await fs.promises.readdir(lockPath)).sort(), ['1', '2']);
	});

	test('replaces a lock file of an earlier version once its holder exits', async () => {
		const holder = spawnIdleProcess();
		const exited = new Promise(resolve => holder.once('exit', resolve));
		try {
			const lockPath = join(directory, 'publish.lock');
			await fs.promises.writeFile(lockPath, `${holder.pid}\n`);

			let published = false;
			const publication = withFilePublishLock(lockPath, CancellationToken.None, async () => { published = true; });
			await timeout(300);
			const whileHeld = { published, lockFile: await fs.promises.readFile(lockPath, 'utf8') };
			holder.kill();
			await exited;
			await publication;

			assert.deepStrictEqual({ whileHeld, published, entries: await fs.promises.readdir(lockPath) }, {
				whileHeld: { published: false, lockFile: `${holder.pid}\n` },
				published: true,
				entries: ['1'],
			});
		} finally {
			holder.kill();
		}
	});
});
