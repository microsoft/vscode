/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter, once } from 'events';
import { createServer, Socket } from 'net';
import { randomBytes } from 'crypto';
import * as tls from 'tls';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { hasKey } from '../../../../base/common/types.js';
import { vObj, vString } from '../../../../base/common/validation.js';
import { createRandomIPCHandle } from '../../../../base/parts/ipc/node/ipc.net.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../workspace/common/workspaceTrust.js';
import type { IAssignmentService } from '../../../assignment/common/assignment.js';
// This loopback integration test exercises the renderer client and native host together.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import { AgentHostProtocolClient } from '../../browser/agentHostProtocolClient.js';
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import { WebPubSubRelayTransport, type IWebSocketLike } from '../../browser/webPubSubRelayTransport.js';
import type { AuthenticateParams } from '../../common/agent.js';
import type { IAgentHostAuthenticationScope } from '../../common/agentHostCredentials.js';
import type { IAgentService } from '../../common/agentService.js';
import { IAgentHostResourceService } from '../../common/agentHostResourceService.js';
import { AgentHostFileSystemProvider } from '../../common/agentHostFileSystemProvider.js';
import { NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { RequestGitHubEnvironmentServerExtensionMethod } from '../../common/agentHostExtensionProtocol.js';
import { AgentHostTcpBudget, agentHostTcpReceiveLimits, type IAgentHostTcpConnection } from '../../common/agentHostTcpConnection.js';
import { parseProtocolMessage, type IProtocolServer, type IProtocolTransport } from '../../common/state/sessionTransport.js';
import { AhpErrorCodes, isJsonRpcNotification, isJsonRpcResponse, JsonRpcErrorCodes, ProtocolError, type ProtocolMessage, type JsonRpcRequest } from '../../common/state/sessionProtocol.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { MissionControlAuthentication, MissionControlSealing, sealMissionControlCredential } from '../../node/missionControl/missionControlAuthentication.js';
import type { MissionControlControlVerifier, IMissionControlSpawn } from '../../node/missionControl/missionControlControl.js';
import { MissionControlProtocolServer } from '../../node/missionControl/missionControlProtocolServer.js';
import { ProtocolServerHandler, type IGitHubEnvironmentServerAccess, type IProtocolServerConfig } from '../../node/protocolServerHandler.js';
import { NullAgentHostClientForwardingService } from '../../node/agentHostClientForwarding.js';
import { MockDevContainerService } from '../common/mockDevContainerService.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import { createTestAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { TunnelProxy } from '../../../tunnel/node/tunnelProxy.js';
import { createTunnelStream } from '../../../tunnel/node/tunnelStream.js';

class RecordingLogService extends NullLogService {
	readonly warnings: string[] = [];
	readonly errors: string[] = [];
	override warn(message: string): void { this.warnings.push(message); }
	override error(message: string | Error): void { this.errors.push(String(message)); }
}

class Wire extends Disposable implements IProtocolTransport {
	private readonly _message = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._message.event;
	private readonly _close = this._register(new Emitter<void>());
	readonly onClose = this._close.event;
	peer!: Wire;
	closed = false;
	get disposed(): boolean { return this._store.isDisposed; }
	clientConnectionKind: AgentHostClientConnectionKind | undefined;
	rewriteMessage: ((message: Parameters<IProtocolTransport['send']>[0]) => Parameters<IProtocolTransport['send']>[0]) | undefined;
	readonly sent: Parameters<IProtocolTransport['send']>[0][] = [];

	request(request: JsonRpcRequest): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const listener = this.onMessage(message => {
				if (isJsonRpcResponse(message) && message.id === request.id) {
					listener.dispose();
					if (hasKey(message, { error: true })) {
						reject(new ProtocolError(message.error.code, message.error.message));
					} else {
						resolve(message.result);
					}
				}
			});
			this._register(listener);
			this.send(request);
		});
	}

	send(message: Parameters<IProtocolTransport['send']>[0]): void {
		if (this.closed) { throw new Error('Transport closed'); }
		message = this.rewriteMessage?.(message) ?? message;
		this.sent.push(message);
		this.peer._message.fire(parseProtocolMessage(JSON.stringify(message)));
	}

	drop(): void {
		this.closed = this.peer.closed = true;
		this.peer._close.fire();
		this._close.fire();
	}
}

/** The host's end of a relay lane, authenticated as the environment's owner. */
class RelayLane extends Wire {
	readonly relayClientId = generateUuid();
	authenticated = true;
	private readonly _expire = this._register(new Emitter<void>());
	readonly onDidRelayAuthenticationExpire = this._expire.event;
	get relayAuthentication() { return { authenticated: this.authenticated, resource: 'https://api.github.com', owner: '1' }; }

	constructor(readonly relayPassive = false) { super(); }

	expire(): void {
		this.authenticated = false;
		this._expire.fire();
	}
}

