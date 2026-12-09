/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../log/common/log.js';
import { ICanvasPackage } from './canvasPackageDiscovery.js';
import { ICanvasServerExit, ICanvasServerProcess, ICanvasServerSpawner, nodeCanvasServerSpawner } from './canvasServerProcess.js';

/** Reserved MCP tool a package implements to open a canvas instance. */
export const CANVAS_OPEN_TOOL_NAME = 'canvas_open';
/** Reserved MCP tool a package implements to close a canvas instance. */
export const CANVAS_CLOSE_TOOL_NAME = 'canvas_close';

const MCP_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_STDOUT_BUFFER_CHARS = 16 * 1024 * 1024;
const MAX_STDERR_LINE_CHARS = 2000;
const STDERR_TAIL_CHARS = 4096;
const STDERR_LOG_BUDGET_CHARS = 256 * 1024;
const MAX_TOOL_PAGES = 20;
const MAX_ERROR_MESSAGE_CHARS = 500;
/** Longest action description, in characters; matches the manifest's description bound. */
export const MAX_ACTION_DESCRIPTION_CHARS = 1000;
/** Longest serialized action input schema, in characters. A larger schema is replaced by an empty one that says so. */
export const MAX_ACTION_INPUT_SCHEMA_CHARS = 16 * 1024;
/** Largest number of actions taken from one package; further tools are ignored. */
export const MAX_ACTIONS_PER_PACKAGE = 64;
/** Longest canvas title, in characters; twice the manifest's display name bound, because titles name content. */
export const MAX_CANVAS_TITLE_CHARS = 200;
/** Longest canvas status, in characters; matches the manifest's display name bound. */
export const MAX_CANVAS_STATUS_CHARS = 100;
const TRUNCATION_MARKER = '… [truncated]';
const ALLOWED_URL_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);

/** A canvas the package has opened. */
export interface ICanvasOpenResult {
	/** An `http://127.0.0.1:<port>/...` or `http://localhost:<port>/...` URL. Never log it. */
	readonly url: string;
	readonly title?: string;
	readonly status?: string;
}

/** An action tool a package exposes to the model. */
export interface ICanvasActionDescriptor {
	readonly name: string;
	readonly description: string;
	/** JSON schema of the tool's parameters, including `instanceId`. */
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** One block of an action result, as returned by the MCP server. */
export interface ICanvasToolContent {
	readonly type: string;
	readonly text?: string;
	readonly data?: string;
	readonly mimeType?: string;
}

/** The outcome of an action. A tool-level failure is a result with `isError`, not an exception. */
export interface ICanvasActionResult {
	readonly content: readonly ICanvasToolContent[];
	readonly isError: boolean;
}

/** Options for {@link CanvasPackageServerClient}. */
export interface ICanvasPackageServerClientOptions {
	/** Starts the server process. Defaults to the real `child_process` implementation. */
	readonly spawner?: ICanvasServerSpawner;
	/** Time allowed for each request, including the initialize handshake. Defaults to 30 seconds. */
	readonly requestTimeoutMs?: number;
}

interface IPendingRequest {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
}

interface ISession {
	readonly process: ICanvasServerProcess;
	readonly store: DisposableStore;
	readonly pending: Map<number, IPendingRequest>;
	nextRequestId: number;
	ready: boolean;
	ended: boolean;
	stdoutBuffer: string;
	stderrBuffer: string;
	stderrTail: string;
	stderrLogged: number;
	tools: Promise<readonly ICanvasActionDescriptor[]> | undefined;
}

/**
 * Owns the MCP server process of one canvas package, which serves every open
 * instance of that package.
 *
 * The process starts lazily on first use. If it exits, in-flight requests
 * fail, {@link onDidLoseInstances} reports the instances that were open, and
 * the next call starts a fresh process; instances are never reopened here.
 */
export class CanvasPackageServerClient extends Disposable {

	private readonly _onDidLoseInstances = this._register(new Emitter<readonly string[]>());
	/** Fires with the open instance ids when the server process ends unexpectedly. Not fired by dispose. */
	readonly onDidLoseInstances: Event<readonly string[]> = this._onDidLoseInstances.event;

