/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { customEndpointUsesAzureApiKey, inferCustomEndpointApiType, isCustomEndpointApiType, resolveCustomEndpointUrl, type CustomEndpointApiType } from './customEndpointUrl.js';
import { isByokEndpointHeader, type IByokEndpoint } from './byokModelSource.js';

/** The language model vendor of the Copilot extension's Custom Endpoint BYOK provider. */
export const CUSTOM_ENDPOINT_BYOK_VENDOR = 'customendpoint';

/** The literal a Custom Endpoint `requestHeaders` value uses to insert the group's API key. */
const API_KEY_TEMPLATE = '${apiKey}';

/** The auth headers a Custom Endpoint's `requestHeaders` can set, replacing the one the extension would choose. */
const AUTH_HEADERS: ReadonlySet<string> = new Set(['api-key', 'authorization', 'x-api-key', 'x-goog-api-key', 'apikey']);

/** Most `requestHeaders` the extension sends. */
const MAX_REQUEST_HEADERS = 20;

/** The sampling options the extension applies to each request, which the runtime cannot apply. */
const SUPPORTED_MODEL_OPTION_KEYS: readonly string[] = ['temperature', 'top_p', 'min_p', 'top_k', 'presence_penalty', 'repetition_penalty'];

/** The settings of one Custom Endpoint model that the agent host's runtime needs to call it. */
export interface ICustomEndpointModelSettings {
	/** The model's `url`. */
	readonly url: string;
	/** The model's `apiType`, else its provider group's. */
	readonly apiType?: unknown;
	/**
	 * The model's `requestHeaders`. An auth header's value is only compared with the `${apiKey}` template, never
	 * copied; the other headers are copied when they can't carry a credential.
	 */
	readonly requestHeaders?: unknown;
	/** The model's `streaming` setting. */
	readonly streaming?: unknown;
	/** The model's `toolCalling` setting. */
	readonly toolCalling?: unknown;
	/** The model's `vision` setting. */
	readonly vision?: unknown;
	/** The model's `modelOptions`, which the extension applies to each request. */
	readonly modelOptions?: unknown;
	/** The model's `thinking` setting. */
	readonly thinking?: unknown;
	/** The model's `adaptiveThinking` setting, for Messages. */
	readonly adaptiveThinking?: unknown;
	/** The model's `minThinkingBudget` setting, for Messages. */
	readonly minThinkingBudget?: unknown;
	/** The model's `maxThinkingBudget` setting, for Messages. */
	readonly maxThinkingBudget?: unknown;
	/** The model's `reasoningEffortFormat`: how the extension sends the reasoning effort. */
	readonly reasoningEffortFormat?: unknown;
	/** The model's `supportsReasoningEffort`: the efforts it declares, without which the extension sends none. */
	readonly supportsReasoningEffort?: unknown;
}

/** Why a Custom Endpoint model cannot be called by the runtime and keeps using the bridge. */
export type CustomEndpointBridgeReason =
	/** The `apiType` is not a known value. */
	| 'apiType'
	/** Streaming is turned off, and the runtime always streams. */
	| 'streaming'
	/** The model sets a sampling option (`modelOptions.temperature`, `top_p`, `min_p`, `top_k`, `presence_penalty` or `repetition_penalty`), which the runtime cannot apply. */
	| 'modelOptions'
	/** The headers carry an auth header the runtime can't send itself, or a header that may carry a credential. */
	| 'requestHeaders'
	/** The URL is not a plain http(s) URL. */
	| 'url'
	/** The runtime would build a different request URL from the endpoint's path. */
	| 'apiPath'
	/** The URL has query parameters the runtime would drop. */
	| 'query'
	/** The runtime always asks a Responses model for encrypted reasoning, which the extension asks only a model with `thinking` for. */
	| 'responsesReasoning'
	/** The extension sends a Messages model with both thinking budgets a thinking budget, which the runtime can't set. */
	| 'thinkingBudget'
	/** The extension applies the model's other thinking settings to a Messages model, which the runtime decides from the model ID. */
	| 'thinking'
	/** The model declares reasoning efforts, and the extension sends them in another format than the runtime uses for the API. */
	| 'reasoningEffortFormat';

