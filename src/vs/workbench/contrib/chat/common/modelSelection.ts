/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, isLanguageModelVendorAbsenceConclusive } from './languageModels.js';
import { isAgentHostTarget } from './chatSessionsService.js';
import { ChatConfiguration } from './constants.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { getManagedDefaultModelId, getManagedModelDefaultMode, ManagedModelDefaultMode, ManagedSettingsData } from '../../../../platform/policy/common/copilotManagedSettings.js';

/** Names a configured model value as the model it selects, or `undefined` when it selects no published model. */
export type ConfiguredModelNamer = (value: string) => string | undefined;

function nameConfiguredModel(value: string, nameModel: ConfiguredModelNamer | undefined): string {
	return nameModel?.(value) ?? value;
}

/** Explains a policy-locked `chat.defaultModel`. A saved preference is irrelevant while it applies, so it is not mentioned. */
export function getDefaultModelPolicyDescription(policyValue: unknown, nameModel?: ConfiguredModelNamer): string {
	return localize('chat.defaultModel.policyValueDescription', "Your organization sets \"{0}\" as the default for new conversations. You can choose another model for each conversation.", nameConfiguredModel(String(policyValue).trim(), nameModel));
}

export type ModelIdentifierResolution =
	| { readonly kind: 'notRequested' }
	| { readonly kind: 'pending'; readonly identifier: string }
	| { readonly kind: 'available'; readonly model: ILanguageModelChatMetadataAndIdentifier }
	| { readonly kind: 'unavailable'; readonly identifier: string };

export interface IModelVendorResolution {
	hasLiveModels(vendor: string): boolean;
	hasResolved(vendor: string): boolean;
}

/** Resolves a requested model identifier against the current model catalog. */
export function resolveModelIdentifier(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
	identifier: string | undefined,
	isAbsenceConclusive: boolean,
): ModelIdentifierResolution {
	if (!identifier) {
		return { kind: 'notRequested' };
	}

	const model = models.find(model => model.identifier === identifier);
	if (model) {
		return { kind: 'available', model };
	}

	return isAbsenceConclusive
		? { kind: 'unavailable', identifier }
		: { kind: 'pending', identifier };
}

/** Resolves a model identifier using vendor-level catalog readiness. */
export function resolveModelIdentifierFromCatalog(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
	identifier: string | undefined,
	vendorResolution: IModelVendorResolution,
): ModelIdentifierResolution {
	if (!identifier) {
		return { kind: 'notRequested' };
	}

	const separator = identifier.search(/[/:]/);
	const vendor = separator === -1 ? undefined : identifier.substring(0, separator);
	const hasLive = vendor ? vendorResolution.hasLiveModels(vendor) : false;
	// Agent-host vendors publish their models asynchronously after the agent host connects, so an
	// empty (not-yet-populated) list is transient: keep the remembered/restored model `pending`
	// (wait) rather than `unavailable` (give up). The same holds while the host has only mirrored
	// the workbench's BYOK models into its pool and its own catalog is still in flight, which is
	// why `hasLiveModels` reports whether the vendor published models of its OWN (see
	// `hasOwnLiveModels`). Once it has, an absent model is genuinely gone, so stay conclusive.
	// This grace is scoped to restore *resolution* only — cache-retention (`mergeModelsWithCache`)
	// and send-availability keep treating a resolved-empty list as authoritative. The vendor id
	// equals the session type for agent-host models, so `isAgentHostTarget` classifies it directly.
	const isAbsenceConclusive = !vendor || (isLanguageModelVendorAbsenceConclusive(
		vendor,
		hasLive,
		vendorResolution.hasResolved(vendor),
	) && (hasLive || !isAgentHostTarget(vendor)));
	return resolveModelIdentifier(models, identifier, isAbsenceConclusive);
}

export function getRegisteredLanguageModels(languageModelsService: Pick<ILanguageModelsService, 'getLanguageModelIds' | 'lookupLanguageModel'>): ILanguageModelChatMetadataAndIdentifier[] {
	return languageModelsService.getLanguageModelIds()
		.map(identifier => {
			const metadata = languageModelsService.lookupLanguageModel(identifier);
			return metadata ? { identifier, metadata } : undefined;
		})
		.filter(model => model !== undefined);
}

