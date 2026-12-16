/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError, l10n, type CancellationToken, type Disposable, type NotebookData } from 'vscode';
import { hasKey, type NotebookSerializerWorkerResponse, type SerializedError } from './common';

export function deepClone<T>(obj: T): T {
	if (obj === null || typeof obj !== 'object') {
		return obj;
	}
	if (obj instanceof RegExp) {
		// See https://github.com/microsoft/TypeScript/issues/10990
		return obj;
	}
	if (Array.isArray(obj)) {
		return obj.map(item => deepClone(item)) as unknown as T;
	}
	const result = {};
	for (const key of Object.keys(obj as object) as Array<keyof T>) {
		const value = obj[key];
		if (value && typeof value === 'object') {
			(result as T)[key] = deepClone(value);
		} else {
			(result as T)[key] = value;
		}
	}
	return result as T;
}

// from https://github.com/microsoft/vscode/blob/43ae27a30e7b5e8711bf6b218ee39872ed2b8ef6/src/vs/base/common/objects.ts#L117
export function objectEquals(one: any, other: any) {
	if (one === other) {
		return true;
	}
	if (one === null || one === undefined || other === null || other === undefined) {
		return false;
	}
	if (typeof one !== typeof other) {
		return false;
	}
	if (typeof one !== 'object') {
		return false;
	}
	if ((Array.isArray(one)) !== (Array.isArray(other))) {
		return false;
	}

	let i: number;
	let key: string;

	if (Array.isArray(one)) {
		if (one.length !== other.length) {
			return false;
		}
		for (i = 0; i < one.length; i++) {
			if (!objectEquals(one[i], other[i])) {
				return false;
			}
		}
	} else {
		const oneKeys: string[] = [];

		for (key in one) {
			oneKeys.push(key);
		}
		oneKeys.sort();
		const otherKeys: string[] = [];
		for (key in other) {
			otherKeys.push(key);
		}
		otherKeys.sort();
		if (!objectEquals(oneKeys, otherKeys)) {
			return false;
		}
		for (i = 0; i < oneKeys.length; i++) {
			if (!objectEquals(one[oneKeys[i]], other[oneKeys[i]])) {
				return false;
			}
		}
	}

	return true;
}

/**
 * A helper to delay/debounce execution of a task, includes cancellation/disposal support.
 * Pulled from https://github.com/microsoft/vscode/blob/3059063b805ed0ac10a6d9539e213386bfcfb852/extensions/markdown-language-features/src/util/async.ts
 */
export class Delayer<T> {

	public defaultDelay: number;
	private _timeout: any; // Timer
	private _cancelTimeout: Promise<T | null> | null;
	private _onSuccess: ((value: T | PromiseLike<T> | undefined) => void) | null;
	private _task: ITask<T> | null;

	constructor(defaultDelay: number) {
		this.defaultDelay = defaultDelay;
		this._timeout = null;
		this._cancelTimeout = null;
		this._onSuccess = null;
		this._task = null;
	}

	dispose() {
		this._doCancelTimeout();
	}

	public trigger(task: ITask<T>, delay: number = this.defaultDelay): Promise<T | null> {
		this._task = task;
		if (delay >= 0) {
			this._doCancelTimeout();
		}

		if (!this._cancelTimeout) {
			this._cancelTimeout = new Promise<T | undefined>((resolve) => {
				this._onSuccess = resolve;
			}).then(() => {
				this._cancelTimeout = null;
				this._onSuccess = null;
				const result = this._task && this._task?.();
				this._task = null;
				return result;
			});
		}

		if (delay >= 0 || this._timeout === null) {
			this._timeout = setTimeout(() => {
				this._timeout = null;
				this._onSuccess?.(undefined);
			}, delay >= 0 ? delay : this.defaultDelay);
		}

		return this._cancelTimeout;
	}

	private _doCancelTimeout(): void {
		if (this._timeout !== null) {
			clearTimeout(this._timeout);
			this._timeout = null;
		}
	}
}

export interface ITask<T> {
	(): T;
}


/**
 * Copied from src/vs/base/common/uuid.ts
 */
export function generateUuid(): string {
	// use `randomUUID` if possible
	if (typeof crypto.randomUUID === 'function') {
		// see https://developer.mozilla.org/en-US/docs/Web/API/Window/crypto
		// > Although crypto is available on all windows, the returned Crypto object only has one
		// > usable feature in insecure contexts: the getRandomValues() method.
		// > In general, you should use this API only in secure contexts.

		return crypto.randomUUID.bind(crypto)();
	}

	// prep-work
	const _data = new Uint8Array(16);
	const _hex: string[] = [];
	for (let i = 0; i < 256; i++) {
		_hex.push(i.toString(16).padStart(2, '0'));
	}

	// get data
	crypto.getRandomValues(_data);

	// set version bits
	_data[6] = (_data[6] & 0x0f) | 0x40;
	_data[8] = (_data[8] & 0x3f) | 0x80;

	// print as string
	let i = 0;
	let result = '';
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += '-';
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += '-';
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += '-';
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += '-';
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	result += _hex[_data[i++]];
	return result;
}

export type ValueCallback<T = unknown> = (value: T | Promise<T>) => void;

const enum DeferredOutcome {
	Resolved,
	Rejected
}


/**
 * Creates a promise whose resolution or rejection can be controlled imperatively.
 */
export class DeferredPromise<T> {

	private completeCallback!: ValueCallback<T>;
	private errorCallback!: (err: unknown) => void;
	private outcome?: { outcome: DeferredOutcome.Rejected; value: any } | { outcome: DeferredOutcome.Resolved; value: T };

	public get isRejected() {
		return this.outcome?.outcome === DeferredOutcome.Rejected;
	}

	public get isResolved() {
		return this.outcome?.outcome === DeferredOutcome.Resolved;
	}

	public get isSettled() {
		return !!this.outcome;
	}

	public get value() {
		return this.outcome?.outcome === DeferredOutcome.Resolved ? this.outcome?.value : undefined;
	}

	public readonly p: Promise<T>;

	constructor() {
		this.p = new Promise<T>((c, e) => {
			this.completeCallback = c;
			this.errorCallback = e;
		});
	}

	public complete(value: T) {
		return new Promise<void>(resolve => {
			this.completeCallback(value);
			this.outcome = { outcome: DeferredOutcome.Resolved, value };
			resolve();
		});
	}

	public error(err: unknown) {
		return new Promise<void>(resolve => {
			this.errorCallback(err);
			this.outcome = { outcome: DeferredOutcome.Rejected, value: err };
			resolve();
		});
	}

	public cancel() {
		return this.error(new CancellationError());
	}
}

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
