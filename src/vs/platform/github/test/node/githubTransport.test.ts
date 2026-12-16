/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isCancellationError } from '../../../../base/common/errors.js';
import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { GitHubRequestMetadata } from '../../common/githubRequestMetadata.js';
import { GitHubRequestError, GitHubRestTextRequest, GitHubTransport, isSamlEnforcementError } from '../../common/githubTransport.js';
import { GitHubGraphQLError } from '../../common/githubTypes.js';
import { AccountHandle } from '../../common/types.js';
import { FakeScheduler } from './fakeScheduler.js';
import { nodeFetch } from './nodeFetch.js';
import { ProgrammableGitHubServer, gitHubGraphQLResponse, gitHubGraphQLStep, gitHubJsonResponse, gitHubNotModifiedResponse, gitHubRateLimitResponse, gitHubRawResponse, gitHubRedirectResponse, gitHubRestStep } from './programmableGitHubServer.js';


const accountA: AccountHandle = { host: 'github.example.test', accountId: '1' };
const accountB: AccountHandle = { host: 'github.example.test', accountId: '2' };
const accountOnOtherHost: AccountHandle = { host: 'other.example.test', accountId: '1' };

function cancellationToken(): CancellationToken {
	return CancellationToken.None;
}

function opaqueRedirectResponse(): Response {
	return Object.defineProperty(Response.error(), 'type', { value: 'opaqueredirect' });
}

function responseAt(response: Response, url: string): Response {
	return Object.defineProperty(response, 'url', { value: url });
}

