/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// WebSocket transport for the sessions process protocol.
// Uses JSON serialization with URI revival for cross-process communication.

import { Emitter } from '../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { connectionTokenQueryName } from '../../../base/common/network.js';
import { ILogService } from '../../log/common/log.js';
import { AgentHostTransportKind } from '../common/agentHostTelemetry.js';
import { JSON_RPC_PARSE_ERROR, type AhpServerNotification, type JsonRpcNotification, type JsonRpcParseErrorResponse, type JsonRpcRequest, type JsonRpcResponse, type ProtocolMessage } from '../common/state/sessionProtocol.js';
import { parseProtocolMessage, type IProtocolServer, type IProtocolTransport } from '../common/state/sessionTransport.js';
import type * as wsTypes from 'ws';
import type * as httpTypes from 'http';

/**
 * Options for creating a {@link WebSocketProtocolServer}.
 * Provide either `port`+`host` or `socketPath`, not both.
 */
export interface IWebSocketServerOptions {
	/** TCP port to listen on. Ignored when {@link socketPath} is set. */
	readonly port?: number;
	/** Host/IP to bind to. Defaults to `'127.0.0.1'`. */
	readonly host?: string;
	/** Unix domain socket / Windows named pipe path. Takes precedence over port. */
	readonly socketPath?: string;
	/**
	 * Optional token validator. When provided, WebSocket upgrade requests
	 * must include a valid token in the `tkn` query parameter.
	 */
	readonly connectionTokenValidate?: (token: unknown) => boolean;
}

/** Handles a plain HTTP request and returns `true`, or returns `false` to leave it unhandled. */
export type WebSocketProtocolRequestHandler = (request: httpTypes.IncomingMessage, response: httpTypes.ServerResponse) => boolean;

// ---- Per-connection transport -----------------------------------------------

/**
 * Wraps a single WebSocket connection as an {@link IProtocolTransport}.
 * Messages are serialized as JSON with URI revival.
 */
export class WebSocketProtocolTransport extends Disposable implements IProtocolTransport {
	readonly transportKind = AgentHostTransportKind.WebSocket;

	private readonly _onMessage = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._onMessage.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private readonly _onDidReceiveData = this._register(new Emitter<void>());
	/** Includes partial messages and control frames from the underlying socket. */
	readonly onDidReceiveData = this._onDidReceiveData.event;

	private _closed = false;

	constructor(
		private readonly _ws: wsTypes.WebSocket,
		private readonly _WebSocket: typeof wsTypes.WebSocket,
		socket: httpTypes.IncomingMessage['socket'],
	) {
		super();

		const onData = () => this._onDidReceiveData.fire();
		socket.on('data', onData);
		this._register(toDisposable(() => socket.off('data', onData)));

		this._ws.on('message', (data: Buffer | string) => {
			try {
				const text = typeof data === 'string' ? data : data.toString('utf-8');
				const message = parseProtocolMessage(text);
				this._onMessage.fire(message);
			} catch {
				this.send({ jsonrpc: '2.0', id: null, error: { code: JSON_RPC_PARSE_ERROR, message: 'Parse error' } });
			}
		});

		this._ws.on('close', () => {
			this._fireClose();
		});

		this._ws.on('error', () => {
			// Error always precedes close — closing is handled in the close handler.
			this._fireClose();
		});
	}

	get bufferedAmount(): number { return this._ws.bufferedAmount; }

	send(message: ProtocolMessage | AhpServerNotification | JsonRpcNotification | JsonRpcParseErrorResponse | JsonRpcResponse | JsonRpcRequest): void {
		if (this._ws.readyState === this._WebSocket.OPEN) {
			const text = JSON.stringify(message);
			this._ws.send(text);
		}
	}

	override dispose(): void {
		this._ws.close();
		// The socket's close event arrives after the closing handshake, when the
		// emitter has already been disposed, so report the close now.
		this._fireClose();
		super.dispose();
	}

	private _fireClose(): void {
		if (!this._closed) {
			this._closed = true;
			this._onClose.fire();
		}
	}
}

// ---- Server -----------------------------------------------------------------

/**
 * WebSocket server that accepts client connections and wraps each one
 * as an {@link IProtocolTransport}.
 *
 * Use the static {@link create} method to construct — it dynamically imports
 * `ws` and `http` so the modules are only loaded when needed.
 */
export class WebSocketProtocolServer extends Disposable implements IProtocolServer {

	private readonly _wss: wsTypes.WebSocketServer;
	private readonly _httpServer: httpTypes.Server;
	private readonly _WebSocket: typeof wsTypes.WebSocket;
	private _requestHandler: WebSocketProtocolRequestHandler | undefined;

	private readonly _onConnection = this._register(new Emitter<IProtocolTransport>());
	readonly onConnection = this._onConnection.event;

	/**
	 * Resolves once the underlying TCP / socket listener has bound, or
	 * rejects with the bind error. Use this before reading {@link address}
	 * or {@link boundPort} — querying the address synchronously after
	 * construction races against the listener bind.
	 */
	readonly whenListening: Promise<void>;

