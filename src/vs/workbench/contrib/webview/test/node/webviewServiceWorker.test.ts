/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { Barrier, raceTimeout, timeout } from '../../../../../base/common/async.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { join, resolve } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';

suite('Webview service worker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function readWorkerSource(): string {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		return readFileSync(join(sourceDir, '../../browser/pre/service-worker.js'), 'utf8');
	}

	test('removes only resource caches from older versions on activation', async () => {
		const currentCache = 'vscode-resource-cache-7';
		const newerCache = 'vscode-resource-cache-8';
		const cacheNames = new Set([
			'vscode-resource-cache-1',
			'vscode-resource-cache-6',
			currentCache,
			newerCache,
			'extension-cache',
			'vscode-resource-cache-custom',
		]);
		const claims = await startWorker(undefined, {
			keys: async () => [...cacheNames],
			delete: async name => cacheNames.delete(name),
		}).activate();

		assert.deepStrictEqual({ caches: [...cacheNames], claims }, {
			caches: [currentCache, newerCache, 'extension-cache', 'vscode-resource-cache-custom'],
			claims: 1,
		});
	});

	for (const failure of ['keys', 'delete']) {
		test(`claims clients when cache ${failure} fails`, async () => {
			const claims = await startWorker(undefined, {
				keys: async () => {
					if (failure === 'keys') {
						throw new Error('Cache storage is unavailable');
					}
					return ['vscode-resource-cache-1'];
				},
				delete: async () => { throw new Error('Cache storage is unavailable'); },
			}).activate();

			assert.strictEqual(claims, 1);
		});
	}

	interface ResourceRequest {
		readonly id: number;
		readonly path: string;
		readonly query: string;
		readonly ifNoneMatch?: string | null;
		readonly range?: { start: number; end?: number };
	}

	interface TestWebview {
		/** The resource requests that the worker sent to the outer frame of the webview. */
		readonly requests: readonly ResourceRequest[];
		whenRequested(count: number): Promise<readonly ResourceRequest[]>;
		fetch(path: string, init?: RequestInit): Promise<Response>;
		remove(): void;
	}

	function createResourceCache() {
		const entries = new Map<string, Response>();
		return {
			keys: async (request?: Request) => [...entries.keys()].filter(url => !request || url === request.url).map(url => new Request(url)),
			match: async (request: Request) => entries.get(request.url)?.clone(),
			delete: async (request: Request) => entries.delete(request.url),
			put: async (request: Request, response: Response) => {
				const body = await response.arrayBuffer();
				entries.delete(request.url);
				entries.set(request.url, new Response(body, response));
			},
		};
	}

	/**
	 * Runs the whole worker as on Electron, where at most 32 resource requests
	 * wait for the host at a time.
	 */
	function startWorker(cache = createResourceCache(), storage?: Pick<CacheStorage, 'keys' | 'delete'>) {
		const origin = 'vscode-webview://webview-origin';
		const location = new URL(`${origin}/service-worker.js?vscode-resource-base-authority=vscode-resource.vscode-cdn.net&remoteAuthority=&platform=electron`);
		const listeners = new Map<string, (event: object) => void>();
		const clients = new Set<{ readonly id: string; readonly url: string; readonly type: 'window'; postMessage(message: ResourceRequest): void }>();
		let claims = 0;
		const self = {
			location,
			addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
			clients: {
				claim: async () => { claims++; },
				get: async (id: string) => [...clients].find(client => client.id === id),
				matchAll: async (options?: { type?: string }) => options?.type === 'worker' || options?.type === 'sharedworker' ? [] : [...clients],
			},
		};
		const caches = { ...storage, open: async () => cache };
		const quietConsole = { log: () => { }, error: () => { }, warn: () => { } };
		new Function('self', 'location', 'caches', 'console', 'performance', readWorkerSource())(self, location, caches, quietConsole, { mark: () => { } });

		const dispatch = (type: string, event: object) => listeners.get(type)?.(event);
		const message = (channel: string, data: object) => dispatch('message', { source: {}, data: { channel, data }, waitUntil: () => { } });
		const writes: Promise<void>[] = [];

		return {
			async activate() {
				let activation: Promise<void> | undefined;
				dispatch('activate', { waitUntil: (value: Promise<void>) => activation = value });
				assert.ok(activation);
				await activation;
				return claims;
			},
			finishWrites: () => Promise.all(writes.splice(0)),
			addWebview(id: string, onRequest?: (request: ResourceRequest) => void): TestWebview {
				const requests: ResourceRequest[] = [];
				let onDidRequest = () => { };
				const outerFrame = {
					id: `${id}-outer`,
					url: `${origin}/index.html?id=${id}`,
					type: 'window' as const,
					postMessage: (message: ResourceRequest) => {
						requests.push(message);
						onDidRequest();
						onRequest?.(message);
					},
				};
				const innerFrame = { id: `${id}-inner`, url: `${origin}/fake.html?id=${id}`, type: 'window' as const, postMessage: () => { } };
				clients.add(outerFrame);
				clients.add(innerFrame);
				return {
					requests,
					whenRequested: async count => {
						while (requests.length < count) {
							await new Promise<void>(callback => onDidRequest = callback);
						}
						return requests.slice(0, count);
					},
					fetch: (path, init) => {
						let response: Promise<Response> | undefined;
						dispatch('fetch', {
							request: new Request(`https://file+.vscode-resource.vscode-cdn.net${path}`, init),
							clientId: innerFrame.id,
							respondWith: (value: Promise<Response>) => { response = value; },
							waitUntil: (value: Promise<void>) => writes.push(value),
						});
						assert.ok(response);
						return response;
					},
					remove: () => {
						clients.delete(outerFrame);
						clients.delete(innerFrame);
					},
				};
			},
			answer(request: ResourceRequest, status: 200 | 206 | 304 | 401 | 404, options?: { etag?: string; range?: string; stream?: ReadableStream<Uint8Array> }): void {
				message('did-load-resource', {
					id: request.id, path: request.path, status, mime: 'text/javascript',
					stream: status === 200 ? new Blob(['content']).stream() : undefined,
					...options,
				});
			},
			chunk: (id: number, data: Uint8Array) => message('did-load-resource-chunk', { id, data }),
			end: (id: number) => message('did-load-resource-end', { id }),
		};
	}

	test('bounds query variants across restarts, replacements at capacity and concurrent writes', async () => {
		const cache = createResourceCache();
		const first = startWorker(cache);
		const original = first.addWebview('original', request => first.answer(request, 200, { etag: 'original' }));
		const path = (i: number) => `/style.css?t=${i}`;
		for (let i = 0; i < 64; i++) {
			await (await original.fetch(path(i))).text();
			await first.finishWrites();
		}

		const restarted = startWorker(cache);
		const other = restarted.addWebview('other', request => restarted.answer(request, 200, { etag: 'changed' }));
		await (await other.fetch(path(10))).text();
		await restarted.finishWrites();
		const keysAfterReplacement = await cache.keys();
		const replaced = keysAfterReplacement.find(key => key.url.endsWith(path(10)))!;
		assert.deepStrictEqual([
			other.requests[0].ifNoneMatch, keysAfterReplacement.length, (await cache.match(replaced))?.headers.get('ETag'),
		], ['original', 64, 'changed']);

		await Promise.all([64, 65].map(async i => (await other.fetch(path(i))).text()));
		await restarted.finishWrites();
		const retained = (await cache.keys()).map(key => Number(new URL(key.url).searchParams.get('t')));
		assert.deepStrictEqual(retained.sort((a, b) => a - b), Array.from({ length: 64 }, (_, i) => i + 2));
	});

	test('revalidates before serving a cached body and bypasses the cache for ranges', async () => {
		const worker = startWorker();
		let status: 200 | 304 | 401 = 200;
		const view = worker.addWebview('view', request => worker.answer(request, request.range ? 206 : status, {
			etag: 'tag',
			stream: new Blob([request.range ? 'p' : 'complete']).stream(),
			range: request.range ? 'bytes 0-0/8' : undefined,
		}));
		const path = '/resource?version=1';
		await (await view.fetch(path)).text();
		await worker.finishWrites();
		status = 304;
		const validated = await view.fetch(path);
		status = 401;
		const denied = await view.fetch(path);
		const partial = await view.fetch(path, { headers: { Range: 'bytes=0-0' } });
		assert.deepStrictEqual({
			validated: await validated.text(), denied: denied.status, range: [partial.status, await partial.text()],
			validators: view.requests.map(request => request.ifNoneMatch),
			rangeWrites: (await worker.finishWrites()).length,
		}, { validated: 'complete', denied: 401, range: [206, 'p'], validators: [undefined, 'tag', 'tag', undefined], rangeWrites: 0 });
	});

	test('streams chunk messages immediately and caches only complete bodies at or below the byte limit', async () => {
		const cache = createResourceCache();
		const worker = startWorker(cache);
		const view = worker.addWebview('view', request => worker.answer(request, 200, { etag: 'tag', stream: undefined }));
		const limit = 1024 * 1024;
		for (const extra of [0, 1]) {
			const reader = (await view.fetch(`/size-${extra}`)).body!.getReader();
			const { id } = view.requests[extra];
			worker.chunk(id, new Uint8Array(limit));
			assert.strictEqual((await reader.read()).value?.byteLength, limit);
			if (extra) {
				worker.chunk(id, new Uint8Array([42]));
				assert.deepStrictEqual((await reader.read()).value, new Uint8Array([42]));
			}
			worker.end(id);
			assert.ok((await reader.read()).done);
			await worker.finishWrites();
		}
		const keys = await cache.keys();
		assert.deepStrictEqual(await Promise.all(keys.map(async key => [
			new URL(key.url).pathname, (await (await cache.match(key))!.arrayBuffer()).byteLength,
		])), [['/size-0', limit]]);
	});

	test('failed cache writes release Electron body slots without failing the response', async () => {
		const worker = startWorker({
			...createResourceCache(),
			put: async () => { throw new Error('Quota exceeded'); },
		});
		const view = worker.addWebview('view', request => worker.answer(request, 200, { etag: 'tag' }));
		const texts = await Promise.all(Array.from({ length: 33 }, async (_, i) => (await view.fetch(`/${i}`)).text()));
		assert.deepStrictEqual([texts.length, [...new Set(texts)], (await worker.finishWrites()).length], [33, ['content'], 33]);
	});

	test('slow cache storage does not hold up resource loads or accumulate unbounded writes', async () => {
		const cache = createResourceCache();
		const writing = new Barrier();
		const resume = new Barrier();
		const worker = startWorker({
			...cache,
			put: async (request, response) => {
				writing.open();
				await resume.wait();
				await cache.put(request, response);
			},
		});
		const view = worker.addWebview('view', request => worker.answer(request, 200, { etag: 'tag' }));
		await (await view.fetch('/first')).text();
		await writing.wait();

		const otherWorker = startWorker(cache);
		const otherView = otherWorker.addWebview('other', request => otherWorker.answer(request, 200, { etag: 'tag' }));
		const loads = (async () => {
			await (await otherView.fetch('/other-scope')).text();
			await otherWorker.finishWrites();
			return Promise.all(Array.from({ length: 65 }, async (_, i) => (await view.fetch(`/${i}`)).text()));
		})();
		try {
			const texts = await raceTimeout(loads, 3000);
			assert.ok(texts, 'responses and the other worker must not wait for storage');
			assert.deepStrictEqual([...new Set(texts)], ['content']);
		} finally {
			resume.open();
			await loads;
			await worker.finishWrites();
		}
		const keys = await cache.keys();
		assert.deepStrictEqual([keys.length, keys.some(key => key.url.endsWith('/other-scope')), keys.some(key => key.url.endsWith('/first'))], [64, false, true]);
	});

	test('stops waiting for the host once the frames a request was sent to are removed', () => runWithFakedTimers({}, async () => {
		const worker = startWorker();
		const removedWebview = worker.addWebview('removed');
		const otherWebview = worker.addWebview('other');

		// The requests of the removed webview take all slots, so the request of the other webview waits
		const responsesForRemovedWebview = Array.from({ length: 32 }, (_, i) => removedWebview.fetch(`/${i}.js`));
		await removedWebview.whenRequested(32);
		const responseForOtherWebview = otherWebview.fetch('/other.js');
		removedWebview.remove();

		const [requestOfOtherWebview] = await otherWebview.whenRequested(1);
		const msUntilOtherWebviewIsAsked = Date.now();
		worker.answer(requestOfOtherWebview, 200);

		assert.deepStrictEqual({
			statusesForRemovedWebview: [...new Set((await Promise.all(responsesForRemovedWebview)).map(response => response.status))],
			msUntilOtherWebviewIsAsked,
			statusForOtherWebview: (await responseForOtherWebview).status,
		}, {
			statusesForRemovedWebview: [404],
			msUntilOtherWebviewIsAsked: 250,
			statusForOtherWebview: 200,
		});
	}));

	test('does not send the requests of a webview that was removed while they waited for a slot', () => runWithFakedTimers({}, async () => {
		const worker = startWorker();
		const busyWebview = worker.addWebview('busy');
		const removedWebview = worker.addWebview('removed');

		const responsesForBusyWebview = Array.from({ length: 32 }, (_, i) => busyWebview.fetch(`/${i}.js`));
		const [firstRequestOfBusyWebview] = await busyWebview.whenRequested(32);
		const responseForRemovedWebview = removedWebview.fetch('/removed.js');
		await timeout(0); // The request now waits for a slot
		removedWebview.remove();
		worker.answer(firstRequestOfBusyWebview, 404);
		const statusForRemovedWebview = (await responseForRemovedWebview).status;

		// The slot that the request got must be free again
		responsesForBusyWebview.push(busyWebview.fetch('/next.js'));
		await busyWebview.whenRequested(33);
		const msUntilNextRequestIsSent = Date.now();

		assert.deepStrictEqual({
			requestsSentToRemovedWebview: removedWebview.requests.length,
			statusForRemovedWebview,
			msUntilNextRequestIsSent,
		}, {
			requestsSentToRemovedWebview: 0,
			statusForRemovedWebview: 404,
			msUntilNextRequestIsSent: 0,
		});

		for (const request of busyWebview.requests.slice(1)) {
			worker.answer(request, 404);
		}
		await Promise.all(responsesForBusyWebview);
	}));
});
