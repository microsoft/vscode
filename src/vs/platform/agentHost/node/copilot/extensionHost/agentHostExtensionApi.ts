/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The `@vscode/agent-host` module. VS Code's agent host makes it importable in
 * the Copilot SDK extension processes it launches; other hosts do not, so
 * extensions feature-detect it with a guarded dynamic `import()`.
 *
 * This file is a standalone entry point: it must not import VS Code modules.
 */

import * as net from 'net';
import { AGENT_HOST_EXTENSION_API_ENV, AGENT_HOST_EXTENSION_API_VERSION, AgentHostExtensionApiRequest, AgentHostExtensionApiResponse, IAgentHostExtensionApiHelloResult, IAgentHostExtensionApiLaunchConfig } from './agentHostExtensionApiProtocol.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface AgentHostCommands {
	/** IDs of the commands currently registered in the session's VS Code window. */
	list(): Promise<string[]>;
	/**
	 * Runs a command in the session's VS Code window, like `vscode.commands.executeCommand`.
	 * Rejects with the command's own error, or when the session or its window is gone.
	 */
	execute<T = unknown>(command: string, ...args: JsonValue[]): Promise<T>;
}

export interface SessionHost {
	readonly owner: 'session';
	readonly commands: AgentHostCommands;
	/** Resolves the authenticated owning session URI for this extension's session. */
	getSessionUri(): Promise<string>;
}

type RequestWithoutId = AgentHostExtensionApiRequest extends infer T ? T extends unknown ? Omit<T, 'id'> : never : never;
type PendingRequest = { resolve(value: unknown): void; reject(error: Error): void };

const HELLO_TIMEOUT_MS = 10_000;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class AgentHostConnection {
	private _nextId = 1;
	private _buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
	private readonly _pending = new Map<number, PendingRequest>();
	sessionUri = '';

	constructor(private readonly _socket: net.Socket, onClose: () => void) {
		_socket.on('data', (chunk: Buffer) => this._onData(chunk));
		_socket.on('error', () => { /* 'close' follows and rejects pending requests */ });
		_socket.on('close', () => {
			onClose();
			for (const request of this._pending.values()) {
				request.reject(new Error('The VS Code agent host connection closed'));
			}
			this._pending.clear();
		});
	}

	destroy(): void {
		this._socket.destroy();
	}

	request(request: RequestWithoutId): Promise<unknown> {
		if (this._socket.destroyed) {
			return Promise.reject(new Error('The VS Code agent host connection closed'));
		}
		if (this._pending.size >= MAX_PENDING_REQUESTS) {
			return Promise.reject(new Error('Too many concurrent @vscode/agent-host requests'));
		}
		const id = this._nextId++;
		const payload = Buffer.from(JSON.stringify({ ...request, id }) + '\n', 'utf8');
		if (payload.length > MAX_FRAME_BYTES || this._socket.writableLength + payload.length > MAX_FRAME_BYTES) {
			return Promise.reject(new Error('Request exceeds @vscode/agent-host message size limit'));
		}
		return new Promise((resolve, reject) => {
			this._pending.set(id, { resolve, reject });
			this._socket.ref();
			this._socket.write(payload);
		});
	}

	private _onData(chunk: Buffer): void {
		const chunkNewline = chunk.indexOf(0x0a);
		if (chunkNewline < 0 && this._buffer.length + chunk.length > MAX_FRAME_BYTES) {
			this._socket.destroy();
			return;
		}
		this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);
		let newline: number;
		while ((newline = this._buffer.indexOf(0x0a)) >= 0) {
			if (newline > MAX_FRAME_BYTES) {
				this._socket.destroy();
				return;
			}
			const line = this._buffer.subarray(0, newline).toString('utf8');
			this._buffer = this._buffer.subarray(newline + 1);
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				this._socket.destroy();
				return;
			}
			if (!isRecord(parsed) || typeof parsed.id !== 'number' || typeof parsed.ok !== 'boolean') {
				this._socket.destroy();
				return;
			}
			const response = parsed as unknown as AgentHostExtensionApiResponse;
			const pending = this._pending.get(response.id);
			this._pending.delete(response.id);
			if (this._pending.size === 0) {
				this._socket.unref();
			}
			if (!pending) {
				continue;
			}
			if (response.ok) {
				pending.resolve(response.result);
			} else {
				const err = isRecord(response.error) ? response.error : undefined;
				const error = new Error(typeof err?.message === 'string' ? err.message : 'Unknown @vscode/agent-host error');
				error.name = typeof err?.name === 'string' ? err.name : 'Error';
				pending.reject(error);
			}
		}
		if (this._buffer.length > MAX_FRAME_BYTES) {
			this._socket.destroy();
		}
	}
}

