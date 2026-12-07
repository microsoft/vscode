/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { timeout } from '../common/async.js';
import { CancellationToken } from '../common/cancellation.js';
import { CancellationError } from '../common/errors.js';
import { basename, join } from '../common/path.js';
import { generateUuid } from '../common/uuid.js';

const LOCK_RETRY_MS = 100;
const INVALID_LOCK_FILE_STALE_MS = 30_000;
const SLOT_NAME = /^[1-9]\d{0,14}$/;
const OWNER_NAME = /^(?<slot>[1-9]\d{0,14})\.(?<pid>[1-9]\d{0,9})\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Serialize publication to a shared cache path across processes.
 *
 * `lockPath` is a directory of numbered slot directories, and the latest slot is held while a live process owns it.
 * To take the lock, a process waits until the latest slot has no live owner, registers as an owner of the next slot
 * with a `<slot>.<pid>.<uuid>` directory, and then claims that slot by creating its directory, which only one process
 * can do. Releasing removes the owner directory. A holder that crashed leaves its owner directory behind, but its
 * process has exited, so the next slot is claimed without deleting anything. Slots are never removed, because a
 * process acting on an older listing could otherwise claim a removed slot again while a later one is held, so each
 * publication leaves an empty directory behind.
 *
 * Earlier versions locked `lockPath` with a file recording the holder's process ID. Such a file is replaced once it is
 * abandoned by those versions' own rules. Those versions cannot remove the directory, so they fail rather than
 * publish concurrently.
 */
export async function withFilePublishLock<T>(lockPath: string, token: CancellationToken, publish: () => Promise<T>): Promise<T> {
	await createLockDirectory(lockPath, token);
	const { slot, owner } = await claimSlot(lockPath, token);
	try {
		return await publish();
	} finally {
		await releaseSlot(lockPath, slot, owner);
	}
}

/** Create the lock directory, waiting until a lock file of an earlier version at `lockPath` is abandoned. */
async function createLockDirectory(lockPath: string, token: CancellationToken): Promise<void> {
	while (true) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		try {
			await fs.promises.mkdir(lockPath, { recursive: true });
			return;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
		}
		if (await isAbandonedLockFile(lockPath)) {
			try {
				// Unlike `rm`, `unlink` never removes the lock directory that another process may have created meanwhile.
				await fs.promises.unlink(lockPath);
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && await isAbandonedLockFile(lockPath)) {
					throw err;
				}
			}
		} else {
			await timeout(LOCK_RETRY_MS);
		}
	}
}

/** Whether `lockPath` is a lock file whose holder exited, by the rules of the earlier versions that create one. */
async function isAbandonedLockFile(lockPath: string): Promise<boolean> {
	try {
		const stat = await fs.promises.lstat(lockPath);
		if (!stat.isFile()) {
			return false;
		}
		const pid = Number.parseInt(await fs.promises.readFile(lockPath, 'utf8'), 10);
		if (pid > 0 && pid === (pid | 0)) {
			return !isProcessAlive(pid);
		}
		return Date.now() - stat.mtimeMs >= INVALID_LOCK_FILE_STALE_MS;
	} catch (err) {
		// The file was removed, or replaced with the lock directory after `lstat`.
		if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'EISDIR') {
			return false;
		}
		throw err;
	}
}

/** Wait until no live process owns the latest slot, then claim the next one. */
async function claimSlot(lockPath: string, token: CancellationToken): Promise<{ readonly slot: number; readonly owner: string }> {
	const ownerId = `${process.pid}.${generateUuid()}`;
	while (true) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const latest = latestSlot(await fs.promises.readdir(lockPath));
		// List owners only after observing the slot: its holder registered before claiming it, so a live holder is listed.
		if (latest === 0 || !hasLiveOwner(await fs.promises.readdir(lockPath), latest)) {
			const slot = latest + 1;
			const owner = join(lockPath, `${slot}.${ownerId}`);
			await fs.promises.mkdir(owner);
			try {
				await fs.promises.mkdir(join(lockPath, String(slot)));
				return { slot, owner };
			} catch (err) {
				await removeOwner(owner);
				if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
					throw err;
				}
			}
		}
		await timeout(LOCK_RETRY_MS);
	}
}

/** Release a slot, failing if this process no longer owned the latest slot. */
async function releaseSlot(lockPath: string, slot: number, owner: string): Promise<void> {
	let entries: string[];
	try {
		entries = await fs.promises.readdir(lockPath);
	} finally {
		await removeOwner(owner);
	}
	if (!entries.includes(basename(owner)) || latestSlot(entries) !== slot) {
		throw new Error(`Publication lock ownership changed: ${lockPath}`);
	}
}

function latestSlot(entries: readonly string[]): number {
	let latest = 0;
	for (const entry of entries) {
		if (SLOT_NAME.test(entry)) {
			latest = Math.max(latest, Number(entry));
		}
	}
	return latest;
}

function hasLiveOwner(entries: readonly string[], slot: number): boolean {
	return entries.some(entry => {
		const owner = OWNER_NAME.exec(entry)?.groups;
		return owner !== undefined && Number(owner.slot) === slot && isProcessAlive(Number(owner.pid));
	});
}

async function removeOwner(owner: string): Promise<void> {
	// Retry transient Windows sharing violations: a leftover owner keeps its slot held until this process exits.
	await fs.promises.rm(owner, { recursive: true, force: true, maxRetries: 3 });
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
			return false;
		}
		if ((err as NodeJS.ErrnoException).code === 'EPERM') {
			return true;
		}
		throw err;
	}
}
