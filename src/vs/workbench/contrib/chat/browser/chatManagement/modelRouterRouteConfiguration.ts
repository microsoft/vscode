/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction } from '../../../../../base/common/actions.js';
import { IStringDictionary } from '../../../../../base/common/collections.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { formatTokenCount } from '../../../../../base/common/numbers.js';
import { isDefined } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { ContextSizeConfigKey } from '../../../../../platform/agentHost/common/agentModelConfiguration.js';
import { ModelRouterContextSize, ModelRouterEffortLevel } from '../../../../../platform/agentHost/common/modelRouter.js';
import { getReasoningEffortLabel, isReasoningEffortLevel, ReasoningEffortConfigKey, reasoningEffortLevels } from '../../../../../platform/agentHost/common/reasoningEffort.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelConfigurationSchema, IModelConfigurationAccess } from '../../common/languageModels.js';
import { IModelConfigPropertySchema, MODEL_CONFIG_GROUP_CONTEXT, MODEL_CONFIG_GROUP_EFFORT } from '../widget/input/modelPicker/modelPickerModelConfig.js';

/** What a route of a router file sets for its model. */
export interface IModelRouterRouteSettings {
	effort: ModelRouterEffortLevel | undefined;
	contextSize: ModelRouterContextSize | undefined;
}

/** What a router that picks the effort for each chat runs a route at, while the route sets none. */
export const modelRouterAutoEffort = 'auto';

/** What such a router runs its only route at: the effort is picked along with the route, so with one route it is left to the model. */
export const modelRouterOnlyRouteEffort = 'onlyRoute';

/**
 * The choice of a route to set nothing. It is offered where no single level or size is what the route
 * then runs at, so that choosing the one its model defaults to is not taken for setting nothing.
 */
const unsetChoice = 'unset';

/** What a route without an effort of its own runs at: a level the router fixes, whatever the router picks for each chat, or `undefined` for the model's default. */
export type ModelRouterUnsetEffort = ModelRouterEffortLevel | typeof modelRouterAutoEffort | typeof modelRouterOnlyRouteEffort | undefined;

/** Stand-ins for the sizes of a model whose sizes aren't known, which only say which is the larger. They are shown by their labels. */
const unknownContextSizes = { enum: [1, 2], enumItemLabels: [localize('modelRouterForm.route.context.default', "Default"), localize('modelRouterForm.route.context.long', "Long")] };

/** The levels of a model's effort setting that a router file can write. */
export function getModelRouterEfforts(model: ILanguageModelChatMetadataAndIdentifier): ModelRouterEffortLevel[] {
	return (model.metadata.configurationSchema?.properties?.[ReasoningEffortConfigKey]?.enum ?? []).filter((value): value is ModelRouterEffortLevel => typeof value === 'string' && isReasoningEffortLevel(value));
}

/**
 * What a file names that the agent does not list, such as a family, as a model to choose. It is named as
 * the file writes it. Which model it stands for isn't known, so it has the efforts of all `listed` models.
 */
export function createUnlistedModel(reference: string, listed: readonly ILanguageModelChatMetadataAndIdentifier[]): ILanguageModelChatMetadataAndIdentifier {
	const supported = new Set(listed.flatMap(getModelRouterEfforts));
	return {
		identifier: `model-router-reference:${reference}`,
		metadata: {
			extension: nullExtensionDescription.identifier,
			id: reference, name: reference, family: reference, version: '', vendor: SessionType.AgentHostCopilot,
			targetChatSessionType: SessionType.AgentHostCopilot,
			maxInputTokens: 0, maxOutputTokens: 0, isDefaultForLocation: {}, isUserSelectable: true,
			configurationSchema: {
				properties: {
					[ReasoningEffortConfigKey]: { type: 'string', enum: reasoningEffortLevels.filter(level => supported.has(level)) },
					[ContextSizeConfigKey]: { type: 'number', ...unknownContextSizes },
				},
			},
		},
	};
}

/** Says that a level or size is the default, which its name alone doesn't. */
function describeDefault(description: string): string {
	return description
		? localize('modelRouterForm.route.default.withDescription', "{0} (default when the route sets none)", description)
		: localize('modelRouterForm.route.default', "Default when the route sets none");
}

/** A route's effort and context size as the configuration of one model. */
export interface IModelRouterModelConfiguration {
	readonly schema: ILanguageModelConfigurationSchema;
	/** The route's own settings, as values of the model's configuration. */
	read(): IStringDictionary<unknown>;
	write(values: IStringDictionary<unknown>): void;
}

