/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, JsonValue, SessionEvent, Tool } from '@microsoft/copilot-sdk';
import { DeferredPromise } from '../../../../base/common/async.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { isObject } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AgentModelResponseError, AgentModelResponseInvalidError, type AgentModelResponseOutputAction, type IAgentModelResponseRequest } from '../../common/agent.js';
import { ActionType } from '../../common/state/protocol/common/actions.js';
import { ResponsePartKind, ToolResultContentType } from '../../common/state/protocol/channels-chat/state.js';
import { ModelToolMode } from '../../common/state/protocol/channels-model-response/commands.js';
import { ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, ModelStopReason, type ModelMessage, type ModelResponseCompletedLifecycleState, type ModelToolResultContent } from '../../common/state/protocol/channels-model-response/state.js';
import type { ToolDefinition } from '../../common/state/protocol/channels-session/state.js';
import type { UsageInfo } from '../../common/state/protocol/common/state.js';
import { CopilotReasoningEffortConfigKey, ThinkingLevelConfigKey } from './copilotSessionLauncher.js';

type HistoryImportEvent = Parameters<CopilotSession['rpc']['history']['importConversation']>[0]['events'][number];
type UsageEventData = Extract<SessionEvent, { readonly type: 'assistant.usage' }>['data'];
type ErrorEventData = Extract<SessionEvent, { readonly type: 'session.error' }>['data'];

/** Content types of embedded tool results the runtime gets as text. */
function isTextContentType(contentType: string): boolean {
	const type = contentType.toLowerCase().split(';')[0].trim();
	return type.startsWith('text/') || type === 'application/json' || type.endsWith('+json') || type === 'application/xml' || type.endsWith('+xml');
}

function toToolResultText(content: readonly ModelToolResultContent[]): string {
	return content.map(item => {
		if (item.type === ToolResultContentType.Text) {
			return item.text;
		}
		// An imported tool result is text only, so only text resources can be passed on.
		if (!isTextContentType(item.contentType)) {
			throw new AgentModelResponseInvalidError(`The Copilot agent can't pass a ${item.contentType} tool result to the model`);
		}
		return decodeBase64(item.data).toString();
	}).join('\n\n');
}

/** A model response's conversation as the Copilot runtime imports it. */
export interface ICopilotModelResponseConversation {
	/** The system messages, joined in order: the session's replaced system prompt. */
	readonly system: string;
	/** Every other message, as the records a runtime conversation keeps. */
	readonly events: HistoryImportEvent[];
}

/**
 * Translates a model response's messages, which the host has validated, into the records the runtime imports.
 *
 * The runtime keeps one text per message, so a message's text parts are joined. Imported assistant messages can't
 * carry reasoning or provider state, so reasoning parts and continuations are left out, and the call runs on portable
 * history. Imported tool results are text only.
 *
 * @throws {@link AgentModelResponseInvalidError} when the runtime can't take the conversation.
 */
export function toCopilotModelResponseConversation(messages: readonly ModelMessage[]): ICopilotModelResponseConversation {
	const system: string[] = [];
	const events: HistoryImportEvent[] = [];
	let hasUserMessage = false;
	for (const message of messages) {
		switch (message.role) {
			case ModelMessageRole.System:
				system.push(message.parts.map(part => part.text).join('\n\n'));
				break;
			case ModelMessageRole.User: {
				const texts: string[] = [];
				const attachments: { type: 'blob'; mimeType: string; displayName: string; data: string }[] = [];
				for (const part of message.parts) {
					if (part.kind === ModelInputPartKind.ToolResult) {
						const text = toToolResultText(part.content);
						events.push({
							type: 'tool.execution_complete',
							data: part.isError
								? { toolCallId: part.toolCallId, success: false, error: { message: text } }
								: { toolCallId: part.toolCallId, success: true, result: { content: text } },
						});
					} else if (part.kind === ModelInputPartKind.Text) {
						texts.push(part.text);
					} else {
						attachments.push({ type: 'blob', mimeType: part.contentType, displayName: `attachment-${attachments.length + 1}`, data: part.data });
					}
				}
				if (texts.length || attachments.length) {
					hasUserMessage = true;
					events.push({ type: 'user.message', data: { content: texts.join('\n\n'), ...(attachments.length ? { attachments } : {}) } });
				}
				break;
			}
			case ModelMessageRole.Assistant: {
				let content = '';
				const toolRequests: { name: string; toolCallId: string; arguments: JsonValue }[] = [];
				for (const part of message.parts) {
					if (part.kind === ResponsePartKind.Markdown) {
						content += part.content;
					} else if (part.kind === ResponsePartKind.ToolCall) {
						// Tool call input arrives as JSON, so it is a JSON value.
						toolRequests.push({ name: part.toolCall.toolName, toolCallId: part.toolCall.toolCallId, arguments: part.toolCall.input as JsonValue });
					}
				}
				events.push({ type: 'assistant.message', data: { messageId: generateUuid(), content, ...(toolRequests.length ? { toolRequests } : {}) } });
				for (const request of toolRequests) {
					events.push({ type: 'tool.execution_start', data: { toolCallId: request.toolCallId, toolName: request.name, arguments: request.arguments } });
				}
				break;
			}
		}
	}
	// The runtime doesn't run a turn on a conversation without a user message (github/copilot-agent-runtime#36669).
	if (!hasUserMessage) {
		throw new AgentModelResponseInvalidError('The Copilot agent needs a user message with text or data to run a model response');
	}
	return { system: system.join('\n\n'), events };
}

