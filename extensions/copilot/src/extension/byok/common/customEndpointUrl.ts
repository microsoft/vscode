/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type CustomEndpointApiType = 'chat-completions' | 'responses' | 'messages';

/**
 * Infers the API from the terminal path, not gateway prefixes or query values.
 */
export function getCustomEndpointApiType(url: string): CustomEndpointApiType | undefined {
	const path = new URL(url).pathname.replace(/\/+$/, '');
	if (path.endsWith('/chat/completions')) {
		return 'chat-completions';
	}
	if (path.endsWith('/responses')) {
		return 'responses';
	}
	if (path.endsWith('/messages')) {
		return 'messages';
	}
	return undefined;
}

export function hasExplicitApiPath(url: string): boolean {
	return getCustomEndpointApiType(url) !== undefined;
}

/**
 * Resolves OpenAI-compatible base URLs without moving query parameters into the path.
 */
export function resolveCustomEndpointUrl(modelId: string, url: string, apiType: CustomEndpointApiType = 'chat-completions'): string {
	if (hasExplicitApiPath(url)) {
		return url;
	}

	const endpoint = new URL(url);
	const basePath = endpoint.pathname.replace(/\/+$/, '');
	const apiPath = apiType === 'chat-completions' ? '/chat/completions' : `/${apiType}`;
	endpoint.pathname = `${basePath}${/\/v\d+$/.test(basePath) ? '' : '/v1'}${apiPath}`;
	return endpoint.toString();
}
