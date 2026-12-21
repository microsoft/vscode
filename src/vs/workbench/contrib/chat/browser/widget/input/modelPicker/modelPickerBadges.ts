/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../../nls.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { ManagedModelDefaultMode, ManagedSettingsData } from '../../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier } from '../../../../common/languageModels.js';
import { getOrganizationDefaultModelValue, resolveConfiguredModel } from '../../../../common/modelSelection.js';

export const organizationDefaultLabel = localize('chat.modelPicker.organizationDefault', "Org default");

/** The model the organization sets as the default for new chats, and how it ranks against the user's own preferences. */
export interface IOrganizationDefaultModel {
	readonly model: ILanguageModelChatMetadataAndIdentifier;
	readonly mode: ManagedModelDefaultMode;
}

/** Says where new chats start, which only in `enforced` mode is always the organization's model. */
export function getOrganizationDefaultDescription({ model, mode }: IOrganizationDefaultModel): string {
	switch (mode) {
		case 'soft':
			return localize('chat.modelPicker.organizationDefaultSoftDescription', "Your organization sets {0} as the default for new chats. If you set your own default model, new chats start on it instead.", model.metadata.name);
		case 'last-used':
			return localize('chat.modelPicker.organizationDefaultLastUsedDescription', "Your organization sets {0} as the default for new chats. New chats start on your own default model or the model you last chose, if you have one.", model.metadata.name);
		default:
			return localize('chat.modelPicker.organizationDefaultDescription', "Your organization sets {0} as the default for new chats. You can choose another model for this chat.", model.metadata.name);
	}
}

export function getOrganizationDefaultModel(
	configurationService: IConfigurationService,
	managedSettings: ManagedSettingsData,
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
): IOrganizationDefaultModel | undefined {
	const organizationDefault = getOrganizationDefaultModelValue(configurationService, managedSettings);
	const model = models.find(model => model.metadata.managedModelDefaults?.model)
		?? resolveConfiguredModel(organizationDefault?.value, models);
	return model ? { model, mode: organizationDefault?.mode ?? 'enforced' } : undefined;
}

/** Color treatment for a model-row badge. */
export const enum ModelBadgeTone {
	/** Plain text, no fill. The default for descriptive labels like a provider name. */
	Neutral = 'neutral',
	/** Warm, for an offer the user gains from. */
	Promo = 'promo',
	/** Warning, for a model going away or carrying a caveat. */
	Warning = 'warning',
}

export interface IModelBadge {
	readonly text: string;
	readonly tone: ModelBadgeTone;
}

export interface IModelBadgeContext {
	/** The provider a model came from, when the list does not already group by it. */
	readonly providerLabel?: string;
}

/**
 * The primary model badge, ranked by how much the user needs to know before picking.
 * An organization-default badge can appear alongside it.
 */
export function getModelBadge(
	model: ILanguageModelChatMetadataAndIdentifier,
	context: IModelBadgeContext,
): IModelBadge | undefined {
	if (isDeprecated(model)) {
		return { text: localize('chat.modelPicker.badge.deprecated', "Retiring"), tone: ModelBadgeTone.Warning };
	}
	const promo = ILanguageModelChatMetadata.hasPromoDiscount(model.metadata) ? model.metadata.promo : undefined;
	if (promo) {
		return { text: localize('chat.modelPicker.badge.promo', "{0}% off", promo.discountPercent), tone: ModelBadgeTone.Promo };
	}
	return context.providerLabel ? { text: context.providerLabel, tone: ModelBadgeTone.Neutral } : undefined;
}

/** Whether the model is retiring, which its provider reports as a warning category. */
export function isDeprecated(model: ILanguageModelChatMetadataAndIdentifier): boolean {
	return ILanguageModelChatMetadata.isRetiring(model.metadata);
}
