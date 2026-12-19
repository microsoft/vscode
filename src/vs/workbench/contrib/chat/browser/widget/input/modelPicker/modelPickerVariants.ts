/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../../nls.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../../../common/languageModels.js';

/** A provider's available speeds for the same model. */
export interface IModelSpeedVariants {
	readonly standard: ILanguageModelChatMetadataAndIdentifier;
	readonly fast?: ILanguageModelChatMetadataAndIdentifier;
	readonly ultrafast?: ILanguageModelChatMetadataAndIdentifier;
}

/** List only the speeds offered by the provider, in picker order. */
export function getSpeedChoices(variants: IModelSpeedVariants): readonly { label: string; model: ILanguageModelChatMetadataAndIdentifier }[] {
	const choices = [{ label: localize('models.speed.standard', "Standard"), model: variants.standard }];
	if (variants.fast) {
		choices.push({ label: localize('models.speed.fast', "Fast"), model: variants.fast });
	}
	if (variants.ultrafast) {
		choices.push({ label: localize('models.speed.ultrafast', "Ultrafast"), model: variants.ultrafast });
	}
	return choices;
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

	const fastSuffix = '-fast';
	const ultrafastSuffix = '-ultrafast';
	const groups = new Map<string, IModelSpeedVariants>();
	for (const standard of models) {
		const id = standard.metadata.id;
		const fast = byModelId.get(key(standard, id + fastSuffix));
		const ultrafast = byModelId.get(key(standard, id + ultrafastSuffix));
		if (!fast && !ultrafast) {
			continue;
		}
		// A variant cannot also lead a group. Keep nested variants independently
		// selectable regardless of catalog order.
		if ([fastSuffix, ultrafastSuffix].some(suffix => id.endsWith(suffix) && byModelId.has(key(standard, id.slice(0, -suffix.length))))) {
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
