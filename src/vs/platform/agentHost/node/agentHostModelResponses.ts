/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { getErrorMessage, onUnexpectedError } from '../../../base/common/errors.js';
import { Iterable } from '../../../base/common/iterator.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isObject } from '../../../base/common/types.js';
import { AgentModelResponseError, type AgentModelResponseOutputAction, type IAgentModelInfo } from '../common/agent.js';
import { AgentHostChannelSubscription, agentHostStateChannelPolicy, agentHostStateReceiveLimits, negotiateChannelFlowControl } from '../common/agentHostChannel.js';
import type { IAgentModelResponseRun } from '../common/agentService.js';
import type { AgentHostChannelScheduler } from '../common/agentHostChannelDelivery.js';
import { hasModelResponsesCapability } from '../common/meta/agentModelResponsesMeta.js';
import { ResponsePartKind, ToolResultContentType } from '../common/state/protocol/channels-chat/state.js';
import type { ChannelFlowControl, ErrorInfo } from '../common/state/protocol/common/state.js';
import { ModelResponseActionType, type ActionEnvelope, type ModelResponseAction } from '../common/state/sessionActions.js';
import { modelResponseReducer } from '../common/state/sessionReducers.js';
import { AHP_MODEL_RESPONSE_SCHEME, ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, type ModelMessage, type ModelResponseLifecycleState, type ModelResponseState, type ModelToolResultContent } from '../common/state/sessionState.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ModelToolMode, ProtocolError, type CreateModelResponseParams, type CreateModelResponseResult, type IStateSnapshot, type JsonRpcNotification, type SubscribeParams, type SubscribeResult } from '../common/state/sessionProtocol.js';
import type { IProtocolTransport } from '../common/state/sessionTransport.js';
import type { IAgentHostServedChannel } from './agentHostConnectionChannels.js';

/** How long a created model response waits for its client to subscribe. */
const MODEL_RESPONSE_SUBSCRIBE_TIMEOUT_MS = 30_000;

/** Longest a model response runs before it fails with `timeout`. */
const MODEL_RESPONSE_RUN_TIMEOUT_MS = 5 * 60_000;

/** Running model responses per connection; more fail with `rateLimited`. */
const MAX_RUNNING_MODEL_RESPONSES_PER_CONNECTION = 16;

/**
 * Model responses a connection holds, running or finished, until it unsubscribes. More are refused before anything is
 * allocated, so a client that never unsubscribes can't make the host keep any more.
 */
const MAX_RETAINED_MODEL_RESPONSES_PER_CONNECTION = 64;

const MODEL_RESPONSE_CHANNEL = new RegExp(`^${AHP_MODEL_RESPONSE_SCHEME}:[^\\s?#]+$`);

function invalid(message: string): ProtocolError {
	return new ProtocolError(JsonRpcErrorCodes.InvalidParams, message);
}

function isImage(contentType: string): boolean {
	return contentType.toLowerCase().startsWith('image/');
}

function validateToolResultContent(content: unknown, model: IAgentModelInfo): ModelToolResultContent {
	if (!isObject(content)) {
		throw invalid('Tool result content must be an object');
	}
	const item = content as Partial<ModelToolResultContent>;
	if (item.type === ToolResultContentType.Text && typeof item.text === 'string') {
		return item as ModelToolResultContent;
	}
	if (item.type === ToolResultContentType.EmbeddedResource && typeof item.data === 'string' && typeof item.contentType === 'string') {
		if (isImage(item.contentType) && !model.supportsVision) {
			throw invalid(`The model ${model.id} doesn't take images`);
		}
		return item as ModelToolResultContent;
	}
	throw invalid('Tool result content must be text or an embedded resource');
}

/**
 * Checks `params` against the model response channel's rules that don't depend on the agent: the model takes model
 * responses, the messages and parts are well formed, every tool call is answered by exactly one result in the user
 * message right after it, images go only to a model with vision, and the tools and options are valid.
 *
 * @throws {@link ProtocolError} with `InvalidParams` when a rule is broken.
 */
