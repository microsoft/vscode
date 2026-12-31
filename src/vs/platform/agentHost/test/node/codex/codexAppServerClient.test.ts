/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { PassThrough } from 'stream';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	CodexAppServerClient,
	JsonRpcError,
	JsonRpcErrorCode,
	type ICodexAppServerTransport,
} from '../../../node/codex/codexAppServerClient.js';

// #region In-memory fake transport
//
// Two `PassThrough` streams paired so the test's "peer" side reads what
// the client writes, and vice versa. Mirrors the shape of a real spawned
// process from the client's perspective.

interface IFakePeer {
	readonly transport: ICodexAppServerTransport;
	/** Lines the client wrote (sent to the server). */
	readonly outbound: PassThrough;
	readonly killCount: number;
	/** Inject a wire message from server → client. Newline-terminated. */
	push(message: object): void;
	/** Simulate the codex process exiting. */
	exit(code: number | null, signal?: NodeJS.Signals | null): void;
	dispose(): void;
}

function makeFakePeer(): IFakePeer {
	const clientStdin = new PassThrough();   // client writes here, peer reads
	const clientStdout = new PassThrough();  // peer writes here, client reads
	const exitEmitter = new Emitter<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>();
	const onceExitListeners: ((e: { readonly code: number | null; readonly signal: NodeJS.Signals | null }) => void)[] = [];
	let killed = false;
	let killCount = 0;
	const fireExit = (e: { readonly code: number | null; readonly signal: NodeJS.Signals | null }) => {
		exitEmitter.fire(e);
		for (const listener of onceExitListeners.splice(0)) {
			listener(e);
		}
	};

	const transport: ICodexAppServerTransport = {
		stdin: clientStdin,
		stdout: clientStdout,
		kill(_signal) {
			killCount++;
			if (killed) {
				return false;
			}
			killed = true;
			fireExit({ code: null, signal: _signal ?? null });
			return true;
		},
		onExit: exitEmitter.event,
		onExitOnce(listener) {
			onceExitListeners.push(listener);
		},
	};

	return {
		transport,
		outbound: clientStdin,
		get killCount() { return killCount; },
		push(message: object) {
			clientStdout.write(JSON.stringify(message) + '\n');
		},
		exit(code, signal = null) {
			fireExit({ code, signal });
		},
		dispose() {
			// A client that is disposed later would otherwise start a timer to kill the process, which outlives the test.
			fireExit({ code: 0, signal: null });
			exitEmitter.dispose();
			clientStdin.destroy();
			clientStdout.destroy();
		},
	};
}

/**
 * Consume newline-delimited JSON from a stream. Resolves with the next
 * complete message; rejects if `timeoutMs` elapses or the stream ends.
 */
function readNextMessage(stream: PassThrough, timeoutMs = 1_000): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let buf = '';
		const onData = (chunk: Buffer | string) => {
			buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
			const nl = buf.indexOf('\n');
			if (nl < 0) {
				return;
			}
			const line = buf.slice(0, nl).trim();
			cleanup();
			try {
				resolve(JSON.parse(line));
			} catch (err) {
				reject(err);
			}
		};
		const onEnd = () => {
			cleanup();
			reject(new Error('stream ended before message arrived'));
		};
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error('timed out waiting for message'));
		}, timeoutMs);
		const cleanup = () => {
			clearTimeout(timer);
			stream.off('data', onData);
			stream.off('end', onEnd);
		};
		stream.on('data', onData);
		stream.on('end', onEnd);
	});
}

// #endregion