/** Joins both production relay transports. Only the Web PubSub service between them is simulated; `deliver` can lose its messages. */
async function createRelay(store: Pick<DisposableStore, 'add'>, clientId: string, deliver: (data: object) => boolean) {
	const [owner, resource, prefix] = ['123', 'https://api.github.com', 'user.123.env.test'];
	const groups = new Map<string, (data: object) => void>();
	const accept = (receive: (data: string) => void) => {
		let sequenceId = 0;
		const send = (frame: object) => receive(JSON.stringify(frame));
		queueMicrotask(() => send({ type: 'system', event: 'connected' }));
		return (text: string) => queueMicrotask(() => {
			const { type, group, ackId, data } = JSON.parse(text) as { type: string; group: string; ackId?: number; data: object };
			if (type === 'joinGroup') {
				groups.set(group, data => send({ type: 'message', from: 'group', fromUserId: owner, group, dataType: 'json', sequenceId: ++sequenceId, data }));
			} else if (type === 'sendToGroup' && deliver(data)) {
				groups.get(group)?.(data);
			}
			if (ackId !== undefined) {
				send({ type: 'ack', ackId, success: true });
			}
		});
	};
	await MissionControlSealing.ready();
	const sealing = store.add(new MissionControlSealing());
	const key = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
	const host = new EventEmitter();
	const server = store.add(new MissionControlProtocolServer(
		{ url: 'wss://relay.test/', access_token: 'test', groups: { control: `${prefix}.control` } }, owner, 'test',
		new class extends mock<MissionControlControlVerifier>() {
			override verify(request: IMissionControlSpawn) { return request; }
		}(),
		() => Object.assign(host, { send: accept(data => host.emit('message', data)), close() { } }), error => { throw error; },
		() => new MissionControlAuthentication(sealing, owner, resource, async () => Response.json({ id: Number(owner), type: 'User' }), false), sealing.rootMeta,
	));
	await server.connect();
	const lane = `${prefix}.client.${clientId}`;
	return {
		server, authentication: { resource, token: await sealMissionControlCredential({ resource, token: 'test', key: { ...key, use: 'auth-token' } }) },
		createTransport: () => store.add(new WebPubSubRelayTransport({
			clientConnectionKind: AgentHostClientConnectionKind.MissionControl, clientId, url: 'wss://relay.test/', toHostGroup: `${lane}.to-host`, joinGroups: [`${lane}.broadcast`, `${lane}.to-client`],
			webSocketFactory: () => {
				const socket: IWebSocketLike = { onopen: null, onmessage: null, onclose: null, onerror: null, close() { }, send: accept(data => socket.onmessage?.({ data })) };
				groups.get(`${prefix}.control`)?.({ kind: 'spawn_request', client_id: clientId });
				return socket;
			},
		}, new NullLogService())),
	};
}