/**
 * Presents a route's effort and context size as the configuration of one model, as the model picker
 * shows it. The default of each is what the route runs at when it sets nothing, or a choice of its own
 * where that isn't one value. Choosing it, or resetting to it, leaves the route without a setting of its own.
 */
export function createModelRouterModelConfiguration(
	model: ILanguageModelChatMetadataAndIdentifier,
	route: IModelRouterRouteSettings,
	unsetEffort: ModelRouterUnsetEffort,
	routerContextSize: ModelRouterContextSize | undefined,
	/** What the route set for the model before it was changed, which stays offered. */
	earlier: IModelRouterRouteSettings = route,
	/** Whether the route names other models to use in place of this one, which can have other defaults. */
	hasOtherModels = false,
): IModelRouterModelConfiguration {
	const properties = model.metadata.configurationSchema?.properties ?? {};

	const effortSchema = properties[ReasoningEffortConfigKey];
	const efforts = getModelRouterEfforts(model);
	// What the file sets is offered even where the model does not list it, so that saving changes nothing by itself.
	const levels = [...efforts, ...new Set([earlier.effort, route.effort].filter(isDefined).filter(level => !efforts.includes(level)))];
	const hasUnsetEffort = levels.length > 0 && (unsetEffort === modelRouterAutoEffort || unsetEffort === modelRouterOnlyRouteEffort || (unsetEffort === undefined && hasOtherModels));
	const effortValues = hasUnsetEffort ? [unsetChoice, ...levels] : levels;
	const effortDefault = hasUnsetEffort ? unsetChoice : levels.find(level => level === unsetEffort) ?? levels.find(level => level === effortSchema?.default);
	const unsetEffortDescription = unsetEffort === modelRouterAutoEffort
		? localize('modelRouterForm.route.effort.default.description', "The router picks the effort for each chat")
		: hasOtherModels
			? localize('modelRouterForm.route.effort.default.ownDescription', "What each of the route's models runs at when the route sets no effort")
			: localize('modelRouterForm.route.effort.default.onlyRouteDescription', "What the model runs at by itself, while the router has no other route to pick from");

	// A router chooses between a model's smallest context window and its largest; one that chooses neither runs on the model's default, which for some models is the larger.
	const sizesOf = (schema: IModelConfigPropertySchema | undefined) => (schema?.enum ?? []).filter((size): size is number => typeof size === 'number' && size > 0).sort((a, b) => a - b);
	const modelContextSchema = properties[ContextSizeConfigKey];
	// The larger window stays offered on a model that has no other, or no longer has, so that the route can be rid of it.
	const contextSchema: IModelConfigPropertySchema | undefined = sizesOf(modelContextSchema).length < 2 && (earlier.contextSize === 'long' || route.contextSize === 'long')
		? { type: 'number', title: modelContextSchema?.title, ...unknownContextSizes } : modelContextSchema;
	const sizes = sizesOf(contextSchema);
	const standardSize = sizes[0];
	const longSize = sizes.at(-1);
	const hasLongContext = standardSize !== undefined && longSize !== undefined && longSize !== standardSize;
	// The stand-ins already say which one is the default.
	const hasUnsetContext = hasOtherModels && routerContextSize === undefined && contextSchema?.enum !== unknownContextSizes.enum;
	const contextDefault = hasUnsetContext ? unsetChoice : routerContextSize === 'long' ? longSize
		: routerContextSize === 'default' ? standardSize
			: typeof contextSchema?.default === 'number' && sizes.includes(contextSchema.default) ? contextSchema.default : standardSize;
	const contextSizes = [standardSize, longSize].filter(isDefined);
	const contextLabels = contextSizes.map(size => contextSchema?.enumItemLabels?.[contextSchema.enum!.indexOf(size)] ?? formatTokenCount(size));

	const schema: ILanguageModelConfigurationSchema = {
		properties: {
			...(effortValues.length ? {
				[ReasoningEffortConfigKey]: {
					...effortSchema,
					group: MODEL_CONFIG_GROUP_EFFORT,
					enum: effortValues,
					enumItemLabels: effortValues.map(level => level === unsetChoice ? localize('modelRouterForm.route.effort.default', "Default") : effortSchema?.enumItemLabels?.[effortSchema.enum!.indexOf(level)] ?? getReasoningEffortLabel(level)),
					enumDescriptions: effortValues.map(level => {
						const description = effortSchema?.enumDescriptions?.[effortSchema.enum!.indexOf(level)] ?? '';
						return level === unsetChoice ? unsetEffortDescription : level === effortDefault ? describeDefault(description) : description;
					}),
					enumItemDisabled: undefined,
					default: effortDefault,
					readOnly: false,
				},
			} : {}),
			...(hasLongContext ? {
				[ContextSizeConfigKey]: {
					...contextSchema,
					group: MODEL_CONFIG_GROUP_CONTEXT,
					enum: hasUnsetContext ? [unsetChoice, ...contextSizes] : contextSizes,
					enumItemLabels: hasUnsetContext ? [localize('modelRouterForm.route.context.default', "Default"), ...contextLabels] : contextLabels,
					enumDescriptions: hasUnsetContext
						? [localize('modelRouterForm.route.context.default.description', "What each of the route's models runs with when the route sets no context"), ...contextLabels.map(() => '')]
						: contextSizes.map(size => size === contextDefault ? describeDefault('') : ''),
					enumItemDisabled: undefined,
					default: contextDefault,
					readOnly: false,
				},
			} : {}),
		},
	};

	return {
		schema,
		read: () => ({
			...(route.effort ? { [ReasoningEffortConfigKey]: route.effort } : {}),
			...(hasLongContext && route.contextSize ? { [ContextSizeConfigKey]: route.contextSize === 'long' ? longSize : standardSize } : {}),
		}),
		write: values => {
			if (Object.hasOwn(values, ReasoningEffortConfigKey)) {
				const value = values[ReasoningEffortConfigKey];
				route.effort = value === effortDefault ? undefined : levels.find(level => level === value);
			}
			if (Object.hasOwn(values, ContextSizeConfigKey)) {
				const value = values[ContextSizeConfigKey];
				route.contextSize = value === contextDefault || value === unsetChoice ? undefined : value === longSize ? 'long' : 'default';
			}
		},
	};
}

