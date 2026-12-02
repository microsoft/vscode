/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, timingSafeEqual } from 'crypto';
import type * as http from 'http';
import type { AddressInfo } from 'net';
import type { Duplex } from 'stream';
import type * as wsTypes from 'ws';
import { DeferredPromise, disposableTimeout } from '../../../base/common/async.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import { CloudSandboxPortRelayFailure, CloudSandboxPortRelayResult, ICloudSandboxPortRelayRequest, ICloudSandboxPortRelayService } from '../common/cloudSandboxPortRelay.js';

const UPSTREAM_HANDSHAKE_TIMEOUT = 20_000;
const CLIENT_CONNECT_TIMEOUT = 60_000;
const MAX_PENDING_BYTES = 1024 * 1024;

export class CloudSandboxPortRelayService extends Disposable implements ICloudSandboxPortRelayService {

	declare readonly _serviceBrand: undefined;

	private readonly _relays = this._register(new DisposableMap<string, PortRelay>());

	constructor(
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async open(request: ICloudSandboxPortRelayRequest): Promise<CloudSandboxPortRelayResult> {
		const url = parseUpstreamUrl(request.url);
		if (!url || !request.accessToken) {
			this._logService.warn('[CloudSandboxPortRelay] Rejected an unsupported forwarded port address');
			return { kind: 'failed', reason: 'failed' };
		}

		const [ws, httpModule] = await Promise.all([import('ws'), import('http')]);
		if (this._store.isDisposed) {
			return { kind: 'failed', reason: 'failed' };
		}

		const id = generateUuid();
		const relay = new PortRelay(ws, httpModule, url, request, this._logService, () => this._relays.deleteAndDispose(id));
		const result = await relay.opened;
		if (result.kind === 'failed' || relay.isClosed || this._store.isDisposed) {
			relay.dispose();
			return result.kind === 'failed' ? result : { kind: 'failed', reason: 'failed' };
		}

		this._relays.set(id, relay);
		return { kind: 'opened', id, url: result.url };
	}

	async close(id: string): Promise<void> {
		this._relays.get(id)?.close();
	}
}

type PortRelayOpenResult =
	| { readonly kind: 'opened'; readonly url: string }
	| { readonly kind: 'failed'; readonly reason: CloudSandboxPortRelayFailure; readonly status?: number };

/**
 * Connects to a forwarded port with a bearer token, then relays it to the first loopback client that
 * presents the secret path. Messages that arrive before the client connects are buffered.
 */
class PortRelay extends Disposable {

	private readonly _opened = new DeferredPromise<PortRelayOpenResult>();
	readonly opened = this._opened.p;

	private readonly _upstream: wsTypes.WebSocket;
	private readonly _server: http.Server;
	private readonly _clientServer: wsTypes.WebSocketServer;
	private readonly _path = `/${randomBytes(16).toString('hex')}`;
	private readonly _clientTimeout = this._register(new MutableDisposable());

	private _client: wsTypes.WebSocket | undefined;
	private _claimed = false;
	private _closed = false;
	private _handshakeStatus: number | undefined;
	private _pending: { readonly data: Buffer; readonly isBinary: boolean }[] = [];
	private _pendingBytes = 0;

	get isClosed(): boolean {
		return this._closed;
	}

	constructor(
		ws: typeof wsTypes,
		httpModule: typeof http,
		url: URL,
		request: ICloudSandboxPortRelayRequest,
		private readonly _logService: ILogService,
		private readonly _onDidClose: () => void,
	) {
		super();

		this._upstream = new ws.WebSocket(url, [...request.protocols], {
			headers: { Authorization: `Bearer ${request.accessToken}` },
			handshakeTimeout: UPSTREAM_HANDSHAKE_TIMEOUT,
			perMessageDeflate: false,
			followRedirects: false,
		});
		this._upstream.on('unexpected-response', (_req, res) => {
			this._handshakeStatus = res.statusCode;
			res.resume();
			this._upstream.terminate();
		});
		// The close event that follows reports the outcome.
		this._upstream.on('error', () => { });
		this._upstream.once('open', () => this._listen());
		this._upstream.on('message', (data, isBinary) => this._relayUpstreamMessage(data, isBinary));
		this._upstream.on('close', (code, reason) => this._handleUpstreamClose(code, reason));

		this._server = httpModule.createServer((_req, res) => {
			res.writeHead(404);
			res.end();
		});
		this._server.on('upgrade', (req, socket, head) => this._handleUpgrade(req, socket, head));
		this._server.on('clientError', (_err, socket) => socket.destroy());

		this._clientServer = new ws.WebSocketServer({
			noServer: true,
			perMessageDeflate: false,
			handleProtocols: offered => selectClientProtocol(offered, this._upstream.protocol),
		});

		this._register(toDisposable(() => {
			this._closed = true;
			this._opened.complete({ kind: 'failed', reason: 'failed' });
			this._server.close();
			this._clientServer.close();
			terminateIfActive(this._upstream);
			if (this._client) {
				terminateIfActive(this._client);
			}
		}));
	}

	close(): void {
		this._close(1000);
	}

	private _listen(): void {
		if (this._closed) {
			return;
		}
		this._server.once('error', () => {
			this._logService.warn('[CloudSandboxPortRelay] Couldn\'t listen on a loopback port');
			this._close(1011);
		});
		this._server.listen(0, '127.0.0.1', () => {
			if (this._closed) {
				return;
			}
			const { port } = this._server.address() as AddressInfo;
			this._clientTimeout.value = disposableTimeout(() => {
				this._logService.info('[CloudSandboxPortRelay] Closing a relay that no viewer connected to');
				this._close(1001);
			}, CLIENT_CONNECT_TIMEOUT);
			this._opened.complete({ kind: 'opened', url: `ws://127.0.0.1:${port}${this._path}` });
		});
	}