	get address(): string | undefined {
		const addr = this._wss.address();
		if (!addr || typeof addr === 'string') {
			return addr ?? undefined;
		}
		return `${addr.address}:${addr.port}`;
	}

	/**
	 * The actual TCP port the server is bound to. `undefined` when the
	 * listener has not bound yet (await {@link whenListening} first) or
	 * when the server is bound to a unix socket / named pipe.
	 */
	get boundPort(): number | undefined {
		const addr = this._wss.address();
		if (!addr || typeof addr === 'string') {
			return undefined;
		}
		return addr.port;
	}

	/**
	 * Creates a new WebSocket protocol server. Dynamically imports `ws` and
	 * `http` so callers don't pay the cost when unused.
	 */
	static async create(
		options: IWebSocketServerOptions | number,
		logService: ILogService,
	): Promise<WebSocketProtocolServer> {
		const [ws, http] = await Promise.all([
			import('ws'),
			import('http'),
		]);
		return new WebSocketProtocolServer(options, logService, ws, http);
	}

	private constructor(
		options: IWebSocketServerOptions | number,
		private readonly _logService: ILogService,
		ws: typeof wsTypes,
		http: typeof httpTypes,
	) {
		super();

		this._WebSocket = ws.WebSocket;

		// Backwards compat: accept a plain port number
		const opts: IWebSocketServerOptions = typeof options === 'number' ? { port: options } : options;
		const host = opts.host ?? '127.0.0.1';

		const verifyClient = opts.connectionTokenValidate
			? (info: { req: httpTypes.IncomingMessage }, cb: (res: boolean, code?: number, message?: string) => void) => {
				const rejection = this._validateConnectionToken(info.req, opts.connectionTokenValidate!);
				if (rejection) {
					cb(false, rejection.code, rejection.message);
					return;
				}
				cb(true);
			}
			: undefined;

		// Both branches own their HTTP server so plain requests can reach `setRequestHandler`.
		const httpServer = this._httpServer = http.createServer((request, response) => this._handleRequest(request, response, opts.connectionTokenValidate, http));
		this._wss = new ws.WebSocketServer({ server: httpServer, verifyClient });
		this.whenListening = new Promise<void>((resolve, reject) => {
			httpServer.once('listening', () => {
				if (opts.socketPath) {
					this._logService.info(`[WebSocketProtocol] Server listening on socket ${opts.socketPath}`);
				} else {
					const addr = httpServer.address();
					const bound = !addr || typeof addr === 'string' ? `${host}:${opts.port}` : `${addr.address}:${addr.port}`;
					this._logService.info(`[WebSocketProtocol] Server listening on ${bound}`);
				}
				resolve();
			});
			httpServer.once('error', reject);
		});
		if (opts.socketPath) {
			httpServer.listen(opts.socketPath);
		} else {
			httpServer.listen(opts.port, host);
		}

		this._wss.on('connection', (wsConn, request) => {
			this._logService.trace('[WebSocketProtocol] New client connection');
			const transport = new WebSocketProtocolTransport(wsConn, this._WebSocket, request.socket);
			this._onConnection.fire(transport);
		});

		this._wss.on('error', (err) => {
			this._logService.error('[WebSocketProtocol] Server error', err);
		});
	}

	/**
	 * Handles plain (non-WebSocket) HTTP requests that carry a valid connection
	 * token. Requests the handler doesn't take, by returning `false`, are
	 * answered with 426 Upgrade Required, as without a handler.
	 */
	setRequestHandler(handler: WebSocketProtocolRequestHandler): IDisposable {
		this._requestHandler = handler;
		return toDisposable(() => {
			if (this._requestHandler === handler) {
				this._requestHandler = undefined;
			}
		});
	}

	private _handleRequest(request: httpTypes.IncomingMessage, response: httpTypes.ServerResponse, connectionTokenValidate: ((token: unknown) => boolean) | undefined, http: typeof httpTypes): void {
		const handler = this._requestHandler;
		if (handler) {
			const rejection = connectionTokenValidate && this._validateConnectionToken(request, connectionTokenValidate);
			if (rejection) {
				response.writeHead(rejection.code).end();
				return;
			}
			if (handler(request, response)) {
				return;
			}
		}
		const body = http.STATUS_CODES[426]!;
		response.writeHead(426, { 'Content-Length': body.length, 'Content-Type': 'text/plain' });
		response.end(body);
	}

	private _validateConnectionToken(request: httpTypes.IncomingMessage, connectionTokenValidate: (token: unknown) => boolean): { readonly code: number; readonly message: string } | undefined {
		let tokens: string[];
		try {
			tokens = new URL(request.url ?? '', 'http://localhost').searchParams.getAll(connectionTokenQueryName);
		} catch {
			this._logService.warn('[WebSocketProtocol] Connection rejected: invalid request URL');
			return { code: 400, message: 'Bad Request' };
		}
		const token = tokens.length > 1 ? tokens : tokens[0];
		if (!connectionTokenValidate(token)) {
			this._logService.warn('[WebSocketProtocol] Connection rejected: invalid connection token');
			return { code: 403, message: 'Forbidden' };
		}
		return undefined;
	}

	override dispose(): void {
		this._wss.close();
		this._httpServer.close();
		super.dispose();
	}
}
