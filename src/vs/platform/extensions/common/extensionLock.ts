/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, SequencerByKey } from '../../../base/common/async.js';
import { Disposable, DisposableMap, toDisposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ExtensionIdentifier } from './extensions.js';

export const IExtensionLockService = createDecorator<IExtensionLockService>('extensionLockService');

export const ipcExtensionLockChannelName = 'extensionLock';

/**
 * Owns the locks behind `ExtensionContext.withLock`. There is one lock per extension and it is
 * exclusive across all windows of the application, so its state lives outside of the window: in
 * the main process on desktop and in Web Locks on the web.
 *
 * A window asks on behalf of its extension hosts and releases what an extension host held when
 * that extension host goes away. The owner of the locks releases what a window held when the
 * window goes away.
 */
export interface IExtensionLockService {

	readonly _serviceBrand: undefined;

	/**
	 * Queues the request for the lock of the extension. Requests are granted in the order they
	 * were made.
	 *
	 * @returns A promise that resolves once the request holds the lock, and that rejects with a
	 * cancellation error when the request is released before that.
	 */
	acquire(requestId: string, extensionId: string): Promise<void>;

	/**
	 * Gives up the lock when the request holds it, and takes the request out of the queue when
	 * it is still waiting.
	 */
	release(requestId: string): Promise<void>;
}

/**
 * Grants the lock of each extension to one request at a time, in the order of the requests.
 * Disposing the queue releases every request.
 */
export class ExtensionLockQueue extends Disposable {

	private readonly sequencer = new SequencerByKey<string>();
	/**
	 * Disposing a request releases it.
	 */
	private readonly requests = this._register(new DisposableMap<string>());

	/**
	 * @returns A promise that resolves once the request holds the lock, and that rejects with a
	 * cancellation error when the request is released before that.
	 */
	acquire(requestId: string, extensionId: string): Promise<void> {
		const granted = new DeferredPromise<void>();
		const released = new DeferredPromise<void>();
		this.requests.set(requestId, toDisposable(() => {
			void granted.cancel(); // only has an effect on a request that still waits
			void released.complete();
		}));
		void this.sequencer.queue(ExtensionIdentifier.toKey(extensionId), () => {
			void granted.complete(); // a no-op for a request that was released while it waited
			return released.p;
		});
		return granted.p;
	}

	release(requestId: string): void {
		this.requests.deleteAndDispose(requestId);
	}
}
