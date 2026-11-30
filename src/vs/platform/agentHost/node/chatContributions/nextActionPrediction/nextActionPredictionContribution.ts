/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import type { AgentHostNextActionPredictionInput } from '../../../common/agentHostNextActionPrediction.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IAppliedClientAction } from '../../../common/agentHostChatContributionsService.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, isAhpChatChannel, type ChatInputAnswer } from '../../../common/state/sessionState.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';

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
 * keyed by the client, and its archive or unarchive of the chat (`chat/isArchivedChanged`) as a session fact.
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
			case ActionType.ChatIsArchivedChanged:
				this._nextActionPrediction(observed)?.reportArchived(URI.parse(observed.channel), action.isArchived);
				return;
			default:
				return;
		}
		if (observed.clientId !== undefined) {
			this._nextActionPrediction(observed)?.updateInput(URI.parse(observed.channel), observed.clientId, input);
		}
	}

	private _nextActionPrediction(observed: IAppliedClientAction) {
		return this._providerService.getProviderForChat(observed.session, observed.channel)?.nextActionPrediction;
	}
}