/** What a route of a router needs from the form that holds it. */
export interface IModelRouterRouteHost {
	/** The model the route runs on, when the agent lists it. */
	getModel(): ILanguageModelChatMetadataAndIdentifier | undefined;
	/** A model the agent lists, by its identifier. */
	findModel(identifier: string): ILanguageModelChatMetadataAndIdentifier | undefined;
	/** Puts the route on another model. Its effort and context start over, as they are the model's. */
	setModel(model: ILanguageModelChatMetadataAndIdentifier): void;
	getUnsetEffort(model: ILanguageModelChatMetadataAndIdentifier): ModelRouterUnsetEffort;
	readonly routerContextSize: ModelRouterContextSize | undefined;
	/** Whether the route names models to use in place of its first. */
	hasOtherModels(): boolean;
}

/**
 * A route's effort and context as the configuration of the models a model picker offers it. The
 * route's own model shows the route's settings; configuring another model puts the route on it.
 */
export class ModelRouterRouteConfiguration extends Disposable implements IModelConfigurationAccess {

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange: Event<readonly string[]> = this._onDidChange.event;

	/** What the route set for each model before that was changed here. */
	private readonly earlier = new Map<string, IModelRouterRouteSettings>();

	constructor(
		private readonly route: IModelRouterRouteSettings,
		private readonly host: IModelRouterRouteHost,
	) {
		super();
	}

	private configurationOf(identifier: string): IModelRouterModelConfiguration | undefined {
		const model = this.host.findModel(identifier);
		if (!model) {
			return undefined;
		}
		const isRouteModel = this.isRouteModel(identifier);
		return createModelRouterModelConfiguration(
			model,
			isRouteModel ? this.route : { effort: undefined, contextSize: undefined },
			this.host.getUnsetEffort(model),
			this.host.routerContextSize,
			this.earlier.get(identifier),
			// Putting the route on another model replaces all it has.
			isRouteModel && this.host.hasOtherModels(),
		);
	}

	private isRouteModel(identifier: string): boolean {
		return this.host.getModel()?.identifier === identifier;
	}

	getModelConfiguration(identifier: string): IStringDictionary<unknown> | undefined {
		return this.isRouteModel(identifier) ? this.configurationOf(identifier)?.read() : undefined;
	}

	getModelConfigurationSchema(identifier: string): ILanguageModelConfigurationSchema | undefined {
		return this.configurationOf(identifier)?.schema;
	}

	async setModelConfiguration(identifier: string, values: IStringDictionary<unknown>): Promise<void> {
		const model = this.host.findModel(identifier);
		if (!model) {
			return;
		}
		if (!this.isRouteModel(identifier)) {
			this.host.setModel(model);
		} else if (!this.earlier.has(identifier)) {
			this.earlier.set(identifier, { effort: this.route.effort, contextSize: this.route.contextSize });
		}
		this.configurationOf(identifier)?.write(values);
		this._onDidChange.fire([identifier]);
	}

	getModelConfigurationActions(): IAction[] {
		return [];
	}
}