	private readonly _spawner: ICanvasServerSpawner;
	private readonly _requestTimeoutMs: number;
	private readonly _openInstances = new Set<string>();
	private _session: ISession | undefined;
	private _starting: Promise<ISession> | undefined;
	private _disposed = false;

	constructor(
		private readonly _package: ICanvasPackage,
		options: ICanvasPackageServerClientOptions | undefined,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._spawner = options?.spawner ?? nodeCanvasServerSpawner;
		this._requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
	}

	/** Opens an instance, starting the server if needed. Rejects when the server reports an error or returns an unusable URL. */
	async open(instanceId: string, input: Readonly<Record<string, unknown>> | undefined, workspaceFolder: string | undefined, token: CancellationToken): Promise<ICanvasOpenResult> {
		const session = await this._getSession(token);
		const args: Record<string, unknown> = { instanceId };
		if (input !== undefined) {
			args.input = input;
		}
		if (workspaceFolder !== undefined) {
			args.workspaceFolder = workspaceFolder;
		}
		let reported: ReturnType<typeof parseToolResult>;
		try {
			reported = parseToolResult(await this._request(session, 'tools/call', { name: CANVAS_OPEN_TOOL_NAME, arguments: args }, token));
		} catch (error) {
			// The request was sent. Cancellation is advisory and a timeout says nothing about the server, so it may still have opened the instance.
			void this.close(instanceId);
			throw error;
		}
		if (reported.isError) {
			throw new Error(`Canvas "${this._package.manifest.id}" failed to open: ${redactUrls(textOf(reported.content)) || 'unknown error'}`);
		}
		const structured = reported.structured ?? parseJsonText(reported.content);
		const url = validateCanvasUrl(structured?.url);
		if (url === undefined) {
			// The server opened an instance that nobody can reach: release it with its port.
			void this.close(instanceId);
			throw new Error(`Canvas "${this._package.manifest.id}" returned an unusable URL.`);
		}
		this._openInstances.add(instanceId);
		return {
			url,
			title: typeof structured?.title === 'string' ? truncateWithMarker(structured.title, MAX_CANVAS_TITLE_CHARS) : undefined,
			status: typeof structured?.status === 'string' ? truncateWithMarker(structured.status, MAX_CANVAS_STATUS_CHARS) : undefined,
		};
	}

	/**
	 * Closes an instance, best effort: failures are logged, not thrown. Does
	 * not start the server; with no running process there is nothing to close.
	 */
	async close(instanceId: string, token: CancellationToken = CancellationToken.None): Promise<void> {
		this._openInstances.delete(instanceId);
		const session = this._session;
		if (!session?.ready) {
			return;
		}
		try {
			await this._request(session, 'tools/call', { name: CANVAS_CLOSE_TOOL_NAME, arguments: { instanceId } }, token);
		} catch (error) {
			this._logService.warn(`[canvas:${this._package.manifest.id}] Closing an instance failed: ${describeError(error)}`);
		}
	}

	/** Lists the package's action tools: every tool except the reserved open and close tools. */
	async listActions(token: CancellationToken = CancellationToken.None): Promise<readonly ICanvasActionDescriptor[]> {
		const session = await this._getSession(token);
		session.tools ??= this._loadTools(session, token).catch(error => {
			session.tools = undefined;
			throw error;
		});
		return raceCancellationError(session.tools, token);
	}

	/** Calls an action tool for an instance. Refuses the reserved open and close tools. */
	async callAction(name: string, instanceId: string, input: Readonly<Record<string, unknown>> | undefined, token: CancellationToken): Promise<ICanvasActionResult> {
		if (name === CANVAS_OPEN_TOOL_NAME || name === CANVAS_CLOSE_TOOL_NAME) {
			throw new Error(`"${name}" is reserved and cannot be called as an action.`);
		}
		const session = await this._getSession(token);
		const result = parseToolResult(await this._request(session, 'tools/call', { name, arguments: { ...input, instanceId } }, token));
		return { content: result.content, isError: result.isError };
	}