export type CustomEndpointRuntimeEndpointResolution =
	/** `adaptiveThinking`: a Messages model that the extension asks for adaptive thinking, which the runtime then sends. */
	| { readonly endpoint: IByokEndpoint; readonly adaptiveThinking?: true; readonly bridgeReason?: undefined }
	| { readonly endpoint?: undefined; readonly bridgeReason: CustomEndpointBridgeReason };

type CustomEndpointAuth = 'bearer' | 'azureApiKey' | 'anthropicApiKey' | 'anthropicBearer';

/**
 * Finds the settings of the model `modelId` in a Custom Endpoint provider
 * group's raw configuration. Returns `undefined` for a model the group does not
 * declare in its `models` list, and for every model of a group with a `url`:
 * the extension then discovers the group's models at that URL and ignores the
 * URLs in `models`.
 */
export function findCustomEndpointModelSettings(group: { readonly [key: string]: unknown }, modelId: string): ICustomEndpointModelSettings | undefined {
	if (group.url || !Array.isArray(group.models)) {
		return undefined;
	}
	const model: unknown = group.models.find(candidate => isRecord(candidate) && candidate.id === modelId);
	if (!isRecord(model) || typeof model.url !== 'string') {
		return undefined;
	}
	return {
		url: model.url,
		apiType: model.apiType ?? group.apiType,
		requestHeaders: model.requestHeaders,
		streaming: model.streaming,
		toolCalling: model.toolCalling,
		vision: model.vision,
		modelOptions: model.modelOptions,
		thinking: model.thinking,
		adaptiveThinking: model.adaptiveThinking,
		minThinkingBudget: model.minThinkingBudget,
		maxThinkingBudget: model.maxThinkingBudget,
		reasoningEffortFormat: model.reasoningEffortFormat,
		supportsReasoningEffort: model.supportsReasoningEffort,
	};
}

/**
 * Maps a Custom Endpoint model to the runtime provider endpoint that sends the
 * same request: the URL the Copilot extension resolves, authenticated with the
 * header the extension would choose. A model the runtime cannot reach the same
 * way gets a {@link CustomEndpointBridgeReason} and stays on the bridge.
 */