export function validateModelResponseParams(params: CreateModelResponseParams, model: IAgentModelInfo): void {
	if (!hasModelResponsesCapability(model)) {
		throw invalid(`The model ${model.id} doesn't support model responses`);
	}
	if (params.model.config !== undefined) {
		if (!isObject(params.model.config)) {
			throw invalid('model.config must be an object');
		}
		const known = model.configSchema?.properties ?? {};
		for (const [key, value] of Object.entries(params.model.config)) {
			const property = Object.hasOwn(known, key) ? known[key] : undefined;
			if (!property) {
				throw invalid(`model.config.${key} isn't in the model's configSchema`);
			}
			// `ModelSelection.config` holds JSON primitives.
			if ((property.enum && !property.enum.includes(value)) || (property.type !== 'string' && property.type !== 'number' && property.type !== 'boolean') || typeof value !== property.type) {
				throw invalid(`model.config.${key} doesn't match the model's configSchema`);
			}
		}
	}
	if (params.maxOutputTokens !== undefined && (!Number.isInteger(params.maxOutputTokens) || params.maxOutputTokens < 1)) {
		throw invalid('maxOutputTokens must be a positive integer');
	}
	if (params.requester !== undefined && (!isObject(params.requester) || typeof params.requester.kind !== 'string' || typeof params.requester.id !== 'string')) {
		throw invalid('requester must have a kind and an id');
	}
	const tools = params.tools ?? [];
	if (!Array.isArray(tools)) {
		throw invalid('tools must be an array');
	}
	const toolNames = new Set<string>();
	for (const tool of tools) {
		if (!isObject(tool) || typeof tool.name !== 'string' || !tool.name || toolNames.has(tool.name)) {
			throw invalid('Each tool needs a unique name');
		}
		toolNames.add(tool.name);
	}
	const toolMode = params.toolMode ?? ModelToolMode.Auto;
	if (toolMode !== ModelToolMode.Auto && toolMode !== ModelToolMode.Required && toolMode !== ModelToolMode.None) {
		throw invalid(`Unknown toolMode ${toolMode}`);
	}
	if (toolMode === ModelToolMode.Required && toolNames.size === 0) {
		throw invalid('toolMode required needs at least one tool');
	}
	if (!Array.isArray(params.messages) || params.messages.length === 0) {
		throw invalid('messages must not be empty');
	}
	const toolCallIds = new Set<string>();
	let unanswered: Set<string> | undefined;
	let sawNonSystem = false;
	params.messages.forEach((message: ModelMessage, index) => {
		if (!isObject(message) || !Array.isArray(message.parts)) {
			throw invalid(`messages[${index}] must have parts`);
		}
		const answering = unanswered;
		unanswered = undefined;
		switch (message.role) {
			case ModelMessageRole.System:
				if (sawNonSystem) {
					throw invalid('System messages come before every other message');
				}
				if (!message.parts.every(part => part?.kind === ModelInputPartKind.Text && typeof part.text === 'string')) {
					throw invalid(`messages[${index}] is a system message with a part that isn't text`);
				}
				break;
			case ModelMessageRole.User: {
				sawNonSystem = true;
				let pastResults = false;
				for (const part of message.parts) {
					if (part?.kind === ModelInputPartKind.ToolResult) {
						if (pastResults) {
							throw invalid(`messages[${index}] lists a tool result after another part`);
						}
						if (typeof part.toolCallId !== 'string' || !answering?.delete(part.toolCallId)) {
							throw invalid(`messages[${index}] has a tool result that answers no call of the assistant message before it`);
						}
						if (!Array.isArray(part.content)) {
							throw invalid(`messages[${index}] has a tool result without content`);
						}
						part.content.forEach(content => validateToolResultContent(content, model));
					} else if (part?.kind === ModelInputPartKind.Text && typeof part.text === 'string') {
						pastResults = true;
					} else if (part?.kind === ModelInputPartKind.Data && typeof part.data === 'string' && typeof part.contentType === 'string') {
						pastResults = true;
						if (isImage(part.contentType) && !model.supportsVision) {
							throw invalid(`The model ${model.id} doesn't take images`);
						}
					} else {
						throw invalid(`messages[${index}] has an unknown user part`);
					}
				}
				break;
			}
			case ModelMessageRole.Assistant: {
				sawNonSystem = true;
				const calls = new Set<string>();
				for (const part of message.parts) {
					if (part?.kind === ResponsePartKind.ToolCall) {
						const call = part.toolCall;
						if (!isObject(call) || typeof call.toolCallId !== 'string' || typeof call.toolName !== 'string' || !isObject(call.input)) {
							throw invalid(`messages[${index}] has a malformed tool call`);
						}
						if (toolCallIds.has(call.toolCallId)) {
							throw invalid(`Tool call ID ${call.toolCallId} isn't unique`);
						}
						toolCallIds.add(call.toolCallId);
						calls.add(call.toolCallId);
					} else if ((part?.kind !== ResponsePartKind.Markdown && part?.kind !== ResponsePartKind.Reasoning) || typeof part.content !== 'string') {
						throw invalid(`messages[${index}] has an unknown assistant part`);
					}
				}
				if (message.continuation !== undefined && typeof message.continuation !== 'string') {
					throw invalid(`messages[${index}].continuation must be a string`);
				}
				unanswered = calls.size ? calls : undefined;
				break;
			}
			default:
				throw invalid(`messages[${index}] has an unknown role`);
		}
		if (answering?.size) {
			throw invalid(`messages[${index}] doesn't answer every tool call of the assistant message before it`);
		}
	});
	if (unanswered?.size) {
		throw invalid('The last assistant message has tool calls without results');
	}
}