/**
 * Checks what the Copilot runtime can't do with a model response, before the host reserves its channel.
 *
 * @throws {@link AgentModelResponseInvalidError} for `toolMode: required`, as the runtime has no per-request tool
 * choice to make the model call a tool, and for a conversation the runtime can't import.
 */
export function validateCopilotModelResponse(request: IAgentModelResponseRequest): void {
	if (request.toolMode === ModelToolMode.Required) {
		throw new AgentModelResponseInvalidError('The Copilot agent can\'t make the model call a tool, so it rejects toolMode required');
	}
	// The runtime has no output cap for Copilot models, and the host may only lower the client's.
	if (request.maxOutputTokens !== undefined) {
		throw new AgentModelResponseInvalidError('The Copilot agent can\'t cap a model\'s output, so it rejects maxOutputTokens');
	}
	const unsupported = Object.keys(request.model.config ?? {}).find(key => key !== ThinkingLevelConfigKey && key !== CopilotReasoningEffortConfigKey);
	if (unsupported !== undefined) {
		throw new AgentModelResponseInvalidError(`The Copilot agent can't apply model.config.${unsupported} to a model response`);
	}
	toCopilotModelResponseConversation(request.messages);
}

/** The tools a model response offers the model: none with `toolMode: none`, as the runtime has no tool choice. */
export function getOfferedModelResponseTools(tools: readonly ToolDefinition[] | undefined, toolMode: ModelToolMode | undefined): readonly ToolDefinition[] {
	return toolMode === ModelToolMode.None ? [] : tools ?? [];
}

/**
 * The request's tools as declarations only: without handlers, so the runtime returns their calls as external tool
 * requests and runs nothing. Never deferred behind tool search, which would add a tool of the runtime's own, and
 * allowed to share a built-in tool's name, which the session doesn't load.
 */
export function toModelResponseToolDefinitions(tools: readonly ToolDefinition[]): Tool[] {
	return tools.map(tool => ({
		name: tool.name,
		...(tool.title !== undefined ? { title: tool.title } : {}),
		...(tool.description !== undefined ? { description: tool.description } : {}),
		parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
		defer: 'never',
		overridesBuiltInTool: true,
		skipPermission: true,
	}));
}

function toStopReason(finishReason: string | undefined): ModelStopReason {
	switch (finishReason) {
		case 'length':
		case 'max_tokens':
			return ModelStopReason.MaxOutputTokens;
		case 'content_filter':
			return ModelStopReason.ContentFiltered;
		default:
			return ModelStopReason.EndTurn;
	}
}

function toErrorType(error: ErrorEventData): string {
	if (error.errorType === 'rate_limit' || error.statusCode === 429) {
		return 'rateLimited';
	}
	if (error.errorType === 'quota' || error.statusCode === 402) {
		return 'quotaExceeded';
	}
	return error.errorType || 'error';
}

/**
 * Turns the main agent's events of a model response's session into the channel's streaming actions, and decides how
 * the response ends. Only the run's own turn counts: records the conversation imported before it are ignored.
 */
export class CopilotModelResponseStream {
	private _armed = false;
	private _live = false;
	private readonly _markdown = new Set<string>();
	private readonly _reasoning = new Map<string, number>();
	private readonly _toolCalls: { readonly toolCallId: string; readonly toolName: string }[] = [];
	private _invalidToolCall: string | undefined;
	private _usage: UsageEventData | undefined;
	private _error: ErrorEventData | undefined;
	private readonly _toolCallsRequested = new DeferredPromise<void>();

	/** Settles once the model has asked for tool calls, when the run must stop before the runtime runs them. */
	readonly toolCallsRequested = this._toolCallsRequested.p;

	constructor(
		private readonly _tools: ReadonlySet<string>,
		private readonly _onAction: (action: AgentModelResponseOutputAction) => void,
		private readonly _now: () => number = Date.now,
	) { }

	get hasToolCalls(): boolean {
		return this._toolCalls.length > 0 || this._invalidToolCall !== undefined;
	}

