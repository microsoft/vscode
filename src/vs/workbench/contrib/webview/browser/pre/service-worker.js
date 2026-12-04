/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
//@ts-check
/// <reference lib="webworker" />

/** @type {ServiceWorkerGlobalScope} */
const sw = /** @type {any} */ (self);

const VERSION = 8;

const maxActiveHostResourceResponseBodies = 32;

const resourceCacheName = `vscode-resource-cache-${VERSION}`;
const resourceCacheLimits = { entries: 64, bytes: 64 * 1024 * 1024 };
// Keep the measured body size on the stored key so eviction never has to open cached bodies.
const resourceCacheSizeHeader = 'X-VSCode-Resource-Size';

const rootPath = sw.location.pathname.replace(/\/service-worker.js$/, '');

const searchParams = new URL(location.toString()).searchParams;

const remoteAuthority = searchParams.get('remoteAuthority');
const shouldLimitHostResourceResponseBodies = searchParams.get('platform') === 'electron';

/**
 * Origin used for resources
 */
const resourceBaseAuthority = searchParams.get('vscode-resource-base-authority');

/**
 * @param {string} name
 * @param {Record<string, string>} [options]
 */
const perfMark = (name, options = {}) => {
	performance.mark(`webview/service-worker/${name}`, {
		detail: {
			...options
		}
	});
};

perfMark('scriptStart');

/** @type {number} */
const resolveTimeout = 30_000;

/**
 * How often requests that hold a host resource slot check whether the frames
 * they were sent to still exist.
 * @type {number}
 */
const removedClientCheckInterval = 250;


/**
 * @template T
 * @typedef {{ status: 'ok', value: T } | { status: 'timeout' } | { status: 'cancelled' }} RequestStoreResult
 */


/**
 * @template T
 * @typedef {{ resolve: (x: RequestStoreResult<T>) => void, promise: Promise<RequestStoreResult<T>> }} RequestStoreEntry
 */


/**
 * @template T
 */
class RequestStore {
	constructor() {
		/** @type {Map<number, RequestStoreEntry<T>>} */
		this.map = new Map();
		/** @type {number} */
		this.requestPool = 0;
	}

	/**
	 * @returns {{ requestId: number, promise: Promise<RequestStoreResult<T>> }}
	 */
	create() {
		const requestId = ++this.requestPool;

		/** @type {(x: RequestStoreResult<T>) => void} */
		let resolve;
		const promise = new Promise(r => resolve = r);

		/** @type {RequestStoreEntry<T>} */
		const entry = { resolve, promise };
		this.map.set(requestId, entry);

		const dispose = () => {
			clearTimeout(timeout);
			const existingEntry = this.map.get(requestId);
			if (existingEntry === entry) {
				existingEntry.resolve({ status: 'timeout' });
				this.map.delete(requestId);
			}
		};
		const timeout = setTimeout(dispose, resolveTimeout);
		return { requestId, promise };
	}

	/**
	 * @param {number} requestId
	 * @param {T} result
	 * @returns {boolean}
	 */
	resolve(requestId, result) {
		const entry = this.map.get(requestId);
		if (!entry) {
			return false;
		}
		entry.resolve({ status: 'ok', value: result });
		this.map.delete(requestId);
		return true;
	}

	/**
	 * Stops waiting for the result of a request.
	 *
	 * @param {number} requestId
	 */
	cancel(requestId) {
		const entry = this.map.get(requestId);
		if (entry) {
			entry.resolve({ status: 'cancelled' });
			this.map.delete(requestId);
		}
	}
}

/**
 * Notices when clients are removed. Service workers get no event for that, so
 * this lists the clients on an interval, but only while something is watched.
 */
class ClientRemovalWatcher {
	/**
	 * @param {number} checkInterval
	 */
	constructor(checkInterval) {
		this.checkInterval = checkInterval;
		/** @type {Set<{ readonly clientIds: readonly string[], readonly onRemoved: () => void }>} */
		this.watches = new Set();
		this.isCheckScheduled = false;
	}

