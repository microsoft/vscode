/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, fork } from 'child_process';
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'fs/promises';
import { DeferredPromise, Promises, raceTimeout, timeout } from '../../../../base/common/async.js';
import { getErrorCode } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { createRequire } from 'module';
import { appendFileSync, mkdirSync } from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { userInfo } from 'os';
import { StringDecoder } from 'string_decoder';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';
import { CapiReplayProxy, type CapiReplayMode, type ICapiReplayResponse } from './e2e/harness/capiReplayProxy.js';
import { dirname, resolve as resolvePath } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import {
	ContentEncoding,
	type CreateResourceWatchParams,
	type CreateResourceWatchResult,
	ResourceType,
	ResourceWriteMode,
	SubscribeResult,
	type DispatchActionParams,
	type ResourceCopyParams,
	type ResourceCopyResult,
	type ResourceDeleteParams,
	type ResourceDeleteResult,
	type ResourceListParams,
	type ResourceListResult,
	type ResourceMkdirParams,
	type ResourceMkdirResult,
	type ResourceMoveParams,
	type ResourceMoveResult,
	type ResourceReadParams,
	type ResourceReadResult,
	type ResourceRequestParams,
	type ResourceRequestResult,
	type ResourceResolveParams,
	type ResourceResolveResult,
	type ResourceWriteParams,
	type ResourceWriteResult,
} from '../../common/state/protocol/commands.js';
import { ActionType, type ActionEnvelope } from '../../common/state/sessionActions.js';
import type { SessionAddedParams } from '../../common/state/protocol/notifications.js';
import { MessageKind, mergeSessionWithDefaultChat, type ChatState, type ISessionWithDefaultChat, type SessionState } from '../../common/state/sessionState.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { AgentHostCodexAgentBinaryArgsEnvVar, AgentHostCodexAgentCodexHomeEnvVar, AgentHostCodexAgentEnabledEnvVar } from '../../common/agentService.js';
import {
	AhpErrorCodes,
	isJsonRpcNotification,
	isJsonRpcRequest,
	isJsonRpcResponse,
	JsonRpcErrorCodes,
	ProtocolError,
	type AhpNotification,
	type JsonRpcNotification,
	type JsonRpcRequest,
	type JsonRpcErrorResponse,
	type JsonRpcSuccessResponse,
	type ProtocolMessage,
} from '../../common/state/sessionProtocol.js';
import { AhpSnapshotRecorder, type IAhpSnapshotNormalization, type IAhpSnapshotOptions } from './e2e/harness/ahpSnapshot.js';
import { recordAhpSurface } from './ahpSurfaceCoverage.js';
import { isCI, isWindows } from '../../../../base/common/platform.js';
import { killTree } from '../../../../base/node/processes.js';
import { createIsolatedProviderEnvironment } from './providerTestEnvironment.js';
import { defaultChatChannel, rememberDefaultChats, rememberSubscribedDefaultChat } from './hostDefaultChats.js';

export { defaultChatChannel };

const AGENT_HOST_E2E_COVERAGE = process.env['AGENT_HOST_E2E_COVERAGE'] === '1';

// ---- JSON-RPC test client ---------------------------------------------------

interface IPendingCall {
	resolve: (result: unknown) => void;
	reject: (err: Error) => void;
}

/**
 * Default bound for one protocol request or notification wait. Short locally
 * so a wedged host fails fast; longer on CI, where the E2E entrypoints run in
 * parallel on a shared agent and contention alone can push a call past 5s.
 */
function getProtocolOperationTimeout(): number {
	if (AGENT_HOST_E2E_COVERAGE) {
		return 30_000;
	}
	if (isCI) {
		return 20_000;
	}
	return isWindows ? 8_000 : 5_000;
}

type ReverseRequestMethod =
	| 'createResourceWatch'
	| 'resourceRequest'
	| 'resourceRead'
	| 'resourceList'
	| 'resourceResolve'
	| 'resourceWrite'
	| 'resourceMkdir'
	| 'resourceDelete'
	| 'resourceMove'
	| 'resourceCopy';

type ReverseRequestParamsByMethod = {
	createResourceWatch: CreateResourceWatchParams;
	resourceRequest: ResourceRequestParams;
	resourceRead: ResourceReadParams;
	resourceList: ResourceListParams;
	resourceResolve: ResourceResolveParams;
	resourceWrite: ResourceWriteParams;
	resourceMkdir: ResourceMkdirParams;
	resourceDelete: ResourceDeleteParams;
	resourceMove: ResourceMoveParams;
	resourceCopy: ResourceCopyParams;
};

type ReverseRequestResultByMethod = {
	createResourceWatch: CreateResourceWatchResult;
	resourceRequest: ResourceRequestResult;
	resourceRead: ResourceReadResult;
	resourceList: ResourceListResult;
	resourceResolve: ResourceResolveResult;
	resourceWrite: ResourceWriteResult;
	resourceMkdir: ResourceMkdirResult;
	resourceDelete: ResourceDeleteResult;
	resourceMove: ResourceMoveResult;
	resourceCopy: ResourceCopyResult;
};

/** A reverse request the host sent to the client, as observed on the wire. */
export interface IServedReverseRequest {
	readonly method: ReverseRequestMethod;
	/** The resource the request targets, or `undefined` if it carries none. */
	readonly uri: string | undefined;
}

export class TestProtocolClient {
	private readonly _ws: WebSocket;
	private readonly _socketClosed: Promise<void>;
	private readonly _ahpSnapshot = new AhpSnapshotRecorder();
	private _nextId = 1;
	private readonly _pendingCalls = new Map<number, IPendingCall>();
	private readonly _notifications: AhpNotification[] = [];
	private readonly _notifWaiters: { predicate: (n: AhpNotification) => boolean; resolve: (n: AhpNotification) => void; reject: (err: Error) => void; dispose: () => void }[] = [];
	private _nextWatchId = 1;
	private _closed = false;
	/**
	 * Reverse requests this client has served, in arrival order. Lets a test
	 * assert that the host actually reached back to the client for filesystem
	 * access rather than resolving a path locally. `uri` is absent when the
	 * request carries no resource (rather than being recorded as an empty
	 * string, which would be indistinguishable from a real one).
	 */
	private readonly _servedReverseRequests: IServedReverseRequest[] = [];

	constructor(
		port: number,
		private readonly _takeReplayError?: () => Error | undefined,
		private readonly _setWorkingDirectory?: (workingDirectory: string) => void,
	) {
		this._ws = new WebSocket(`ws://127.0.0.1:${port}`);
		this._socketClosed = new Promise(resolve => this._ws.once('close', () => resolve()));
	}

