/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Server-side IPC channel that proxies the agent host protocol from a
// renderer to the agent host process running on the server. For each
// renderer client (identified by IPC context) the channel opens its own
// AHP-over-WebSocket connection upstream and pipes raw JSON frames.
//
// The renderer-side counterpart is `AgentHostIpcChannelTransport` in
// `src/vs/platform/agentHost/browser/`. Together they reuse the existing
// `AgentHostProtocolClient` over IPC instead of a raw WebSocket.

import { disposableTimeout } from '../../base/common/async.js';
import { VSBuffer } from '../../base/common/buffer.js';
import { Emitter, Event } from '../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { connectionTokenQueryName } from '../../base/common/network.js';
import { isObject } from '../../base/common/types.js';
import { ChannelClient, type IChannel, IPCServer, IServerChannel } from '../../base/parts/ipc/common/ipc.js';
import { agentHostCustomizationManagementChannelName, agentHostManagementProtocol, agentHostPluginManagementHeader, isAgentHostCustomizationManagementCommand } from '../../platform/agentHost/common/agentHostCustomizationManagement.js';
import { isRemoteAgentHostLocationPreference } from '../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import type { IAgentHostIpcConnectionOptions } from '../../platform/agentHost/common/agentService.js';
import { ILogService } from '../../platform/log/common/log.js';
import type * as wsTypes from 'ws';
import type * as netTypes from 'net';

const agentHostProxyUnavailableMessage = 'Agent host proxy is not available because no upstream agent host endpoint was configured.';

/**
 * Endpoint description for the upstream agent host. One of `port` or
 * `socketPath` must be set, matching how `setWebSocketConfig` is called
 * for `NodeAgentHostStarter`.
 */
export interface IAgentHostUpstreamEndpoint {
	readonly host?: string;
	readonly port?: string;
	readonly socketPath?: string;
	readonly connectionToken?: string;
}

type AgentHostUpstreamEndpointResolver<TContext> = (options: IAgentHostIpcConnectionOptions | undefined, ctx: TContext) => Promise<IAgentHostUpstreamEndpoint>;

function isConnectionOptions(value: unknown): value is IAgentHostIpcConnectionOptions {
	return isObject(value)
		&& (!('env' in value) || isEnvironment(value.env))
		&& (!('debugEnv' in value) || isEnvironment(value.debugEnv))
		&& (!('preferredAgentLocation' in value) || value.preferredAgentLocation === undefined || isRemoteAgentHostLocationPreference(value.preferredAgentLocation))
		&& (!('clientForwarding' in value) || value.clientForwarding === undefined || typeof value.clientForwarding === 'boolean');
}

function isEnvironment(value: unknown): value is IAgentHostIpcConnectionOptions['env'] {
	return value === undefined || (isObject(value) && Object.values(value).every(entry => typeof entry === 'string' || entry === null));
}

/**
 * Lazy-loaded `ws` module. Imported once on first connection so renderers
 * that never touch the agent host don't pay the cost.
 */
let _wsModule: typeof wsTypes | undefined;
async function loadWs(): Promise<typeof wsTypes> {
	return _wsModule ??= await import('ws');
}

let _netModule: typeof netTypes | undefined;
async function loadNet(): Promise<typeof netTypes> {
	return _netModule ??= await import('net');
}

/**
 * One upstream connection to the agent host, owned by a single renderer
 * client. The default implementation wraps a `ws.WebSocket`; tests inject
 * a custom factory via {@link AgentHostChannel.upstreamFactory}.
 */
export interface IUpstreamConnection extends IDisposable {
	readonly pluginManagementSupported: boolean;
	readonly onFrame: Event<string>;
	readonly onClose: Event<void>;
	connect(options?: IAgentHostIpcConnectionOptions): Promise<void>;
	send(frame: string): void;
	callCustomizationManagement<T>(command: string, args: unknown): Promise<T>;
}

export type UpstreamConnectionFactory = (endpoint: IAgentHostUpstreamEndpoint) => IUpstreamConnection;

/**
 * IPC channel registered when the remote server has no agent host upstream.
 * Keeping the channel present lets renderers fail explicitly without making
 * the IPC layer report `Unknown channel: agentHostProxy`.
 */
export class UnavailableAgentHostChannel<TContext> implements IServerChannel<TContext> {

	listen<T>(_ctx: TContext, event: string): Event<T> {
		switch (event) {
			case 'frame':
			case 'close':
				return Event.None;
		}
		throw new Error(`Invalid listen: ${event}`);
	}

