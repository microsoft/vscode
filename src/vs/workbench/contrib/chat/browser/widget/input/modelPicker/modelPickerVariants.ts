/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILanguageModelChatMetadataAndIdentifier } from '../../../../common/languageModels.js';

/** A provider's available speeds for the same model. */
export interface IModelSpeedVariants {
	readonly standard: ILanguageModelChatMetadataAndIdentifier;
	readonly fast?: ILanguageModelChatMetadataAndIdentifier;
	readonly ultrafast?: ILanguageModelChatMetadataAndIdentifier;
}

/**
 * Group speeds by provider model id rather than display name. Keep a suffixed
 * model independent when its provider does not offer the standard model.
 */
export function buildSpeedVariants(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
): ReadonlyMap<string, IModelSpeedVariants> {
	const key = (model: ILanguageModelChatMetadataAndIdentifier, id: string) => `${model.metadata.vendor}/${id}`;
	const byModelId = new Map<string, ILanguageModelChatMetadataAndIdentifier>();
	for (const model of models) {
		byModelId.set(key(model, model.metadata.id), model);
	}

	const groups = new Map<string, IModelSpeedVariants>();
	for (const standard of models) {
		const id = standard.metadata.id;
		const fast = byModelId.get(key(standard, id + '-fast'));
		const ultrafast = byModelId.get(key(standard, id + '-ultrafast'));
		if (!fast && !ultrafast) {
			continue;
		}
		const group = { standard, fast, ultrafast };
		for (const model of [standard, fast, ultrafast]) {
			if (model) {
				groups.set(model.identifier, group);
			}
		}
	}
	return groups;
}

/** Prefer the active speed, then the remembered speed, then Standard. */
export function getPreferredSpeedVariant(
	group: IModelSpeedVariants,
	selectedModelId: string | undefined,
	preferredModelId: string | undefined,
): ILanguageModelChatMetadataAndIdentifier {
	const models = [group.standard, group.fast, group.ultrafast];
	const find = (id: string | undefined) => models.find(model => model && model.identifier === id);
	return find(selectedModelId) ?? find(preferredModelId) ?? group.standard;
}

/** Keep one row per group, preserving the active or remembered speed. */
export function collapseSpeedVariants(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
	variants: ReadonlyMap<string, IModelSpeedVariants>,
	selectedModelId: string | undefined,
	preferredVariants?: ReadonlyMap<string, string>,
): ILanguageModelChatMetadataAndIdentifier[] {
	if (!variants.size) {
		return [...models];
	}
	return models.filter(model => {
		const group = variants.get(model.identifier);
		if (!group) {
			return true;
		}
		const inUse = getPreferredSpeedVariant(group, selectedModelId, preferredVariants?.get(group.standard.identifier));
		return model.identifier === inUse.identifier;
	});
}
