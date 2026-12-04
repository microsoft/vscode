/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vNumber, vObj, vOptionalProp, vString, type ValidatorType } from '../../../base/common/validation.js';

// Next Action Prediction between VS Code's agent host and its workbench windows (VS Code's extension protocol). The
// runtime decides the suggestions; the host relays its snapshots with the runtime's request ids mapped to the host's
// AHP ids, and forwards what the windows report. Shapes follow the Copilot SDK's `NextActionSuggestion` and
// `session.nextActionPrediction.*` requests, which this module mirrors so the workbench needn't import the SDK.

const answerFieldValidator = vObj({
	field: vOptionalProp(vString()),
	selectedOptions: vOptionalProp(vArray(vString())),
	text: vOptionalProp(vString()),
});

const suggestionValidator = vObj({
	id: vString(),
	kind: vEnum('reply', 'steer'),
	text: vString(),
	answers: vOptionalProp(vObj({
		request: vEnum('user_input', 'elicitation', 'exit_plan_mode'),
		/** The host's AHP input request id. */
		requestId: vString(),
		fields: vArray(answerFieldValidator),
		/** The request's question ids, in the order its question carousel shows them, when the host knows them. */
		questionIds: vOptionalProp(vArray(vString())),
	})),
	continues: vOptionalProp(vObj({ inputId: vString(), version: vNumber(), text: vString() })),
	applied: vOptionalProp(vBoolean()),
	reason: vOptionalProp(vString()),
	externalInstruction: vOptionalProp(vBoolean()),
	trigger: vString(),
	createdAt: vString(),
});

export type IAgentHostNextActionSuggestion = ValidatorType<typeof suggestionValidator>;
export type IAgentHostNextActionSuggestionAnswerField = ValidatorType<typeof answerFieldValidator>;

export const agentHostNextActionPredictionSnapshotValidator = vObj({
	session: vString(),
	chat: vString(),
	epoch: vNumber(),
	revision: vNumber(),
	suggestions: vArray(suggestionValidator),
	/** The host accepts client drafts and outside-session data. Suggestions can be offered independently. */
	served: vBoolean(),
	/** On a change the runtime pushed: the suggestion it is about. */
	suggestionId: vOptionalProp(vString()),
	/** The client that notifies of a new steer, where several show the chat: the one that last had focus with it. */
	notifier: vOptionalProp(vString()),
	/**
	 * Orders the host's publishes: a window takes a snapshot of the same `(epoch, revision)` with a higher `seq`, a
	 * republish with the host's request ids linked, a released session's, or a change of `served`.
	 */
	seq: vOptionalProp(vNumber()),
});

/** One chat's suggestions as the runtime last published them, with the host's ids. */
export type IAgentHostNextActionPredictionSnapshot = ValidatorType<typeof agentHostNextActionPredictionSnapshotValidator>;

/** Why a suggestion was dismissed, or a steer's notification skipped, as `reportInteraction` takes it. */
const reasonValidator = vEnum('escape', 'wrong', 'not_now', 'already_handled', 'too_pushy', 'sessionShown', 'windowFocused', 'off');
export type AgentHostNextActionInteractionReason = ValidatorType<typeof reasonValidator>;

export function isNextActionInteractionReason(reason: string | undefined): reason is AgentHostNextActionInteractionReason {
	return !reasonValidator.validate(reason).error;
}

export const agentHostNextActionPredictionReportValidator = vObj({
	suggestionId: vString(),
	action: vEnum('shown', 'taken', 'used', 'dismissed', 'notificationShown', 'notificationSkipped', 'notificationClicked', 'notificationDismissed'),
	/** For `taken` of a reply: how many characters the user took, all of them when absent. */
	acceptedChars: vOptionalProp(vNumber()),
	/** For `used`: the host's AHP input request id, which the host maps to the runtime's. */
	requestId: vOptionalProp(vString()),
	reason: vOptionalProp(reasonValidator),
	/** For `notificationClicked` or `notificationDismissed`: milliseconds since it was shown. */
	afterMs: vOptionalProp(vNumber()),
});

export type IAgentHostNextActionPredictionReport = ValidatorType<typeof agentHostNextActionPredictionReportValidator>;

export const agentHostNextActionPredictionPresenceValidator = vObj({
	chat: vString(),
	clientFocused: vBoolean(),
	sessionVisible: vBoolean(),
	inputFocused: vBoolean(),
	/** The answer box that has focus, by the host's AHP input request id and the index of its question. */
	focusedAnswer: vOptionalProp(vObj({ requestId: vString(), question: vNumber() })),
	/** This client explicitly permits its drafts and outside sessions to be shared for this chat. */
	shareClientData: vOptionalProp(vBoolean()),
	/** The window's unsent composer text, sent when it (re)connects: the host dropped its input when it disconnected. */
	draft: vOptionalProp(vString()),
});

/** Where one window shows a chat: the host picks the window that notifies from it, and reads its inputs' focus. */
export type IAgentHostNextActionPredictionPresence = ValidatorType<typeof agentHostNextActionPredictionPresenceValidator>;

/** A turn of a session the runtime doesn't run: when the user sent it, what they sent, and the agent's final reply. */
const reportedTurnValidator = vObj({
	at: vNumber(),
	userMessage: vString(),
	assistantResponse: vOptionalProp(vString()),
});

/** A session the runtime doesn't run, as `reportSessions` takes it: its first turn and its latest ones, oldest first. */
const reportedSessionValidator = vObj({
	id: vString(),
	title: vString(),
	updatedAt: vNumber(),
	/** As `owner/name`. */
	repository: vOptionalProp(vString()),
	branch: vOptionalProp(vString()),
	turns: vArray(reportedTurnValidator),
});

export type IAgentHostNextActionReportedSession = ValidatorType<typeof reportedSessionValidator>;
export type IAgentHostNextActionReportedTurn = ValidatorType<typeof reportedTurnValidator>;

export const agentHostNextActionPredictionChatParamsValidator = vObj({ chat: vString() });
export const agentHostNextActionPredictionReportParamsValidator = vObj({ chat: vString(), report: agentHostNextActionPredictionReportValidator });
/** Every chat a window shows that the host serves, replacing what the window reported before. */
export const agentHostNextActionPredictionPresenceParamsValidator = vObj({ presence: vArray(agentHostNextActionPredictionPresenceValidator) });
export const agentHostNextActionPredictionListParamsValidator = vObj({});
export const agentHostNextActionPredictionSessionsParamsValidator = vObj({
	chat: vString(),
	/** Every such session active in the last 7 days, replacing the last list. */
	sessions: vArray(reportedSessionValidator),
});

export type IAgentHostNextActionPredictionSessionsRequest = Omit<ValidatorType<typeof agentHostNextActionPredictionSessionsParamsValidator>, 'chat'>;

/** An input box's unsent text, as a window's AHP actions carry it to the host. */
export type AgentHostNextActionPredictionInput =
	| { readonly kind: 'composer'; readonly text: string }
	| { readonly kind: 'answer'; readonly requestId: string; readonly questionId: string; readonly text: string };