suite('CodexAppServerClient', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('request roundtrip resolves with typed result', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		// Issue a request and capture what's written on the wire.
		const responsePromise = client.request<'getAuthStatus'>('getAuthStatus', { refreshToken: false, includeToken: false });
		const sent = await readNextMessage(peer.outbound) as { id: number; method: string; params: unknown };
		assert.strictEqual(sent.method, 'getAuthStatus');
		assert.deepStrictEqual(sent.params, { refreshToken: false, includeToken: false });
		assert.strictEqual(typeof sent.id, 'number');

		// Reply with success.
		peer.push({ id: sent.id, result: { authMode: 'apikey' } });
		const result = await responsePromise as { authMode: string };
		assert.deepStrictEqual(result, { authMode: 'apikey' });
	});

	test('request preserves omitted and supplied optional params', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const sent: object[] = [];
		for (const params of [undefined, { excludeResetCreditDetails: true }]) {
			const response = client.request('account/rateLimits/read', params);
			const message = await readNextMessage(peer.outbound) as { id: number };
			sent.push(message);
			peer.push({ id: message.id, result: {} });
			await response;
		}
		assert.deepStrictEqual(sent, [
			{ id: 1, method: 'account/rateLimits/read' },
			{ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } },
		]);
	});

	test('request includes W3C trace context when provided', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const responsePromise = client.request('getAuthStatus', { refreshToken: false, includeToken: false }, {
			traceId: '1'.repeat(32),
			spanId: '2'.repeat(16),
			traceparent: `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`,
			tracestate: 'vendor=value',
		});
		const sent = await readNextMessage(peer.outbound) as { id: number; trace: unknown };
		assert.deepStrictEqual(sent.trace, {
			traceparent: `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`,
			tracestate: 'vendor=value',
		});
		peer.push({ id: sent.id, result: { authMode: 'apikey' } });
		await responsePromise;
	});

	test('request rejects with JsonRpcError on error envelope', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const responsePromise = client.request('getAuthStatus', { refreshToken: false, includeToken: false });
		const sent = await readNextMessage(peer.outbound) as { id: number };
		peer.push({ id: sent.id, error: { code: -32001, message: 'overloaded' } });
		await assert.rejects(responsePromise, (err: unknown) => {
			assert.ok(err instanceof JsonRpcError, 'expected JsonRpcError');
			assert.strictEqual(err.code, -32001);
			assert.match(err.message, /overloaded/);
			return true;
		});
	});

	test('request response ids must match the numeric id exactly', async () => {
		const peer = store.add(makeFakePeer());
		const logs: { level: string; message: string }[] = [];
		const client = store.add(new CodexAppServerClient(peer.transport, (level, message) => logs.push({ level, message })));
		const responsePromise = client.request<'getAuthStatus'>('getAuthStatus', { refreshToken: false, includeToken: false });
		const sent = await readNextMessage(peer.outbound) as { id: number };

		peer.push({ id: String(sent.id), result: { authMode: 'apikey' } });
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual(logs, [{ level: 'warn', message: `unsolicited response id=${sent.id}` }]);

		peer.push({ id: sent.id, result: { authMode: 'apikey' } });
		assert.deepStrictEqual(await responsePromise, { authMode: 'apikey' });
	});

	test('notify writes a payload with no id', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		client.notify('initialized', undefined as never);
		const sent = await readNextMessage(peer.outbound) as { id?: unknown; method: string; params?: unknown };
		assert.strictEqual(sent.method, 'initialized');
		assert.strictEqual(sent.id, undefined);
		assert.strictEqual(sent.params, undefined);
	});

	test('server notification is delivered to registered handler', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const received: unknown[] = [];
		const handle = client.onNotification('thread/started', params => received.push(params));
		peer.push({ method: 'thread/started', params: { thread: { id: 'thr_x' } } });
		// Give the data event a tick.
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual(received, [{ thread: { id: 'thr_x' } }]);
		handle.dispose();
	});

	test('unhandled server notification is dropped with a warning', async () => {
		const peer = store.add(makeFakePeer());
		const logs: { level: string; message: string }[] = [];
		const client = store.add(new CodexAppServerClient(peer.transport, (level, message) => logs.push({ level, message })));
		let invoked = false;
		const handle = client.onNotification('thread/started', () => { invoked = true; });
		peer.push({ method: 'made-up/method', params: { anything: 1 } });
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual({ invoked, logs }, {
			invoked: false,
			logs: [{ level: 'warn', message: 'dropping unhandled notification: made-up/method' }],
		});
		handle.dispose();
	});

	test('server request without handler returns MethodNotFound', async () => {
		const peer = store.add(makeFakePeer());
		store.add(new CodexAppServerClient(peer.transport));
		peer.push({ id: 99, method: 'item/tool/requestUserInput', params: { questions: [] } });
		const reply = await readNextMessage(peer.outbound) as { id: number; error: { code: number; message: string } };
		assert.strictEqual(reply.id, 99);
		assert.strictEqual(reply.error.code, JsonRpcErrorCode.MethodNotFound);
	});

	test('server request with handler returns result envelope', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const handle = client.onRequest('item/tool/requestUserInput', _params => ({
			result: { answers: { test: { answers: ['ok'] } } },
		}));
		peer.push({ id: 7, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'test', label: 'go?' }] } });
		const reply = await readNextMessage(peer.outbound) as { id: number; result: unknown };
		assert.strictEqual(reply.id, 7);
		assert.deepStrictEqual(reply.result, { answers: { test: { answers: ['ok'] } } });
		handle.dispose();
	});

	test('a server request that is repeated before or after its answer is handled once', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const answer = new DeferredPromise<void>();
		const handled: string[] = [];
		const handle = client.onRequest('item/tool/requestUserInput', async params => {
			handled.push(params.itemId);
			await answer.p;
			return { result: { answers: {} } };
		});
		const question = { id: 3, method: 'item/tool/requestUserInput', params: { itemId: 'question', questions: [] } };
		peer.push(question);
		peer.push(question);
		await new Promise(r => setImmediate(r));
		const firstReply = readNextMessage(peer.outbound);
		await answer.complete();
		const replies = [await firstReply];
		const secondReply = readNextMessage(peer.outbound);
		peer.push(question);
		peer.push({ ...question, id: 4, params: { itemId: 'next question', questions: [] } });
		replies.push(await secondReply);

		assert.deepStrictEqual({ handled, replies }, {
			handled: ['question', 'next question'],
			replies: [{ id: 3, result: { answers: {} } }, { id: 4, result: { answers: {} } }],
		});
		handle.dispose();
	});

	test('server request handler throwing is converted to InternalError', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const handle = client.onRequest('item/tool/requestUserInput', () => {
			throw new Error('boom');
		});
		peer.push({ id: 8, method: 'item/tool/requestUserInput', params: { questions: [] } });
		const reply = await readNextMessage(peer.outbound) as { id: number; error: { code: number; message: string } };
		assert.strictEqual(reply.error.code, JsonRpcErrorCode.InternalError);
		assert.match(reply.error.message, /boom/);
		handle.dispose();
	});

	test('process exit rejects in-flight requests', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const responsePromise = client.request('getAuthStatus', { refreshToken: false, includeToken: false });
		// Consume the outbound write so the request is fully dispatched.
		await readNextMessage(peer.outbound);
		peer.exit(1);
		await assert.rejects(responsePromise, (err: unknown) => {
			assert.ok(err instanceof JsonRpcError, 'expected JsonRpcError');
			return true;
		});
	});

	test('dispose rejects pending requests with CancellationError', async () => {
		const peer = makeFakePeer();
		const client = new CodexAppServerClient(peer.transport);
		const responsePromise = client.request('getAuthStatus', { refreshToken: false, includeToken: false });
		await readNextMessage(peer.outbound);
		client.dispose();
		await assert.rejects(responsePromise, (err: unknown) => err instanceof CancellationError);
		peer.dispose();
	});

	test('dispose cancels grace kill when transport exits cleanly', async () => {
		const peer = makeFakePeer();
		const client = new CodexAppServerClient(peer.transport, undefined, 1);
		client.dispose();
		peer.exit(0);
		await new Promise(resolve => setTimeout(resolve, 5));
		assert.strictEqual(peer.killCount, 0);
		peer.dispose();
	});

	test('handles multiple messages arriving in a single chunk', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const received: string[] = [];
		const h1 = client.onNotification('thread/started', () => received.push('a'));
		const h2 = client.onNotification('turn/started', () => received.push('b'));
		// Two NDJSON lines in one chunk.
		peer.transport.stdout.emit('data', JSON.stringify({ method: 'thread/started', params: { thread: { id: 't' } } }) + '\n' + JSON.stringify({ method: 'turn/started', params: { turn: { id: 'x' } } }) + '\n');
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual(received, ['a', 'b']);
		h1.dispose();
		h2.dispose();
	});

	test('partial line is buffered until newline arrives', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const received: unknown[] = [];
		const handle = client.onNotification('thread/started', params => received.push(params));
		const json = JSON.stringify({ method: 'thread/started', params: { thread: { id: 'split' } } }) + '\n';
		peer.transport.stdout.emit('data', json.slice(0, 10));
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual(received, []);
		peer.transport.stdout.emit('data', json.slice(10));
		await new Promise(r => setImmediate(r));
		assert.deepStrictEqual(received, [{ thread: { id: 'split' } }]);
		handle.dispose();
	});

	test('large response split into many small chunks is assembled once', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const responsePromise = client.request('getAuthStatus', { refreshToken: false, includeToken: false });
		const sent = await readNextMessage(peer.outbound) as { id: number };
		const history = 'x'.repeat(8 * 1024 * 1024);
		const json = JSON.stringify({ id: sent.id, result: { history } }) + '\n';
		const start = Date.now();
		for (let i = 0; i < json.length; i += 1024) {
			peer.transport.stdout.emit('data', json.slice(i, i + 1024));
		}
		const elapsed = Date.now() - start;
		const result = await responsePromise as { history: string };
		assert.deepStrictEqual({ length: result.history.length, fast: elapsed < 5_000 }, { length: history.length, fast: true });
	});

	test('chunk boundaries keep message order, CRLF, Unicode and recover from malformed lines', async () => {
		const peer = store.add(makeFakePeer());
		const client = store.add(new CodexAppServerClient(peer.transport));
		const received: unknown[] = [];
		const handle = client.onNotification('thread/started', params => received.push(params));
		const wire = '\r\n'
			+ JSON.stringify({ method: 'thread/started', params: { thread: { id: '🐦 ü\nα' } } }) + '\r\n'
			+ 'not json\n'
			+ JSON.stringify({ method: 'thread/started', params: { thread: { id: 'b' } } }) + '\n'
			+ JSON.stringify({ method: 'thread/started', params: { thread: { id: 'c' } } }) + '\n';
		for (const size of [1, 2, 3, 7, wire.length]) {
			for (let i = 0; i < wire.length; i += size) {
				const piece = wire.slice(i, i + size);
				peer.transport.stdout.emit('data', size === wire.length ? Buffer.from(piece, 'utf8') : piece);
			}
		}
		await new Promise(r => setImmediate(r));
		const ids = (received as { thread: { id: string } }[]).map(p => p.thread.id);
		assert.deepStrictEqual(ids, Array.from({ length: 5 }, () => ['🐦 ü\nα', 'b', 'c']).flat());
		handle.dispose();
	});
});