	async connect(): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			this._ws.on('open', () => {
				this._ws.on('message', (data: Buffer | string) => {
					const text = typeof data === 'string' ? data : data.toString('utf-8');
					const msg = JSON.parse(text) as ProtocolMessage;
					// The host pings clients that are silent for a while, so whether a test sees a ping depends only on its duration.
					if (isJsonRpcRequest(msg) && msg.method === 'ping') {
						this._ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null }));
						return;
					}
					this._ahpSnapshot.record('s2c', msg);
					this._handleMessage(msg);
				});
				resolve();
			});
			this._ws.on('error', reject);
		});
	}

	private _handleMessage(msg: ProtocolMessage): void {
		if (isJsonRpcResponse(msg)) {
			const pending = this._pendingCalls.get(msg.id);
			if (pending) {
				this._pendingCalls.delete(msg.id);
				const errResp = msg as JsonRpcErrorResponse;
				if (errResp.error) {
					pending.reject(new ProtocolError(errResp.error.code, errResp.error.message, errResp.error.data));
				} else {
					rememberDefaultChats((msg as JsonRpcSuccessResponse).result);
					pending.resolve((msg as JsonRpcSuccessResponse).result);
				}
			}
		} else if (isJsonRpcRequest(msg)) {
			recordAhpSurface('command', msg.method);
			void this._handleServerRequest(msg);
		} else if (isJsonRpcNotification(msg)) {
			const notif = msg;
			recordAhpSurface('notification', notif.method);
			if (notif.method === 'action') {
				const envelope = notif.params as unknown as ActionEnvelope | undefined;
				recordAhpSurface('action', envelope?.action?.type ?? '');
			}
			rememberDefaultChats(notif.params);
			this._notifications.push(notif);
			this._flushNotificationWaiters();
		}
	}

	private async _handleServerRequest(msg: JsonRpcRequest): Promise<void> {
		try {
			if (!this._isReverseRequestMethod(msg.method)) {
				throw new Error(`Unsupported reverse request method: ${msg.method}`);
			}
			const params = msg.params as { uri?: string; source?: string } | undefined;
			this._servedReverseRequests.push({ method: msg.method, uri: params?.uri ?? params?.source });
			const result = await this._handleServerRequestMethod(msg.method, msg.params as ReverseRequestParamsByMethod[ReverseRequestMethod]);
			const response: JsonRpcSuccessResponse = { jsonrpc: '2.0', id: msg.id, result };
			this._ahpSnapshot.record('c2s', response);
			this._ws.send(JSON.stringify(response));
		} catch (error) {
			const protocolError = this._toReverseRequestProtocolError(error);
			const response: JsonRpcErrorResponse = {
				jsonrpc: '2.0',
				id: msg.id,
				error: {
					code: protocolError.code,
					message: protocolError.message,
					data: protocolError.data,
				},
			};
			this._ahpSnapshot.record('c2s', response);
			this._ws.send(JSON.stringify(response));
		}
	}

	private _toReverseRequestProtocolError(error: unknown): ProtocolError {
		if (error instanceof ProtocolError) {
			return error;
		}
		const errorCodeValue: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
		const errorCode = typeof errorCodeValue === 'string' ? errorCodeValue : undefined;
		const message = error instanceof Error ? error.message : String(error);
		switch (errorCode) {
			case 'ENOENT':
			case 'ENOTDIR':
				return new ProtocolError(AhpErrorCodes.NotFound, message);
			case 'EACCES':
			case 'EPERM':
				return new ProtocolError(AhpErrorCodes.PermissionDenied, message);
			case 'EEXIST':
				return new ProtocolError(AhpErrorCodes.AlreadyExists, message);
			case 'ENOTEMPTY':
				return new ProtocolError(AhpErrorCodes.Conflict, message);
			default:
				return new ProtocolError(JsonRpcErrorCodes.InternalError, message);
		}
	}

	private _isReverseRequestMethod(method: string): method is ReverseRequestMethod {
		switch (method) {
			case 'createResourceWatch':
			case 'resourceRequest':
			case 'resourceRead':
			case 'resourceList':
			case 'resourceResolve':
			case 'resourceWrite':
			case 'resourceMkdir':
			case 'resourceDelete':
			case 'resourceMove':
			case 'resourceCopy':
				return true;
			default:
				return false;
		}
	}

	private _handleServerRequestMethod(method: 'resourceRequest', params: ResourceRequestParams): Promise<ResourceRequestResult>;
	private _handleServerRequestMethod(method: 'createResourceWatch', params: CreateResourceWatchParams): Promise<CreateResourceWatchResult>;
	private _handleServerRequestMethod(method: 'resourceRead', params: ResourceReadParams): Promise<ResourceReadResult>;
	private _handleServerRequestMethod(method: 'resourceList', params: ResourceListParams): Promise<ResourceListResult>;
	private _handleServerRequestMethod(method: 'resourceResolve', params: ResourceResolveParams): Promise<ResourceResolveResult>;
	private _handleServerRequestMethod(method: 'resourceWrite', params: ResourceWriteParams): Promise<ResourceWriteResult>;
	private _handleServerRequestMethod(method: 'resourceMkdir', params: ResourceMkdirParams): Promise<ResourceMkdirResult>;
	private _handleServerRequestMethod(method: 'resourceDelete', params: ResourceDeleteParams): Promise<ResourceDeleteResult>;
	private _handleServerRequestMethod(method: 'resourceMove', params: ResourceMoveParams): Promise<ResourceMoveResult>;
	private _handleServerRequestMethod(method: 'resourceCopy', params: ResourceCopyParams): Promise<ResourceCopyResult>;
	private _handleServerRequestMethod(
		method: ReverseRequestMethod,
		params: ReverseRequestParamsByMethod[ReverseRequestMethod],
	): Promise<ReverseRequestResultByMethod[ReverseRequestMethod]>;
	private async _handleServerRequestMethod(
		method: ReverseRequestMethod,
		params: ReverseRequestParamsByMethod[ReverseRequestMethod],
	): Promise<ReverseRequestResultByMethod[ReverseRequestMethod]> {
		switch (method) {
			case 'createResourceWatch':
				return this._createResourceWatch(params as CreateResourceWatchParams);
			case 'resourceRequest':
				return {};
			case 'resourceRead':
				return this._resourceRead(params as ResourceReadParams);
			case 'resourceList':
				return this._resourceList(params as ResourceListParams);
			case 'resourceResolve':
				return this._resourceResolve(params as ResourceResolveParams);
			case 'resourceWrite':
				return this._resourceWrite(params as ResourceWriteParams);
			case 'resourceMkdir':
				return this._resourceMkdir(params as ResourceMkdirParams);
			case 'resourceDelete':
				return this._resourceDelete(params as ResourceDeleteParams);
			case 'resourceMove':
				return this._resourceMove(params as ResourceMoveParams);
			case 'resourceCopy':
				return this._resourceCopy(params as ResourceCopyParams);
		}
	}

	private _coerceUri(value: string): URI {
		return URI.parse(value);
	}

	private _assertFileUri(uri: URI): string {
		if (uri.scheme !== Schemas.file) {
			throw new Error(`Unsupported URI scheme for test client filesystem: ${uri.toString()}`);
		}
		return uri.fsPath;
	}

	private async _pathExists(path: string): Promise<boolean> {
		try {
			await stat(path);
			return true;
		} catch {
			return false;
		}
	}

	private async _resourceRead(params: ResourceReadParams): Promise<ResourceReadResult> {
		const uri = this._coerceUri(params.uri);
		const filePath = this._assertFileUri(uri);
		const encoding = params.encoding === ContentEncoding.Utf8 ? ContentEncoding.Utf8 : ContentEncoding.Base64;
		const content = await readFile(filePath);
		return {
			data: encoding === ContentEncoding.Utf8 ? content.toString('utf-8') : content.toString('base64'),
			encoding,
		};
	}

	private async _resourceList(params: ResourceListParams): Promise<ResourceListResult> {
		const uri = this._coerceUri(params.uri);
		const dirPath = this._assertFileUri(uri);
		const entries = await readdir(dirPath, { withFileTypes: true });
		return {
			entries: entries.map(entry => ({
				name: entry.name,
				type: entry.isDirectory() ? 'directory' : 'file',
			})),
		};
	}

	private async _resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
		const requested = this._coerceUri(params.uri);
		const requestedPath = this._assertFileUri(requested);
		const followSymlinks = params.followSymlinks ?? true;
		const lst = await lstat(requestedPath);
		if (lst.isSymbolicLink() && followSymlinks) {
			const resolvedPath = await realpath(requestedPath);
			const resolvedUri = URI.file(resolvedPath);
			const resolvedStat = await stat(resolvedPath);
			return {
				uri: resolvedUri.toString(),
				type: resolvedStat.isDirectory() ? ResourceType.Directory : ResourceType.File,
				size: resolvedStat.isDirectory() ? undefined : resolvedStat.size,
				mtime: resolvedStat.mtime.toISOString(),
				ctime: resolvedStat.ctime.toISOString(),
				etag: `W/"${resolvedStat.size}-${Math.trunc(resolvedStat.mtimeMs)}"`,
			};
		}
		const st = followSymlinks ? await stat(requestedPath) : lst;
		return {
			uri: requested.toString(),
			type: lst.isSymbolicLink() && !followSymlinks ? ResourceType.Symlink : (st.isDirectory() ? ResourceType.Directory : ResourceType.File),
			size: st.isDirectory() ? undefined : st.size,
			mtime: st.mtime.toISOString(),
			ctime: st.ctime.toISOString(),
			etag: `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`,
		};
	}

	private async _resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult> {
		const uri = this._coerceUri(params.uri);
		const filePath = this._assertFileUri(uri);
		const dataEncoding = params.encoding === ContentEncoding.Utf8 ? ContentEncoding.Utf8 : ContentEncoding.Base64;
		const incoming = Buffer.from(params.data, dataEncoding);
		const mode = params.mode ?? ResourceWriteMode.Truncate;
		const position = Math.max(0, params.position ?? 0);
		const createOnly = params.createOnly ?? false;

		await mkdir(dirname(filePath), { recursive: true });
		const existing = !createOnly && await this._pathExists(filePath) ? await readFile(filePath) : Buffer.alloc(0);
		const clampedStart = Math.min(position, existing.length);
		let next: Buffer;
		switch (mode) {
			case ResourceWriteMode.Append: {
				const insertAt = Math.max(0, existing.length - Math.min(position, existing.length));
				next = Buffer.concat([existing.subarray(0, insertAt), incoming, existing.subarray(insertAt)]);
				break;
			}
			case ResourceWriteMode.Insert:
				next = Buffer.concat([existing.subarray(0, clampedStart), incoming, existing.subarray(clampedStart)]);
				break;
			case ResourceWriteMode.Truncate:
			default:
				next = Buffer.concat([existing.subarray(0, clampedStart), incoming]);
				break;
		}
		await writeFile(filePath, next, createOnly ? { flag: 'wx' } : undefined);
		return {};
	}

	private async _resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult> {
		const uri = this._coerceUri(params.uri);
		const dirPath = this._assertFileUri(uri);
		await mkdir(dirPath, { recursive: true });
		return {};
	}

	private async _resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult> {
		const uri = this._coerceUri(params.uri);
		const targetPath = this._assertFileUri(uri);
		await rm(targetPath, { recursive: params.recursive ?? false, force: false });
		return {};
	}

	private async _resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult> {
		const source = this._assertFileUri(this._coerceUri(params.source));
		const destination = this._assertFileUri(this._coerceUri(params.destination));
		const failIfExists = params.failIfExists ?? false;
		if (failIfExists && await this._pathExists(destination)) {
			throw new ProtocolError(AhpErrorCodes.AlreadyExists, `Destination already exists: ${destination}`);
		}
		await mkdir(dirname(destination), { recursive: true });
		await rename(source, destination);
		return {};
	}

	private async _resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult> {
		const source = this._assertFileUri(this._coerceUri(params.source));
		const destination = this._assertFileUri(this._coerceUri(params.destination));
		const failIfExists = params.failIfExists ?? false;
		if (failIfExists && await this._pathExists(destination)) {
			throw new ProtocolError(AhpErrorCodes.AlreadyExists, `Destination already exists: ${destination}`);
		}
		await mkdir(dirname(destination), { recursive: true });
		await cp(source, destination, { recursive: true, force: !failIfExists, errorOnExist: failIfExists });
		return {};
	}

	private async _createResourceWatch(_params: CreateResourceWatchParams): Promise<CreateResourceWatchResult> {
		return { channel: `ahp-resource-watch:/mock-${this._nextWatchId++}` };
	}

	/** Send a JSON-RPC notification (fire-and-forget). */
	notify(method: string, params?: unknown): void {
		recordAhpSurface('command', method);
		if (method === 'dispatchAction') {
			const dispatched = params as DispatchActionParams | undefined;
			recordAhpSurface('action', dispatched?.action?.type ?? '');
		}
		const message: JsonRpcNotification = { jsonrpc: '2.0', method, params };
		this._ahpSnapshot.record('c2s', message);
		this._ws.send(JSON.stringify(message));
	}

	/**
	 * Dispatch a strongly-typed protocol action (fire-and-forget write-ahead).
	 *
	 * Prefer this over the raw {@link notify} escape hatch: the action payload
	 * is checked against the {@link StateAction} union at compile time, so a
	 * malformed or incomplete action (e.g. an approval missing its required
	 * `confirmed` field) is caught by the type-checker rather than silently
	 * shipped over the wire and reduced into `undefined`.
	 */
	dispatch(params: DispatchActionParams): void {
		this.notify('dispatchAction', params);
	}

	/** Send a JSON-RPC request and await the response. */
	call<T>(method: string, params?: unknown, timeoutMs = getProtocolOperationTimeout()): Promise<T> {
		recordAhpSurface('command', method);
		const id = this._nextId++;
		const message: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
		this._ahpSnapshot.record('c2s', message);
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this._pendingCalls.delete(id);
				reject(new Error(`Timeout waiting for response to ${method} (id=${id}, ${timeoutMs}ms)`));
			}, timeoutMs);

			this._pendingCalls.set(id, {
				resolve: result => {
					clearTimeout(timer);
					if (method === 'subscribe') {
						rememberSubscribedDefaultChat((params as { channel: string }).channel, result);
					}
					resolve(result as T);
				},
				reject: err => { clearTimeout(timer); reject(err); },
			});
			try {
				this._ws.send(JSON.stringify(message));
			} catch (error) {
				this._pendingCalls.delete(id);
				clearTimeout(timer);
				reject(error);
			}
		});
	}

	/** Wait for a server notification matching a predicate. */
	waitForNotification(predicate: (n: AhpNotification) => boolean, timeoutMs = getProtocolOperationTimeout()): Promise<AhpNotification> {
		const existing = this._notifications.find(predicate);
		if (existing) {
			return Promise.resolve(existing);
		}

		return new Promise<AhpNotification>((resolve, reject) => {
			const waiter = {
				predicate,
				resolve,
				reject,
				dispose: () => clearTimeout(timer),
			};
			const timer = setTimeout(() => {
				this._removeNotificationWaiter(waiter);
				const received = this._notifications.map(n => {
					const action = n.method === 'action' ? (n.params as ActionEnvelope).action.type : undefined;
					return action ? `${n.method}:${action}` : n.method;
				}).join(', ');
				reject(new Error(`Timeout waiting for notification (${timeoutMs}ms). Received: ${received}`));
			}, timeoutMs);
			this._notifWaiters.push(waiter);
			this._flushNotificationWaiters();
		});
	}

	private _flushNotificationWaiters(): void {
		for (let i = this._notifWaiters.length - 1; i >= 0; i--) {
			const waiter = this._notifWaiters[i];
			const match = this._notifications.find(waiter.predicate);
			if (match) {
				this._notifWaiters.splice(i, 1);
				waiter.dispose();
				waiter.resolve(match);
			}
		}
	}

	private _removeNotificationWaiter(waiter: { predicate: (n: AhpNotification) => boolean; resolve: (n: AhpNotification) => void; reject: (err: Error) => void; dispose: () => void }): void {
		const idx = this._notifWaiters.indexOf(waiter);
		if (idx >= 0) {
			this._notifWaiters.splice(idx, 1);
		}
	}

	/** Return all received notifications matching a predicate. */
	receivedNotifications(predicate?: (n: AhpNotification) => boolean): AhpNotification[] {
		return predicate ? this._notifications.filter(predicate) : [...this._notifications];
	}

	/** Send a raw string over the WebSocket without JSON serialization. */
	sendRaw(data: string): void {
		this._ws.send(data);
	}

	/** Wait for the next raw message from the server. */
	waitForRawMessage(timeoutMs = getProtocolOperationTimeout()): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error(`Timeout waiting for raw message (${timeoutMs}ms)`));
			}, timeoutMs);
			const onMsg = (data: Buffer | string) => {
				cleanup();
				const text = typeof data === 'string' ? data : data.toString('utf-8');
				resolve(JSON.parse(text));
			};
			const cleanup = () => {
				clearTimeout(timer);
				this._ws.removeListener('message', onMsg);
			};
			this._ws.on('message', onMsg);
		});
	}

	/** Resolves once the socket is closed. Until then, it keeps a 30 second timer. */
	close(): Promise<void> {
		if (this._closed) {
			return this._socketClosed;
		}
		this._closed = true;
		for (const w of this._notifWaiters) {
			w.dispose();
			w.reject(new Error('Client closed'));
		}
		this._notifWaiters.length = 0;
		for (const [, p] of this._pendingCalls) {
			p.reject(new Error('Client closed'));
		}
		this._pendingCalls.clear();
		this._ws.close();
		return this._socketClosed;
	}

	clearReceived(): void {
		this._notifications.length = 0;
	}

	/**
	 * Reverse requests the host has sent to this client, in arrival order.
	 * Separate from {@link clearReceived} so resetting notifications does not
	 * silently discard this history.
	 */
	get servedReverseRequests(): readonly IServedReverseRequest[] {
		return this._servedReverseRequests;
	}

	clearServedReverseRequests(): void {
		this._servedReverseRequests.length = 0;
	}

	clearAhpSnapshot(): void {
		this._ahpSnapshot.clear();
	}

	setAhpSnapshotNormalization(normalization: IAhpSnapshotNormalization): void {
		this._ahpSnapshot.setNormalization(normalization);
	}

	setWorkingDirectory(workingDirectory: string): void {
		this._setWorkingDirectory?.(workingDirectory);
	}

	beginAhpSnapshotRound(): void {
		this._ahpSnapshot.beginRound();
	}

	serializeAhpSnapshot(options?: IAhpSnapshotOptions): string {
		return this._ahpSnapshot.serialize(options);
	}

	takeReplayError(): Error | undefined {
		return this._takeReplayError?.();
	}
}

