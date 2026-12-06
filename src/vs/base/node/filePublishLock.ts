/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { timeout } from '../common/async.js';
import { CancellationToken } from '../common/cancellation.js';
import { CancellationError } from '../common/errors.js';
import { dirname } from '../common/path.js';
import { generateUuid } from '../common/uuid.js';

const LOCK_RETRY_MS = 100;
const INVALID_LOCK_STALE_MS = 30_000;
const LOCK_GUARD_WAIT_MS = 30_000;

/** Serialize publication to a shared cache path across processes. */
export async function withFilePublishLock<T>(lockPath: string, token: CancellationToken, publish: () => Promise<T>): Promise<T> {
	await fs.promises.mkdir(dirname(lockPath), { recursive: true });
	const owner = `${process.pid}:${generateUuid()}\n`;
	const handle = await acquireLock(lockPath, owner, token);
	try {
		return await publish();
	} finally {
		await handle.close();
		await withLockGuard(lockPath, CancellationToken.None, async () => {
			if (await fs.promises.readFile(lockPath, 'utf8') !== owner) {
				throw new Error(`Publication lock ownership changed: ${lockPath}`);
			}
			await fs.promises.unlink(lockPath);
		});
	}
}

async function acquireLock(lockPath: string, owner: string, token: CancellationToken): Promise<fs.promises.FileHandle> {
	while (true) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const acquired = await withLockGuard(lockPath, token, async () => {
			let handle: fs.promises.FileHandle | undefined;
			try {
				handle = await fs.promises.open(lockPath, 'wx');
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
					throw err;
				}
			}
			if (handle) {
				try {
					await handle.writeFile(owner);
				} catch (err) {
					await handle.close();
					await removeFileIfExists(lockPath);
					throw err;
				}
				return handle;
			}
			if (await isStaleLock(lockPath)) {
				await removeFileIfExists(lockPath);
			}
			return undefined;
		});
		if (acquired) {
			return acquired;
		}
		await timeout(LOCK_RETRY_MS);
	}
}

/** Serialize lock creation, stale reclamation, and release without reclaiming the guard itself. */
async function withLockGuard<T>(lockPath: string, token: CancellationToken, action: () => Promise<T>): Promise<T> {
	const guardPath = `${lockPath}.guard`;
	const started = Date.now();
	while (true) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		try {
			await fs.promises.mkdir(guardPath);
			break;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
			if (Date.now() - started >= LOCK_GUARD_WAIT_MS) {
				throw new Error(`Could not acquire publication lock guard ${guardPath}; refusing to remove a potentially live lock.`);
			}
			await timeout(LOCK_RETRY_MS);
		}
	}
	try {
		return await action();
	} finally {
		await fs.promises.rmdir(guardPath);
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
