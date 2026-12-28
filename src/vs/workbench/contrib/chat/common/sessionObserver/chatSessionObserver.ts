/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import type { ITextModel } from '../../../../../editor/common/model.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';

export interface IActiveChatSession {
	readonly resource: URI;
	readonly windowFocused: boolean;
	readonly inputFocused: boolean;
}

export interface IChatInputSuggestionQuestionAnswer {
	readonly selectedOptions?: readonly string[];
	readonly freeform?: string;
}

export interface IChatInputSuggestion {
	readonly id: string;
	/** The suggestion's id where it comes from, the same in every window and after a reload. */
	readonly sourceId?: string;
	readonly text?: string;
	/** The user took it with Tab before, as in a window since reloaded: it isn't offered again over an empty input. */
	readonly taken?: boolean;
	readonly answer?: {
		readonly questionId?: string;
		readonly reviewId?: string;
		readonly selectedOptions?: readonly string[];
		readonly freeform?: string;
		/** One per question of the carousel, in its order. Takes the place of `selectedOptions` and `freeform`. */
		readonly questions?: readonly IChatInputSuggestionQuestionAnswer[];
		/** For a plan review: whether the suggestion approves the plan or asks for changes. */
		readonly decision?: 'approve' | 'reject';
		/** For a plan review: the action an approval takes in place of the review's selected one, by action id. */
		readonly approveInstead?: Readonly<Record<string, string>>;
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

/** An option of a question, which a suggested pick names by the label the user sees, or by its id or value. */
export interface IChatSuggestedOption {
	readonly label: string;
	readonly id?: string;
	readonly value?: string;
	/** Whether the agent recommends it, which comes before any suggestion. */
	readonly recommended?: boolean;
}

/**
 * The label of the option each suggested pick names: the one it is the label, else the id or value of, or else the first
 * that is it with a description. A yes-or-no question's options are true and false, which yes and no name too, in any case.
 */
export function suggestedOptionLabels(picks: readonly string[] | undefined, options: readonly IChatSuggestedOption[]): string[] {
	return (picks ?? []).flatMap(p => {
		const lower = p.toLowerCase();
		const truth = lower === 'yes' ? 'true' : lower === 'no' ? 'false' : lower;
		return (options.find(o => o.label === p) ?? options.find(o => o.id === p || o.value === p)
			?? options.find(o => (truth === 'true' || truth === 'false') && o.id === truth)
			?? options.find(o => o.label.startsWith(`${p} - `)))?.label ?? [];
	});
}

/** What a question shows of its suggested answer: beside the agent's recommendation, which comes first, only the picks it shares. */
export function shownSuggestedAnswer(answer: IChatInputSuggestionQuestionAnswer | undefined, options: readonly IChatSuggestedOption[]): IChatInputSuggestionQuestionAnswer | undefined {
	const recommended = options.filter(o => o.recommended).map(o => o.label);
	return answer && recommended.length ? { selectedOptions: suggestedOptionLabels(answer.selectedOptions, options).filter(label => recommended.includes(label)) } : answer;
}

export type ChatInputSuggestionState = 'shown' | 'accepted' | 'rejected';

export interface IChatInputSuggestionEvent {
	readonly id: string;
	readonly session: URI;
	readonly state: ChatInputSuggestionState;
}

export interface IChatRequestSubmission {
	readonly session: URI;
	/** The question or review an answer completes, or the chat request a send with a take became. */
	readonly requestId?: string;
	readonly text: string;
	readonly kind: 'send' | 'steer' | 'queue' | 'answer' | 'planDecision';
	/** The suggestion the user took for the request. */
	readonly fromSuggestion?: { readonly id: string };
}

export interface IChatInputAnswerSurface extends IDisposable {
	readonly answer: IChatInputSuggestion['answer'];
	readonly onDidChangeAnswer: Event<void>;
	reportInteraction(state: 'shown' | 'accepted'): void;
	/** With each question's own answer, in order, when there are several. */
	submit(selected: readonly string[], text: string, questions?: readonly { readonly selected: readonly string[]; readonly words: string; readonly options?: readonly IChatSuggestedOption[] }[]): void;
	/** Offers the question at `index` of the carousel's `count`, with `options`, the suggested words it shows in the answer box of `model`. */
	bindAnswerBox(model: ITextModel, index: number, count: number, options?: readonly IChatSuggestedOption[]): IDisposable;
	/** Tells that question `index`'s answer box has focus, or with `focused` false that it lost it or went away, which clears the focus only while it is still that question's. */
	focusAnswer(index: number, focused?: boolean): void;
}

export const IChatInputSuggestionService = createDecorator<IChatInputSuggestionService>('chatInputSuggestionService');

export interface IChatInputSuggestionService {
	readonly _serviceBrand: undefined;
	setSuggestion(session: URI, suggestion: IChatInputSuggestion | undefined): void;
	getSuggestion(session: URI): IChatInputSuggestion | undefined;
	/** The id of the composer reply the user took with Tab and still holds. */
	getTakenSuggestion(session: URI): string | undefined;
	/** Holds again the reply of `sourceId` a composer held when its input was saved, once the host offers that reply as taken. */
	restoreTake(session: URI, sourceId: string): void;
	/** The source id of the reply the session's composer holds, or waits for the host to offer again. */
	getTakenSource(session: URI): string | undefined;
	/** Shows the composer suggestion `id` the user asked for, also one they took and cleared: whether the input can show it. */
	showRequested(session: URI, id: string): boolean;
	readonly onDidChangeSuggestions: Event<URI>;
	readonly onDidChangeSuggestionState: Event<IChatInputSuggestionEvent>;
	readonly onDidSubmitRequest: Event<IChatRequestSubmission>;
	claimAnswerSurface(session: URI, kind: 'answer' | 'planDecision', requestId: string | undefined): IChatInputAnswerSurface;
	/** Whether a question or plan review of the session is open for an answer. */
	hasAnswerSurface(session: URI): boolean;
	/** The carousel question or plan review whose answer box has focus in the session, as its surface tells. */
	getFocusedAnswer(session: URI): { readonly requestId: string; readonly question: number } | undefined;
	readonly onDidChangeFocusedAnswer: Event<URI>;
}

export interface IChatSessionAttention {
	readonly icon: ThemeIcon;
	readonly tooltip: string;
}

export interface IChatSessionNotification {
	readonly body: string;
}

export const IChatSessionAttentionService = createDecorator<IChatSessionAttentionService>('chatSessionAttentionService');
export interface IChatSessionAttentionService {
	readonly _serviceBrand: undefined;
	/** Fires with the session whose attention mark changed. */
	readonly onDidChangeAttention: Event<URI>;
	setAttention(session: URI, attention: IChatSessionAttention | undefined): void;
	/** The mark of the first of `resources` that has one. */
	getAttention(...resources: (URI | undefined)[]): IChatSessionAttention | undefined;
	notify(session: URI, notification: IChatSessionNotification): Promise<void>;
	registerSessionOpener(opener: (session: URI) => Promise<void>): IDisposable;
	/** Opens the session the way its window shows sessions: with the registered opener, or else in the Chat view or its editor. */
	openSession(session: URI): Promise<void>;
	clear(): void;
}

export interface IChatSuggestedRequest {
	readonly id: string;
	readonly session: URI;
	readonly text: string;
	readonly label: string;
	readonly warning?: string;
	readonly requestMetadata?: Record<string, unknown>;
	readonly createdAt: number;
}

export type ChatSuggestedRequestOutcome = 'steered' | 'queued' | 'sent' | 'discarded' | 'expired';

export interface IChatSuggestedRequestResolution {
	readonly draft: IChatSuggestedRequest;
	readonly outcome: ChatSuggestedRequestOutcome;
	readonly reason?: string;
}

export const IChatSuggestedRequestService = createDecorator<IChatSuggestedRequestService>('chatSuggestedRequestService');

export interface IChatSuggestedRequestService {
	readonly _serviceBrand: undefined;
	setSuggestedRequest(draft: IChatSuggestedRequest): void;
	resolveSuggestedRequest(id: string, outcome: ChatSuggestedRequestOutcome, details?: { reason?: string }): void;
	getSuggestedRequests(session: URI): readonly IChatSuggestedRequest[];
	getSuggestedRequest(id: string): IChatSuggestedRequest | undefined;
	readonly onDidChangeSuggestedRequests: Event<URI>;
	readonly onDidChangeSuggestedRequestState: Event<{ readonly draft: IChatSuggestedRequest; readonly state: 'shown' | 'editing' }>;
	readonly onDidResolveSuggestedRequest: Event<IChatSuggestedRequestResolution>;
	reportSuggestedRequestShown(id: string): void;
	/** Takes the suggested request `id` to edit, in place of the one its session was editing. */
	takeForEditing(id: string): IChatSuggestedRequest | undefined;
	/** The suggested request the session is editing, until a send from any of its inputs or a newer take. */
	editingSuggestedRequest(session: URI): IChatSuggestedRequest | undefined;
	/** The suggested requests every session is editing. */
	editingSuggestedRequests(): readonly IChatSuggestedRequest[];
	/** Holds again the suggested request a session's input was editing when it was saved, unless the session holds a newer one. */
	restoreEditing(draft: IChatSuggestedRequest): void;
	/** Ends, without credit, what the session's inputs took, as a command does that sends the input to another chat. */
	endTakes(session: URI): void;
	readonly onDidEndTakes: Event<URI>;
}

export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Asks Next Action Prediction for a suggestion for the focused chat input now. */
export const NextActionPredictionSuggestCommandId = 'chat.nextActionPrediction.suggest';
export const NextActionPredictionSuggestOnRequestSettingId = 'chat.nextActionPrediction.suggest.onRequest';
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

export const NextActionPredictionWorkIqSettingId = 'chat.nextActionPrediction.workiq.enabled';
