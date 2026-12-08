/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * VS Code-owned model metadata marking a catalog model that a host lists only so clients can name it in
 * `createModelResponse`, such as a utility model. VS Code doesn't offer it for chats. AHP has no field for this, so
 * other clients may still show the model.
 */
export const VSCODE_MODEL_RESPONSES_ONLY_META_KEY = 'vscode.model.modelResponsesOnly';

interface IHasModelMeta {
	readonly _meta?: Record<string, unknown>;
}

/** Whether the model is listed only for model responses. Anything but `true` means it isn't. */
export function isModelResponsesOnlyModel(model: IHasModelMeta): boolean {
	return model._meta?.[VSCODE_MODEL_RESPONSES_ONLY_META_KEY] === true;
}

/** Marks a model as listed only for model responses, keeping its other metadata. */
export function withModelResponsesOnlyMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
	return { ...(meta ?? {}), [VSCODE_MODEL_RESPONSES_ONLY_META_KEY]: true };
}
