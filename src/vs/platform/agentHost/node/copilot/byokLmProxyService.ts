/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as http from 'http';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import type { IByokLmBridgeConnection, IByokLmChatResult } from '../../common/agentHostByokLm.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { parseProxyBearer } from '../claude/claudeProxyAuth.js';
import {
	ILoopbackProxyHandle,
	ILoopbackProxyRuntime,
	IProxyInFlight,
	LoopbackProxyServer,
	readProxyRequestBody,
} from '../shared/loopbackProxyServer.js';
import {
	BYOK_MAX_TOOLS,
	bridgeResultToResponsesBody,
	capBridgeTools,
	createResponsesSseEmitter,
	effectiveReasoningEffort,
	endsWithUserMessage,
	hasVisibleBridgeOutput,
	hasVisibleDelta,
	IResponsesRequest,
	isMintedResponseId,
	responsesErrorBody,
	responsesRequestToBridge,
	responsesToolsToBridge,
	ResponsesTranslationError,
} from './byokResponsesTranslation.js';

// #region Public types

/**
 * Handle returned by {@link IByokLmProxyService.start}. Refcounts the shared
 * loopback server (see {@link LoopbackProxyServer}): when every handle is
 * disposed the listener closes and the nonce is destroyed; the next `start()`
 * rebinds with a fresh port and nonce.
 *
 * **Subprocess ownership invariant.** Callers that hand `baseUrl`/`nonce` to
 * the Copilot SDK runtime subprocess MUST kill that subprocess before calling
 * `dispose()` — after disposal the proxy may rebind on a different port and the
 * subprocess would silently lose its endpoint (same contract as the Claude and
 * Codex proxies).
 */
export interface IByokLmProxyHandle extends ILoopbackProxyHandle {
	/** e.g. `http://127.0.0.1:54321` — no trailing slash. */
	readonly baseUrl: string;
	/** 256-bit hex string. Combine with a session id as `Bearer <nonce>.<sessionId>`. */
	readonly nonce: string;
	/**
	 * Build the provider `baseUrl` for a given BYOK vendor. The vendor is
	 * encoded into the path so a single proxy can serve every vendor; the
	 * runtime appends `/responses` to this URL.
	 */
	providerBaseUrl(vendor: string): string;
}

/**
 * Fired when the proxy dropped tools from a BYOK request to stay within
 * {@link BYOK_MAX_TOOLS}. The request is still sent with the kept tools.
 */
export interface IByokLmToolsCappedEvent {
	/** Copilot SDK session id from the request's bearer token. */
	readonly sessionId: string;
	/** Number of tools the runtime sent to the proxy. */
	readonly requestedToolCount: number;
	/** Number of tools forwarded to the model. */
	readonly sentToolCount: number;
}

export const IByokLmProxyService = createDecorator<IByokLmProxyService>('byokLmProxyService');

export interface IByokLmProxyService {
	readonly _serviceBrand: undefined;

	/** Fires when a request's tools were capped at {@link BYOK_MAX_TOOLS}. */
	readonly onDidCapTools: Event<IByokLmToolsCappedEvent>;

	/** Resolves the active turn's initiating client for an SDK session. */
	registerClientResolver(resolver: (sessionId: string) => string | undefined): IDisposable;

	/** Start the proxy (if not already running) and return a refcounted handle. */
	start(): Promise<IByokLmProxyHandle>;

	/**
	 * Force-close the proxy regardless of refcount and abort in-flight
	 * requests. Idempotent; subsequent `start()` calls rebind.
	 */
	dispose(): void;
}

// #endregion

const PROXY_USER_FACING_NAME = 'ByokLmProxyService';
const VENDOR_PATH_PREFIX = '/v/';
const RESPONSES_SUFFIX = '/responses';
const MAX_PENDING_TOOL_CONTINUATIONS = 256;
const MAX_STATEFUL_RESPONSE_ID_MAPPINGS = 256;

type PendingToolCallKind = 'function_call' | 'custom_tool_call';

interface IPendingToolContinuation {
	readonly scope: string;
	readonly responseId: string;
	/**
	 * The response id this proxy advertised in SSE, when it advertised one that
	 * differs from {@link responseId}. A runtime that echoes the id it saw echoes
	 * this one, so matching it keeps the continuation explicit rather than falling
	 * back to input-shape recovery.
	 */
	readonly wireResponseId?: string;
	readonly calls: ReadonlyMap<string, PendingToolCallKind>;
}

