/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { abortOnDispose } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ExtensionLockQueue, IExtensionLockService } from '../../../../platform/extensions/common/extensionLock.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';

/**
 * The web has no process that outlives its windows. Web Locks do that job: they are exclusive
 * across all windows of the origin, they are granted in the order they were requested, and the
 * browser takes them back from a window that is gone.
 */
export class WebLocksExtensionLockService extends Disposable implements IExtensionLockService {

	declare readonly _serviceBrand: undefined;

	/**
	 * Disposing a request releases it.
	 */
	private readonly requests = this._register(new DisposableMap<string, DisposableStore>());

	acquire(requestId: string, extensionId: string): Promise<void> {
		const granted = new DeferredPromise<void>();
		const released = new DeferredPromise<void>();
		const request = new DisposableStore();
		this.requests.set(requestId, request);
		request.add(toDisposable(() => {
			void granted.cancel(); // only has an effect on a request that still waits
			void released.complete();
		}));
		// Takes a request that still waits out of the queue of the browser
		const signal = abortOnDispose(request);
		mainWindow.navigator.locks.request(`vscode.extensionLock/${ExtensionIdentifier.toKey(extensionId)}`, { signal }, () => {
			void granted.complete(); // a no-op for a request that was released while it waited
			return released.p;
		}).catch(error => granted.error(error));
		return granted.p;
	}

	async release(requestId: string): Promise<void> {
		this.requests.deleteAndDispose(requestId);
	}
}

/**
 * A browser only offers Web Locks in a secure context. Without them the lock of an extension
 * is exclusive within this window, but not across windows.
 */
export class WindowExtensionLockService extends Disposable implements IExtensionLockService {

	declare readonly _serviceBrand: undefined;

	private readonly queue = this._register(new ExtensionLockQueue());

	constructor(@ILogService logService: ILogService) {
		super();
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
