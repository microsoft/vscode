/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as net from 'net';
import * as os from 'os';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { join } from '../../../../../base/common/path.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { createRandomIPCHandle, XDG_RUNTIME_DIR } from '../../../../../base/parts/ipc/node/ipc.net.js';
import { ILogService } from '../../../../log/common/log.js';
import { IAgentHostClientCommandsConnection } from '../../../common/agentHostClientCommandsChannel.js';
import { AGENT_HOST_EXTENSION_API_ENV, AGENT_HOST_EXTENSION_API_VERSION, AgentHostExtensionApiResponse, IAgentHostExtensionApiHelloResult, IAgentHostExtensionApiLaunchConfig } from './agentHostExtensionApiProtocol.js';

/** An extension process, as verified against its launch credential. */
export interface IAgentHostExtensionApiCaller {
	readonly extensionId: string;
	readonly sessionId: string;
	readonly pid: number;
}

/**
 * Live state for a verified extension process: its authenticated owning session
 * URI and, when a window explicitly contributes to its chat, that window's commands.
 */
export interface IAgentHostExtensionApiResolvedCaller {
	readonly sessionUri: string;
	readonly commands: IAgentHostClientCommandsConnection | undefined;
}

/**
 * Verifies that `caller`'s session and extension process are still live, and
 * resolves its owning session URI and explicitly-joined window commands.
 * Must throw when the session or extension process is gone.
 */
export type AgentHostExtensionCallerResolver = (caller: IAgentHostExtensionApiCaller) => Promise<IAgentHostExtensionApiResolvedCaller>;

export interface IAgentHostExtensionApiServerOptions {
	readonly helloTimeoutMs?: number;
	readonly maxRequestLength?: number;
	readonly maxPendingRequests?: number;
	readonly maxConnections?: number;
	readonly maxPendingCredentials?: number;
}

const DEFAULT_HELLO_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REQUEST_LENGTH = 16 * 1024 * 1024;
const DEFAULT_MAX_PENDING_REQUESTS = 64;
const DEFAULT_MAX_CONNECTIONS = 128;
const DEFAULT_MAX_PENDING_CREDENTIALS = 512;
const MAX_WRITE_BUFFER_BYTES = 16 * 1024 * 1024;
const UNIX_SOCKET_PATH_LIMIT = process.platform === 'darwin' ? 103 : 107;

class StaleCallerError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = cause instanceof Error ? cause.name : 'Error';
	}
}

interface IParsedRequestEnvelope {
	readonly id: number;
	readonly method: string;
	readonly params: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRequestEnvelope(line: string): IParsedRequestEnvelope | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!isPlainObject(parsed) || typeof parsed.id !== 'number' || !Number.isSafeInteger(parsed.id) || typeof parsed.method !== 'string') {
		return undefined;
	}
	return { id: parsed.id, method: parsed.method, params: parsed.params };
}

/**
 * Serves the `@vscode/agent-host` module of the extension processes this agent
 * host launches, on a private local IPC handle that starts with the first launch.
 */
export class AgentHostExtensionApiServer extends Disposable {

	/** Unconsumed single-use launch credentials mapped to the extension id they were issued to. */
	private readonly _credentials = new Map<string, string>();
	/** Live authenticated `(extensionId, sessionId, pid)` identities currently connected. */
	private readonly _activeIdentities = new Set<string>();
	/** All open accepted sockets, destroyed on disposal. */
	private readonly _sockets = new Set<net.Socket>();
	private _listening: Promise<string> | undefined;
	private _isDisposed = false;

	private readonly _helloTimeoutMs: number;
	private readonly _maxRequestLength: number;
	private readonly _maxPendingRequests: number;
	private readonly _maxConnections: number;
	private readonly _maxPendingCredentials: number;

	constructor(
		private readonly _resolveCaller: AgentHostExtensionCallerResolver,
		private readonly _logService: ILogService,
		options?: IAgentHostExtensionApiServerOptions,
	) {
		super();
		this._helloTimeoutMs = options?.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
		this._maxRequestLength = options?.maxRequestLength ?? DEFAULT_MAX_REQUEST_LENGTH;
		this._maxPendingRequests = options?.maxPendingRequests ?? DEFAULT_MAX_PENDING_REQUESTS;
		this._maxConnections = options?.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
		this._maxPendingCredentials = options?.maxPendingCredentials ?? DEFAULT_MAX_PENDING_CREDENTIALS;
		this._register(toDisposable(() => {
			this._isDisposed = true;
			this._credentials.clear();
			this._activeIdentities.clear();
			for (const socket of [...this._sockets]) {
				socket.destroy();
			}
			this._sockets.clear();
		}));
	}

