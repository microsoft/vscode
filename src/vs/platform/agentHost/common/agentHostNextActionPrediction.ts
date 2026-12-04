/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vNumber, vObj, vOptionalProp, vString, vUnknown, type ValidatorType } from '../../../base/common/validation.js';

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
	/** For a steer on offer: the tooltip of the mark the runtime puts on the session while it waits. */
	mark: vOptionalProp(vString()),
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
	/** On a pushed change: the suggestion it is about. A window notifies of a steer only when a change is about it. */
	suggestionId: vOptionalProp(vString()),
	/** The client that notifies of a new steer, where several show the chat: the one that last had focus with it. */
	notifier: vOptionalProp(vString()),
	/**
	 * On the change that offers a steer the runtime didn't apply, only (`suggestionId`): the notifier's window raises one
	 * notification of it. Never in a `get` or a list, so a window that reloads doesn't notify twice.
	 */
	notify: vOptionalProp(vBoolean()),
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
	/** This client explicitly permits its drafts and outside sessions to be shared for this chat. */
	shareClientData: vOptionalProp(vBoolean()),
	/** The window's unsent composer text, sent when it (re)connects: the host dropped its input when it disconnected. */
	draft: vOptionalProp(vString()),
});

/** Where one window shows a chat: the host picks the window that notifies from it, and reads the composer's focus. */
export type IAgentHostNextActionPredictionPresence = ValidatorType<typeof agentHostNextActionPredictionPresenceValidator>;

const transcriptValidator = vObj({
	resource: vString(),
	lastActivityAt: vNumber(),
	from: vNumber(),
	events: vArray(vUnknown()),
});

export type IAgentHostNextActionOutsideTranscript = ValidatorType<typeof transcriptValidator>;

export const agentHostNextActionPredictionChatParamsValidator = vObj({ chat: vString() });
export const agentHostNextActionPredictionReportParamsValidator = vObj({ chat: vString(), report: agentHostNextActionPredictionReportValidator });
/** Every chat a window shows that the host serves, replacing what the window reported before. */
export const agentHostNextActionPredictionPresenceParamsValidator = vObj({ presence: vArray(agentHostNextActionPredictionPresenceValidator) });
export const agentHostNextActionPredictionListParamsValidator = vObj({});
export const agentHostNextActionPredictionSessionsParamsValidator = vObj({
	chat: vString(),
	/** N1's `ChatSessionInfo`s, as the runtime takes them. */
	sessions: vOptionalProp(vArray(vUnknown())),
	transcripts: vOptionalProp(vArray(transcriptValidator)),
});

export type IAgentHostNextActionPredictionSessionsRequest = Omit<ValidatorType<typeof agentHostNextActionPredictionSessionsParamsValidator>, 'chat'>;

export interface IAgentHostNextActionPredictionSessionsResult {
	readonly wanted: readonly { readonly resource: string; readonly from: number }[];
}

/** An input box's unsent text, as a window's AHP actions carry it to the host. */
export type AgentHostNextActionPredictionInput =
	| { readonly kind: 'composer'; readonly text: string }
	| { readonly kind: 'answer'; readonly requestId: string; readonly questionId: string; readonly text: string };
