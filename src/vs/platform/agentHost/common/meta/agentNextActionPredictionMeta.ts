/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export { NextActionPredictionSuggestCapability, supportsNextActionPredictionSuggest } from './vscode/agentNextActionPredictionMeta.js';

export const NextActionSuggestionIdMetaKey = 'copilot.nextActionSuggestionId';
export const NextActionSuggestionIdenticalMetaKey = 'copilot.nextActionSuggestionIdentical';

export interface INextActionSuggestionTake {
	readonly id: string;
	/** The message is exactly the suggestion's words, which the user didn't take: it applies the suggestion without accepting it. */
	readonly identical?: true;
}

export function readNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined): INextActionSuggestionTake | undefined {
	const id = meta?.[NextActionSuggestionIdMetaKey];
	return typeof id === 'string' && id ? { id, ...(meta?.[NextActionSuggestionIdenticalMetaKey] === true ? { identical: true } : {}) } : undefined;
}

export function withNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined, take: INextActionSuggestionTake | undefined): Record<string, unknown> | undefined {
	const { [NextActionSuggestionIdMetaKey]: id, [NextActionSuggestionIdenticalMetaKey]: identical, ...rest } = meta ?? {};
	if (!take) {
		if (id === undefined && identical === undefined) {
			return meta ? { ...meta } : undefined;
		}
		return Object.keys(rest).length ? rest : undefined;
	}
	return { ...rest, [NextActionSuggestionIdMetaKey]: take.id, ...(take.identical ? { [NextActionSuggestionIdenticalMetaKey]: true } : {}) };
}

export const NextActionPredictionSourceMetaKey = 'copilot.source';

const NextActionPredictionMessageSource = 'next-action-prediction';

export function withNextActionPredictionSteer(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
	return { ...meta, [NextActionPredictionSourceMetaKey]: NextActionPredictionMessageSource };
}

export function isNextActionPredictionSteerMessage(meta: Readonly<Record<string, unknown>> | undefined): boolean {
	return meta?.[NextActionPredictionSourceMetaKey] === NextActionPredictionMessageSource;
}