	/**
	 * Calls `onRemoved` once none of the given clients exists anymore.
	 *
	 * @param {readonly string[]} clientIds
	 * @param {() => void} onRemoved
	 * @returns {() => void} A function that stops watching.
	 */
	watch(clientIds, onRemoved) {
		const watch = { clientIds, onRemoved };
		this.watches.add(watch);
		this.scheduleCheck();
		return () => {
			this.watches.delete(watch);
		};
	}

	scheduleCheck() {
		if (this.isCheckScheduled || !this.watches.size) {
			return;
		}

		this.isCheckScheduled = true;
		setTimeout(async () => {
			try {
				await this.check();
			} finally {
				this.isCheckScheduled = false;
				this.scheduleCheck();
			}
		}, this.checkInterval);
	}

	async check() {
		// Only check the watches that exist before listing the clients: clients
		// added after that may be missing from the list.
		const watches = [...this.watches];
		if (!watches.length) {
			return;
		}

		/** @type {Set<string>} */
		let existingClientIds;
		try {
			const clients = await sw.clients.matchAll({ includeUncontrolled: true });
			existingClientIds = new Set(clients.map(client => client.id));
		} catch {
			return; // Check again after the next interval
		}

		for (const watch of watches) {
			if (this.watches.has(watch) && !watch.clientIds.some(clientId => existingClientIds.has(clientId))) {
				this.watches.delete(watch);
				watch.onRemoved();
			}
		}
	}
}

class AsyncSemaphore {
	/**
	 * @param {number} maxConcurrency
	 */
	constructor(maxConcurrency) {
		this.maxConcurrency = maxConcurrency;
		this.activeCount = 0;
		/** @type {Array<(release: () => void) => void>} */
		this.waiters = [];
	}

	/**
	 * @returns {Promise<() => void>}
	 */
	acquire() {
		if (this.activeCount < this.maxConcurrency && this.waiters.length === 0) {
			this.activeCount++;
			return Promise.resolve(this.createReleaser());
		}

		return new Promise(resolve => this.waiters.push(resolve));
	}

	/**
	 * @returns {() => void}
	 */
	createReleaser() {
		let released = false;
		return () => {
			if (released) {
				return;
			}
			released = true;

			const waiter = this.waiters.shift();
			if (waiter) {
				waiter(this.createReleaser());
			} else {
				this.activeCount--;
			}
		};
	}
}

/**
 * @param {() => void} release
 * @param {number} pendingCount
 * @returns {() => void}
 */
function createJoinedFinalizer(release, pendingCount) {
	let remaining = pendingCount;
	let finished = false;
	return () => {
		if (finished) {
			return;
		}

		remaining--;
		if (remaining === 0) {
			finished = true;
			release();
		}
	};
}

/**
 * @param {ReadableStream<Uint8Array>} stream
 * @param {() => void} onDidFinish
 * @returns {ReadableStream<Uint8Array>}
 */
function trackReadableStreamLifetime(stream, onDidFinish) {
	const reader = stream.getReader();
	let finished = false;
	const finish = () => {
		if (finished) {
			return;
		}
		finished = true;
		onDidFinish();
	};

	return new ReadableStream({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					finish();
					controller.close();
					return;
				}

				controller.enqueue(value);
			} catch (error) {
				finish();
				throw error;
			}
		},
		cancel(reason) {
			const cancellation = reader.cancel(reason).catch(() => undefined);
			if (shouldLimitHostResourceResponseBodies) {
				return cancellation.finally(finish);
			}
			finish();
			return cancellation;
		}
	});
}

/**
 * @param {Request} request
 * @param {Record<string, string>} headers
 * @param {ReadableStream<Uint8Array>} stream
 * @param {() => void} releaseBody
 */
async function cacheResource(request, headers, stream, releaseBody) {
	let bytes = 0;
	let fits = true;
	const limitedStream = stream.pipeThrough(new TransformStream({
		transform(chunk, controller) {
			if (pendingResourceCacheBytes + chunk.byteLength > resourceCacheLimits.bytes) {
				fits = false;
				controller.terminate(); // Cancel only the cache branch of the tee.
			} else {
				bytes += chunk.byteLength;
				pendingResourceCacheBytes += chunk.byteLength;
				controller.enqueue(chunk);
			}
		}
	}));
	try {
		const body = await new Response(limitedStream).blob().finally(releaseBody);
		if (fits) {
			await putCacheEntry(request, headers, body);
		}
	} finally {
		pendingResourceCacheBytes -= bytes;
	}
}