	call<T>(_ctx: TContext, command: string): Promise<T> {
		switch (command) {
			case 'connect':
				return Promise.reject(new Error(agentHostProxyUnavailableMessage));
			case 'send':
			case 'close':
				return Promise.resolve(undefined as T);
		}
		return Promise.reject(new Error(`Invalid call: ${command}`));
	}
}

/**
 * Default upstream factory: opens an AHP WebSocket to the local agent host.
 */
const defaultUpstreamFactory = (logService: ILogService): UpstreamConnectionFactory =>
	(endpoint) => new WebSocketUpstreamConnection(endpoint, logService);

class LazyUpstreamConnection extends Disposable implements IUpstreamConnection {
	get pluginManagementSupported(): boolean { return this._connection?.pluginManagementSupported === true; }
	private readonly _onFrame = this._register(new Emitter<string>());
	readonly onFrame: Event<string> = this._onFrame.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose: Event<void> = this._onClose.event;

	private _connection: IUpstreamConnection | undefined;
	private _connectPromise: Promise<void> | undefined;
	private _closeFired = false;

	constructor(
		private readonly _resolveEndpoint: (options?: IAgentHostIpcConnectionOptions) => Promise<IAgentHostUpstreamEndpoint>,
		private readonly _upstreamFactory: UpstreamConnectionFactory,
		private readonly _logService: ILogService,
	) {
		super();
	}

	async connect(options?: IAgentHostIpcConnectionOptions): Promise<void> {
		if (this._store.isDisposed) {
			throw new Error('UpstreamConnection is disposed');
		}

		const connectPromise = this._connectPromise ??= this._connect(options);
		try {
			await connectPromise;
		} catch (error) {
			if (this._connectPromise === connectPromise) {
				this._connectPromise = undefined;
			}
			throw error;
		}
	}

	send(frame: string): void {
		const connection = this._connection;
		if (!connection) {
			this._logService.warn('[AgentHostChannel] Drop send: upstream not open');
			this._fireClose();
			return;
		}
		connection.send(frame);
	}

	async callCustomizationManagement<T>(command: string, args: unknown): Promise<T> {
		if (!this._connectPromise) {
			throw new Error('Connect to the agent host before managing plugins.');
		}
		await this._connectPromise;
		if (!this._connection) {
			throw new Error('Agent host connection is closed.');
		}
		return this._connection.callCustomizationManagement<T>(command, args);
	}

	private async _connect(options?: IAgentHostIpcConnectionOptions): Promise<void> {
		const endpoint = await this._resolveEndpoint(options);
		if (this._store.isDisposed) {
			throw new Error('UpstreamConnection is disposed');
		}

		const connection = this._upstreamFactory(endpoint);
		this._connection = connection;
		this._register(connection);
		this._register(connection.onFrame(frame => this._onFrame.fire(frame)));
		this._register(connection.onClose(() => this._fireClose()));

		try {
			await connection.connect();
		} catch (error) {
			this._connection = undefined;
			connection.dispose();
			throw error;
		}
	}

	override dispose(): void {
		this._fireClose();
		super.dispose();
	}

	private _fireClose(): void {
		if (this._closeFired) {
			return;
		}
		this._closeFired = true;
		this._onClose.fire();
	}
}

class WebSocketUpstreamConnection extends Disposable implements IUpstreamConnection {
	private _pluginManagementSupported = false;
	get pluginManagementSupported(): boolean { return this._pluginManagementSupported; }
	private readonly _onFrame = this._register(new Emitter<string>());
	readonly onFrame: Event<string> = this._onFrame.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose: Event<void> = this._onClose.event;

	private _ws: wsTypes.WebSocket | undefined;
	private _connectPromise: Promise<void> | undefined;
	private _closeFired = false;
	private readonly _managementConnection = this._register(new MutableDisposable<DisposableStore>());
	private _managementClient: Promise<IChannel> | undefined;

	constructor(
		private readonly _endpoint: IAgentHostUpstreamEndpoint,
		private readonly _logService: ILogService,
	) {
		super();
	}

	connect(): Promise<void> {
		if (this._store.isDisposed) {
			return Promise.reject(new Error('UpstreamConnection is disposed'));
		}
		return this._connectPromise ??= this._doConnect();
	}

