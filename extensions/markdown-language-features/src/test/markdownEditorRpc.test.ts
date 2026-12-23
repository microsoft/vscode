/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ErrorCode, type InterfaceHandlers, type JsonRpcMessage } from '@vscode/hubrpc';
import { markdownEditorHost, markdownEditorRenderer, type MarkdownEditorRenderer } from '../preview/markdownEditorProtocol';
import { createMarkdownEditorRpcConnection, MarkdownEditorRpcTransport } from '../preview/markdownEditorRpc';
import { clipboardMediaChunkSize, readClipboardMediaContents } from '../preview/markdownEditorMediaTransfer';

suite('Markdown editor RPC', () => {
	const version = { serverRevision: 1, clientRevision: 0 };
	const disposables: { dispose(): void }[] = [];
	teardown(() => {
		for (const disposable of disposables.splice(0).reverse()) {
			disposable.dispose();
		}
	});

	function pair(hostOverrides: Partial<InterfaceHandlers<typeof markdownEditorHost>> = {}, rendererOverrides: Partial<InterfaceHandlers<typeof markdownEditorRenderer>> = {}) {
		const hostInbox = new Inbox();
		const rendererInbox = new Inbox();
		const hostTransport = new MarkdownEditorRpcTransport('secret', value => rendererInbox.deliver(value), listener => hostInbox.subscribe(listener));
		const rendererTransport = new MarkdownEditorRpcTransport('secret', value => hostInbox.deliver(value), listener => rendererInbox.subscribe(listener));
		const errors: { operation: string; error: unknown }[] = [];
		const report = (operation: string, error: unknown) => { errors.push({ operation, error }); };
		const host = createMarkdownEditorRpcConnection(hostTransport, report);
		const renderer = createMarkdownEditorRpcConnection(rendererTransport, report);
		host.register(markdownEditorHost, {
			ready: () => { },
			history: () => { },
			undoEditHint: () => { },
			insertActionTelemetry: () => { },
			openLink: () => { },
			setReadonly: () => { },
			editorFocusChanged: () => { },
			selectionChanged: () => { },
			richLinkSubscriptions: () => { },
			resolveCodeBlockEditor: () => ({}),
			createCodeBlockEditorHostTransport: () => { },
			codeBlockEditorHostTransportMessage: () => { },
			disposeCodeBlockEditorHostTransport: () => { },
			codeBlockEditorDiagnostic: () => { },
			addComment: () => { },
			runCommentAction: () => { },
			highlight: () => ({ tokens: [], colorMap: [] }),
			prepareRename: () => ({ start: 0, endExclusive: 1, placeholder: 'name', version }),
			rename: () => { },
			cancelRename: () => { },
			getDiagnostics: () => ({ version, items: [] }),
			completions: () => ({ items: [], incomplete: false }),
			acceptCompletion: () => ({ offset: 0, version, retrigger: false }),
			cancelCompletions: () => { },
			pasteImages: () => ({ offset: 0, version }),
			...hostOverrides,
		});
		host.get(markdownEditorRenderer);
		renderer.register(markdownEditorRenderer, {
			readClipboardMedia: () => ({ base64: 'AQ==' }),
			configurationChanged: () => { },
			diagnosticsChanged: () => { },
			codeBlockEditorProviders: () => { },
			codeBlockEditorHostTransportMessage: () => { },
			gutterMarkers: () => { },
			comments: () => { },
			revealCommentThread: () => { },
			revealLinkTarget: () => { },
			captureNavigationState: () => ({ version, revision: 0, scrollTop: 0 }),
			revealRange: () => { },
			restoreNavigationState: () => { },
			command: () => { },
			highlightThemeChanged: () => { },
			richLinkPresentations: () => { },
			...rendererOverrides,
		});
		disposables.push({ dispose: () => { host.close(); renderer.close(); } });
		return { host, renderer, hostInbox, rendererInbox, errors };
	}

	test('resolves lazy media chunks while the paste request is awaiting its result', async () => {
		const bytes = Buffer.alloc(clipboardMediaChunkSize + 3, 71);
		const image = { id: 'video', name: 'clip.mp4', mime: 'video/mp4', size: bytes.length };
		const chunks: Parameters<MarkdownEditorRenderer['readClipboardMedia']>[0][] = [];
		const { host, renderer, hostInbox, errors } = pair({
			pasteImages: async request => {
				assert.deepStrictEqual(request.images, [image]);
				const contents = await readClipboardMediaContents(request.images[0], request => remote.readClipboardMedia(request), () => { });
				assert.deepStrictEqual(contents, Uint8Array.from(bytes));
				return { offset: 4, version };
			},
		}, {
			readClipboardMedia: request => {
				chunks.push(request);
				return { base64: bytes.subarray(request.offset, request.offset + request.length).toString('base64') };
			},
		});
		const remote = host.get(markdownEditorRenderer);
		const request = { start: 0, endExclusive: 0, version, images: [image] };
		assert.deepStrictEqual(await renderer.get(markdownEditorHost).pasteImages(request), { offset: 4, version });
		assert.deepStrictEqual(hostInbox.messages[0], {
			channel: 'markdownEditor', messageSecret: 'secret',
			message: { jsonrpc: '2.0', id: 1, method: 'markdown.editor.host::pasteImages', params: request },
		});
		assert.deepStrictEqual({ chunks, errors }, { chunks: [
			{ id: 'video', offset: 0, length: clipboardMediaChunkSize },
			{ id: 'video', offset: clipboardMediaChunkSize, length: 3 },
		], errors: [] });
	});

	test('sends presentation notifications without request IDs or acknowledgement messages', async () => {
		const seen: unknown[] = [];
		const { host, renderer, hostInbox, rendererInbox, errors } = pair({
			richLinkSubscriptions: params => { seen.push(params); },
			codeBlockEditorDiagnostic: params => { seen.push(params); },
		}, {
			comments: params => { seen.push(params); },
			highlightThemeChanged: params => { seen.push(params); },
		});
		const subscriptions = { subscribe: [{ subscriptionId: 'first', href: 'target' }], unsubscribe: [] };
		renderer.get(markdownEditorHost).richLinkSubscriptions(subscriptions);
		renderer.get(markdownEditorHost).codeBlockEditorDiagnostic({ message: 'test' });
		host.get(markdownEditorRenderer).comments({ version, threads: [], canCreateThread: true });
		host.get(markdownEditorRenderer).highlightThemeChanged({});
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepStrictEqual(seen, [subscriptions, { message: 'test' }, { version, threads: [], canCreateThread: true }, {}]);
		assert.deepStrictEqual([...hostInbox.messages, ...rendererInbox.messages], [
			{ channel: 'markdownEditor', messageSecret: 'secret', message: { jsonrpc: '2.0', method: 'markdown.editor.host::richLinkSubscriptions', params: subscriptions } },
			{ channel: 'markdownEditor', messageSecret: 'secret', message: { jsonrpc: '2.0', method: 'markdown.editor.host::codeBlockEditorDiagnostic', params: { message: 'test' } } },
			{ channel: 'markdownEditor', messageSecret: 'secret', message: { jsonrpc: '2.0', method: 'markdown.editor.renderer::comments', params: { version, threads: [], canCreateThread: true } } },
			{ channel: 'markdownEditor', messageSecret: 'secret', message: { jsonrpc: '2.0', method: 'markdown.editor.renderer::highlightThemeChanged', params: {} } },
		], 'notifications must not create request IDs or acknowledgement messages');
		assert.deepStrictEqual(errors, []);
	});

	test('validates and authenticates notifications and reports handler failures locally', async () => {
		let targets = 0;
		const failure = new Error('Notification handler failed');
		const { renderer, hostInbox, rendererInbox, errors } = pair({
			richLinkSubscriptions: () => { targets++; },
			codeBlockEditorDiagnostic: () => { throw failure; },
		});
		const message = { jsonrpc: '2.0', method: 'markdown.editor.host::richLinkSubscriptions', params: { subscribe: [{ subscriptionId: 'first', href: 'target' }], unsubscribe: [] } };
		hostInbox.deliver({ channel: 'markdownEditor', messageSecret: 'old-secret', message });
		await renderer.channel.sendNotification(message.method, { subscribe: [{ subscriptionId: 'first', href: 42 }], unsubscribe: [] });
		assert.strictEqual(targets, 0);
		renderer.get(markdownEditorHost).richLinkSubscriptions({ subscribe: [{ subscriptionId: 'first', href: 'valid' }], unsubscribe: [] });
		renderer.get(markdownEditorHost).codeBlockEditorDiagnostic({ message: 'test' });
		assert.strictEqual(targets, 1);
		assert.deepStrictEqual(errors, [{ operation: 'Handle notification markdown.editor.host::codeBlockEditorDiagnostic', error: failure }]);
		assert.deepStrictEqual(rendererInbox.messages, [], 'even failed notifications have no response');
	});

	test('updates the configuration without reloading or acknowledging the renderer', async () => {
		const seen: unknown[] = [];
		const { host, rendererInbox, hostInbox, errors } = pair({}, {
			configurationChanged: configuration => { seen.push(configuration); },
		});
		const renderer = host.get(markdownEditorRenderer);
		renderer.configurationChanged({ highlightActiveBlock: false, insertActionsEnabled: true, renderWhitespace: true, lineBreak: '\n', zoomPercent: 120, documentReadonly: false });
		renderer.configurationChanged({ highlightActiveBlock: true, insertActionsEnabled: false, renderWhitespace: false, lineBreak: '\r\n', zoomPercent: 100, documentReadonly: true });
		await host.channel.sendNotification('markdown.editor.renderer::configurationChanged', { highlightActiveBlock: true, insertActionsEnabled: false, renderWhitespace: false, lineBreak: '\r', zoomPercent: 100, documentReadonly: false });
		assert.deepStrictEqual(seen, [
			{ highlightActiveBlock: false, insertActionsEnabled: true, renderWhitespace: true, lineBreak: '\n', zoomPercent: 120, documentReadonly: false },
			{ highlightActiveBlock: true, insertActionsEnabled: false, renderWhitespace: false, lineBreak: '\r\n', zoomPercent: 100, documentReadonly: true },
		]);
		assert.strictEqual(rendererInbox.messages.length, 3);
		assert.deepStrictEqual(hostInbox.messages, []);
		assert.deepStrictEqual(errors, []);
	});

	test('forwards validated insertActionTelemetry notifications to the host', async () => {
		const seen: unknown[] = [];
		const { renderer, errors } = pair({
			insertActionTelemetry: event => { seen.push(event); },
		}, {});
		const host = renderer.get(markdownEditorHost);
		host.insertActionTelemetry({ kind: 'opened', trigger: 'button' });
		host.insertActionTelemetry({ kind: 'executed', trigger: 'shortcut', actionId: 'link' });
		await renderer.channel.sendNotification('markdown.editor.host::insertActionTelemetry', { kind: 'executed', trigger: 'invalid', actionId: 'link' });
		assert.deepStrictEqual(seen, [
			{ kind: 'opened', trigger: 'button' },
			{ kind: 'executed', trigger: 'shortcut', actionId: 'link' },
		]);
		assert.deepStrictEqual(errors, []);
	});

	test('reports notification delivery failures and sends after close without unhandled rejections', async () => {
		const inbox = new Inbox();
		const errors: unknown[] = [];
		const connection = createMarkdownEditorRpcConnection(new MarkdownEditorRpcTransport(
			'secret', () => Promise.resolve(false), listener => inbox.subscribe(listener),
		), (_operation, error) => errors.push(error));
		disposables.push({ dispose: () => connection.close() });
		const client = connection.get(markdownEditorRenderer);
		client.highlightThemeChanged({});
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.strictEqual(errors.length, 1);
		assert.match(String(errors[0]), /rejected RPC message/);
		connection.close();
		client.highlightThemeChanged({});
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.strictEqual(errors.length, 2);
	});

	test('dispatches validated requests in both directions and correlates out-of-order results', async () => {
		let finishFirst!: (value: { tokens: []; colorMap: string[] }) => void;
		const seen: unknown[] = [];
		const { host, renderer } = pair({
			highlight: ({ source }) => source === 'first'
				? new Promise(resolve => finishFirst = resolve)
				: { tokens: [], colorMap: ['second'] },
			resolveCodeBlockEditor: () => ({ descriptor: { html: '<div></div>', runtimeKey: 'editor', contentType: 'text' } }),
			addComment: params => { seen.push(params); },
		}, {
			codeBlockEditorHostTransportMessage: params => { seen.push(params); },
		});
		const client = renderer.get(markdownEditorHost);
		const first = client.highlight({ source: 'first', languageId: 'text' });
		const second = await client.highlight({ source: 'second', languageId: 'text' });
		finishFirst({ tokens: [], colorMap: ['first'] });
		const remote = host.get(markdownEditorRenderer);
		await client.addComment({ start: 0, endExclusive: 2, text: 'comment', version });
		await remote.codeBlockEditorHostTransportMessage({ runtimeId: 'one', message: { nested: ['opaque', 2] } });
		assert.deepStrictEqual({
			first: await first,
			second,
			descriptor: await client.resolveCodeBlockEditor({ providerId: 'p', language: 'text' }),
			seen,
		}, {
			first: { tokens: [], colorMap: ['first'] },
			second: { tokens: [], colorMap: ['second'] },
			descriptor: { descriptor: { html: '<div></div>', runtimeKey: 'editor', contentType: 'text' } },
			seen: [
				{ start: 0, endExclusive: 2, text: 'comment', version },
				{ runtimeId: 'one', message: { nested: ['opaque', 2] } },
			],
		});
	});

	test('routes rename sessions and rejects invalid offsets across RPC', async () => {
		const seen: unknown[] = [];
		const { renderer } = pair({
			prepareRename: params => { seen.push(params); return { start: 2, endExclusive: 8, placeholder: 'Target', version }; },
			rename: params => { seen.push(params); },
			cancelRename: params => { seen.push(params); },
		});
		const client = renderer.get(markdownEditorHost);
		assert.deepStrictEqual(await client.prepareRename({ requestId: 4, offset: 3, version }),
			{ start: 2, endExclusive: 8, placeholder: 'Target', version });
		await client.rename({ requestId: 4, newName: 'New target' });
		await client.cancelRename({ requestId: 4 });
		await assert.rejects(renderer.channel.sendRequest('markdown.editor.host::prepareRename',
			{ requestId: 4, offset: -1, version }), { code: ErrorCode.invalidParams });
		assert.deepStrictEqual(seen, [
			{ requestId: 4, offset: 3, version },
			{ requestId: 4, newName: 'New target' },
			{ requestId: 4 },
		]);
	});

	test('rejects malformed parameters, unknown members, and failed handlers', async () => {
		let comments = 0;
		const openedLinks: { href: string; openToSide?: boolean; middleClick?: boolean }[] = [];
		const { renderer } = pair({
			addComment: () => { comments++; },
			openLink: (message) => {
				if (message.href === 'fail') {
					throw new Error('Link resolution failed');
				}
				openedLinks.push(message);
			},
		});
		await assert.rejects(renderer.channel.sendRequest('markdown.editor.host::addComment', { start: -1, endExclusive: 2, text: '', version }), { code: ErrorCode.invalidParams });
		await assert.rejects(renderer.channel.sendRequest('markdown.editor.host::missing', {}), { code: ErrorCode.methodNotFound });
		await assert.rejects(renderer.get(markdownEditorHost).openLink({ href: 'fail' }), /Link resolution failed/);
		await renderer.get(markdownEditorHost).openLink({ href: 'target', openToSide: true });
		await renderer.get(markdownEditorHost).openLink({ href: 'modal-target', middleClick: true });
		assert.deepStrictEqual(openedLinks, [
			{ href: 'target', openToSide: true },
			{ href: 'modal-target', middleClick: true },
		]);
		assert.strictEqual(comments, 0);
	});

	test('ignores unauthenticated requests and responses from nested frames or old generations', async () => {
		let comments = 0;
		let finish!: () => void;
		const { renderer, hostInbox, rendererInbox } = pair({
			addComment: () => { comments++; },
			history: () => new Promise<void>(resolve => finish = resolve),
		});
		const forged = { jsonrpc: '2.0', id: 8, method: 'markdown.editor.host::addComment', params: { start: 0, endExclusive: 0, text: 'attack', version } };
		hostInbox.deliver({ channel: 'markdownEditor', message: forged });
		hostInbox.deliver({ channel: 'markdownEditor', messageSecret: 'old-secret', message: forged });
		const pending = renderer.get(markdownEditorHost).history({ command: 'undo' });
		let settled = false;
		void pending.then(() => settled = true);
		rendererInbox.deliver({ channel: 'markdownEditor', messageSecret: 'wrong', message: { jsonrpc: '2.0', id: 1, result: null } });
		await Promise.resolve();
		assert.deepStrictEqual({ comments, settled }, { comments: 0, settled: false });
		finish();
		await pending;
	});

	test('close rejects pending calls, aborts incoming work, and detaches listeners', async () => {
		let signal: AbortSignal | undefined;
		let finish!: () => void;
		const { host, renderer, hostInbox, rendererInbox } = pair({
			history: (_params, _context, stream) => {
				signal = stream.signal;
				return new Promise<void>(resolve => finish = resolve);
			},
		});
		const pending = renderer.get(markdownEditorHost).history({ command: 'redo' });
		const rejected = assert.rejects(pending, { code: ErrorCode.peerDisconnected });
		host.close();
		renderer.close();
		await rejected;
		finish();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({
			aborted: signal?.aborted,
			hostListeners: hostInbox.size,
			rendererListeners: rendererInbox.size,
		}, { aborted: true, hostListeners: 0, rendererListeners: 0 });
	});

	test('reports delivery rejection and buffers until a listener is attached', async () => {
		const inbox = new Inbox();
		const transport = new MarkdownEditorRpcTransport('secret', () => Promise.resolve(false), listener => inbox.subscribe(listener));
		disposables.push(transport);
		const message: JsonRpcMessage = { jsonrpc: '2.0', id: 1, method: 'ready' };
		inbox.deliver({ channel: 'markdownEditor', messageSecret: 'secret', message });
		const received: JsonRpcMessage[] = [];
		transport.setListener(value => received.push(value));
		const second: JsonRpcMessage = { jsonrpc: '2.0', id: 2, method: 'edit' };
		inbox.deliver({ channel: 'markdownEditor', messageSecret: 'secret', message: second });
		await Promise.resolve();
		assert.deepStrictEqual(received, [message, second]);
		await assert.rejects(transport.send(message), /rejected RPC message/);
		transport.dispose();
		await assert.rejects(transport.send(message), /disposed/);
	});
});

class Inbox {
	private readonly _listeners = new Set<(value: unknown) => void>();
	readonly messages: unknown[] = [];

	get size(): number {
		return this._listeners.size;
	}

	subscribe(listener: (value: unknown) => void): { dispose(): void } {
		this._listeners.add(listener);
		return { dispose: () => this._listeners.delete(listener) };
	}

	deliver(value: unknown): void {
		const serialized: unknown = JSON.parse(JSON.stringify(value));
		this.messages.push(serialized);
		for (const listener of this._listeners) {
			listener(serialized);
		}
	}
}