/**
 * @param {Request} request
 * @param {Record<string, string>} headers
 * @param {Blob} body
 */
async function putCacheEntry(request, headers, body) {
	const release = await resourceCacheWriter.acquire();
	try {
		// Different worker scopes can share this origin. Never wait for another scope or frame.
		await navigator.locks.request(resourceCacheName, { ifAvailable: true }, async lock => {
			if (!lock) {
				return;
			}
			const cache = await caches.open(resourceCacheName);
			const [replaced] = await cache.keys(request);
			const keys = await cache.keys();
			let bytes = body.size;
			let entries = 1;
			// Cache.keys() is in insertion order. Keep the newest suffix that fits with the new body.
			for (let i = keys.length - 1; i >= 0; i--) {
				const key = keys[i];
				if (key.url === replaced?.url) {
					continue;
				}
				const size = Number(key.headers.get(resourceCacheSizeHeader) ?? Infinity);
				bytes += Number.isSafeInteger(size) && size >= 0 ? size : Infinity;
				if (++entries > resourceCacheLimits.entries || bytes > resourceCacheLimits.bytes) {
					await cache.delete(key);
				}
			}
			// A no-cors request's headers cannot be extended; only change the mode of the stored key.
			const key = new Request(request, request.mode === 'no-cors' ? { mode: 'cors' } : undefined);
			key.headers.set(resourceCacheSizeHeader, String(body.size));
			await cache.put(key, new Response(body, { headers }));
		});
	} finally {
		release();
	}
}

/**
 * Map of requested paths to responses.
 */
/** @type {RequestStore<ResourceResponse>} */
const resourceRequestStore = new RequestStore();

const hostResourceResponseBodySemaphore = new AsyncSemaphore(maxActiveHostResourceResponseBodies);
const resourceCacheWriter = new AsyncSemaphore(1);
let pendingResourceCacheWrites = 0;
let pendingResourceCacheBytes = 0;

const clientRemovalWatcher = new ClientRemovalWatcher(removedClientCheckInterval);

/**
 * Safari fallback: map of active chunk-based streaming responses.
 * Maps request id to a WritableStreamDefaultWriter for piping chunks.
 * @type {Map<number, WritableStreamDefaultWriter<Uint8Array>>}
 */
const safariResourceStreams = new Map();

/**
 * Map of requested localhost origins to optional redirects.
 */
/** @type {RequestStore<string|undefined>} */
const localhostRequestStore = new RequestStore();

const unauthorized = () =>
	new Response('Unauthorized', { status: 401, });

const notFound = () =>
	new Response('Not Found', { status: 404, });

const methodNotAllowed = () =>
	new Response('Method Not Allowed', { status: 405, });

const requestTimeout = () =>
	new Response('Request Timeout', { status: 408, });

