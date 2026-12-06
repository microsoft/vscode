/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';

export type ActiveChatSessionHost = 'chatView' | 'chatEditor' | 'quickChat' | 'agentsWindow';

export interface IActiveChatSession {
	readonly resource: URI;
	readonly host: ActiveChatSessionHost;
	readonly windowKind: 'editor' | 'agents';
	readonly windowFocused: boolean;
	readonly inputFocused: boolean;
}

export const IChatSessionObserverService = createDecorator<IChatSessionObserverService>('chatSessionObserverService');

export interface IChatSessionObserverService {
	readonly _serviceBrand: undefined;

	readonly activeSessions: readonly IActiveChatSession[];
	readonly onDidChangeActiveSessions: Event<readonly IActiveChatSession[]>;
}

export interface IChatInputSuggestionQuestionAnswer {
	readonly selectedOptions?: readonly string[];
	readonly freeform?: string;
}

export interface IChatInputSuggestion {
	readonly id: string;
	readonly text?: string;
	readonly answer?: {
		readonly questionId?: string;
		readonly reviewId?: string;
		readonly selectedOptions?: readonly string[];
		readonly freeform?: string;
		/** One per question of the carousel, in its order. Takes the place of `selectedOptions` and `freeform`. */
		readonly questions?: readonly IChatInputSuggestionQuestionAnswer[];
	};
}

/**
 * The part of a suggested answer for the question at `index` of a carousel of `count` questions. Without
 * per-question answers, the picks go to whichever question has an option of that label, and the words only
 * to a carousel of one question, since they can't be told apart.
 */
export function suggestedAnswerForQuestion(answer: IChatInputSuggestion['answer'], index: number, count: number): IChatInputSuggestionQuestionAnswer | undefined {
	if (!answer) {
		return undefined;
	}
	if (answer.questions) {
		return answer.questions[index];
	}
	return { selectedOptions: answer.selectedOptions, ...(count <= 1 ? { freeform: answer.freeform } : {}) };
}

export type ChatInputSuggestionState = 'shown' | 'hidden' | 'accepted' | 'partiallyAccepted' | 'rejected' | 'superseded' | 'invalidated';

export interface IChatInputSuggestionEvent {
	readonly id: string;
	readonly session: URI;
	readonly owner: string;
	readonly state: ChatInputSuggestionState;
	/** For a take: how many of the suggestion's first characters the input holds from it, a prefix typed before included. */
	readonly acceptedChars?: number;
	readonly selectedOptions?: readonly string[];
	readonly questionIndex?: number;
	readonly host: ActiveChatSessionHost;
	readonly reason?: string;
}

export interface IChatRequestSubmission {
	readonly session: URI;
	readonly requestId: string;
	readonly text: string;
	readonly kind: 'send' | 'steer' | 'queue' | 'answer' | 'planDecision';
	readonly host: ActiveChatSessionHost;
	readonly fromSuggestion?: { readonly id: string; readonly owner: string; readonly acceptedChars: number };
	readonly fromDraft?: { readonly id: string; readonly owner: string };
}

export interface IChatInputAnswerSurface extends IDisposable {
	readonly answer: IChatInputSuggestion['answer'];
	readonly onDidChangeAnswer: Event<void>;
	reportInteraction(state: 'shown' | 'accepted', acceptedChars?: number, questionIndex?: number): void;
	submit(selected: readonly string[], text: string): void;
}

export const IChatInputSuggestionService = createDecorator<IChatInputSuggestionService>('chatInputSuggestionService');

export interface IChatInputSuggestionService {
	readonly _serviceBrand: undefined;
	setSuggestion(owner: string, session: URI, suggestion: IChatInputSuggestion | undefined): void;
	getSuggestion(session: URI): (IChatInputSuggestion & { readonly owner: string }) | undefined;
	readonly onDidChangeSuggestions: Event<URI>;
	readonly onDidChangeSuggestionState: Event<IChatInputSuggestionEvent>;
	readonly onDidSubmitRequest: Event<IChatRequestSubmission>;
	reportState(session: URI, id: string, state: ChatInputSuggestionState, host: ActiveChatSessionHost, details?: { acceptedChars?: number; reason?: string }): void;
	claimAnswerSurface(session: URI, kind: 'answer' | 'planDecision', requestId: string | undefined): IChatInputAnswerSurface;
}

