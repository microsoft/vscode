/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../base/common/async.js';
import { CancellationError, onUnexpectedError } from '../../../base/common/errors.js';
import { Iterable } from '../../../base/common/iterator.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { autorun, IObservable } from '../../../base/common/observable.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IExtensionLockService } from '../../../platform/extensions/common/extensionLock.js';

interface ILockRequest {
	readonly extensionId: string;
	/**
	 * Settles the call of the extension host: resolves once it holds the lock.
	 */
	readonly granted: DeferredPromise<void>;
	/**
	 * The request in the queue of the lock service, `undefined` while this request is not queued.
	 */
	requestId: string | undefined;
}

/**
 * Relays the lock requests of one extension host to the {@link IExtensionLockService}, and gives
 * back what the extension host holds as soon as it can no longer be reached. This is what keeps
 * a lock from staying with an extension host that crashed, was killed, or went offline.
 */
export class MainThreadExtensionLocks extends Disposable {

	private readonly _requests = new Map<string, ILockRequest>();
	private _isClosed = false;

	constructor(
		isConnected: IObservable<boolean>,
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
	 * Whether the extension host holds a lock.
	 */
	get holdsLock(): boolean {
		return Iterable.some(this._requests.values(), request => request.granted.isResolved);
	}

	/**
	 * @returns A promise that resolves once the extension host holds the lock of the extension.
	 */
	acquire(callId: string, extensionId: string): Promise<void> {
		if (this._isClosed) {
			return Promise.reject(new CancellationError());
		}
		const request: ILockRequest = { extensionId, granted: new DeferredPromise<void>(), requestId: undefined };
		this._requests.set(callId, request);
		this._enqueue(callId, request);
		return request.granted.p;
	}

	/**
	 * Gives up the lock when the extension host holds it, and stops waiting for it otherwise.
	 */
	release(callId: string): void {
		const request = this._requests.get(callId);
		if (request) {
			this._requests.delete(callId);
			this._dequeue(request);
			void request.granted.cancel(); // only has an effect on a request that still waits
		}
	}

	/**
	 * The extension host is about to be stopped. It keeps what it holds, but it is granted
	 * nothing more: a task that starts now could not finish.
	 */
	close(): void {
		this._isClosed = true;
		for (const [callId, request] of this._requests) {
			if (!request.granted.isSettled) {
				this.release(callId);
			}
		}
	}

	override dispose(): void {
		for (const callId of [...this._requests.keys()]) {
			this.release(callId);
		}
		super.dispose();
	}

	private _enqueue(callId: string, request: ILockRequest): void {
		const requestId = request.requestId = generateUuid();
		this._extensionLockService.acquire(requestId, request.extensionId).then(
			() => {
				// Nothing to do for a request that left the queue meanwhile, leaving also gives the lock back
				if (request.requestId === requestId) {
					void request.granted.complete();
				}
			},
			error => {
				if (request.requestId === requestId) {
					this._requests.delete(callId);
					void request.granted.error(error);
				}
			}
		);
	}

	private _dequeue(request: ILockRequest): void {
		if (request.requestId) {
			this._extensionLockService.release(request.requestId).catch(onUnexpectedError);
			request.requestId = undefined;
		}
	}

	/**
	 * The extension host cannot be reached: it has exited, or it is remote and the connection to
	 * it is lost. A remote extension host keeps running and may reconnect hours later, holding a
	 * lock for it until then would block every other window.
	 */
	private _leaveQueue(): void {
		for (const [callId, request] of this._requests) {
			this._dequeue(request);
			if (request.granted.isSettled) {
				// The lock is lost. A request that still waits is kept, it queues again once the
				// extension host is back.
				this._requests.delete(callId);
			}
		}
	}

	private _rejoinQueue(): void {
		for (const [callId, request] of this._requests) {
			if (!request.requestId) {
				this._enqueue(callId, request);
			}
		}
	}
}
