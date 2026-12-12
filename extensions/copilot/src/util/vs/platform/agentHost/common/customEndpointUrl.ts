//!!! DO NOT modify, this file was COPIED from 'microsoft/vscode'

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/*
 * The request URL and auth rules of the Custom Endpoint and Azure BYOK
 * providers. The Copilot extension's providers and the agent host both route
 * these models, so this module is their single source of truth. The extension
 * uses a copy made by `extensions/copilot/script/setup/copySources.ts`, so this
 * file must not import anything.
 */

/** Request and response format of a Custom Endpoint model (its `apiType` setting). */
export type CustomEndpointApiType = 'chat-completions' | 'responses' | 'messages';

const customEndpointApiTypes: ReadonlySet<string> = new Set<CustomEndpointApiType>(['chat-completions', 'responses', 'messages']);

/** Whether `value` is a known {@link CustomEndpointApiType}. */
export function isCustomEndpointApiType(value: unknown): value is CustomEndpointApiType {
	return typeof value === 'string' && customEndpointApiTypes.has(value);
}

/** Whether `url` already names an API path, so it is used as is. */
export function hasExplicitApiPath(url: string): boolean {
	return url.includes('/responses') || url.includes('/chat/completions') || url.includes('/messages');
}

/**
 * The URL a Custom Endpoint model sends requests to. A URL naming an API path
 * is used as is; a base URL gets `/v1` (unless it already ends in a version
 * segment) and the path for `apiType`, which defaults to Chat Completions.
 */
export function resolveCustomEndpointUrl(url: string, apiType?: CustomEndpointApiType): string {
	if (hasExplicitApiPath(url)) {
		return url;
	}

	return `${toVersionedBaseUrl(url)}${customEndpointApiPath(apiType)}`;
}

/**
 * The URL a Custom Endpoint group with a `url` lists its models from (`/models`
 * on the same API base as {@link resolveCustomEndpointUrl}). A URL naming an API
 * path is used as written for requests, so its models are listed next to that
 * path, without adding a version segment.
 */
export function resolveCustomEndpointModelsUrl(url: string): string {
	const apiPath = /\/(?:chat\/completions|responses|messages)(?:[/?#]|$)/.exec(url);
	if (apiPath) {
		return `${url.slice(0, apiPath.index)}/models`;
	}
	return `${toVersionedBaseUrl(url)}/models`;
}

/** A base URL without a trailing slash, with `/v1` added unless it already ends in a version segment. */
function toVersionedBaseUrl(url: string): string {
	if (url.endsWith('/')) {
		url = url.slice(0, -1);
	}
	if (/\/v\d+$/.test(url)) {
		return url;
	}
	return `${url}/v1`;
}

function customEndpointApiPath(apiType: CustomEndpointApiType | undefined): string {
	switch (apiType) {
		case 'responses': return '/responses';
		case 'messages': return '/messages';
		case 'chat-completions':
		default:
			return '/chat/completions';
	}
}

/** The request format implied by a resolved URL's API path, for a model that sets no `apiType`. */
export function inferCustomEndpointApiType(url: string): CustomEndpointApiType {
	if (url.includes('/messages')) {
		return 'messages';
	}
	if (url.includes('/responses')) {
		return 'responses';
	}
	return 'chat-completions';
}

/**
 * Whether a Chat Completions or Responses request to `url` authenticates with
 * an Azure OpenAI `api-key` header rather than `Authorization: Bearer`.
 * Messages requests always use `x-api-key`.
 */
export function customEndpointUsesAzureApiKey(url: string): boolean {
	return url.includes('openai.azure');
}

/**
 * The URL an Azure model sends requests to. A URL naming the Chat Completions
 * or Responses API path is used as is. A base URL on an Azure AI model
 * inference host gets `/v1/chat/completions`, and one on an Azure OpenAI host
 * the Chat Completions path of the deployment named `modelId`. Returns
 * `undefined` for a base URL on any other host.
 */
export function resolveAzureModelUrl(modelId: string, url: string): string | undefined {
	if (url.includes('/responses') || url.includes('/chat/completions')) {
		return url;
	}

	if (url.endsWith('/')) {
		url = url.slice(0, -1);
	}
	if (url.endsWith('/v1')) {
		url = url.slice(0, -3);
	}

	if (isOnDomain(url, 'models.ai.azure.com') || isOnDomain(url, 'inference.ml.azure.com')) {
		return `${url}/v1/chat/completions`;
	}
	if (isOnDomain(url, 'openai.azure.com')) {
		return `${url}/openai/deployments/${modelId}/chat/completions?api-version=2025-01-01-preview`;
	}
	return undefined;
}

/** Whether `url`'s host is `domain` or one of its subdomains. */
function isOnDomain(url: string, domain: string): boolean {
	let hostname: string;
	try {
		hostname = new URL(url).hostname.toLowerCase();
	} catch {
		return false;
	}
	return hostname === domain || hostname.endsWith(`.${domain}`);
}