function readLaunchConfig(): IAgentHostExtensionApiLaunchConfig | undefined {
	const raw = process.env[AGENT_HOST_EXTENSION_API_ENV];
	delete process.env[AGENT_HOST_EXTENSION_API_ENV];
	if (!raw) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isRecord(parsed)) {
		return undefined;
	}
	return parsed.version === AGENT_HOST_EXTENSION_API_VERSION && typeof parsed.handle === 'string' && typeof parsed.credential === 'string'
		? { version: parsed.version, handle: parsed.handle, credential: parsed.credential }
		: undefined;
}

const launchConfig = readLaunchConfig();
let connection: Promise<AgentHostConnection> | undefined;

function connect(config: IAgentHostExtensionApiLaunchConfig): Promise<AgentHostConnection> {
	connection ??= new Promise<AgentHostConnection>((resolve, reject) => {
		const socket = net.connect(config.handle);
		let settled = false;
		const fail = (error: unknown) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(helloTimer);
			socket.destroy();
			reject(error instanceof Error ? error : new Error(String(error)));
		};
		const helloTimer: ReturnType<typeof setTimeout> = setTimeout(() => fail(new Error('Timed out connecting to VS Code agent host')), HELLO_TIMEOUT_MS);
		(helloTimer as { unref?: () => void }).unref?.();

		socket.once('error', fail);
		socket.once('connect', () => {
			socket.off('error', fail);
			const result = new AgentHostConnection(socket, () => {
				if (connection) {
					connection = undefined;
				}
			});
			const sessionId = process.env.SESSION_ID;
			if (!sessionId) {
				fail(new Error('This extension process has no Copilot session'));
				return;
			}
			result.request({ method: 'hello', params: { version: AGENT_HOST_EXTENSION_API_VERSION, credential: config.credential, sessionId, pid: process.pid } }).then(helloResult => {
				if (settled) {
					return;
				}
				const hello = isRecord(helloResult) ? helloResult as unknown as IAgentHostExtensionApiHelloResult : undefined;
				if (!hello || typeof hello.sessionUri !== 'string' || !hello.sessionUri) {
					fail(new Error('Invalid @vscode/agent-host hello response'));
					return;
				}
				settled = true;
				clearTimeout(helloTimer);
				result.sessionUri = hello.sessionUri;
				resolve(result);
			}, fail);
		});
	}).catch(error => {
		connection = undefined;
		throw error;
	});
	return connection;
}

let host: SessionHost | undefined;

/**
 * Returns the VS Code host API for this extension process.
 * Throws when the process was not launched by a VS Code agent host.
 */
export function getHost(): SessionHost {
	if (!launchConfig) {
		throw new Error('@vscode/agent-host is only available in extension processes launched by VS Code');
	}
	const config = launchConfig;
	host ??= Object.freeze({
		owner: 'session' as const,
		getSessionUri: async () => (await connect(config)).sessionUri,
		commands: Object.freeze({
			list: async () => (await connect(config)).request({ method: 'commands.list' }) as Promise<string[]>,
			execute: async <T>(command: string, ...args: JsonValue[]) => {
				if (typeof command !== 'string' || !command) {
					throw new TypeError('A command id is required');
				}
				return (await connect(config)).request({ method: 'commands.execute', params: { command, args } }) as Promise<T>;
			},
		}),
	});
	return host;
}
