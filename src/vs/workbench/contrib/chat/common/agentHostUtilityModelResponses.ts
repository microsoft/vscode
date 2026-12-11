/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import type { IAgentModelResponseParams } from '../../../../platform/agentHost/common/agentService.js';
import { hasModelResponsesCapability, readAgentUtilityModel } from '../../../../platform/agentHost/common/meta/agentModelResponsesMeta.js';
import { ModelRequesterKind } from '../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, ResponsePartKind, type ModelMessage, type ModelResponseState, type ModelSelection, type RootState } from '../../../../platform/agentHost/common/state/sessionState.js';
import { ChatMessageRole, type IChatMessage } from './languageModels.js';

/** A model of the connected agent host that serves utility requests as model responses. */
export interface IAgentHostUtilityModel {
	/** The agent that lists the model. */
	readonly provider: string;
	readonly id: string;
	readonly config?: ModelSelection['config'];
}

/** A model response failed on the agent host, with its `ErrorInfo.errorType`, such as `rateLimited`. */
export class AgentHostModelResponseError extends Error {
	constructor(message: string, readonly errorType: string) {
		super(message);
		this.name = 'AgentHostModelResponseError';
	}
}

/**
 * The model an agent of a host with `rootState` recommends for utility requests via
 * `AgentInfo._meta['x-utilityModel']`, when it exists in `agent.models`, advertises
 * `_meta['x-modelResponses']`, and policy allows it.
 */
export function findAgentHostUtilityModel(rootState: RootState | undefined): IAgentHostUtilityModel | undefined {
	for (const agent of rootState?.agents ?? []) {
		const selection = readAgentUtilityModel(agent);
		if (!selection) {
			continue;
		}
		const model = agent.models.find(candidate => candidate.id === selection.id && hasModelResponsesCapability(candidate) && candidate.policyState !== 'disabled');
		if (model) {
			return { provider: agent.provider, id: model.id, ...(selection.config ? { config: selection.config } : {}) };
		}
	}
	return undefined;
}

/**
 * A utility request's messages as model response messages, or `undefined` when a message has anything but text, a
 * system message follows another message, or the conversation doesn't end with a user message.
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
	return result.at(-1)?.role === ModelMessageRole.User ? result : undefined;
}

/**
 * A utility request as a model response on `model`, attributed to its feature, or `undefined` when its messages can't
 * be one (see {@link toUtilityModelMessages}).
 */
export function toUtilityModelResponseParams(purpose: string, model: IAgentHostUtilityModel, messages: readonly IChatMessage[]): IAgentModelResponseParams | undefined {
	const modelMessages = toUtilityModelMessages(messages);
	if (!modelMessages) {
		return undefined;
	}
	return {
		provider: model.provider,
		model: { id: model.id, ...(model.config ? { config: model.config } : {}) },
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
