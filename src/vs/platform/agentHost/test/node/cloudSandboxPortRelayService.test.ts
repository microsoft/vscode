/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import type { AddressInfo } from 'net';
import type { Duplex } from 'stream';
import type * as wsTypes from 'ws';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ChannelClient, ChannelServer, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../log/common/log.js';
import { INativeHostService } from '../../../native/common/native.js';
import { generateSelfSignedCert } from '../../../tunnel/node/selfSignedCert.js';
import { CLOUD_SANDBOX_PORT_RELAY_CHANNEL, type CloudSandboxPortRelayResult, type ICloudSandboxPortRelayRequest, type ICloudSandboxPortRelayService } from '../../common/cloudSandboxPortRelay.js';
import { CloudSandboxPortRelayService } from '../../node/cloudSandboxPortRelayService.js';

const ACCESS_TOKEN = 'test-token';
const ADDRESS = 'https://12345678-1234-1234-1234-123456789abc--6080.test.adcproxy.io';
const request = { url: ADDRESS, port: 6080, accessToken: ACCESS_TOKEN, protocols: ['binary'] };

interface IUpstream {
	readonly requests: { readonly path: string | undefined; readonly authorization: string | undefined; readonly protocol: string | undefined }[];
	readonly pendingHandshake: Promise<Duplex>;
	url(path: string): string;
	/** The next connection the relay makes. */
	nextConnection(): Promise<wsTypes.WebSocket>;
}

