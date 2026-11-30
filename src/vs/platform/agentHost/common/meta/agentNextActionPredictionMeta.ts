/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Present in the initialize result when the host serves Next Action Prediction from the Copilot runtime over VS Code's
 * extension protocol: the `vscode/nextActionPrediction/changed` notification and the `vscode/nextActionPrediction/*`
 * methods. A host without it serves no runtime suggestions, so the nap-focus extension keeps serving its sessions.
 */
export const AgentHostNextActionPredictionCapabilityMetaKey = 'vscode.nextActionPrediction';

/**
 * The Next Action Prediction suggestion a message was sent from, on an AHP `Message`'s `_meta`. The host passes it to
 * the runtime as the send's `nextActionSuggestionId`, which attributes the message to the suggestion.
 */
export const NextActionSuggestionIdMetaKey = 'copilot.nextActionSuggestionId';

export function supportsAgentHostNextActionPrediction(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostNextActionPredictionCapabilityMetaKey] === true;
}

/** The suggestion id a message's `_meta` carries; anything but a non-empty string reads as none. */
export function readNextActionSuggestionId(meta: Readonly<Record<string, unknown>> | undefined): string | undefined {
	const id = meta?.[NextActionSuggestionIdMetaKey];
	return typeof id === 'string' && id ? id : undefined;
}

/** `meta` with the suggestion id set, or removed when `id` is undefined; other entries are kept. */
export function withNextActionSuggestionId(meta: Readonly<Record<string, unknown>> | undefined, id: string | undefined): Record<string, unknown> | undefined {
	if (!id) {
		if (!meta || meta[NextActionSuggestionIdMetaKey] === undefined) {
			return meta ? { ...meta } : undefined;
		}
		const { [NextActionSuggestionIdMetaKey]: _removed, ...rest } = meta;
		return Object.keys(rest).length ? rest : undefined;
	}
	return { ...meta, [NextActionSuggestionIdMetaKey]: id };
}

/**
 * On a `ChatInputRequest`'s `_meta`: the Copilot runtime's Next Action Prediction answered the question in autopilot,
 * so clients label the answer as the assistant's, never as the user's own (CLIENTS.md 4.3). The host marks the request
 * it showed in place, so the mark changes who answered it, not the question. History keeps no question (its request and
 * completion are not persisted), so there the `ask_user` call's `ToolCallState` carries the mark and shows the answer.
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
