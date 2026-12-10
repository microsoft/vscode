/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import { DeferredPromise } from '../../../base/common/async.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ExtensionIdentifier, ExtensionIdentifierMap } from '../../../platform/extensions/common/extensions.js';
import { createDecorator } from '../../../platform/instantiation/common/instantiation.js';
import { MainContext, MainThreadExtensionServiceShape } from './extHost.protocol.js';
import { IExtHostRpcService } from './extHostRpcService.js';

export const IExtHostExtensionLocks = createDecorator<IExtHostExtensionLocks>('IExtHostExtensionLocks');

export interface IExtHostExtensionLocks {

	readonly _serviceBrand: undefined;

	/**
	 * Creates the lock an extension uses while it is activated.
	 */
	createLock(extensionId: ExtensionIdentifier): ExtensionLock;

	/**
	 * Prepares the extension for its deactivation: its lock rejects calls from now on and the
	 * tasks that run are told to wrap up.
	 *
	 * @returns A promise that resolves once those tasks have settled.
	 */
	close(extensionId: ExtensionIdentifier): Promise<void>;

	/**
	 * {@link close Closes} the locks of all extensions, including the ones of extensions that
	 * get activated later.
	 */
	closeAll(): Promise<void>;

	/**
	 * The main thread lost the connection to this extension host and took its locks back. The
	 * tasks that run are told to wrap up, and the calls that wait ask for the lock again.
	 */
	handleConnectionLost(): void;
}

export class ExtHostExtensionLocks implements IExtHostExtensionLocks {

	declare readonly _serviceBrand: undefined;

	private readonly _proxy: MainThreadExtensionServiceShape;
	private readonly _locks = new ExtensionIdentifierMap<ExtensionLock>();
	private readonly _onDidLoseConnection = new Emitter<void>();
	private _isClosed = false;

	constructor(@IExtHostRpcService extHostRpc: IExtHostRpcService) {
		this._proxy = extHostRpc.getProxy(MainContext.MainThreadExtensionService);
	}

	createLock(extensionId: ExtensionIdentifier): ExtensionLock {
		const lock = new ExtensionLock(extensionId, this._proxy, this._onDidLoseConnection.event);
		this._locks.set(extensionId, lock);
		if (this._isClosed) {
			void lock.close();
		}
		return lock;
	}

	close(extensionId: ExtensionIdentifier): Promise<void> {
		return this._locks.get(extensionId)?.close() ?? Promise.resolve();
	}

	async closeAll(): Promise<void> {
		this._isClosed = true;
		await Promise.all([...this._locks.values()].map(lock => lock.close()));
	}

	handleConnectionLost(): void {
		this._onDidLoseConnection.fire();
	}
}

interface IRunningTask {
	readonly cancellation: CancellationTokenSource;
	/**
	 * Resolves once the task has settled and its lock is released.
	 */
	readonly done: Promise<void>;
}

/**
 * The lock of one extension, as its `ExtensionContext.withLock` sees it.
 *
 * Every call queues in the main thread and only runs once the main thread says that it holds
 * the lock. Nothing is queued here, so that two calls in this extension host wait for each other
 * exactly like two calls in different windows do.
 */
export class ExtensionLock {

	private readonly _extensionId: string;
	private readonly _waiting = new Set<string>();
	private readonly _running = new Set<IRunningTask>();
	private _isClosed = false;

	constructor(
		extensionId: ExtensionIdentifier,
		private readonly _proxy: MainThreadExtensionServiceShape,
		private readonly _onDidLoseConnection: Event<void>,
	) {
		this._extensionId = extensionId.value;
	}

	async withLock<R>(task: (token: vscode.CancellationToken) => Thenable<R>): Promise<R> {
		const callId = await this._acquire();

		const cancellation = new CancellationTokenSource();
		const connectionListener = this._onDidLoseConnection(() => cancellation.cancel()); // the lock is lost
		const done = new DeferredPromise<void>();
		const running: IRunningTask = { cancellation, done: done.p };
		this._running.add(running);
		try {
			this._assertOpen(); // closed while this call waited, and granted nevertheless
			return await task(cancellation.token);
		} finally {
			this._running.delete(running);
			connectionListener.dispose();
			cancellation.dispose();
			this._release(callId);
			void done.complete();
		}
	}

	/**
	 * @returns A promise that resolves once the tasks that run have settled.
	 */
	async close(): Promise<void> {
		this._isClosed = true;
		for (const callId of this._waiting) {
			this._release(callId); // makes the call that waits fail
		}
		for (const running of this._running) {
			running.cancellation.cancel();
		}
		await Promise.all([...this._running].map(running => running.done));
	}

	/**
	 * @returns The id of the call that holds the lock.
	 */
	private async _acquire(): Promise<string> {
		while (true) {
			this._assertOpen();

			const callId = generateUuid();
			const connectionLost = Event.toPromise(this._onDidLoseConnection);
			this._waiting.add(callId);
			try {
				const isGranted = await Promise.race([
					this._proxy.$acquireExtensionLock(callId, this._extensionId).then(() => true),
					connectionLost.then(() => false),
				]);
				if (isGranted) {
					return callId;
				}
			} catch (error) {
				this._assertOpen(); // the call stopped waiting because the lock was closed
				throw error;
			} finally {
				this._waiting.delete(callId);
				connectionLost.cancel();
			}

			// The connection was lost while this call waited. Its answer can no longer be trusted:
			// a grant that was sent before the connection was lost only arrives once the
			// connection is back, long after the main thread took that lock back. So this call is
			// given up, and the lock is asked for again.
			this._release(callId);
		}
	}

	/**
	 * The answer of the main thread is not awaited. It can take hours when the connection to a
	 * remote window is lost, and it never comes once this extension host is told to terminate.
	 * Neither the result of a task nor the shutdown should wait for that.
	 */
	private _release(callId: string): void {
		this._proxy.$releaseExtensionLock(callId).catch(onUnexpectedError);
	}

	private _assertOpen(): void {
		if (this._isClosed) {
			throw new Error(`The lock of extension '${this._extensionId}' is no longer available because the extension is being deactivated.`);
		}
	}
}
