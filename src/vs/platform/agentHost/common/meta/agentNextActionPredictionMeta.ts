/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const AgentHostNextActionPredictionCapabilityMetaKey = 'vscode.nextActionPrediction';

export const NextActionSuggestionIdMetaKey = 'copilot.nextActionSuggestionId';

export interface INextActionSuggestionTake {
	readonly id: string;
}

export function supportsAgentHostNextActionPrediction(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostNextActionPredictionCapabilityMetaKey] === true;
}

export function readNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined): INextActionSuggestionTake | undefined {
	const id = meta?.[NextActionSuggestionIdMetaKey];
	return typeof id === 'string' && id ? { id } : undefined;
}

export function withNextActionSuggestion(meta: Readonly<Record<string, unknown>> | undefined, take: INextActionSuggestionTake | undefined): Record<string, unknown> | undefined {
	const { [NextActionSuggestionIdMetaKey]: id, ...rest } = meta ?? {};
	if (!take) {
		if (id === undefined) {
			return meta ? { ...meta } : undefined;
		}
		return Object.keys(rest).length ? rest : undefined;
	}
	return { ...rest, [NextActionSuggestionIdMetaKey]: take.id };
}

export const NextActionPredictionSourceMetaKey = 'copilot.source';

const NextActionPredictionMessageSource = 'next-action-prediction';

export function withNextActionPredictionSteer(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
	return { ...meta, [NextActionPredictionSourceMetaKey]: NextActionPredictionMessageSource };
}

export function isNextActionPredictionSteerMessage(meta: Readonly<Record<string, unknown>> | undefined): boolean {
	return meta?.[NextActionPredictionSourceMetaKey] === NextActionPredictionMessageSource;
}