sw.addEventListener('message', async (event) => {
	if (!event.source) {
		return;
	}

	/** @type {Client} */
	const source = event.source;
	switch (event.data.channel) {
		case 'did-load-resource': {
			/** @type {ResourceResponse} */
			const response = event.data.data;
			if (response.status === 200 || response.status === 206) {
				/** @type {ReadableStream<Uint8Array>} */
				let stream;
				if (response.stream) {
					// Transferable stream (Chromium/Firefox)
					stream = response.stream;
				} else {
					// Safari fallback: set up a TransformStream for incoming chunks
					const transform = new TransformStream();
					const writer = transform.writable.getWriter();
					safariResourceStreams.set(response.id, writer);
					writer.closed.then(
						() => safariResourceStreams.delete(response.id),
						() => safariResourceStreams.delete(response.id)
					);
					stream = transform.readable;
				}
				if (response.stream) {
					if (!resourceRequestStore.resolve(response.id, {
						status: response.status,
						id: response.id,
						path: response.path,
						mime: response.mime,
						etag: response.etag,
						mtime: response.mtime,
						stream,
						range: response.range,
					})) {
						event.waitUntil(stream.cancel().catch(() => undefined));
					}
				} else {
					resourceRequestStore.resolve(response.id, {
						status: response.status,
						id: response.id,
						path: response.path,
						mime: response.mime,
						etag: response.etag,
						mtime: response.mtime,
						stream,
						range: response.range,
					});
				}
			} else if (!resourceRequestStore.resolve(response.id, response)) {
				console.log('Could not resolve unknown resource', response.path);
			}
			return;
		}
		// Safari fallback: chunk-based streaming for browsers without transferable streams
		case 'did-load-resource-chunk': {
			const data = event.data.data;
			const writer = safariResourceStreams.get(data.id);
			if (writer) {
				writer.write(data.data).catch(() => {
					safariResourceStreams.delete(data.id);
				});
			}
			return;
		}
		case 'did-load-resource-end': {
			const data = event.data.data;
			const writer = safariResourceStreams.get(data.id);
			if (writer) {
				if (data.error) {
					writer.abort(new Error('Stream error')).catch(() => { /* already cleaning up */ });
				} else {
					writer.close().catch(() => { /* already cleaning up */ });
				}
				safariResourceStreams.delete(data.id);
			}
			return;
		}
		case 'did-load-localhost': {
			const data = event.data.data;
			if (!localhostRequestStore.resolve(data.id, data.location)) {
				console.log('Could not resolve unknown localhost', data.origin);
			}
			return;
		}
		default: {
			console.log('Unknown message');
			return;
		}
	}
});

sw.addEventListener('fetch', (event) => {
	const requestUrl = new URL(event.request.url);
	if (typeof resourceBaseAuthority === 'string' && requestUrl.protocol === 'https:' && requestUrl.hostname.endsWith('.' + resourceBaseAuthority)) {
		switch (event.request.method) {
			case 'GET':
			case 'HEAD': {
				const firstHostSegment = requestUrl.hostname.slice(0, requestUrl.hostname.length - (resourceBaseAuthority.length + 1));
				const scheme = firstHostSegment.split('+', 1)[0];
				const authority = firstHostSegment.slice(scheme.length + 1); // may be empty
				return event.respondWith(processResourceRequest(event, {
					scheme,
					authority,
					path: requestUrl.pathname,
					query: requestUrl.search.replace(/^\?/, ''),
				}));
			}
			default: {
				return event.respondWith(methodNotAllowed());
			}
		}
	}

	// If we're making a request against the remote authority, we want to go
	// through VS Code itself so that we are authenticated properly.  If the
	// service worker is hosted on the same origin we will have cookies and
	// authentication will not be an issue.
	if (requestUrl.origin !== sw.origin && requestUrl.host === remoteAuthority) {
		switch (event.request.method) {
			case 'GET':
			case 'HEAD': {
				return event.respondWith(processResourceRequest(event, {
					path: requestUrl.pathname,
					scheme: requestUrl.protocol.slice(0, requestUrl.protocol.length - 1),
					authority: requestUrl.host,
					query: requestUrl.search.replace(/^\?/, ''),
				}));
			}
			default: {
				return event.respondWith(methodNotAllowed());
			}
		}
	}

	// See if it's a localhost request
	if (requestUrl.origin !== sw.origin && requestUrl.host.match(/^(localhost|127.0.0.1|0.0.0.0):(\d+)$/)) {
		return event.respondWith(processLocalhostRequest(event, requestUrl));
	}
});

sw.addEventListener('install', (event) => {
	event.waitUntil(sw.skipWaiting()); // Activate worker immediately
});

sw.addEventListener('activate', event => {
	event.waitUntil((async () => {
		try {
			const cacheNames = await caches.keys();
			await Promise.all(cacheNames.map(async cacheName => {
				const cacheVersion = /^vscode-resource-cache-(?<version>\d+)$/.exec(cacheName)?.groups?.version;
				if (cacheVersion !== undefined && Number(cacheVersion) < VERSION) {
					await caches.delete(cacheName);
				}
			}));
		} catch {
			// Cache cleanup must not prevent the webview from loading.
		}

		await sw.clients.claim();
	})());
});


