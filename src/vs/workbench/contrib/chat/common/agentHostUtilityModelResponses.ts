/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import type { IAgentModelResponseParams } from '../../../../platform/agentHost/common/agentService.js';
import { ModelRequesterKind } from '../../../../platform/agentHost/common/state/protocol/channels-model-response/commands.js';
import { ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, ResponsePartKind, type ModelMessage, type ModelResponseState, type RootState, type SessionModelInfo } from '../../../../platform/agentHost/common/state/sessionState.js';
import { ChatMessageRole, type IChatMessage } from './languageModels.js';

/**
 * The agent host catalog model that VS Code's utility requests name. A prototype choice: a better way to pick one is
 * still to be designed. A host lists it only for model responses.
 */
export const AGENT_HOST_UTILITY_MODEL_ID = 'gpt-4o-mini';

/** A model response failed on the agent host, with its `ErrorInfo.errorType`, such as `rateLimited`. */
export class AgentHostModelResponseError extends Error {
	constructor(message: string, readonly errorType: string) {
		super(message);
		this.name = 'AgentHostModelResponseError';
	}
}

/** The agent and model of a host's root state that serve utility requests as model responses, if any. */
export function findAgentHostUtilityModel(rootState: RootState | undefined): { readonly provider: string; readonly model: SessionModelInfo } | undefined {
	for (const agent of rootState?.agents ?? []) {
		const model = agent.models.find(candidate => candidate.id === AGENT_HOST_UTILITY_MODEL_ID && candidate.modelResponses && candidate.policyState !== 'disabled');
		if (model) {
			return { provider: agent.provider, model };
		}
	}
	return undefined;
}

/**
 * A utility request's messages as model response messages, or `undefined` when a message has anything but text, or
 * a system message follows another message.
 */
export function toUtilityModelMessages(messages: readonly IChatMessage[]): ModelMessage[] | undefined {
	const result: ModelMessage[] = [];
	for (const message of messages) {
		const texts: string[] = [];
		for (const part of message.content) {
			if (part.type !== 'text') {
				return undefined;
			}
			texts.push(part.value);
		}
		switch (message.role) {
			case ChatMessageRole.System:
				if (result.some(previous => previous.role !== ModelMessageRole.System)) {
					return undefined;
				}
				result.push({ role: ModelMessageRole.System, parts: texts.map(text => ({ kind: ModelInputPartKind.Text, text })) });
				break;
			case ChatMessageRole.User:
				result.push({ role: ModelMessageRole.User, parts: texts.map(text => ({ kind: ModelInputPartKind.Text, text })) });
				break;
			case ChatMessageRole.Assistant:
				result.push({ role: ModelMessageRole.Assistant, parts: texts.map(text => ({ kind: ResponsePartKind.Markdown, id: generateUuid(), content: text })) });
				break;
		}
	}
	return result.some(message => message.role === ModelMessageRole.User) ? result : undefined;
}

/**
 * A utility request as a model response on a host with `rootState`, attributed to its feature, or `undefined` when no
 * agent of the host lists {@link AGENT_HOST_UTILITY_MODEL_ID} with model responses, or the request isn't text only.
 */
export function toUtilityModelResponseParams(purpose: string, rootState: RootState | undefined, messages: readonly IChatMessage[]): IAgentModelResponseParams | undefined {
	const target = findAgentHostUtilityModel(rootState);
	const modelMessages = target && toUtilityModelMessages(messages);
	if (!target || !modelMessages) {
		return undefined;
	}
	return {
		provider: target.provider,
		model: { id: target.model.id },
		messages: modelMessages,
		requester: { kind: ModelRequesterKind.Client, id: purpose },
	};
}

/**
 * The text of a finished model response: its markdown parts, in order.
 *
 * @throws {@link AgentHostModelResponseError} when the response failed.
 */
export function getModelResponseText(state: ModelResponseState): string {
	if (state.lifecycle.status === ModelResponseLifecycleStatus.Failed) {
		throw new AgentHostModelResponseError(state.lifecycle.error.message, state.lifecycle.error.errorType);
	}
	return state.parts.map(part => part.kind === ResponsePartKind.Markdown ? part.content : '').join('');
}
