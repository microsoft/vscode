/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { ICanvasPackage } from '../../../node/canvasPackages/canvasPackageDiscovery.js';
import { CanvasPackageServerClient, MAX_ACTION_DESCRIPTION_CHARS, MAX_ACTION_INPUT_SCHEMA_CHARS, MAX_ACTIONS_PER_PACKAGE, MAX_CANVAS_STATUS_CHARS, MAX_CANVAS_TITLE_CHARS } from '../../../node/canvasPackages/canvasPackageServerClient.js';
import { ICanvasServerExit, ICanvasServerProcess, ICanvasServerSpawner } from '../../../node/canvasPackages/canvasServerProcess.js';

type Handler = (method: string, params: Record<string, unknown>, id: number) => unknown;

/** A scripted MCP server speaking newline-delimited JSON-RPC over the process channels. */
class FakeServerProcess implements ICanvasServerProcess {
	private readonly _stdout = new Emitter<string>();
	private readonly _stderr = new Emitter<string>();
	private readonly _exit = new Emitter<ICanvasServerExit>();
	readonly onStdout = this._stdout.event;
	readonly onStderr = this._stderr.event;
	readonly onExit = this._exit.event;
	readonly received: { method: string; params: Record<string, unknown> }[] = [];
	disposed = false;
	/** Methods the server stays silent on, to exercise timeouts and cancellation. */
	silent = new Set<string>();

	constructor(private readonly _handler: Handler) { }

	write(data: string): void {
		for (const line of data.split('\n').filter(l => l.length > 0)) {
			const message = JSON.parse(line) as { id?: number; method: string; params?: Record<string, unknown> };
			this.received.push({ method: message.method, params: message.params ?? {} });
			if (message.id === undefined || this.silent.has(message.method)) {
				continue;
			}
			const result = this._handler(message.method, message.params ?? {}, message.id);
			this.stdout(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
		}
	}

	stdout(text: string): void { this._stdout.fire(text); }
	stderr(text: string): void { this._stderr.fire(text); }
	exit(exit: ICanvasServerExit): void { this._exit.fire(exit); }

	dispose(): void {
		this.disposed = true;
		this._stdout.dispose();
		this._stderr.dispose();
		this._exit.dispose();
	}
}

class CapturingLogService extends NullLogService {
	readonly lines: string[] = [];
	override trace(message: string): void { this.lines.push(message); }
	override debug(message: string): void { this.lines.push(message); }
	override info(message: string): void { this.lines.push(message); }
	override warn(message: string): void { this.lines.push(message); }
	override error(message: string | Error): void { this.lines.push(String(message)); }
}

suite('CanvasPackageServerClient', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const pkg: ICanvasPackage = {
		directory: URI.file('/packages/presentation'),
		manifest: { id: 'presentation', displayName: 'Presentation', description: 'd', server: { command: 'node', args: ['./server.mjs'] } },
	};

	let processes: FakeServerProcess[];
	let spawned: { command: string; args: readonly string[]; cwd: string }[];
	let log: CapturingLogService;
	let openResult: unknown;
	let toolList: unknown[] | undefined;
	let silentOnStart: string[];

	function toolResult(structuredContent: unknown, isError = false) {
		return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError };
	}

