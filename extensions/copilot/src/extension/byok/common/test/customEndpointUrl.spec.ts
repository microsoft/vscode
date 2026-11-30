/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { getCustomEndpointApiType, hasExplicitApiPath, resolveCustomEndpointUrl } from '../customEndpointUrl';

describe('Custom endpoint URL routing', () => {
	it.each([
		['http://127.0.0.1:30000/v1/?deployment=coder', 'http://127.0.0.1:30000/v1/chat/completions?deployment=coder'],
		['http://127.0.0.1:8000?deployment=coder', 'http://127.0.0.1:8000/v1/chat/completions?deployment=coder'],
		['http://[::1]:8000/proxy/v2/?deployment=coder', 'http://[::1]:8000/proxy/v2/chat/completions?deployment=coder'],
		['http://localhost:8080/v1///?deployment=coder', 'http://localhost:8080/v1/chat/completions?deployment=coder'],
	])('preserves query parameters when resolving %s', (base, expected) => {
		expect(resolveCustomEndpointUrl('coder', base)).toBe(expected);
	});

	it.each([
		'http://localhost:8000/responses-proxy/v1',
		'http://localhost:8000/messages/coder/v1',
		'http://localhost:8000/chat/completions-proxy/v1',
		'http://localhost:8000/v1?route=/responses',
		'http://localhost:8000/v1?route=/messages',
		'http://localhost:8000/v1#chat/completions',
	])('does not infer an API from gateway prefixes or query values in %s', base => {
		const resolved = new URL(resolveCustomEndpointUrl('coder', base));
		expect({
			explicit: hasExplicitApiPath(base),
			apiType: getCustomEndpointApiType(resolved.toString()),
			path: resolved.pathname,
			query: resolved.search,
			fragment: resolved.hash,
		}).toEqual({
			explicit: false,
			apiType: 'chat-completions',
			path: new URL(base).pathname + '/chat/completions',
			query: new URL(base).search,
			fragment: new URL(base).hash,
		});
	});

	it.each([
		['chat-completions', '/chat/completions'],
		['responses', '/responses'],
		['messages', '/messages'],
	] as const)('uses the terminal path to identify %s even with conflicting prefixes', (apiType, path) => {
		const url = `http://localhost:8000/messages/responses/v1${path}/?route=/messages`;
		expect({
			explicit: hasExplicitApiPath(url),
			apiType: getCustomEndpointApiType(url),
			resolved: resolveCustomEndpointUrl('coder', url),
		}).toEqual({
			explicit: true,
			apiType,
			resolved: url,
		});
	});

	it.each(['chat-completions', 'responses', 'messages'] as const)('preserves API overrides and queries for %s', apiType => {
		const path = apiType === 'chat-completions' ? '/chat/completions' : `/${apiType}`;
		expect(resolveCustomEndpointUrl('coder', 'http://localhost:8000/v1/?deployment=coder', apiType))
			.toBe(`http://localhost:8000/v1${path}?deployment=coder`);
	});
});
