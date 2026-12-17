/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { NamedProviderConfig, ProviderModelConfig } from '@microsoft/copilot-sdk';
import { createHash } from 'crypto';
import { localize } from '../../../../nls.js';
import type { IAgentModelSource, IAgentModelSourceDescription } from '../../common/agent.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, getByokEndpointsCredentialResource, readByokEndpointsDefinition, type IByokEndpointModel } from '../../common/byokModelSource.js';
import { MODEL_ROUTER_MODEL_SOURCE_FORMAT } from '../../common/modelRouter.js';
import { readRegisteredModelRouter } from './copilotModelRouterCatalog.js';
import type { ILocalModelSessionConfigContribution } from './localModelBridge/localModelProvider.js';

/**
 * The definition formats the Copilot agent always reads registered model sources in. It also reads
 * {@link MODEL_ROUTER_MODEL_SOURCE_FORMAT} while model routers are turned on.
 */
export const COPILOT_MODEL_SOURCE_FORMATS: readonly string[] = [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT];

const MODEL_SOURCE_PROVIDER_PREFIX = 'modelsource~';
const MODEL_SOURCE_PLACEHOLDER_BASE_URL = 'https://model-source-unavailable.invalid/v1';

/** Whether `name` is the runtime provider of a registered model source's model. */
export function isModelSourceProviderName(name: string): boolean {
	return name.startsWith(MODEL_SOURCE_PROVIDER_PREFIX);
}

/** Whether `id` is the selection id of a registered model source's model, `<provider>/<model id>`. */
export function isModelSourceModelId(id: string): boolean {
	return id.startsWith(MODEL_SOURCE_PROVIDER_PREFIX) && id.includes('/');
}

/**
 * A keyless registration of a model source's model, `modelId`, at an endpoint that never resolves
 * (RFC 6761 reserves `.invalid`), so no request to it leaves the machine.
 *
 * The runtime can't resume a session whose last model's provider isn't registered, which happens
 * while the source is gone or has no credential, e.g. before the window registers it again after a
 * restart. Registering this in its place resumes the session on the same model, without a model
 * change in its history. No turn runs on it: a resumed session selects a model source's model again
 * before its first turn, which syncs the source's current registration in place of this one.
 */
export function getModelSourcePlaceholder(modelId: string): ILocalModelSessionConfigContribution {
	const separator = modelId.indexOf('/');
	const provider = modelId.slice(0, separator);
	const id = modelId.slice(separator + 1);
	return {
		providers: [{ name: provider, type: 'openai', wireApi: 'completions', baseUrl: MODEL_SOURCE_PLACEHOLDER_BASE_URL }],
		models: [{ id, provider, modelId: id }],
	};
}

/** Whether `config` registers `modelId`, a model source's model, at its source's endpoint rather than a {@link getModelSourcePlaceholder placeholder}. */
export function registersModelSourceModel(config: { readonly providers?: readonly NamedProviderConfig[]; readonly models?: readonly ProviderModelConfig[] }, modelId: string): boolean {
	const model = config.models?.find(candidate => `${candidate.provider}/${candidate.id}` === modelId);
	return !!model && config.providers?.find(candidate => candidate.name === model.provider)?.baseUrl !== MODEL_SOURCE_PLACEHOLDER_BASE_URL;
}

/**
 * Whether a session on `modelId` asks for no reasoning summaries: the model is a
 * registered model source's Responses model in `config`. VS Code's BYOK providers
 * never ask for them, and OpenAI only returns them to verified organizations,
 * while the runtime asks every Responses model for them by default.
 */
export function omitsReasoningSummary(modelId: string | undefined, config: { readonly providers?: readonly NamedProviderConfig[]; readonly models?: readonly ProviderModelConfig[] }): boolean {
	if (!modelId || !isModelSourceModelId(modelId)) {
		return false;
	}
	const model = config.models?.find(candidate => `${candidate.provider}/${candidate.id}` === modelId);
	return !!model && config.providers?.find(candidate => candidate.name === model.provider)?.wireApi === 'responses';
}

/**
 * The reasoning effort a session on `modelId` asks for when the user chose none: `high` for a registered model
 * source's model in `config` that thinks adaptively and offers no efforts to choose from, as VS Code's BYOK
 * provider asks it for. The runtime would otherwise use its own default for a model ID it knows.
 */
export function getModelSourceDefaultReasoningEffort(modelId: string | undefined, config: { readonly models?: readonly ProviderModelConfig[] }): 'high' | undefined {
	if (!modelId || !isModelSourceModelId(modelId)) {
		return undefined;
	}
	const supports = config.models?.find(candidate => `${candidate.provider}/${candidate.id}` === modelId)?.capabilities?.supports;
	return supports?.adaptive_thinking === 'required' && !supports.reasoningEffort ? 'high' : undefined;
}

