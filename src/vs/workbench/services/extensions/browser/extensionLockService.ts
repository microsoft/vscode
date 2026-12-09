/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ExtensionLockQueue, IExtensionLockService } from '../../../../platform/extensions/common/extensionLock.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';

interface IWebLockRequest {
	readonly withdrawn: AbortController;
	readonly released: DeferredPromise<void>;
}

/**
 * The web has no process that outlives its windows. Web Locks do that job: they are exclusive
 * across all windows of the origin, they are granted in the order they were requested, and the
 * browser takes them back from a window that is gone.
 */
export class WebLocksExtensionLockService implements IExtensionLockService {

	declare readonly _serviceBrand: undefined;

	private readonly requests = new Map<string, IWebLockRequest>();

	acquire(requestId: string, extensionId: string): Promise<void> {
		const request: IWebLockRequest = { withdrawn: new AbortController(), released: new DeferredPromise<void>() };
		this.requests.set(requestId, request);
		return new Promise<void>((resolve, reject) => {
			const held = mainWindow.navigator.locks.request(`vscode.extensionLock/${ExtensionIdentifier.toKey(extensionId)}`, { signal: request.withdrawn.signal }, () => {
				resolve();
				return request.released.p;
			});
			held.catch(error => reject(request.withdrawn.signal.aborted ? new CancellationError() : error));
		});
	}

	async release(requestId: string): Promise<void> {
		const request = this.requests.get(requestId);
		if (request) {
			this.requests.delete(requestId);
			request.withdrawn.abort(); // only has an effect on a request that still waits
			void request.released.complete();
		}
	}
}

/**
 * A browser only offers Web Locks in a secure context. Without them the lock of an extension
 * is exclusive within this window, but not across windows.
 */
export class WindowExtensionLockService implements IExtensionLockService {

	declare readonly _serviceBrand: undefined;

	private readonly queue = new ExtensionLockQueue();

	constructor(@ILogService logService: ILogService) {
		logService.warn('Web Locks are not available, most likely because this page is not served in a secure context. Extension locks are only exclusive within this window.');
	}

	acquire(requestId: string, extensionId: string): Promise<void> {
		return this.queue.acquire(requestId, extensionId);
	}

	async release(requestId: string): Promise<void> {
		this.queue.release(requestId);
	}
}

if (mainWindow.navigator.locks) {
	registerSingleton(IExtensionLockService, WebLocksExtensionLockService, InstantiationType.Delayed);
} else {
	registerSingleton(IExtensionLockService, WindowExtensionLockService, InstantiationType.Delayed);
}
