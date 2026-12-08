/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * VS Code-owned model metadata marking the catalog model an agent recommends for small, fast utility requests, such
 * as titles and summaries: the model the host's own utility requests run on. At most one model per agent has it, and
 * only on a model with `modelResponses`. It's advice: a client still names the model it uses. AHP has no field for
 * this yet; once it does, clients prefer the native field.
 */
export const VSCODE_UTILITY_MODEL_META_KEY = 'vscode.model.utility';

interface IHasModelMeta {
	readonly _meta?: Record<string, unknown>;
}

/** Whether the agent recommends the model for utility requests. Anything but `true` means it doesn't. */
export function isRecommendedUtilityModel(model: IHasModelMeta): boolean {
	return model._meta?.[VSCODE_UTILITY_MODEL_META_KEY] === true;
}

/** Marks a model as the agent's recommended utility model, keeping its other metadata. */
export function withRecommendedUtilityModelMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
	return { ...(meta ?? {}), [VSCODE_UTILITY_MODEL_META_KEY]: true };
}