// ---- Server process lifecycle -----------------------------------------------

export interface IServerHandle {
	process: ChildProcess;
	port: number;
	/** Present when the server was started with a mock LLM; exposes request count for assertions. */
	mockLlm?: IMockLlmServerHandleWithLog;
	/**
	 * Present when the server was started with `capiReplay`. Stop it (ideally in
	 * `suiteTeardown`, before killing the process) to flush recorded exchanges to
	 * the fixture and surface strict-mode cache misses.
	 */
	capiReplay?: CapiReplayProxy;
}

const SERVER_SHUTDOWN_TIMEOUT_MS = isCI || isWindows || AGENT_HOST_E2E_COVERAGE ? 30_000 : 5_000;
/**
 * Part of {@link SERVER_SHUTDOWN_TIMEOUT_MS} kept back from the server's own
 * graceful-shutdown budget: capturing its descendants before stdin is closed,
 * and its disposal and exit after the budget ends, share the same deadline.
 */
const SERVER_SHUTDOWN_RESERVE_MS = 5_000;
/**
 * The server's own graceful-shutdown budget. A restart must persist what the
 * replacement server restores, and on a loaded CI machine that can take longer
 * than the server's 4.5s default, so it gets the time {@link stopServer}
 * already waits, less {@link SERVER_SHUTDOWN_RESERVE_MS}.
 */
const SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS = Math.max(4_500, SERVER_SHUTDOWN_TIMEOUT_MS - SERVER_SHUTDOWN_RESERVE_MS);
const SERVER_EXIT_TIMEOUT_MS = 1_000;
const SERVER_DESCENDANT_CLEANUP_TIMEOUT_MS = 5_000;

interface IServerDescendant {
	readonly pid: number;
	readonly name: string;
	readonly commandLine: string;
	readonly creationTime: string;
}

interface IWindowsProcessInfo {
	readonly pid: number;
	readonly ppid: number;
	readonly name: string;
	readonly commandLine: string | null;
	readonly creationTime: string | null;
}

let serverCleanupLogPath: string | undefined;

function logServerCleanup(pid: number | undefined, message: string): void {
	if (!serverCleanupLogPath) {
		const directory = resolvePath(process.cwd(), '.build', 'logs', 'integration-tests');
		mkdirSync(directory, { recursive: true });
		serverCleanupLogPath = resolvePath(directory, `agent-host-cleanup-${process.pid}.log`);
	}
	const entry = `[agent-host-cleanup ${new Date().toISOString()}] runner=${process.pid} server=${pid}: ${message}\n`;
	// Windows Electron renderers do not forward stdout, so retain diagnostics in the CI logs artifact too.
	appendFileSync(serverCleanupLogPath, entry);
	process.stdout.write(entry);
}