/** Filters a target's model catalog using both host-specific and underlying BYOK visibility. */
export function getVisibleLanguageModelsForTarget(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
	targetChatSessionType: string,
	languageModelsService: Pick<ILanguageModelsService, 'isModelHidden'>,
): ILanguageModelChatMetadataAndIdentifier[] {
	return models.filter(model => {
		if (model.metadata.targetChatSessionType !== targetChatSessionType || languageModelsService.isModelHidden(model.identifier)) {
			return false;
		}
		const manageModelsIdentifier = ILanguageModelChatMetadata.getAgentHostByokManageModelsIdentifier(model.metadata);
		return manageModelsIdentifier === undefined || !languageModelsService.isModelHidden(manageModelsIdentifier);
	});
}

/**
 * Whether a vendor has published models of its own, ignoring copies bridged in from another
 * provider. An agent host mirrors the workbench's BYOK models into its pool as soon as the bridge
 * is up, but its own catalog only arrives once the host has connected and authenticated — so a pool
 * that is nothing but bridged copies is a half-published catalog. Counting it as live makes a
 * restored session's model look permanently gone and swaps it for an arbitrary bridged model.
 */
function hasOwnLiveModels(models: readonly ILanguageModelChatMetadataAndIdentifier[], vendor: string): boolean {
	return models.some(model => model.metadata.vendor === vendor && model.metadata.byokModelIdentifier === undefined);
}

export function resolveModelIdentifierFromLanguageModels(
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
	identifier: string | undefined,
	languageModelsService: Pick<ILanguageModelsService, 'hasResolvedVendor'>,
	allModels: readonly ILanguageModelChatMetadataAndIdentifier[],
): ModelIdentifierResolution {
	return resolveModelIdentifierFromCatalog(models, identifier, {
		hasLiveModels: vendor => hasOwnLiveModels(allModels, vendor),
		hasResolved: vendor => languageModelsService.hasResolvedVendor(vendor),
	});
}

const AUTO_MODEL_ID = 'auto';

function compareModelVersions(a: string | undefined, b: string | undefined): number {
	const rawA = a ?? '';
	const rawB = b ?? '';
	const segmentsA = rawA.match(/\d+/g)?.map(Number) ?? [];
	const segmentsB = rawB.match(/\d+/g)?.map(Number) ?? [];
	const length = Math.max(segmentsA.length, segmentsB.length);
	for (let index = 0; index < length; index++) {
		const numberA = segmentsA[index] ?? 0;
		const numberB = segmentsB[index] ?? 0;
		if (numberA !== numberB) {
			return numberA - numberB;
		}
	}
	return rawA.localeCompare(rawB);
}

/** Resolves a configured model id, family, or `auto` value against a model pool. */
export function resolveConfiguredModel(
	configuredValue: string | undefined,
	models: readonly ILanguageModelChatMetadataAndIdentifier[],
): ILanguageModelChatMetadataAndIdentifier | undefined {
	const value = configuredValue?.trim().toLowerCase();
	if (!value) {
		return undefined;
	}

	if (value === AUTO_MODEL_ID) {
		return models.find(model => model.metadata.id?.trim().toLowerCase() === AUTO_MODEL_ID);
	}

	const byId = models.find(model => model.metadata.id?.trim().toLowerCase() === value);
	if (byId) {
		return byId;
	}

	const family = models.filter(model => model.metadata.family?.trim().toLowerCase() === value);
	return family.length > 0
		? family.reduce((latest, candidate) => compareModelVersions(candidate.metadata.version, latest.metadata.version) > 0 ? candidate : latest)
		: undefined;
}

/**
 * The name of the model a configured value (`auto`, a family, or an id) selects. Each harness
 * publishes its own models, so the value is resolved in each harness's models as chat would. Auto is
 * named as the Copilot Fusion a harness presents it as, like the model picker does.
 */
export function getConfiguredModelDisplayName(value: string, models: readonly ILanguageModelChatMetadataAndIdentifier[]): string | undefined {
	const pools = new Map<string | undefined, ILanguageModelChatMetadataAndIdentifier[]>();
	for (const model of models) {
		const pool = pools.get(model.metadata.targetChatSessionType);
		if (pool) {
			pool.push(model);
		} else {
			pools.set(model.metadata.targetChatSessionType, [model]);
		}
	}
	const selected = [...pools.values()].map(pool => resolveConfiguredModel(value, pool)).filter(model => model !== undefined);
	return (selected.find(model => model.metadata.autoModelFusion)
		?? selected.find(model => !model.metadata.targetChatSessionType)
		?? selected[0])?.metadata.name;
}

