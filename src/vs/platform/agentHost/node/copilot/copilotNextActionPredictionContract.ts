/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Next Action Prediction contract from github/copilot-agent-runtime#52349, until the pinned @microsoft/copilot-sdk
// includes it; then import these from the SDK instead. The types are the runtime's generated Node SDK types, as they are.

/** @experimental */
export interface NextActionPredictionOptions {
	/**
	 * Turns suggestions on where policy and the rollout allow them; defaults to false.
	 */
	enabled?: boolean;
	/**
	 * The user's consent to read their Work IQ mail, chats and meetings; defaults to false.
	 */
	workIq?: boolean;
	/**
	 * In autopilot mode, answer the agent's `ask_user` questions with the suggested reply; defaults to false.
	 */
	answerQuestions?: boolean;
	/**
	 * In autopilot mode, apply suggested steers to the running turn; defaults to false.
	 */
	applySteers?: boolean;
}

/** @experimental Current memory-only suggestions; keep the snapshot with the highest (epoch, revision). */
export interface NextActionPredictionChangedData {
	/**
	 * Session incarnation; changes when the runtime owner is replaced.
	 */
	epoch: number;
	/**
	 * Monotonic revision within this incarnation.
	 */
	revision: number;
	/**
	 * At most one reply and one steer; empty when disabled or after a cold resume.
	 */
	suggestions: NextActionSuggestion[];
}

/** @experimental */
export interface NextActionSuggestion {
	/**
	 * For a reply to a pending question, a suggested answer to each of its questions.
	 */
	answers?: NextActionSuggestionAnswers;
	/**
	 * True when the runtime already applied it in autopilot mode, so there is nothing to take.
	 */
	applied?: boolean;
	/**
	 * For a suggestion made while the user typed, the input text it continues.
	 */
	continues?: NextActionSuggestionContinues;
	/**
	 * For a steer, true when it relays someone else's instructions; show it with a warning.
	 */
	externalInstruction?: boolean;
	/**
	 * Pass this ID to `nextActionPrediction.reportInteraction`; ordinary send and answer APIs need no prediction fields.
	 */
	id: string;
	/**
	 * Whether it is a reply or a steer.
	 */
	kind: NextActionSuggestionKind;
	/**
	 * The message exactly as it would be sent.
	 */
	text: string;
}

/** @experimental */
export type NextActionSuggestionKind =
	/** The user's next message, for the empty input or a pending question. */
	'reply'
	/** A correction for the running agent. */
	| 'steer';

/** @experimental */
export interface NextActionSuggestionAnswers {
	/**
	 * One per question.
	 */
	fields: NextActionSuggestionAnswerField[];
	/**
	 * As on the request's `.requested` event.
	 */
	requestId: string;
}

/** @experimental */
export interface NextActionSuggestionAnswerField {
	/**
	 * The form field it answers, absent for a legacy question or a plan review.
	 */
	field?: string;
	/**
	 * Options to preselect.
	 */
	selectedOptions?: string[];
	/**
	 * Ghost text for the question's free-response box.
	 */
	text?: string;
}

/** @experimental */
export interface NextActionSuggestionContinues {
	/**
	 * As reported with `updateInput`.
	 */
	inputId: string;
	/**
	 * The input's `updateInput` version it was made for.
	 */
	version: number;
}

/** @experimental */
export interface NextActionPredictionReportInteractionRequest {
	/**
	 * The suggestion's `id`.
	 */
	suggestionId: string;
	/**
	 * What the user did.
	 */
	action: NextActionInteractionAction;
	/**
	 * For `applied` to a question or plan, its completed request ID. Mutually exclusive with `messageId`.
	 */
	requestId?: string;
	/**
	 * For `applied` to a message, the ordinary send's message ID. Report after its `user.message` event.
	 */
	messageId?: string;
	/**
	 * Optional explanation for a dismissal, retained only in private learning.
	 */
	reason?: string;
}