/**
 * @typedef {Object} ResourceRequestUrlComponents
 * @property {string} scheme
 * @property {string} authority
 * @property {string} path
 * @property {string} query
 */

/**
 * @param {FetchEvent} event
 * @param {ResourceRequestUrlComponents} requestUrlComponents
 * @returns {Promise<Response>}
 */
async function processResourceRequest(
	event,
	requestUrlComponents
) {
	let client = await sw.clients.get(event.clientId);
	if (!client) {
		client = await getWorkerClientForId(event.clientId);
		if (!client) {
			console.error('Could not find inner client for request');
			return notFound();
		}
	}

	let webviewId = getWebviewIdForClient(client);

	// Refs https://github.com/microsoft/vscode/issues/244143
	// With PlzDedicatedWorker, worker subresources and blob workers use
	// clients different from the window client and don't have an `id`
	// search param of their own. Resolve the owning iframe by origin
	// so the request can still be routed.
	if (!webviewId && (client.type === 'worker' || client.type === 'sharedworker')) {
		webviewId = await getWebviewIdForWorkerClient(client);
	}

	if (!webviewId) {
		console.error('Could not resolve webview id');
		return notFound();
	}

	const shouldTryCaching = (event.request.method === 'GET' && !event.request.headers.get('range'));

	/**
	 * @param {RequestStoreResult<ResourceResponse>} result
	 * @param {Response|undefined} cachedResponse
	 * @returns {Response}
	 */
	const resolveResourceEntry = (result, cachedResponse, releaseHostResourceResponseBody) => {
		if (result.status === 'timeout') {
			releaseHostResourceResponseBody();
			return requestTimeout();
		}

		if (result.status === 'cancelled') {
			releaseHostResourceResponseBody();
			return notFound();
		}

		/** @type {Record<string, string>} */
		const accessControlHeaders = {
			'Access-Control-Allow-Origin': '*',
			'Cross-Origin-Resource-Policy': 'cross-origin',
		};

		const entry = result.value;
		if (entry.status === 304) { // Not modified
			if (cachedResponse) {
				releaseHostResourceResponseBody();
				const r = cachedResponse.clone();
				for (const [key, value] of Object.entries(accessControlHeaders)) {
					r.headers.set(key, value);
				}
				return r;
			} else {
				throw new Error('No cache found');
			}
		}

		if (entry.status === 401) {
			releaseHostResourceResponseBody();
			return unauthorized();
		}

		if (entry.status !== 200 && entry.status !== 206) {
			releaseHostResourceResponseBody();
			return notFound();
		}

		/** @type {Record<string, string>} */
		const headers = {
			...accessControlHeaders,
			'Content-Type': entry.mime,
		};

		if (entry.etag) {
			headers.ETag = entry.etag;
			headers['Cache-Control'] = 'no-cache';
		}
		if (entry.mtime) {
			headers['Last-Modified'] = new Date(entry.mtime).toUTCString();
		}

		// support COI requests, see network.ts#COI.getHeadersFromQuery(...)
		const coiRequest = new URL(event.request.url).searchParams.get('vscode-coi');
		if (coiRequest === '3') {
			headers['Cross-Origin-Opener-Policy'] = 'same-origin';
			headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
		} else if (coiRequest === '2') {
			headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
		} else if (coiRequest === '1') {
			headers['Cross-Origin-Opener-Policy'] = 'same-origin';
		}

		if (entry.stream) {
			// Range responses: the host already read only the requested range,
			// so we just pipe the stream through with a 206 status.
			if (entry.status === 206 && entry.range) {
				headers['Content-Range'] = entry.range;
				headers['Cache-Control'] = 'no-store';
				return new Response(trackReadableStreamLifetime(entry.stream, releaseHostResourceResponseBody), { status: 206, headers });
			}

			if (shouldTryCaching && entry.etag && pendingResourceCacheWrites < resourceCacheLimits.entries) {
				const [responseStream, cacheStream] = entry.stream.tee();
				const releaseAfterResponseAndCache = createJoinedFinalizer(releaseHostResourceResponseBody, 2);
				const response = new Response(trackReadableStreamLifetime(responseStream, releaseAfterResponseAndCache), { status: 200, headers });
				pendingResourceCacheWrites++;
				event.waitUntil(cacheResource(event.request, headers, cacheStream, releaseAfterResponseAndCache)
					.catch(error => console.warn('Could not cache webview resource', error))
					.finally(() => { pendingResourceCacheWrites--; }));
				return response;
			}

			return new Response(trackReadableStreamLifetime(entry.stream, releaseHostResourceResponseBody), { status: 200, headers });
		}
	};

	/** @type {Response|undefined} */
	let cached;
	if (shouldTryCaching) {
		const cache = await caches.open(resourceCacheName);
		cached = await cache.match(event.request);
	}

	// Parse range header to forward to the host so it can read only the needed bytes
	/** @type {{ start: number, end?: number } | undefined} */
	let range;
	const rangeHeader = event.request.headers.get('range');
	if (rangeHeader) {
		const bytes = rangeHeader.match(/^bytes\=(\d+)\-(\d+)?$/);
		if (bytes) {
			range = {
				start: Number(bytes[1]),
				end: bytes[2] !== undefined ? Number(bytes[2]) : undefined,
			};
		} else {
			return new Response(null, {
				status: 416,
				headers: {
					'Access-Control-Allow-Origin': '*',
					'Content-Range': '*/*',
				}
			});
		}
	}

	const holdsHostResourceSlot = shouldLimitHostResourceResponseBodies && !!webviewId;
	const releaseHostResourceResponseBody = holdsHostResourceSlot
		? await hostResourceResponseBodySemaphore.acquire()
		: () => { };

	try {
		// Look for the frames only once the request has a slot: the webview may have
		// been removed while the request waited, and then nobody would answer it.
		/** @type {Client[] | undefined} */
		let parentClients;
		if (webviewId) {
			parentClients = await getOuterIframeClient(webviewId);
			if (!parentClients.length) {
				console.log('Could not find parent client for request');
				releaseHostResourceResponseBody();
				return notFound();
			}
		}

		const { requestId, promise } = resourceRequestStore.create();
		if (parentClients) {
			for (const parentClient of parentClients) {
				parentClient.postMessage({
					channel: 'load-resource',
					id: requestId,
					scheme: requestUrlComponents.scheme,
					authority: requestUrlComponents.authority,
					path: requestUrlComponents.path,
					query: requestUrlComponents.query,
					ifNoneMatch: cached?.headers.get('ETag'),
					range,
				});
			}
		}

		// Nobody answers once the frames the request was sent to are gone. Stop
		// waiting then, instead of keeping the slot until the request times out.
		const stopWatchingParentClients = parentClients && holdsHostResourceSlot
			? clientRemovalWatcher.watch(parentClients.map(client => client.id), () => resourceRequestStore.cancel(requestId))
			: () => { };
		const entry = await promise;
		stopWatchingParentClients();
		try {
			return resolveResourceEntry(entry, cached, releaseHostResourceResponseBody);
		} catch (error) {
			releaseHostResourceResponseBody();
			throw error;
		}
	} catch (error) {
		releaseHostResourceResponseBody();
		throw error;
	}
}