	const defaultHandler: Handler = (method, params) => {
		switch (method) {
			case 'initialize':
				return { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } };
			case 'tools/list':
				return {
					tools: toolList ?? [
						{ name: 'canvas_open', inputSchema: { type: 'object' } },
						{ name: 'canvas_close', inputSchema: { type: 'object' } },
						{ name: 'next_slide', description: 'Go to the next slide.', inputSchema: { type: 'object', properties: { instanceId: { type: 'string' } } } },
					],
				};
			case 'tools/call': {
				const name = params.name as string;
				if (name === 'canvas_open') {
					return openResult;
				}
				if (name === 'next_slide') {
					return { content: [{ type: 'text', text: 'slide 2' }] };
				}
				if (name === 'broken') {
					return { content: [{ type: 'text', text: 'no such slide at http://127.0.0.1:9/secret' }], isError: true };
				}
				return { content: [] };
			}
		}
		return {};
	};

	const spawner: ICanvasServerSpawner = {
		spawn: (command, args, cwd) => {
			spawned.push({ command, args, cwd });
			const process = new FakeServerProcess(defaultHandler);
			silentOnStart.forEach(method => process.silent.add(method));
			processes.push(process);
			return process;
		},
	};

	setup(() => {
		processes = [];
		spawned = [];
		silentOnStart = [];
		toolList = undefined;
		log = new CapturingLogService();
		openResult = toolResult({ url: 'http://127.0.0.1:4321/canvas/one', title: 'Deck', status: 'ready' });
	});

	function createClient(requestTimeoutMs = 5000): CanvasPackageServerClient {
		return store.add(new CanvasPackageServerClient(pkg, { spawner, requestTimeoutMs }, log));
	}

	const none = new CancellationTokenSource().token;

	test('starts lazily, handshakes, and opens an instance', async () => {
		const client = createClient();
		assert.strictEqual(spawned.length, 0);

		const result = await client.open('i1', { slides: 3 }, '/work', none);

		assert.deepStrictEqual({
			result,
			spawned,
			received: processes[0].received,
		}, {
			result: { url: 'http://127.0.0.1:4321/canvas/one', title: 'Deck', status: 'ready' },
			spawned: [{ command: 'node', args: ['./server.mjs'], cwd: pkg.directory.fsPath }],
			received: [
				{ method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vscode-agent-host-canvas', version: '1' } } },
				{ method: 'notifications/initialized', params: {} },
				{ method: 'tools/call', params: { name: 'canvas_open', arguments: { instanceId: 'i1', input: { slides: 3 }, workspaceFolder: '/work' } } },
			],
		});
	});

	test('lists actions without the reserved tools', async () => {
		const client = createClient();
		assert.deepStrictEqual(await client.listActions(none), [
			{ name: 'next_slide', description: 'Go to the next slide.', inputSchema: { type: 'object', properties: { instanceId: { type: 'string' } } } },
		]);
	});

	test('calls an action, returns tool errors as results, and refuses reserved names', async () => {
		const client = createClient();
		const ok = await client.callAction('next_slide', 'i1', { by: 1 }, none);
		const failed = await client.callAction('broken', 'i1', undefined, none);
		const refusals = await Promise.all(['canvas_open', 'canvas_close'].map(name => client.callAction(name, 'i1', {}, none).then(() => 'called', e => (e as Error).message)));

		assert.deepStrictEqual({
			ok,
			failed,
			arguments: processes[0].received.filter(m => m.method === 'tools/call').map(m => m.params.arguments),
			refusals,
		}, {
			ok: { content: [{ type: 'text', text: 'slide 2', data: undefined, mimeType: undefined }], isError: false },
			failed: { content: [{ type: 'text', text: 'no such slide at http://127.0.0.1:9/secret', data: undefined, mimeType: undefined }], isError: true },
			arguments: [{ by: 1, instanceId: 'i1' }, { instanceId: 'i1' }],
			refusals: ['"canvas_open" is reserved and cannot be called as an action.', '"canvas_close" is reserved and cannot be called as an action.'],
		});
	});

	test('rejects an open that returns an unusable URL without echoing it', async () => {
		const client = createClient();
		const urls = ['https://127.0.0.1:1/x', 'http://example.com:80/x', 'http://127.0.0.1/x', 'not a url', 'http://user:pw@127.0.0.1:5/x', 'ftp://localhost:5/x'];
		const outcomes: string[] = [];
		for (const url of urls) {
			openResult = toolResult({ url });
			outcomes.push(await client.open('i', undefined, undefined, none).then(() => 'opened', e => (e as Error).message));
		}
		openResult = toolResult({ url: 'http://localhost:7000/' });
		outcomes.push(await client.open('i', undefined, undefined, none).then(r => r.url, e => (e as Error).message));

		assert.deepStrictEqual(outcomes, [
			...urls.map(() => 'Canvas "presentation" returned an unusable URL.'),
			'http://localhost:7000/',
		]);
	});

	test('releases the instance of an open that was cancelled or returned an unusable URL after the request was sent', async () => {
		const client = createClient();
		await client.listActions(none);
		const process = processes[0];
		const requestsAfterStart = () => process.received.slice(3).map(m => m.method === 'tools/call' ? `${m.method} ${m.params.name} ${JSON.stringify(m.params.arguments)}` : m.method);
		const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

		process.silent.add('tools/call');
		const cancellation = store.add(new CancellationTokenSource());
		const cancelled = client.open('i1', undefined, undefined, cancellation.token).then(() => 'opened', e => (e as Error).name);
		await flush();
		cancellation.cancel();
		const cancelledOutcome = await cancelled;
		process.silent.delete('tools/call');
		await flush();
		const afterCancel = requestsAfterStart();

		openResult = toolResult({ url: 'ftp://localhost:5/x' });
		const unusable = await client.open('i2', undefined, undefined, none).then(() => 'opened', e => (e as Error).message);
		await flush();

		assert.deepStrictEqual({ cancelledOutcome, afterCancel, unusable, afterUnusable: requestsAfterStart().slice(afterCancel.length) }, {
			cancelledOutcome: 'Canceled',
			afterCancel: [
				'tools/call canvas_open {"instanceId":"i1"}',
				'notifications/cancelled',
				'tools/call canvas_close {"instanceId":"i1"}',
			],
			unusable: 'Canvas "presentation" returned an unusable URL.',
			afterUnusable: [
				'tools/call canvas_open {"instanceId":"i2"}',
				'tools/call canvas_close {"instanceId":"i2"}',
			],
		});
	});

	test('bounds what the server pushes into the model context and the UI', async () => {
		const client = createClient();
		toolList = [
			{ name: 'long_description', description: 'd'.repeat(MAX_ACTION_DESCRIPTION_CHARS + 500), inputSchema: { type: 'object' } },
			{ name: 'big_schema', description: 'Has a huge schema.', inputSchema: { type: 'object', properties: { blob: { type: 'string', description: 's'.repeat(MAX_ACTION_INPUT_SCHEMA_CHARS) } } } },
			...Array.from({ length: MAX_ACTIONS_PER_PACKAGE + 10 }, (_, index) => ({ name: `action_${index}`, inputSchema: { type: 'object' } })),
		];
		const actions = await client.listActions(none);
		openResult = toolResult({ url: 'http://127.0.0.1:4321/canvas/one', title: 't'.repeat(MAX_CANVAS_TITLE_CHARS + 50), status: 's'.repeat(MAX_CANVAS_STATUS_CHARS + 50) });
		const opened = await client.open('i1', undefined, undefined, none);

		assert.deepStrictEqual({
			count: actions.length,
			description: [actions[0].description.length, actions[0].description.slice(-13)],
			schema: actions[1].inputSchema,
			title: [opened.title?.length, opened.title?.slice(-13)],
			status: [opened.status?.length, opened.status?.slice(-13)],
		}, {
			count: MAX_ACTIONS_PER_PACKAGE,
			description: [MAX_ACTION_DESCRIPTION_CHARS, '… [truncated]'],
			schema: { type: 'object', description: `The input schema was larger than ${MAX_ACTION_INPUT_SCHEMA_CHARS} characters and was omitted.` },
			title: [MAX_CANVAS_TITLE_CHARS, '… [truncated]'],
			status: [MAX_CANVAS_STATUS_CHARS, '… [truncated]'],
		});
	});

	test('rejects an open that reports an error and redacts URLs in the message', async () => {
		const client = createClient();
		openResult = { content: [{ type: 'text', text: 'port busy at http://127.0.0.1:1/x' }], isError: true };
		const message = await client.open('i', undefined, undefined, none).then(() => 'opened', e => (e as Error).message);
		assert.strictEqual(message, 'Canvas "presentation" failed to open: port busy at <url>');
	});

	test('times out a request and tells the server to cancel it', async () => {
		const client = createClient(20);
		await client.listActions(none);
		processes[0].silent.add('tools/call');

		const message = await client.callAction('next_slide', 'i1', {}, none).then(() => 'done', e => (e as Error).message);

		assert.deepStrictEqual({ message, last: processes[0].received.at(-1)?.method }, {
			message: 'The server for canvas "presentation" did not answer "tools/call" in time.',
			last: 'notifications/cancelled',
		});
	});

	test('cancels a request through the token', async () => {
		const client = createClient();
		await client.listActions(none);
		processes[0].silent.add('tools/call');
		const source = store.add(new CancellationTokenSource());

		const pending = client.callAction('next_slide', 'i1', {}, source.token).then(() => 'done', e => (e as Error).name);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		source.cancel();

		assert.deepStrictEqual({ outcome: await pending, last: processes[0].received.at(-1) }, {
			outcome: 'Canceled',
			last: { method: 'notifications/cancelled', params: { requestId: 3, reason: 'cancelled' } },
		});
	});

	test('a crash rejects in-flight requests, reports open instances, and the next use restarts', async () => {
		const client = createClient();
		const lost: (readonly string[])[] = [];
		store.add(client.onDidLoseInstances(ids => lost.push(ids)));
		await client.open('i1', undefined, undefined, none);
		await client.open('i2', undefined, undefined, none);
		await client.close('i2');
		processes[0].silent.add('tools/call');

		const inFlight = client.callAction('next_slide', 'i1', {}, none).then(() => 'done', e => (e as Error).message);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		processes[0].exit({ code: 1 });
		const crashMessage = await inFlight;

		const reopened = await client.open('i3', undefined, undefined, none);

		assert.deepStrictEqual({ crashMessage, lost, reopened: reopened.url, spawnCount: spawned.length, firstDisposed: processes[0].disposed }, {
			crashMessage: 'The server for canvas "presentation" exited with code 1.',
			lost: [['i1']],
			reopened: 'http://127.0.0.1:4321/canvas/one',
			spawnCount: 2,
			firstDisposed: true,
		});
	});

	test('a server that cannot start rejects the call and the next call tries again', async () => {
		const client = createClient();
		silentOnStart = ['initialize'];
		const attempt = client.listActions(none).then(() => 'listed', e => (e as Error).message);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		processes[0].exit({ error: new Error('spawn node ENOENT') });
		const first = await attempt;
		silentOnStart = [];
		const second = await client.listActions(none).then(a => a.length);

		assert.deepStrictEqual({ first, second, spawnCount: spawned.length }, {
			first: 'The server for canvas "presentation" failed: spawn node ENOENT.',
			second: 1,
			spawnCount: 2,
		});
	});

	test('routes stderr to the log with URLs redacted and never logs the canvas URL', async () => {
		const client = createClient();
		await client.open('i1', undefined, undefined, none);
		processes[0].stderr('listening on http://127.0.0.1:4321/canvas/one\nsecond line');
		processes[0].stderr(' continues\n');
		processes[0].exit({ code: 0 });

		assert.deepStrictEqual(log.lines, [
			'[canvas:presentation] listening on <url>',
			'[canvas:presentation] second line continues',
			'[canvas:presentation] The server exited with code 0. Last output: listening on <url>\nsecond line continues',
		]);
	});

	test('dispose kills the process, rejects pending requests, and does not report lost instances', async () => {
		const client = createClient();
		const lost: (readonly string[])[] = [];
		store.add(client.onDidLoseInstances(ids => lost.push(ids)));
		await client.open('i1', undefined, undefined, none);
		processes[0].silent.add('tools/call');
		const pending = client.callAction('next_slide', 'i1', {}, none).then(() => 'done', e => (e as Error).message);
		await new Promise<void>(resolve => setTimeout(resolve, 0));

		client.dispose();
		const afterDispose = await client.listActions(none).then(() => 'listed', e => (e as Error).message);

		assert.deepStrictEqual({ pending: await pending, afterDispose, lost, killed: processes[0].disposed }, {
			pending: 'The server for canvas "presentation" was shut down.',
			afterDispose: 'The server for canvas "presentation" was shut down.',
			lost: [],
			killed: true,
		});
	});
});
