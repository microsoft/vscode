/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import type { AgentHostNextActionPredictionInput } from '../../../common/agentHostNextActionPrediction.js';
import { createChatMementoKey, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IAppliedClientAction, type IDispatchedAction } from '../../../common/agentHostChatContributionsService.js';
import { readNextActionSuggestion } from '../../../common/meta/agentNextActionPredictionMeta.js';
import { ActionType, isChatAction } from '../../../common/state/sessionActions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, isAhpChatChannel, PendingMessageKind, type ChatInputAnswer } from '../../../common/state/sessionState.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';

/** A queued message whose take was reported, until it leaves the queue or its chat is evicted. */
const QueuedTake = createChatMementoKey<boolean, [messageId: string]>('nextActionPrediction.queuedTake', () => false);

/**
 * The words a client typed into an answer box, as 0.6.7 read an answer's text (nap-seams `agentHostTranscriptSource.ts`
 * `answersOf`): a text or number answer, or the free-form words beside its options. A pick is a selection, not text.
 */
export function answerText(answer: ChatInputAnswer | undefined): string {
	if (!answer) {
		return '';
	}
	if (answer.state === ChatInputAnswerState.Skipped) {
		return answer.freeformValues?.join('\n') ?? '';
	}
	const value = answer.value;
	switch (value.kind) {
		case ChatInputAnswerValueKind.Text:
			return value.value;
		case ChatInputAnswerValueKind.Number:
			return String(value.value);
		case ChatInputAnswerValueKind.Selected:
		case ChatInputAnswerValueKind.SelectedMany:
			return value.freeformValues?.join('\n') ?? '';
		default:
			return '';
	}
}

/**
 * Routes a client's Next Action Prediction signals that travel as AHP actions to the chat's provider (CLIENTS.md
 * section 6.7): its composer draft (`chat/draftChanged`) and answer-box drafts (`chat/inputAnswerChanged`) as unsent input,
 * keyed by the client, and the take of a message it queues.
 */
export class NextActionPredictionContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'nextActionPrediction';
	readonly order = 610;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
	) {
		super();
	}

	onDidApplyClientAction(observed: IAppliedClientAction): void {
		if (!isAhpChatChannel(observed.channel)) {
			return;
		}
		const action = observed.action;
		let input: AgentHostNextActionPredictionInput | undefined;
		switch (action.type) {
			case ActionType.ChatDraftChanged:
				input = { kind: 'composer', text: action.draft?.text ?? '' };
				break;
			case ActionType.ChatInputAnswerChanged:
				input = { kind: 'answer', requestId: action.requestId, questionId: action.questionId, text: answerText(action.answer) };
				break;
			case ActionType.ChatPendingMessageSet: {
				// The host sends a queued message once the turn ends, and the runtime withdraws what it offered for the turn
				// by then: the take is reported as the message is queued, once, and its send later doesn't report it again.
				const take = action.kind === PendingMessageKind.Queued ? readNextActionSuggestion(action.message._meta) : undefined;
				if (take) {
					const reported = this._context.memento(QueuedTake, observed.channel, action.id);
					if (!reported.get()) {
						reported.set(true, undefined);
						this._nextActionPrediction(observed)?.report(URI.parse(observed.channel), { suggestionId: take.id, action: 'taken', ...(take.acceptedChars !== undefined ? { acceptedChars: take.acceptedChars } : {}) });
					}
				}
				return;
			}
			default:
				return;
		}
		if (observed.clientId !== undefined) {
			this._nextActionPrediction(observed)?.updateInput(URI.parse(observed.channel), observed.clientId, input);
		}
	}

	onDidDispatchAction(dispatched: IDispatchedAction): void {
		if (dispatched.rejectionReason || !isAhpChatChannel(dispatched.channel) || !isChatAction(dispatched.action)) {
			return;
		}
		const action = dispatched.action;
		const left = action.type === ActionType.ChatPendingMessageRemoved && action.kind === PendingMessageKind.Queued ? action.id
			: action.type === ActionType.ChatTurnStarted ? action.queuedMessageId : undefined;
		if (left !== undefined) {
			this._context.deleteMemento(QueuedTake, dispatched.channel, left);
		}
	}

	private _nextActionPrediction(observed: IAppliedClientAction) {
		return this._providerService.getProviderForChat(observed.session, observed.channel)?.nextActionPrediction;
	}
}
