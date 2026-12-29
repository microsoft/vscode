/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, ResponsePartKind, type ChatInputAnswer, type ChatInputOption } from '../../common/state/sessionState.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolExecutionContext } from './agentServerToolHost.js';

/** A single-select question a server tool asks the user in the chat its call runs in. */
export interface IServerToolSingleSelectQuestion {
	/** Stable identifier of the question within its request. */
	readonly id: string;
	readonly title: string;
	readonly message: string;
	readonly options: readonly ChatInputOption[];
	readonly purpose?: ChatInputRequestPurpose;
}

/**
 * What the user did with a {@link IServerToolSingleSelectQuestion}: whether they accepted the request, and the option
 * they selected. `undefined` when the question went away unanswered.
 */
export type ServerToolSingleSelectAnswer = { readonly accepted: boolean; readonly selected: string | undefined } | undefined;

/**
 * Fires once the turn `turnId` that a server tool runs in can no longer use an answer: it completed, was cancelled or
 * failed, another turn started, the chat was truncated or unregistered, or its session was removed.
 */
export function onDidEndCallerTurn(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, listener: () => void): DisposableStore {
	const store = new DisposableStore();
	store.add(stateManager.onDidEmitEnvelope(({ channel, action }) => {
		if (channel !== context.chatUri) {
			return;
		}
		if (action.type === ActionType.ChatTruncated
			|| (action.type === ActionType.ChatTurnStarted && action.turnId !== turnId)
			|| ((action.type === ActionType.ChatTurnComplete || action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatError) && action.turnId === turnId)) {
			listener();
		}
	}));
	store.add(stateManager.onDidUnregisterChat(({ chat }) => {
		if (chat === context.chatUri) {
			listener();
		}
	}));
	store.add(stateManager.onDidRemoveSession(session => {
		if (session === context.sessionUri) {
			listener();
		}
	}));
	return store;
}

/**
 * Asks the user `question` in the chat of the server tool call and waits for their answer. The question is withdrawn,
 * unanswered, when `cancel` fires; it goes away unanswered when the caller's turn ends first.
 */
export function askServerToolSingleSelect(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, question: IServerToolSingleSelectQuestion, cancel: Event<void> = Event.None): Promise<ServerToolSingleSelectAnswer> {
	// A turn that already ended would never answer, nor end again.
	if (stateManager.getActiveTurnId(context.chatUri) !== turnId) {
		return Promise.resolve(undefined);
	}
	const requestId = generateUuid();
	return new Promise(resolve => {
		const store = new DisposableStore();
		const finish = (answer: ServerToolSingleSelectAnswer) => {
			store.dispose();
			resolve(answer);
		};
		store.add(onDidEndCallerTurn(stateManager, context, turnId, () => finish(undefined)));
		store.add(cancel(() => {
			finish(undefined);
			stateManager.dispatchServerAction(context.chatUri, { type: ActionType.ChatInputCompleted, requestId, response: ChatInputResponseKind.Cancel });
		}));
		store.add(stateManager.onDidEmitEnvelope(({ channel, action }) => {
			if (channel === context.chatUri && action.type === ActionType.ChatInputCompleted && action.requestId === requestId) {
				const accepted = action.response === ChatInputResponseKind.Accept;
				finish({ accepted, selected: accepted ? readSelected(action.answers?.[question.id] ?? readStoredAnswer(stateManager, context, requestId, question.id)) : undefined });
			}
		}));
		stateManager.dispatchServerAction(context.chatUri, {
			type: ActionType.ChatInputRequested,
			request: withChatInputRequestPurpose({
				id: requestId,
				questions: [{
					kind: ChatInputQuestionKind.SingleSelect,
					id: question.id,
					title: question.title,
					message: question.message,
					required: true,
					allowFreeformInput: false,
					options: [...question.options],
				}],
			}, question.purpose ?? ChatInputRequestPurpose.Elicitation),
		});
	});
}

/** The answer recorded on the request in the active turn, for a completion that doesn't repeat it. */
function readStoredAnswer(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, requestId: string, questionId: string): ChatInputAnswer | undefined {
	const part = stateManager.getChatState(context.chatUri)?.activeTurn?.responseParts.find(part => part.kind === ResponsePartKind.InputRequest && part.request.id === requestId);
	return part?.kind === ResponsePartKind.InputRequest ? part.request.answers?.[questionId] : undefined;
}

function readSelected(answer: ChatInputAnswer | undefined): string | undefined {
	return answer?.state === ChatInputAnswerState.Submitted && answer.value.kind === ChatInputAnswerValueKind.Selected ? answer.value.value : undefined;
}