export function collectServerDescendants(pid: number, processList: readonly IWindowsProcessInfo[]): IServerDescendant[] {
	const root = processList.find(process => process.pid === pid);
	if (!root?.creationTime) {
		throw new Error(`Cannot determine creation time of Agent Host test server ${pid}`);
	}
	logServerCleanup(pid, `Snapshot root: name=${root.name} creationTime=${root.creationTime}`);
	const childrenByParent = new Map<number, IWindowsProcessInfo[]>();
	for (const process of processList) {
		let children = childrenByParent.get(process.ppid);
		if (!children) {
			children = [];
			childrenByParent.set(process.ppid, children);
		}
		children.push(process);
	}

	const descendants: IServerDescendant[] = [];
	const visited = new Set([pid]);
	const collectDescendants = (parentPid: number, parentCreationTime: string): void => {
		for (const process of childrenByParent.get(parentPid) ?? []) {
			if (visited.has(process.pid)) {
				continue;
			}
			visited.add(process.pid);
			// Windows retains a dead parent's PID, which may now belong to an unrelated, younger process.
			if (!process.commandLine || !process.creationTime || BigInt(process.creationTime) < BigInt(parentCreationTime)) {
				logServerCleanup(pid, `Pruned branch: pid=${process.pid} ppid=${process.ppid} name=${process.name} creationTime=${process.creationTime} parentCreationTime=${parentCreationTime} readableCommandLine=${!!process.commandLine}`);
				continue;
			}
			descendants.push({ pid: process.pid, name: process.name, commandLine: process.commandLine, creationTime: process.creationTime });
			collectDescendants(process.pid, process.creationTime);
		}
	};
	collectDescendants(pid, root.creationTime);
	return descendants;
}

let pendingWindowsProcessList: Promise<IWindowsProcessInfo[]> | undefined;

function getWindowsProcessList(timeoutMs: number): Promise<IWindowsProcessInfo[]> {
	// Share concurrent identity checks, but never retain a snapshot after its query completes.
	return pendingWindowsProcessList ??= readWindowsProcessList(timeoutMs).finally(() => { pendingWindowsProcessList = undefined; });
}

