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