	override dispose(): void {
		// Shutdown does not wait for the server: the source writes `canvas_close` for each open instance when it closes them and
		// disposes this client right after, so the process is signalled before it can answer. A server must persist its state as
		// it changes instead of relying on handling `canvas_close` at shutdown.
		this._disposed = true;
		if (this._session) {
			this._endSession(this._session, new Error(`The server for canvas "${this._package.manifest.id}" was shut down.`), false);
		}
		super.dispose();
	}

	private async _loadTools(session: ISession, token: CancellationToken): Promise<readonly ICanvasActionDescriptor[]> {
		const actions: ICanvasActionDescriptor[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_TOOL_PAGES; page++) {
			const response = await this._request(session, 'tools/list', cursor === undefined ? {} : { cursor }, token);
			if (!isRecord(response) || !Array.isArray(response.tools)) {
				throw new Error('The server returned an invalid tool list.');
			}
			for (const tool of response.tools as unknown[]) {
				if (actions.length >= MAX_ACTIONS_PER_PACKAGE) {
					this._logService.warn(`[canvas:${this._package.manifest.id}] Ignored actions beyond the first ${MAX_ACTIONS_PER_PACKAGE}.`);
					return actions;
				}
				if (!isRecord(tool) || typeof tool.name !== 'string' || tool.name === CANVAS_OPEN_TOOL_NAME || tool.name === CANVAS_CLOSE_TOOL_NAME) {
					continue;
				}
				actions.push({
					name: tool.name,
					description: typeof tool.description === 'string' ? truncateWithMarker(tool.description, MAX_ACTION_DESCRIPTION_CHARS) : '',
					inputSchema: boundedInputSchema(tool.inputSchema),
				});
			}
			if (typeof response.nextCursor !== 'string' || response.nextCursor.length === 0) {
				break;
			}
			cursor = response.nextCursor;
		}
		return actions;
	}

	// --- Session lifecycle ---

	private _getSession(token: CancellationToken): Promise<ISession> {
		if (this._disposed) {
			return Promise.reject(new Error(`The server for canvas "${this._package.manifest.id}" was shut down.`));
		}
		if (this._session?.ready) {
			return Promise.resolve(this._session);
		}
		this._starting ??= this._startSession().finally(() => {
			this._starting = undefined;
		});
		return raceCancellationError(this._starting, token);
	}

	private async _startSession(): Promise<ISession> {
		const id = this._package.manifest.id;
		const { command, args } = this._package.manifest.server;
		const process = this._spawner.spawn(command, args, this._package.directory.fsPath);
		const store = new DisposableStore();
		store.add(process);
		const session: ISession = {
			process, store, pending: new Map(), nextRequestId: 1, ready: false, ended: false,
			stdoutBuffer: '', stderrBuffer: '', stderrTail: '', stderrLogged: 0, tools: undefined,
		};
		this._session = session;
		store.add(process.onStdout(chunk => this._handleStdout(session, chunk)));
		store.add(process.onStderr(chunk => this._handleStderr(session, chunk)));
		store.add(process.onExit(exit => this._handleExit(session, exit)));

		try {
			await this._request(session, 'initialize', {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: {},
				clientInfo: { name: 'vscode-agent-host-canvas', version: '1' },
			}, CancellationToken.None);
			this._send(session, { jsonrpc: '2.0', method: 'notifications/initialized' });
		} catch (error) {
			this._endSession(session, error instanceof Error ? error : new Error(String(error)), false);
			throw error;
		}
		if (session.ended) {
			throw new Error(`The server for canvas "${id}" exited during startup.`);
		}
		session.ready = true;
		return session;
	}

	/** Tears a session down once. Rejects pending requests and, for unexpected ends, reports the lost instances. */
	private _endSession(session: ISession, reason: Error, unexpected: boolean): void {
		if (session.ended) {
			return;
		}
		session.ended = true;
		if (this._session === session) {
			this._session = undefined;
		}
		const pending = [...session.pending.values()];
		session.pending.clear();
		session.store.dispose();
		for (const request of pending) {
			request.reject(reason);
		}
		if (unexpected && this._openInstances.size > 0) {
			const lost = [...this._openInstances];
			this._openInstances.clear();
			this._onDidLoseInstances.fire(lost);
		}
	}

