/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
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
	const mainThread = new class extends mock<MainThreadExtensionServiceShape>() {
		override $acquireExtensionLock(callId: string, extensionId: string): Promise<void> {
			return queue.acquire(callId, extensionId);
		}
		override async $releaseExtensionLock(callId: string): Promise<void> {
			queue.release(callId);
		}
	}();
	const locks: ExtensionLock[] = [];
	return new class extends mock<IExtHostExtensionLocks>() {
		override createLock(extensionId: ExtensionIdentifier): ExtensionLock {
			const lock = new ExtensionLock(extensionId, mainThread, Event.None);
			locks.push(lock);
			return lock;
		}
		override async closeAll(): Promise<void> {
			await Promise.all(locks.map(lock => lock.close()));
		}
	}();
}
