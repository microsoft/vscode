/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ExtensionLockQueue } from '../../../../platform/extensions/common/extensionLock.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { MainThreadExtensionServiceShape } from '../../common/extHost.protocol.js';
import { ExtensionLock, IExtHostExtensionLocks } from '../../common/extHostExtensionLock.js';

/**
 * The extension locks of one extension host. They are the locks an extension host has in
 * production, and they wait in the given queue. Extension hosts that share a queue wait for each
 * other, like the extension hosts of the windows of one application do.
 */
export function createTestExtensionLocks(queue: ExtensionLockQueue): IExtHostExtensionLocks {
	return createRemoteTestExtensionLocks(queue).extensionLocks;
}

/**
 * Like {@link createTestExtensionLocks}, for an extension host that can lose its connection to
 * the main thread.
 */
export function createRemoteTestExtensionLocks(queue: ExtensionLockQueue): {
	readonly extensionLocks: IExtHostExtensionLocks;
	/**
	 * The main thread takes back the locks of this extension host, and the extension host learns of it.
	 */
	loseConnection(): void;
} {
	const onDidLoseConnection = new Emitter<void>();
	const granted = new Set<string>();
	const mainThread = new class extends mock<MainThreadExtensionServiceShape>() {
		override async $acquireExtensionLock(callId: string, extensionId: string): Promise<void> {
			await queue.acquire(callId, extensionId);
			granted.add(callId);
		}
		override async $releaseExtensionLock(callId: string): Promise<void> {
			granted.delete(callId);
			queue.release(callId);
		}
	}();
	const locks: ExtensionLock[] = [];
	const extensionLocks = new class extends mock<IExtHostExtensionLocks>() {
		override createLock(extensionId: ExtensionIdentifier): ExtensionLock {
			const lock = new ExtensionLock(extensionId, mainThread, onDidLoseConnection.event);
			locks.push(lock);
			return lock;
		}
		override async closeAll(): Promise<void> {
			await Promise.all(locks.map(lock => lock.close()));
		}
	}();
	return {
		extensionLocks,
		loseConnection() {
			for (const callId of [...granted]) {
				granted.delete(callId);
				queue.release(callId);
			}
			onDidLoseConnection.fire();
		}
	};
}
