/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { IChannel, IChannelServer, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IHeaders, IRequestContext, IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IExtensionGalleryManifest, IExtensionGalleryManifestService } from '../../common/extensionGalleryManifest.js';
import { ExtensionGalleryAuthenticationError, getExtensionGalleryAuthenticationError, requestWithExtensionGalleryAuthorization } from '../../common/extensionGalleryManifestService.js';
import { ExtensionGalleryAuthorizationChannel, ExtensionGalleryManifestIPCService } from '../../common/extensionGalleryManifestServiceIpc.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IRequestService } from '../../../request/common/request.js';
import { RequestChannel, RequestChannelClient } from '../../../request/common/requestIpc.js';

suite('Extension gallery authorization', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const url = 'https://marketplace.example.com/extensionquery';
	const manifest: IExtensionGalleryManifest = { version: '1', resources: [], capabilities: { extensionQuery: {} } };

	function fixture(statuses: number[], responseUrl: string | undefined = url, responseHeaders: IHeaders = {}) {
		let accessToken: string | undefined = 'resource-1';
		const requests: IRequestOptions[] = [];
		const refreshes: { target: string; token: string; wwwAuthenticate?: string }[] = [];
		const rejections: { target: string; token: string; wwwAuthenticate?: string }[] = [];
		let refresh = async () => {
			accessToken = 'resource-2';
			return true;
		};
		const service = new class extends mock<IExtensionGalleryManifestService>() {
			override async getAccessToken(target: string) {
				return new URL(target).origin === new URL(url).origin ? accessToken : undefined;
			}
			override async refreshAccessToken(target: string, token: string, wwwAuthenticate?: string, canRefresh = true) {
				if (!canRefresh) {
					rejections.push({ target, token, wwwAuthenticate });
					accessToken = undefined;
					return false;
				}
				refreshes.push({ target, token, ...(wwwAuthenticate !== undefined ? { wwwAuthenticate } : {}) });
				return refresh();
			}
		}();
		const requestService = new class extends mock<IRequestService>() {
			override async request(options: IRequestOptions): Promise<IRequestContext> {
				requests.push(options);
				return {
					url: responseUrl,
					requestHasAuthorization: !!options.headers?.Authorization,
					res: { statusCode: statuses[Math.min(requests.length - 1, statuses.length - 1)], headers: responseHeaders },
					stream: bufferToStream(VSBuffer.fromString('{}')),
				};
			}
		}();
		return { service, requestService, requests, refreshes, rejections, setToken: (token: string | undefined) => accessToken = token, setRefresh: (fn: () => Promise<boolean>) => refresh = fn };
	}

	test('interprets only a single Bearer challenge and ignores ambiguous instructions', () => {
		const cases: [string | undefined, string | undefined][] = [
			[undefined, undefined],
			['Bearer realm="marketplace", scope="read", resource_metadata="https://marketplace.example.com/metadata"', undefined],
			['Bearer error="invalid_token", error_description="expired, sign in"', 'invalid_token'],
			['Bearer error_description="expired \\"now\\", retry", error="invalid_token"', 'invalid_token'],
			['bEaReR ERROR=invalid_token', 'invalid_token'],
			['Bearer realm = "marketplace", error = "invalid_token"', 'invalid_token'],
			['Bearer error="insufficient_claims", claims="eyJhY2Nlc3NfdG9rZW4iOnt9fQ=="', 'insufficient_claims'],
			['Basic error="invalid_token"', undefined],
			['Bearer error="invalid_token', 'invalid_token'],
			['Bearer error="invalid_token", error="other"', 'other'],
			['Bearer error="invalid_token", ERROR="other"', undefined],
			['Bearer error="invalid_token",', 'invalid_token'],
			['Bearer error="invalid_token" garbage', 'invalid_token" garbage'],
			['Bearer error="invalid_token"\r\nInjected: true', undefined],
			['Bearer error="invalid_token"\nInjected: true', undefined],
			[`Bearer error="invalid_token", error_description="${'x'.repeat(16_384)}"`, undefined],
			['Bearer, error="invalid_token"', 'invalid_token'],
			['Bearer token==, error="invalid_token"', 'invalid_token'],
			['Basic realm="other", Bearer error="invalid_token"', undefined],
			['Bearer error="invalid_token", Bearer error="other"', undefined],
		];
		assert.deepStrictEqual(cases.map(([header]) => getExtensionGalleryAuthenticationError(header)), cases.map(([, expected]) => expected));
	});

	test('forwards repeated case-insensitive challenge headers only after transport proof', async () => {
		const headers = { 'WWW-Authenticate': ['Bearer realm="marketplace"', 'Bearer error="invalid_token"'] };
		const f = fixture([401, 200], url, headers);
		const result = await requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, callSite: 'test' }, CancellationToken.None, true);
		result.stream.destroy();
		assert.deepStrictEqual(f.refreshes, [{ target: url, token: 'resource-1', wwwAuthenticate: headers['WWW-Authenticate'].join(', ') }]);
	});

	test('replays a read-only query once with the replacement token', async () => {
		const f = fixture([401, 200]);
		const headers = Object.freeze({ Accept: 'application/json' });
		const result = await requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, type: 'POST', data: '{}', headers, callSite: 'test' }, CancellationToken.None, true);
		result.stream.destroy();

		assert.deepStrictEqual({
			status: result.res.statusCode,
			requests: f.requests.map(request => ({ type: request.type, data: request.data, authorization: request.headers?.Authorization })),
			refreshes: f.refreshes, headers,
		}, {
			status: 200,
			requests: [{ type: 'POST', data: '{}', authorization: 'Bearer resource-1' }, { type: 'POST', data: '{}', authorization: 'Bearer resource-2' }],
			refreshes: [{ target: url, token: 'resource-1' }], headers: { Accept: 'application/json' },
		});
	});

	test('persistent unauthorized responses do not loop or become empty success', async () => {
		const challenge = 'Bearer error="invalid_token"';
		const f = fixture([401, 401], url, { 'www-authenticate': challenge });
		await assert.rejects(requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, callSite: 'test' }, CancellationToken.None, true), ExtensionGalleryAuthenticationError);
		assert.deepStrictEqual({ requests: f.requests.length, refreshes: f.refreshes.length, rejections: f.rejections }, {
			requests: 2, refreshes: 1, rejections: [{ target: url, token: 'resource-2', wwwAuthenticate: challenge }],
		});
	});

	test('a scope failure after the single replay is surfaced without another refresh', async () => {
		const f = fixture([401, 403], url, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="read"' });
		const result = await requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, callSite: 'test' }, CancellationToken.None, true);
		result.stream.destroy();
		assert.deepStrictEqual({ status: result.res.statusCode, requests: f.requests.length, refreshes: f.refreshes.length }, {
			status: 403, requests: 2, refreshes: 1,
		});
	});

	for (const responseKind of ['foreign origin', 'stripped authorization'] as const) {
		test(`does not trust a replay challenge from ${responseKind}`, async () => {
			const f = fixture([401, 401], url, { 'www-authenticate': 'Bearer error="invalid_token"' });
			const requestService = new class extends mock<IRequestService>() {
				override async request(options: IRequestOptions): Promise<IRequestContext> {
					const context = await f.requestService.request(options);
					return f.requests.length === 1 ? context : {
						...context,
						url: responseKind === 'foreign origin' ? 'https://cdn.example.com/asset' : url,
						requestHasAuthorization: responseKind !== 'stripped authorization',
					};
				}
			}();
			await assert.rejects(requestWithExtensionGalleryAuthorization(requestService, f.service, { url, callSite: 'test' }, CancellationToken.None, true), ExtensionGalleryAuthenticationError);
			assert.deepStrictEqual({ requests: f.requests.length, refreshes: f.refreshes.length, rejections: f.rejections }, {
				requests: 2, refreshes: 1, rejections: [],
			});
		});
	}

	test('statistics writes renew for future requests but are not replayed', async () => {
		const f = fixture([401, 200]);
		await assert.rejects(requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, type: 'POST', callSite: 'test' }, CancellationToken.None, false), ExtensionGalleryAuthenticationError);
		assert.deepStrictEqual({ requests: f.requests.length, refreshes: f.refreshes.length }, { requests: 1, refreshes: 1 });
	});

	for (const scenario of ['anonymous', 'foreign target', 'foreign redirect', 'unknown response URL', 'stripped authorization', 'forbidden'] as const) {
		test(`does not renew for ${scenario}`, async () => {
			const f = fixture([scenario === 'forbidden' ? 403 : 401], scenario === 'foreign redirect' ? 'https://cdn.example.com/asset' : url, { 'www-authenticate': 'Bearer error="invalid_token"' });
			if (scenario === 'anonymous') {
				f.setToken(undefined);
			}
			const target = scenario === 'foreign target' ? 'https://cdn.example.com/asset' : url;
			const requestService = scenario === 'unknown response URL' || scenario === 'stripped authorization' ? new class extends mock<IRequestService>() {
				override async request(): Promise<IRequestContext> {
					return {
						url: scenario === 'stripped authorization' ? url : undefined,
						requestHasAuthorization: false,
						res: { statusCode: 401, headers: {} }, stream: bufferToStream(VSBuffer.fromString('')),
					};
				}
			}() : f.requestService;
			const result = await requestWithExtensionGalleryAuthorization(requestService, f.service, { url: target, callSite: 'test' }, CancellationToken.None, true);
			result.stream.destroy();
			assert.deepStrictEqual({ status: result.res.statusCode, refreshes: f.refreshes.length }, { status: scenario === 'forbidden' ? 403 : 401, refreshes: 0 });
		});
	}

	test('request IPC preserves the final URL before checking a redirected 401', async () => {
		const f = fixture([401], 'https://cdn.example.com/asset');
		const server = new RequestChannel(f.requestService);
		const client = new RequestChannelClient({
			call: <T>(command: string, args?: unknown, token?: CancellationToken): Promise<T> => server.call('client', command, args, token),
			listen: <T>() => Event.None as Event<T>,
		});
		const result = await requestWithExtensionGalleryAuthorization(client, f.service, { url, callSite: 'test' }, CancellationToken.None, true);
		result.stream.destroy();
		assert.deepStrictEqual({ finalUrl: result.url, refreshes: f.refreshes.length, requests: f.requests.length }, {
			finalUrl: 'https://cdn.example.com/asset', refreshes: 0, requests: 1,
		});
	});

	test('does not replay when renewal cannot replace the token', async () => {
		const f = fixture([401, 200]);
		f.setRefresh(async () => true);
		await assert.rejects(requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, callSite: 'test' }, CancellationToken.None, true), ExtensionGalleryAuthenticationError);
		assert.strictEqual(f.requests.length, 1);
	});

	test('cancelling one request does not wait for or cancel shared renewal', async () => {
		const f = fixture([401, 200]);
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<boolean>();
		f.setRefresh(() => { started.complete(); return pending.p; });
		const source = store.add(new CancellationTokenSource());
		const request = requestWithExtensionGalleryAuthorization(f.requestService, f.service, { url, callSite: 'test' }, source.token, true);
		await started.p;
		source.cancel();
		await assert.rejects(request, isCancellationError);
		await pending.complete(false);
		assert.strictEqual(f.requests.length, 1);
	});

	function replica(authority: IExtensionGalleryManifestService) {
		let receiver!: IServerChannel<string>;
		const server: IChannelServer<string> = { registerChannel: (_name, channel) => receiver = channel };
		const authorizationChannel = new ExtensionGalleryAuthorizationChannel(authority);
		let connected = true;
		const routed: string[] = [];
		const service = store.add(new ExtensionGalleryManifestIPCService(server, context => connected ? {
			call: <T>(command: string, args?: { targetUrl?: unknown; accessToken?: unknown }) => {
				routed.push(context);
				return authorizationChannel.call<T>('replica', command, args);
			},
			listen: <T>() => Event.None as Event<T>,
		} satisfies IChannel : undefined, new NullLogService(), { _serviceBrand: undefined, ...product }));
		return {
			service, routed,
			publish: (catalog: IExtensionGalleryManifest | null, token: string | undefined, owner = 'window-1') =>
				receiver.call<void>(owner, 'setExtensionGalleryManifest', [catalog, token, 'https://marketplace.example.com']),
			disconnect: () => connected = false,
		};
	}

	test('replicas install token-only snapshots without manifest/status notifications', async () => {
		const f = fixture([200]);
		const r = replica(f.service);
		await r.publish(manifest, 'resource-1');
		let catalogs = 0;
		let statuses = 0;
		store.add(r.service.onDidChangeExtensionGalleryManifest(() => catalogs++));
		store.add(r.service.onDidChangeExtensionGalleryManifestStatus(() => statuses++));
		await r.publish({ ...manifest }, 'resource-2');

		assert.deepStrictEqual({ catalogs, statuses, token: await r.service.getAccessToken(url) }, { catalogs: 0, statuses: 0, token: 'resource-2' });
		await r.publish({ ...manifest, version: '2' }, 'resource-2');
		await r.publish(null, 'must-not-survive');
		assert.deepStrictEqual({ catalogs, statuses, token: await r.service.getAccessToken(url) }, { catalogs: 2, statuses: 1, token: undefined });
	});

	test('replicas route renewal to the latest snapshot owner and handle disconnection', async () => {
		const f = fixture([200]);
		const r = replica(f.service);
		await r.publish(manifest, 'resource-1');
		await r.publish(manifest, 'resource-1', 'window-2');
		const renewed = await r.service.refreshAccessToken(url, 'resource-1');
		const foreign = await r.service.refreshAccessToken('https://cdn.example.com/asset', 'resource-1');
		r.disconnect();
		const disconnected = await r.service.refreshAccessToken(url, 'resource-1');
		assert.deepStrictEqual({ renewed, foreign, disconnected, owners: r.routed }, { renewed: true, foreign: false, disconnected: false, owners: ['window-2'] });
	});

	test('replicas forward the challenge to the snapshot owner and validate its IPC type', async () => {
		const f = fixture([200]);
		const r = replica(f.service);
		await r.publish(manifest, 'resource-1');
		const challenge = 'Bearer error="invalid_token"';
		await r.service.refreshAccessToken(url, 'resource-1', challenge);
		const channel = new ExtensionGalleryAuthorizationChannel(f.service);
		await assert.rejects(channel.call('replica', 'refreshAccessToken', { targetUrl: url, accessToken: 'resource-1', wwwAuthenticate: ['invalid'] }), /Invalid marketplace authorization request/);
		assert.deepStrictEqual(f.refreshes, [{ target: url, token: 'resource-1', wwwAuthenticate: challenge }]);
	});
});
