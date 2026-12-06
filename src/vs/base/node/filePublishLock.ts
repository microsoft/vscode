/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { timeout } from '../common/async.js';
import { CancellationToken } from '../common/cancellation.js';
import { CancellationError } from '../common/errors.js';
import { dirname } from '../common/path.js';

const LOCK_RETRY_MS = 100;
const INVALID_LOCK_STALE_MS = 30_000;

/** Serialize publication to a shared cache path across processes. */
export async function withFilePublishLock<T>(lockPath: string, token: CancellationToken, publish: () => Promise<T>): Promise<T> {
	await fs.promises.mkdir(dirname(lockPath), { recursive: true });
	const handle = await acquireLock(lockPath, token);
	try {
		return await publish();
	} finally {
		await handle.close();
		await removeFileIfExists(lockPath);
	}
}

async function acquireLock(lockPath: string, token: CancellationToken): Promise<fs.promises.FileHandle> {
	while (true) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		try {
			const handle = await fs.promises.open(lockPath, 'wx');
			try {
				await handle.writeFile(`${process.pid}\n`);
				return handle;
			} catch (err) {
				await handle.close();
				await removeFileIfExists(lockPath);
				throw err;
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
		}

		if (await isStaleLock(lockPath)) {
			await removeFileIfExists(lockPath);
			continue;
		}
		await timeout(LOCK_RETRY_MS);
	}
}

async function removeFileIfExists(lockPath: string): Promise<void> {
	try {
		await fs.promises.unlink(lockPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw err;
		}
	}
}

async function isStaleLock(lockPath: string): Promise<boolean> {
	try {
		const pid = Number.parseInt(await fs.promises.readFile(lockPath, 'utf8'), 10);
		if (Number.isSafeInteger(pid) && pid > 0) {
			try {
				process.kill(pid, 0);
				return false;
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
					return true;
				}
				if ((err as NodeJS.ErrnoException).code === 'EPERM') {
					return false;
				}
				throw err;
			}
		}
		const stat = await fs.promises.stat(lockPath);
		return Date.now() - stat.mtimeMs >= INVALID_LOCK_STALE_MS;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
			return false;
		}
		throw err;
	}
}
