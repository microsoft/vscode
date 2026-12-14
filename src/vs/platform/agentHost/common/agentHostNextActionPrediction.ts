/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vLiteral, vNumber, vObj, vOptionalProp, vString, type ValidatorType } from '../../../base/common/validation.js';
import { servesAgentHostConnectionChannel } from './meta/agentHostConnectionChannelsMeta.js';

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
	/** The user took it into an input: it isn't offered there again once they clear it. */
	taken: vOptionalProp(vBoolean()),
	externalInstruction: vOptionalProp(vBoolean()),
});

export type IAgentHostNextActionSuggestion = ValidatorType<typeof suggestionValidator>;
export type IAgentHostNextActionSuggestionAnswerRequest = ValidatorType<typeof answerRequestValidator>;

/** A chat's suggestions, the state of its `x-vscode-nap:` channel. A chat with none has an empty list and no `session`. */
export const agentHostNextActionPredictionStateValidator = vObj({
	session: vOptionalProp(vString()),
	epoch: vNumber(),
	revision: vNumber(),
	suggestions: vArray(suggestionValidator),
	/** The host accepts client drafts and outside-session data. Suggestions can be offered independently. */
	served: vBoolean(),
	notifier: vOptionalProp(vString()),
});

export type IAgentHostNextActionPredictionState = ValidatorType<typeof agentHostNextActionPredictionStateValidator>;

/** A chat's suggestions, as the host tracks them. */
export interface IAgentHostNextActionPredictionSnapshot extends IAgentHostNextActionPredictionState {
	readonly session: string;
	readonly chat: string;
}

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

const chatPresenceValidator = vObj({
	clientFocused: vBoolean(),
	sessionVisible: vBoolean(),
	inputFocused: vBoolean(),
	focusedAnswer: vOptionalProp(vObj({ requestId: vString(), question: vNumber() })),
	shareClientData: vOptionalProp(vBoolean()),
});

/** What a window shows of one chat. */
export type IAgentHostNextActionPredictionChatPresence = ValidatorType<typeof chatPresenceValidator>;
export type IAgentHostNextActionPredictionPresence = IAgentHostNextActionPredictionChatPresence & { readonly chat: string };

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
 * Each chat's suggestions are on a channel of their own, `x-vscode-nap:/<chat URI>`, which the host serves over AHP's
 * `subscribe`, `dispatchAction`, `action` and `unsubscribe` as a connection channel. AHP reserves `x-` names for such
 * channels, so it never defines them itself. A window subscribes while it shows the chat or the chat runs, and the
 * host serves it only to clients that may see the chat.
 */
export const NextActionPredictionChannelScheme = 'x-vscode-nap';

/** Whether the host serves `x-vscode-nap:` channels to this client. */
export function supportsAgentHostNextActionPrediction(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return servesAgentHostConnectionChannel(result, NextActionPredictionChannelScheme);
}

/** `InitializeResult._meta` key of a host whose `x-vscode-nap:` channels settle a `SuggestionRequested`. */
export const NextActionPredictionSuggestCapability = 'vscode.nextActionPrediction.suggest';

export function supportsRequestedNextActionSuggestions(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return supportsAgentHostNextActionPrediction(result) && result?._meta?.[NextActionPredictionSuggestCapability] === true;
}

export function nextActionPredictionChannel(chat: string): string {
	return `${NextActionPredictionChannelScheme}:/${encodeURIComponent(chat)}`;
}

export function parseNextActionPredictionChannel(channel: string): string | undefined {
	const prefix = `${NextActionPredictionChannelScheme}:/`;
	if (!channel.startsWith(prefix)) {
		return undefined;
	}
	try {
		return decodeURIComponent(channel.slice(prefix.length)) || undefined;
	} catch {
		return undefined;
	}
}

export const enum NextActionPredictionActionType {
	/** Host: the chat's suggestions changed. Replaces the state. */
	SuggestionsChanged = 'x-vscode-nap/suggestionsChanged',
	/** Client: what it shows of the chat. With no `presence`, it doesn't show the chat. */
	PresenceChanged = 'x-vscode-nap/presenceChanged',
	/** Client: what the user did with a suggestion. */
	InteractionReported = 'x-vscode-nap/interactionReported',
	/** Client: the user asks for a suggestion for the chat's current input now. */
	SuggestionRequested = 'x-vscode-nap/suggestionRequested',
	/** Host, to the client that asked only: what came of its request. The suggestion itself arrives in `suggestionsChanged`. */
	SuggestionRequestSettled = 'x-vscode-nap/suggestionRequestSettled',
}

export const nextActionPredictionPresenceChangedValidator = vObj({ type: vLiteral(NextActionPredictionActionType.PresenceChanged), presence: vOptionalProp(chatPresenceValidator) });
export const nextActionPredictionInteractionReportedValidator = vObj({ type: vLiteral(NextActionPredictionActionType.InteractionReported), report: agentHostNextActionPredictionReportValidator });
export const nextActionPredictionSuggestionRequestedValidator = vObj({ type: vLiteral(NextActionPredictionActionType.SuggestionRequested), id: vString() });
/** The suggestion's `suggestionId`, or the `reason` there is none: `disabled`, `ineligible`, `declined`, `failed` or `cancelled`, as the runtime documents them. An older runtime's `outcome` is dropped. */
export const nextActionPredictionSuggestionRequestSettledValidator = vObj({
	type: vLiteral(NextActionPredictionActionType.SuggestionRequestSettled),
	id: vString(),
	suggestionId: vOptionalProp(vString()),
	reason: vOptionalProp(vString()),
});
export type IAgentHostNextActionPredictionSuggestOutcome = Omit<ValidatorType<typeof nextActionPredictionSuggestionRequestSettledValidator>, 'type' | 'id'>;

export type AgentHostNextActionPredictionInput =
	| { readonly kind: 'composer'; readonly text: string }
	| { readonly kind: 'answer'; readonly requestId: string; readonly questionId: string; readonly text: string };