/** A `chat.defaultModel` value, which settings files do not validate, so anything but a non-blank string is unset. */
function readConfiguredModel(value: unknown): string | undefined {
	return typeof value === 'string' ? value.trim() || undefined : undefined;
}

/** The model the organization sets as the default for new chats, and how it ranks against the user's own preferences. */
export interface IOrganizationDefaultModelValue {
	/** `auto`, a model family name, or a full model id. */
	readonly value: string;
	readonly mode: ManagedModelDefaultMode;
}

/**
 * The organization's default model. A policy that locks `chat.defaultModel`, whether from managed
 * settings in `enforced` mode or from system policy, always enforces it. Otherwise the model and its
 * mode come from managed settings.
 */
export function getOrganizationDefaultModelValue(
	configurationService: Pick<IConfigurationService, 'inspect'>,
	managedSettings: ManagedSettingsData,
): IOrganizationDefaultModelValue | undefined {
	const policyValue = readConfiguredModel(configurationService.inspect<unknown>(ChatConfiguration.DefaultModel).policyValue);
	if (policyValue) {
		return { value: policyValue, mode: 'enforced' };
	}
	const value = getManagedDefaultModelId(managedSettings);
	return value ? { value, mode: getManagedModelDefaultMode(managedSettings) } : undefined;
}

/**
 * Explains in the Settings editor an organization default the user can override, so the setting
 * shows it without being locked. Nothing in `enforced` mode, where the policy indicator explains it.
 */
export function getDefaultModelManagedDefaultDescription(managedSettings: ManagedSettingsData, nameModel?: ConfiguredModelNamer): string | undefined {
	const value = getManagedDefaultModelId(managedSettings);
	const mode = getManagedModelDefaultMode(managedSettings);
	if (!value || mode === 'enforced') {
		return undefined;
	}
	const name = nameConfiguredModel(value, nameModel);
	return mode === 'soft'
		? localize('chat.defaultModel.organizationDefaultSoft', "Your organization sets \"{0}\" as the default for new chats. If you set a model here, new chats start on it instead.", name)
		: localize('chat.defaultModel.organizationDefaultLastUsed', "Your organization sets \"{0}\" as the default for new chats. If you set a model here, new chats start on it instead. Otherwise, they start on the model you last chose, if you have one.", name);
}

/**
 * The `chat.defaultModel` values that seed a new conversation. The precedence is
 * {@link personal}, then {@link configured}, then the model the user last picked deliberately, then
 * {@link organizationFallback}.
 */
export interface IDefaultModelPreference {
	/**
	 * The user's own saved `chat.defaultModel`, set only when the organization lets it outrank the
	 * organization's model (`soft` and `last-used` modes). The organization's model still applies when
	 * it is unset or names a model the pool does not offer.
	 */
	readonly personal: string | undefined;
	/**
	 * The organization's model in `soft` mode, nothing in `last-used` mode, else the effective
	 * `chat.defaultModel` (policy-forced in `enforced` mode).
	 */
	readonly configured: string | undefined;
	/** The organization's model in `last-used` mode, where it applies only once nothing else does. */
	readonly organizationFallback: string | undefined;
}

/**
 * Where a new conversation's default model comes from. Only an organization model with a mode other
 * than `enforced` changes anything: `chat.defaultModel` then stays editable (see
 * `managedDefaultModelPolicyValue`), so the organization's model is read from managed settings and
 * only the user-settings value counts as a personal default, not a workspace value or an experiment
 * default.
 */
export function getDefaultModelPreference(
	configurationService: Pick<IConfigurationService, 'getValue' | 'inspect'>,
	managedSettings: ManagedSettingsData,
): IDefaultModelPreference {
	const organization = getOrganizationDefaultModelValue(configurationService, managedSettings);
	if (organization && organization.mode !== 'enforced') {
		return {
			personal: readConfiguredModel(configurationService.inspect<unknown>(ChatConfiguration.DefaultModel).userValue),
			configured: organization.mode === 'soft' ? organization.value : undefined,
			organizationFallback: organization.mode === 'last-used' ? organization.value : undefined,
		};
	}
	return {
		personal: undefined,
		configured: readConfiguredModel(configurationService.getValue<unknown>(ChatConfiguration.DefaultModel)),
		organizationFallback: undefined,
	};
}

