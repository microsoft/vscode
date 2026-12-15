/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Advertised on the initialize result when the host's `x-vscode-nap:` channels settle a `SuggestionRequested`. */
export const NextActionPredictionSuggestCapability = 'vscode.nextActionPrediction.suggest';

export function supportsNextActionPredictionSuggest(source: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return source?._meta?.[NextActionPredictionSuggestCapability] === true;
}