	private _handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
		if (this._claimed || this._closed || !matchesSecret(req.url, this._path)) {
			rejectUpgrade(socket);
			return;
		}
		this._claimed = true;
		this._server.close();
		this._clientServer.handleUpgrade(req, socket, head, client => this._attachClient(client));
	}

	private _attachClient(client: wsTypes.WebSocket): void {
		if (this._closed) {
			client.terminate();
			return;
		}
		this._client = client;
		this._clientTimeout.clear();
		client.on('error', () => { });
		client.on('message', (data, isBinary) => {
			if (this._upstream.readyState === this._upstream.OPEN) {
				this._upstream.send(toBuffer(data), { binary: isBinary });
			}
		});
		client.on('close', (code, reason) => {
			forwardClose(this._upstream, code, reason);
			this._close(1000);
		});

		const pending = this._pending;
		this._pending = [];
		this._pendingBytes = 0;
		for (const message of pending) {
			client.send(message.data, { binary: message.isBinary });
		}
	}

	private _relayUpstreamMessage(data: wsTypes.RawData, isBinary: boolean): void {
		const buffer = toBuffer(data);
		if (this._client) {
			if (this._client.readyState === this._client.OPEN) {
				this._client.send(buffer, { binary: isBinary });
			}
			return;
		}

		this._pendingBytes += buffer.byteLength;
		if (this._pendingBytes > MAX_PENDING_BYTES) {
			this._logService.warn('[CloudSandboxPortRelay] Closing a relay whose viewer didn\'t connect before the buffer filled');
			this._close(1009);
			return;
		}
		this._pending.push({ data: buffer, isBinary });
	}

	private _handleUpstreamClose(code: number, reason: Buffer): void {
		if (!this._opened.isSettled) {
			const failure = classifyHandshakeStatus(this._handshakeStatus);
			this._logService.warn(`[CloudSandboxPortRelay] Couldn't connect to the forwarded port (${failure}${this._handshakeStatus === undefined ? '' : `, status ${this._handshakeStatus}`})`);
			this._opened.complete({ kind: 'failed', reason: failure, status: this._handshakeStatus });
			this._close(1000);
			return;
		}
		if (this._client) {
			forwardClose(this._client, code, reason);
		}
		this._close(1000);
	}

	/**
	 * Starts closing both sides with `code` unless they're already closing, then reports the relay closed.
	 */
	private _close(code: number): void {
		if (this._closed) {
			return;
		}
		this._closed = true;
		this._clientTimeout.clear();
		this._server.close();
		this._opened.complete({ kind: 'failed', reason: 'failed' });
		closeIfActive(this._upstream, code);
		if (this._client) {
			closeIfActive(this._client, code);
		}
		this._onDidClose();
	}
}

/**
 * Accepts `wss:` addresses, plus `ws:` on loopback hosts, where the token stays on this machine.
 */
function parseUpstreamUrl(value: string): URL | undefined {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (url.username || url.password) {
		return undefined;
	}
	if (url.protocol === 'wss:') {
		return url;
	}
	if (url.protocol === 'ws:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')) {
		return url;
	}
	return undefined;
}

function classifyHandshakeStatus(status: number | undefined): CloudSandboxPortRelayFailure {
	switch (status) {
		case 401:
		case 403:
			return 'unauthorized';
		case 404:
			return 'notFound';
		case 502:
			return 'notListening';
		default:
			return 'failed';
	}
}

/**
 * Accepts the subprotocol the forwarded port chose, when the local client offers it.
 */
function selectClientProtocol(offered: Set<string>, upstreamProtocol: string): string | false {
	return upstreamProtocol && offered.has(upstreamProtocol) ? upstreamProtocol : false;
}

function matchesSecret(requestPath: string | undefined, expectedPath: string): boolean {
	const actual = Buffer.from(requestPath ?? '');
	const expected = Buffer.from(expectedPath);
	return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
}

function rejectUpgrade(socket: Duplex): void {
	socket.on('error', () => { });
	socket.once('finish', () => socket.destroy());
	socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

function toBuffer(data: wsTypes.RawData): Buffer {
	if (Array.isArray(data)) {
		return Buffer.concat(data);
	}
	return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

/**
 * Mirrors a close from one side to the other. Codes that can't be sent in a close frame are translated:
 * no status becomes an empty close frame, an abnormal closure drops the connection, and the rest become 1011.
 */
function forwardClose(target: wsTypes.WebSocket, code: number, reason: Buffer): void {
	if (target.readyState !== target.OPEN) {
		terminateIfActive(target);
		return;
	}
	if (code === 1006) {
		target.terminate();
	} else if (code === 1005) {
		target.close();
	} else if (isSendableCloseCode(code)) {
		target.close(code, reason);
	} else {
		target.close(1011);
	}
}

function isSendableCloseCode(code: number): boolean {
	return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
}

function closeIfActive(socket: wsTypes.WebSocket, code: number): void {
	if (socket.readyState === socket.OPEN) {
		socket.close(code);
	} else if (socket.readyState === socket.CONNECTING) {
		socket.terminate();
	}
}

function terminateIfActive(socket: wsTypes.WebSocket): void {
	if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
		socket.terminate();
	}
}
