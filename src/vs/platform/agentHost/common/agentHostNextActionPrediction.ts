/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vNumber, vObj, vOptionalProp, vString, type ValidatorType } from '../../../base/common/validation.js';

const answerFieldValidator = vObj({
	field: vOptionalProp(vString()),
	selectedOptions: vOptionalProp(vArray(vString())),
	text: vOptionalProp(vString()),
});

const answerRequestValidator = vEnum('user_input', 'elicitation', 'exit_plan_mode');

const suggestionValidator = vObj({
	id: vString(),
	kind: vEnum('reply', 'steer'),
	text: vString(),
	answers: vOptionalProp(vObj({
		request: answerRequestValidator,
		requestId: vString(),
		fields: vArray(answerFieldValidator),
		/** The request's question ids, in the order its question carousel shows them, when the host knows them. */
		questionIds: vOptionalProp(vArray(vString())),
	})),
	continues: vOptionalProp(vObj({ inputId: vString(), version: vNumber() })),
	applied: vOptionalProp(vBoolean()),
	externalInstruction: vOptionalProp(vBoolean()),
});

export type IAgentHostNextActionSuggestion = ValidatorType<typeof suggestionValidator>;
export type IAgentHostNextActionSuggestionAnswerRequest = ValidatorType<typeof answerRequestValidator>;

export const agentHostNextActionPredictionSnapshotValidator = vObj({
	session: vString(),
	chat: vString(),
	epoch: vNumber(),
	revision: vNumber(),
	suggestions: vArray(suggestionValidator),
	/** The host accepts client drafts and outside-session data. Suggestions can be offered independently. */
	served: vBoolean(),
	notifier: vOptionalProp(vString()),
});

export type IAgentHostNextActionPredictionSnapshot = ValidatorType<typeof agentHostNextActionPredictionSnapshotValidator>;

const reasonValidator = vEnum('escape', 'wrong', 'not_now', 'already_handled', 'too_pushy');
type AgentHostNextActionInteractionReason = ValidatorType<typeof reasonValidator>;

export function isNextActionInteractionReason(reason: string | undefined): reason is AgentHostNextActionInteractionReason {
	return !reasonValidator.validate(reason).error;
}

const agentHostNextActionPredictionReportValidator = vObj({
	suggestionId: vString(),
	/** `applied` only with `requestId`: the host reports a message's own once the runtime recorded it. */
	action: vEnum('shown', 'accepted', 'dismissed', 'applied'),
	requestId: vOptionalProp(vString()),
	reason: vOptionalProp(reasonValidator),
});

export type IAgentHostNextActionPredictionReport = ValidatorType<typeof agentHostNextActionPredictionReportValidator>;

const agentHostNextActionPredictionPresenceValidator = vObj({
	chat: vString(),
	clientFocused: vBoolean(),
	sessionVisible: vBoolean(),
	inputFocused: vBoolean(),
	focusedAnswer: vOptionalProp(vObj({ requestId: vString(), question: vNumber() })),
	shareClientData: vOptionalProp(vBoolean()),
	/** The window's unsent composer text, sent when it (re)connects: the host dropped its input when it disconnected. */
	draft: vOptionalProp(vString()),
});

export type IAgentHostNextActionPredictionPresence = ValidatorType<typeof agentHostNextActionPredictionPresenceValidator>;

export interface IAgentHostNextActionReportedTurn {
	readonly at: number;
	readonly userMessage: string;
	assistantResponse?: string;
}

export interface IAgentHostNextActionReportedSession {
	readonly id: string;
	readonly title: string;
	readonly updatedAt: number;
	/** As `owner/name`. */
	readonly repository?: string;
	readonly branch?: string;
	readonly turns: IAgentHostNextActionReportedTurn[];
}

/**
 * A window's one-off channel to a host's suggestions, `vscode-nap:/<id>` with an id the window chooses. The window
 * opens it and gets every chat's suggestions so far, then each change as a `vscode/nap/suggestions`
 * notification on it; it updates what the user sees and types on it, reports what they did with a suggestion on it, and closes it.
 */
export const NextActionPredictionChannelScheme = 'vscode-nap';

export function isNextActionPredictionChannel(channel: string): boolean {
	return channel.startsWith(`${NextActionPredictionChannelScheme}:/`);
}

export const agentHostNextActionPredictionChannelParamsValidator = vObj({ channel: vString() });
export const agentHostNextActionPredictionReportParamsValidator = vObj({ channel: vString(), chat: vString(), report: agentHostNextActionPredictionReportValidator });
/** Every chat the window shows that the host serves, replacing what the window sent before. */
export const agentHostNextActionPredictionUpdateParamsValidator = vObj({ channel: vString(), presence: vArray(agentHostNextActionPredictionPresenceValidator) });

export type IAgentHostNextActionPredictionChannelSnapshot = IAgentHostNextActionPredictionSnapshot & { readonly channel: string };

export type AgentHostNextActionPredictionInput =
	| { readonly kind: 'composer'; readonly text: string }
	| { readonly kind: 'answer'; readonly requestId: string; readonly questionId: string; readonly text: string };