	/** Environment that gives one launch of `extensionId` single-use access to this server. */
	async createLaunchEnv(extensionId: string): Promise<Record<string, string>> {
		const config: IAgentHostExtensionApiLaunchConfig = {
			version: AGENT_HOST_EXTENSION_API_VERSION,
			handle: await this._listen(),
			credential: generateUuid(),
		};
		if (this._credentials.size >= this._maxPendingCredentials) {
			const oldest = this._credentials.keys().next().value;
			if (oldest !== undefined) {
				this._credentials.delete(oldest);
			}
		}
		this._credentials.set(config.credential, extensionId);
		return { [AGENT_HOST_EXTENSION_API_ENV]: JSON.stringify(config) };
	}

	private _listen(): Promise<string> {
		this._listening ??= this._startServer().catch(error => {
			this._listening = undefined;
			throw error;
		});
		return this._listening;
	}

	private async _startServer(): Promise<string> {
		const { handle, socketDir } = await this._prepareHandle();
		const server = net.createServer(socket => this._onConnection(socket));
		let listening = false;
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(handle, () => {
					listening = true;
					server.off('error', reject);
					server.on('error', error => this._logService.error(error, '[AgentHostExtensionApi] Server error'));
					resolve();
				});
			});
			if (process.platform !== 'win32') {
				await fs.chmod(handle, 0o600);
			}
		} catch (error) {
			if (listening) {
				server.close();
			}
			if (socketDir) {
				await fs.rm(socketDir, { recursive: true, force: true }).catch(() => { });
			}
			throw error;
		}
		if (this._isDisposed) {
			server.close();
			if (socketDir) {
				await fs.rm(socketDir, { recursive: true, force: true }).catch(() => { });
			}
			throw new Error('AgentHostExtensionApiServer was disposed');
		}
		this._register(toDisposable(() => {
			server.close();
			if (socketDir) {
				void fs.rm(socketDir, { recursive: true, force: true }).catch(() => { });
			}
		}));
		return handle;
	}

	private async _prepareHandle(): Promise<{ readonly handle: string; readonly socketDir: string | undefined }> {
		if (process.platform === 'win32') {
			return { handle: createRandomIPCHandle(), socketDir: undefined };
		}
		const basePath = process.platform !== 'darwin' && XDG_RUNTIME_DIR ? XDG_RUNTIME_DIR : os.tmpdir();
		const socketDir = await fs.mkdtemp(join(basePath, 'vscode-ah-ext-'));
		await fs.chmod(socketDir, 0o700);
		const candidate = join(socketDir, 's.sock');
		if (Buffer.byteLength(candidate, 'utf8') < UNIX_SOCKET_PATH_LIMIT) {
			return { handle: candidate, socketDir };
		}
		await fs.rm(socketDir, { recursive: true, force: true }).catch(() => { });
		return { handle: createRandomIPCHandle(), socketDir: undefined };
	}

	private _onConnection(socket: net.Socket): void {
		if (this._isDisposed || this._sockets.size >= this._maxConnections) {
			socket.destroy();
			return;
		}
		this._sockets.add(socket);
		const cancellation = new CancellationTokenSource();
		let caller: Promise<IAgentHostExtensionApiCaller> | undefined;
		let reservedIdentity: string | undefined;
		let authenticated = false;
		let closing = false;
		let pendingRequests = 0;
		let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

		const releaseIdentity = () => {
			if (reservedIdentity) {
				this._activeIdentities.delete(reservedIdentity);
				reservedIdentity = undefined;
			}
		};

		const helloTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
			if (!authenticated) {
				closing = true;
				releaseIdentity();
				socket.destroy();
			}
		}, this._helloTimeoutMs);
		(helloTimer as { unref?: () => void }).unref?.();

		socket.on('error', error => this._logService.trace(`[AgentHostExtensionApi] Connection error: ${error.message}`));
		socket.on('close', () => {
			clearTimeout(helloTimer);
			this._sockets.delete(socket);
			releaseIdentity();
			cancellation.dispose(true);
		});
		socket.on('data', (chunk: Buffer) => {
			if (closing) {
				return;
			}
			const chunkNewline = chunk.indexOf(0x0a);
			if (chunkNewline < 0 && buffer.length + chunk.length > this._maxRequestLength) {
				closing = true;
				socket.destroy();
				return;
			}
			buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
			let newline: number;
			while ((newline = buffer.indexOf(0x0a)) >= 0) {
				if (newline > this._maxRequestLength) {
					closing = true;
					socket.destroy();
					return;
				}
				const line = buffer.subarray(0, newline).toString('utf8');
				buffer = buffer.subarray(newline + 1);
				if (closing) {
					return;
				}
				const request = parseRequestEnvelope(line);
				if (!request) {
					closing = true;
					socket.destroy();
					return;
				}
				if (request.method === 'hello') {
					if (caller) {
						this._respond(socket, request.id, Promise.reject(new Error('hello has already been sent')), false);
						continue;
					}
					const auth = this._authenticate(
						request.params,
						socket,
						identity => { reservedIdentity = identity; },
						releaseIdentity,
					);
					caller = auth.then(result => result.caller);
					caller.catch(() => { /* error reported through the hello response */ });
					this._respond(
						socket,
						request.id,
						auth.then(result => {
							authenticated = true;
							clearTimeout(helloTimer);
							return { sessionUri: result.sessionUri } satisfies IAgentHostExtensionApiHelloResult;
						}),
						true,
						() => { closing = true; },
					);
				} else if (!caller) {
					this._respond(socket, request.id, Promise.reject(new Error('The first request must be hello')), false);
				} else if (pendingRequests >= this._maxPendingRequests) {
					this._respond(socket, request.id, Promise.reject(new Error('Too many concurrent @vscode/agent-host requests')), false);
				} else {
					pendingRequests++;
					const result = caller
						.then(verified => this._handle(verified, request, cancellation))
						.finally(() => { pendingRequests--; });
					this._respond(socket, request.id, result, false, error => {
						if (error instanceof StaleCallerError) {
							closing = true;
							return true;
						}
						return false;
					});
				}
			}
			if (buffer.length > this._maxRequestLength) {
				closing = true;
				socket.destroy();
			}
		});
	}

	private async _authenticate(
		params: unknown,
		socket: net.Socket,
		onReserveIdentity: (identity: string) => void,
		releaseIdentity: () => void,
	): Promise<{ readonly caller: IAgentHostExtensionApiCaller; readonly sessionUri: string }> {
		if (!isPlainObject(params)) {
			throw new Error('Invalid @vscode/agent-host credential');
		}
		const credential = typeof params.credential === 'string' ? params.credential : undefined;
		const extensionId = credential ? this._credentials.get(credential) : undefined;
		if (credential) {
			// Single-use: consume synchronously so concurrent or subsequent handshakes cannot replay it.
			this._credentials.delete(credential);
		}
		if (
			params.version !== AGENT_HOST_EXTENSION_API_VERSION
			|| !extensionId
			|| typeof params.sessionId !== 'string'
			|| params.sessionId.length === 0
			|| typeof params.pid !== 'number'
			|| !Number.isSafeInteger(params.pid)
			|| params.pid <= 0
		) {
			throw new Error('Invalid @vscode/agent-host credential');
		}
		const caller: IAgentHostExtensionApiCaller = { extensionId, sessionId: params.sessionId, pid: params.pid };
		const identity = `${extensionId}\0${caller.sessionId}\0${caller.pid}`;
		if (this._activeIdentities.has(identity)) {
			throw new Error('Extension launch is already connected');
		}
		// Tie the reservation to the connection immediately so timeout or close releases it even if resolution stalls.
		this._activeIdentities.add(identity);
		onReserveIdentity(identity);
		try {
			const resolved = await this._resolveCaller(caller);
			if (socket.destroyed || this._isDisposed) {
				releaseIdentity();
				throw new Error('Connection closed');
			}
			return { caller, sessionUri: resolved.sessionUri };
		} catch (error) {
			releaseIdentity();
			throw error;
		}
	}

	private async _handle(caller: IAgentHostExtensionApiCaller, request: IParsedRequestEnvelope, cancellation: CancellationTokenSource): Promise<unknown> {
		let resolved: IAgentHostExtensionApiResolvedCaller;
		try {
			resolved = await this._resolveCaller(caller);
		} catch (error) {
			throw new StaleCallerError(error);
		}
		if (!resolved.commands) {
			throw new Error(`No VS Code window is connected to session '${caller.sessionId}'`);
		}
		switch (request.method) {
			case 'commands.list':
				return resolved.commands.list();
			case 'commands.execute': {
				if (!isPlainObject(request.params) || typeof request.params.command !== 'string' || !request.params.command || !Array.isArray(request.params.args)) {
					throw new Error('Invalid command execution request');
				}
				return resolved.commands.execute(request.params.command, request.params.args, cancellation.token);
			}
			default:
				throw new Error(`Unknown @vscode/agent-host request '${request.method}'`);
		}
	}

	private async _respond(
		socket: net.Socket,
		id: number,
		result: Promise<unknown>,
		closeOnError: boolean,
		onError?: (error: unknown) => boolean | void,
	): Promise<void> {
		let response: string;
		let shouldClose = false;
		try {
			response = JSON.stringify({ id, ok: true, result: await result } satisfies AgentHostExtensionApiResponse);
		} catch (error) {
			shouldClose = closeOnError || onError?.(error) === true;
			response = JSON.stringify({ id, ok: false, error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } } satisfies AgentHostExtensionApiResponse);
		}
		if (socket.destroyed) {
			return;
		}
		const payload = Buffer.from(response + '\n', 'utf8');
		if (payload.length > MAX_WRITE_BUFFER_BYTES || socket.writableLength + payload.length > MAX_WRITE_BUFFER_BYTES) {
			socket.destroy();
			return;
		}
		if (shouldClose) {
			socket.end(payload);
			const closeTimer: ReturnType<typeof setTimeout> = setTimeout(() => socket.destroy(), 1_000);
			(closeTimer as { unref?: () => void }).unref?.();
			socket.once('close', () => clearTimeout(closeTimer));
		} else {
			socket.write(payload);
		}
	}
}