suite('AHP windowed TCP', function () {
	this.timeout(20_000);
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function harness(onConnection: (socket: Socket) => void, advertiseTcp = true) {
		const sockets = new Set<Socket>();
		const destination = createServer({ allowHalfOpen: true }, socket => {
			sockets.add(socket);
			socket.on('error', () => { });
			socket.on('close', () => sockets.delete(socket));
			onConnection(socket);
		});
		destination.listen(0, '127.0.0.1');
		await once(destination, 'listening');
		store.add(toDisposable(() => {
			for (const socket of sockets) { socket.destroy(); }
			destination.close();
		}));
		const address = destination.address();
		assert.ok(address && typeof address !== 'string');
		const log = new RecordingLogService();
		const state = store.add(new AgentHostStateManager(log));
		const service = new class extends mock<IAgentService>() {
			override readonly onMcpNotification = Event.None;
			override addSubscriber(): void { }
			override unsubscribe(): void { }
			override dispatchAction(): void { }
			override async authenticate(params: AuthenticateParams, scope?: IAgentHostAuthenticationScope) {
				await scope?.authenticate(params, [params.resource]);
				return { authenticated: true };
			}
			override async subscribe(resource: URI) {
				const snapshot = state.getSnapshot(resource.toString());
				assert.ok(snapshot);
				return snapshot;
			}
		}();
		const managedSettings = store.add(new AgentHostManagedSettingsService());
		const clientConnections = store.add(new AgentHostClientConnectionService());
		const devContainers = store.add(new MockDevContainerService());
		function listener(config: IProtocolServerConfig = {}, server?: IProtocolServer): Emitter<IProtocolTransport> {
			const connections = store.add(new Emitter<IProtocolTransport>());
			store.add(new ProtocolServerHandler(service, state, server ?? { onConnection: connections.event, address: 'test', dispose() { } }, config,
				store.add(new AgentHostFileSystemProvider()), log, NullTelemetryService,
				managedSettings, clientConnections, devContainers, NullAgentHostOTelService, createTestChatOwnershipService(state), createTestAgentHostProxyResolver(), NullAgentHostClientForwardingService));
			return connections;
		}
		const primaryListener = listener();
		let wire: Wire;
		function transport(connections = primaryListener): Wire {
			const local = store.add(new Wire());
			const remote = store.add(new Wire());
			local.peer = remote;
			remote.peer = local;
			if (!advertiseTcp) {
				remote.rewriteMessage = message => {
					if (hasKey(message, { result: true })) {
						const result = message.result;
						if (result && typeof result === 'object' && hasKey(result, { tcpConnections: true })) {
							return { ...message, result: { ...result, tcpConnections: undefined } };
						}
					}
					return message;
				};
			}
			connections.fire(remote);
			return local;
		}
		const createClient = (clientId: string, createTransport: () => IProtocolTransport, authentication?: AuthenticateParams) => store.add(new AgentHostProtocolClient('tcp-test', createTransport, {
			clientId, loadEstimator: { hasHighLoad: () => false },
			reconnectPolicy: { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 },
			resolveInitialAuthentication: authentication && (async () => authentication),
		}, log, new class extends mock<IAgentHostResourceService>() {
			override connectionClosed(): void { }
		}(), new TestConfigurationService(), NullTelemetryService,
			new class extends mock<IWorkspaceTrustEnablementService>() {
				override isWorkspaceTrustEnabled(): boolean { return false; }
			}(), new class extends mock<IWorkspaceTrustManagementService>() {
				override readonly onDidChangeTrustedFolders = Event.None;
				override readonly onDidChangeTrust = Event.None;
				override getTrustedUris(): URI[] { return []; }
			}(), new class extends mock<IWorkspaceTrustRequestService>() { }(), new class extends mock<IAssignmentService>() {
				override readonly onDidRefetchAssignments = Event.None;
				override async getCurrentExperiments(): Promise<string[] | undefined> { return undefined; }
			}()));
		const client = createClient('tcp-client', () => wire = transport());
		await client.connect();
		return {
			client, createClient, listener, log, get wire() { return wire; }, port: address.port, newTransport: transport,
			newListenerTransport: () => transport(listener()),
			async connect(remote: Wire & IProtocolTransport, config: IProtocolServerConfig): Promise<Wire> {
				const local = store.add(new Wire());
				local.peer = store.add(remote);
				remote.peer = local;
				listener(config).fire(remote);
				await local.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: remote.relayClientId ?? 'direct', protocolVersions: ['1.0.0'] } });
				return local;
			},
			open: () => client.openTcpConnection({ host: '127.0.0.1', port: address.port }),
		};
	}

	async function readAll(connection: IAgentHostTcpConnection): Promise<Buffer> {
		const chunks: Uint8Array[] = [];
		for (; ;) {
			const data = await connection.read();
			if (!data) { return Buffer.concat(chunks); }
			chunks.push(data.buffer);
		}
	}

	test('accepted transports advertise TCP and forward data on the released protocol version', async () => {
		const input = VSBuffer.fromString('capability-negotiated TCP');
		const h = await harness(socket => socket.on('data', data => socket.end(data)));
		assert.strictEqual(h.client.initializeResult.get()?.protocolVersion, '1.0.0');
		assert.deepStrictEqual(h.client.initializeResult.get()?.tcpConnections, {});
		const stream = store.add(await h.open());
		await stream.write(input);
		await stream.end();
		assert.deepStrictEqual(await readAll(stream), Buffer.from(input.buffer));
		await stream.drain();
	});

	test('TCP creation returns an empty object', async () => {
		const h = await harness(() => { });
		const wire = h.newTransport();
		await wire.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'tcp-result', protocolVersions: ['1.0.0'] } });
		const channel = 'ahp-tcp:/empty-result';
		const result = await wire.request({
			jsonrpc: '2.0', id: 2, method: 'createTcpConnection', params: { channel, host: '127.0.0.1', port: h.port },
		});
		wire.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
		assert.deepStrictEqual(result, {});
	});

	const requestServer = { jsonrpc: '2.0', id: 2, method: RequestGitHubEnvironmentServerExtensionMethod, params: {} } as const;
	const failure = (promise: Promise<unknown>) => promise.then(() => 'succeeded', error => error instanceof ProtocolError ? error.code : String(error));

	test('an approved relay client reaches only the offered server until access is withdrawn or its authentication expires', async () => {
		const h = await harness(() => assert.fail('A relay client must not reach a destination it names'));
		const sockets: Socket[] = [];
		const connected = store.add(new Emitter<void>());
		const server = createServer({ allowHalfOpen: true }, socket => {
			sockets.push(socket);
			socket.on('error', () => { });
			connected.fire();
		});
		const socketPath = createRandomIPCHandle();
		server.listen(socketPath);
		await once(server, 'listening');
		store.add(toDisposable(() => server.close()));
		let withdrawal = store.add(new CancellationTokenSource());
		let id = 10;
		const lane = new RelayLane();
		const wire = await h.connect(lane, {
			gitHubEnvironmentServer: { requestAccess: async () => ({ socketPath, connectionToken: 'token', withdrawn: withdrawal.token }) },
		});
		const open = async (channel: string) => {
			const accepted = Event.toPromise(connected.event);
			await wire.request({ jsonrpc: '2.0', id: id++, method: 'createTcpConnection', params: { channel, host: '127.0.0.1', port: h.port } });
			await accepted;
			await wire.request({ jsonrpc: '2.0', id: id++, method: 'subscribe', params: { channel, flowControl: { receive: agentHostTcpReceiveLimits } } });
		};

		const closesStream = async (socket: Socket, action: () => void) => {
			const reset = Event.toPromise(Event.filter(wire.onMessage, message => isJsonRpcNotification(message) && (message.method as string) === 'tcp/reset'));
			const closed = once(socket.resume().on('end', () => socket.end()), 'close');
			action();
			await Promise.all([reset, closed]);
		};

		const beforeApproval = await failure(open('ahp-tcp:/early'));
		const granted = await wire.request(requestServer);
		await open('ahp-tcp:/open');
		const opening = failure(open('ahp-tcp:/opening'));
		await Promise.resolve();
		await closesStream(sockets[0], () => withdrawal.cancel());
		const afterWithdrawal = [await opening, await failure(open('ahp-tcp:/late')), await failure(wire.request({ ...requestServer, id: id++ }))];
		const ping = await wire.request({ jsonrpc: '2.0', id: id++, method: 'ping', params: {} });
		withdrawal = store.add(new CancellationTokenSource());
		await wire.request({ ...requestServer, id: id++ });
		await open('ahp-tcp:/again');
		await closesStream(sockets[sockets.length - 1], () => lane.expire());
		lane.authenticated = true;
		const afterExpiry = await failure(wire.request({ jsonrpc: '2.0', id: id++, method: 'createTcpConnection', params: { channel: 'ahp-tcp:/expired', host: '127.0.0.1', port: h.port } }));

		assert.deepStrictEqual({ beforeApproval, granted, afterWithdrawal, ping, afterExpiry }, {
			beforeApproval: JsonRpcErrorCodes.MethodNotFound,
			granted: { connectionToken: 'token' },
			afterWithdrawal: [AhpErrorCodes.TcpConnectionOpenFailed, JsonRpcErrorCodes.MethodNotFound, AhpErrorCodes.PermissionDenied],
			ping: null, afterExpiry: JsonRpcErrorCodes.MethodNotFound,
		});
		wire.drop();
	});

	test('only an authenticated, writable and still connected relay client is given access to the offered server', async () => {
		const h = await harness(() => { });
		const access: IGitHubEnvironmentServerAccess = { socketPath: createRandomIPCHandle(), connectionToken: 'token', withdrawn: CancellationToken.None };
		const attempt = async <T extends Wire & IProtocolTransport>(remote: T, decide?: (remote: T) => IGitHubEnvironmentServerAccess | undefined) => {
			const asked = new DeferredPromise<CancellationToken>();
			const decision = new DeferredPromise<IGitHubEnvironmentServerAccess | undefined>();
			const wire = await h.connect(remote, {
				gitHubEnvironmentServer: { requestAccess: (_client, token) => { asked.complete(token); return decision.p; } },
			});
			const outcome = failure(wire.request(requestServer));
			if (decide) {
				const token = await asked.p;
				decision.complete(decide(remote));
				if (remote.closed) {
					return { cancelled: token.isCancellationRequested, sent: remote.sent.length };
				}
			}
			const requested = await outcome;
			if (decide && remote instanceof RelayLane) {
				remote.authenticated = true;
			}
			const opened = await failure(wire.request({ jsonrpc: '2.0', id: 3, method: 'createTcpConnection', params: { channel: 'ahp-tcp:/refused', host: '127.0.0.1', port: h.port } }));
			return { asked: asked.isSettled, requested, opened };
		};
		const unauthenticated = new RelayLane();
		unauthenticated.authenticated = false;

		assert.deepStrictEqual({
			direct: await attempt(new Wire()),
			unauthenticated: await attempt(unauthenticated),
			passive: await attempt(new RelayLane(true)),
			refused: await attempt(new RelayLane(), () => undefined),
			withdrawn: await attempt(new RelayLane(), () => ({ ...access, withdrawn: CancellationToken.Cancelled })),
			expired: await attempt(new RelayLane(), remote => { remote.expire(); return access; }),
			disconnected: await attempt(new RelayLane(), remote => { remote.peer.drop(); return access; }),
		}, {
			direct: { asked: false, requested: AhpErrorCodes.PermissionDenied, opened: 'succeeded' },
			unauthenticated: { asked: false, requested: AhpErrorCodes.AuthRequired, opened: AhpErrorCodes.AuthRequired },
			passive: { asked: false, requested: JsonRpcErrorCodes.InvalidRequest, opened: JsonRpcErrorCodes.InvalidRequest },
			refused: { asked: true, requested: AhpErrorCodes.PermissionDenied, opened: JsonRpcErrorCodes.MethodNotFound },
			withdrawn: { asked: true, requested: AhpErrorCodes.PermissionDenied, opened: JsonRpcErrorCodes.MethodNotFound },
			expired: { asked: true, requested: AhpErrorCodes.AuthRequired, opened: JsonRpcErrorCodes.MethodNotFound },
			disconnected: { cancelled: true, sent: 1 },
		});
	});

	test('streams to the offered server work over Mission Control, and fail instead of skipping data that the relay lost', async () => {
		const h = await harness(() => { });
		const input = randomBytes(5 * 1024 * 1024 + 1);
		const socketPath = createRandomIPCHandle();
		const server = createServer({ allowHalfOpen: true }, socket => socket.on('error', () => { }).pipe(socket));
		server.listen(socketPath);
		await once(server, 'listening');
		store.add(toDisposable(() => server.close()));
		let lost = false;
		const relay = await createRelay(store, 'relay-client', data => !lost || !JSON.stringify(data).includes('"tcp/data"') || (lost = false));
		h.listener({
			relayRootMeta: {}, scopedRelayCredentials: true,
			gitHubEnvironmentServer: { requestAccess: async () => ({ socketPath, connectionToken: 'token', withdrawn: CancellationToken.None }) },
		}, relay.server);
		const client = h.createClient('relay-client', relay.createTransport, relay.authentication);
		await client.connect();
		const { connectionToken, openStream } = await client.acquireGitHubEnvironmentServer(CancellationToken.None);

		const stream = store.add(await openStream());
		const output = readAll(stream);
		for (let offset = 0; offset < input.byteLength; offset += 1024 * 1024) {
			await stream.write(VSBuffer.wrap(input.subarray(offset, offset + 1024 * 1024)));
		}
		await stream.end();
		const echoed = (await output).equals(input);

		for (const next of [(stream: IAgentHostTcpConnection) => stream.write(VSBuffer.fromString('next')), (stream: IAgentHostTcpConnection) => stream.end()]) {
			const damaged = store.add(await openStream());
			lost = true;
			void damaged.write(VSBuffer.fromString('lost')).then(() => next(damaged)).catch(() => { });
			await assert.rejects(readAll(damaged));
		}
		await client.ping();
		assert.deepStrictEqual({ connectionToken, echoed }, { connectionToken: 'token', echoed: true });
	});

	test('clients do not open TCP destinations without an advertised capability', async () => {
		const h = await harness(() => { assert.fail('No TCP capability must not open a socket'); }, false);
		assert.strictEqual(h.client.initializeResult.get()?.protocolVersion, '1.0.0');
		assert.strictEqual(h.client.initializeResult.get()?.tcpConnections, undefined);
		await assert.rejects(h.open(), /does not support TCP/);
		assert.ok(!h.wire.sent.some(message => hasKey(message, { method: true }) && message.method === 'createTcpConnection'));
	});

	for (const kind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
		test(`rejects TCP before creation on unsupported ${kind} transports`, async () => {
			const h = await harness(() => { assert.fail('Unsupported transport must not open a socket'); });
			h.wire.clientConnectionKind = kind;
			assert.ok(h.client.initializeResult.get()?.tcpConnections);
			await assert.rejects(h.open(), /unavailable on Web PubSub/);
			assert.ok(!h.wire.sent.some(message => hasKey(message, { method: true }) && message.method === 'createTcpConnection'));
		});
	}

	test('snapshot failure sends exactly one reset and unsubscribe', async () => {
		const h = await harness(() => { });
		h.wire.peer.rewriteMessage = message => {
			if (hasKey(message, { method: true }) && message.method === 'channel/snapshot') {
				const { channel } = vObj({ channel: vString() }).validateOrThrow(message.params);
				return { jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { invalid: true }, fromSeq: 0 } } };
			}
			return message;
		};
		await assert.rejects(h.open(), /Invalid TCP snapshot/);
		const controls = h.wire.sent.filter(message => hasKey(message, { method: true }) && (message.method === 'unsubscribe' || message.method === 'tcp/reset'));
		assert.deepStrictEqual(controls.map(message => hasKey(message, { method: true }) ? message.method : undefined), ['tcp/reset', 'unsubscribe']);
		const [reset] = controls.map(message => vObj({ channel: vString() }).validateOrThrow(hasKey(message, { params: true }) ? message.params : undefined).channel);
		assert.deepStrictEqual({ warnings: h.log.warnings, errors: h.log.errors }, {
			warnings: [`[AgentHostChannels] ${reset} failed (invalidSnapshot); resetting the channel: Invalid TCP snapshot`],
			errors: [],
		});
	});

	test('client cancellation and repeated teardown controls are quiet on the host', async () => {
		const h = await harness(() => { });
		const stream = store.add(await h.open());
		stream.dispose();
		for (const method of ['tcp/reset', 'unsubscribe']) {
			h.wire.send({ jsonrpc: '2.0', method, params: { channel: stream.resource } });
		}
		assert.deepStrictEqual({ warnings: h.log.warnings, errors: h.log.errors }, { warnings: [], errors: [] });
	});

	test('forwards binary data larger than a window and preserves half-close response', async () => {
		const input = randomBytes(512 * 1024);
		const received = new DeferredPromise<Buffer>();
		const { open } = await harness(socket => {
			const chunks: Buffer[] = [];
			socket.on('data', chunk => chunks.push(chunk));
			socket.on('end', () => {
				received.complete(Buffer.concat(chunks));
				socket.end(input);
			});
		});
		const stream = store.add(await open());
		const output = readAll(stream);
		await stream.write(VSBuffer.wrap(input));
		await stream.end();
		await stream.drain();
		assert.deepStrictEqual(await received.p, input);
		assert.deepStrictEqual(await output, input);
	});

	test('browser proxies stream large responses and WebSockets over agent host TCP', async () => {
		const http = await import('http');
		const https = await import('https');
		const largeBytes = 4 * 1024 * 1024;
		const destination = http.createServer(async (_request, response) => {
			response.writeHead(200, { 'Content-Length': String(largeBytes) });
			const chunk = Buffer.alloc(64 * 1024, 0x5a);
			for (let sent = 0; sent < largeBytes; sent += chunk.byteLength) {
				if (!response.write(chunk)) {
					await once(response, 'drain');
				}
			}
			response.end();
		});
		// Echoes WebSocket payload bytes after the handshake.
		destination.on('upgrade', (_request, socket) => {
			socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
			socket.on('data', data => socket.write(data));
		});
		const { client, port } = await harness(socket => destination.emit('connection', socket));
		const proxy = store.add(new TunnelProxy(async (host, destinationPort) => createTunnelStream(await client.openTcpConnection({ host, port: destinationPort })), new NullLogService()));
		const info = await proxy.start();
		const proxyAuthorization = `Basic ${Buffer.from(`${info.credentials.username}:${info.credentials.password}`).toString('base64')}`;

		const large = await new Promise<number>((resolve, reject) => {
			const request = https.get({ host: '127.0.0.1', port: info.port, path: `http://127.0.0.1:${port}/large`, headers: { 'Proxy-Authorization': proxyAuthorization }, rejectUnauthorized: false, agent: false }, response => {
				let length = 0;
				response.on('data', (chunk: Buffer) => length += chunk.byteLength);
				response.on('end', () => resolve(length));
				response.on('error', reject);
			});
			request.on('error', reject);
		});
		// Chromium tunnels WebSockets, including ws://, through CONNECT.
		const socket = tls.connect({ host: '127.0.0.1', port: info.port, rejectUnauthorized: false });
		const read = (until: string) => new Promise<string>((resolve, reject) => {
			let data = '';
			const onData = (chunk: Buffer) => {
				data += chunk.toString();
				if (data.includes(until)) {
					socket.off('data', onData);
					resolve(data);
				}
			};
			socket.on('data', onData);
			socket.once('error', reject);
		});
		socket.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nProxy-Authorization: ${proxyAuthorization}\r\n\r\n`);
		const connect = await read('\r\n\r\n');
		socket.write(`GET /socket HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
		const handshake = await read('\r\n\r\n');
		socket.write('ping');
		const echoed = await read('ping');
		socket.destroy();

		assert.deepStrictEqual(
			{ large, connect: connect.split('\r\n', 1)[0], handshake: handshake.split('\r\n', 1)[0], echoed },
			{ large: largeBytes, connect: 'HTTP/1.1 200 Connection Established', handshake: 'HTTP/1.1 101 Switching Protocols', echoed: 'ping' },
		);
	});

	test('installs response routing before the empty snapshot, immediate data and EOF', async () => {
		const h = await harness(socket => socket.end('immediate response'));
		const stream = store.add(await h.open());
		assert.strictEqual((await readAll(stream)).toString(), 'immediate response');
		await stream.end();
		await stream.drain();
		const traffic = h.wire.peer.sent.filter(message => hasKey(message, { method: true })
			&& vObj({ channel: vString() }).validate(message.params).content?.channel === stream.resource);
		assert.ok(traffic[0] && hasKey(traffic[0], { method: true }));
		assert.strictEqual(traffic[0].method, 'channel/snapshot');
		assert.ok(!traffic.some(message => hasKey(message, { method: true }) && ['channel/ready', 'channel/reset', 'channel/frame'].includes(message.method)));
	});

	test('graceful disposal after remote EOF preserves buffered socket writes', async () => {
		const input = randomBytes(3 * 1024 * 1024);
		const received = new DeferredPromise<Buffer>();
		const h = await harness(socket => {
			socket.end('early response');
			socket.pause();
			const resume = setTimeout(() => socket.resume(), 50);
			socket.once('close', () => clearTimeout(resume));
			const chunks: Buffer[] = [];
			socket.on('data', chunk => chunks.push(chunk));
			socket.on('end', () => received.complete(Buffer.concat(chunks)));
		});
		const stream = store.add(await h.open());
		assert.strictEqual((await readAll(stream)).toString(), 'early response');
		await stream.write(VSBuffer.wrap(input));
		await stream.end();
		await stream.drain();
		stream.dispose();
		assert.deepStrictEqual(await received.p, input);
		assert.deepStrictEqual({ warnings: h.log.warnings, errors: h.log.errors }, { warnings: [], errors: [] });
	});

	test('transport loss fails old streams without replay; a fresh TCP stream works after reconnect', async () => {
		let accepted = 0;
		const h = await harness(socket => {
			accepted++;
			socket.on('data', chunk => socket.write(chunk));
		});
		const old = store.add(await h.open());
		const failedRead = assert.rejects(old.read(), /disconnected/);
		const reconnected = Event.toPromise(h.client.onDidReconnect);
		h.wire.drop();
		await failedRead;
		await reconnected;
		await assert.rejects(old.write(VSBuffer.fromString('must not replay')), /disconnected/);
		const current = store.add(await h.open());
		await current.write(VSBuffer.fromString('new connection'));
		assert.strictEqual((await current.read())?.toString(), 'new connection');
		assert.strictEqual(accepted, 2);
	});

	test('legacy-only concurrent re-subscriptions preserve pending data, counters, snapshots, and socket identity', async () => {
		const input = randomBytes(512 * 1024);
		let accepted = 0;
		const h = await harness(socket => { accepted++; socket.end(input); });
		const stream = store.add(await h.open());
		// Equal windows keep the client's credit threshold valid; the test bypasses the client stream's own renegotiation.
		const responses = await Promise.all([1024, 2048].map((maximumFrameBytes, index) => h.wire.request({
			jsonrpc: '2.0', id: 900 + index, method: 'subscribe', params: {
				channel: stream.resource, flowControl: { receive: { windowBytes: 256 * 1024, maximumFrameBytes } },
			}
		})));
		assert.deepStrictEqual(responses, [1024, 2048].map(maxFrameBytes => ({
			flowControl: {
				clientReceive: { windowBytes: 256 * 1024, maxFrameBytes, maximumFrameBytes: maxFrameBytes },
				hostReceive: { windowBytes: 256 * 1024, maxFrameBytes: 16 * 1024, maximumFrameBytes: 16 * 1024 },
			},
		})));
		assert.deepStrictEqual(await readAll(stream), input);
		await stream.end();
		await stream.drain();
		assert.strictEqual(accepted, 1);
		assert.strictEqual(h.wire.peer.sent.filter(message => hasKey(message, { method: true }) && message.method === 'channel/snapshot').length, 3);
	});

	test('offers both TCP frame limits and accepts legacy-only host limits', async () => {
		const h = await harness(socket => socket.on('data', data => socket.end(data)));
		h.wire.peer.rewriteMessage = message => {
			if (hasKey(message, { result: true }) && message.result && typeof message.result === 'object' && hasKey(message.result, { flowControl: true })) {
				return {
					...message,
					result: JSON.parse('{"flowControl":{"clientReceive":{"windowBytes":262144,"maximumFrameBytes":16384},"hostReceive":{"windowBytes":262144,"maximumFrameBytes":16384}}}'),
				};
			}
			return message;
		};
		const stream = store.add(await h.open());
		await stream.write(VSBuffer.fromString('legacy TCP'));
		await stream.end();
		const received = (await readAll(stream)).toString();
		const subscribe = h.wire.sent.find(message => hasKey(message, { method: true }) && message.method === 'subscribe');
		assert.deepStrictEqual({ offered: subscribe && hasKey(subscribe, { params: true }) ? subscribe.params : undefined, received }, {
			offered: { channel: stream.resource, flowControl: { receive: { windowBytes: 262144, maxFrameBytes: 16384, maximumFrameBytes: 16384 } } },
			received: 'legacy TCP',
		});
	});

	test('a stalled reader does not block another stream or protocol ping', async () => {
		const input = randomBytes(512 * 1024);
		const h = await harness(socket => socket.end(input));
		store.add(await h.open());
		const current = store.add(await h.open());
		assert.strictEqual(await h.wire.request({ jsonrpc: '2.0', id: 901, method: 'ping', params: { channel: 'ahp-root:/' } }), null);
		assert.deepStrictEqual(await readAll(current), input);
		await current.end();
		await current.drain();
	});

	test('ownership is transport-local, even for the same logical client identity', async () => {
		const h = await harness(() => { });
		const stream = store.add(await h.open());
		const other = h.newTransport();
		await other.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'tcp-client', protocolVersions: ['1.0.0'] } });
		await assert.rejects(other.request({
			jsonrpc: '2.0', id: 2, method: 'subscribe', params: {
				channel: stream.resource, flowControl: { receive: agentHostTcpReceiveLimits },
			}
		}), /not found/);
	});

	for (const scenario of [
		{ name: 'pending open', subscriptions: 0, pendingOpen: true, method: 'unsubscribe' },
		{ name: 'unsubscribed socket', subscriptions: 0, pendingOpen: false, method: 'unsubscribe' },
		{ name: 'active stream reset', subscriptions: 1, pendingOpen: false, method: 'tcp/reset' },
		{ name: 're-subscription snapshot', subscriptions: 2, pendingOpen: false, method: 'unsubscribe' },
	]) {
		test(`channel reuse survives stale cleanup from ${scenario.name}`, async () => {
			const h = await harness(socket => socket.on('data', data => socket.write(data)));
			const wire = h.newTransport();
			const channel = 'ahp-tcp:/reused';
			let id = 1;
			await wire.request({ jsonrpc: '2.0', id: id++, method: 'initialize', params: { clientId: 'reuse-client', protocolVersions: ['1.0.0'] } });
			const create = () => wire.request({
				jsonrpc: '2.0', id: id++, method: 'createTcpConnection', params: { channel, host: '127.0.0.1', port: h.port },
			});
			const subscribe = () => wire.request({
				jsonrpc: '2.0', id: id++, method: 'subscribe', params: { channel, flowControl: { receive: agentHostTcpReceiveLimits } },
			});
			const original = create();
			const cancelledOpen = scenario.pendingOpen ? assert.rejects(original, /Unable to open TCP destination/) : undefined;
			if (!scenario.pendingOpen) {
				await original;
			}
			for (let i = 0; i < scenario.subscriptions; i++) {
				await subscribe();
			}

			wire.send({ jsonrpc: '2.0', method: scenario.method, params: { channel } });
			// Install the replacement before the old socket's asynchronous close and stream continuations run.
			const replacement = create();
			await Promise.all([replacement, cancelledOpen]);
			await subscribe();
			const echo = Event.toPromise(Event.filter(wire.onMessage, message =>
				isJsonRpcNotification(message) && (message.method === 'tcp/data' || message.method === 'tcp/reset')));
			wire.send({ jsonrpc: '2.0', method: 'tcp/data', params: { channel, data: 'cmVwbGFjZW1lbnQ=' } });
			const message = await echo;
			assert.ok(isJsonRpcNotification(message) && message.method === 'tcp/data');
			assert.deepStrictEqual(message.params, { channel, data: 'cmVwbGFjZW1lbnQ=' });
			wire.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
		});
	}

	test('invalid data resets the stream and the client unsubscribes', async () => {
		const h = await harness(() => { });
		const stream = store.add(await h.open());
		const reset = assert.rejects(stream.read(), /reset/);
		h.wire.send({ jsonrpc: '2.0', method: 'tcp/data', params: { channel: stream.resource, data: 'Zh==' } });
		await reset;
		assert.ok(h.wire.sent.some(message => hasKey(message, { method: true }) && message.method === 'unsubscribe'
			&& vObj({ channel: vString() }).validate(message.params).content?.channel === stream.resource));
	});

	for (const abort of ['tcp/reset', 'unsubscribe', 'invalid data', 'transport loss'] as const) {
		test(`${abort} resets the destination instead of delivering EOF for a partial upload`, async () => {
			const received = new DeferredPromise<void>();
			const closed = new DeferredPromise<void>();
			const errors: string[] = [];
			let ended = false;
			const h = await harness(socket => {
				socket.on('data', data => {
					assert.strictEqual(data.toString(), 'partial upload');
					received.complete();
				});
				socket.on('end', () => ended = true);
				socket.on('error', (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
				socket.on('close', () => closed.complete());
			});
			const stream = store.add(await h.open());
			await stream.write(VSBuffer.fromString('partial upload'));
			await received.p;
			if (abort === 'transport loss') {
				const reconnected = Event.toPromise(h.client.onDidReconnect);
				h.wire.drop();
				await reconnected;
			} else if (abort === 'invalid data') {
				h.wire.send({ jsonrpc: '2.0', method: 'tcp/data', params: { channel: stream.resource, data: 'Zh==' } });
			} else {
				h.wire.send({ jsonrpc: '2.0', method: abort, params: { channel: stream.resource } });
			}
			await closed.p;
			assert.strictEqual(ended, false);
			assert.deepStrictEqual(errors, ['ECONNRESET']);
		});
	}

	test('oversized unsubscribe is checked before TCP teardown and closes the control lane', async () => {
		const h = await harness(() => { });
		const stream = store.add(await h.open());
		h.wire.send({
			jsonrpc: '2.0', method: 'unsubscribe',
			params: { channel: stream.resource, padding: 'x'.repeat(16 * 1024) },
		});
		assert.ok(h.log.warnings.some(warning => warning.includes('[AgentHostChannels] Control lane failed (controlLimitExceeded)')));
		assert.strictEqual(h.wire.peer.disposed, true);
	});

	for (const replay of [true, false]) {
		test(`TCP reconnect entries are rejected on the ${replay ? 'replay' : 'snapshot'} path`, async () => {
			const h = await harness(() => assert.fail('Reconnect must not open a TCP destination'));
			const transport = h.newTransport();
			const result = await transport.request({
				jsonrpc: '2.0', id: 1, method: 'reconnect', params: {
					clientId: 'tcp-client', lastSeenServerSeq: replay ? 0 : -1,
					subscriptions: ['ahp-tcp:/subscription', 'ahp-tcp:/both', 'ahp-tcp:/both'],
					windows: {
						items: ['ahp-tcp:/both', 'ahp-tcp:/window-only'].map(channel => ({
							channel, flowControl: { receive: agentHostTcpReceiveLimits },
						}))
					},
				},
			});
			assert.deepStrictEqual(result, replay
				? { type: 'replay', actions: [], missing: ['ahp-tcp:/subscription', 'ahp-tcp:/both', 'ahp-tcp:/window-only'], windows: { items: [] } }
				: { type: 'snapshot', snapshots: [], windows: { items: [] } });
		});
	}

	test('TCP cannot use initialSubscriptions or fall back to ordinary delivery', async () => {
		const h = await harness(() => { });
		const other = h.newTransport();
		await assert.rejects(other.request({
			jsonrpc: '2.0', id: 1, method: 'initialize', params: {
				clientId: 'bad-initial', protocolVersions: ['1.0.0'], initialSubscriptions: ['ahp-tcp:/missing'],
			}
		}), /initialSubscriptions/);
		await h.wire.request({
			jsonrpc: '2.0', id: 1000, method: 'createTcpConnection', params: {
				channel: 'ahp-tcp:/ordinary', host: '127.0.0.1', port: h.port,
			}
		});
		await assert.rejects(h.wire.request({
			jsonrpc: '2.0', id: 1001, method: 'subscribe', params: {
				channel: 'ahp-tcp:/ordinary',
			}
		}), /windowed delivery/);
		const ordinary = await h.wire.request({
			jsonrpc: '2.0', id: 1002, method: 'subscribe', params: {
				channel: 'ahp-root:/', flowControl: { receive: agentHostTcpReceiveLimits },
			}
		});
		assert.ok(ordinary && typeof ordinary === 'object' && hasKey(ordinary, { snapshot: true }) && !hasKey(ordinary, { flowControl: true }));
	});

	test('enforces 256 transport and 512 host socket limits and reuses released capacity', async () => {
		// The destination accepts one connection per event loop iteration, but one iteration can complete
		// a whole batch of connects. Every batch waits for its accepts, so that the connections waiting to
		// be accepted never exceed the listen backlog: macOS limits it to 128 and resets connects beyond it.
		const accepted = Array.from({ length: 512 }, () => new DeferredPromise<void>());
		let acceptedCount = 0;
		const h = await harness(() => accepted[acceptedCount++]?.complete());
		const second = h.newListenerTransport();
		const third = h.newTransport();
		for (const [index, wire] of [second, third].entries()) {
			await wire.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: `quota-${index}`, protocolVersions: ['1.0.0'] } });
		}
		const create = (wire: Wire, index: number) => wire.request({
			jsonrpc: '2.0', id: 2000 + index, method: 'createTcpConnection', params: {
				channel: `ahp-tcp:/quota-${index}`, host: '127.0.0.1', port: h.port,
			}
		});
		const createBatch = async (wire: Wire, start: number) => {
			await Promise.all(Array.from({ length: 16 }, (_, offset) => create(wire, start + offset)));
			await accepted[start + 15].p;
		};
		for (let i = 0; i < 256; i += 16) {
			await createBatch(h.wire, i);
		}
		await assert.rejects(create(h.wire, 256), /capacity/);
		for (let i = 256; i < 512; i += 16) {
			await createBatch(second, i);
		}
		await assert.rejects(create(third, 512), /capacity/);
		h.wire.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel: 'ahp-tcp:/quota-0' } });
		await create(third, 512);
	});

	test('connection and aggregate write budgets release reservations deterministically', () => {
		const host = new AgentHostTcpBudget(512);
		const client = new AgentHostTcpBudget(256, host);
		const connections = Array.from({ length: 256 }, () => client.reserveConnection());
		assert.throws(() => client.reserveConnection(), /capacity/);
		connections[0].dispose();
		client.reserveConnection().dispose();
		for (const connection of connections) { connection.dispose(); }
		const first = client.reserveWrite(16 * 1024 * 1024);
		assert.throws(() => client.reserveWrite(1), /capacity/);
		const second = host.reserveWrite(16 * 1024 * 1024);
		assert.throws(() => host.reserveWrite(1), /capacity/);
		first.dispose();
		second.dispose();
		host.reserveWrite(32 * 1024 * 1024).dispose();
	});
});