suite('GitHubTransport', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function withServer(fn: (server: ProgrammableGitHubServer) => Promise<void>): Promise<void> {
		const server = await ProgrammableGitHubServer.start();
		try {
			await fn(server);
		} finally {
			await server.disposeAsync();
		}
	}

	for (const method of ['GET', 'HEAD'] as const) {
		test(`follows an opaque browser repository ${method} redirect`, async () => {
			const redirects: (RequestRedirect | undefined)[] = [];
			const finalUrl = 'https://github.example.test/repositories/1';
			const transport = disposables.add(new GitHubTransport(async (_input, init) => {
				redirects.push(init?.redirect);
				return redirects.length === 1 ? opaqueRedirectResponse() : responseAt(new Response('result'), finalUrl);
			}, undefined, false, undefined, { useBrowserRedirects: true }));
			const response = await transport.restText(accountA, 'token', {
				method, url: 'https://github.example.test/repos/old/repo', responseBody: 'text',
			}, cancellationToken());
			assert.deepStrictEqual({ redirects, value: response.data, finalUrl: response.finalUrl }, {
				redirects: ['manual', 'follow'], value: 'result', finalUrl,
			});
		});
	}

	test('sanitizes the browser follow attempt and resumes conditional reads at the canonical URL', async () => {
		const origin = 'https://api.github.com';
		const originalUrl = `${origin}/repos/old/repo`;
		const finalUrl = `${origin}/repositories/1`;
		const requests: { url: string; redirect?: RequestRedirect; credentials?: RequestCredentials; referrerPolicy?: ReferrerPolicy; headers: Record<string, string> }[] = [];
		const transport = disposables.add(new GitHubTransport(async (input, init) => {
			requests.push({
				url: String(input), redirect: init?.redirect, credentials: init?.credentials,
				referrerPolicy: init?.referrerPolicy, headers: Object.fromEntries(new Headers(init?.headers)),
			});
			switch (requests.length) {
				case 1: return responseAt(Response.json({ value: 1 }, { headers: { etag: '"before"' } }), originalUrl);
				case 2: return opaqueRedirectResponse();
				case 3: return responseAt(Response.json({ value: 2 }, { headers: { etag: '"after"' } }), finalUrl);
				default: return responseAt(new Response(null, { status: 304 }), finalUrl);
			}
		}, undefined, false, undefined, {
			useBrowserRedirects: true,
			requestMetadata: new GitHubRequestMetadata({
				application: 'vscode/1.0.0', source: 'vscode-workbench/1.0.0', egress: 'node',
			}, { onDidChange: Event.None, getApiBaseUri: () => origin, getGraphQlUri: () => `${origin}/graphql` }),
		}));
		const account = { host: 'api.github.com', accountId: '1' };
		const request = { method: 'GET' as const, url: originalUrl, caller: 'github.query', integrationId: 'private-integration' };
		const values: (number | undefined)[] = [];
		for (let index = 0; index < 3; index++) {
			values.push((await transport.rest<{ value: number }>(account, 'private-token', request, cancellationToken())).data?.value);
		}
		assert.deepStrictEqual({
			values,
			urls: requests.map(request => request.url),
			modes: requests.map(request => request.redirect),
			follow: requests[2],
			validators: requests.map(request => request.headers['if-none-match']),
			identified: requests.map(request => !!request.headers['x-client-application']),
		}, {
			values: [1, 2, 2],
			urls: [originalUrl, originalUrl, originalUrl, finalUrl],
			modes: ['manual', 'manual', 'follow', 'manual'],
			follow: {
				url: originalUrl, redirect: 'follow', credentials: 'omit', referrerPolicy: 'no-referrer',
				headers: { accept: 'application/vnd.github+json', authorization: 'Bearer private-token', 'x-github-api-version': '2022-11-28' },
			},
			validators: [undefined, '"before"', undefined, '"after"'],
			identified: [true, true, false, true],
		});
	});

	const excludedBrowserRedirects: { name: string; enabled: boolean; request: Partial<GitHubRestTextRequest> }[] = [
		{ name: 'default non-browser binding', enabled: false, request: {} },
		{ name: 'non-repository read', enabled: true, request: { url: 'https://github.example.test/user' } },
		{ name: 'explicit manual redirect', enabled: true, request: { followRedirects: false } },
		{ name: 'mutation', enabled: true, request: { method: 'POST', bodyText: '{}' } },
		{ name: 'read with a body', enabled: true, request: { bodyText: '{}' } },
		{ name: 'dispatch-sensitive operation', enabled: true, request: { onDidDispatch: () => { } } },
		{ name: 'Agents operation', enabled: true, request: { rateLimitResource: 'agents' } },
		{ name: 'Agents sandbox operation', enabled: true, request: { rateLimitResource: 'agents:sandbox' } },
		{ name: 'Agents token-minting operation', enabled: true, request: { rateLimitResource: 'agents:token_mint' } },
	];
	for (const { name, enabled, request } of excludedBrowserRedirects) {
		test(`does not use browser-native redirects for ${name}`, async () => {
			const redirects: (RequestRedirect | undefined)[] = [];
			const transport = disposables.add(new GitHubTransport(async (_input, init) => {
				redirects.push(init?.redirect);
				return opaqueRedirectResponse();
			}, undefined, false, undefined, { useBrowserRedirects: enabled }));
			await assert.rejects(transport.restText(accountA, 'token', {
				method: 'GET', url: 'https://github.example.test/repos/o/r', retry: false, ...request,
			}, cancellationToken()), { kind: 'unknown' });
			assert.deepStrictEqual(redirects, ['manual']);
		});
	}

	for (const finalUrl of ['https://elsewhere.example/api/v3/repositories/1', 'https://github.example.test/outside']) {
		test(`rejects browser redirect results outside the approved API: ${finalUrl}`, async () => {
			let calls = 0;
			let cancelled = 0;
			const account = { kind: 'anonymous' as const, host: 'github.example.test', origin: 'https://github.example.test' };
			const transport = disposables.add(new GitHubTransport(async () => {
				if (++calls === 1) {
					return opaqueRedirectResponse();
				}
				const body = new ReadableStream<Uint8Array>({
					start: controller => { controller.enqueue(new TextEncoder().encode('{}')); controller.close(); },
					cancel: () => { cancelled++; },
				});
				return responseAt(new Response(body, { headers: { 'retry-after': '60', 'x-ratelimit-remaining': '0' } }), finalUrl);
			}, undefined, false, undefined, { useBrowserRedirects: true }));
			await assert.rejects(transport.anonymousRestText(account, '/api/v3/', {
				method: 'GET', url: `${account.origin}/api/v3/repos/o/r`, retry: false,
			}, cancellationToken()), { kind: 'authorization' });
			assert.deepStrictEqual({ calls, cancelled, cooldown: transport.rateLimits.getRequestDelay(account, 'core') }, {
				calls: 2, cancelled: 1, cooldown: 0,
			});
		});
	}

	test('bounds the browser fallback and requires an exposed final URL', async () => {
		let calls = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			calls++;
			return opaqueRedirectResponse();
		}, undefined, false, undefined, { useBrowserRedirects: true }));
		await assert.rejects(transport.restText(accountA, 'token', {
			method: 'GET', url: 'https://github.example.test/repos/o/r',
		}, cancellationToken()), { kind: 'malformedResponse' });
		assert.strictEqual(calls, 2);
	});

	test('keeps response size limits on browser-followed repository reads', async () => {
		let calls = 0;
		const transport = disposables.add(new GitHubTransport(async () => ++calls === 1
			? opaqueRedirectResponse()
			: responseAt(new Response('too large'), 'https://github.example.test/repositories/1'),
			undefined, false, undefined, { useBrowserRedirects: true, maximumResponseBytes: 3 }));
		await assert.rejects(transport.restText(accountA, 'token', {
			method: 'GET', url: 'https://github.example.test/repos/o/r',
		}, cancellationToken()), { kind: 'responseTooLarge' });
	});

	test('uses fetch cache mode without a Cache-Control request header', async () => {
		await withServer(async server => {
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/issues/1', response: gitHubJsonResponse({ value: 1 }) }),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/issues/1', response: gitHubJsonResponse({ value: 2 }) }),
			);
			const fetchOptions: RequestInit[] = [];
			const transport = disposables.add(new GitHubTransport(async (input, init, fetchToken, fetchLifetime) => {
				fetchOptions.push(init ?? {});
				return nodeFetch(input, init, fetchToken, fetchLifetime);
			}));
			const request = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/issues/1`, etag: false };

			const first = await transport.rest<{ value: number }>(accountA, 'token-a', request, cancellationToken());
			const second = await transport.rest<{ value: number }>(accountA, 'token-a', request, cancellationToken());

			assert.deepStrictEqual({
				values: [first.data?.value, second.data?.value],
				serverRequests: server.requests.length,
				fetchOptions: fetchOptions.map(options => ({
					cache: options.cache,
					cacheControl: (options.headers as Record<string, string>)['Cache-Control'],
				})),
			}, {
				values: [1, 2],
				serverRequests: 2,
				fetchOptions: [
					{ cache: 'no-store', cacheControl: undefined },
					{ cache: 'no-store', cacheControl: undefined },
				],
			});
			server.assertSatisfied();
		});
	});

	test('forwards serialized bodies and returns text without JSON decoding', async () => {
		const bodyText = '{\n\t"value" : "request"\n}\n';
		const responseText = ' \r\nnot JSON \u00e9\r\n ';
		const requests: { body: RequestInit['body']; contentType: string | null }[] = [];
		const transport = disposables.add(new GitHubTransport(async (_input, init) => {
			requests.push({ body: init?.body, contentType: new Headers(init?.headers).get('Content-Type') });
			return new Response(responseText, { status: 201 });
		}));

		const response = await transport.restText(accountA, 'token-a', {
			method: 'POST', url: 'https://github.example.test/repos/o/r', bodyText,
		}, cancellationToken());

		assert.deepStrictEqual({ requests, data: response.data, status: response.statusCode }, {
			requests: [{ body: bodyText, contentType: 'application/json' }],
			data: responseText,
			status: 201,
		});
	});

	test('recognizes both ways GitHub words a credential refused for single sign-on', () => {
		assert.deepStrictEqual([
			'Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization.',
			'remote: The \'octo\' organization has enabled or enforced SAML SSO.\nremote: To access this repository, you must re-authorize the OAuth Application \'Visual Studio Code\'.',
			'Bad credentials',
			'remote: Repository not found.',
		].map(isSamlEnforcementError), [true, true, false, false]);
	});

	test('records the page where GitHub lets the user authorize a credential refused for single sign-on', async () => {
		const refuse = async (header: string | undefined, url = 'https://api.github.example.test/repos/o/r/pulls') => {
			const transport = disposables.add(new GitHubTransport(async () => new Response('{"message":"Resource protected by organization SAML enforcement."}', {
				status: 403, headers: header ? { 'x-github-sso': header } : {},
			})));
			try {
				await transport.rest(accountA, 'token', { method: 'GET', url, etag: false }, cancellationToken());
				return 'resolved';
			} catch (error) {
				return error instanceof GitHubRequestError ? [error.kind, error.responseMetadata?.ssoAuthorizationUrl] : String(error);
			}
		};
		const page = 'https://github.example.test/orgs/octo/sso?authorization_request=abc';
		const enterprisePage = 'https://github.example.test/enterprises/octo/sso?authorization_request=abc';

		assert.deepStrictEqual({
			apiHost: await refuse(`required; url=${page}`),
			sameHost: await refuse(`required; url=https://ghe.example.test/orgs/octo/sso?authorization_request=abc`, 'https://ghe.example.test/api/v3/repos/o/r'),
			enterpriseApiHost: await refuse(`required; url=${enterprisePage}`),
			enterpriseSameHost: await refuse('required; url=https://ghe.example.test/enterprises/octo/sso?authorization_request=abc', 'https://ghe.example.test/api/v3/repos/o/r'),
			enterpriseOtherHost: await refuse(`required; url=${enterprisePage.replace('github.example.test', 'evil.example.test')}`),
			enterpriseInsecure: await refuse(`required; url=${enterprisePage.replace('https:', 'http:')}`),
			enterpriseCredentials: await refuse(`required; url=${enterprisePage.replace('https://', 'https://user:password@')}`),
			enterpriseMissingName: await refuse('required; url=https://github.example.test/enterprises//sso'),
			enterpriseExtraPath: await refuse('required; url=https://github.example.test/enterprises/octo/sso/extra'),
			otherHost: await refuse('required; url=https://evil.example.test/orgs/octo/sso?authorization_request=abc'),
			insecure: await refuse(`required; url=${page.replace('https:', 'http:')}`),
			otherPage: await refuse('required; url=https://github.example.test/login'),
			partialResults: await refuse('partial-results; organizations=21955855'),
			missing: await refuse(undefined),
		}, {
			apiHost: ['authorization', page],
			sameHost: ['authorization', 'https://ghe.example.test/orgs/octo/sso?authorization_request=abc'],
			enterpriseApiHost: ['authorization', enterprisePage],
			enterpriseSameHost: ['authorization', 'https://ghe.example.test/enterprises/octo/sso?authorization_request=abc'],
			enterpriseOtherHost: ['authorization', undefined],
			enterpriseInsecure: ['authorization', undefined],
			enterpriseCredentials: ['authorization', undefined],
			enterpriseMissingName: ['authorization', undefined],
			enterpriseExtraPath: ['authorization', undefined],
			otherHost: ['authorization', undefined],
			insecure: ['authorization', undefined],
			otherPage: ['authorization', undefined],
			partialResults: ['authorization', undefined],
			missing: ['authorization', undefined],
		});
	});

	test('coalesces buffered and legacy JSON reads without changing either result shape', async () => {
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<Response>();
		const bodyText = ' {\n"value": 1\n} ';
		let requests = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			requests++;
			void started.complete();
			return release.p;
		}));
		const request = { method: 'GET' as const, url: 'https://github.example.test/repos/o/r' };
		const buffered = transport.restText(accountA, 'token-a', request, cancellationToken());
		await started.p;
		const parsed = transport.rest<{ value: number }>(accountA, 'token-a', request, cancellationToken());
		await release.complete(new Response(bodyText));
		const [text, json] = await Promise.all([buffered, parsed]);

		assert.deepStrictEqual({ requests, text: text.data, json: json.data }, {
			requests: 1, text: bodyText, json: { value: 1 },
		});
	});

	test('isolates text and JSON body modes and revalidates unparsed text', async () => {
		const validators: (string | null)[] = [];
		const transport = disposables.add(new GitHubTransport(async (_input, init) => {
			const validator = new Headers(init?.headers).get('If-None-Match');
			validators.push(validator);
			if (validator) {
				return new Response(null, { status: 304 });
			}
			return validators.length === 1
				? new Response(' plain text ', { headers: { etag: '"text"' } })
				: Response.json({ value: 1 }, { headers: { etag: '"json"' } });
		}));
		const request = { method: 'GET' as const, url: 'https://github.example.test/repos/o/r' };
		const text = await transport.restText(accountA, 'token-a', { ...request, responseBody: 'text' }, cancellationToken());
		const json = await transport.rest(accountA, 'token-a', request, cancellationToken());
		const revalidated = await transport.restText(accountA, 'token-a', { ...request, responseBody: 'text' }, cancellationToken());

		assert.deepStrictEqual({
			validators, text: text.data, json: json.data, cachedText: revalidated.data,
			status: revalidated.statusCode, originalStatus: revalidated.revalidatedStatusCode,
		}, {
			validators: [null, null, '"text"'], text: ' plain text ', json: { value: 1 },
			cachedText: ' plain text ', status: 304, originalStatus: 200,
		});
	});

	test('reuses only the exact account-scoped body after authoritative 304', async () => {
		await withServer(async server => {
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/pulls', query: { page: 1 }, response: gitHubJsonResponse([{ number: 1 }], { etag: '"a"' }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					query: { page: 1 },
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse([{ number: 2 }], { etag: '"b"' }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					query: { page: 1 },
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse([{ number: 30 }], { etag: '"other-host"' }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					query: { page: 1 },
					assert: request => assert.strictEqual(request.headers['if-none-match'], '"a"'),
					response: gitHubNotModifiedResponse(),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					query: { page: 2 },
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse([{ number: 3 }], { etag: '"page-2"' }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					query: { page: 1 },
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse([{ number: 4 }], { etag: '"media"' }),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch, new FakeScheduler({ now: 123 })));
			const pageOne = `${server.apiBaseUrl}/repos/o/r/pulls?page=1`;

			await transport.rest(accountA, 'token-a', { method: 'GET', url: pageOne }, cancellationToken());
			await transport.rest(accountB, 'token-b', { method: 'GET', url: pageOne }, cancellationToken());
			await transport.rest(accountOnOtherHost, 'token-c', { method: 'GET', url: pageOne }, cancellationToken());
			const revalidated = await transport.rest<readonly { number: number }[]>(accountA, 'token-a', { method: 'GET', url: pageOne }, cancellationToken());
			await transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/pulls?page=2` }, cancellationToken());
			await transport.rest(accountA, 'token-a', { method: 'GET', url: pageOne, accept: 'application/vnd.github.raw+json' }, cancellationToken());

			assert.deepStrictEqual(revalidated.data, [{ number: 1 }]);
			server.assertSatisfied();
		});
	});

	test('adopts a reissued validator when revalidating with a 304', async () => {
		await withServer(async server => {
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/pulls', response: gitHubJsonResponse([{ number: 1 }], { etag: '"old"', link: '</old>; rel="next"' }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					assert: request => assert.strictEqual(request.headers['if-none-match'], '"old"'),
					// GitHub may answer a conditional request with a reissued validator.
					response: gitHubNotModifiedResponse({ etag: 'W/"new"', link: '</new>; rel="next"' }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					// The reissued validator must be stored, otherwise the stale one is resent forever.
					assert: request => assert.strictEqual(request.headers['if-none-match'], 'W/"new"'),
					response: gitHubNotModifiedResponse({ etag: 'W/"new"' }),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));
			const request = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/pulls` };

			await transport.rest(accountA, 'token-a', request, cancellationToken());
			const revalidated = await transport.rest<readonly { number: number }[]>(accountA, 'token-a', request, cancellationToken());
			const again = await transport.rest<readonly { number: number }[]>(accountA, 'token-a', request, cancellationToken());

			assert.deepStrictEqual({
				data: revalidated.data,
				statusCode: revalidated.statusCode,
				etag: revalidated.etag,
				link: revalidated.link,
				againData: again.data,
			}, {
				data: [{ number: 1 }],
				statusCode: 304,
				etag: 'W/"new"',
				link: '</new>; rel="next"',
				againData: [{ number: 1 }],
			});
			server.assertSatisfied();
		});
	});

	for (const status of [200, 304]) {
		test(`honors no-store on HTTP ${status} without retaining a cached representation`, async () => {
			const validators: (string | null)[] = [];
			const transport = disposables.add(new GitHubTransport(async (_url, init) => {
				validators.push(new Headers(init?.headers).get('If-None-Match'));
				if (validators.length === 1) {
					return Response.json({ value: 1 }, { headers: { etag: '"old"' } });
				}
				if (validators.length === 2) {
					const headers = { etag: '"new"', 'cache-control': 'private, No-Store' };
					return status === 304 ? new Response(null, { status, headers }) : Response.json({ value: 2 }, { headers });
				}
				return Response.json({ value: 3 });
			}));
			const request = { method: 'GET' as const, url: 'https://github.example.test/repos/o/r' };
			await transport.rest(accountA, 'token-a', request, cancellationToken());
			const revalidated = await transport.rest(accountA, 'token-a', request, cancellationToken());
			const fresh = await transport.rest(accountA, 'token-a', request, cancellationToken());
			assert.deepStrictEqual({
				validators, revalidated: revalidated.data, fresh: fresh.data, originalStatus: revalidated.revalidatedStatusCode,
			}, {
				validators: [null, '"old"', null], revalidated: { value: status === 304 ? 1 : 2 },
				fresh: { value: 3 }, originalStatus: status === 304 ? 200 : undefined,
			});
		});
	}

	test('rejects a 304 that answers no cached representation', async () => {
		await withServer(async server => {
			server.enqueue(gitHubRestStep({
				method: 'GET',
				path: '/repos/o/r/pulls',
				response: gitHubNotModifiedResponse({ etag: '"phantom"' }),
			}));
			const transport = disposables.add(new GitHubTransport(nodeFetch));

			await assert.rejects(
				() => transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/pulls` }, cancellationToken()),
				/GitHub returned 304 without a cached representation/,
			);
			server.assertSatisfied();
		});
	});

	test('removes an old validator when a 200 response has no ETag', async () => {
		await withServer(async server => {
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/pulls', response: gitHubJsonResponse([{ number: 1 }], { etag: '"old"' }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					assert: request => assert.strictEqual(request.headers['if-none-match'], '"old"'),
					response: gitHubJsonResponse([{ number: 2 }]),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pulls',
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse([{ number: 3 }]),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));
			const request = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/pulls` };

			await transport.rest(accountA, 'token-a', request, cancellationToken());
			await transport.rest(accountA, 'token-a', request, cancellationToken());
			await transport.rest(accountA, 'token-a', request, cancellationToken());

			server.assertSatisfied();
		});
	});

	test('preserves GraphQL partial data and typed errors', async () => {
		await withServer(async server => {
			server.enqueue(gitHubGraphQLStep({
				queryIncludes: 'repository',
				response: gitHubGraphQLResponse(
					{ repository: { id: 'R1' }, rateLimit: { limit: 5000, remaining: 7, used: 3, resetAt: '2030-01-01T00:00:00.000Z' } },
					[{ message: 'field denied', type: 'FORBIDDEN', path: ['repository', 'viewerPermission'] }],
				),
			}));
			const transport = disposables.add(new GitHubTransport(nodeFetch));

			const response = await transport.graphql<{ repository: { id: string } }>(
				accountA,
				'token-a',
				server.graphQlUrl,
				'query { repository(owner: "o", name: "r") { id } }',
				{},
				cancellationToken(),
			);

			assert.deepStrictEqual({
				data: response.data,
				errors: response.errors,
				rateLimit: transport.rateLimits.getState(accountA, 'graphql'),
				authorizationIsExpected: server.requests[0].headers.authorization === ['Bearer', 'token-a'].join(' '),
				requestHeaders: {
					cacheControl: server.requests[0].headers['cache-control'],
					authorization: server.requests[0].headers.authorization === undefined ? undefined : '*'.repeat(6),
				},
			}, {
				data: { repository: { id: 'R1' }, rateLimit: { limit: 5000, remaining: 7, used: 3, resetAt: '2030-01-01T00:00:00.000Z' } },
				errors: [{ message: 'field denied', type: 'FORBIDDEN', path: ['repository', 'viewerPermission'] }],
				rateLimit: { limit: 5000, remaining: 7, used: 3, resetAt: Date.parse('2030-01-01T00:00:00.000Z') },
				authorizationIsExpected: true,
				requestHeaders: { cacheControl: undefined, authorization: '******' },
			});
			server.assertSatisfied();
		});
	});

	test('coalesces identical GraphQL reads while cancellation detaches one waiter', async () => {
		await withServer(async server => {
			const requestSeen = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			server.enqueue(gitHubGraphQLStep({
				queryIncludes: 'repository',
				assert: async () => requestSeen.complete(),
				waitFor: release.p,
				response: gitHubGraphQLResponse({ repository: { id: 'R1' } }),
			}));
			const transport = disposables.add(new GitHubTransport(nodeFetch, new FakeScheduler({ now: 123 })));
			const cancelled = disposables.add(new CancellationTokenSource());
			const query = 'query Repo($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }';
			const first = transport.graphql(accountA, 'token-a', server.graphQlUrl, query, { owner: 'o', name: 'r' }, cancelled.token);
			const second = transport.graphql<{ repository: { id: string } }>(accountA, 'token-a', server.graphQlUrl, query, { name: 'r', owner: 'o' }, cancellationToken());
			await requestSeen.p;

			cancelled.cancel();
			await assert.rejects(() => first, isCancellationError);
			await release.complete();

			assert.deepStrictEqual({
				second: await second,
				requestCount: server.requests.length,
			}, {
				second: { data: { repository: { id: 'R1' } }, errors: [], observedAt: 123 },
				requestCount: 1,
			});
			server.assertSatisfied();
		});
	});

	test('shares legacy and buffered GraphQL reads while serializing variables once', async () => {
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<Response>();
		const scheduler = disposables.add(new FakeScheduler({ now: 123 }));
		const requests: RequestInit['body'][] = [];
		const transport = disposables.add(new GitHubTransport(async (_input, init) => {
			requests.push(init?.body);
			void started.complete();
			return response.p;
		}, scheduler));
		const query = 'query Viewer($a: String, $b: Int) { viewer { login } }';
		let serializations = 0;
		const legacy = transport.graphql<{ viewer: { login: string } }>(accountA, 'token-a', 'https://github.example.test/graphql', query, {
			toJSON() { serializations++; return { a: 'value', b: 1 }; },
		}, cancellationToken());
		const buffered = transport.graphqlText(accountA, 'token-a', 'https://github.example.test/graphql', JSON.stringify({ variables: { b: 1, a: 'value' }, query }), cancellationToken());
		await started.p;
		const text = ' { "data" : { "viewer": { "login": "viewer" } }, "errors": [] } ';
		await response.complete(new Response(text));
		const raw = await buffered;
		assert.deepStrictEqual({
			legacy: await legacy, raw: { data: raw.data, status: raw.statusCode, errors: raw.errors, observedAt: raw.observedAt },
			requests, serializations,
		}, {
			legacy: { data: { viewer: { login: 'viewer' } }, errors: [], observedAt: 123 },
			raw: { data: text, status: 200, errors: [], observedAt: 123 },
			requests: [JSON.stringify({ query, variables: { a: 'value', b: 1 } })], serializations: 1,
		});
	});

	for (const operation of ['query { viewer { login } }', 'mutation { updateIssue(input: {}) { clientMutationId } }']) {
		test(`counts GraphQL serialization against the caller deadline: ${operation}`, async () => {
			const scheduler = disposables.add(new FakeScheduler({ now: 1_000 }));
			let calls = 0;
			const transport = disposables.add(new GitHubTransport(async () => { calls++; return Response.json({ data: {} }); }, scheduler));
			await assert.rejects(transport.graphql(accountA, 'token-a', 'https://github.example.test/graphql', operation, {
				toJSON() { scheduler.advanceBy(11); return {}; },
			}, cancellationToken(), undefined, { deadline: 1_010 }), { kind: 'timeout', requestDispatched: false });
			assert.strictEqual(calls, 0);
		});
	}

	test('purges every account cache entry and aborts in-flight work on invalidation', async () => {
		await withServer(async server => {
			const requestSeen = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/one', response: gitHubJsonResponse({ value: 1 }, { etag: '"one"' }) }),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/two', response: gitHubJsonResponse({ value: 2 }, { etag: '"two"' }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/pending',
					assert: async () => requestSeen.complete(),
					waitFor: release.p,
					response: gitHubJsonResponse({ value: 3 }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/one',
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse({ value: 10 }, { etag: '"ten"' }),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/two',
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse({ value: 20 }, { etag: '"twenty"' }),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));
			const one = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/one` };
			const two = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/two` };

			await transport.rest(accountA, 'token-a', one, cancellationToken());
			await transport.rest(accountA, 'token-a', two, cancellationToken());
			const pending = transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/pending` }, cancellationToken());
			await requestSeen.p;

			transport.invalidateAccount(accountA, new Error('credential invalidated'));
			await assert.rejects(() => pending, /credential invalidated/);
			await release.complete();

			const refreshedOne = await transport.rest<{ value: number }>(accountA, 'token-a', one, cancellationToken());
			const refreshedTwo = await transport.rest<{ value: number }>(accountA, 'token-a', two, cancellationToken());

			assert.deepStrictEqual({
				one: refreshedOne.data,
				two: refreshedTwo.data,
				requestCount: server.requests.length,
			}, {
				one: { value: 10 },
				two: { value: 20 },
				requestCount: 5,
			});
			server.assertSatisfied();
		});
	});

	test('starts fresh REST and GraphQL requests after every coalesced waiter cancels', async () => {
		await withServer(async server => {
			const restSeen = new DeferredPromise<void>();
			const releaseRest = new DeferredPromise<void>();
			const graphQLSeen = new DeferredPromise<void>();
			const releaseGraphQL = new DeferredPromise<void>();
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/shared',
					assert: async () => restSeen.complete(),
					waitFor: releaseRest.p,
					response: gitHubJsonResponse({ value: 1 }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/shared', response: gitHubJsonResponse({ value: 2 }) }),
				gitHubGraphQLStep({
					queryIncludes: 'repository',
					assert: async () => graphQLSeen.complete(),
					waitFor: releaseGraphQL.p,
					response: gitHubGraphQLResponse({ repository: { id: 'old' } }),
				}),
				gitHubGraphQLStep({
					queryIncludes: 'repository',
					response: gitHubGraphQLResponse({ repository: { id: 'new' } }),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));
			const restController = disposables.add(new CancellationTokenSource());
			const restRequest = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/shared`, etag: false };
			const firstRest = transport.rest(accountA, 'token-a', restRequest, restController.token);
			await restSeen.p;
			restController.cancel();
			await assert.rejects(() => firstRest, isCancellationError);
			const secondRestPromise = transport.rest<{ value: number }>(accountA, 'token-a', restRequest, cancellationToken());
			await releaseRest.complete();
			const secondRest = await secondRestPromise;

			const graphQLController = disposables.add(new CancellationTokenSource());
			const query = 'query { repository(owner: "o", name: "r") { id } }';
			const firstGraphQL = transport.graphql(accountA, 'token-a', server.graphQlUrl, query, {}, graphQLController.token);
			await graphQLSeen.p;
			graphQLController.cancel();
			await assert.rejects(() => firstGraphQL, isCancellationError);
			const secondGraphQLPromise = transport.graphql<{ repository: { id: string } }>(accountA, 'token-a', server.graphQlUrl, query, {}, cancellationToken());
			await releaseGraphQL.complete();
			const secondGraphQL = await secondGraphQLPromise;

			assert.deepStrictEqual({
				rest: secondRest.data,
				graphQL: secondGraphQL.data,
				requestCount: server.requests.length,
			}, {
				rest: { value: 2 },
				graphQL: { repository: { id: 'new' } },
				requestCount: 4,
			});
			server.assertSatisfied();
		});
	});

	test('does not coalesce an unconditional GET with a conditional revalidation', async () => {
		await withServer(async server => {
			const conditionalSeen = new DeferredPromise<void>();
			const releaseConditional = new DeferredPromise<void>();
			server.enqueue(
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/state', response: gitHubJsonResponse({ value: 1 }, { etag: '"old"' }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/state',
					assert: async request => {
						assert.strictEqual(request.headers['if-none-match'], '"old"');
						await conditionalSeen.complete();
					},
					waitFor: releaseConditional.p,
					response: gitHubNotModifiedResponse(),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/state',
					assert: request => assert.strictEqual(request.headers['if-none-match'], undefined),
					response: gitHubJsonResponse({ value: 2 }, { etag: '"new"' }),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));
			const request = { method: 'GET' as const, url: `${server.apiBaseUrl}/repos/o/r/state` };
			await transport.rest(accountA, 'token-a', request, cancellationToken());

			const conditional = transport.rest<{ value: number }>(accountA, 'token-a', request, cancellationToken());
			await conditionalSeen.p;
			const unconditional = transport.rest<{ value: number }>(accountA, 'token-a', { ...request, unconditional: true }, cancellationToken());
			await releaseConditional.complete();

			assert.deepStrictEqual({
				conditional: (await conditional).data,
				unconditional: (await unconditional).data,
				requestCount: server.requests.length,
			}, {
				conditional: { value: 1 },
				unconditional: { value: 2 },
				requestCount: 3,
			});
			server.assertSatisfied();
		});
	});

	test('a no-redirect request bypasses a learned redirect without changing ordinary reads', async () => {
		const requests: { path: string; etag: string | null }[] = [];
		const transport = disposables.add(new GitHubTransport(async (input, init) => {
			const path = new URL(String(input)).pathname;
			const etag = new Headers(init?.headers).get('If-None-Match');
			requests.push({ path, etag });
			return path === '/alias'
				? new Response(null, { status: 302, headers: { location: '/repos/o/r' } })
				: etag ? new Response(null, { status: 304 }) : Response.json({ value: 1 }, { headers: { etag: '"target"' } });
		}));
		const request = { method: 'GET' as const, url: 'https://github.example.test/alias' };
		await transport.rest(accountA, 'token-a', request, cancellationToken());
		const redirect = await transport.rest(accountA, 'token-a', { ...request, followRedirects: false }, cancellationToken());
		const ordinary = await transport.rest(accountA, 'token-a', request, cancellationToken());
		assert.deepStrictEqual({ requests, redirect: { data: redirect.data, status: redirect.statusCode, url: redirect.redirectUrl }, data: ordinary.data, status: ordinary.statusCode }, {
			requests: [
				{ path: '/alias', etag: null }, { path: '/repos/o/r', etag: null },
				{ path: '/alias', etag: null }, { path: '/repos/o/r', etag: '"target"' },
			],
			redirect: { data: undefined, status: 302, url: 'https://github.example.test/repos/o/r' },
			data: { value: 1 }, status: 304,
		});
	});

	for (const variant of [
		{ name: 'rate-limit resource', options: { rateLimitResource: 'agents' }, expectedData: { value: 2 } },
		{ name: 'response body mode', options: { responseBody: 'none' }, expectedData: undefined },
	] as const) {
		test(`isolates concurrent reads and cached validators by ${variant.name}`, async () => {
			const started = new DeferredPromise<void>();
			const response = new DeferredPromise<Response>();
			const validators: (string | null)[] = [];
			const transport = disposables.add(new GitHubTransport(async (_url, init) => {
				const etag = new Headers(init?.headers).get('If-None-Match');
				validators.push(etag);
				if (validators.length === 1) {
					void started.complete();
					return response.p;
				}
				return etag ? new Response(null, { status: 304 }) : Response.json({ value: 2 }, { headers: { etag: '"other"' } });
			}));
			const request = { method: 'GET' as const, url: 'https://github.example.test/repos/o/r' };
			const ordinary = transport.rest(accountA, 'token-a', request, cancellationToken());
			await started.p;
			const different = transport.rest(accountA, 'token-a', { ...request, ...variant.options }, cancellationToken());
			await response.complete(Response.json({ value: 1 }, { headers: { etag: '"original"' } }));
			const results = await Promise.all([ordinary, different]);
			const revalidated = await transport.rest(accountA, 'token-a', request, cancellationToken());
			assert.deepStrictEqual({
				data: results.map(result => result.data), validators, revalidated: revalidated.data,
			}, {
				data: [{ value: 1 }, variant.expectedData], validators: [null, null, '"original"'], revalidated: { value: 1 },
			});
		});
	}

	test('dispatch callbacks prevent sharing and do not fire for cancelled queued requests', async () => {
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<Response>();
		const dispatched: string[] = [];
		let calls = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			if (++calls === 1) {
				void started.complete();
				return response.p;
			}
			return Response.json({});
		}));
		const request = { method: 'GET' as const, url: 'https://github.example.test/repos/o/r' };
		const first = transport.rest(accountA, 'token-a', { ...request, onDidDispatch: () => dispatched.push('first') }, cancellationToken());
		await started.p;
		const controller = disposables.add(new CancellationTokenSource());
		const cancelled = transport.rest(accountA, 'token-a', { ...request, onDidDispatch: () => dispatched.push('cancelled') }, controller.token);
		const rejected = assert.rejects(cancelled, isCancellationError);
		controller.cancel();
		const last = transport.rest(accountA, 'token-a', { ...request, onDidDispatch: () => dispatched.push('last') }, cancellationToken());
		await response.complete(Response.json({}));
		await Promise.all([first, last, rejected]);
		assert.deepStrictEqual({ calls, dispatched }, { calls: 2, dispatched: ['first', 'last'] });
	});

	for (const [field, code, retryable] of [
		['error_code', 'not_implemented', false],
		['code', 'not_implemented', false],
		['error_code', 'internal_error', true],
		['error_code', 'future_server_error', true],
	] as const) {
		test(`Mission Control transport classifies ${field}=${code} before retrying a 500`, () => runWithFakedTimers({}, async () => {
			const times: number[] = [];
			const transport = disposables.add(new GitHubTransport(async () => {
				times.push(Date.now());
				return Response.json({ [field]: code }, { status: 500 });
			}));
			await assert.rejects(transport.restText(accountA, 'token', {
				method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents',
			}, cancellationToken()), { statusCode: 500 });
			assert.deepStrictEqual({
				attempts: times.length, paced: times.length < 2 || times[1] - times[0] >= 1000 && times[1] - times[0] < 1250,
			}, { attempts: retryable ? 2 : 1, paced: true });
		}));
	}

	for (const header of ['45', 'Thu, 01 Jan 2026 00:00:45 GMT']) {
		test(`Mission Control timeout retries honor Retry-After: ${header}`, () => runWithFakedTimers({ startTime: Date.UTC(2026, 0, 1) }, async () => {
			const times: number[] = [];
			const transport = disposables.add(new GitHubTransport(async () => {
				times.push(Date.now());
				return times.length === 1
					? Response.json({ error_code: 'request_timeout' }, { status: 408, headers: { 'Retry-After': header } })
					: Response.json({ value: 1 });
			}, undefined, undefined, undefined, { requestTimeout: 60_000 }));
			const result = await transport.restText(accountA, 'token', {
				method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents',
			}, cancellationToken());
			assert.deepStrictEqual({ times: times.map(time => time - times[0]), data: result.data }, { times: [0, 45_000], data: '{"value":1}' });
		}));
	}

	for (const api of ['REST', 'GraphQL'] as const) {
		for (const firstFailure of ['fetch', 'server', 'body'] as const) {
			test(`${api} body failures share the retry budget with ${firstFailure} failures`, () => runWithFakedTimers({}, async () => {
				let attempts = 0;
				const streams: ReadableStream<Uint8Array>[] = [];
				const transport = disposables.add(new GitHubTransport(async () => {
					if (++attempts === 1) {
						if (firstFailure === 'fetch') {
							throw new TypeError('Failed to fetch');
						}
						if (firstFailure === 'server') {
							return new Response(null, { status: 503 });
						}
					}
					const stream = new ReadableStream<Uint8Array>({
						start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); },
						pull(controller) { controller.error(new Error('private response content')); },
					}, { highWaterMark: 0 });
					streams.push(stream);
					return new Response(stream, { headers: { etag: '"incomplete"' } });
				}));
				try {
					const pending = api === 'REST'
						? transport.rest(accountA, 'token-a', { method: 'GET', url: 'https://github.example.test/repos/o/r' }, cancellationToken())
						: transport.graphql(accountA, 'token-a', 'https://github.example.test/graphql', 'query { viewer { login } }', {}, cancellationToken());
					await assert.rejects(pending, { name: 'GitHubRequestError', kind: 'network', message: 'GitHub response body failed (codes: unknown)' });
					assert.deepStrictEqual({ attempts, locked: streams.some(stream => stream.locked) }, { attempts: 2, locked: false });
				} finally {
					transport.dispose();
				}
			}));
		}
	}

	test('GraphQL reads recover from a response body failure', () => runWithFakedTimers({}, async () => {
		let attempts = 0;
		const transport = disposables.add(new GitHubTransport(async () => ++attempts === 1
			? new Response(new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('connection lost')) }))
			: Response.json({ data: { viewer: { login: 'octocat' } } })));
		try {
			const result = await transport.graphql(accountA, 'token-a', 'https://github.example.test/graphql', 'query { viewer { login } }', {}, cancellationToken());
			assert.deepStrictEqual({ data: result.data, attempts }, { data: { viewer: { login: 'octocat' } }, attempts: 2 });
		} finally {
			transport.dispose();
		}
	}));

	test('GraphQL mutations do not retry response body failures', async () => {
		let attempts = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			attempts++;
			return new Response(new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('connection lost')) }));
		}));
		await assert.rejects(transport.graphql(accountA, 'token-a', 'https://github.example.test/graphql', 'mutation { updateIssue(input: {}) { clientMutationId } }', {}, cancellationToken()), { kind: 'network' });
		assert.strictEqual(attempts, 1);
	});

	for (const interruption of ['cancellation', 'deadline'] as const) {
		test(`preserves ${interruption} during response body reads`, async () => {
			const scheduler = disposables.add(new FakeScheduler());
			const controller = disposables.add(new CancellationTokenSource());
			const started = new DeferredPromise<void>();
			const cancelled = new DeferredPromise<void>();
			let attempts = 0;
			const stream = new ReadableStream<Uint8Array>({
				pull: () => { void started.complete(); },
				cancel: () => { void cancelled.complete(); },
			}, { highWaterMark: 0 });
			const transport = disposables.add(new GitHubTransport(async () => {
				attempts++;
				return new Response(stream);
			}, scheduler, false, undefined, { requestTimeout: 1_000 }));
			const pending = transport.rest(accountA, 'token-a', { method: 'GET', url: 'https://github.example.test/repos/o/r', coalesce: false }, controller.token);
			const rejected = interruption === 'cancellation'
				? assert.rejects(pending, isCancellationError)
				: assert.rejects(pending, { kind: 'timeout', requestDispatched: true });
			await started.p;
			if (interruption === 'cancellation') {
				controller.cancel();
			} else {
				scheduler.advanceBy(1_000);
			}
			await Promise.all([rejected, cancelled.p]);
			assert.deepStrictEqual({ attempts, locked: stream.locked, timers: scheduler.pendingCount }, { attempts: 1, locked: false, timers: 0 });
		});
	}

	test('keeps response byte limits independent in concurrent and cached reads', async () => {
		const response = new DeferredPromise<void>();
		let calls = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			calls++;
			await response.p;
			return new Response('12345678', { headers: { etag: '"eight-bytes"' } });
		}, undefined, false, undefined, { maximumResponseBytes: 8 }));
		const request: GitHubRestTextRequest = { method: 'GET', url: 'https://github.example.test/repos/o/r', responseBody: 'text' };
		const normal = transport.restText(accountA, 'token', request, cancellationToken());
		const limited = assert.rejects(transport.restText(accountA, 'token', { ...request, maximumResponseBytes: 4 }, cancellationToken()), { kind: 'responseTooLarge' });
		await response.complete();
		const body = (await normal).data;
		await limited;
		await assert.rejects(transport.restText(accountA, 'token', { ...request, maximumResponseBytes: 4 }, cancellationToken()), { kind: 'responseTooLarge' });
		assert.deepStrictEqual({ body, calls }, { body: '12345678', calls: 3 });
	});

	test('a per-request byte limit cannot raise the transport limit', async () => {
		let calls = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			calls++;
			return new Response('12345');
		}, undefined, false, undefined, { maximumResponseBytes: 4 }));
		const request: GitHubRestTextRequest = { method: 'GET', url: 'https://github.example.test/repos/o/r', responseBody: 'text' };
		await assert.rejects(transport.restText(accountA, 'token', { ...request, maximumResponseBytes: 8 }, cancellationToken()), { kind: 'responseTooLarge' });
		for (const maximumResponseBytes of [0, -1, Infinity, 1.5]) {
			await assert.rejects(transport.restText(accountA, 'token', { ...request, maximumResponseBytes }, cancellationToken()), { kind: 'validation' });
		}
		assert.strictEqual(calls, 1);
	});

	for (const kind of ['responseTooLarge', 'malformedResponse'] as const) {
		test(`does not reclassify or retry ${kind} body validation failures`, async () => {
			let attempts = 0;
			const transport = disposables.add(new GitHubTransport(async () => {
				attempts++;
				return new Response(kind === 'responseTooLarge' ? '{"value":123}' : '{');
			}, undefined, false, undefined, { maximumResponseBytes: 8 }));
			await assert.rejects(transport.rest(accountA, 'token-a', { method: 'GET', url: 'https://github.example.test/repos/o/r' }, cancellationToken()), { kind });
			assert.strictEqual(attempts, 1);
		});
	}

	test('body failures honor a cooldown received with the response headers', async () => {
		const scheduler = disposables.add(new FakeScheduler());
		let attempts = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			attempts++;
			return new Response(new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('connection lost')) }), {
				status: 503, headers: { 'retry-after': '2' },
			});
		}, scheduler));
		await assert.rejects(transport.rest(accountA, 'token-a', {
			method: 'GET', url: 'https://github.example.test/agents/tasks', rateLimitResource: 'agents',
		}, cancellationToken()), { kind: 'network' });
		assert.deepStrictEqual({ attempts, delay: transport.rateLimits.getRequestDelay(accountA, 'agents'), timers: scheduler.pendingCount }, {
			attempts: 1, delay: 2_000, timers: 0,
		});
	});

	test('shares rate-limit backoff across requests for an account', async () => {
		await withServer(async server => {
			const scheduler = new FakeScheduler({ now: 1_000 });
			const transport = disposables.add(new GitHubTransport(nodeFetch, scheduler));
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/limited',
					response: gitHubRateLimitResponse({ status: 429, resource: 'core', retryAfterSeconds: 5 }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/after', response: gitHubJsonResponse({ ok: true }) }),
			);

			await assert.rejects(
				() => transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/limited` }, cancellationToken()),
				error => error instanceof GitHubRequestError && error.kind === 'rateLimit',
			);
			let settled = false;
			const after = transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/after` }, cancellationToken()).then(() => settled = true);
			await Promise.resolve();

			scheduler.advanceBy(4_999);
			await Promise.resolve();
			assert.strictEqual(settled, false);
			scheduler.advanceBy(1);
			await after;

			assert.strictEqual(server.requests.length, 2);
			server.assertSatisfied();
		});
	});

	test('parks the account when a secondary rate limit gives no usable retry hint', async () => {
		await withServer(async server => {
			const scheduler = new FakeScheduler({ now: 1_000_000 });
			const transport = disposables.add(new GitHubTransport(nodeFetch, scheduler));
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/unhinted',
					response: gitHubRateLimitResponse({ status: 403, resource: 'core' }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterUnhinted', response: gitHubJsonResponse({ ok: true }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/stale',
					// A secondary limit often reports the primary quota window,
					// which can already have elapsed.
					response: gitHubRateLimitResponse({ status: 403, resource: 'core', resetAt: 1_000 }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterStale', response: gitHubJsonResponse({ ok: true }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/primaryWindow',
					// A secondary limit reports the primary quota window, which
					// is far in the future while that quota is still unspent.
					response: gitHubRateLimitResponse({ status: 403, resource: 'core', resetAt: 4_600_000, remaining: 4_000 }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterPrimaryWindow', response: gitHubJsonResponse({ ok: true }) }),
			);

			const observed: number[] = [];
			for (const [limited, after] of [['unhinted', 'afterUnhinted'], ['stale', 'afterStale'], ['primaryWindow', 'afterPrimaryWindow']]) {
				await assert.rejects(
					() => transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/${limited}` }, cancellationToken()),
					error => error instanceof GitHubRequestError && error.kind === 'rateLimit',
				);
				const startedAt = scheduler.now();
				const pending = transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/${after}` }, cancellationToken());
				await Promise.resolve();
				scheduler.advanceBy(60_000);
				await pending;
				observed.push(scheduler.now() - startedAt);
			}

			assert.deepStrictEqual(observed, [60_000, 60_000, 60_000]);
			server.assertSatisfied();
		});
	});

	test('parks a primary rate limit that GitHub reports as 403 rather than 429', async () => {
		await withServer(async server => {
			const scheduler = new FakeScheduler({ now: 1_000_000 });
			const transport = disposables.add(new GitHubTransport(nodeFetch, scheduler));
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/spentNoReset',
					// Primary exhaustion carries no `retry-after`, and a proxy can
					// strip the reset, leaving nothing to wait on but the floor.
					response: gitHubRateLimitResponse({ status: 403, resource: 'core', remaining: 0, message: 'API rate limit exceeded for user ID 1.' }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterSpentNoReset', response: gitHubJsonResponse({ ok: true }) }),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/spentWithReset',
					response: gitHubRateLimitResponse({ status: 403, resource: 'core', remaining: 0, resetAt: 1_180_000, message: 'API rate limit exceeded for user ID 1.' }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterSpentWithReset', response: gitHubJsonResponse({ ok: true }) }),
			);

			const observed: number[] = [];
			for (const [limited, after] of [['spentNoReset', 'afterSpentNoReset'], ['spentWithReset', 'afterSpentWithReset']]) {
				await assert.rejects(
					() => transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/${limited}` }, cancellationToken()),
					error => error instanceof GitHubRequestError && error.kind === 'rateLimit',
				);
				const startedAt = scheduler.now();
				const pending = transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/${after}` }, cancellationToken());
				await Promise.resolve();
				scheduler.advanceBy(transport.rateLimits.getDelay(accountA, 'core'));
				await pending;
				observed.push(scheduler.now() - startedAt);
			}

			// The floor when nothing usable was given, then the remainder of the
			// absolute reset window (1_180_000) from where the first park left off.
			assert.deepStrictEqual(observed, [60_000, 120_000]);
			server.assertSatisfied();
		});
	});

	test('does not park an authorization failure that merely shares the 403 status', async () => {
		await withServer(async server => {
			const scheduler = new FakeScheduler({ now: 1_000_000 });
			const transport = disposables.add(new GitHubTransport(nodeFetch, scheduler));
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/forbidden',
					response: gitHubJsonResponse({ message: 'Resource not accessible by integration' }, { status: 403 }),
				}),
				gitHubRestStep({ method: 'GET', path: '/repos/o/r/afterForbidden', response: gitHubJsonResponse({ ok: true }) }),
			);

			await assert.rejects(
				() => transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/forbidden` }, cancellationToken()),
				error => error instanceof GitHubRequestError && error.kind === 'authorization',
			);
			const startedAt = scheduler.now();
			await transport.rest(accountA, 'token-a', { method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/afterForbidden` }, cancellationToken());

			// A credential problem must surface at once rather than being parked.
			assert.deepStrictEqual({ waited: scheduler.now() - startedAt, pending: scheduler.pendingCount }, { waited: 0, pending: 0 });
			server.assertSatisfied();
		});
	});

	const primaryErrors = [{ type: 'RATE_LIMIT', code: 'graphql_rate_limit', message: 'API rate limit already exceeded for user ID 1.' }];
	const resourceErrors = [{ type: 'RATE_LIMITED', message: 'Too many requests', path: ['resolveReviewThread'] }];
	const graphQLHeaders = {
		'x-ratelimit-resource': 'graphql',
		'x-ratelimit-limit': '5000',
		'x-ratelimit-remaining': '4999',
		'x-ratelimit-used': '1',
		'x-ratelimit-reset': '4600',
	};
	const graphQLThrottlingCases: {
		readonly name: string;
		readonly errors: readonly GitHubGraphQLError[];
		readonly headers: Readonly<Record<string, string>>;
		readonly data?: object;
		readonly mutation?: boolean;
		readonly remaining?: number;
		readonly delay: number;
	}[] = [
			{
				name: 'resource-local RATE_LIMITED with healthy quota',
				errors: resourceErrors, headers: graphQLHeaders,
				data: { resolveReviewThread: null }, mutation: true, remaining: 4999, delay: 0,
			},
			{
				name: 'cost-exceeds-remaining RATE_LIMITED with points left for cheaper queries',
				errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded for user ID 1.' }],
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '100' }, remaining: 100, delay: 0,
			},
			{
				name: 'unscoped RATE_LIMITED with healthy quota',
				errors: [{ type: 'RATE_LIMITED', message: 'Too many requests' }],
				headers: graphQLHeaders, mutation: true, remaining: 4999, delay: 0,
			},
			{
				name: 'RATE_LIMITED without quota feedback',
				errors: resourceErrors, headers: {}, mutation: true, delay: 0,
			},
			{
				name: 'RATE_LIMITED with malformed quota feedback',
				errors: resourceErrors,
				headers: { 'x-ratelimit-remaining': 'invalid', 'x-ratelimit-reset': 'invalid' },
				data: { rateLimit: { remaining: 'invalid', resetAt: 'invalid' } }, delay: 0,
			},
			{
				name: 'RATE_LIMITED with an empty remaining header',
				errors: resourceErrors, headers: { ...graphQLHeaders, 'x-ratelimit-remaining': ' ' }, delay: 0,
			},
			{
				name: 'RATE_LIMITED with a non-decimal remaining header',
				errors: resourceErrors, headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0x0' }, delay: 0,
			},
			{
				name: 'RATE_LIMITED with malformed data and healthy headers',
				errors: resourceErrors, headers: graphQLHeaders,
				data: { rateLimit: { remaining: 'invalid', resetAt: 'invalid' } }, remaining: 4999, delay: 0,
			},
			{
				name: 'RATE_LIMITED with invalid quota numbers',
				errors: resourceErrors,
				headers: { 'x-ratelimit-remaining': '-1', 'x-ratelimit-reset': 'Infinity' },
				data: { rateLimit: { remaining: -1, limit: 0.5, used: -1 } }, delay: 0,
			},
			{
				name: 'primary RATE_LIMIT with an authoritative reset',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0' }, remaining: 0, delay: 3_600_000,
			},
			{
				name: 'RATE_LIMITED with independently exhausted quota',
				errors: resourceErrors,
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0' }, remaining: 0, delay: 3_600_000,
			},
			{
				name: 'RATE_LIMITED with exhausted quota but no reset',
				errors: resourceErrors, headers: { 'x-ratelimit-remaining': '0' }, remaining: 0, delay: 60_000,
			},
			{
				name: 'primary RATE_LIMIT without quota feedback',
				errors: primaryErrors, headers: {}, remaining: 0, delay: 60_000,
			},
			{
				name: 'primary RATE_LIMIT with malformed feedback',
				errors: primaryErrors,
				headers: { 'x-ratelimit-remaining': 'invalid', 'x-ratelimit-reset': 'invalid', 'retry-after': 'invalid' },
				data: { rateLimit: { remaining: 'invalid', resetAt: 'invalid' } }, remaining: 0, delay: 60_000,
			},
			{
				name: 'primary RATE_LIMIT with a stale reset',
				errors: primaryErrors, headers: { 'x-ratelimit-reset': '1' }, remaining: 0, delay: 60_000,
			},
			{
				name: 'primary RATE_LIMIT with a reset but no remaining header',
				errors: primaryErrors, headers: { 'x-ratelimit-reset': '4600' }, remaining: 0, delay: 3_600_000,
			},
			{
				name: 'primary RATE_LIMIT with partial quota data',
				errors: primaryErrors, headers: graphQLHeaders,
				data: { rateLimit: { remaining: 0 } }, remaining: 0, delay: 3_600_000,
			},
			{
				name: 'RATE_LIMITED with exhausted quota in partial data',
				errors: resourceErrors, headers: graphQLHeaders,
				data: { rateLimit: { remaining: 0 } }, remaining: 0, delay: 3_600_000,
			},
			{
				name: 'primary RATE_LIMIT with Retry-After before the primary reset',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0', 'retry-after': '7' }, remaining: 0, delay: 7_000,
			},
			{
				name: 'primary RATE_LIMIT with HTTP-date Retry-After',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'retry-after': new Date(1_007_000).toUTCString() }, remaining: 0, delay: 7_000,
			},
			{
				name: 'primary RATE_LIMIT with RFC 850 Retry-After',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'retry-after': 'Thursday, 01-Jan-70 00:16:47 GMT' }, remaining: 0, delay: 7_000,
			},
			{
				name: 'primary RATE_LIMIT with UTC asctime Retry-After',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'retry-after': 'Thu Jan  1 00:16:47 1970' }, remaining: 0, delay: 7_000,
			},
			{
				name: 'primary RATE_LIMIT with zero Retry-After',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'retry-after': '0' }, remaining: 0, delay: 60_000,
			},
			{
				name: 'primary RATE_LIMIT with Retry-After beyond the primary reset',
				errors: primaryErrors,
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1060', 'retry-after': '120' }, remaining: 0, delay: 120_000,
			},
			{
				name: 'resource-local RATE_LIMITED with explicit Retry-After',
				errors: resourceErrors,
				headers: { ...graphQLHeaders, 'retry-after': '7' }, remaining: 4999, delay: 7_000,
			},
			...['0x0', ' \t ', '-1', '0.5', '+7', '7e0', '7.0', '0,5', '9007199254740992'].flatMap(retryAfter => [
				{
					name: `exhausted headers ignore malformed Retry-After ${JSON.stringify(retryAfter)}`,
					errors: resourceErrors,
					headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '0', 'retry-after': retryAfter },
					remaining: 0, delay: 3_600_000,
				},
				{
					name: `primary RATE_LIMIT ignores malformed Retry-After ${JSON.stringify(retryAfter)}`,
					errors: primaryErrors,
					headers: { ...graphQLHeaders, 'retry-after': retryAfter },
					remaining: 0, delay: 3_600_000,
				},
				{
					name: `exhausted payload ignores malformed Retry-After ${JSON.stringify(retryAfter)}`,
					errors: resourceErrors,
					headers: { ...graphQLHeaders, 'retry-after': retryAfter },
					data: { rateLimit: { remaining: 0 } },
					remaining: 0, delay: 3_600_000,
				},
				{
					name: `healthy quota ignores malformed Retry-After ${JSON.stringify(retryAfter)}`,
					errors: resourceErrors,
					headers: { ...graphQLHeaders, 'retry-after': retryAfter },
					remaining: 4999, delay: 0,
				},
			]),
		];

	for (const scenario of graphQLThrottlingCases) {
		test(`classifies GraphQL throttling: ${scenario.name}`, async () => {
			const scheduler = disposables.add(new FakeScheduler({ now: 1_000_000 }));
			const dispatchTimes: number[] = [];
			const transport = disposables.add(new GitHubTransport(async () => {
				dispatchTimes.push(scheduler.now());
				assert.ok(dispatchTimes.length <= 2, 'A GraphQL failure must not replay the operation');
				return dispatchTimes.length === 1
					? new Response(JSON.stringify({ data: scenario.data, errors: scenario.errors }), { headers: scenario.headers })
					: new Response('{"data":{"viewer":{"id":"U1"}}}');
			}, scheduler, false, undefined, { requestTimeout: 4_000_000 }));
			const query = scenario.mutation
				? 'mutation { resolveReviewThread(input: { threadId: "T1" }) { thread { id } } }'
				: 'query Limited { viewer { id } rateLimit { limit remaining used resetAt } }';

			const limited = await transport.graphql(accountA, 'token-a', 'https://api.example.test/graphql', query, {}, cancellationToken());
			const remaining = transport.rateLimits.getState(accountA, 'graphql')?.remaining;
			const delay = transport.rateLimits.getDelay(accountA, 'graphql');
			assert.strictEqual(delay, scenario.delay);
			const after = transport.graphql(accountA, 'token-a', 'https://api.example.test/graphql', 'query After { viewer { id } }', {}, cancellationToken());
			scheduler.advanceBy(delay);
			const unrelated = await after;

			assert.deepStrictEqual({
				response: { data: limited.data, errors: limited.errors },
				remaining, delay, dispatchTimes,
				unrelated: unrelated.data,
				pending: scheduler.pendingCount,
			}, {
				response: { data: scenario.data, errors: scenario.errors },
				remaining: scenario.remaining, delay: scenario.delay,
				dispatchTimes: [1_000_000, 1_000_000 + scenario.delay],
				unrelated: { viewer: { id: 'U1' } },
				pending: 0,
			});
		});
	}

	for (const source of ['primary error', 'primary headers', 'secondary error'] as const) {
		for (const locallyThrottled of [false, true]) {
			test(`preserves a GraphQL cooldown from ${source} when an older response reports healthy quota (RATE_LIMITED: ${locallyThrottled})`, async () => {
				const scheduler = disposables.add(new FakeScheduler({ now: 1_000_000 }));
				const started = new DeferredPromise<void>();
				const delayedResponse = new DeferredPromise<Response>();
				let requests = 0;
				const transport = disposables.add(new GitHubTransport(async () => {
					requests++;
					await started.complete();
					return delayedResponse.p;
				}, scheduler));
				const older = transport.graphql(accountA, 'token-a', 'https://api.example.test/graphql', 'query Older { viewer { id } }', {}, cancellationToken());
				await started.p;
				const body = source === 'secondary error' ? '{"message":"You have exceeded a secondary rate limit."}' : JSON.stringify({ errors: primaryErrors });
				transport.rateLimits.updateFromResponse(accountA, new Response(body, {
					status: source === 'secondary error' ? 403 : 200,
					headers: source === 'secondary error'
						? { ...graphQLHeaders, 'retry-after': '5' }
						: { ...graphQLHeaders, 'x-ratelimit-remaining': '0' },
				}), body);
				if (source === 'primary error') {
					transport.rateLimits.markGraphQLRateLimited(accountA);
				}
				const before = transport.rateLimits.getDelay(accountA, 'graphql');
				scheduler.advanceBy(1_000);
				await delayedResponse.complete(new Response(JSON.stringify({
					data: { viewer: { id: 'U1' }, rateLimit: { remaining: 4999, resetAt: new Date(8_200_000).toISOString() } },
					...(locallyThrottled ? { errors: resourceErrors } : {}),
				}), { headers: graphQLHeaders }));
				await older;

				const expected = source === 'secondary error' ? 5_000 : 3_600_000;
				assert.deepStrictEqual({
					before,
					after: transport.rateLimits.getDelay(accountA, 'graphql'),
					core: transport.rateLimits.getDelay(accountA, 'core'),
					requests,
				}, { before: expected, after: expected - 1_000, core: source === 'secondary error' ? 4_000 : 0, requests: 1 });
			});
		}
	}

	for (const type of ['RATE_LIMIT', 'RATE_LIMITED']) {
		test(`GraphQL ${type} with shorter Retry-After does not shorten an existing cooldown`, async () => {
			const scheduler = disposables.add(new FakeScheduler({ now: 1_000_000 }));
			const started = new DeferredPromise<void>();
			const response = new DeferredPromise<Response>();
			const transport = disposables.add(new GitHubTransport(async () => {
				await started.complete();
				return response.p;
			}, scheduler));
			const pending = transport.graphql(accountA, 'token-a', 'https://api.example.test/graphql', 'query { viewer { id } }', {}, cancellationToken());
			await started.p;
			// A Retry-After cooldown while the window's quota is unspent: a spent quota's zero would last as long as its cooldown.
			transport.rateLimits.updateFromResponse(accountA, new Response(null, {
				headers: { ...graphQLHeaders, 'x-ratelimit-remaining': '5000', 'retry-after': '90' },
			}));
			scheduler.advanceBy(1_000);
			await response.complete(new Response(JSON.stringify({ errors: [{ type, message: 'Rate limited' }] }), {
				headers: { ...graphQLHeaders, 'retry-after': '7' },
			}));
			await pending;

			assert.deepStrictEqual({
				delay: transport.rateLimits.getDelay(accountA, 'graphql'),
				remaining: transport.rateLimits.getState(accountA, 'graphql')?.remaining,
			}, { delay: 89_000, remaining: type === 'RATE_LIMIT' ? 0 : 4999 });
		});
	}

	test('does not apply GraphQL primary-rate-limit state to the REST core bucket', async () => {
		await withServer(async server => {
			const scheduler = new FakeScheduler({ now: 1_000 });
			const transport = disposables.add(new GitHubTransport(nodeFetch, scheduler));
			transport.rateLimits.updateFromGraphQL(accountA, {
				remaining: 0,
				resetAt: new Date(61_000).toISOString(),
			});
			const graphQLController = disposables.add(new CancellationTokenSource());
			const blockedGraphQL = transport.graphql(
				accountA,
				'token-a',
				server.graphQlUrl,
				'query { viewer { id } }',
				{},
				graphQLController.token,
			);
			await Promise.resolve();
			server.enqueue(gitHubRestStep({
				method: 'GET',
				path: '/repos/o/r/core',
				response: gitHubJsonResponse({ ok: true }),
			}));

			const response = await transport.rest<{ ok: boolean }>(
				accountA,
				'token-a',
				{ method: 'GET', url: `${server.apiBaseUrl}/repos/o/r/core` },
				cancellationToken(),
			);
			graphQLController.cancel();
			await assert.rejects(() => blockedGraphQL, isCancellationError);

			assert.deepStrictEqual({
				data: response.data,
				pendingDelays: scheduler.pendingCount,
			}, {
				data: { ok: true },
				pendingDelays: 0,
			});
			server.assertSatisfied();
		});
	});

	test('bounds downloads and rejects unsafe redirect targets', async () => {
		await withServer(async server => {
			server.enqueue(
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/log',
					response: gitHubRawResponse('abcdef'),
				}),
				gitHubRestStep({
					method: 'GET',
					path: '/repos/o/r/unsafe',
					response: gitHubRedirectResponse('http://example.invalid/signed-log'),
				}),
			);
			const transport = disposables.add(new GitHubTransport(nodeFetch));

			const bounded = await transport.download(accountA, 'token-a', {
				url: `${server.apiBaseUrl}/repos/o/r/log`,
				maximumBytes: 3,
				timeout: 1_000,
			}, cancellationToken());
			await assert.rejects(
				() => transport.download(accountA, 'token-a', {
					url: `${server.apiBaseUrl}/repos/o/r/unsafe`,
					maximumBytes: 100,
					timeout: 1_000,
				}, cancellationToken()),
				error => error instanceof GitHubRequestError && error.kind === 'authorization',
			);

			assert.deepStrictEqual(bounded, {
				statusCode: 200,
				text: 'abc',
				truncated: true,
				bytesRead: 3,
				sourceUrl: `${server.apiBaseUrl}/repos/o/r/log`,
				contentType: 'application/octet-stream',
			});
			server.assertSatisfied();
		});
	});

	test('preserves byte-prefix semantics and distinguishes EOF from a limit probe', async () => {
		const results: { maximumBytes: number; text: string; truncated: boolean; bytesRead?: number; cancelled: boolean; locked: boolean }[] = [];
		for (const [maximumBytes, chunks] of [
			[3, ['abc']],
			[3, ['ab', 'c', 'd']],
			[0, []],
			[0, ['a']],
			[-1, ['a']],
			[3, ['\u00e9', '\u00e9']],
		] as const) {
			let cancelled = false;
			let chunkIndex = 0;
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					if (chunkIndex < chunks.length) {
						controller.enqueue(new TextEncoder().encode(chunks[chunkIndex++]));
					} else {
						controller.close();
					}
				},
				cancel() { cancelled = true; },
			}, { highWaterMark: 0 });
			const transport = disposables.add(new GitHubTransport(async () => new Response(stream)));
			const result = await transport.download(accountA, 'token-a', {
				url: 'https://api.example.test/log', maximumBytes, timeout: 1_000,
			}, cancellationToken());
			results.push({ maximumBytes, text: result.text, truncated: result.truncated, bytesRead: result.bytesRead, cancelled, locked: stream.locked });
		}
		assert.deepStrictEqual(results, [
			{ maximumBytes: 3, text: 'abc', truncated: false, bytesRead: 3, cancelled: false, locked: false },
			{ maximumBytes: 3, text: 'abc', truncated: true, bytesRead: 3, cancelled: true, locked: false },
			{ maximumBytes: 0, text: '', truncated: false, bytesRead: 0, cancelled: false, locked: false },
			{ maximumBytes: 0, text: '', truncated: true, bytesRead: 0, cancelled: true, locked: false },
			{ maximumBytes: -1, text: '', truncated: true, bytesRead: 0, cancelled: true, locked: false },
			{ maximumBytes: 3, text: '\u00e9\ufffd', truncated: true, bytesRead: 3, cancelled: true, locked: false },
		]);
	});

	for (const abortMode of ['cancel', 'timeout'] as const) {
		test(`releases pending download reads on ${abortMode} even when source cancellation never settles`, async () => {
			const scheduler = disposables.add(new FakeScheduler());
			const controller = disposables.add(new CancellationTokenSource());
			const readStarted = new DeferredPromise<void>();
			let cancelled = false;
			const stream = new ReadableStream<Uint8Array>({
				pull() { void readStarted.complete(); },
				cancel() {
					cancelled = true;
					return new Promise<void>(() => { });
				},
			}, { highWaterMark: 0 });
			const transport = disposables.add(new GitHubTransport(async () => new Response(stream), scheduler));
			const pending = transport.download(accountA, 'token-a', {
				url: 'https://api.example.test/log', maximumBytes: 3, timeout: 30_000,
			}, controller.token);
			const rejected = assert.rejects(pending, error => abortMode === 'cancel'
				? isCancellationError(error)
				: error instanceof GitHubRequestError && error.kind === 'timeout');
			await readStarted.p;
			if (abortMode === 'cancel') {
				controller.cancel();
			} else {
				scheduler.advanceBy(30_000);
			}
			await rejected;
			assert.deepStrictEqual({ cancelled, locked: stream.locked, pendingTimers: scheduler.pendingCount }, {
				cancelled: true, locked: false, pendingTimers: 0,
			});
		});
	}

	test('does not await a hanging source cancellation after capturing the bounded prefix', async () => {
		const scheduler = disposables.add(new FakeScheduler());
		let cancelled = false;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode('abcdef')); },
			cancel() {
				cancelled = true;
				return new Promise<void>(() => { });
			},
		});
		const transport = disposables.add(new GitHubTransport(async () => new Response(stream), scheduler));
		const result = await transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 30_000,
		}, cancellationToken());
		assert.deepStrictEqual({
			text: result.text, truncated: result.truncated, cancelled, locked: stream.locked, pendingTimers: scheduler.pendingCount,
		}, { text: 'abc', truncated: true, cancelled: true, locked: false, pendingTimers: 0 });
	});

	test('sanitizes body read failures and releases the reader and deadline', async () => {
		const scheduler = disposables.add(new FakeScheduler());
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) { controller.error(new Error('private-token https://storage.example.test/log?sig=private')); },
		}, { highWaterMark: 0 });
		const transport = disposables.add(new GitHubTransport(async () => new Response(stream), scheduler));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 30_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError', kind: 'network', message: 'GitHub response body failed (codes: unknown)',
		});
		assert.deepStrictEqual({ locked: stream.locked, pendingTimers: scheduler.pendingCount }, { locked: false, pendingTimers: 0 });
	});

	test('cleans up a body returned after cancellation without reading it', async () => {
		const controller = disposables.add(new CancellationTokenSource());
		let cancelled = false;
		let reads = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull() { reads++; },
			cancel() { cancelled = true; },
		}, { highWaterMark: 0 });
		const transport = disposables.add(new GitHubTransport(async () => {
			controller.cancel();
			return new Response(stream);
		}));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
		}, controller.token), isCancellationError);
		assert.deepStrictEqual({ reads, cancelled, locked: stream.locked }, { reads: 0, cancelled: true, locked: false });
	});

	test('reports source cancellation failures without leaking their content or losing the bounded result', async () => {
		const warnings: string[] = [];
		const logService = disposables.add(new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}());
		const stream = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode('abcdef')); },
			cancel() { throw new Error('private-token https://storage.example.test/log?sig=private'); },
		});
		const transport = disposables.add(new GitHubTransport(async () => new Response(stream), undefined, false, logService));
		const result = await transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
		}, cancellationToken());
		assert.deepStrictEqual({ text: result.text, locked: stream.locked, warnings }, {
			text: 'abc', locked: false, warnings: ['[Request] Failed to cancel a response body'],
		});
	});

	test('cancels discarded redirects before rejecting unsafe, invalid, or missing locations', async () => {
		const results: { cancelled: boolean; requests: number }[] = [];
		for (const location of ['http://external.example.test/log', 'file:///private', 'https://user:password@storage.example.test/log', 'https://[invalid?sig=private', undefined]) {
			let cancelled = false;
			let requests = 0;
			const transport = disposables.add(new GitHubTransport(async () => {
				requests++;
				return new Response(new ReadableStream<Uint8Array>({
					cancel() { cancelled = true; },
				}), { status: 302, headers: location === undefined ? {} : { location } });
			}));
			await assert.rejects(() => transport.download(accountA, 'token-a', {
				url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
			}, cancellationToken()), error => error instanceof GitHubRequestError
				&& error.kind === (location === undefined ? 'malformedResponse' : 'authorization')
				&& !error.message.includes('private') && !error.message.includes('password'));
			results.push({ cancelled, requests });
		}
		assert.deepStrictEqual(results, Array.from({ length: 5 }, () => ({ cancelled: true, requests: 1 })));
	});

	test('cancels redirect bodies and never sends credentials to a storage origin', async () => {
		const requests: { host: string; authenticated: boolean }[] = [];
		let cancelled = 0;
		const transport = disposables.add(new GitHubTransport(async (input, init) => {
			requests.push({ host: new URL(String(input)).host, authenticated: new Headers(init?.headers).has('Authorization') });
			if (requests.length < 3) {
				return new Response(new ReadableStream<Uint8Array>({
					cancel() {
						cancelled++;
						return new Promise<void>(() => { });
					},
				}), {
					status: 302,
					headers: { location: requests.length === 1 ? '/other' : 'https://storage.example.test/log?sig=private' },
				});
			}
			return new Response('ok');
		}));
		const result = await transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
		}, cancellationToken());
		assert.deepStrictEqual({ requests, cancelled, text: result.text }, {
			requests: [
				{ host: 'api.example.test', authenticated: true },
				{ host: 'api.example.test', authenticated: true },
				{ host: 'storage.example.test', authenticated: false },
			],
			cancelled: 2, text: 'ok',
		});
	});

	test('cancels every discarded body when reaching the redirect limit', async () => {
		let cancelled = 0;
		let requests = 0;
		const transport = disposables.add(new GitHubTransport(async () => {
			requests++;
			return new Response(new ReadableStream<Uint8Array>({
				cancel() { cancelled++; },
			}), { status: 302, headers: { location: '/again?sig=private' } });
		}));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError', kind: 'unknown', message: 'GitHub download exceeded the redirect limit',
		});
		assert.deepStrictEqual({ requests, cancelled }, { requests: 6, cancelled: 6 });
	});

	test('discards download error bodies without exposing signed URLs or credentials', async () => {
		let cancelled = false;
		const transport = disposables.add(new GitHubTransport(async () => new Response(new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode('private-token https://storage.example.test/log?sig=private'.repeat(1024))); },
			cancel() { cancelled = true; },
		}), { status: 403, statusText: 'private details' })));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/log', maximumBytes: 3, timeout: 1_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError', kind: 'authorization', statusCode: 403, message: 'GitHub download failed - HTTP 403',
			responseBody: undefined,
		});
		assert.strictEqual(cancelled, true);
	});

	test('reports the failing download hop and nested network codes without signed URLs or credentials', async () => {
		const requests: { host: string; authorization: string | null }[] = [];
		const transport = disposables.add(new GitHubTransport(async (input, init) => {
			requests.push({ host: new URL(String(input)).host, authorization: new Headers(init?.headers).get('Authorization') });
			if (requests.length === 1) {
				return new Response(null, { status: 302, headers: { location: 'https://storage.example.test/private-log?sig=secret-signature' } });
			}
			throw new TypeError('fetch failed for secret-signature', {
				cause: new AggregateError([
					Object.assign(new Error('private-address'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
					Object.assign(new Error('secret-token'), { code: 'ETIMEDOUT' }),
					{ code: 'https://storage.example.test/private-log?sig=secret-signature' },
				]),
			});
		}));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/repos/o/r/log',
			maximumBytes: 100,
			timeout: 1_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError',
			kind: 'network',
			message: 'GitHub download network request failed (host: storage.example.test, redirect: 1, codes: UND_ERR_CONNECT_TIMEOUT, ETIMEDOUT)',
		});
		assert.deepStrictEqual(requests, [
			{ host: 'api.example.test', authorization: 'Bearer token-a' },
			{ host: 'storage.example.test', authorization: null },
		]);
	});

	test('reports initial download failures with a bounded cyclic cause chain', async () => {
		const error = Object.assign(new Error('private details'), { code: 'ENOTFOUND' });
		error.cause = error;
		const transport = disposables.add(new GitHubTransport(async () => { throw error; }));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/repos/o/r/log',
			maximumBytes: 100,
			timeout: 1_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError',
			kind: 'network',
			message: 'GitHub download network request failed (host: api.example.test, redirect: 0, codes: ENOTFOUND)',
		});
	});

	test('reports unknown download network codes without exposing thrown content', async () => {
		const transport = disposables.add(new GitHubTransport(async () => { throw new Error('secret-token'); }));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/repos/o/r/log',
			maximumBytes: 100,
			timeout: 1_000,
		}, cancellationToken()), {
			name: 'GitHubRequestError',
			kind: 'network',
			message: 'GitHub download network request failed (host: api.example.test, redirect: 0, codes: unknown)',
		});
	});

	test('preserves download cancellation instead of reporting a network failure', async () => {
		const controller = disposables.add(new CancellationTokenSource());
		const transport = disposables.add(new GitHubTransport(async () => {
			controller.cancel();
			throw new TypeError('fetch failed');
		}));
		await assert.rejects(() => transport.download(accountA, 'token-a', {
			url: 'https://api.example.test/repos/o/r/log',
			maximumBytes: 100,
			timeout: 1_000,
		}, controller.token), isCancellationError);
	});

});
