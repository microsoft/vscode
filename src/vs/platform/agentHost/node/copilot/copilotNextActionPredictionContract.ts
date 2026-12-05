/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Next Action Prediction contract from github/copilot-agent-runtime#48702, until the pinned @microsoft/copilot-sdk
// includes it; then import these from the SDK instead. The types are the runtime's generated Node SDK types, as they are.

/** @experimental */
export interface NextActionPredictionOptions {
	/**
	 * Turns suggestions on or off where policy allows them; unset, the NEXT_ACTION_PREDICTION flag decides (on for staff by default).
	 */
	enabled?: boolean | null;
	/**
	 * The user's consent to read their Work IQ mail, chats and meetings; defaults to false.
	 */
	workIq?: boolean | null;
	/**
	 * In autopilot mode, answer the agent's `ask_user` questions with the suggested reply; defaults to false.
	 */
	answerQuestions?: boolean | null;
	/**
	 * In autopilot mode, apply suggested steers to the running turn; defaults to false.
	 */
	applySteers?: boolean | null;
}

/** @experimental */
export interface NextActionPredictionChangedData {
	/**
	 * With `pendingAutoAnswer`, how long the runtime takes at most to answer one; then it answers as autopilot does.
	 */
	autoAnswerTimeoutMs?: number;
	/**
	 * Why they changed.
	 */
	cause: NextActionPredictionChangedCause;
	/**
	 * Increases each time suggestions start for the session, on create, resume or turning them on.
	 */
	epoch: number;
	/**
	 * In autopilot mode, the agent's questions the runtime answers itself, by the `toolCallId` on their `.requested` event: show them, but don't answer them for the user unless one is still pending `autoAnswerTimeoutMs` after it was listed.
	 */
	pendingAutoAnswer?: string[];
	/**
	 * Increases with every change within an epoch.
	 */
	revision: number;
	/**
	 * The suggestion the change is about, if any.
	 */
	suggestionId?: string;
	/**
	 * At most one reply and one steer.
	 */
	suggestions: NextActionSuggestion[];
}

/** @experimental */
export type NextActionPredictionChangedCause =
	/** A new suggestion is on offer. */
	'suggested'
	/** The moment a suggestion was for has passed. */
	| 'withdrawn'
	/** A newer suggestion replaced one. */
	| 'superseded'
	/** What the user did ended a suggestion. */
	| 'interaction'
	/** The runtime applied a suggestion in autopilot mode. */
	| 'applied'
	/** The runtime will answer one of the agent's questions itself; see `pendingAutoAnswer`. */
	| 'auto_answer';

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
	 * An ISO 8601 timestamp.
	 */
	createdAt: string;
	/**
	 * For a steer, true when it relays someone else's instructions; show it with a warning.
	 */
	externalInstruction?: boolean;
	/**
	 * Pass it back in `reportInteraction`, which attributes what the user sends or answers with it.
	 */
	id: string;
	/**
	 * Whether it is a reply or a steer.
	 */
	kind: NextActionSuggestionKind;
	/**
	 * For a steer, a one-line reason to show as its detail.
	 */
	reason?: string;
	/**
	 * The message exactly as it would be sent.
	 */
	text: string;
	/**
	 * What prompted it.
	 */
	trigger: NextActionSuggestionTrigger;
}

/** @experimental */
export type NextActionSuggestionKind =
	/** The user's next message, for the empty input or a pending question. */
	'reply'
	/** A correction for the running agent. */
	| 'steer';

/** @experimental */
export type NextActionSuggestionTrigger =
	/** The agent handed back to the user. */
	'handback'
	/** The agent asked the user a question. */
	| 'question'
	/** The user typed in an input. */
	| 'typing'
	/** A periodic check while the agent works. */
	| 'progress_check';

/** @experimental */
export interface NextActionSuggestionAnswers {
	/**
	 * One per question.
	 */
	fields: NextActionSuggestionAnswerField[];
	/**
	 * Which kind of pending request it answers.
	 */
	request: NextActionSuggestionAnswerRequest;
	/**
	 * As on the request's `.requested` event.
	 */
	requestId: string;
}

/** @experimental */
export type NextActionSuggestionAnswerRequest =
	/** A `user_input.requested` question. */
	'user_input'
	/** An `elicitation.requested` form from `ask_user`. */
	| 'elicitation'
	/** An `exit_plan_mode.requested` plan review. */
	| 'exit_plan_mode';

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
	 * The input text it continues exactly.
	 */
	text: string;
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
	 * For `taken` of a reply, how many characters the user took, all of them when absent.
	 */
	acceptedChars?: number;
	/**
	 * Required for `used`: the pending request the user answers with it.
	 */
	requestId?: string;
	/**
	 * Why, for `dismissed` or `notificationSkipped`.
	 */
	reason?: NextActionInteractionReason;
	/**
	 * For `notificationClicked` or `notificationDismissed`, milliseconds since it was shown.
	 */
	afterMs?: number;
}

/** @experimental */
export type NextActionInteractionAction =
	/** The client showed it. */
	'shown'
	/** The user took it: a reply into the input (see `acceptedChars`), or a steer to send or edit, which leaves the snapshot until it is sent or dismissed. Report it before sending: the next message the user sends is attributed to it. */
	| 'taken'
	/** The user answers the pending request `requestId` with it. Report it before answering: the answer is attributed to it. */
	| 'used'
	/** The user dismissed it, or cleared a steer they took; see `reason`. */
	| 'dismissed'
	/** The client showed its notification of a steer. */
	| 'notificationShown'
	/** The client did not notify of a steer; see `reason`. */
	| 'notificationSkipped'
	/** The user clicked the notification of a steer; see `afterMs`. */
	| 'notificationClicked'
	/** The user dismissed the notification of a steer; see `afterMs`. */
	| 'notificationDismissed';

/** @experimental */
export type NextActionInteractionReason =
	/** `dismissed`: the user pressed Escape. */
	'escape'
	/** `dismissed`: it was wrong. */
	| 'wrong'
	/** `dismissed`: not now. */
	| 'not_now'
	/** `dismissed`: the user already handled it. */
	| 'already_handled'
	/** `dismissed`: it was too pushy. */
	| 'too_pushy'
	/** `notificationSkipped`: the session is on screen. */
	| 'sessionShown'
	/** `notificationSkipped`: the window has focus. */
	| 'windowFocused'
	/** `notificationSkipped`: notifications are off. */
	| 'off';

/** @experimental */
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
