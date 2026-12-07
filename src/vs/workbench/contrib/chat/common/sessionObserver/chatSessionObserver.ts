/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { createDecorator, IInstantiationService, ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';

export interface IActiveChatSession {
	readonly resource: URI;
	readonly windowFocused: boolean;
	readonly inputFocused: boolean;
}

/** Builds without Next Action Prediction's session observer (mobile, component fixtures) have none of its services. */
export function optionalService<T>(instantiationService: IInstantiationService, id: ServiceIdentifier<T>): T | undefined {
	try {
		return instantiationService.invokeFunction(accessor => accessor.get(id));
	} catch {
		return undefined;
	}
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

export type ChatInputSuggestionState = 'shown' | 'accepted' | 'rejected';

export interface IChatInputSuggestionEvent {
	readonly id: string;
	readonly session: URI;
	readonly state: ChatInputSuggestionState;
}

export interface IChatRequestSubmission {
	readonly session: URI;
	readonly requestId?: string;
	readonly text: string;
	readonly kind: 'send' | 'steer' | 'queue' | 'answer' | 'planDecision';
	readonly fromSuggestion?: { readonly id: string };
	readonly fromDraft?: { readonly id: string };
}

export interface IChatInputAnswerSurface extends IDisposable {
	readonly answer: IChatInputSuggestion['answer'];
	readonly onDidChangeAnswer: Event<void>;
	reportInteraction(state: 'shown' | 'accepted'): void;
	/** With each question's own answer, in order, when there are several. */
	submit(selected: readonly string[], text: string, questions?: readonly { readonly selected: readonly string[]; readonly words: string }[]): void;
}

export const IChatInputSuggestionService = createDecorator<IChatInputSuggestionService>('chatInputSuggestionService');

export interface IChatInputSuggestionService {
	readonly _serviceBrand: undefined;
	setSuggestion(session: URI, suggestion: IChatInputSuggestion | undefined): void;
	getSuggestion(session: URI): IChatInputSuggestion | undefined;
	/** The id of the composer reply the user took with Tab and still holds. */
	getTakenSuggestion(session: URI): string | undefined;
	readonly onDidChangeSuggestions: Event<URI>;
	readonly onDidChangeSuggestionState: Event<IChatInputSuggestionEvent>;
	readonly onDidSubmitRequest: Event<IChatRequestSubmission>;
	claimAnswerSurface(session: URI, kind: 'answer' | 'planDecision', requestId: string | undefined): IChatInputAnswerSurface;
}

export interface IChatSessionAttention {
	readonly icon: ThemeIcon;
	readonly tooltip: string;
}

class ChatSessionAttentionRegistry {
	private readonly bySession = new ResourceMap<IChatSessionAttention>();
	private readonly _onDidChange = new Emitter<URI>();
	readonly onDidChange = this._onDidChange.event;

	set(session: URI, attention: IChatSessionAttention | undefined): void {
		if (attention) {
			this.bySession.set(session, attention);
		} else if (!this.bySession.delete(session)) {
			return;
		}
		this._onDidChange.fire(session);
	}

	get(...resources: (URI | undefined)[]): IChatSessionAttention | undefined {
		for (const resource of resources) {
			const attention = resource && this.bySession.get(resource);
			if (attention) {
				return attention;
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
	notify(session: URI, notification: IChatSessionNotification): Promise<void>;
	registerSessionOpener(opener: (session: URI) => Promise<void>): IDisposable;
	clear(): void;
}

export interface IChatDraftRequest {
	readonly id: string;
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
	readonly onDidChangeDraftState: Event<{ readonly draft: IChatDraftRequest; readonly state: 'shown' | 'editing' }>;
	readonly onDidResolveDraft: Event<IChatDraftResolution>;
	reportDraftShown(id: string): void;
	takeForEditing(id: string, inputUri: URI): IChatDraftRequest | undefined;
	releaseInput(inputUri: URI): void;
	editingDraft(session: URI, inputUri?: URI): IChatDraftRequest | undefined;
}

export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

export const NextActionPredictionWorkIqSettingId = 'chat.nextActionPrediction.workiq.enabled';
