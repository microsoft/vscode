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
import { isUUID } from '../../../base/common/uuid.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { ILogService } from '../../log/common/log.js';
import { INativeHostService } from '../../native/common/native.js';
import { createNativeProxyAuth } from '../../request/node/nativeProxyAuth.js';
import { CloudSandboxPortRelayFailure, CloudSandboxPortRelayResult, ICloudSandboxPortRelayRequest, ICloudSandboxPortRelayService, parseCloudSandboxPortRelayTarget } from '../common/cloudSandboxPortRelay.js';

const UPSTREAM_HANDSHAKE_TIMEOUT = 20_000;
const CLIENT_CONNECT_TIMEOUT = 60_000;
const PAUSE_AFTER_BYTES = 256 * 1024;
const PAUSE_AFTER_MESSAGES = 128;
const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_MESSAGES = 1024;

export class CloudSandboxPortRelayService extends Disposable implements ICloudSandboxPortRelayService {

	declare readonly _serviceBrand: undefined;

	private readonly _relays = this._register(new DisposableMap<string, MutableDisposable<PortRelay>>());
	private _proxyAuth: ReturnType<typeof createNativeProxyAuth> | undefined;

	constructor(
		@ILogService private readonly _logService: ILogService,
		@INativeHostService private readonly _nativeHostService: INativeHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();
	}

	async open(request: ICloudSandboxPortRelayRequest, id: string): Promise<CloudSandboxPortRelayResult> {
		const target = parseCloudSandboxPortRelayTarget(request.url, request.port);
		if (!target || !request.accessToken) {
			this._logService.warn('[CloudSandboxPortRelay] Rejected an unsupported forwarded port address');
			return { kind: 'failed', reason: 'failed' };
		}

		if (!isUUID(id) || this._store.isDisposed || this._relays.has(id)) {
			return { kind: 'failed', reason: 'failed' };
		}

		// Reserve the caller's handle before yielding; close can arrive while the modules are loading.
		const slot = new MutableDisposable<PortRelay>();
		this._relays.set(id, slot);
		try {
			const [ws, httpModule, networkOptions] = await Promise.all([import('ws'), import('http'), this.getUpstreamNetworkOptions(target.url)]);
			if (this._relays.get(id) !== slot) {
				return { kind: 'failed', reason: 'failed' };
			}
			const upstream = this.connectUpstream(ws, target.url, request, networkOptions);
			const relay = slot.value = new PortRelay(id, ws, httpModule, upstream, this._logService, () => this._relays.deleteAndDispose(id));
			const result = await relay.opened;
			return result.kind === 'opened' && relay.isClosed ? { kind: 'failed', reason: 'failed' } : result;
		} catch (error) {
			if (this._relays.get(id) === slot) {
				this._relays.deleteAndDispose(id);
			}
			throw error;
		}
	}

	async close(id: string): Promise<void> {
		const relay = this._relays.get(id)?.value;
		if (relay) {
			relay.close();
		} else {
			this._relays.deleteAndDispose(id);
		}
	}

	private async getUpstreamNetworkOptions(url: URL): Promise<wsTypes.ClientOptions> {
		const route = await this._nativeHostService.resolveProxy(url.href);
		if (route === 'DIRECT') {
			return {};
		}
		const [{ createPacProxyAgent, getProxyURLFromResolverResult }, { getCACertificates }] = await Promise.all([
			import('@vscode/proxy-agent/out/agent.js'), import('tls'),
		]);
		const { type } = getProxyURLFromResolverResult(route);
		if (!route || type === 'EMPTY' || type === 'UNRECOGNIZED') {
			throw new Error('Could not resolve a supported proxy route for the desktop connection.');
		}
		if (type === 'DIRECT') {
			return {};
		}
		const systemCertificates = this._configurationService.inspect<boolean>('http.systemCertificates');
		const ca = (systemCertificates.userLocalValue ?? systemCertificates.defaultValue ?? true)
			? [...getCACertificates('default'), ...await this._nativeHostService.loadCertificates()] : undefined;
		const { lookupProxyAuthorization } = await (this._proxyAuth ??= createNativeProxyAuth(this._nativeHostService, this._configurationService, this._logService));
		return { agent: createPacProxyAgent(async () => route, { ca, lookupProxyAuthorization }), ca };
	}

