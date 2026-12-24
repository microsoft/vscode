/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout } from '../../../base/common/async.js';
import { CancellationError, onUnexpectedError } from '../../../base/common/errors.js';
import { Iterable } from '../../../base/common/iterator.js';
import { Lazy } from '../../../base/common/lazy.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun, IObservable } from '../../../base/common/observable.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IExtensionLockService } from '../../../platform/extensions/common/extensionLock.js';
import { extensionHostTerminationBudgetMs } from '../../services/extensions/common/extensionHostProtocol.js';
import { ExtHostExtensionServiceShape } from '../common/extHost.protocol.js';

/**
 * A call of the extension host that waits for the lock or holds it. Disposing it gives up the
 * lock, or stops waiting for it.
 */
class LockRequest extends Disposable {

	/**
	 * Settles the call of the extension host: resolves once it holds the lock.
	 */
	readonly granted = new DeferredPromise<void>();

	/**
	 * The place of this request in the queue of the lock service, empty while it is not queued.
	 * Disposing the place leaves the queue, which also gives the lock back.
	 */
	readonly place = this._register(new MutableDisposable<DisposableStore>());

	constructor(readonly extensionId: string) {
		super();
		this._register(toDisposable(() => {
			void this.granted.cancel(); // only has an effect on a request that still waits
		}));
	}
}

/**
 * Relays the lock requests of one extension host to the {@link IExtensionLockService}, and gives
 * back what the extension host holds as soon as it can no longer be reached. This is what keeps
 * a lock from staying with an extension host that crashed, was killed, or went offline.
 */
export class MainThreadExtensionLocks extends Disposable {

	private readonly _requests = this._register(new DisposableMap<string, LockRequest>());
	private readonly _drained = new Lazy(() => this._drain());

	constructor(
		isConnected: IObservable<boolean>,
		private readonly _extHostExtensionService: ExtHostExtensionServiceShape,
		private readonly _extensionLockService: IExtensionLockService,
	) {
		super();

		this._register(autorun(reader => {
			if (isConnected.read(reader)) {
				this._rejoinQueue();
			} else {
				this._leaveQueue();
			}
		}));
	}

	/**
	 * @returns A promise that resolves once the extension host holds the lock of the extension.
	 */
	acquire(callId: string, extensionId: string): Promise<void> {
		if (this._drained.hasValue) {
			return Promise.reject(new CancellationError());
		}
		const request = new LockRequest(extensionId);
		this._requests.set(callId, request);
		this._enqueue(callId, request);
		return request.granted.p;
	}

	/**
	 * Gives up the lock when the extension host holds it, and stops waiting for it otherwise.
	 */
	release(callId: string): void {
		this._requests.deleteAndDispose(callId);
	}

	/**
	 * The extension host is about to be stopped. It keeps what it holds, but it is granted
	 * nothing more: a task that starts now could not finish.
	 *
	 * Draining again does not start over: the extension host gets its time to finish once.
	 *
	 * @returns A promise that resolves once the extension host has no task left that holds a
	 * lock, or has given up waiting for those tasks.
	 */
	drain(): Promise<void> {
		return this._drained.value;
	}

	private async _drain(): Promise<void> {
		for (const [callId, request] of this._requests) {
			if (!request.granted.isSettled) {
				this.release(callId);
			}
		}
		// Only an extension host that holds a lock is asked to wait for its tasks. One that hangs
		// never answers, and every window would then take the whole termination budget to close,
		// whether or not an extension uses a lock.
		if (Iterable.some(this._requests.values(), request => request.granted.isResolved)) {
			// The extension host limits the time itself, this only guards against one that does not answer
			await raceTimeout(this._extHostExtensionService.$drainExtensionLocks(), extensionHostTerminationBudgetMs);
		}
	}

	private _enqueue(callId: string, request: LockRequest): void {
		const requestId = generateUuid();
		const place = request.place.value = new DisposableStore();
		place.add(toDisposable(() => {
			this._extensionLockService.release(requestId).catch(onUnexpectedError);
		}));
		this._extensionLockService.acquire(requestId, request.extensionId).then(
			() => {
				// Nothing to do for a request that left the queue meanwhile, leaving also gives the lock back
				if (!place.isDisposed) {
					void request.granted.complete();
				}
			},
			error => {
				if (!place.isDisposed) {
					void request.granted.error(error);
					this.release(callId);
				}
			}
		);
	}

	/**
	 * The extension host cannot be reached: it has exited, or it is remote and the connection to
	 * it is lost. A remote extension host keeps running and may reconnect hours later, holding a
	 * lock for it until then would block every other window.
	 */
	private _leaveQueue(): void {
		for (const [callId, request] of this._requests) {
			if (request.granted.isSettled) {
				this.release(callId); // the lock is lost
			} else {
				request.place.clear(); // keeps waiting, it queues again once the extension host is back
			}
		}
	}

	private _rejoinQueue(): void {
		for (const [callId, request] of this._requests) {
			if (!request.place.value) {
				this._enqueue(callId, request);
			}
		}
	}
}