export const enum ModelSelectionReason {
	ConfiguredDefault = 'configuredDefault',
	FirstAvailable = 'firstAvailable',
	ProgrammaticSelection = 'programmaticSelection',
	Remembered = 'remembered',
	/** A model carried onto the conversation rather than chosen inside it. */
	SessionRestore = 'sessionRestore',
	/** A model the conversation chose, restored onto it. Outranks `chat.defaultModel`. */
	RestoredChoice = 'restoredChoice',
	UserSelection = 'userSelection',
}

/**
 * How a model already on a conversation is recorded: as the conversation's own, or as one carried
 * onto it.
 *
 * The distinction decides whether `chat.defaultModel` may still seed the conversation, and it
 * cannot be read off the model identifier: the same model can arrive because the user picked it,
 * because it was inherited from the chat this one branched off, or because an input picked it in
 * the absence of anything better. Each surface knows which of those happened and says so.
 */
export type RestoredModelReason = ModelSelectionReason.RestoredChoice | ModelSelectionReason.SessionRestore;

/** Whether a reason describes a model restored onto a conversation, whoever chose it. */
export function isRestoredModelReason(reason: ModelSelectionReason | undefined): boolean {
	return reason === ModelSelectionReason.SessionRestore
		|| reason === ModelSelectionReason.RestoredChoice;
}

/**
 * The model a conversation is meant to run on, and the authority that put it there — regardless of
 * what the catalog can offer right now. Owned by the conversation rather than by any input widget,
 * so a choice made in one chat can never be applied to another.
 *
 * Deliberately local: it is never serialized and never crosses the agent-host wire, unlike the
 * selected model in the conversation's draft state.
 */
export interface IIntendedModelSelection {
	readonly modelId: string;
	/** Present when the model itself was seen; absent when only an id was restored from storage. */
	readonly model?: ILanguageModelChatMetadataAndIdentifier;
	readonly reason: ModelSelectionReason;
	readonly configuration?: Record<string, unknown>;
	readonly configurationIsTransient?: boolean;
}

/**
 * Whether a reason represents a choice made inside the current conversation. `chat.defaultModel`
 * seeds every new conversation but must never override one of these. `SessionRestore` is excluded
 * deliberately: it is a model carried onto the conversation rather than chosen in it, which on an
 * empty session came from the previous one. A restore the surface can vouch for arrives as
 * {@link ModelSelectionReason.RestoredChoice} instead and does block the default.
 */
export function isInConversationModelChoice(reason: ModelSelectionReason | undefined): boolean {
	return reason === ModelSelectionReason.UserSelection
		|| reason === ModelSelectionReason.ProgrammaticSelection
		|| reason === ModelSelectionReason.RestoredChoice;
}

export interface IPendingModelSelection {
	readonly reference: string;
}

export type InitialModelSelectionResult =
	| { readonly kind: 'none' }
	| { readonly kind: 'pending'; readonly selection: IPendingModelSelection }
	| { readonly kind: 'apply'; readonly model: ILanguageModelChatMetadataAndIdentifier; readonly reason: ModelSelectionReason };

export interface IInitialModelSelectionInput {
	readonly configuredModel: ILanguageModelChatMetadataAndIdentifier | undefined;
	readonly desiredModelResolution: ModelIdentifierResolution;
	readonly desiredReason: ModelSelectionReason.SessionRestore | ModelSelectionReason.Remembered;
	readonly fallbackModel: ILanguageModelChatMetadataAndIdentifier | undefined;
	readonly fallbackReason: ModelSelectionReason.FirstAvailable;
}

/** Applies the shared configured, desired, pending, then fallback precedence. */
export function resolveInitialModelSelection(input: IInitialModelSelectionInput): InitialModelSelectionResult {
	if (input.configuredModel) {
		return { kind: 'apply', model: input.configuredModel, reason: ModelSelectionReason.ConfiguredDefault };
	}
	if (input.desiredModelResolution.kind === 'available') {
		return { kind: 'apply', model: input.desiredModelResolution.model, reason: input.desiredReason };
	}
	if (input.desiredModelResolution.kind === 'pending') {
		return { kind: 'pending', selection: { reference: input.desiredModelResolution.identifier } };
	}
	return input.fallbackModel
		? { kind: 'apply', model: input.fallbackModel, reason: input.fallbackReason }
		: { kind: 'none' };
}
