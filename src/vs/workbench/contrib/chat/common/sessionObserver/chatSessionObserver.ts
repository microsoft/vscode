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

export type ActiveChatSessionHost = 'chatView' | 'chatEditor' | 'quickChat' | 'agentsWindow' | 'inbox';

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

// ---- N2: input suggestions -------------------------------------------------------------------

/** A suggested answer to one question of a carousel: the options to pick and any words of the user's own. */
export interface IChatInputSuggestionQuestionAnswer {
	readonly selectedOptions?: readonly string[];
	readonly freeform?: string;
}

export interface IChatInputSuggestion {
	readonly id: string;
	readonly validForTurn?: string;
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
	/** For an answer: the options the user picked when it was accepted. */
	readonly selectedOptions?: readonly string[];
	/** For an answer: the index of the carousel's question (page) acted on, when one was. */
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

/** A pending request's view of the session's suggestion. A disposed surface can no longer act on it. */
export interface IChatInputAnswerSurface extends IDisposable {
	readonly answer: IChatInputSuggestion['answer'];
	readonly onDidChangeAnswer: Event<void>;
	reportInteraction(state: 'shown' | 'accepted', acceptedChars?: number, questionIndex?: number): void;
	submit(selected: readonly string[], text: string): void;
}

export const IChatInputSuggestionService = createDecorator<IChatInputSuggestionService>('chatInputSuggestionService');

export interface IChatInputSuggestionService {
	readonly _serviceBrand: undefined;
	/** One suggestion per session; the latest owner to set one wins. Ghost text shows only over input it continues. */
	setSuggestion(owner: string, session: URI, suggestion: IChatInputSuggestion | undefined): void;
	getSuggestion(session: URI): (IChatInputSuggestion & { readonly owner: string }) | undefined;
	readonly onDidChangeSuggestions: Event<URI>;
	readonly onDidChangeSuggestionState: Event<IChatInputSuggestionEvent>;
	readonly onDidSubmitRequest: Event<IChatRequestSubmission>;
	reportState(session: URI, id: string, state: ChatInputSuggestionState, host: ActiveChatSessionHost, details?: { acceptedChars?: number; reason?: string }): void;
	/** Binds an answer surface to its input request (not a turn, tool invocation, or individual question). */
	claimAnswerSurface(session: URI, kind: 'answer' | 'planDecision', requestId: string | undefined): IChatInputAnswerSurface;
}

// ---- N6: calling the user to a session -------------------------------------------------------

/** A mark on a session's row in the sessions lists, e.g. for a draft waiting to be reviewed. */
export interface IChatSessionAttention {
	readonly icon: ThemeIcon;
	readonly tooltip: string;
}

/**
 * The marks set on sessions, per owner. A registry rather than a
 * service so the sessions lists' renderers read it without another dependency.
 */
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

	/** The newest mark on any of the given resources (a session and its chats). */
	get(...resources: (URI | undefined)[]): IChatSessionAttention | undefined {
		for (const resource of resources) {
			const owners = resource && this.bySession.get(resource);
			if (owners?.size) {
				return [...owners.values()].at(-1);
			}
		}
		return undefined;
	}

	clearOwner(owner: string): void {
		for (const [session, owners] of [...this.bySession]) {
			if (owners.delete(owner)) {
				if (!owners.size) {
					this.bySession.delete(session);
				}
				this._onDidChange.fire(session);
			}
		}
	}
}

export const chatSessionAttentionRegistry = new ChatSessionAttentionRegistry();

export interface IChatSessionNotification {
	readonly title?: string;
	readonly body: string;
}

export interface IChatSessionNotificationResult {
	readonly shown: boolean;
	readonly reason?: 'windowFocused' | 'off';
	/** Settles once the toast is gone: whether it was clicked. */
	readonly clicked: Promise<boolean>;
}

export const IChatSessionAttentionService = createDecorator<IChatSessionAttentionService>('chatSessionAttentionService');
export interface IChatSessionAttentionService {
	readonly _serviceBrand: undefined;
	/**
	 * Calls the user to a session from outside VS Code through the path a session that needs input
	 * takes: window attention (taskbar flash, dock badge) and an OS toast that opens the session.
	 * One toast per owner and session at a time: a newer one replaces it.
	 */
	notify(owner: string, session: URI, notification: IChatSessionNotification): Promise<IChatSessionNotificationResult>;
	/** Overrides how a notification opens its session in a window with its own session UI. */
	registerSessionOpener(opener: (session: URI) => Promise<void>): IDisposable;
	/** Withdraws an owner's toasts (the owner went away). */
	clearOwner(owner: string): void;
}

// ---- N3: drafts ------------------------------------------------------------------------------

export interface IChatDraftRequest {
	readonly id: string;
	readonly owner: string;
	readonly session: URI;
	readonly text: string;
	readonly label: string;
	readonly detail?: string;
	readonly warning?: string;
	/** Provider metadata for the request made from this draft. */
	readonly requestMetadata?: Record<string, unknown>;
	readonly createdAt: number;
}

export type ChatDraftOutcome = 'steered' | 'queued' | 'sent' | 'discarded' | 'expired';

export interface IChatDraftResolution {
	readonly draft: IChatDraftRequest;
	readonly outcome: ChatDraftOutcome;
	readonly finalText?: string;
	readonly edited: boolean;
	readonly reason?: string;
	readonly requestId?: string;
}

export const IChatDraftRequestService = createDecorator<IChatDraftRequestService>('chatDraftRequestService');

export interface IChatDraftRequestService {
	readonly _serviceBrand: undefined;
	/** Adds the owner's draft for the session, replacing the owner's previous one there. */
	setDraft(draft: IChatDraftRequest): void;
	updateDraft(id: string, patch: Partial<Pick<IChatDraftRequest, 'text' | 'label' | 'detail' | 'warning'>>): void;
	resolveDraft(id: string, outcome: ChatDraftOutcome, details?: { finalText?: string; edited?: boolean; reason?: string; requestId?: string }): void;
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
	/** The draft the user moved into a session's input to edit, until it is sent or abandoned. */
	editingDraft(session: URI, inputUri?: URI): IChatDraftRequest | undefined;
}

// ---- Next Action Prediction settings ----

export const NextActionPredictionEnabledSettingId = 'chat.nextActionPrediction.enabled';
/** Whether a new steer for a session out of view raises a notification. */
export const NextActionPredictionNotificationsSettingId = 'chat.nextActionPrediction.notifications.enabled';
/** In autopilot, whether NAP answers the agent's questions for the user, and applies its steers itself. */
export const NextActionPredictionHarnessAnswerQuestionsSettingId = 'chat.nextActionPrediction.harness.answerQuestions';
export const NextActionPredictionHarnessApplySteersSettingId = 'chat.nextActionPrediction.harness.applySteers';

/** The user's consent to NAP reading their Work IQ mail, chats and meetings. */
export const NextActionPredictionWorkIqSettingId = 'chat.nextActionPrediction.workiq.enabled';