	/** Call once the conversation is imported: output starts with the next model turn. */
	arm(): void {
		this._armed = true;
	}

	handle(event: SessionEvent): void {
		if (event.type === 'assistant.turn_start') {
			this._live ||= this._armed;
			return;
		}
		if (!this._live) {
			return;
		}
		switch (event.type) {
			case 'assistant.reasoning_delta':
				this._startReasoning(event.data.reasoningId);
				this._onAction({ type: ActionType.ModelResponseReasoning, partId: event.data.reasoningId, content: event.data.deltaContent });
				break;
			case 'assistant.reasoning': {
				const startedAt = this._reasoning.get(event.data.reasoningId);
				if (startedAt === undefined) {
					this._reasoning.set(event.data.reasoningId, this._now());
					this._onAction({ type: ActionType.ModelResponsePart, part: { kind: ResponsePartKind.Reasoning, id: event.data.reasoningId, content: event.data.content } });
				} else {
					this._onAction({ type: ActionType.ModelResponseReasoning, partId: event.data.reasoningId, content: '', duration: Math.max(0, this._now() - startedAt) });
				}
				break;
			}
			case 'assistant.message_delta':
				this._startMarkdown(event.data.messageId);
				this._onAction({ type: ActionType.ModelResponseDelta, partId: event.data.messageId, content: event.data.deltaContent });
				break;
			case 'assistant.message':
				if (!this._markdown.has(event.data.messageId) && event.data.content) {
					this._markdown.add(event.data.messageId);
					this._onAction({ type: ActionType.ModelResponsePart, part: { kind: ResponsePartKind.Markdown, id: event.data.messageId, content: event.data.content } });
				}
				for (const request of event.data.toolRequests ?? []) {
					this._addToolCall(request.toolCallId, request.name, request.arguments);
				}
				if (this._invalidToolCall !== undefined) {
					// The runtime would answer the call itself and ask the model again: stop it now.
					this._toolCallsRequested.complete();
				}
				break;
			case 'external_tool.requested':
				this._toolCallsRequested.complete();
				break;
			case 'assistant.usage':
				this._usage = event.data;
				break;
			case 'session.error':
				this._error = event.data;
				break;
		}
	}

	/**
	 * How the response ended, once its run is over.
	 *
	 * @throws {@link AgentModelResponseError} when the model failed or called a tool it wasn't offered.
	 */
	complete(): ModelResponseCompletedLifecycleState {
		if (this._invalidToolCall !== undefined) {
			throw new AgentModelResponseError(this._invalidToolCall, 'invalidToolCall');
		}
		const usage: UsageInfo | undefined = this._usage ? {
			inputTokens: this._usage.inputTokens,
			outputTokens: this._usage.outputTokens,
			...(this._usage.cacheReadTokens !== undefined ? { cacheReadTokens: this._usage.cacheReadTokens } : {}),
			model: this._usage.responseModel ?? this._usage.model,
		} : undefined;
		if (this._toolCalls.length) {
			return { status: ModelResponseLifecycleStatus.Completed, reason: ModelStopReason.ToolCalls, ...(usage ? { usage } : {}) };
		}
		if (this._error) {
			throw new AgentModelResponseError(this._error.message, toErrorType(this._error));
		}
		return { status: ModelResponseLifecycleStatus.Completed, reason: toStopReason(this._usage?.finishReason), ...(usage ? { usage } : {}) };
	}

	private _startReasoning(id: string): void {
		if (!this._reasoning.has(id)) {
			const now = this._now();
			this._reasoning.set(id, now);
			this._onAction({ type: ActionType.ModelResponsePart, part: { kind: ResponsePartKind.Reasoning, id, content: '', startedAt: new Date(now).toISOString() } });
		}
	}

	private _startMarkdown(id: string): void {
		if (!this._markdown.has(id)) {
			this._markdown.add(id);
			this._onAction({ type: ActionType.ModelResponsePart, part: { kind: ResponsePartKind.Markdown, id, content: '' } });
		}
	}

	private _addToolCall(toolCallId: string, toolName: string, input: unknown): void {
		if (!this._tools.has(toolName)) {
			this._invalidToolCall ??= `The model called ${toolName}, which isn't one of the offered tools`;
			return;
		}
		const args = input === undefined ? {} : input;
		if (!isObject(args)) {
			this._invalidToolCall ??= `The model called ${toolName} with arguments that aren't a JSON object`;
			return;
		}
		this._toolCalls.push({ toolCallId, toolName });
		this._onAction({ type: ActionType.ModelResponsePart, part: { kind: ResponsePartKind.ToolCall, toolCall: { toolCallId, toolName, input: args as Record<string, unknown> } } });
	}
}