interface IByokLmProxyState {
	/** One-shot cache for immediate tool-result continuations. */
	readonly toolContinuations: Set<IPendingToolContinuation>;
	/**
	 * Bounded mapping from proxy wire response IDs to provider response IDs,
	 * retained across all stateful responses so subsequent turns echoing
	 * `previous_response_id` resolve to the provider's state id.
	 */
	readonly wireToProviderResponseIds: Map<string, string>;
}

/** Provider state awaiting continuation requests. */
type ByokLmProxyState = IByokLmProxyState;

/**
 * Status for a model call that answered a user message with no text or tool
 * calls. The runtime retries 5xx responses but surfaces 4xx messages to the
 * user directly.
 */
const EMPTY_RESPONSE_STATUS = 422;

function emptyResponseMessage(modelId: string): string {
	return `The model '${modelId}' returned an empty response with no text or tool calls. This can happen when the conversation exceeds the model's context window or output token limit. Try again, start a new session, or choose a different model.`;
}

let requestCounter = 0;

/** Names a streamed request so the bridge's deltas can be routed to its response. */
function nextRequestId(): string {
	requestCounter = (requestCounter + 1) % Number.MAX_SAFE_INTEGER;
	return `byokreq_${Date.now().toString(36)}_${requestCounter.toString(36)}`;
}

/**
 * Local OpenAI-compatible HTTP proxy that lets the Copilot SDK runtime run
 * BYOK models provided by VS Code extensions. The runtime is configured with a
 * `type: 'openai'`, `wireApi: 'responses'` provider whose `baseUrl` points
 * here; inbound `POST /v/<vendor>/responses` requests are authenticated,
 * translated, and forwarded to the renderer LM API via
 * {@link IByokLmBridgeRegistry}, and the model's output is relayed back as
 * OpenAI Responses SSE frames as it is produced.
 *
 * The server lifecycle — lazy bind on `127.0.0.1`, nonce minting, refcounted
 * handles, in-flight tracking, and teardown — is inherited from
 * {@link LoopbackProxyServer}; this subclass only implements request routing.
 */
export class ByokLmProxyService extends LoopbackProxyServer<ByokLmProxyState> implements IByokLmProxyService {

	declare readonly _serviceBrand: undefined;

	private readonly _clientResolvers = new Set<(sessionId: string) => string | undefined>();
	private readonly _connectionIds = new WeakMap<IByokLmBridgeConnection, number>();
	private _nextConnectionId = 0;
	private readonly _onDidCapTools = new Emitter<IByokLmToolsCappedEvent>();
	readonly onDidCapTools = this._onDidCapTools.event;

	constructor(
		@ILogService logService: ILogService,
		@IByokLmBridgeRegistry private readonly _bridgeRegistry: IByokLmBridgeRegistry,
	) {
		super(PROXY_USER_FACING_NAME, logService);
	}

	registerClientResolver(resolver: (sessionId: string) => string | undefined): IDisposable {
		this._clientResolvers.add(resolver);
		return toDisposable(() => this._clientResolvers.delete(resolver));
	}

	protected createState(): ByokLmProxyState {
		return {
			toolContinuations: new Set(),
			wireToProviderResponseIds: new Map(),
		};
	}

