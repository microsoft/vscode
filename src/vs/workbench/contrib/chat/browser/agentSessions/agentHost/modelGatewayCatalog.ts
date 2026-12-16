/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { isObject } from '../../../../../../base/common/types.js';
import { type CancellableFetch, createCancellableFetch } from '../../../../../../base/parts/request/common/fetch.js';
import { localize } from '../../../../../../nls.js';
import { MAX_BYOK_ENDPOINTS_MODELS, readByokEndpointsDefinition, type IByokEndpoint, type IByokEndpointsDefinition } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { cancelResponseBody, parseResponseJson, readBoundedResponse } from '../../../../../../platform/github/common/responseReader.js';

/** The catalog supplies model facts only. It cannot change the approved credential destination or request headers. */
function readCatalog(data: unknown, endpoint: IByokEndpoint): IByokEndpointsDefinition {
	const invalid = () => new Error(localize('gateway.catalogInvalid', "The model gateway returned an invalid model list."));
	if (!Array.isArray(data) || data.length > MAX_BYOK_ENDPOINTS_MODELS) {
		throw invalid();
	}
	if (!data.length) {
		throw new Error(localize('gateway.catalogEmpty', "The model gateway lists no models for this account."));
	}
	const models = data.map((entry: Record<string, unknown>) => {
		if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
			throw invalid();
		}
		return {
			id: entry.id,
			name: entry.name,
			endpoint,
			toolCalling: entry.toolCalling,
			vision: entry.vision,
			maxContextWindowTokens: entry.maxContextWindowTokens ?? entry.context_length,
			maxInputTokens: entry.maxInputTokens,
			maxOutputTokens: entry.maxOutputTokens ?? entry.max_output_tokens,
			reasoningEfforts: entry.reasoningEfforts,
			defaultReasoningEffort: entry.defaultReasoningEffort,
		};
	});
	models.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	return readByokEndpointsDefinition({ requiresCredential: true, models });
}

/** Fetch directly from the client: a browser request-service fallback could forward the token to a different remote. */
export async function discoverGatewayModels(endpoint: IByokEndpoint, accessToken: string, token: CancellationToken, fetcher: CancellableFetch = createCancellableFetch(globalThis.fetch)): Promise<IByokEndpointsDefinition> {
	const lifetime = new DisposableStore();
	const source = lifetime.add(new CancellationTokenSource(token));
	try {
		lifetime.add(disposableTimeout(() => source.cancel(), 15_000));
		const response = await fetcher(`${endpoint.baseUrl.replace(/\/+$/, '')}/models`, {
			method: 'GET',
			headers: { ...endpoint.headers, Authorization: `Bearer ${accessToken}` },
			cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
		}, source.token, lifetime);
		if (!response.ok) {
			if (response.body) {
				cancelResponseBody(response.body);
			}
			throw new Error(localize('gateway.catalogFailed', "The model gateway could not list models for this account (HTTP {0}).", response.status));
		}
		const { bytes, truncated } = await readBoundedResponse(response, 2 * 1024 * 1024, source.token);
		if (truncated) {
			throw new Error(localize('gateway.catalogSize', "The model gateway catalog exceeds 2 MB."));
		}
		const catalog = parseResponseJson<{ data?: unknown }>(VSBuffer.wrap(bytes).toString(), () => new Error(localize('gateway.catalogJson', "The model gateway did not return a JSON catalog.")));
		return readCatalog(catalog?.data, endpoint);
	} catch (error) {
		CancellationToken.throwIfCanceled(token);
		if (source.token.isCancellationRequested) {
			throw new Error(localize('gateway.catalogTimeout', "The model gateway did not return its model list in time."));
		}
		throw error;
	} finally {
		lifetime.dispose();
	}
}
