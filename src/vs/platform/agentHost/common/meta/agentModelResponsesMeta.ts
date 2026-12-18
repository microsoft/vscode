/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../base/common/types.js';
import type { JsonPrimitive } from '../state/protocol/common/state.js';
import type { ModelSelection } from '../state/protocol/channels-root/state.js';
import {
	AGENT_UTILITY_MODEL_META_KEY,
	MODEL_IS_HIDDEN_META_KEY,
	MODEL_RESPONSES_META_KEY,
} from '../state/protocol/extensions/ext-model-responses/state.js';

interface IHasMeta {
	readonly _meta?: Record<string, unknown>;
}

/**
 * Whether the model advertises support for `ext-model-responses` via
 * `SessionModelInfo._meta['x-modelResponses']`. Anything other than an object
 * means the model does not advertise it.
 */
export function hasModelResponsesCapability(model: IHasMeta): boolean {
	return isObject(model._meta?.[MODEL_RESPONSES_META_KEY]);
}

/** Marks a model as supporting `ext-model-responses`, keeping its other metadata. */
export function withModelResponsesCapabilityMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
	return { ...(meta ?? {}), [MODEL_RESPONSES_META_KEY]: {} };
}

/**
 * Whether the model is hidden from user-facing model pickers via
 * `SessionModelInfo._meta['x-isHidden']`. Anything other than `true` means visible.
 */
export function isModelHidden(model: IHasMeta): boolean {
	return model._meta?.[MODEL_IS_HIDDEN_META_KEY] === true;
}

/** Marks a model as hidden from model pickers, keeping its other metadata. */
export function withModelHiddenMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
	return { ...(meta ?? {}), [MODEL_IS_HIDDEN_META_KEY]: true };
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
	return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/**
 * Reads the agent's recommended utility model selection from
 * `AgentInfo._meta['x-utilityModel']`, validating its shape before use.
 */
export function readAgentUtilityModel(agent: IHasMeta): ModelSelection | undefined {
	const raw = agent._meta?.[AGENT_UTILITY_MODEL_META_KEY];
	if (!isObject(raw)) {
		return undefined;
	}
	const candidate = raw as Record<string, unknown>;
	if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
		return undefined;
	}
	if (candidate.config === undefined) {
		return { id: candidate.id };
	}
	if (!isObject(candidate.config)) {
		return undefined;
	}
	const config: Record<string, JsonPrimitive> = {};
	for (const [key, value] of Object.entries(candidate.config as Record<string, unknown>)) {
		if (!isJsonPrimitive(value)) {
			return undefined;
		}
		config[key] = value;
	}
	return { id: candidate.id, config };
}

/** Sets `AgentInfo._meta['x-utilityModel']` when `model` is defined, keeping other metadata. */
export function withAgentUtilityModelMeta(meta: Record<string, unknown> | undefined, model: ModelSelection | undefined): Record<string, unknown> | undefined {
	if (!model) {
		return meta;
	}
	return { ...(meta ?? {}), [AGENT_UTILITY_MODEL_META_KEY]: model };
}

/**
 * Keeps `AgentInfo._meta['x-utilityModel']` only while it names one of `models` that serves model responses, for a
 * view that replaces an agent's models. The extension requires the recommendation to name a listed model.
 */
export function withListedAgentUtilityModelMeta(meta: Record<string, unknown> | undefined, models: readonly (IHasMeta & { readonly id: string })[]): Record<string, unknown> | undefined {
	if (meta?.[AGENT_UTILITY_MODEL_META_KEY] === undefined) {
		return meta;
	}
	const selection = readAgentUtilityModel({ _meta: meta });
	if (selection && models.some(model => model.id === selection.id && hasModelResponsesCapability(model))) {
		return meta;
	}
	const { [AGENT_UTILITY_MODEL_META_KEY]: _utilityModel, ...rest } = meta;
	return Object.keys(rest).length ? rest : undefined;
}