function toErrorInfo(error: unknown): ErrorInfo {
	if (error instanceof AgentModelResponseError) {
		return { errorType: error.errorType, message: error.message };
	}
	if (error instanceof Error && (error as { code?: unknown }).code === 'modelSourceUnavailable') {
		return { errorType: 'modelSourceUnavailable', errorCode: AhpErrorCodes.ModelSourceUnavailable, message: error.message };
	}
	return { errorType: 'error', message: getErrorMessage(error) || 'The model response failed' };
}

function isFinal(lifecycle: ModelResponseLifecycleState): boolean {
	return lifecycle.status !== ModelResponseLifecycleStatus.Running;
}

/**
 * One model response on its connection. It runs once its client's subscription is in place, streams its actions to
 * that client only, and keeps its state until the client unsubscribes. Disposing it cancels a running call.
 */
class ModelResponseChannel extends Disposable implements IAgentHostServedChannel {
	private _state: ModelResponseState = { parts: [], lifecycle: { status: ModelResponseLifecycleStatus.Running } };
	private readonly _window = this._register(new MutableDisposable<AgentHostChannelSubscription>());
	private readonly _cts = new CancellationTokenSource();
	private readonly _lease: ReturnType<typeof setTimeout>;
	private _started = false;

	constructor(
		readonly channel: string,
		private readonly _run: IAgentModelResponseRun | Error,
		private readonly _transport: IProtocolTransport,
		private readonly _scheduler: AgentHostChannelScheduler,
		private readonly _createEnvelope: (channel: string, action: ModelResponseAction) => ActionEnvelope,
		private readonly _allocateSnapshotSequence: () => number,
		private readonly _release: () => void,
		private readonly _reportFailure: (error: Error) => void,
		onDidDispose: () => void,
	) {
		super();
		this._lease = setTimeout(() => this._release(), MODEL_RESPONSE_SUBSCRIBE_TIMEOUT_MS);
		this._register(toDisposable(() => {
			clearTimeout(this._lease);
			this._cts.dispose(true);
			onDidDispose();
		}));
	}

	snapshot(): IStateSnapshot {
		return { resource: this.channel, state: this._state, fromSeq: this._allocateSnapshotSequence() };
	}

	/** Whether the response hasn't finished: it's waiting for its subscription, or its call is running. */
	get isRunning(): boolean {
		return !isFinal(this._state.lifecycle);
	}

	/** Windowed delivery: sends the snapshot through the window, then starts the call. */
	start(flowControl: ChannelFlowControl): void {
		try {
			const snapshot = this.snapshot();
			if (this._window.value) {
				this._window.value.setPeerReceiveLimits(flowControl.clientReceive);
			} else {
				this._window.value = new AgentHostChannelSubscription(this.channel, flowControl, true, this._transport, this._scheduler, agentHostStateChannelPolicy, message => {
					try {
						this.accept(message);
					} catch (error) {
						onUnexpectedError(error);
					}
				}, (error, notifiedPeer) => {
					if (notifiedPeer) {
						this._reportFailure(error);
					}
					this._release();
				});
			}
			void this._window.value.sendSnapshot(snapshot);
		} catch (error) {
			this._reportFailure(error instanceof Error ? error : new Error(String(error)));
			this._release();
			return;
		}
		this._begin();
	}

	/** Ordinary delivery: the subscribe result carried the snapshot. */
	startWithoutWindow(): void {
		this._window.clear();
		this._begin();
	}

	accept(message: JsonRpcNotification): void {
		// Clients dispatch no actions on a model response; `unsubscribe` cancels and releases it.
		if (message.method === 'unsubscribe') {
			this._release();
		}
	}

	send(message: JsonRpcNotification): void {
		if (this._window.value) {
			void this._window.value.send(message);
		} else {
			this._transport.send(message);
		}
	}