/**
 * @param {FetchEvent} event
 * @param {URL} requestUrl
 * @returns {Promise<Response>}
 */
async function processLocalhostRequest(
	event,
	requestUrl
) {
	const client = await sw.clients.get(event.clientId);
	if (!client) {
		// This is expected when requesting resources on other localhost ports
		// that are not spawned by vs code
		return fetch(event.request);
	}
	let webviewId = getWebviewIdForClient(client);
	// Refs https://github.com/microsoft/vscode/issues/244143
	// With PlzDedicatedWorker, worker subresources and blob workers use
	// clients different from the window client and don't have an `id`
	// search param of their own. Resolve the owning iframe by origin
	// so the request can still be routed.
	if (!webviewId && (client.type === 'worker' || client.type === 'sharedworker')) {
		webviewId = await getWebviewIdForWorkerClient(client);
	}
	if (!webviewId) {
		console.error('Could not resolve webview id');
		return fetch(event.request);
	}

	const origin = requestUrl.origin;

	/**
	 * @param {RequestStoreResult<string|undefined>} result
	 * @returns {Promise<Response>}
	 */
	const resolveRedirect = async function (result) {
		if (result.status !== 'ok' || !result.value) {
			return fetch(event.request);
		}

		const redirectOrigin = result.value;
		const location = event.request.url.replace(new RegExp(`^${requestUrl.origin}(/|$)`), `${redirectOrigin}$1`);
		return new Response(null, {
			status: 302,
			headers: {
				Location: location
			}
		});
	};

	const { requestId, promise } = localhostRequestStore.create();
	if (webviewId) {
		const parentClients = await getOuterIframeClient(webviewId);
		if (!parentClients.length) {
			console.log('Could not find parent client for request');
			return notFound();
		}
		for (const parentClient of parentClients) {
			parentClient.postMessage({
				channel: 'load-localhost',
				origin: origin,
				id: requestId,
			});
		}
	}

	return promise.then(resolveRedirect);
}