	private async _doConnect(): Promise<void> {
		const ws = await loadWs();
		const url = this._buildUrl();
		const wsOptions = await this._buildWsOptions();

		const socket = new ws.WebSocket(url, wsOptions);
		this._ws = socket;
		socket.once('upgrade', response => {
			this._pluginManagementSupported = response.headers[agentHostPluginManagementHeader] === '1';
		});

		return new Promise<void>((resolve, reject) => {
			const onOpen = () => {
				cleanup();
				this._logService.trace('[AgentHostChannel] Upstream open');
				socket.on('message', (data: Buffer | string) => {
					const text = typeof data === 'string' ? data : data.toString('utf-8');
					this._onFrame.fire(text);
				});
				socket.on('close', () => this._fireClose());
				socket.on('error', err => {
					this._logService.warn('[AgentHostChannel] Upstream error', err);
					this._fireClose();
				});
				resolve();
			};

			const onError = (err: Error) => {
				cleanup();
				this._logService.warn('[AgentHostChannel] Upstream connection failed', err);
				this._fireClose();
				reject(err);
			};

			const onClose = () => {
				cleanup();
				this._fireClose();
				reject(new Error('Upstream closed before connect'));
			};

			const cleanup = () => {
				socket.removeListener('open', onOpen);
				socket.removeListener('error', onError);
				socket.removeListener('close', onClose);
			};

			socket.on('open', onOpen);
			socket.on('error', onError);
			socket.on('close', onClose);
		});
	}

	send(frame: string): void {
		const ws = this._ws;
		if (!ws || ws.readyState !== ws.OPEN) {
			this._logService.warn('[AgentHostChannel] Drop send: upstream not open');
			this._fireClose();
			return;
		}
		ws.send(frame);
	}

	async callCustomizationManagement<T>(command: string, args: unknown): Promise<T> {
		if (!this.pluginManagementSupported) {
			throw new Error('The agent host does not support plugin management.');
		}
		const channel = await (this._managementClient ??= this._connectManagement());
		return channel.call<T>(command, args);
	}

	private async _connectManagement(): Promise<IChannel> {
		const ws = await loadWs();
		const options = await this._buildWsOptions();
		if (this._store.isDisposed || this._closeFired) {
			throw new Error('Agent host connection is closed.');
		}
		const store = new DisposableStore();
		this._managementConnection.value = store;
		const socket = new ws.WebSocket(this._buildUrl(), agentHostManagementProtocol, options);
		store.add(toDisposable(() => {
			if (socket.readyState === ws.WebSocket.CONNECTING) {
				socket.once('error', error => this._logService.debug('[AgentHostChannel] Management connection cancelled', error));
			}
			socket.close();
		}));
		const messages = store.add(new Emitter<VSBuffer>());
		const client = store.add(new ChannelClient({
			onMessage: messages.event,
			send: buffer => socket.send(buffer.buffer),
		}));
		store.add(Event.fromNodeEventEmitter<wsTypes.RawData>(socket, 'message')(data => {
			messages.fire(VSBuffer.wrap(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)));
		}));
		return new Promise<IChannel>((resolve, reject) => {
			const fail = (error: Error) => {
				reject(error);
				if (this._managementConnection.value === store) {
					this._managementClient = undefined;
					this._managementConnection.clear();
				}
			};
			store.add(toDisposable(() => reject(new Error('Agent host management connection closed.'))));
			const timeout = store.add(disposableTimeout(() => fail(new Error('The agent host does not support management IPC.')), 10_000));
			store.add(Event.once(client.onDidInitialize)(() => {
				timeout.dispose();
				resolve(client.getChannel(agentHostCustomizationManagementChannelName));
			}));
			store.add(Event.fromNodeEventEmitter<Error>(socket, 'error')(error => fail(error)));
			store.add(Event.once(Event.fromNodeEventEmitter(socket, 'close'))(() => fail(new Error('Agent host management connection closed.'))));
		});
	}

	override dispose(): void {
		this._ws?.close();
		this._fireClose();
		super.dispose();
	}

	private _fireClose(): void {
		if (this._closeFired) {
			return;
		}
		this._closeFired = true;
		this._managementConnection.clear();
		this._managementClient = undefined;
		this._onClose.fire();
	}

	private _buildUrl(): string {
		const host = this._endpoint.host ?? 'localhost';
		const port = this._endpoint.port ?? '0';
		let url = `ws://${host}:${port}`;
		if (this._endpoint.connectionToken) {
			url += `?${connectionTokenQueryName}=${encodeURIComponent(this._endpoint.connectionToken)}`;
		}
		return url;
	}

	private async _buildWsOptions(): Promise<wsTypes.ClientOptions | undefined> {
		if (!this._endpoint.socketPath) {
			return undefined;
		}
		const net = await loadNet();
		const socketPath = this._endpoint.socketPath;
		// Note: `createConnection` shape required by `ws` differs slightly
		// across versions; we cast through `unknown` to match the local typings.
		const createConnection = (() => net.createConnection(socketPath)) as unknown as wsTypes.ClientOptions['createConnection'];
		return { createConnection } satisfies wsTypes.ClientOptions;
	}
}

