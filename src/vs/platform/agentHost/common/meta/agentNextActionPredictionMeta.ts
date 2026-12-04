/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Present in the initialize result when the host serves Next Action Prediction from the Copilot runtime over VS Code's
 * extension protocol: the `vscode/nextActionPrediction/changed` notification and the `vscode/nextActionPrediction/*`
 * methods. A host without it serves no runtime suggestions.
 */
export const AgentHostNextActionPredictionCapabilityMetaKey = 'vscode.nextActionPrediction';

/**
 * The Next Action Prediction suggestion a message was sent from, on an AHP `Message`'s `_meta`, and for a reply how
 * many of its characters the user took. Right before it sends the message, the host reports the take to the runtime
 * (`taken`), which attributes the message to the suggestion.
 */
export const NextActionSuggestionIdMetaKey = 'copilot.nextActionSuggestionId';
export const NextActionSuggestionAcceptedCharsMetaKey = 'copilot.nextActionSuggestionAcceptedChars';

/** A suggestion the user took, as a message sent from it carries it. */
export interface INextActionSuggestionTake {
	readonly id: string;
	readonly acceptedChars?: number;
}

export function supportsAgentHostNextActionPrediction(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostNextActionPredictionCapabilityMetaKey] === true;
}

/** The take a message's `_meta` carries; an id that isn't a non-empty string reads as none. */
export function readNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined): INextActionSuggestionTake | undefined {
	const id = meta?.[NextActionSuggestionIdMetaKey];
	if (typeof id !== 'string' || !id) {
		return undefined;
	}
	const acceptedChars = meta?.[NextActionSuggestionAcceptedCharsMetaKey];
	return { id, ...(typeof acceptedChars === 'number' ? { acceptedChars } : {}) };
}

/** `meta` with the take set, or removed when `take` is undefined; other entries are kept. */
export function withNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined, take: INextActionSuggestionTake | undefined): Record<string, unknown> | undefined {
	const { [NextActionSuggestionIdMetaKey]: id, [NextActionSuggestionAcceptedCharsMetaKey]: acceptedChars, ...rest } = meta ?? {};
	if (!take) {
		if (id === undefined && acceptedChars === undefined) {
			return meta ? { ...meta } : undefined;
		}
		return Object.keys(rest).length ? rest : undefined;
	}
	return { ...rest, [NextActionSuggestionIdMetaKey]: take.id, ...(take.acceptedChars !== undefined ? { [NextActionSuggestionAcceptedCharsMetaKey]: take.acceptedChars } : {}) };
}

/**
 * On a `ChatInputRequest`'s `_meta`: the Copilot runtime said it answers the question itself, in autopilot (CLIENTS.md
 * 4.2). The question is shown so a user who is there may answer first, but it waits for no one: if it is still open at
 * its deadline, the host answers it as autopilot does. So clients don't call the user to it.
 */
export const NextActionPredictionAutoAnswerMetaKey = 'copilot.autoAnswer';

export function withNextActionPredictionAutoAnswer<T extends object>(request: T): T {
	const meta = (request as { _meta?: Record<string, unknown> })._meta;
	return { ...request, _meta: { ...meta, [NextActionPredictionAutoAnswerMetaKey]: true } };
}

export function isNextActionPredictionAutoAnswer(request: object | undefined): boolean {
	return (request as { _meta?: Record<string, unknown> } | undefined)?._meta?.[NextActionPredictionAutoAnswerMetaKey] === true;
}

/**
 * On a `ChatInputRequest`'s `_meta`: the Copilot runtime answered the question in autopilot, as it said it would, so
 * clients label the answer as the assistant's, never as the user's own (CLIENTS.md 4.3). The host marks the request it
 * showed in place, so the mark changes who answered it, not the question.
 */
export const NextActionPredictionAnsweredByMetaKey = 'copilot.answeredBy';

export function withAnsweredByNextActionPrediction<T extends object>(request: T): T {
	const meta = (request as { _meta?: Record<string, unknown> })._meta;
	return { ...request, _meta: { ...meta, [NextActionPredictionAnsweredByMetaKey]: 'next_action_prediction' } };
}

/** `request` without the mark of who answered it, and without a `_meta` the mark alone made. */
export function withoutAnsweredByNextActionPrediction<T extends object>(request: T): T {
	const meta = (request as { _meta?: Record<string, unknown> })._meta;
	if (!meta || !Object.hasOwn(meta, NextActionPredictionAnsweredByMetaKey)) {
		return request;
	}
	const { [NextActionPredictionAnsweredByMetaKey]: _mark, ...rest } = meta;
	return { ...request, _meta: Object.keys(rest).length ? rest : undefined };
}

export function isAnsweredByNextActionPrediction(request: object | undefined): boolean {
	return (request as { _meta?: Record<string, unknown> } | undefined)?._meta?.[NextActionPredictionAnsweredByMetaKey] === 'next_action_prediction';
}

/**
 * On an AHP `Message`'s `_meta`: the SDK `source` of the `user.message` it projects, as the AHP convention names it. A
 * steer the Copilot runtime's Next Action Prediction applied in autopilot carries {@link NextActionPredictionMessageSource}:
 * clients show it as the user's assistant's message, labeled "Steered by your assistant", never as the user's own
 * (CLIENTS.md 4.4).
 */
export const NextActionPredictionSourceMetaKey = 'copilot.source';

/** The `source` of a steer the runtime's harness applied itself, in autopilot. */
export const NextActionPredictionMessageSource = 'next-action-prediction';

/** `meta` marking its message as a steer Next Action Prediction applied; other entries are kept. */
export function withNextActionPredictionSteer(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
	return { ...meta, [NextActionPredictionSourceMetaKey]: NextActionPredictionMessageSource };
}

/** Whether a message's `_meta` marks it as a steer Next Action Prediction applied. */
export function isNextActionPredictionSteerMessage(meta: Readonly<Record<string, unknown>> | undefined): boolean {
	return meta?.[NextActionPredictionSourceMetaKey] === NextActionPredictionMessageSource;
}
