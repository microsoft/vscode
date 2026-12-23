/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { BrowserView } from '../../electron-main/browserView.js';
import { BrowserViewFavicon } from '../../electron-main/browserViewFavicon.js';

type CommandSender = (method: string, params?: object) => Promise<unknown>;
type FileFetcher = (url: string, init?: RequestInit) => Promise<Response>;

suite('BrowserViewFavicon', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const url = 'http://127.0.0.1:8123/';
	const originalFavicon = 'data:image/svg+xml;base64,original';
	const failedUrl = 'http://favicon-recovery-test.invalid/';
	const iconUrl = `${url}icon.png`;
	const fileUrl = 'file:///workspace/index.html';
	const fileIconUrl = 'file:///workspace/icon.svg';
	const imageResource = { success: true, httpStatusCode: 200, headers: { 'content-type': 'image/svg+xml' }, stream: 'image-stream' };

	function frameTree(loaderId = 'document') {
		return { frameTree: { frame: { id: 'main-frame', loaderId } } };
	}

	function createFavicon(
		sendCommand: CommandSender,
		onDidChange: (value: string | undefined) => void = () => { },
		options?: { pageUrl?: string; fetch?: FileFetcher },
	): BrowserViewFavicon {
		const browser = {
			webContents: { getURL: () => options?.pageUrl ?? url, session: { fetch: options?.fetch } },
			debugger: { sendCommandRaw: sendCommand },
		} as unknown as BrowserView;
		const favicon = disposables.add(new BrowserViewFavicon(browser));
		disposables.add(favicon.onDidChange(onDidChange));
		return favicon;
	}

	async function unexpectedCommand(method: string): Promise<never> {
		assert.fail(`Unexpected command: ${method}`);
	}

	function imageSender(loadResource: (candidate: string) => object | Promise<object>, data = 'original'): CommandSender {
		return async (method, params) => {
			switch (method) {
				case 'Page.getFrameTree':
					return frameTree();
				case 'Network.loadNetworkResource': {
					const candidate = (params as { url?: string } | undefined)?.url;
					assert.ok(typeof candidate === 'string');
					return { resource: await loadResource(candidate) };
				}
				case 'IO.read':
					return { data, base64Encoded: true, eof: true };
				case 'IO.close':
					return {};
				default:
					return unexpectedCommand(method);
			}
		};
	}

	test('reports no cross-host error favicon and restores it on return without another favicon update', () => {
		const changes: (string | undefined)[] = [];
		const favicon = createFavicon(unexpectedCommand, value => changes.push(value));
		favicon.update(originalFavicon);
		const original = favicon.value;
		favicon.didFailLoad(failedUrl);
		const failed = favicon.value;

		const errorPageUpdate = favicon.update(undefined);
		favicon.didNavigate(url);
		const recovered = favicon.value;
		favicon.didNavigate(url);
		const reloaded = favicon.value;

		assert.deepStrictEqual({ original, failed, errorPageUpdate, recovered, reloaded, changes }, {
			original: originalFavicon,
			failed: undefined,
			errorPageUpdate: false,
			recovered: originalFavicon,
			reloaded: originalFavicon,
			changes: [originalFavicon, undefined, originalFavicon],
		});
	});

	test('retains the document favicon across repeated failed loads', () => {
		const favicon = createFavicon(unexpectedCommand);
		favicon.update(originalFavicon);
		favicon.didFailLoad(failedUrl);
		favicon.didFailLoad('http://another-failed-host.invalid/');
		const failed = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ failed, recovered: favicon.value }, { failed: undefined, recovered: originalFavicon });
	});

	test('clears the retained icon on successful cross-host navigation', () => {
		const changes: (string | undefined)[] = [];
		const favicon = createFavicon(unexpectedCommand, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didFailLoad(failedUrl);
		const otherUrl = 'https://example.com/';
		favicon.didNavigate(otherUrl);
		const otherHost = favicon.value;
		favicon.update('other favicon');
		const updated = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ otherHost, updated, returned: favicon.value, changes }, {
			otherHost: undefined,
			updated: 'other favicon',
			returned: undefined,
			changes: [originalFavicon, undefined, 'other favicon', undefined],
		});
	});

	test('clears the displayed icon on direct successful cross-host navigation', () => {
		const changes: (string | undefined)[] = [];
		const favicon = createFavicon(unexpectedCommand, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didNavigate('https://example.com/');

		assert.deepStrictEqual({ value: favicon.value, changes }, {
			value: undefined,
			changes: [originalFavicon, undefined],
		});
	});

	test('preserves same-host favicons across navigation and load failures', () => {
		const changes: (string | undefined)[] = [];
		const favicon = createFavicon(unexpectedCommand, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didNavigate(`${url}next`);
		const navigated = favicon.value;
		favicon.didFailLoad(`${url}unavailable`);
		const failed = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ navigated, failed, recovered: favicon.value, changes }, {
			navigated: originalFavicon,
			failed: originalFavicon,
			recovered: originalFavicon,
			changes: [originalFavicon],
		});
	});

	test('preserves the document favicon across a same-document URL change', () => {
		const favicon = createFavicon(unexpectedCommand);
		favicon.update(originalFavicon);
		favicon.didNavigate(url + '#section');

		assert.strictEqual(favicon.value, originalFavicon);
	});

	test('does not restore a favicon that was removed by the successful document', () => {
		const changes: (string | undefined)[] = [];
		const favicon = createFavicon(unexpectedCommand, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.update(undefined);
		favicon.didFailLoad(failedUrl);
		favicon.didNavigate(url);

		assert.deepStrictEqual({ value: favicon.value, changes }, { value: undefined, changes: [originalFavicon, undefined] });
	});

	test('uses inline images without loading and falls back between favicon candidates', async () => {
		const commands: string[] = [];
		const loaded: string[] = [];
		const sendCommand = imageSender(candidate => {
			loaded.push(candidate);
			return candidate === 'available' ? imageResource : { success: false };
		}, 'PHN2Zy8+');
		const favicon = createFavicon((method, params) => {
			commands.push(method);
			return sendCommand(method, params);
		});
		await favicon.load([originalFavicon]);
		const inline = favicon.value;
		assert.deepStrictEqual(commands, []);
		await favicon.load(['unavailable', 'available', 'unused']);
		const fallback = favicon.value;
		commands.length = 0;
		await favicon.load([]);
		assert.deepStrictEqual({ inline, fallback, loaded, cleared: favicon.value, commands }, {
			inline: originalFavicon, fallback: 'data:image/svg+xml;base64,PHN2Zy8+', loaded: ['unavailable', 'available'], cleared: undefined, commands: []
		});
	});

	test('clears the favicon when all candidates fail to load', async () => {
		const favicon = createFavicon(imageSender(() => ({ success: false })));
		favicon.update(originalFavicon);
		const updated = await favicon.load(['unavailable']);
		assert.deepStrictEqual({ updated, value: favicon.value }, { updated: true, value: undefined });
	});

	test('loads a file document favicon through the browser session', async () => {
		const fetched: string[] = [];
		const commands: string[] = [];
		const favicon = createFavicon(method => {
			commands.push(method);
			return unexpectedCommand(method);
		}, undefined, {
			pageUrl: fileUrl,
			fetch: async candidate => {
				fetched.push(candidate);
				return new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
			}
		});

		assert.deepStrictEqual({ updated: await favicon.load([fileIconUrl]), value: favicon.value, fetched, commands }, {
			updated: true, value: 'data:image/svg+xml;base64,PHN2Zy8+', fetched: [fileIconUrl], commands: []
		});
	});

	test('skips file favicon candidates for a non-file document', async () => {
		const fetched: string[] = [];
		const commands: string[] = [];
		const favicon = createFavicon(method => {
			commands.push(method);
			return unexpectedCommand(method);
		}, undefined, {
			fetch: async candidate => {
				fetched.push(candidate);
				return new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
			}
		});

		assert.deepStrictEqual({ updated: await favicon.load([fileIconUrl, originalFavicon]), value: favicon.value, fetched, commands }, {
			updated: true, value: originalFavicon, fetched: [], commands: []
		});
	});

	test('aborts a pending file favicon and discards its result on navigation', async () => {
		const pending = new DeferredPromise<Response>();
		let signal: AbortSignal | undefined;
		const favicon = createFavicon(unexpectedCommand, undefined, {
			pageUrl: fileUrl,
			fetch: (_candidate, init) => {
				signal = init?.signal ?? undefined;
				return pending.p;
			}
		});

		const update = favicon.load([fileIconUrl]);
		favicon.didNavigate(url);
		await pending.complete(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }));
		assert.deepStrictEqual({ updated: await update, value: favicon.value, aborted: signal?.aborted }, {
			updated: false, value: undefined, aborted: true
		});
	});

	test('discards pending favicon updates after navigation, failure, or a newer update', async () => {
		const results: { updated: boolean; value: string | undefined; loaded: string[] }[] = [];
		for (const [pageUrl, interrupt] of [
			[url, favicon => favicon.didNavigate('https://example.com/next')],
			[url, favicon => favicon.didNavigate(url.replace('http:', 'https:') + 'next')],
			['about:blank', favicon => favicon.didNavigate('data:text/html,next')],
			[url, favicon => favicon.didFailLoad(failedUrl)],
			[url, favicon => favicon.load(['data:image/png,new'])],
			[url, favicon => favicon.dispose()],
		] satisfies [string, (favicon: BrowserViewFavicon) => unknown][]) {
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<typeof imageResource>();
			const loaded: string[] = [];
			const favicon = createFavicon(imageSender(candidate => {
				loaded.push(candidate);
				void started.complete();
				return pending.p;
			}), undefined, { pageUrl });
			const update = favicon.load(['pending', 'unused']);
			await started.p;
			await interrupt(favicon);
			await pending.complete(imageResource);
			results.push({ updated: await update, value: favicon.value, loaded });
		}
		assert.deepStrictEqual(results, [
			{ updated: false, value: undefined, loaded: ['pending'] },
			{ updated: false, value: undefined, loaded: ['pending'] },
			{ updated: false, value: undefined, loaded: ['pending'] },
			{ updated: false, value: undefined, loaded: ['pending'] },
			{ updated: false, value: 'data:image/png,new', loaded: ['pending'] },
			{ updated: false, value: undefined, loaded: ['pending'] },
		]);
	});

	test('restarts pending favicon candidates in the new document after the canceled load on same-origin navigation', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<typeof imageResource>();
		const restarted = new DeferredPromise<typeof imageResource>();
		const loaded: { candidate: string; loaderId: string }[] = [];
		let loaderId = 'original-document';
		const sendCommand = imageSender(candidate => {
			loaded.push({ candidate, loaderId });
			void started.complete();
			return loaderId === 'original-document' ? pending.p : restarted.p;
		});
		const frames: string[] = [];
		const favicon = createFavicon((method, params) => {
			if (method === 'Page.getFrameTree') {
				frames.push(loaderId);
				return Promise.resolve(frameTree(loaderId));
			}
			return sendCommand(method, params);
		});
		const update = favicon.load(['pending', 'unused']);
		await started.p;
		loaderId = 'new-document';
		const reload = favicon.didNavigate(url + 'next');
		await timeout(0);
		const loadedWhileInFlight = loaded.length;
		await pending.complete(imageResource);
		const originalUpdated = await update;
		await restarted.complete(imageResource);

		assert.deepStrictEqual({ loadedWhileInFlight, originalUpdated, updated: await reload, value: favicon.value, loaded, frames }, {
			loadedWhileInFlight: 1,
			originalUpdated: false,
			updated: true,
			value: originalFavicon,
			loaded: [
				{ candidate: 'pending', loaderId: 'original-document' },
				{ candidate: 'pending', loaderId: 'new-document' }
			],
			frames: ['original-document', 'new-document', 'new-document'],
		});
	});

	test('keeps a pending favicon load across same-document navigation', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<typeof imageResource>();
		const favicon = createFavicon(imageSender(() => {
			void started.complete();
			return pending.p;
		}));
		const update = favicon.load(['pending']);
		await started.p;
		favicon.didNavigate(url + '#section', true);
		await pending.complete(imageResource);
		assert.deepStrictEqual({ updated: await update, value: favicon.value }, { updated: true, value: originalFavicon });
	});

	test('loads a favicon in the main frame and decodes and closes its stream', async () => {
		const calls: { method: string; params?: object }[] = [];
		const chunks = [
			{ data: Buffer.from([0x89, 0x50]).toString('base64'), base64Encoded: true, eof: false },
			{ data: 'NG', eof: true }
		];
		const favicon = createFavicon(async (method, params) => {
			calls.push({ method, params });
			switch (method) {
				case 'Page.getFrameTree':
					return frameTree();
				case 'Network.loadNetworkResource':
					return { resource: { ...imageResource, headers: { 'Content-Type': 'image/png' } } };
				case 'IO.read':
					return chunks.shift();
				case 'IO.close':
					return {};
				default:
					return unexpectedCommand(method);
			}
		});
		assert.deepStrictEqual({ updated: await favicon.load([iconUrl]), value: favicon.value, calls }, {
			updated: true,
			value: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')}`,
			calls: [
				{ method: 'Page.getFrameTree', params: undefined },
				{ method: 'Network.loadNetworkResource', params: { frameId: 'main-frame', url: iconUrl, options: { disableCache: false, includeCredentials: true } } },
				{ method: 'IO.read', params: { handle: 'image-stream' } },
				{ method: 'IO.read', params: { handle: 'image-stream' } },
				{ method: 'IO.close', params: { handle: 'image-stream' } },
				{ method: 'Page.getFrameTree', params: undefined }
			]
		});
	});

	test('rejects unsuccessful or non-image favicon responses and closes any streams', async () => {
		for (const resource of [
			{ success: false, netErrorName: 'net::ERR_FAILED', stream: 'image-stream' },
			{ ...imageResource, httpStatusCode: 404 },
			{ ...imageResource, httpStatusCode: 302 },
			{ ...imageResource, headers: { 'content-type': 'text/html' } },
			{ ...imageResource, headers: undefined },
			{ ...imageResource, stream: undefined },
		]) {
			const commands: string[] = [];
			const sendCommand = imageSender(() => resource);
			const favicon = createFavicon((method, params) => {
				commands.push(method);
				return sendCommand(method, params);
			});
			favicon.update(originalFavicon);
			assert.deepStrictEqual({ updated: await favicon.load([iconUrl]), value: favicon.value, commands }, {
				updated: true,
				value: undefined,
				commands: resource.stream ? ['Page.getFrameTree', 'Network.loadNetworkResource', 'IO.close'] : ['Page.getFrameTree', 'Network.loadNetworkResource'],
			});
		}
	});

	test('closes the favicon stream when reading fails', async () => {
		const commands: string[] = [];
		const sendCommand = imageSender(() => imageResource);
		const favicon = createFavicon(async (method, params) => {
			commands.push(method);
			if (method === 'IO.read') {
				throw new Error('Stream read failed');
			}
			return sendCommand(method, params);
		});
		favicon.update(originalFavicon);
		assert.deepStrictEqual({ updated: await favicon.load([iconUrl]), value: favicon.value, commands }, {
			updated: true,
			value: undefined,
			commands: ['Page.getFrameTree', 'Network.loadNetworkResource', 'IO.read', 'IO.close'],
		});
	});

	test('discards a favicon if the main frame document changes while loading', async () => {
		let loaderId = 'original-document';
		let closed = false;
		const sendCommand = imageSender(() => imageResource);
		const favicon = createFavicon(async (method, params) => {
			switch (method) {
				case 'Page.getFrameTree':
					return frameTree(loaderId);
				case 'IO.read':
					loaderId = 'new-document';
					break;
				case 'IO.close':
					closed = true;
					break;
			}
			return sendCommand(method, params);
		});
		assert.deepStrictEqual({ updated: await favicon.load([iconUrl]), value: favicon.value, closed }, {
			updated: true, value: undefined, closed: true,
		});
	});

	test('does not request a favicon after its document is canceled', async () => {
		const frame = new DeferredPromise<ReturnType<typeof frameTree>>();
		const commands: string[] = [];
		const favicon = createFavicon(method => {
			commands.push(method);
			return method === 'Page.getFrameTree' ? frame.p : unexpectedCommand(method);
		});
		const update = favicon.load([iconUrl]);
		favicon.didNavigate('https://example.com/next');
		await frame.complete(frameTree('old-document'));
		assert.deepStrictEqual({ updated: await update, value: favicon.value, commands }, {
			updated: false, value: undefined, commands: ['Page.getFrameTree'],
		});
	});
});