	private _handleExit(session: ISession, exit: ICanvasServerExit): void {
		this._flushStderr(session);
		const id = this._package.manifest.id;
		const how = exit.error ? `failed: ${describeError(exit.error)}` : exit.signal ? `was stopped by ${exit.signal}` : `exited with code ${exit.code ?? 'unknown'}`;
		const tail = session.stderrTail.trim();
		this._logService.warn(`[canvas:${id}] The server ${how}.${tail ? ` Last output: ${tail}` : ''}`);
		this._endSession(session, new Error(`The server for canvas "${id}" ${how}.`), true);
	}

	// --- Transport ---

	private _send(session: ISession, message: Record<string, unknown>): void {
		try {
			session.process.write(JSON.stringify(message) + '\n');
		} catch (error) {
			this._endSession(session, new Error(`Writing to the server for canvas "${this._package.manifest.id}" failed: ${describeError(error)}`), true);
		}
	}

	private _request(session: ISession, method: string, params: Record<string, unknown>, token: CancellationToken): Promise<unknown> {
		if (session.ended) {
			return Promise.reject(new Error(`The server for canvas "${this._package.manifest.id}" is not running.`));
		}
		if (token.isCancellationRequested) {
			return Promise.reject(new CancellationError());
		}
		return new Promise<unknown>((resolve, reject) => {
			const id = session.nextRequestId++;
			const cleanup = new DisposableStore();
			const abandon = (error: Error, reason: string) => {
				if (session.pending.delete(id)) {
					cleanup.dispose();
					this._send(session, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } });
					reject(error);
				}
			};
			const timer = setTimeout(() => abandon(new Error(`The server for canvas "${this._package.manifest.id}" did not answer "${method}" in time.`), 'timeout'), this._requestTimeoutMs);
			cleanup.add({ dispose: () => clearTimeout(timer) });
			cleanup.add(token.onCancellationRequested(() => abandon(new CancellationError(), 'cancelled')));
			session.pending.set(id, {
				resolve: value => { cleanup.dispose(); resolve(value); },
				reject: error => { cleanup.dispose(); reject(error); },
			});
			this._send(session, { jsonrpc: '2.0', id, method, params });
		});
	}

	private _handleStdout(session: ISession, chunk: string): void {
		session.stdoutBuffer += chunk;
		let newline: number;
		while ((newline = session.stdoutBuffer.indexOf('\n')) !== -1) {
			const line = session.stdoutBuffer.slice(0, newline).trim();
			session.stdoutBuffer = session.stdoutBuffer.slice(newline + 1);
			if (line.length > 0) {
				this._handleLine(session, line);
			}
		}
		if (session.stdoutBuffer.length > MAX_STDOUT_BUFFER_CHARS) {
			session.stdoutBuffer = '';
			this._endSession(session, new Error(`The server for canvas "${this._package.manifest.id}" sent an oversized message.`), true);
			session.process.dispose();
		}
	}

	private _handleLine(session: ISession, line: string): void {
		// Untrusted JSON: stays `unknown` until narrowed.
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			this._logService.trace(`[canvas:${this._package.manifest.id}] Ignored a non-JSON line on stdout.`);
			return;
		}
		if (!isRecord(message)) {
			return;
		}
		if (typeof message.method === 'string') {
			if (message.id !== undefined) {
				// A request from the server. Only ping is supported.
				this._send(session, message.method === 'ping'
					? { jsonrpc: '2.0', id: message.id, result: {} }
					: { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
			} else if (message.method === 'notifications/tools/list_changed') {
				session.tools = undefined;
			}
			return;
		}
		if (typeof message.id !== 'number') {
			return;
		}
		const request = session.pending.get(message.id);
		if (!request) {
			return;
		}
		session.pending.delete(message.id);
		if (isRecord(message.error)) {
			const text = typeof message.error.message === 'string' ? message.error.message : 'unknown error';
			request.reject(new Error(`The server for canvas "${this._package.manifest.id}" returned an error: ${redactUrls(text).slice(0, MAX_ERROR_MESSAGE_CHARS)}`));
		} else {
			request.resolve(message.result);
		}
	}

	private _handleStderr(session: ISession, chunk: string): void {
		session.stderrBuffer += chunk;
		let newline: number;
		while ((newline = session.stderrBuffer.indexOf('\n')) !== -1) {
			this._logStderrLine(session, session.stderrBuffer.slice(0, newline));
			session.stderrBuffer = session.stderrBuffer.slice(newline + 1);
		}
		if (session.stderrBuffer.length > MAX_STDERR_LINE_CHARS) {
			this._logStderrLine(session, session.stderrBuffer);
			session.stderrBuffer = '';
		}
	}

	private _flushStderr(session: ISession): void {
		if (session.stderrBuffer.length > 0) {
			this._logStderrLine(session, session.stderrBuffer);
			session.stderrBuffer = '';
		}
	}

	private _logStderrLine(session: ISession, rawLine: string): void {
		const line = redactUrls(rawLine.trimEnd()).slice(0, MAX_STDERR_LINE_CHARS);
		if (line.length === 0) {
			return;
		}
		session.stderrTail = (session.stderrTail + line + '\n').slice(-STDERR_TAIL_CHARS);
		if (session.stderrLogged > STDERR_LOG_BUDGET_CHARS) {
			return;
		}
		session.stderrLogged += line.length;
		if (session.stderrLogged > STDERR_LOG_BUDGET_CHARS) {
			this._logService.warn(`[canvas:${this._package.manifest.id}] Further server output is not logged.`);
			return;
		}
		this._logService.debug(`[canvas:${this._package.manifest.id}] ${line}`);
	}
}