/**
 * IPC channel that proxies the agent host protocol. One channel instance
 * serves all renderer clients; per-context state is tracked in `_perCtx`.
 */
export class AgentHostChannel<TContext> extends Disposable implements IServerChannel<TContext> {

	private readonly _perCtx = new Map<TContext, IUpstreamConnection>();
	private readonly _upstreamFactory: UpstreamConnectionFactory;

	constructor(
		ipcServer: IPCServer<TContext>,
		private readonly _endpoint: IAgentHostUpstreamEndpoint | AgentHostUpstreamEndpointResolver<TContext>,
		private readonly _logService: ILogService,
		upstreamFactory?: UpstreamConnectionFactory,
	) {
		super();
		this._upstreamFactory = upstreamFactory ?? defaultUpstreamFactory(_logService);
		this._register(ipcServer.onDidRemoveConnection(c => this._disposeCtx(c.ctx as unknown as TContext)));
	}

	listen<T>(ctx: TContext, event: string): Event<T> {
		const conn = this._getOrCreate(ctx);
		switch (event) {
			case 'frame': return conn.onFrame as Event<unknown> as Event<T>;
			case 'close': return conn.onClose as Event<unknown> as Event<T>;
		}
		throw new Error(`Invalid listen: ${event}`);
	}

	async call<T>(ctx: TContext, command: string, arg?: unknown): Promise<T> {
		const conn = this._getOrCreate(ctx);
		if (isAgentHostCustomizationManagementCommand(command)) {
			if (!Array.isArray(arg)) {
				throw new Error('Invalid customization management arguments');
			}
			return conn.callCustomizationManagement<T>(command, arg);
		}
		switch (command) {
			case 'connect': {
				if (arg !== undefined && !isConnectionOptions(arg)) {
					throw new Error('Invalid agent host connection options');
				}
				this._logService.info(`[AgentHostChannel] Renderer ctx=${String(ctx)} requested connect to upstream`);
				await conn.connect(arg);
				const result = { pluginManagement: conn.pluginManagementSupported };
				return result as T;
			}
			case 'send':
				if (typeof arg !== 'string') {
					throw new Error('send: arg must be a string frame');
				}
				conn.send(arg);
				return undefined as T;
			case 'close':
				this._disposeCtx(ctx);
				return undefined as T;
		}
		throw new Error(`Invalid call: ${command}`);
	}

	override dispose(): void {
		for (const conn of this._perCtx.values()) {
			conn.dispose();
		}
		this._perCtx.clear();
		super.dispose();
	}

	private _getOrCreate(ctx: TContext): IUpstreamConnection {
		let conn = this._perCtx.get(ctx);
		if (!conn) {
			conn = new LazyUpstreamConnection(options => this._resolveEndpoint(options, ctx), endpoint => this._createUpstream(endpoint), this._logService);
			this._perCtx.set(ctx, conn);
			// If the upstream closes on its own (e.g. agent host restart or
			// connection drop), evict it from the cache so the next
			// `connect()` call creates a fresh upstream rather than
			// returning the stuck-closed one.
			const sub = conn.onClose(() => {
				sub.dispose();
				if (this._perCtx.get(ctx) === conn) {
					this._perCtx.delete(ctx);
				}
			});
		}
		return conn;
	}

	private _createUpstream(endpoint: IAgentHostUpstreamEndpoint): IUpstreamConnection {
		const logTarget = endpoint.socketPath ?? `${endpoint.host ?? 'localhost'}:${endpoint.port ?? '0'}`;
		this._logService.info(`[AgentHostChannel] Opening upstream to ${logTarget}`);
		return this._upstreamFactory(endpoint);
	}

	private async _resolveEndpoint(options: IAgentHostIpcConnectionOptions | undefined, ctx: TContext): Promise<IAgentHostUpstreamEndpoint> {
		const endpoint = this._endpoint;
		if (typeof endpoint !== 'function') {
			return endpoint;
		}

		// Apply every renderer's environment; the server manager coalesces process startup.
		return endpoint(options, ctx);
	}

	private _disposeCtx(ctx: TContext): void {
		const conn = this._perCtx.get(ctx);
		if (conn) {
			this._perCtx.delete(ctx);
			conn.dispose();
		}
	}
}