/** @experimental */
export type NextActionInteractionAction =
	/** The client showed it. */
	'shown'
	/** The user copied it into their input; this does not claim it was sent. */
	| 'accepted'
	/** The user dismissed it. */
	| 'dismissed'
	/** The user sent or answered with it. Supply exactly one ordinary messageId or requestId; actual text is recovered from authoritative history, including for a recently ended suggestion. */
	| 'applied';

/** @experimental The state of one of the client's inputs, keyed by connection and `inputId`; debounce updates to about 0.4 s. */
export interface NextActionPredictionUpdateInputRequest {
	/**
	 * The client's name for the input box.
	 */
	inputId: string;
	/**
	 * Bumped on every change; an older version never overwrites a newer one.
	 */
	version: number;
	/**
	 * For a question's answer box, the pending request's ID; absent for the chat composer.
	 */
	requestId?: string;
	/**
	 * For a question's answer box, its form field or the request's only question.
	 */
	questionId?: string;
	/**
	 * The input's text; omit it only for a secret field.
	 */
	text?: string;
	/**
	 * In characters; zero reports the input empty.
	 */
	length: number;
	/**
	 * Whether the input has focus.
	 */
	focused: boolean;
}

/** @experimental */
export interface NextActionPredictionReportSessionsRequest {
	/**
	 * Every such session active in the last 7 days, replacing the last list.
	 */
	sessions: NextActionReportedSession[];
}

/** @experimental */
export interface NextActionReportedSession {
	/**
	 * The client's ID for it.
	 */
	id: string;
	/**
	 * Its title.
	 */
	title: string;
	/**
	 * When it was last active, in milliseconds since the Unix epoch.
	 */
	updatedAt: number;
	/**
	 * Its repository, as `owner/name`.
	 */
	repository?: string;
	/**
	 * Its branch.
	 */
	branch?: string;
	/**
	 * Its first turn and its latest ones, oldest first.
	 */
	turns: NextActionReportedTurn[];
}

/** @experimental */
export interface NextActionReportedTurn {
	/**
	 * When the user sent it, in milliseconds since the Unix epoch.
	 */
	at: number;
	/**
	 * What the user sent.
	 */
	userMessage: string;
	/**
	 * The agent's final reply, once it gave one.
	 */
	assistantResponse?: string;
}

/** The session's Next Action Prediction RPCs. */
export interface INextActionPredictionRpc {
	reportInteraction(params: NextActionPredictionReportInteractionRequest): Promise<void>;
	updateInput(params: NextActionPredictionUpdateInputRequest): Promise<void>;
	reportSessions(params: NextActionPredictionReportSessionsRequest): Promise<void>;
}

/** What Next Action Prediction uses of an SDK session's RPCs. */
export interface INextActionPredictionSessionRpc {
	readonly nextActionPrediction: INextActionPredictionRpc;
	readonly options: {
		update(params: { execution: { nextActionPrediction: NextActionPredictionOptions } }): Promise<{ success: boolean }>;
	};
}

/**
 * The session's Next Action Prediction RPCs, or undefined when its SDK has none (a published SDK without the contract):
 * then Next Action Prediction stays dormant.
 */
export function nextActionPredictionRpc(session: { readonly rpc: object }): INextActionPredictionSessionRpc | undefined {
	const rpc = session.rpc as Partial<INextActionPredictionSessionRpc>;
	return rpc.nextActionPrediction ? rpc as INextActionPredictionSessionRpc : undefined;
}

/** The runtime's `next_action_prediction.changed` event, as SDK sessions deliver it. */
export const NextActionPredictionChangedEventType = 'next_action_prediction.changed';

/** The data of a session event that is the runtime's `next_action_prediction.changed`, else undefined. */
export function nextActionPredictionChangedData(event: { readonly type: string; readonly data?: unknown }): NextActionPredictionChangedData | undefined {
	return event.type === NextActionPredictionChangedEventType ? event.data as NextActionPredictionChangedData : undefined;
}