	private _begin(): void {
		if (this._started) {
			return;
		}
		this._started = true;
		clearTimeout(this._lease);
		const run = this._run;
		if (run instanceof Error) {
			this._dispatch({ type: ModelResponseActionType.LifecycleChanged, lifecycle: { status: ModelResponseLifecycleStatus.Failed, error: toErrorInfo(run) } });
			return;
		}
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			this._cts.cancel();
		}, MODEL_RESPONSE_RUN_TIMEOUT_MS);
		run.run(action => this._dispatch(action), this._cts.token).then(lifecycle => {
			this._dispatch({ type: ModelResponseActionType.LifecycleChanged, lifecycle });
		}, error => {
			const errorInfo: ErrorInfo = timedOut ? { errorType: 'timeout', message: 'The model response took too long' } : toErrorInfo(error);
			this._dispatch({ type: ModelResponseActionType.LifecycleChanged, lifecycle: { status: ModelResponseLifecycleStatus.Failed, error: errorInfo } });
		}).finally(() => clearTimeout(timer));
	}

	private _dispatch(action: AgentModelResponseOutputAction | Extract<ModelResponseAction, { type: ModelResponseActionType.LifecycleChanged }>): void {
		// After an unsubscribe the output is discarded, and after a final lifecycle nothing more is sent.
		if (this._store.isDisposed || isFinal(this._state.lifecycle)) {
			return;
		}
		this._state = modelResponseReducer(this._state, action);
		this.send({ jsonrpc: '2.0', method: 'action', params: this._createEnvelope(this.channel, action) });
	}
}

/**
 * The model response channels of one transport (AHP `createModelResponse`). Each is private to the transport: only it
 * can subscribe, and its `unsubscribe` or the transport's loss cancels and releases the response. Their actions take
 * positions in the host's order of actions, but none is kept in shared state or replay buffers.
 */
export class AgentHostModelResponses {
	private readonly _responses = new Map<string, ModelResponseChannel>();

	constructor(
		private readonly _transport: IProtocolTransport,
		private readonly _scheduler: AgentHostChannelScheduler,
		private readonly _channels: {
			has(channel: string): boolean;
			register(channel: string, served: IAgentHostServedChannel): IDisposable;
			remove(channel: string): void;
		},
		private readonly _createEnvelope: (channel: string, action: ModelResponseAction) => ActionEnvelope,
		private readonly _allocateSnapshotSequence: () => number,
		private readonly _reportFailure: (channel: string, error: Error) => void,
	) { }

	/**
	 * Validates and reserves a model response. `prepare` checks the call against its agent and returns how to run it
	 * once the client subscribes; when it throws, nothing is reserved.
	 */
	create(params: CreateModelResponseParams, prepare: () => IAgentModelResponseRun): CreateModelResponseResult {
		if (!isObject(params) || typeof params.channel !== 'string' || params.channel.length > 256 || !MODEL_RESPONSE_CHANNEL.test(params.channel)) {
			throw invalid(`channel must be an ${AHP_MODEL_RESPONSE_SCHEME}: URI`);
		}
		const channel = params.channel;
		if (this._responses.has(channel) || this._channels.has(channel)) {
			throw new ProtocolError(AhpErrorCodes.AlreadyExists, `Channel already exists: ${channel}`);
		}
		if (this._responses.size >= MAX_RETAINED_MODEL_RESPONSES_PER_CONNECTION) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, 'Too many model responses on this connection: unsubscribe from finished ones');
		}
		const running = Iterable.reduce(this._responses.values(), (count, response) => response.isRunning ? count + 1 : count, 0);
		const run = running >= MAX_RUNNING_MODEL_RESPONSES_PER_CONNECTION
			? new AgentModelResponseError('Too many running model responses on this connection', 'rateLimited')
			: prepare();
		const response: ModelResponseChannel = new ModelResponseChannel(channel, run, this._transport, this._scheduler, this._createEnvelope, this._allocateSnapshotSequence,
			() => this._channels.remove(channel),
			error => this._reportFailure(channel, error),
			() => {
				registration.dispose();
				if (this._responses.get(channel) === response) {
					this._responses.delete(channel);
				}
			});
		this._responses.set(channel, response);
		const registration = this._channels.register(channel, response);
		return {};
	}

	/** Subscribes the creating transport. Any other transport has no such response, and gets `NotFound`. */
	subscribe(params: SubscribeParams): SubscribeResult {
		const response = this._responses.get(params.channel);
		if (!response) {
			throw new ProtocolError(AhpErrorCodes.NotFound, `Model response not found on this connection: ${params.channel}`);
		}
		if (params.flowControl) {
			let flowControl: ChannelFlowControl | undefined;
			try {
				flowControl = negotiateChannelFlowControl(params.channel, params.flowControl.receive, agentHostStateReceiveLimits);
			} catch {
				throw invalid('Invalid model response receive limits');
			}
			if (flowControl) {
				return { flowControl };
			}
		}
		return { snapshot: response.snapshot() };
	}
}
