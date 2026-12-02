/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import type { AddressInfo } from 'net';
import type * as wsTypes from 'ws';
import { DeferredPromise } from '../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { CloudSandboxPortRelayResult } from '../../common/cloudSandboxPortRelay.js';
import { CloudSandboxPortRelayService } from '../../node/cloudSandboxPortRelayService.js';

const ACCESS_TOKEN = 'test-token';

interface IUpstream {
	readonly requests: { readonly path: string | undefined; readonly authorization: string | undefined; readonly protocol: string | undefined }[];
	url(path: string): string;
	/** The next connection the relay makes. */
	nextConnection(): Promise<wsTypes.WebSocket>;
}

/** A forwarded port that requires the bearer token, answers `/status/<code>` with that status, and greets connections with a binary message. */
async function startUpstream(ws: typeof wsTypes, httpModule: typeof http, store: Pick<DisposableStore, 'add'>): Promise<IUpstream> {
	const requests: IUpstream['requests'] = [];
	let connection = new DeferredPromise<wsTypes.WebSocket>();
	const wss = new ws.WebSocketServer({ noServer: true, handleProtocols: protocols => protocols.has('binary') ? 'binary' : false });
	const server = httpModule.createServer();
	server.on('upgrade', (req, socket, head) => {
		requests.push({ path: req.url, authorization: req.headers.authorization, protocol: req.headers['sec-websocket-protocol'] });
		const status = req.headers.authorization !== `Bearer ${ACCESS_TOKEN}` ? 401 : Number(/^\/status\/(?<status>\d+)$/.exec(req.url ?? '')?.groups?.status ?? 0);
		if (status) {
			socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
			return;
		}
		wss.handleUpgrade(req, socket, head, client => {
			client.send(Buffer.from('RFB 003.008\n'), { binary: true });
			const current = connection;
			connection = new DeferredPromise();
			current.complete(client);
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	store.add(toDisposable(() => {
		for (const client of wss.clients) {
			client.terminate();
		}
		wss.close();
		server.close();
	}));
	return { requests, url: path => `ws://127.0.0.1:${port}${path}`, nextConnection: () => connection.p };
}

interface IClient {
	readonly socket: wsTypes.WebSocket;
	readonly messages: { readonly text: string; readonly isBinary: boolean }[];
	readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
}

/** Connects like the viewer does. Resolves with the HTTP status when the upgrade is rejected, or `refused` when the connection is. */
function connect(ws: typeof wsTypes, store: Pick<DisposableStore, 'add'>, url: string): Promise<IClient | number | 'refused'> {
	const socket = new ws.WebSocket(url, ['binary']);
	store.add(toDisposable(() => socket.terminate()));
	const messages: IClient['messages'] = [];
	const closed = new DeferredPromise<{ readonly code: number; readonly reason: string }>();
	socket.on('message', (data, isBinary) => messages.push({ text: String(data), isBinary }));
	socket.on('close', (code, reason) => closed.complete({ code, reason: String(reason) }));
	return new Promise(resolve => {
		socket.on('error', () => resolve('refused'));
		socket.once('open', () => resolve({ socket, messages, closed: closed.p }));
		socket.once('unexpected-response', (_req, res) => {
			res.resume();
			socket.terminate();
			resolve(res.statusCode ?? 0);
		});
	});
}

function onMessage(socket: wsTypes.WebSocket): Promise<{ readonly text: string; readonly isBinary: boolean }> {
	return new Promise(resolve => socket.once('message', (data, isBinary) => resolve({ text: String(data), isBinary })));
}

function onClose(socket: wsTypes.WebSocket): Promise<number> {
	return new Promise(resolve => socket.once('close', code => resolve(code)));
}

function openedUrl(result: CloudSandboxPortRelayResult): string {
	assert.strictEqual(result.kind, 'opened');
	return result.url;
}

suite('CloudSandboxPortRelayService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let ws: typeof wsTypes;
	let httpModule: typeof http;

	suiteSetup(async () => {
		[ws, httpModule] = await Promise.all([import('ws'), import('http')]);
	});

	test('relays binary messages both ways through a one-time loopback address', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = store.add(new CloudSandboxPortRelayService(new NullLogService()));
		const connection = upstream.nextConnection();
		const result = await service.open({ url: upstream.url('/vnc?tunnel=1'), accessToken: ACCESS_TOKEN, protocols: ['binary'] });
		const url = openedUrl(result);
		const relayed = await connection;

		const wrongPath = await connect(ws, store, url.replace(/\/[0-9a-f]+$/, '/wrong'));
		const client = await connect(ws, store, url);
		assert.ok(typeof client === 'object');
		const second = await connect(ws, store, url);
		const received = onMessage(relayed);
		client.socket.send(Buffer.from('client-init'), { binary: true });

		assert.deepStrictEqual({
			url: /^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/.test(url),
			requests: upstream.requests,
			wrongPath,
			second,
			protocol: client.socket.protocol,
			toViewer: client.messages,
			toPort: await received,
		}, {
			url: true,
			requests: [{ path: '/vnc?tunnel=1', authorization: `Bearer ${ACCESS_TOKEN}`, protocol: 'binary' }],
			wrongPath: 404,
			// The relay stops listening once its viewer connects.
			second: 'refused',
			protocol: 'binary',
			toViewer: [{ text: 'RFB 003.008\n', isBinary: true }],
			toPort: { text: 'client-init', isBinary: true },
		});
	});

	test('classifies why the forwarded port could not be opened', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = store.add(new CloudSandboxPortRelayService(new NullLogService()));
		const open = (url: string, accessToken = ACCESS_TOKEN) => service.open({ url, accessToken, protocols: ['binary'] });

		assert.deepStrictEqual([
			await open(upstream.url('/vnc'), 'wrong-token'),
			await open(upstream.url('/status/404')),
			await open(upstream.url('/status/502')),
			await open(upstream.url('/status/500')),
			await open('https://desktop.example/vnc'),
			await open('ws://desktop.example/vnc'),
			await open(upstream.url('/vnc'), ''),
		], [
			{ kind: 'failed', reason: 'unauthorized', status: 401 },
			{ kind: 'failed', reason: 'notFound', status: 404 },
			{ kind: 'failed', reason: 'notListening', status: 502 },
			{ kind: 'failed', reason: 'failed', status: 500 },
			{ kind: 'failed', reason: 'failed' },
			{ kind: 'failed', reason: 'failed' },
			{ kind: 'failed', reason: 'failed' },
		]);
		assert.strictEqual(upstream.requests.length, 4);
	});

	test('mirrors close codes between the viewer and the forwarded port, and closes both when asked', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = store.add(new CloudSandboxPortRelayService(new NullLogService()));
		const open = async () => {
			const connection = upstream.nextConnection();
			const result = await service.open({ url: upstream.url('/vnc'), accessToken: ACCESS_TOKEN, protocols: ['binary'] });
			const client = await connect(ws, store, openedUrl(result));
			assert.ok(typeof client === 'object');
			return { id: result.kind === 'opened' ? result.id : '', relayed: await connection, client };
		};

		const fromPort = await open();
		fromPort.relayed.close(4000, 'desktop stopped');
		const viewerClose = await fromPort.client.closed;

		const fromViewer = await open();
		const portCloseFromViewer = onClose(fromViewer.relayed);
		fromViewer.client.socket.close(4001);

		const closedByService = await open();
		const portCloseFromService = onClose(closedByService.relayed);
		await service.close(closedByService.id);

		assert.deepStrictEqual({
			viewerClose,
			portCloseFromViewer: await portCloseFromViewer,
			portCloseFromService: await portCloseFromService,
			viewerCloseFromService: (await closedByService.client.closed).code,
		}, {
			viewerClose: { code: 4000, reason: 'desktop stopped' },
			portCloseFromViewer: 4001,
			portCloseFromService: 1000,
			viewerCloseFromService: 1000,
		});
	});
});