async function readWindowsProcessList(timeoutMs = SERVER_SHUTDOWN_TIMEOUT_MS): Promise<IWindowsProcessInfo[]> {
	const { stdout } = await promisify(execFile)(
		resolvePath(process.env['WINDIR'] || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
		['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
			$ErrorActionPreference = 'Stop'
			[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
			$processes = @(Get-CimInstance Win32_Process | ForEach-Object {
				@{
					pid = [int]$_.ProcessId
					ppid = [int]$_.ParentProcessId
					name = $_.Name
					commandLine = $_.CommandLine
					creationTime = if ($null -ne $_.CreationDate) { $_.CreationDate.ToFileTimeUtc().ToString() } else { $null }
				}
			})
			ConvertTo-Json -InputObject $processes -Compress
		`],
		{ windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
	);
	return JSON.parse(stdout);
}

async function getServerDescendants(pid: number): Promise<IServerDescendant[]> {
	if (!isWindows) {
		return [];
	}
	return collectServerDescendants(pid, await readWindowsProcessList());
}

export function isSameServerProcess(descendant: IServerDescendant, processList: readonly IWindowsProcessInfo[]): boolean {
	const process = processList.find(process => process.pid === descendant.pid);
	return process?.name === descendant.name && process.commandLine === descendant.commandLine && process.creationTime === descendant.creationTime;
}

export async function isSameWindowsProcessRunning(
	descendant: IServerDescendant,
	timeoutMs: number,
	readProcessList = getWindowsProcessList,
	probeProcess: (pid: number) => void = pid => { process.kill(pid, 0); },
): Promise<boolean> {
	try {
		probeProcess(descendant.pid);
	} catch (error) {
		const code = getErrorCode(error);
		if (code === 'ESRCH') {
			return false;
		}
		// Signal 0 can report EPERM while a Windows process exits; CIM still resolves its identity.
		if (code !== 'EPERM') {
			throw error;
		}
	}
	return isSameServerProcess(descendant, await readProcessList(timeoutMs));
}

interface IServerProcessOperations {
	killTree(pid: number, forceful: boolean): Promise<void>;
	killProcess(pid: number): void;
	isSameProcessRunning(descendant: IServerDescendant, timeoutMs: number): Promise<boolean>;
}

const defaultServerProcessOperations: IServerProcessOperations = {
	killTree: async (pid, forceful) => {
		if (isWindows) {
			// Only terminate verified descendants, never let taskkill /T follow stale PPIDs.
			process.kill(pid);
		} else {
			await killTree(pid, forceful, message => logServerCleanup(pid, message));
		}
	},
	killProcess: pid => { process.kill(pid); },
	isSameProcessRunning: isSameWindowsProcessRunning,
};

/** Gracefully stop an Agent Host test server, killing it if shutdown stalls. */
export async function stopServer(
	server: IServerHandle | undefined,
	getDescendants = getServerDescendants,
	timeoutMs = SERVER_SHUTDOWN_TIMEOUT_MS,
	processOperations = defaultServerProcessOperations,
): Promise<void> {
	await shutdownServer(server, getDescendants, timeoutMs, processOperations, false);
}

/** Forcefully stop an Agent Host test server and its verified descendants. */
export async function killServer(
	server: IServerHandle | undefined,
	killProcessTree: IServerProcessOperations['killTree'] = defaultServerProcessOperations.killTree,
	getDescendants = getServerDescendants,
): Promise<void> {
	await shutdownServer(server, getDescendants, SERVER_SHUTDOWN_TIMEOUT_MS, { ...defaultServerProcessOperations, killTree: killProcessTree }, true);
}

async function shutdownServer(
	server: IServerHandle | undefined,
	getDescendants: typeof getServerDescendants,
	timeoutMs: number,
	processOperations: IServerProcessOperations,
	forceful: boolean,
): Promise<void> {
	const serverProcess = server?.process;
	if (!serverProcess || serverProcess.exitCode !== null || serverProcess.signalCode !== null) {
		return;
	}

	logServerCleanup(serverProcess.pid, `Starting ${forceful ? 'forceful' : 'graceful'} shutdown`);
	const deadline = Date.now() + timeoutMs;
	const serverExit = new DeferredPromise<void>();
	const onExit = () => serverExit.complete();
	serverProcess.once('exit', onExit);
	let descendants: IServerDescendant[] = [];
	let snapshotError: Error | undefined;
	try {
		try {
			if (serverProcess.pid !== undefined) {
				const snapshot = await raceTimeout(getDescendants(serverProcess.pid), Math.max(0, deadline - Date.now()));
				if (snapshot === undefined) {
					throw new Error('Timed out capturing Agent Host test server descendants');
				}
				descendants = snapshot;
				logServerCleanup(serverProcess.pid, `Captured ${descendants.length} descendants: ${JSON.stringify(descendants.map(({ pid, name, creationTime }) => ({ pid, name, creationTime })))}`);
			}
		} catch (error) {
			snapshotError = new Error('Failed to capture Agent Host test server descendants', { cause: error });
			logServerCleanup(serverProcess.pid, `${snapshotError.message}: ${error}`);
		}
		if (!forceful) {
			serverProcess.stdin?.end();
		}
		if (forceful || !await raceTimeout(serverExit.p.then(() => true), Math.max(0, deadline - Date.now()))) {
			await killServerProcess(server, (pid, forceful) => processOperations.killTree(pid, forceful));
		}
		logServerCleanup(serverProcess.pid, `Server exited: code=${serverProcess.exitCode} signal=${serverProcess.signalCode}`);
	} finally {
		serverProcess.removeListener('exit', onExit);
	}
	if (snapshotError) {
		throw snapshotError;
	}

	const descendantDeadline = Date.now() + SERVER_DESCENDANT_CLEANUP_TIMEOUT_MS;
	const isSameProcessRunning = async (descendant: IServerDescendant): Promise<boolean> => {
		const remainingMs = descendantDeadline - Date.now();
		if (remainingMs > 0) {
			const running = await raceTimeout(processOperations.isSameProcessRunning(descendant, remainingMs), remainingMs);
			if (running !== undefined) {
				return running;
			}
		}
		throw new Error(`Timed out cleaning up Agent Host test server descendant ${descendant.pid}`);
	};
	const killResults = await Promises.settled(descendants.map(async descendant => {
		if (!await isSameProcessRunning(descendant)) {
			logServerCleanup(serverProcess.pid, `Skipping exited or replaced descendant: pid=${descendant.pid} name=${descendant.name} creationTime=${descendant.creationTime}`);
			return undefined;
		}
		try {
			logServerCleanup(serverProcess.pid, `Terminating descendant: pid=${descendant.pid} name=${descendant.name} creationTime=${descendant.creationTime}`);
			processOperations.killProcess(descendant.pid);
		} catch (error) {
			logServerCleanup(serverProcess.pid, `Descendant termination failed: pid=${descendant.pid}: ${error}`);
			return { descendant, succeeded: false as const, error };
		}
		return { descendant, succeeded: true as const };
	}));
	// Recheck identities after all kills settle to avoid sharing a snapshot from an in-flight kill.
	await Promises.settled(killResults.map(async result => {
		if (!result) {
			return;
		}
		let attempts = 0;
		while (await isSameProcessRunning(result.descendant)) {
			if (!result.succeeded && ++attempts === 5) {
				throw result.error;
			}
			await timeout(Math.min(50, Math.max(0, descendantDeadline - Date.now())));
		}
		logServerCleanup(serverProcess.pid, `${result.succeeded ? 'Descendant exit verified' : 'Descendant exited after failed termination'}: pid=${result.descendant.pid}`);
	}));
	logServerCleanup(serverProcess.pid, 'Shutdown complete');
}

async function killServerProcess(server: IServerHandle | undefined, killProcessTree: IServerProcessOperations['killTree']): Promise<void> {
	const serverProcess = server?.process;
	if (!serverProcess || serverProcess.exitCode !== null || serverProcess.signalCode !== null) {
		return;
	}
	const pid = serverProcess.pid;
	if (pid === undefined) {
		throw new Error('Agent Host test server has no process id');
	}

	const serverExit = new DeferredPromise<void>();
	const onExit = () => serverExit.complete();
	serverProcess.once('exit', onExit);
	try {
		try {
			logServerCleanup(pid, `Terminating server${isWindows ? ' (single PID)' : ' process tree'}`);
			await killProcessTree(pid, true);
		} catch (error) {
			logServerCleanup(pid, `Server termination failed: ${error}`);
			// taskkill can finish before Node delivers the owned process's exit event.
			if (!await raceTimeout(serverExit.p.then(() => true), SERVER_EXIT_TIMEOUT_MS)) {
				throw error;
			}
		}
		await serverExit.p;
	} finally {
		serverProcess.removeListener('exit', onExit);
	}
}

interface IMockLlmServerHandle {
	readonly url: string;
	requestCount(): number;
	getRequests?(): readonly unknown[];
	close(): Promise<void>;
}

interface IMockLlmServerHandleWithLog extends IMockLlmServerHandle {
	logMessages: string[];
}

interface IMockLlmServerModule {
	startServer(port: number, options?: { logger?: (msg: string) => void; verbose?: boolean; captureRequests?: boolean; routes?: MockLlmRoutes }): Promise<IMockLlmServerHandle>;
	registerScenario(id: string, definition: unknown): void;
}

/** Serves extra endpoints from the mock LLM origin before its built-in handlers; returns `true` when handled. */
export type MockLlmRoutes = (req: IncomingMessage, res: ServerResponse, path: string) => boolean;

/** A mock-LLM scenario to register before recording (see `mock-llm-server.ts`). */
export interface IMockScenario {
	readonly id: string;
	readonly definition: unknown;
}

export function getAgentHostE2ETestTimeout(normalTimeoutMs: number, extendedTimeoutMs: number): number {
	return AGENT_HOST_E2E_COVERAGE || isCI || isWindows ? extendedTimeoutMs : normalTimeoutMs;
}

function withAgentHostCoverage(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const childEnvironment = { ...environment };
	if (AGENT_HOST_E2E_COVERAGE) {
		const coveragePath = resolvePath(process.cwd(), '.build', 'agent-host-e2e-coverage', 'raw');
		mkdirSync(coveragePath, { recursive: true });
		childEnvironment.NODE_V8_COVERAGE = coveragePath;
	} else {
		delete childEnvironment.NODE_V8_COVERAGE;
	}
	return childEnvironment;
}

function buildCopilotChatToken(mockUrl: string, copilotPlan: 'free' | 'pro' = 'free'): string {
	return Buffer.from(JSON.stringify({
		token: 'smoketest-fake-token',
		expires_at: Math.floor(Date.now() / 1000) + 3600,
		refresh_in: 1800,
		sku: copilotPlan === 'pro' ? 'individual_subscription_copilot' : 'free_limited_copilot',
		individual: true,
		isNoAuthUser: true,
		copilot_plan: copilotPlan,
		organization_login_list: [],
		endpoints: { api: mockUrl, proxy: mockUrl },
	})).toString('base64');
}

async function startMockLlmServer(scenarios?: readonly IMockScenario[], routes?: MockLlmRoutes): Promise<IMockLlmServerHandleWithLog> {
	const mockServerPath = fileURLToPath(new URL('../../../../../../scripts/chat-simulation/common/mock-llm-server.ts', import.meta.url));
	const nodeRequire = createRequire(import.meta.url);
	const mockModule = nodeRequire(mockServerPath) as IMockLlmServerModule;
	mockModule.registerScenario('text-only', {
		type: 'multi-turn',
		turns: [{ kind: 'echo-last-message' }],
	});
	for (const scenario of scenarios ?? []) {
		mockModule.registerScenario(scenario.id, scenario.definition);
	}
	const messages: string[] = [];
	const serverHandle = await mockModule.startServer(0, { logger: msg => messages.push(msg), verbose: true, captureRequests: true, routes });
	return { ...serverHandle, logMessages: messages };
}

export async function startServer(options?: { readonly quiet?: boolean; readonly userDataDir?: string; readonly env?: NodeJS.ProcessEnv; readonly startupTimeoutMs?: number }): Promise<IServerHandle> {
	return new Promise((resolve, reject) => {
		const serverPath = fileURLToPath(new URL('../../node/agentHostServerMain.js', import.meta.url));
		const args = ['--enable-mock-agent', '--port', '0', '--without-connection-token', '--shutdown-timeout', String(SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS)];
		if (options?.quiet ?? true) {
			args.push('--quiet');
		}
		if (options?.userDataDir) {
			args.push('--user-data-dir', options.userDataDir);
		}
		const child = fork(serverPath, args, {
			stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
			env: withAgentHostCoverage({ ...process.env, ...options?.env }),
		});

		const timer = setTimeout(() => {
			child.kill();
			reject(new Error('Server startup timed out'));
		}, options?.startupTimeoutMs ?? getAgentHostE2ETestTimeout(10_000, 45_000));

		child.stdout!.on('data', (data: Buffer) => {
			const text = data.toString();
			const match = text.match(/READY:(\d+)/);
			if (match) {
				clearTimeout(timer);
				resolve({ process: child, port: parseInt(match[1], 10) });
			}
		});

		child.stderr!.on('data', () => {
			// Intentionally swallowed - the test runner fails if console.error is used.
		});

		child.on('error', err => {
			clearTimeout(timer);
			reject(err);
		});

		child.on('exit', code => {
			clearTimeout(timer);
			reject(new Error(`Server exited prematurely with code ${code}`));
		});
	});
}

/** Characters of each output stream kept to explain a server that did not become ready. */
const SERVER_STARTUP_OUTPUT_LIMIT = 8_192;

/** Keeps the end of a starting server's stdout and stderr until disposed, to explain a failed startup. */
export class ServerStartupOutput extends Disposable {
	private readonly _streams: { readonly name: string; text: string; length: number }[] = [];

	constructor(server: ChildProcess, maxLength: number) {
		super();
		for (const [name, stream] of [['stdout', server.stdout!], ['stderr', server.stderr!]] as const) {
			const decoder = new StringDecoder('utf8');
			const output = { name, text: '', length: 0 };
			this._streams.push(output);
			this._register(Event.fromNodeEventEmitter<Buffer>(stream, 'data')(data => {
				const text = decoder.write(data);
				output.length += text.length;
				output.text = (output.text + text).slice(-maxLength);
			}));
		}
		this._register(toDisposable(() => { this._streams.length = 0; }));
	}

	describe(): string {
		return this._streams.map(({ name, text, length }) => `--- ${name}: last ${text.length} of ${length} characters ---\n${text}`).join('\n');
	}
}

/**
 * Start the agent host server with the Copilot SDK agent with either a real or mocked LLM.
 * The server is started with logging enabled so the CopilotAgent is registered.
 */
export async function startRealServer(options: { readonly homeDir: string; readonly claudeSdkRoot?: string; readonly codexSdkRoot?: string; readonly codexHomeDir?: string; readonly codexAgentEnabled?: boolean; readonly mockLlm?: boolean; readonly userDataDir?: string; readonly logLevel?: string; readonly env?: NodeJS.ProcessEnv; readonly capiReplay?: { readonly fixturePath: string; readonly mode?: CapiReplayMode; readonly workDir?: string; readonly real?: boolean; readonly allowPosixCommands?: boolean; readonly allowStaleRecordedRequest?: boolean; readonly matchModelRequestsByProjection?: boolean; readonly recordingModelResponse?: ICapiReplayResponse }; readonly existingCapiReplay?: CapiReplayProxy; readonly mockScenarios?: readonly IMockScenario[]; readonly mockRoutes?: MockLlmRoutes }): Promise<IServerHandle> {
	// `capiReplay` records/replays in front of the mock LLM server, so it implies
	// a mock upstream even when `mockLlm` was not explicitly requested — unless
	// `real` is set, in which case the proxy forwards to real CAPI/GitHub.
	const realCapture = options.capiReplay?.real === true;
	const mockLlmServer = (options.mockLlm || (options.capiReplay && !realCapture)) ? await startMockLlmServer(options.mockScenarios, options.mockRoutes) : undefined;
	let capiReplayProxy = options.existingCapiReplay;
	if (capiReplayProxy && !options.capiReplay) {
		throw new Error('Reusing a CAPI replay proxy requires its replay configuration');
	}
	if (options.capiReplay && !capiReplayProxy) {
		capiReplayProxy = new CapiReplayProxy(realCapture ? {
			fixturePath: options.capiReplay.fixturePath,
			mode: options.capiReplay.mode,
			workDir: options.capiReplay.workDir,
			allowPosixCommands: options.capiReplay.allowPosixCommands,
			allowStaleRecordedRequest: options.capiReplay.allowStaleRecordedRequest,
			matchModelRequestsByProjection: options.capiReplay.matchModelRequestsByProjection,
			recordingModelResponse: options.capiReplay.recordingModelResponse,
			homeDir: options.homeDir,
			userName: userInfo().username,
			// Real hosts (consumer defaults); override for Enterprise/Business accounts.
			githubUpstreamUrl: process.env['AGENT_HOST_RECORD_GITHUB_URL'] || 'https://api.github.com',
			capiUpstreamUrl: process.env['AGENT_HOST_RECORD_CAPI_URL'] || 'https://api.githubcopilot.com',
		} : {
			fixturePath: options.capiReplay.fixturePath,
			mode: options.capiReplay.mode,
			workDir: options.capiReplay.workDir,
			allowPosixCommands: options.capiReplay.allowPosixCommands,
			allowStaleRecordedRequest: options.capiReplay.allowStaleRecordedRequest,
			matchModelRequestsByProjection: options.capiReplay.matchModelRequestsByProjection,
			homeDir: options.homeDir,
			userName: userInfo().username,
			upstreamUrl: mockLlmServer!.url,
		});
		await capiReplayProxy.start();
	}
	// The agent host talks to the proxy (when replaying) or directly to the mock.
	const capiUrl = capiReplayProxy?.url ?? mockLlmServer?.url;
	const startup = new DisposableStore();
	return new Promise<IServerHandle>((resolve, reject) => {
		const serverPath = fileURLToPath(new URL('../../node/agentHostServerMain.js', import.meta.url));
		const args = ['--port', '0', '--without-connection-token', '--shutdown-timeout', String(SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS)];
		if (options.claudeSdkRoot) {
			args.push('--claude-sdk-root', options.claudeSdkRoot);
		}
		if (options.codexSdkRoot) {
			args.push('--codex-sdk-root', options.codexSdkRoot);
		}
		if (options.userDataDir) {
			args.push('--user-data-dir', options.userDataDir);
		}
		if (options.logLevel) {
			args.push('--log', options.logLevel);
		}
		const childEnv = withAgentHostCoverage({
			...createIsolatedProviderEnvironment(options.homeDir, { ...process.env, ...(options.env ?? {}) }),
			...(options.codexHomeDir ? { [AgentHostCodexAgentCodexHomeEnvVar]: options.codexHomeDir } : {}),
			// Codex defaults to disabled; opt it in for the agent host E2E suite when a
			// codex SDK root is supplied so the provider actually registers.
			...(options.codexSdkRoot ? { [AgentHostCodexAgentEnabledEnvVar]: String(options.codexAgentEnabled ?? true) } : {}),
			// Fixtures use Codex's unified exec tool, so keep record and replay on the same shell protocol.
			// Native marketplace plugins start a background Git sync outside the replay proxy, which can
			// leave clone directories locked on Windows after shutdown. Client plugins use host-provided
			// skills, agents, and MCP configuration independently of this native marketplace feature.
			...(options.codexSdkRoot && options.capiReplay ? { [AgentHostCodexAgentBinaryArgsEnvVar]: JSON.stringify(['-c', 'features.unified_exec=true', '-c', 'features.plugins=false']) } : {}),
			...(realCapture ? {
				// Real-CAPI capture/replay: route all CAPI + GitHub-API traffic through
				// the proxy. The real GitHub token flows via the `authenticate`
				// protocol call (record) or a placeholder (replay), not via env.
				COPILOT_API_URL: capiUrl,
				COPILOT_DEBUG_GITHUB_API_URL: capiUrl,
				VSCODE_AGENT_HOST_CAPI_URL_OVERRIDE: capiUrl,
			} : mockLlmServer ? {
				GITHUB_PAT: 'smoketest-fake-pat',
				IS_SCENARIO_AUTOMATION: '1',
				// Agent host e2e Copilot tests run against responses-capable models
				// (e.g. gpt-5.3-codex) that are "pro"-gated in the mock /models
				// fixture, so mint a pro-plan token for this harness.
				VSCODE_COPILOT_CHAT_TOKEN: buildCopilotChatToken(capiUrl!, 'pro'),
				// Route the Copilot SDK's GitHub API calls (token refresh, model
				// discovery, etc.) at the mock/proxy instead of api.github.com,
				// which would 401 with the fake token.
				COPILOT_DEBUG_GITHUB_API_URL: capiUrl,
				COPILOT_API_URL: capiUrl,
				GITHUB_COPILOT_API_TOKEN: 'smoketest-fake-agent-host-token',
				// Route the agent host's shared CAPI client (used by the Codex /
				// agent-host harnesses for model discovery + requests) at the
				// mock/proxy instead of api.github.com, which would 401 with the
				// fake token.
				VSCODE_AGENT_HOST_CAPI_URL_OVERRIDE: capiUrl,
			} : {}),
		});
		let child: ChildProcess;
		try {
			child = fork(serverPath, args, {
				stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
				env: childEnv,
			});
		} catch (err) {
			void mockLlmServer?.close();
			void capiReplayProxy?.stop().catch(() => undefined);
			throw err;
		}
		let mockClosed = false;
		const closeMockServer = async (): Promise<void> => {
			if (mockClosed || !mockLlmServer) {
				return;
			}
			mockClosed = true;
			// Flush any recording before closing the upstream. Swallow strict
			// cache-miss errors here — tests that want them call `capiReplay.stop()`
			// explicitly in teardown.
			await capiReplayProxy?.stop().catch(() => undefined);
			try {
				await mockLlmServer.close();
			} catch {
				// best effort
			}
		};
		child.on('exit', () => {
			void closeMockServer();
		});

		const startupOutput = startup.add(new ServerStartupOutput(child, SERVER_STARTUP_OUTPUT_LIMIT));
		const timer = setTimeout(() => {
			child.kill();
			void closeMockServer();
			reject(new Error(`Real server startup timed out\n${startupOutput.describe()}`));
		}, 30_000);

		child.stdout!.on('data', (data: Buffer) => {
			const text = data.toString();
			const match = text.match(/READY:(\d+)/);
			if (match) {
				clearTimeout(timer);
				resolve({ process: child, port: parseInt(match[1], 10), mockLlm: mockLlmServer, capiReplay: capiReplayProxy });
			}
		});

		child.stderr!.on('data', () => {
			// Intentionally swallowed - the test runner fails if console.error is used.
			// Server logs go to the agent host's logger (under
			// `<userDataPath>/logs/<timestamp>/agenthost-server.log`); check
			// there when investigating agent host e2e test failures.
		});

		child.on('error', err => {
			clearTimeout(timer);
			void closeMockServer();
			reject(err);
		});

		child.on('exit', code => {
			clearTimeout(timer);
			void closeMockServer();
			reject(new Error(`Real server exited prematurely with code ${code}`));
		});
	}).finally(() => startup.dispose());
}

// ---- Helpers ----------------------------------------------------------------

let sessionCounter = 0;

export function nextSessionUri(): string {
	return URI.from({ scheme: 'mock', path: `/test-session-${++sessionCounter}` }).toString();
}


export function isActionNotification(n: AhpNotification, actionType: string): boolean {
	if (n.method !== 'action') {
		return false;
	}
	const envelope = n.params as unknown as ActionEnvelope;
	return envelope.action.type === actionType;
}

export function getActionEnvelope(n: AhpNotification): ActionEnvelope {
	return n.params as unknown as ActionEnvelope;
}

/** Perform handshake, create a session, subscribe, and return its URI. */
export async function createAndSubscribeSession(c: TestProtocolClient, clientId: string, workingDirectory?: string): Promise<string> {
	await c.call('initialize', { channel: 'ahp-root://', protocolVersions: [PROTOCOL_VERSION], clientId });

	await c.call('createSession', { channel: nextSessionUri(), provider: 'mock', workingDirectories: workingDirectory ? [workingDirectory] : undefined });

	const notif = await c.waitForNotification(n =>
		n.method === 'root/sessionAdded'
	);
	const realSessionUri = (notif.params as SessionAddedParams).summary.resource;

	await c.call<SubscribeResult>('subscribe', { channel: realSessionUri });
	// Turns and other conversation contents live on the session's default
	// chat channel in the multi-chat protocol; subscribe to it as well so
	// `chat/*` action notifications (responsePart, turnComplete, …) are
	// delivered to this client.
	await c.call<SubscribeResult>('subscribe', { channel: defaultChatChannel(realSessionUri) });
	c.clearReceived();

	return realSessionUri;
}

export function dispatchTurnStarted(c: TestProtocolClient, session: string, turnId: string, text: string, clientSeq: number): void {
	c.dispatch({
		channel: defaultChatChannel(session),
		clientSeq,
		action: {
			type: ActionType.ChatTurnStarted,
			turnId,
			// A real timestamp, because the chat reducer derives `modifiedAt`
			// from the turn: a fixed past `startedAt` would make a completed
			// turn look older than the session it belongs to.
			startedAt: new Date().toISOString(),
			message: { text, origin: { kind: MessageKind.User } },
		},
	});
}

/**
 * Subscribes to a session channel and its default chat channel and returns the
 * merged {@link ISessionWithDefaultChat} view. In the multi-chat protocol the
 * conversation contents (turns, activeTurn, queued/steering messages, input
 * requests) live on the session's default chat channel, so reading them
 * requires merging the session snapshot with its default chat snapshot.
 */
export async function fetchSessionWithChat(c: TestProtocolClient, sessionUri: string, timeoutMs?: number): Promise<ISessionWithDefaultChat> {
	const sessionSnap = await c.call<SubscribeResult>('subscribe', { channel: sessionUri }, timeoutMs);
	return fetchSessionWithGivenChat(c, sessionSnap, defaultChatChannel(sessionUri), timeoutMs);
}

/** Like {@link fetchSessionWithChat}, for a specific recorded chat of `sessionUri` (for example a subagent chat). */
export async function fetchSessionWithRecordedChat(c: TestProtocolClient, sessionUri: string, chatUri: string, timeoutMs?: number): Promise<ISessionWithDefaultChat> {
	const sessionSnap = await c.call<SubscribeResult>('subscribe', { channel: sessionUri }, timeoutMs);
	return fetchSessionWithGivenChat(c, sessionSnap, chatUri, timeoutMs);
}

async function fetchSessionWithGivenChat(c: TestProtocolClient, sessionSnap: SubscribeResult, chatUri: string, timeoutMs: number | undefined): Promise<ISessionWithDefaultChat> {
	const chatSnap = await c.call<SubscribeResult>('subscribe', { channel: chatUri }, timeoutMs);
	return mergeSessionWithDefaultChat(
		sessionSnap.snapshot!.state as SessionState,
		chatSnap.snapshot?.state as ChatState | undefined,
	);
}