export function resolveCustomEndpointRuntimeEndpoint(route: ICustomEndpointModelSettings): CustomEndpointRuntimeEndpointResolution {
	if (route.apiType !== undefined && !isCustomEndpointApiType(route.apiType)) {
		return { bridgeReason: 'apiType' };
	}
	if (route.streaming === false) {
		return { bridgeReason: 'streaming' };
	}
	// The extension applies only these of the model's options to its requests.
	const modelOptions = route.modelOptions;
	if (modelOptions !== undefined && (!isRecord(modelOptions) || SUPPORTED_MODEL_OPTION_KEYS.some(key => modelOptions[key] !== undefined))) {
		return { bridgeReason: 'modelOptions' };
	}
	const url = resolveCustomEndpointUrl(route.url, route.apiType);
	const apiType = route.apiType ?? inferCustomEndpointApiType(url);
	// The extension only sends an effort the model declares, so the format matters only then.
	if (route.reasoningEffortFormat !== undefined && route.reasoningEffortFormat !== apiType && declaresReasoningEfforts(route.supportsReasoningEffort)) {
		return { bridgeReason: 'reasoningEffortFormat' };
	}
	// The runtime always asks Responses models for encrypted reasoning, and decides Messages thinking from the model ID,
	// except that it sends adaptive thinking to a model that thinks adaptively.
	if (apiType === 'responses' && route.thinking !== true) {
		return { bridgeReason: 'responsesReasoning' };
	}
	const adaptiveThinking = apiType === 'messages' && route.adaptiveThinking === true;
	if (apiType === 'messages' && !adaptiveThinking && (route.thinking === true || route.minThinkingBudget !== undefined || route.maxThinkingBudget !== undefined)) {
		// The extension asks for adaptive thinking, else for a thinking budget when the model has both budgets.
		return { bridgeReason: !route.adaptiveThinking && !!route.minThinkingBudget && !!route.maxThinkingBudget ? 'thinkingBudget' : 'thinking' };
	}
	const headers = resolveHeaders(route.requestHeaders, apiType, url);
	if (!headers) {
		return { bridgeReason: 'requestHeaders' };
	}
	const { auth } = headers;

	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return { bridgeReason: 'url' };
	}
	if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password || parsed.hash) {
		return { bridgeReason: 'url' };
	}

	// The paths the runtime appends to the base URL.
	const apiPath = apiType === 'messages' ? '/v1/messages' : apiType === 'responses' ? '/responses' : '/chat/completions';
	if (!parsed.pathname.endsWith(apiPath)) {
		return { bridgeReason: 'apiPath' };
	}
	const basePath = parsed.pathname.slice(0, -apiPath.length);
	const baseUrl = `${parsed.origin}${basePath}`;
	const wireApi = apiType === 'responses' ? 'responses' : 'completions';
	const resolution: CustomEndpointRuntimeEndpointResolution = auth === 'azureApiKey'
		? resolveAzureEndpoint(parsed, basePath, baseUrl, wireApi)
		: parsed.search
			? { bridgeReason: 'query' }
			: { endpoint: auth === 'bearer' ? { type: 'openai', wireApi, baseUrl } : { type: 'anthropic', baseUrl, ...(auth === 'anthropicBearer' ? { auth: 'bearer' } : {}) } };
	return withRequestHeaders(adaptiveThinking && resolution.endpoint ? { endpoint: resolution.endpoint, adaptiveThinking: true } : resolution, headers.extra);
}

/**
 * Adds the headers VS Code's provider sends besides its auth header to an
 * endpoint, from {@link readExtraRequestHeaders}.
 */
export function withRequestHeaders(resolution: CustomEndpointRuntimeEndpointResolution, headers: Readonly<Record<string, string>>): CustomEndpointRuntimeEndpointResolution {
	return resolution.endpoint && Object.keys(headers).length ? { ...resolution, endpoint: { ...resolution.endpoint, headers } } : resolution;
}

/**
 * The `requestHeaders` that VS Code's OpenAI-compatible providers send besides
 * the auth header, with trimmed values, or `undefined` when one of them can't be
 * sent from a definition: it may carry a credential, or the provider would drop
 * or change it (see {@link isByokEndpointHeader}).
 */
export function readExtraRequestHeaders(requestHeaders: unknown): Readonly<Record<string, string>> | undefined {
	if (requestHeaders === undefined) {
		return {};
	}
	if (!isRecord(requestHeaders) || Object.keys(requestHeaders).length > MAX_REQUEST_HEADERS) {
		return undefined;
	}
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(requestHeaders)) {
		const trimmed = typeof value === 'string' ? value.trim() : value;
		if (!isByokEndpointHeader(name, trimmed)) {
			return undefined;
		}
		headers[name] = trimmed;
	}
	return headers;
}

/**
 * The auth header the extension sends: one named in `requestHeaders` whose
 * value is just the API key, else the default for the format and URL. The
 * other headers are sent as they are. An auth header with any other value would
 * have to carry the key in the runtime's `headers`, so it is not supported.
 */