/** A forwarded port that requires the bearer token, answers `/status/<code>` with that status, and greets connections with a binary message. */
async function startUpstream(ws: typeof wsTypes, httpModule: typeof http, store: Pick<DisposableStore, 'add'>): Promise<IUpstream> {
	const requests: IUpstream['requests'] = [];
	const pendingHandshake = new DeferredPromise<Duplex>();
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
		if (req.url === '/pending') {
			store.add(toDisposable(() => socket.destroy()));
			socket.on('error', () => socket.destroy());
			socket.once('end', () => socket.destroy());
			socket.resume();
			pendingHandshake.complete(socket);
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
	return { requests, pendingHandshake: pendingHandshake.p, url: path => `ws://127.0.0.1:${port}${path}`, nextConnection: () => connection.p };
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

	function localRelay(upstream: Pick<IUpstream, 'url'>, path: () => string = () => '/', nativeHost: INativeHostService = new class extends mock<INativeHostService>() {
		override async resolveProxy(): Promise<string> { return 'DIRECT'; }
	}()) {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		return store.add(new class extends CloudSandboxPortRelayService {
			upstreamSocket!: wsTypes.WebSocket;

			protected override connectUpstream(ws: typeof wsTypes, url: URL, request: ICloudSandboxPortRelayRequest, networkOptions: wsTypes.ClientOptions): wsTypes.WebSocket {
				assert.strictEqual(url.href, `${ADDRESS.replace('https:', 'wss:')}/`);
				return this.upstreamSocket = super.connectUpstream(ws, new URL(upstream.url(path())), request, networkOptions);
			}
		}(new NullLogService(), nativeHost, configuration));
	}

	test('rejects unexpected destinations before opening an upstream socket', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const urls = [
			upstream.url('/'), 'wss://localhost/', 'https://example.com/', `${ADDRESS}.example.org`,
			ADDRESS.replace('.test.', '.extra.test.'), ADDRESS.replace('12345678-', 'not-a-uuid-'),
			ADDRESS.replace('--6080', '--6081'), ADDRESS.replace('--6080', '--06080'),
			ADDRESS.replace('https://', 'https://user@'), ADDRESS.replace('https:', 'http:'), ADDRESS.replace('https:', 'wss:'),
			`${ADDRESS}:8443`, `${ADDRESS}/desktop`, `${ADDRESS}/path/..`, `${ADDRESS}/?`, `${ADDRESS}/#`,
		];
		const results = await Promise.all(urls.map(url => service.open({ ...request, url }, generateUuid())));
		assert.deepStrictEqual({ results, requests: upstream.requests }, { results: urls.map(() => ({ kind: 'failed', reason: 'failed' })), requests: [] });
	});

	test('relays binary messages both ways through a one-time loopback address', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const connection = upstream.nextConnection();
		const result = await service.open(request, generateUuid());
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
			requests: [{ path: '/', authorization: `Bearer ${ACCESS_TOKEN}`, protocol: 'binary' }],
			wrongPath: 404,
			// The relay stops listening once its viewer connects.
			second: 'refused',
			protocol: 'binary',
			toViewer: [{ text: 'RFB 003.008\n', isBinary: true }],
			toPort: { text: 'client-init', isBinary: true },
		});
	});

	test('reaches a TLS desktop only through the native proxy and keeps the two credentials separate', async () => {
		const { createServer } = await import('https');
		const { key, cert } = await generateSelfSignedCert();
		const origin = createServer({ key, cert });
		const desktop = new ws.WebSocketServer({ server: origin });
		store.add(toDisposable(() => desktop.close()));
		const originHeaders: (string | undefined)[] = [];
		const connected = new DeferredPromise<wsTypes.WebSocket>();
		desktop.on('connection', (socket, req) => {
			originHeaders.push(req.headers.authorization, req.headers['proxy-authorization']);
			connected.complete(socket);
		});

		const proxy = httpModule.createServer();
		const proxyAuth = `Basic ${Buffer.from('test-user:test-password').toString('base64')}`;
		const tunnels: (string | undefined)[][] = [];
		proxy.on('connect', (req, socket) => {
			store.add(toDisposable(() => socket.destroy()));
			tunnels.push([req.url, req.headers['proxy-authorization'], req.headers.authorization]);
			if (req.headers['proxy-authorization'] !== proxyAuth) {
				socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Desktop"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
				return;
			}
			socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			origin.emit('connection', socket);
		});
		await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
		store.add(toDisposable(() => proxy.close()));
		const { port } = proxy.address() as AddressInfo;
		const lookups: string[] = [];
		// The TLS server has no listening port; only the authenticated CONNECT reaches it.
		const service = localRelay({ url: () => 'wss://tunnelproxy/' }, undefined, new class extends mock<INativeHostService>() {
			override async resolveProxy(url: string) { lookups.push(url); return `PROXY 127.0.0.1:${port}`; }
			override async lookupAuthorization(info: Parameters<INativeHostService['lookupAuthorization']>[0]) {
				lookups.push(`${info.scheme} ${info.host}:${info.port} ${info.realm}`);
				return { username: 'test-user', password: 'test-password' };
			}
			override async loadCertificates() { return [cert]; }
		}());

		const url = openedUrl(await service.open(request, generateUuid()));
		const client = await connect(ws, store, url);
		assert.ok(typeof client === 'object');
		const greeting = onMessage(client.socket);
		(await connected.p).send(Buffer.from('RFB 003.008\n'));
		assert.deepStrictEqual({ lookups, tunnels, originHeaders, greeting: await greeting }, {
			lookups: [`${ADDRESS.replace('https:', 'wss:')}/`, `basic 127.0.0.1:${port} Desktop`],
			tunnels: [['tunnelproxy:443', undefined, undefined], ['tunnelproxy:443', proxyAuth, undefined]],
			originHeaders: [`Bearer ${ACCESS_TOKEN}`, undefined],
			greeting: { text: 'RFB 003.008\n', isBinary: true },
		});
	});

	test('pauses upstream until attachment and until the viewer drains, preserving message types and order', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const connection = upstream.nextConnection();
		const result = await service.open(request, generateUuid());
		const pausedBeforeAttach = service.upstreamSocket.isPaused;
		const remote = await connection;
		const client = await connect(ws, store, openedUrl(result));
		assert.ok(typeof client === 'object');

		const block = Buffer.alloc(256 * 1024, 'x');
		const pausedDuringWrite = new DeferredPromise<boolean>();
		service.upstreamSocket.on('message', data => {
			if (Buffer.isBuffer(data) && data.byteLength === block.byteLength) {
				pausedDuringWrite.complete(service.upstreamSocket.isPaused);
			}
		});
		const receivedBlock = new DeferredPromise<void>();
		client.socket.on('message', data => {
			if (Buffer.isBuffer(data) && data.byteLength === block.byteLength) {
				receivedBlock.complete();
			}
		});
		remote.send('first');
		remote.send(block);
		await receivedBlock.p;
		const last = onMessage(client.socket);
		remote.send('last');
		await last;
		assert.deepStrictEqual({
			pausedBeforeAttach, pausedDuringWrite: await pausedDuringWrite.p,
			messages: client.messages.map(({ text, isBinary }) => [text.length === block.byteLength ? 'block' : text, isBinary]),
		}, {
			pausedBeforeAttach: true, pausedDuringWrite: true,
			messages: [['RFB 003.008\n', true], ['first', false], ['block', true], ['last', false]],
		});
	});

	test('closes only the relay whose decoded messages exceed its pending write budget', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const open = async () => {
			const connection = upstream.nextConnection();
			const client = await connect(ws, store, openedUrl(await service.open(request, generateUuid())));
			assert.ok(typeof client === 'object');
			return { remote: await connection, source: service.upstreamSocket, client };
		};
		const healthy = await open();
		const congested = await open();
		const portClosed = onClose(congested.remote);

		// Model messages already decoded in the current chunk; no wall-clock or OS socket buffer tuning.
		const empty = Buffer.alloc(0);
		for (let i = 0; i <= 1024; i++) {
			congested.source.emit('message', empty, true);
		}
		const received = onMessage(healthy.remote);
		healthy.client.socket.send('still open');
		assert.deepStrictEqual({
			viewerClose: (await congested.client.closed).code, remoteClose: await portClosed, healthy: await received,
		}, { viewerClose: 1009, remoteClose: 1009, healthy: { text: 'still open', isBinary: false } });
	});

	test('rejects a viewer message larger than the relay byte budget without forwarding it', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const connection = upstream.nextConnection();
		const client = await connect(ws, store, openedUrl(await service.open(request, generateUuid())));
		assert.ok(typeof client === 'object');
		const remote = await connection;
		let forwarded = 0;
		remote.on('message', () => forwarded++);
		const disconnected = onClose(remote);
		client.socket.send(Buffer.alloc(8 * 1024 * 1024 + 1));
		await disconnected;
		assert.deepStrictEqual({ code: (await client.closed).code, forwarded }, { code: 1009, forwarded: 0 });
	});

	test('closes a pending handshake over IPC without waiting for its timeout', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream, () => '/pending');
		const toServer = store.add(new Emitter<VSBuffer>());
		const toClient = store.add(new Emitter<VSBuffer>());
		const client = store.add(new ChannelClient({ onMessage: toClient.event, send: buffer => toServer.fire(buffer) }));
		const server = store.add(new ChannelServer({ onMessage: toServer.event, send: buffer => toClient.fire(buffer) }, 'renderer'));
		server.registerChannel(CLOUD_SANDBOX_PORT_RELAY_CHANNEL, ProxyChannel.fromService(service, store.add(new DisposableStore())));
		const proxy = ProxyChannel.toService<ICloudSandboxPortRelayService>(client.getChannel(CLOUD_SANDBOX_PORT_RELAY_CHANNEL));

		const id = generateUuid();
		const beforeHandshake = proxy.open(request, id);
		await proxy.close(id);
		const connectingId = generateUuid();
		const whileConnecting = proxy.open(request, connectingId);
		const socket = await upstream.pendingHandshake;
		const disconnected = new Promise<void>(resolve => socket.once('close', resolve));
		await proxy.close(connectingId);
		await disconnected;
		assert.deepStrictEqual([await beforeHandshake, await whileConnecting, upstream.requests.length], [
			{ kind: 'failed', reason: 'failed' }, { kind: 'failed', reason: 'failed' }, 1,
		]);
	});

	test('classifies why the forwarded port could not be opened', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		let path = '/';
		const service = localRelay(upstream, () => path);
		const open = (upstreamPath: string, accessToken = ACCESS_TOKEN) => {
			path = upstreamPath;
			return service.open({ ...request, accessToken }, generateUuid());
		};

		assert.deepStrictEqual([
			await open('/', 'wrong-token'),
			await open('/status/404'),
			await open('/status/502'),
			await open('/status/500'),
			await open('/', ''),
		], [
			{ kind: 'failed', reason: 'unauthorized', status: 401 },
			{ kind: 'failed', reason: 'notFound', status: 404 },
			{ kind: 'failed', reason: 'notListening', status: 502 },
			{ kind: 'failed', reason: 'failed', status: 500 },
			{ kind: 'failed', reason: 'failed' },
		]);
		assert.strictEqual(upstream.requests.length, 4);
	});

	test('mirrors close codes between the viewer and the forwarded port, and closes both when asked', async () => {
		const upstream = await startUpstream(ws, httpModule, store);
		const service = localRelay(upstream);
		const open = async () => {
			const connection = upstream.nextConnection();
			const result = await service.open(request, generateUuid());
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