// --- Helpers ---

/** Cuts `text` to at most `maxChars` characters, ending in a visible marker when anything was removed. */
export function truncateWithMarker(text: string, maxChars: number): string {
	return text.length <= maxChars ? text : text.slice(0, Math.max(0, maxChars - TRUNCATION_MARKER.length)) + TRUNCATION_MARKER;
}

function boundedInputSchema(schema: unknown): Readonly<Record<string, unknown>> {
	if (!isRecord(schema)) {
		return { type: 'object' };
	}
	if (JSON.stringify(schema).length > MAX_ACTION_INPUT_SCHEMA_CHARS) {
		return { type: 'object', description: `The input schema was larger than ${MAX_ACTION_INPUT_SCHEMA_CHARS} characters and was omitted.` };
	}
	return schema;
}

/** Replaces anything that looks like a URL, so canvas URLs never reach logs or error text. */
function redactUrls(text: string): string {
	return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '<url>');
}

function describeError(error: unknown): string {
	return redactUrls(error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_MESSAGE_CHARS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the normalized URL when it is plain http on a loopback host with an explicit port, else `undefined`. */
function validateCanvasUrl(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (url.protocol !== 'http:' || !ALLOWED_URL_HOSTS.has(url.hostname) || url.port === '' || url.username !== '' || url.password !== '') {
		return undefined;
	}
	return url.href;
}

function parseToolResult(value: unknown): { readonly content: readonly ICanvasToolContent[]; readonly isError: boolean; readonly structured: Record<string, unknown> | undefined } {
	if (!isRecord(value)) {
		throw new Error('The server returned an invalid tool result.');
	}
	const content: ICanvasToolContent[] = [];
	if (Array.isArray(value.content)) {
		for (const block of value.content as unknown[]) {
			if (isRecord(block) && typeof block.type === 'string') {
				content.push({
					type: block.type,
					text: typeof block.text === 'string' ? block.text : undefined,
					data: typeof block.data === 'string' ? block.data : undefined,
					mimeType: typeof block.mimeType === 'string' ? block.mimeType : undefined,
				});
			}
		}
	}
	const structured = isRecord(value.structuredContent) ? value.structuredContent : undefined;
	if (content.length === 0 && structured) {
		content.push({ type: 'text', text: JSON.stringify(structured) });
	}
	return { content, isError: value.isError === true, structured };
}

function textOf(content: readonly ICanvasToolContent[]): string {
	return content.map(block => block.text ?? '').join('\n').trim().slice(0, MAX_ERROR_MESSAGE_CHARS);
}

function parseJsonText(content: readonly ICanvasToolContent[]): Record<string, unknown> | undefined {
	const text = content.find(block => block.type === 'text' && block.text !== undefined)?.text;
	if (text === undefined) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}
