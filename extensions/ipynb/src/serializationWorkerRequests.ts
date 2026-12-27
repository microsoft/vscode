/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError, l10n, type CancellationToken, type Disposable, type NotebookData } from 'vscode';
import { hasKey, type NotebookSerializerWorkerResponse, type SerializedError } from './common';
import { DeferredPromise, generateUuid } from './helper';

interface PendingSerializationRequest {
	data: NotebookData | undefined;
	readonly deferred: DeferredPromise<Uint8Array>;
	readonly cancellationListener: Disposable;
}

interface SerializationWorker {
	postMessage(message: { id: string; data: NotebookData }): void;
	terminate(): void;
}

/**
 * A worker serializes synchronously. Keep queued snapshots here until it is ready
 * so superseded saves can be canceled before they are cloned and sent.
 */
export class SerializationWorkerRequests {
	private readonly requests = new Map<string, PendingSerializationRequest>();
	private activeId: string | undefined;

	constructor(private readonly worker: SerializationWorker) { }

	public serialize(data: NotebookData, token: CancellationToken): Promise<Uint8Array> {
		const id = generateUuid();
		const deferred = new DeferredPromise<Uint8Array>();
		const cancellationListener = token.onCancellationRequested(() => {
			void this.take(id)?.deferred.cancel();
		});
		this.requests.set(id, { data, deferred, cancellationListener });
		this.dispatch();
		return deferred.p;
	}

	private dispatch(): void {
		if (this.activeId !== undefined) {
			return;
		}
		for (const [id, request] of this.requests) {
			if (request.data) {
				try {
					this.worker.postMessage({ id, data: request.data });
					request.data = undefined;
					this.activeId = id;
					return;
				} catch (error) {
					void this.take(id)?.deferred.error(error);
				}
			}
		}
	}

	public handleResponse(response: NotebookSerializerWorkerResponse): void {
		if (response.id !== this.activeId) {
			return;
		}
		// A canceled request still occupies the worker until its response arrives.
		this.activeId = undefined;
		const request = this.take(response.id);
		if (request) {
			if (hasKey(response, { error: true })) {
				const error = response.error;
				console.error('[IPynb] Worker serialization failed:', error.invalidOutputCellIndex === undefined ? error.name : `invalid error output JSON in cell ${error.invalidOutputCellIndex + 1}`);
				void request.deferred.error(toError(error));
			} else {
				void request.deferred.complete(response.data);
			}
		}
		this.dispatch();
	}

	public dispose(reason?: string): void {
		const error = reason ? workerFailure(reason, this.requests.size) : new CancellationError();
		this.activeId = undefined;
		for (const id of this.requests.keys()) {
			void this.take(id)?.deferred.error(error);
		}
		void this.worker.terminate();
	}

	private take(id: string): PendingSerializationRequest | undefined {
		const request = this.requests.get(id);
		if (request) {
			this.requests.delete(id);
			request.cancellationListener.dispose();
		}
		return request;
	}
}

export function workerFailure(reason: string, requestCount: number): Error {
	console.error(`[IPynb] Serializer worker ${reason}. Pending requests: ${requestCount}.`);
	return new Error(l10n.t("The notebook serializer stopped unexpectedly. Try saving again. If this keeps happening, turn off 'ipynb.experimental.serialization' in Settings and save again."));
}

export function invalidOutputError(cellIndex: number): SyntaxError {
	return new SyntaxError(l10n.t("Cell {0} has invalid error output. Copy any outputs you need from that cell, then use 'Clear Cell Outputs' and save again.", cellIndex + 1));
}

function toError(serialized: SerializedError): Error {
	if (serialized.invalidOutputCellIndex !== undefined) {
		return invalidOutputError(serialized.invalidOutputCellIndex);
	}
	const error = new Error(serialized.message);
	error.name = serialized.name;
	if (serialized.stack) {
		error.stack = serialized.stack;
	}
	return error;
}