	async start(): Promise<IByokLmProxyHandle> {
		const { runtime, release } = await this.acquire();

		let disposed = false;
		return {
			baseUrl: runtime.baseUrl,
			nonce: runtime.nonce,
			providerBaseUrl: (vendor: string) => `${runtime.baseUrl}${VENDOR_PATH_PREFIX}${encodeURIComponent(vendor)}`,
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				release();
			},
		};
	}

	override dispose(): void {
		super.dispose();
		this._clientResolvers.clear();
		this._onDidCapTools.dispose();
	}

	/** Emit the base's fallback failure using the OpenAI error envelope. */
	protected override writeInternalError(res: http.ServerResponse): void {
		this._writeJsonError(res, 500, 'Internal proxy error');
	}

	protected override async handleRequest(req: http.IncomingMessage, res: http.ServerResponse, runtime: ILoopbackProxyRuntime<ByokLmProxyState>): Promise<void> {
		const method = req.method ?? 'GET';
		const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
		this._logService.trace(`[${PROXY_USER_FACING_NAME}] ${method} ${pathname}`);

		if (method === 'GET' && pathname === '/') {
			res.writeHead(200, { 'Content-Type': 'text/plain' });
			res.end('ok');
			return;
		}

		// Inbound requests carry `Bearer <nonce>.<sessionId>`; the runtime is
		// handed `<nonce>.<sessionId>` at session launch.
		const auth = parseProxyBearer(req.headers, runtime.nonce);
		if (!auth.valid || !auth.sessionId) {
			this._writeJsonError(res, 401, 'Invalid authentication', 'authentication_error');
			return;
		}

		const vendor = this._parseVendorFromResponsesPath(pathname);
		if (method === 'POST' && vendor !== undefined) {
			await this._handleResponses(req, res, runtime, vendor, auth.sessionId);
			return;
		}

		this._writeJsonError(res, 404, `No route for ${method} ${pathname}`, 'not_found_error');
	}

	/**
	 * Extract the vendor from a `/v/<vendor>/responses` path.
	 */
	private _parseVendorFromResponsesPath(pathname: string): string | undefined {
		if (!pathname.startsWith(VENDOR_PATH_PREFIX) || !pathname.endsWith(RESPONSES_SUFFIX)) {
			return undefined;
		}
		const vendorSegment = pathname.slice(VENDOR_PATH_PREFIX.length, pathname.length - RESPONSES_SUFFIX.length);
		if (!vendorSegment) {
			return undefined;
		}
		let vendor: string;
		try {
			vendor = decodeURIComponent(vendorSegment);
		} catch {
			return undefined;
		}
		// Re-check for a path separator *after* decoding: a `%2F` survives the
		// pre-decode prefix/suffix checks but would decode into a second path
		// segment, breaking the single-segment `vendor/id` selection-id convention.
		if (!vendor || vendor.includes('/')) {
			return undefined;
		}
		return vendor;
	}

	private async _handleResponses(req: http.IncomingMessage, res: http.ServerResponse, runtime: ILoopbackProxyRuntime<ByokLmProxyState>, vendor: string, sessionId: string): Promise<void> {
		let body: IResponsesRequest;
		try {
			const raw = await readProxyRequestBody(req);
			body = JSON.parse(raw) as IResponsesRequest;
		} catch (err) {
			this._writeJsonError(res, 400, `Invalid request body: ${err instanceof Error ? err.message : String(err)}`, 'invalid_request_error');
			return;
		}

		let clientId: string | undefined;
		for (const resolve of this._clientResolvers) {
			clientId = resolve(sessionId);
			if (clientId !== undefined) {
				break;
			}
		}
		const connection = this._bridgeRegistry.getServingConnection(clientId);
		if (!connection) {
			try {
				responsesRequestToBridge(vendor, body);
			} catch (err) {
				const message = err instanceof ResponsesTranslationError ? err.message : String(err);
				this._writeJsonError(res, 400, message, 'invalid_request_error');
				return;
			}
			this._writeJsonError(res, 503, 'No renderer connection available to service BYOK models', 'api_error');
			return;
		}

		const continuationScope = typeof body?.model === 'string' ? this._continuationScope(sessionId, vendor, body.model, connection) : undefined;
		const explicitResponseId = body?.previous_response_id;
		const mappedProviderResponseId = continuationScope && explicitResponseId !== undefined
			? runtime.state.wireToProviderResponseIds.get(this._wireResponseIdKey(continuationScope, explicitResponseId))
			: undefined;
		const effectiveResponseId = mappedProviderResponseId ?? explicitResponseId;
		const explicit = continuationScope && effectiveResponseId !== undefined
			? Array.from(runtime.state.toolContinuations).find(pending => pending.scope === continuationScope
				&& (pending.responseId === effectiveResponseId || pending.wireResponseId === explicitResponseId))
			: undefined;
		const recovered = continuationScope && explicitResponseId === undefined
			? this._findToolContinuation(runtime.state.toolContinuations, continuationScope, body.input)
			: undefined;
		const consumed = recovered?.pending ?? explicit;
		// Hand the provider the state id it issued rather than whatever id the
		// client echoed, which may be the wire id this proxy advertised. A client
		// can only have learned a minted id from this proxy, so one that is no
		// longer mapped (evicted, or from before a rebind) is dropped rather than
		// forwarded, which would hand the provider an id it never issued.
		const bridgeBody = consumed
			? { ...body, ...(recovered ? { input: recovered.input } : {}), previous_response_id: consumed.responseId }
			: mappedProviderResponseId !== undefined
				? { ...body, previous_response_id: mappedProviderResponseId }
				: (explicitResponseId !== undefined && isMintedResponseId(explicitResponseId)
					? { ...body, previous_response_id: undefined }
					: body);

		let bridgeRequest;
		try {
			bridgeRequest = responsesRequestToBridge(vendor, bridgeBody);
			if (recovered) {
				// The recovered input is only the trailing tool outputs, so an
				// effort selected by a `configuration_update`, and the tools a tool
				// search loaded, earlier in the replay have to be read from the full request.
				bridgeRequest = { ...bridgeRequest, reasoningEffort: effectiveReasoningEffort(body), tools: responsesToolsToBridge(body) };
			}
		} catch (err) {
			const message = err instanceof ResponsesTranslationError ? err.message : String(err);
			this._writeJsonError(res, 400, message, 'invalid_request_error');
			return;
		}

		// Match extension-host chat so BYOK providers can derive a stable prompt_cache_key, and
		// send a Messages model the thinking its settings ask for, which the provider only
		// sends when the request enables thinking.
		// A streamed request is also named, so the renderer's deltas can be routed
		// back to this response; a buffered one is answered from the result alone.
		const streamingRequest = body.stream === true;
		bridgeRequest = {
			...bridgeRequest,
			modelOptions: { ...bridgeRequest.modelOptions, _conversationId: sessionId, _enableThinking: true },
			...(streamingRequest ? { requestId: nextRequestId() } : {}),
		};

		const capped = capBridgeTools(bridgeRequest);
		if (capped.droppedToolNames.length > 0) {
			const requestedToolCount = bridgeRequest.tools?.length ?? 0;
			const sentToolCount = capped.request.tools?.length ?? 0;
			this._logService.warn(`[${PROXY_USER_FACING_NAME}] Session ${sessionId}: sending ${sentToolCount} of ${requestedToolCount} tools to ${vendor}/${bridgeRequest.modelId} (limit ${BYOK_MAX_TOOLS}); dropped ${capped.droppedToolNames.length} tool(s)`);
			this._logService.trace(`[${PROXY_USER_FACING_NAME}] Session ${sessionId}: dropped tools: ${capped.droppedToolNames.join(', ')}`);
			bridgeRequest = capped.request;
			this._onDidCapTools.fire({ sessionId, requestedToolCount, sentToolCount });
		}

		// Register the request so {@link LoopbackProxyServer} aborts it on
		// teardown; a client-side disconnect also flips `clientGone` and aborts.
		// Both surface through the shared `AbortController`, which we re-check
		// after the async bridge hop before touching the response.
		const entry: IProxyInFlight = { ac: new AbortController(), res, clientGone: false };
		runtime.inFlight.add(entry);
		const onClose = () => {
			entry.clientGone = true;
			entry.ac.abort();
		};
		res.on('close', onClose);

		// Relay the model's output as it arrives. The 200 is only committed once
		// visible output arrives (or the request completes successfully), so a request
		// that produces no visible output at all still answers with the JSON statuses
		// below instead of committing an empty 200 stream.
		const requestId = bridgeRequest.requestId;
		const emitter = createResponsesSseEmitter(bridgeRequest.modelId);
		let committed = false;
		const stagedFrames: string[] = [];

		const commitStream = () => {
			if (committed || res.writableEnded || entry.ac.signal.aborted) {
				return;
			}
			committed = true;
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				'Connection': 'keep-alive',
			});
			for (const frame of emitter.begin()) {
				res.write(frame);
			}
			for (const frame of stagedFrames) {
				res.write(frame);
			}
			stagedFrames.length = 0;
		};

		const write = (frames: readonly string[]) => {
			if (res.writableEnded || entry.ac.signal.aborted) {
				return;
			}
			commitStream();
			for (const frame of frames) {
				res.write(frame);
			}
		};

		const subscription = streamingRequest
			? connection.onDidDelta(delta => {
				if (delta.requestId === requestId) {
					const frames = emitter.push(delta);
					// `write` commits the stream first, so visible output commits and
					// invisible output is staged until something visible arrives. Both
					// paths also stay off a response the client already abandoned.
					if (committed || hasVisibleDelta(delta)) {
						write(frames);
					} else {
						stagedFrames.push(...frames);
					}
				}
			})
			: undefined;

		try {
			const result = await connection.chat(bridgeRequest);
			if (entry.ac.signal.aborted || res.writableEnded) {
				return;
			}
			// A failure discovered after the first delta was written has to be part
			// of the stream; before that, it keeps the JSON status it always had.
			let failure = result.error;
			if (!failure && endsWithUserMessage(bridgeRequest.input) && !hasVisibleBridgeOutput(result.output)) {
				// The runtime would accept an empty 200 and then fail the turn with a
				// generic "No response was returned" error. Report why instead, using a
				// 4xx status so the runtime doesn't retry a deterministic outcome.
				const outputTypes = result.output.map(item => item.type).join(', ') || 'none';
				this._logService.warn(`[${PROXY_USER_FACING_NAME}] Session ${sessionId}: ${vendor}/${bridgeRequest.modelId} returned no text or tool calls in reply to a user message (output items: ${outputTypes}; output tokens: ${result.usage?.outputTokens ?? 'unknown'})`);
				failure = emptyResponseMessage(bridgeRequest.modelId);
			}
			if (failure) {
				if (committed) {
					// Visible output already reached the client; closing the stream as a
					// failure here would have the runtime retry and resend it, duplicating
					// what the client already has. The stream ends with a fixed note that the answer is incomplete; the failure itself is only logged.
					this._logService.warn(`[${PROXY_USER_FACING_NAME}] Session ${sessionId}: ${vendor}/${bridgeRequest.modelId} failed after streaming visible output (${failure}); closing the response instead of retrying to avoid duplicating the partial output`);
					write(emitter.fail());
					res.end();
				} else {
					this._writeJsonError(res, result.error ? 502 : EMPTY_RESPONSE_STATUS, failure, 'api_error');
				}
				return;
			}
			if (consumed) {
				runtime.state.toolContinuations.delete(consumed);
			}
			if (continuationScope && result.responseId) {
				if (streamingRequest) {
					this._recordWireResponseId(runtime.state, continuationScope, emitter.responseId, result.responseId);
				}
				this._addToolContinuation(runtime.state.toolContinuations, continuationScope, result, streamingRequest ? emitter.responseId : undefined);
			}
			if (streamingRequest) {
				write(emitter.complete(result));
				res.end();
			} else {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(bridgeResultToResponsesBody(result, bridgeRequest.modelId));
			}
		} catch (err) {
			if (entry.ac.signal.aborted || res.writableEnded) {
				return;
			}
			const message = err instanceof Error ? err.message : String(err);
			if (committed) {
				this._logService.warn(`[${PROXY_USER_FACING_NAME}] Session ${sessionId}: ${vendor}/${bridgeRequest.modelId} threw after streaming visible output (${message}); closing the response instead of retrying to avoid duplicating the partial output`);
				write(emitter.fail());
				try { res.end(); } catch { /* ignore */ }
			} else {
				this._writeJsonError(res, 502, message, 'api_error');
			}
		} finally {
			subscription?.dispose();
			res.removeListener('close', onClose);
			runtime.inFlight.delete(entry);
		}
	}

	private _continuationScope(sessionId: string, vendor: string, modelId: string, connection: IByokLmBridgeConnection): string {
		let connectionId = this._connectionIds.get(connection);
		if (connectionId === undefined) {
			connectionId = ++this._nextConnectionId;
			this._connectionIds.set(connection, connectionId);
		}
		return JSON.stringify([sessionId, vendor, modelId, connectionId]);
	}

	private _wireResponseIdKey(scope: string, wireResponseId: string): string {
		return `${scope}\0${wireResponseId}`;
	}

	private _recordWireResponseId(state: ByokLmProxyState, scope: string, wireResponseId: string, providerResponseId: string): void {
		const key = this._wireResponseIdKey(scope, wireResponseId);
		if (state.wireToProviderResponseIds.has(key)) {
			state.wireToProviderResponseIds.delete(key);
		}
		state.wireToProviderResponseIds.set(key, providerResponseId);
		if (state.wireToProviderResponseIds.size > MAX_STATEFUL_RESPONSE_ID_MAPPINGS) {
			const oldest = state.wireToProviderResponseIds.keys().next().value;
			if (oldest !== undefined) {
				state.wireToProviderResponseIds.delete(oldest);
			}
		}
	}

	private _findToolContinuation(state: Set<IPendingToolContinuation>, scope: string, input: IResponsesRequest['input']): { readonly pending: IPendingToolContinuation; readonly input: IResponsesRequest['input'] } | undefined {
		let match: { readonly pending: IPendingToolContinuation; readonly input: IResponsesRequest['input'] } | undefined;
		for (const pending of state) {
			if (pending.scope !== scope) {
				continue;
			}
			const recoveredInput = this._recoverToolContinuation(input, pending);
			if (!recoveredInput) {
				continue;
			}
			if (match) {
				return undefined;
			}
			match = { pending, input: recoveredInput };
		}
		return match;
	}

	private _recoverToolContinuation(input: IResponsesRequest['input'], pending: IPendingToolContinuation): IResponsesRequest['input'] | undefined {
		if (!Array.isArray(input)) {
			return undefined;
		}

		let start = input.length;
		while (start > 0 && this._toolOutputKind((input[start - 1] as { readonly type?: unknown } | null)?.type)) {
			start--;
		}
		if (input.length - start !== pending.calls.size) {
			return undefined;
		}

		const outputs = input.slice(start);
		const seen = new Set<string>();
		for (const value of outputs) {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) {
				return undefined;
			}
			const item = value as { readonly type?: unknown; readonly call_id?: unknown; readonly output?: unknown };
			const kind = this._toolOutputKind(item.type);
			const callId = item.call_id;
			if (
				!kind
				|| typeof callId !== 'string'
				|| !callId
				|| seen.has(callId)
				|| pending.calls.get(callId) !== kind
				|| (item.output !== undefined && typeof item.output !== 'string' && !Array.isArray(item.output))
			) {
				return undefined;
			}
			seen.add(callId);
		}
		return outputs;
	}

	private _toolOutputKind(type: unknown): PendingToolCallKind | undefined {
		switch (type) {
			case 'function_call_output':
				return 'function_call';
			// The runtime replays the output of the tool-search function the bridge offers as this item.
			case 'tool_search_output':
				return 'function_call';
			case 'custom_tool_call_output':
				return 'custom_tool_call';
			default:
				return undefined;
		}
	}

	private _addToolContinuation(state: Set<IPendingToolContinuation>, scope: string, result: IByokLmChatResult, wireResponseId?: string): void {
		if (!result.responseId) {
			return;
		}
		const calls = new Map<string, PendingToolCallKind>();
		for (const item of result.output) {
			if (item.type === 'function_call' || item.type === 'custom_tool_call') {
				if (!item.callId || calls.has(item.callId)) {
					return;
				}
				calls.set(item.callId, item.type);
			}
		}
		if (!calls.size) {
			return;
		}
		state.add({ scope, responseId: result.responseId, wireResponseId, calls });
		if (state.size > MAX_PENDING_TOOL_CONTINUATIONS) {
			const oldest = state.values().next().value;
			if (oldest) {
				state.delete(oldest);
			}
		}
	}

	private _writeJsonError(res: http.ServerResponse, status: number, message: string, type = 'api_error'): void {
		if (res.headersSent || res.writableEnded) {
			return;
		}
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(responsesErrorBody(message, type));
	}
}

/**
 * No-op {@link IByokLmProxyService} for agent host entrypoints that do not
 * support BYOK — e.g. the remote agent host, where no extension host runs
 * alongside the agent host to serve the renderer LM API.
 *
 */
export class NullByokLmProxyService implements IByokLmProxyService {

	declare readonly _serviceBrand: undefined;

	readonly onDidCapTools: Event<IByokLmToolsCappedEvent> = Event.None;

	registerClientResolver(_resolver: (sessionId: string) => string | undefined): IDisposable {
		return Disposable.None;
	}

	start(): Promise<IByokLmProxyHandle> {
		return Promise.reject(new Error('BYOK is not supported in this agent host'));
	}

	dispose(): void {
		// No-op: the null proxy never binds a socket, so there is nothing to close.
	}
}