/**
 * @param {Client} client
 * @returns {string|null}
 */
function getWebviewIdForClient(client) {
	const requesterClientUrl = new URL(client.url);
	return requesterClientUrl.searchParams.get('id');
}

/**
 * @param {URL} url
 * @returns {boolean}
 */
function isWebviewIframe(url) {
	return (url.pathname === `${rootPath}/` || url.pathname === `${rootPath}/index.html` || url.pathname === `${rootPath}/index-no-csp.html`);
}

/**
 * @param {string} webviewId
 * @returns {Promise<Client[]>}
 */
async function getOuterIframeClient(webviewId) {
	const allClients = await sw.clients.matchAll({ includeUncontrolled: true });
	return allClients.filter(client => {
		const clientUrl = new URL(client.url);
		return isWebviewIframe(clientUrl) && clientUrl.searchParams.get('id') === webviewId;
	});
}

/**
 * Find the webview id for a worker client by matching the worker's URL
 * origin against window clients that look like a webview iframe. Blob
 * workers inherit their parent iframe's origin. Some webviews can share
 * an origin, so only resolve when the origin maps to a single webview id.
 *
 * @param {Client} workerClient
 * @returns {Promise<string|null>}
 */
async function getWebviewIdForWorkerClient(workerClient) {
	const workerUrl = new URL(workerClient.url);
	const allClients = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
	/** @type {string|null} */
	let matchedId = null;
	for (const c of allClients) {
		const cUrl = new URL(c.url);
		if (isWebviewIframe(cUrl) && cUrl.origin === workerUrl.origin) {
			const id = cUrl.searchParams.get('id');
			if (id) {
				if (matchedId && matchedId !== id) {
					return null;
				}
				matchedId = id;
			}
		}
	}
	return matchedId;
}

/**
 * @param {string} clientId
 * @returns {Promise<Client|undefined>}
 */
async function getWorkerClientForId(clientId) {
	const allDedicatedWorkerClients = await sw.clients.matchAll({ type: 'worker' });
	const allSharedWorkerClients = await sw.clients.matchAll({ type: 'sharedworker' });
	const allWorkerClients = [...allDedicatedWorkerClients, ...allSharedWorkerClients];
	return allWorkerClients.find(client => {
		return client.id === clientId;
	});
}


/**
 * @typedef {(
 *   | { readonly status: 200, id: number, path: string, mime: string, stream: ReadableStream<Uint8Array>, etag: string|undefined, mtime: number | undefined }
 *   | { readonly status: 206, id: number, path: string, mime: string, stream: ReadableStream<Uint8Array>, range: string, etag: string|undefined, mtime: number | undefined }
 *   | { readonly status: 304, id: number, path: string, mime: string, mtime: number | undefined }
 *   | { readonly status: 401, id: number, path: string }
 *   | { readonly status: 404, id: number, path: string }
 * )} ResourceResponse
 */