/** One model of a registered model source, as the Copilot agent lists it and the runtime calls it. */
export interface ICopilotModelSourceModel {
	/** The registration's `id`. */
	readonly modelSourceId: string;
	/**
	 * The catalog id, `<provider>/<model id>`, which is also the runtime's
	 * selection id, so it never needs translating at the runtime boundary.
	 */
	readonly id: string;
	readonly model: IByokEndpointModel;
	/**
	 * Whether the runtime can call the model: its source has a credential, or needs none. Never true
	 * for a keyless Azure endpoint, which the runtime would authenticate with the machine's Azure identity.
	 */
	readonly servable: boolean;
	/** Whether the source is going away: only turns already running on the model may still call it. */
	readonly draining: boolean;
	readonly runtimeProvider: NamedProviderConfig;
	readonly runtimeModel: ProviderModelConfig;
}

/** Reads a registered model source's definition. Throws, with a message for the user, when the agent can't serve it. */
export function describeCopilotModelSource(source: Pick<IAgentModelSource, 'id' | 'format' | 'definition'>): IAgentModelSourceDescription {
	if (source.format === MODEL_ROUTER_MODEL_SOURCE_FORMAT) {
		// A router takes no credential: it routes between the models the agent already has.
		readRegisteredModelRouter(source);
		return {};
	}
	if (source.format !== BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT) {
		throw new Error(localize('copilotModelSource.unsupportedFormat', "Copilot can't read model sources in the format {0}.", source.format));
	}
	const definition = readByokEndpointsDefinition(source.definition);
	const credentialResource = getByokEndpointsCredentialResource(definition);
	return credentialResource ? { credentialResource } : {};
}

/**
 * The models of a registered model source. Each model has a runtime provider of
 * its own, since a group's models can use different endpoints. The provider's
 * name hashes the registration, the endpoint, and the upstream model, so a
 * model's id stays bound to them: a changed endpoint gets a new id, and an
 * unchanged one keeps its id across credential and other definition changes.
 */
export function getCopilotModelSourceModels(source: IAgentModelSource): readonly ICopilotModelSourceModel[] {
	const { models, requiresCredential } = readByokEndpointsDefinition(source.definition);
	return models.map(model => {
		const endpoint = model.endpoint;
		const chatCompletions = (endpoint.type === 'openai' || endpoint.type === 'azure') && endpoint.wireApi !== 'responses';
		const providerName = `${MODEL_SOURCE_PROVIDER_PREFIX}${createHash('sha256').update(JSON.stringify([source.id, source.format, endpoint.type, endpoint.wireApi ?? null, endpoint.baseUrl, endpoint.azureApiVersion ?? null, model.id])).digest('hex').slice(0, 16)}`;
		const supports = {
			// Unknown capabilities stay unknown, so the runtime applies its own defaults.
			...(model.vision !== undefined ? { vision: model.vision } : {}),
			...(model.toolCalling !== undefined ? { toolCalls: model.toolCalling } : {}),
			...(model.reasoningEfforts?.length ? { reasoningEffort: true } : {}),
			// `required` rather than `optional`, so the runtime thinks adaptively even for an id it knows with a fixed budget.
			...(model.adaptiveThinking ? { adaptive_thinking: 'required' as const } : {}),
		};
		return {
			modelSourceId: source.id,
			id: `${providerName}/${model.id}`,
			model,
			servable: source.credential ? true : !requiresCredential && endpoint.type !== 'azure',
			draining: source.draining === true,
			runtimeProvider: {
				name: providerName,
				type: endpoint.type,
				// The definition only gives OpenAI and Azure endpoints a wire API.
				...(endpoint.wireApi ? { wireApi: endpoint.wireApi } : {}),
				baseUrl: endpoint.baseUrl,
				...(endpoint.azureApiVersion ? { azure: { apiVersion: endpoint.azureApiVersion } } : {}),
				// Never credentials, which a definition can't carry.
				...(endpoint.headers ? { headers: { ...endpoint.headers } } : {}),
				// A static credential, never a header: the runtime redacts it, and may echo headers in errors.
				...(source.credential ? (endpoint.auth === 'bearer' ? { bearerToken: source.credential } : { apiKey: source.credential }) : {}),
			},
			runtimeModel: {
				id: model.id,
				provider: providerName,
				modelId: model.id,
				...(model.name !== undefined ? { name: model.name } : {}),
				...(model.maxContextWindowTokens !== undefined ? { maxContextWindowTokens: model.maxContextWindowTokens } : {}),
				...(model.maxInputTokens !== undefined ? { maxPromptTokens: model.maxInputTokens } : {}),
				// On Chat Completions the runtime sends it as `max_tokens`, which reasoning models reject, while
				// VS Code's BYOK providers send no cap there.
				...(model.maxOutputTokens !== undefined && !chatCompletions ? { maxOutputTokens: model.maxOutputTokens } : {}),
				...(Object.keys(supports).length ? { capabilities: { supports } } : {}),
			},
		};
	});
}