function resolveHeaders(requestHeaders: unknown, apiType: CustomEndpointApiType, url: string): { readonly auth: CustomEndpointAuth; readonly extra: Readonly<Record<string, string>> } | undefined {
	const defaultAuth: CustomEndpointAuth = apiType === 'messages' ? 'anthropicApiKey' : customEndpointUsesAzureApiKey(url) ? 'azureApiKey' : 'bearer';
	if (requestHeaders === undefined) {
		return { auth: defaultAuth, extra: {} };
	}
	if (!isRecord(requestHeaders)) {
		return undefined;
	}
	const authHeaders = Object.entries(requestHeaders).filter(([name]) => AUTH_HEADERS.has(name.toLowerCase()));
	const extra = readExtraRequestHeaders(Object.fromEntries(Object.entries(requestHeaders).filter(([name]) => !AUTH_HEADERS.has(name.toLowerCase()))));
	if (!extra || authHeaders.length > 1) {
		return undefined;
	}
	if (authHeaders.length === 0) {
		return { auth: defaultAuth, extra };
	}
	const [name, value] = authHeaders[0];
	const auth = getAuthOfHeader(name.toLowerCase(), value, apiType);
	return auth ? { auth, extra } : undefined;
}

/** The auth an auth header of `requestHeaders` asks for, when the runtime can send it itself. */
function getAuthOfHeader(header: string, value: unknown, apiType: CustomEndpointApiType): CustomEndpointAuth | undefined {
	if (header === 'authorization' && value === `Bearer ${API_KEY_TEMPLATE}`) {
		return apiType === 'messages' ? 'anthropicBearer' : 'bearer';
	}
	if (value !== API_KEY_TEMPLATE) {
		return undefined;
	}
	if (apiType === 'messages') {
		return header === 'x-api-key' ? 'anthropicApiKey' : undefined;
	}
	return header === 'api-key' ? 'azureApiKey' : undefined;
}

/**
 * Azure OpenAI routes keep the base path verbatim only when it already has the
 * runtime's API root (`/openai` with an `api-version`, else `/openai/v1`), and a
 * versioned Chat Completions route names its deployment. The runtime rewrites
 * any other path, so those endpoints stay on the bridge.
 */
function resolveAzureEndpoint(parsed: URL, basePath: string, baseUrl: string, wireApi: 'completions' | 'responses'): CustomEndpointRuntimeEndpointResolution {
	const apiVersion = parsed.searchParams.get('api-version') || undefined;
	if (parsed.search && (!apiVersion || [...parsed.searchParams.keys()].some(key => key !== 'api-version') || parsed.searchParams.getAll('api-version').length > 1)) {
		return { bridgeReason: 'query' };
	}
	// The runtime decodes some escaped path segments before matching them.
	if (basePath.includes('%')) {
		return { bridgeReason: 'apiPath' };
	}
	const apiPath = withoutAzureProjectPrefix(basePath);
	if (!hasPathSegments(apiPath, apiVersion ? '/openai' : '/openai/v1')) {
		return { bridgeReason: 'apiPath' };
	}
	if (apiVersion && wireApi === 'completions' && !apiPath.includes('/openai/deployments/')) {
		return { bridgeReason: 'apiPath' };
	}
	return { endpoint: { type: 'azure', wireApi, baseUrl, ...(apiVersion ? { azureApiVersion: apiVersion } : {}) } };
}

/** An Azure AI Foundry project path (`/api/projects/<name>`) is a prefix, not part of the API path. */
function withoutAzureProjectPrefix(path: string): string {
	const marker = '/api/projects/';
	const index = path.indexOf(marker);
	if (index < 0) {
		return path;
	}
	const project = path.slice(index + marker.length);
	const slash = project.indexOf('/');
	return slash < 0 ? '' : project.slice(slash);
}

/** Whether `path` contains `segments` as whole path segments. */
function hasPathSegments(path: string, segments: string): boolean {
	return path.split(segments).slice(1).some(rest => rest === '' || rest.startsWith('/'));
}

/** Whether a model's `supportsReasoningEffort` declares efforts, as the extension reads it. */
function declaresReasoningEfforts(value: unknown): boolean {
	return value !== undefined && !(Array.isArray(value) && value.length === 0);
}

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