export interface IChatSessionAttention {
	readonly icon: ThemeIcon;
	readonly tooltip: string;
}

class ChatSessionAttentionRegistry {
	private readonly bySession = new ResourceMap<Map<string, IChatSessionAttention>>();
	private readonly _onDidChange = new Emitter<URI>();
	readonly onDidChange = this._onDidChange.event;

	set(owner: string, session: URI, attention: IChatSessionAttention | undefined): void {
		let owners = this.bySession.get(session);
		if (!attention) {
			if (!owners?.delete(owner)) {
				return;
			}
			if (!owners.size) {
				this.bySession.delete(session);
			}
		} else {
			if (!owners) {
				owners = new Map();
				this.bySession.set(session, owners);
			}
			owners.set(owner, attention);
		}
		this._onDidChange.fire(session);
	}

	get(...resources: (URI | undefined)[]): IChatSessionAttention | undefined {
		for (const resource of resources) {
			const owners = resource && this.bySession.get(resource);
			if (owners?.size) {
				return [...owners.values()].at(-1);
			}
		}
		return undefined;
	}

}

export const chatSessionAttentionRegistry = new ChatSessionAttentionRegistry();

export interface IChatSessionNotification {
	readonly body: string;
}

export const IChatSessionAttentionService = createDecorator<IChatSessionAttentionService>('chatSessionAttentionService');
export interface IChatSessionAttentionService {
	readonly _serviceBrand: undefined;
	notify(owner: string, session: URI, notification: IChatSessionNotification): Promise<void>;
	registerSessionOpener(opener: (session: URI) => Promise<void>): IDisposable;
	clearOwner(owner: string): void;
}

export interface IChatDraftRequest {
	readonly id: string;
	readonly owner: string;
	readonly session: URI;
	readonly text: string;
	readonly label: string;
	readonly warning?: string;
	readonly requestMetadata?: Record<string, unknown>;
	readonly createdAt: number;
}

export type ChatDraftOutcome = 'steered' | 'queued' | 'sent' | 'discarded' | 'expired';

export interface IChatDraftResolution {
	readonly draft: IChatDraftRequest;
	readonly outcome: ChatDraftOutcome;
	readonly reason?: string;
}

export const IChatDraftRequestService = createDecorator<IChatDraftRequestService>('chatDraftRequestService');

export interface IChatDraftRequestService {
	readonly _serviceBrand: undefined;
	setDraft(draft: IChatDraftRequest): void;
	resolveDraft(id: string, outcome: ChatDraftOutcome, details?: { reason?: string }): void;
	getDrafts(session: URI): readonly IChatDraftRequest[];
	getDraft(id: string): IChatDraftRequest | undefined;
	/** Claims this exact draft for one dispatch attempt without removing it before acceptance. */
	beginDispatch(draft: IChatDraftRequest): IDisposable | undefined;
	dispatchingDraft(id: string): IChatDraftRequest | undefined;
	readonly onDidChangeDrafts: Event<URI>;
	readonly onDidChangeDraftState: Event<{ readonly draft: IChatDraftRequest; readonly state: 'shown' | 'hidden' | 'editing'; readonly host: ActiveChatSessionHost }>;
	readonly onDidResolveDraft: Event<IChatDraftResolution>;
	reportDraftState(id: string, state: 'shown' | 'hidden', host: ActiveChatSessionHost): void;
	takeForEditing(id: string, host: ActiveChatSessionHost, inputUri: URI): IChatDraftRequest | undefined;
	releaseInput(inputUri: URI): void;
	editingDraft(session: URI, inputUri?: URI): IChatDraftRequest | undefined;
}

export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

export const NextActionPredictionWorkIqSettingId = 'chat.nextActionPrediction.workiq.enabled';