	protected connectUpstream(ws: typeof wsTypes, url: URL, request: ICloudSandboxPortRelayRequest, networkOptions: wsTypes.ClientOptions): wsTypes.WebSocket {
		return new ws.WebSocket(url, [...request.protocols], {
			...networkOptions,
			headers: { Authorization: `Bearer ${request.accessToken}` },
			handshakeTimeout: UPSTREAM_HANDSHAKE_TIMEOUT,
			perMessageDeflate: false,
			followRedirects: false,
			maxPayload: MAX_PENDING_BYTES,
		});
	}
}

/**
 * Connects to a forwarded port with a bearer token, then relays it to the first loopback client that
 * presents the secret path. Upstream reads are paused until that client attaches.
 */
class PortRelay extends Disposable {

	private readonly _opened = new DeferredPromise<CloudSandboxPortRelayResult>();
	readonly opened = this._opened.p;

	private readonly _server: http.Server;
	private readonly _clientServer: wsTypes.WebSocketServer;
	private readonly _path = `/${randomBytes(16).toString('hex')}`;
	private readonly _clientTimeout = this._register(new MutableDisposable());

	private _client: wsTypes.WebSocket | undefined;
	private _claimed = false;
	private _closed = false;
	private _handshakeStatus: number | undefined;

	get isClosed(): boolean {
		return this._closed;
	}

	constructor(
		private readonly _id: string,
		ws: typeof wsTypes,
		httpModule: typeof http,
		private readonly _upstream: wsTypes.WebSocket,
		private readonly _logService: ILogService,
		private readonly _onDidClose: () => void,
	) {
		super();

		this._upstream.on('unexpected-response', (_req, res) => {
			this._handshakeStatus = res.statusCode;
			res.resume();
			this._upstream.terminate();
		});
		// The close event that follows reports the outcome.
		this._upstream.on('error', () => { });
		this._upstream.once('open', () => {
			this._upstream.pause();
			this._listen();
		});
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
			maxPayload: MAX_PENDING_BYTES,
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
			this._opened.complete({ kind: 'opened', id: this._id, url: `ws://127.0.0.1:${port}${this._path}` });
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
		client.on('close', (code, reason) => {
			forwardClose(this._upstream, code, reason);
			this._close(1000);
		});
		this._relayMessages(this._upstream, client);
		this._relayMessages(client, this._upstream);
		this._upstream.resume();
	}

	private _relayMessages(source: wsTypes.WebSocket, target: wsTypes.WebSocket): void {
		let pendingBytes = 0;
		let pendingMessages = 0;
		source.on('message', (data, isBinary) => {
			if (source.readyState !== source.OPEN || target.readyState !== target.OPEN) {
				return;
			}
			const buffer = toBuffer(data);
			const bytes = buffer.byteLength;
			// Pausing the socket doesn't stop messages already in the WebSocket decoder's current chunk.
			if (pendingBytes + bytes > MAX_PENDING_BYTES || pendingMessages >= MAX_PENDING_MESSAGES) {
				this._close(1009);
				return;
			}
			pendingBytes += bytes;
			pendingMessages++;
			if (!source.isPaused && (pendingBytes >= PAUSE_AFTER_BYTES || pendingMessages >= PAUSE_AFTER_MESSAGES)) {
				source.pause();
			}
			target.send(buffer, { binary: isBinary }, error => {
				if (error) {
					this._close(1011);
					return;
				}
				pendingBytes -= bytes;
				if (--pendingMessages === 0 && source.isPaused && source.readyState === source.OPEN) {
					source.resume();
				}
			});
		});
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
	if (socket.isPaused) {
		socket.resume(); // Allow the peer's closing handshake through.
	}
}

function terminateIfActive(socket: wsTypes.WebSocket): void {
	if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
		socket.terminate();
	}
}
