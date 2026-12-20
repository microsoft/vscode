/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile } from 'child_process';
import { promises as fsp } from 'fs';
import { createRequire } from 'module';
import * as net from 'net';
import * as os from 'os';
import { promisify } from 'util';
import { DeferredPromise } from '../../../../base/common/async.js';
import { getErrorCode, isCancellationError, transformErrorForSerialization, transformErrorFromSerialization } from '../../../../base/common/errors.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../product/common/productService.js';
import { TelemetryConfiguration } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION, type AgentHostEndpointAddress, type IAgentHostEndpointMetadata } from '../../common/agentHostEndpointRegistry.js';
import { decodeSSHConnectFailureCode, getSSHConnectFailureCode, isSSHAuthenticationFailedError, SSHAuthMethod, SSHConnectFailureCode, type ISSHAgentHostConfig, type ISSHConnectProgress, type ISSHEndpointSelection, type ISSHEndpointSelectionRequest, type ISSHKeyboardInteractivePrompt, type ISSHKeyboardInteractiveRequest, type ISSHResolvedConfig } from '../../common/sshRemoteAgentHost.js';
import { SSHRemoteAgentHostMainService, makeAuthHandler, type SSHAuthAttempt, type SSHPasswordPromptHandler } from '../../node/sshRemoteAgentHostService.js';
import { windowsOpenSshAgentPipe, type IClientForwardingHost } from '../../node/clientForwardingHost.js';
import { parseSSHGOutput } from '../../common/sshConfigParsing.js';
import type { AnyAuthMethod, AuthenticationType, ConnectConfig } from 'ssh2';

const dataFolderName = '.vscode-insiders';
const quality = 'insider';

class RecordingLogService extends NullLogService {
	readonly errors: string[] = [];
	readonly warnings: string[] = [];

	override error(message: string | Error, ...args: unknown[]): void {
		this.errors.push([message, ...args].map(value => value instanceof Error ? value.message : String(value)).join(' '));
	}

	override warn(message: string, ...args: unknown[]): void {
		this.warnings.push([message, ...args].map(String).join(' '));
	}
}

/** Fixture builder for a shared-registry endpoint entry (`code agent endpoints` result). */
function makeEndpoint(overrides: Partial<IAgentHostEndpointMetadata> & Pick<IAgentHostEndpointMetadata, 'type' | 'pid' | 'instanceId'>): IAgentHostEndpointMetadata {
	return {
		schemaVersion: AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION,
		protocolVersion: '1.0.0',
		connectionToken: 'tok',
		endpoint: { type: 'tcp', host: '127.0.0.1', port: 8080 },
		...overrides,
	};
}

/** Build the JSON envelope printed by `code agent endpoints`. */
function agentEndpointsStdout(endpoints: readonly IAgentHostEndpointMetadata[], userDataPath = '/home/testuser'): string {
	return JSON.stringify({ userDataPath, endpoints });
}

/**
 * Build the exec-response queue for the common "CLI already installed"
 * registry-discovery path: `uname -s`, `uname -m`, `<cliBin> --version &&
 * <cliBin> update` (reuse), `agent endpoints`, then one `kill -0 <pid>` per distinct live
 * pid (all reported alive). Tests that need a dead PID, a missing CLI, or
 * additional responses (e.g. for a subsequent spawn) build their queues
 * manually or append to this one.
 */
function discoveryResponses(entries: readonly IAgentHostEndpointMetadata[], userDataPath = '/home/testuser'): Array<{ stdout: string; code: number }> {
	const responses: Array<{ stdout: string; code: number }> = [
		{ stdout: 'Linux\n', code: 0 },
		{ stdout: 'x86_64\n', code: 0 },
		{ stdout: '1.0.0\n__vscode_cli_update_exit_code__:0\n', code: 0 },
		{ stdout: agentEndpointsStdout(entries, userDataPath), code: 0 },
	];
	for (const _pid of new Set(entries.map(e => e.pid))) {
		responses.push({ stdout: '', code: 0 }); // kill -0 <pid> (alive)
	}
	return responses;
}

/** Minimal mock SSHChannel for testing. */
class MockSSHChannel {
	readonly stderr = { on: () => { } };
	on(_event: string, _listener?: (...args: never[]) => void): this { return this; }
	constructor(readonly end: (input: string) => void = () => { }) { }
	close(): void { }
}

/**
 * Mock SSHClient that records exec calls and returns configured responses.
 * Each call to `exec` shifts the next response from the queue.
 */
class MockSSHClient {
	readonly execCalls: string[] = [];
	readonly execInputs: string[] = [];
	ended = false;
	hangExec = false;

	private readonly _execResponses: Array<{ stdout: string; code: number }>;
	private readonly _closeListeners: Array<() => void> = [];
	private readonly _errorListeners: Array<() => void> = [];

	constructor(execResponses: Array<{ stdout: string; code: number }> = []) {
		this._execResponses = execResponses;
	}

	on(event: string, listener: (...args: never[]) => void): this {
		if (event === 'close') {
			this._closeListeners.push(listener as () => void);
		} else if (event === 'error') {
			this._errorListeners.push(listener as () => void);
		}
		return this;
	}

	removeListener(event: string, listener: (...args: unknown[]) => void): this {
		const list = event === 'close' ? this._closeListeners : event === 'error' ? this._errorListeners : undefined;
		if (list) {
			const idx = list.indexOf(listener as () => void);
			if (idx >= 0) {
				list.splice(idx, 1);
			}
		}
		return this;
	}

	fireClose(): void {
		for (const listener of this._closeListeners) {
			listener();
		}
	}

	get closeListenerCount(): number {
		return this._closeListeners.length;
	}

	get errorListenerCount(): number {
		return this._errorListeners.length;
	}

	connect(): void { /* no-op */ }

	exec(command: string, callback: (err: Error | undefined, stream: unknown) => void): this {
		this.execCalls.push(command);
		if (this.hangExec) {
			return this;
		}
		const response = this._execResponses.shift() ?? { stdout: '', code: 0 };
		const channel = new MockSSHChannel(input => this.execInputs.push(input));
		// Simulate async SSH exec: resolve immediately via microtask
		queueMicrotask(() => {
			// Fire data events
			if (response.stdout) {
				const origOn = channel.on.bind(channel);
				// Re-bind on to capture data handler
				let dataHandler: ((data: Buffer) => void) | undefined;
				let closeHandler: ((code: number) => void) | undefined;
				channel.on = ((event: string, listener: (...args: unknown[]) => void) => {
					if (event === 'data') {
						dataHandler = listener as (data: Buffer) => void;
					} else if (event === 'close') {
						closeHandler = listener as (code: number) => void;
					}
					return origOn(event, listener);
				}) as typeof channel.on;
				callback(undefined, channel);
				if (dataHandler) {
					dataHandler(Buffer.from(response.stdout));
				}
				if (closeHandler) {
					closeHandler(response.code);
				}
			} else {
				// No stdout — just call back and fire close
				let closeHandler: ((code: number) => void) | undefined;
				const origOn = channel.on.bind(channel);
				channel.on = ((event: string, listener: (...args: unknown[]) => void) => {
					if (event === 'close') {
						closeHandler = listener as (code: number) => void;
					}
					return origOn(event, listener);
				}) as typeof channel.on;
				callback(undefined, channel);
				if (closeHandler) {
					closeHandler(response.code);
				}
			}
		});
		return this;
	}

	forwardOut(
		_srcIP: string, _srcPort: number, _dstIP: string, _dstPort: number,
		_callback: (err: Error | undefined, channel: unknown) => void,
	): this {
		return this;
	}

	end(): void {
		this.ended = true;
	}
}

class KeyboardInteractiveMockSSHClient {
	ended = false;
	connectError: Error | undefined;
	/** Like ssh2, report a lost connection as soon as the proxy closes its output, before the proxy exits. */
	loseConnectionWhenProxyCloses = false;
	/** Methods the server still offers after rejecting `none`. */
	methodsAfterNone: AuthenticationType[] = ['keyboard-interactive'];
	finishResponses: readonly string[] | undefined;
	connectConfig: ConnectConfig | undefined;
	readonly authMethods: string[] = [];
	readonly passwords: string[] = [];

	private readonly _errorListeners: Array<(err: Error) => void> = [];
	private readonly _readyListeners: Array<() => void> = [];

	on(event: 'ready', listener: () => void): this;
	on(event: 'error', listener: (err: Error) => void): this;
	on(event: 'close', listener: () => void): this;
	on(event: string, listener: ((err: Error) => void) | (() => void)): this {
		if (event === 'error') {
			this._errorListeners.push(listener as (err: Error) => void);
		} else if (event === 'ready') {
			this._readyListeners.push(listener as () => void);
		}
		return this;
	}

	removeListener(_event: string, _listener: (...args: never[]) => void): this {
		return this;
	}

	connect(config: ConnectConfig): void {
		this.connectConfig = config;
		if (this.connectError) {
			this.fireError(this.connectError);
			return;
		}
		if (this.loseConnectionWhenProxyCloses && config.sock) {
			config.sock.on('end', () => this.fireError(new Error('Connection lost before handshake')));
			config.sock.resume();
			return;
		}
		const authHandler = config.authHandler as ((methodsLeft: AuthenticationType[] | null, partialSuccess: boolean, callback: (next: AnyAuthMethod | false) => void) => void) | undefined;
		const authenticate = (method: AnyAuthMethod | false) => {
			if (method) {
				this.authMethods.push(method.type);
			}
			if (method && method.type === 'none') {
				authHandler?.(this.methodsAfterNone, false, authenticate);
			}
			if (method && method.type === 'agent') {
				// Like ssh2, report the agent failure and continue with the next method.
				this.fireError(Object.assign(new Error('Failed to connect to agent'), { level: 'agent' }));
				authHandler?.(this.methodsAfterNone, false, authenticate);
			}
			if (method && method.type === 'keyboard-interactive') {
				method.prompt('Keyboard', '', 'en-US', [{ prompt: 'Password: ', echo: false }], responses => {
					this.finishResponses = responses;
					this.fireError(new Error('All configured authentication methods failed'));
				});
			}
			if (method && method.type === 'password') {
				this.passwords.push(method.password);
				for (const listener of this._readyListeners) {
					listener();
				}
			}
		};
		authHandler?.(null, false, authenticate);
	}

	end(): void {
		this.ended = true;
	}

	private fireError(err: Error): void {
		for (const listener of this._errorListeners) {
			listener(err);
		}
	}
}

function makeConfig(overrides?: Partial<ISSHAgentHostConfig>): ISSHAgentHostConfig {
	return {
		host: '10.0.0.1',
		username: 'testuser',
		authMethod: SSHAuthMethod.Agent,
		name: 'test-host',
		...overrides,
	};
}

/**
 * Testable subclass of SSHRemoteAgentHostMainService.
 * Overrides the SSH/WebSocket layer so the entire connect flow runs in-process
 * without needing `ssh2` or `ws` modules.
 */
class TestableSSHRemoteAgentHostMainService extends SSHRemoteAgentHostMainService {

	readonly mockClients: MockSSHClient[] = [];
	readonly sshConnectConfigs: Array<{ config: ISSHAgentHostConfig; resolvedConfig: ISSHResolvedConfig | undefined }> = [];
	resolveConfigCalls = 0;
	resolveConfigGate: Promise<ISSHResolvedConfig> | undefined;
	resolvedConfig: ISSHResolvedConfig = {
		hostname: '10.0.0.1', port: 22, user: 'testuser', identityFile: [], identityAgent: undefined,
		forwardAgent: false, userKnownHostsFiles: [], globalKnownHostsFiles: [], strictHostKeyChecking: undefined,
	};

	/**
	 * Responses that `_connectSSH`'s MockSSHClient hands out for its exec
	 * queue, in call order: `uname -s`, `uname -m`, CLI install check,
	 * `agent endpoints`, one `kill -0 <pid>` per distinct live pid, and any
	 * further spawn/`agent endpoints` calls a test's scenario requires. The
	 * `remoteAgentHostCommand` override path makes none of these calls at
	 * all, so tests using it can leave this empty.
	 */
	execResponses: Array<{ stdout: string; code: number }> = [];

	/** What _startRemoteAgentHost will resolve with (override-command path only). */
	startResult: { port: number; connectionToken: string | undefined; pid: number | undefined } = {
		port: 9999, connectionToken: 'tok-abc', pid: 42,
	};
	startCalled = 0;

	/** What _createWebSocketRelay will resolve with. Set to an Error to reject. */
	relayResult: { send: (data: string) => void; close: () => void } | Error = {
		send: () => { },
		close: () => { },
	};
	relayCalled = 0;

	/** Override to intercept relay creation in specific tests. */
	relayHook: ((call: number) => { send: (data: string) => void; close: () => void } | Error | undefined) | undefined;

	/**
	 * If set to a positive number, the Nth `_createWebSocketRelay` call will
	 * return a promise that never resolves nor rejects. This simulates a
	 * silently dead SSH client where `forwardOut`'s callback never fires.
	 */
	hangRelayCreationOnCall: number | undefined;
	deferredRelayCreation: DeferredPromise<{ send: (data: string) => void; close: () => void }> | undefined;

	/** Public override so tests can shorten the relay creation timeout. */
	protected override relayCreationTimeoutMs: number = 30_000;

	/** Stored onMessage callbacks from relays, most recent last. */
	private readonly _relayMessageCallbacks: Array<(data: string) => void> = [];
	/** Stored onClose callbacks from relays, most recent last. */
	private readonly _relayCloseCallbacks: Array<() => void> = [];
	/** Stored onActivity callbacks from relays, most recent last. */
	private readonly _relayActivityCallbacks: Array<() => void> = [];
	/** Stored relay result objects, most recent last (for makePreviousRelaySyncClose). */
	private readonly _relayResults: Array<{ send: (data: string) => void; close: () => void }> = [];

	protected override async _connectSSH(
		config: ISSHAgentHostConfig,
		_connectionKey?: string,
		resolvedConfig?: ISSHResolvedConfig,
	) {
		this.sshConnectConfigs.push({ config, resolvedConfig });
		const client = new MockSSHClient(this.execResponses);
		this.mockClients.push(client);
		return client as never;
	}

	protected override async _startRemoteAgentHost(
		_client: unknown, _cliBin: string | undefined, _cliDataDir: string | undefined, _commandOverride?: string, _telemetryLevel?: TelemetryConfiguration,
	) {
		this.startCalled++;
		return { ...this.startResult, stream: new MockSSHChannel() as never };
	}

	protected override async _createWebSocketRelay(
		_client: unknown,
		_endpoint: AgentHostEndpointAddress,
		_relayCliBin: string,
		_relayCliDataDir: string,
		_relayInstanceId: string,
		_relayUserDataPath: string,
		_connectionToken: string | undefined,
		onMessage: (data: string) => void, onClose: () => void, onActivity: () => void,
	) {
		this.relayCalled++;
		this._relayMessageCallbacks.push(onMessage);
		this._relayCloseCallbacks.push(onClose);
		this._relayActivityCallbacks.push(onActivity);
		if (this.hangRelayCreationOnCall === this.relayCalled) {
			// Simulate forwardOut hanging — never resolve. The wrapper in
			// `connect()` should still surface a timeout error instead of
			// hanging the whole connect() call.
			return new Promise<{ send: (data: string) => void; close: () => void }>(() => { /* never */ });
		}
		if (this.deferredRelayCreation) {
			return this.deferredRelayCreation.p;
		}
		const hookResult = this.relayHook?.(this.relayCalled);
		if (hookResult !== undefined) {
			if (hookResult instanceof Error) {
				throw hookResult;
			}
			this._relayResults.push(hookResult);
			return hookResult;
		}
		const result = this.relayResult;
		if (result instanceof Error) {
			throw result;
		}
		// Return a distinct object per call so each SSHConnection gets its own relay
		const relayObj = { send: result.send, close: result.close };
		this._relayResults.push(relayObj);
		return relayObj;
	}

	override async resolveSSHConfig(_host: string): ReturnType<SSHRemoteAgentHostMainService['resolveSSHConfig']> {
		this.resolveConfigCalls++;
		return this.resolveConfigGate ?? this.resolvedConfig;
	}

	/**
	 * Simulate the old (superseded) relay's WebSocket close event firing.
	 * This calls the onClose callback of the second-to-last relay.
	 */
	simulateOldRelayClose(): void {
		if (this._relayCloseCallbacks.length >= 2) {
			this._relayCloseCallbacks[this._relayCloseCallbacks.length - 2]();
		}
	}

	/**
	 * Modify the most recently created relay so that calling close()
	 * synchronously fires its onClose callback. This simulates a WebSocket
	 * implementation that fires the 'close' event inline during ws.close().
	 */
	makePreviousRelaySyncClose(): void {
		const idx = this._relayResults.length - 1;
		if (idx >= 0 && this._relayCloseCallbacks.length > idx) {
			const onClose = this._relayCloseCallbacks[idx];
			this._relayResults[idx].close = () => { onClose(); };
		}
	}

	/**
	 * Simulate a message arriving on a specific relay (0-indexed).
	 * Defaults to the most recent relay.
	 */
	simulateRelayMessage(data: string, relayIndex?: number): void {
		const idx = relayIndex ?? this._relayMessageCallbacks.length - 1;
		this._relayMessageCallbacks[idx]?.(data);
	}

	/** Simulate a relay receiving part of a message (0-indexed). Defaults to the most recent relay. */
	simulateRelayActivity(relayIndex?: number): void {
		const idx = relayIndex ?? this._relayActivityCallbacks.length - 1;
		this._relayActivityCallbacks[idx]?.();
	}

	/**
	 * Simulate the current (active) relay's WebSocket close event firing.
	 */
	simulateCurrentRelayClose(): void {
		if (this._relayCloseCallbacks.length > 0) {
			this._relayCloseCallbacks[this._relayCloseCallbacks.length - 1]();
		}
	}

	/** Sets the relay creation timeout; exposed for tests only. */
	setRelayCreationTimeoutForTest(ms: number): void {
		this.relayCreationTimeoutMs = ms;
	}

	startKeyboardInteractiveForTest(
		prompts: readonly ISSHKeyboardInteractivePrompt[],
		finish: (responses: readonly string[]) => void,
		cancelConnect: () => void,
	): string {
		return this._handleKeyboardInteractive('ssh:test-host', 'test-host', 'testuser', '', '', prompts, finish, cancelConnect);
	}

	/**
	 * Respond to the next endpoint-selection request fired while the given
	 * function runs, mirroring how the renderer's picker would answer.
	 * Registers the listener *before* invoking `fn` so it never misses the
	 * (synchronously-fired, asynchronously-awaited) request event.
	 */
	async withEndpointSelectionResponse<T>(selection: ISSHEndpointSelection, fn: () => Promise<T>): Promise<T> {
		const requests: ISSHEndpointSelectionRequest[] = [];
		const listener = this.onDidRequestEndpointSelection(request => {
			requests.push(request);
			void this.respondEndpointSelection(request.requestId, selection);
		});
		try {
			return await fn();
		} finally {
			listener.dispose();
		}
	}
}

class KeyboardInteractiveConnectTestService extends SSHRemoteAgentHostMainService {
	readonly client = new KeyboardInteractiveMockSSHClient();
	readonly resolvedHosts: string[] = [];
	proxyCommand: string | undefined;
	resolveFailure: Error | undefined;
	agentHost: Pick<IClientForwardingHost, 'platform' | 'environment' | 'exists'> = { platform: 'linux', environment: {}, exists: async () => false };
	/** Agent attempts to try before the interactive fallbacks. */
	agentAttempts: SSHAuthAttempt[] = [];

	override async resolveSSHConfig(host: string): ReturnType<SSHRemoteAgentHostMainService['resolveSSHConfig']> {
		this.resolvedHosts.push(host);
		if (this.resolveFailure) {
			throw this.resolveFailure;
		}
		return { hostname: '10.0.0.1', user: 'testuser', port: 22, identityFile: [], identityAgent: undefined, proxyCommand: this.proxyCommand, forwardAgent: false, userKnownHostsFiles: [], globalKnownHostsFiles: [], strictHostKeyChecking: undefined };
	}

	protected override async _createSSHClient() {
		return this.client as never;
	}

	protected override async _buildAuthAttempts(config: ISSHAgentHostConfig): Promise<SSHAuthAttempt[]> {
		// The interactive fallbacks of `SSHAuthMethod.Agent`.
		return [...this.agentAttempts, { type: 'keyboard-interactive', username: config.username }, { type: 'password', username: config.username }];
	}

	protected override _getAgentHost() {
		return this.agentHost;
	}

	connectSSHForTest(config: ISSHAgentHostConfig) {
		return this._connectSSH(config, 'ssh:test-host');
	}

	get proxyCount(): number {
		return this['_proxies'].size;
	}
}

suite('SSHRemoteAgentHostMainService - connect flow', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let service: TestableSSHRemoteAgentHostMainService;
	let configuration: TestConfigurationService;

	setup(() => {
		configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const logService = new NullLogService();
		const productService: Pick<IProductService, '_serviceBrand' | 'quality' | 'dataFolderName'> = {
			_serviceBrand: undefined,
			quality,
			dataFolderName,
		};
		service = new TestableSSHRemoteAgentHostMainService(
			logService,
			productService as IProductService,
			NullTelemetryService,
			configuration,
		);
		disposables.add(service);
	});

	for (const { name, error, expectedMessage } of [
		{
			name: 'dual-stack connection refused',
			error: Object.assign(new AggregateError([
				Object.assign(new Error('connect ECONNREFUSED ::1:43192'), { code: 'ECONNREFUSED' }),
				Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:43192'), { code: 'ECONNREFUSED' }),
			], ''), { code: 'ECONNREFUSED' }),
			expectedMessage: 'connect ECONNREFUSED ::1:43192\nconnect ECONNREFUSED 127.0.0.1:43192',
		},
		{
			name: 'aggregate with only an error code',
			error: Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' }),
			expectedMessage: 'ECONNREFUSED',
		},
		{
			name: 'aggregate with an existing message',
			error: Object.assign(new AggregateError([new Error('nested detail')], 'Connection refused by proxy'), { code: 'ECONNREFUSED' }),
			expectedMessage: 'Connection refused by proxy',
		},
		{
			name: 'single-address connection refused',
			error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:43192'), { code: 'ECONNREFUSED' }),
			expectedMessage: 'connect ECONNREFUSED 127.0.0.1:43192',
		},
	]) {
		test(`preserves SSH ${name} details across IPC for the connection error hover`, async () => {
			const logService = new RecordingLogService();
			const connecting = disposables.add(new KeyboardInteractiveConnectTestService(
				logService, { quality, dataFolderName } as IProductService, NullTelemetryService));
			connecting.client.connectError = error;
			await assert.rejects(connecting.connectSSHForTest(makeConfig()), actual => {
				assert.strictEqual(actual, error);
				const restored = transformErrorFromSerialization(transformErrorForSerialization(error));
				assert.deepStrictEqual({
					message: toErrorMessage(restored), code: getErrorCode(restored), name: restored.name,
					log: logService.errors,
				}, {
					message: expectedMessage, code: 'ECONNREFUSED', name: error.name,
					log: [`[SSHRemoteAgentHost] SSH connection error: ${expectedMessage}`],
				});
				return true;
			});
		});
	}

	for (const { name, message, expectedMessage, expectedCode } of [
		{
			name: 'explains a server that only offers host certificates',
			message: 'Handshake failed: no matching host key format',
			expectedMessage: 'Handshake failed: no matching host key format. The server only offers host key types that are not supported here, such as OpenSSH host certificates. To connect, the server also needs to offer a plain host key, for example by adding ssh-ed25519 to HostKeyAlgorithms in its sshd_config.',
			expectedCode: SSHConnectFailureCode.HostKeyFormat,
		},
		{
			name: 'identifies a key exchange mismatch',
			message: 'Handshake failed: no matching key exchange algorithm',
			expectedMessage: 'Handshake failed: no matching key exchange algorithm',
			expectedCode: SSHConnectFailureCode.KexAlgorithm,
		},
		{
			name: 'keeps other handshake failures as reported',
			message: 'Handshake failed: no matching cipher',
			expectedMessage: 'Handshake failed: no matching cipher',
			expectedCode: SSHConnectFailureCode.Handshake,
		},
	]) {
		test(`SSH handshake failure: ${name}`, async () => {
			const logService = new RecordingLogService();
			const connecting = disposables.add(new KeyboardInteractiveConnectTestService(
				logService, { quality, dataFolderName } as IProductService, NullTelemetryService));
			const error = Object.assign(new Error(message), { level: 'handshake' });
			connecting.client.connectError = error;

			await assert.rejects(connecting.connectSSHForTest(makeConfig()), actual => {
				assert.deepStrictEqual({
					sameError: actual === error,
					message: toErrorMessage(transformErrorFromSerialization(transformErrorForSerialization(error))),
					code: getSSHConnectFailureCode(actual),
					log: logService.errors,
				}, {
					sameError: true,
					message: expectedMessage,
					code: expectedCode,
					log: [`[SSHRemoteAgentHost] SSH connection error: ${expectedMessage}`],
				});
				return true;
			});
		});
	}

	for (const { stage, execResponses, relayFails, expectedCode } of [
		{ stage: 'remote platform detection', execResponses: [{ stdout: 'Plan9\n', code: 0 }, { stdout: 'mips\n', code: 0 }], relayFails: false, expectedCode: SSHConnectFailureCode.CliInstall },
		{ stage: 'agent host discovery', execResponses: [...discoveryResponses([]).slice(0, 3), { stdout: '', code: 1 }], relayFails: false, expectedCode: SSHConnectFailureCode.AgentHost },
		{ stage: 'relay creation', execResponses: discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]), relayFails: true, expectedCode: SSHConnectFailureCode.Relay },
	]) {
		test(`records the stage of a failure during ${stage}`, async () => {
			service.execResponses = execResponses;
			if (relayFails) {
				service.relayResult = new Error('connection refused');
			}
			await assert.rejects(service.connect(makeConfig()), (actual: Error) => {
				// Shared-process IPC rebuilds the rejection from its name and message.
				const received = new Error(actual.message);
				received.name = actual.name;
				decodeSSHConnectFailureCode(received);
				assert.deepStrictEqual({ name: received.name, code: getSSHConnectFailureCode(received) }, { name: 'Error', code: expectedCode });
				return true;
			});
		});
	}

	for (const level of ['client-authentication', 'client-dns', 'client-socket', 'client-timeout', undefined]) {
		test(`classifies SSH authentication failure by level (${level}) rather than message`, async () => {
			const connecting = disposables.add(new KeyboardInteractiveConnectTestService(
				new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
			const error = Object.assign(new Error(level === 'client-authentication' ? 'Credentials rejected' : 'All configured authentication methods failed'), { level });
			connecting.client.connectError = error;

			await assert.rejects(connecting.connectSSHForTest(makeConfig()), actual => {
				assert.deepStrictEqual({
					authenticationFailed: isSSHAuthenticationFailedError(actual),
					sameError: actual === error,
					message: toErrorMessage(actual),
				}, {
					authenticationFailed: level === 'client-authentication',
					sameError: level !== 'client-authentication',
					message: error.message,
				});
				return true;
			});
		});
	}

	// --- Duplicate connect / reconnect on an already-connected host ---

	test('allocates independent relay leases for duplicate connects', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const config = makeConfig({ sshConfigHost: 'myalias' });
		const result1 = await service.connect(config);
		assert.strictEqual(result1.sshConfigHost, 'myalias');
		assert.strictEqual(result1.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
		assert.strictEqual(service.relayCalled, 1);

		// A second renderer gets a new AHP relay without restarting the
		// shared SSH session or rerunning endpoint discovery.
		const result2 = await service.connect(config);
		assert.notStrictEqual(result2.connectionId, result1.connectionId);
		assert.strictEqual(result2.connectionToken, result1.connectionToken);
		assert.strictEqual(result2.sshConfigHost, 'myalias');
		assert.strictEqual(service.relayCalled, 2);
	});

	test('replaces only the expected relay lease on reconnect', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const config = makeConfig({ sshConfigHost: 'myalias' });
		const result1 = await service.connect(config);
		assert.strictEqual(service.relayCalled, 1);

		const result2 = await service.reconnect('myalias', 'test-agent', undefined, undefined, undefined, undefined, result1.connectionId);
		assert.notStrictEqual(result2.connectionId, result1.connectionId);
		assert.strictEqual(result2.connectionToken, result1.connectionToken);
		assert.strictEqual(result2.lifecycle, result1.lifecycle);
		assert.strictEqual(service.relayCalled, 2); // fresh relay
	});

	test('coalesces concurrent reconnects for one expected relay lease', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const config = makeConfig({ sshConfigHost: 'myalias' });
		const initial = await service.connect(config);
		const [first, second] = await Promise.all([
			service.reconnect('myalias', 'test-agent', undefined, undefined, undefined, undefined, initial.connectionId),
			service.reconnect('myalias', 'test-agent', undefined, undefined, undefined, undefined, initial.connectionId),
		]);

		assert.deepStrictEqual(
			{ first: first.connectionId, second: second.connectionId, relayCalls: service.relayCalled },
			{ first: first.connectionId, second: first.connectionId, relayCalls: 2 },
		);
	});

	test('coalesces configured connection attempts before resolving SSH configuration', async () => {
		const resolution = new DeferredPromise<ISSHResolvedConfig>();
		service.resolveConfigGate = resolution.p;
		const first = service.reconnect('myalias', 'test-agent', '/agent');
		const second = service.reconnect('myalias', 'test-agent', '/agent');
		await resolution.complete(service.resolvedConfig);
		const results = await Promise.all([first, second]);

		assert.deepStrictEqual({
			resolutions: service.resolveConfigCalls,
			sessions: service.mockClients.length,
			relays: new Set(results.map(result => result.connectionId)).size,
			snapshots: service.sshConnectConfigs.map(config => config.resolvedConfig),
		}, {
			resolutions: 1,
			sessions: 1,
			relays: 2,
			snapshots: [service.resolvedConfig],
		});
	});

	test('a new configured connection resolves fresh settings after the previous session ends', async () => {
		const first = await service.reconnect('myalias', 'test-agent', '/agent');
		await service.releaseRelay(first.connectionId);
		service.resolvedConfig = {
			...service.resolvedConfig, hostname: 'new-target', user: 'new-user', port: 2222,
			identityFile: ['/keys/new'], identityAgent: '/agent/new', forwardAgent: true,
		};
		await service.reconnect('myalias', 'test-agent', '/agent', true);

		const { config, resolvedConfig } = service.sshConnectConfigs[1];
		assert.deepStrictEqual({
			resolutions: service.resolveConfigCalls,
			host: config.host,
			username: config.username,
			port: config.port,
			key: config.privateKeyPath,
			agent: config.identityAgent,
			forwarding: config.agentForward,
			sameSnapshot: resolvedConfig === service.resolvedConfig,
		}, {
			resolutions: 2, host: 'new-target', username: 'new-user', port: 2222,
			key: '/keys/new', agent: '/agent/new', forwarding: true, sameSnapshot: true,
		});
	});

	test('reconnect suppresses synchronous close from old relay during replacement', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const config = makeConfig({ sshConfigHost: 'myalias' });
		await service.connect(config);

		const closeEvents: string[] = [];
		disposables.add(service.onDidRelayClose(id => closeEvents.push(id)));

		// Make the first relay's close() synchronously fire its onClose callback,
		// simulating a WebSocket that fires 'close' synchronously on ws.close().
		service.makePreviousRelaySyncClose();

		await service.reconnect('myalias', 'test-agent');
		assert.deepStrictEqual(closeEvents, []);
	});

	test('uses sshConfigHost as connection key when present', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		assert.strictEqual(result.address, 'ssh:myhost');
		assert.strictEqual(result.sshConfigHost, 'myhost');
	});

	// --- remoteAgentHostCommand override skips discovery entirely ---

	test('skips endpoint discovery and CLI install with remoteAgentHostCommand', async () => {
		// The override path never execs anything before starting the agent
		// host itself (no uname, no CLI check, no `agent endpoints`).
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/custom/agent --port 0',
		}));
		assert.strictEqual(result.address, 'testuser@10.0.0.1:22');
		assert.strictEqual(result.serverType, undefined);
		assert.strictEqual(result.instanceId, 'override');
		assert.strictEqual(result.lifecycle, 'managed');
		assert.strictEqual(service.startCalled, 1);
		assert.deepStrictEqual(service.mockClients[0].execCalls, []);
	});

	// --- Selection policy (requirement 2) ---

	test('spawns a dedicated standalone when no live endpoints exist', async () => {
		const newEntry = makeEndpoint({ type: 'standalone', pid: 555, instanceId: 'spawned-1', endpoint: { type: 'tcp', host: '127.0.0.1', port: 9001 } });
		service.execResponses = [
			...discoveryResponses([]),
			{ stdout: '', code: 0 },                              // spawn command (fire-and-forget)
			{ stdout: agentEndpointsStdout([newEntry]), code: 0 }, // wait-poll: agent endpoints (finds the new entry)
		];

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'spawned-1');
		assert.strictEqual(result.lifecycle, 'managed');
		assert.strictEqual(result.primary, true);
		assert.strictEqual(service.relayCalled, 1);

		const execCalls = service.mockClients[0].execCalls;
		assert.ok(execCalls.some(c => c.includes('--idle-timeout 300')), `should spawn with idle timeout; saw: ${JSON.stringify(execCalls)}`);
		assert.ok(execCalls.some(c => c.includes('--new-instance')), `spawn must request a genuinely new instance; saw: ${JSON.stringify(execCalls)}`);
		assert.ok(execCalls.some(c => c.includes('--telemetry-level off')), `spawn must apply telemetry disablement; saw: ${JSON.stringify(execCalls)}`);
	});

	test('sends the configured download proxy over stdin only for the selected SSH host', async () => {
		const proxy = 'http://user:p%40ss@proxy.example.test:3128';
		await configuration.setUserConfiguration('chat.sshRemoteAgentHostProxies', {
			'ssh:myhost': { httpsProxy: proxy },
			'ssh:other': { httpProxy: 'http://other.example.test:3128' },
		});
		const newEntry = makeEndpoint({ type: 'standalone', pid: 555, instanceId: 'proxied-agent' });
		service.execResponses = [
			...discoveryResponses([]),
			{ stdout: '', code: 0 },
			{ stdout: agentEndpointsStdout([newEntry]), code: 0 },
		];

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const { execCalls, execInputs } = service.mockClients[0];
		assert.deepStrictEqual({
			sshCommand: execCalls.find(command => command === 'sh -s'),
			proxyInCommand: execCalls.some(command => command.includes(proxy)),
			proxyInInput: execInputs.some(input => input.includes(proxy) && input.includes('--new-instance')),
			otherProxyInInput: execInputs.some(input => input.includes('other.example.test')),
		}, {
			sshCommand: 'sh -s', proxyInCommand: false, proxyInInput: true, otherProxyInInput: false,
		});
	});

	test('reuses the single live standalone deterministically without a picker', async () => {
		const events: ISSHEndpointSelectionRequest[] = [];
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-1');
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
		assert.deepStrictEqual(events, []); // no picker for the single-standalone case
	});

	for (const { name, config } of [
		{ name: 'user-initiated connect', config: { userInitiated: true } },
		{ name: 'silent reconnect', config: { userInitiated: false } },
		{ name: 'stored dedicated preference', config: { preferredAgentLocation: 'dedicated' as const } },
	]) {
		test(`${name} does not reuse a different-quality standalone`, async () => {
			const incompatible = makeEndpoint({ type: 'standalone', pid: 100, instanceId: 'stable-host', quality: 'stable' });
			const spawned = makeEndpoint({ type: 'standalone', pid: 200, instanceId: 'insider-host', quality });
			const requests: ISSHEndpointSelectionRequest[] = [];
			service.execResponses = [
				...discoveryResponses([incompatible]),
				{ stdout: '', code: 0 },
				{ stdout: agentEndpointsStdout([incompatible, spawned]), code: 0 },
			];
			disposables.add(service.onDidRequestEndpointSelection(request => requests.push(request)));

			const result = await service.connect(makeConfig(config));

			assert.deepStrictEqual({
				instanceId: result.instanceId,
				lifecycle: result.lifecycle,
				spawns: service.mockClients[0].execCalls.some(command => command.includes('--new-instance')),
				requests,
			}, { instanceId: 'insider-host', lifecycle: 'managed', spawns: true, requests: [] });
		});
	}

	test('prompts among multiple standalones (no editors) and honors the chosen candidate', async () => {
		const s1 = makeEndpoint({ type: 'standalone', pid: 100, instanceId: 'inst-a' });
		const s2 = makeEndpoint({ type: 'standalone', pid: 200, instanceId: 'inst-b' });
		service.execResponses = discoveryResponses([s1, s2]);

		let seenCandidates: ISSHEndpointSelectionRequest | undefined;
		disposables.add(service.onDidRequestEndpointSelection(r => { seenCandidates = r; }));

		const result = await service.withEndpointSelectionResponse(
			{ kind: 'candidate', type: 'standalone', pid: 200, instanceId: 'inst-b' },
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
		);

		assert.ok(seenCandidates, 'should have requested endpoint selection');
		assert.strictEqual(seenCandidates!.candidates.length, 2);
		assert.ok(seenCandidates!.candidates.every(c => c.type === 'standalone'));
		assert.strictEqual(result.instanceId, 'inst-b');
		assert.strictEqual(result.lifecycle, 'external');
	});

	test('prompts over every live endpoint when at least one editor exists, and does not touch it', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const standalone = makeEndpoint({ type: 'standalone', pid: 400, instanceId: 'inst-c' });
		service.execResponses = discoveryResponses([editor, standalone]);

		let seenCandidates: ISSHEndpointSelectionRequest | undefined;
		disposables.add(service.onDidRequestEndpointSelection(r => { seenCandidates = r; }));

		const result = await service.withEndpointSelectionResponse(
			{ kind: 'candidate', type: 'editor', pid: 300, instanceId: 'editor-1' },
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
		);

		assert.strictEqual(seenCandidates!.candidates.length, 2);
		assert.strictEqual(result.serverType, 'editor');
		assert.strictEqual(result.instanceId, 'editor-1');
		// Editor selection is primary+external — never killed/replaced.
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(result.primary, true);
		assert.strictEqual(service.startCalled, 0);
	});

	test('choosing "Start New Dedicated Agent Host" from the picker spawns, leaving other live endpoints untouched', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const spawned = makeEndpoint({ type: 'standalone', pid: 999, instanceId: 'spawned-2' });
		service.execResponses = [
			...discoveryResponses([editor]),
			{ stdout: '', code: 0 },                                   // spawn command
			{ stdout: agentEndpointsStdout([editor, spawned]), code: 0 }, // wait-poll finds the new standalone
		];

		const result = await service.withEndpointSelectionResponse(
			{ kind: 'spawn' },
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
		);

		assert.strictEqual(result.instanceId, 'spawned-2');
		assert.strictEqual(result.lifecycle, 'managed');

		// Requirement refinement: the picker's "Start New Dedicated" choice must
		// use --new-instance so the existing editor/standalone entries are never
		// silently reused/touched, and a genuinely new entry is always created.
		const execCalls = service.mockClients[0].execCalls;
		assert.ok(execCalls.some(c => c.includes('--new-instance')), `spawn must request a genuinely new instance; saw: ${JSON.stringify(execCalls)}`);
	});

	test('cancelling the endpoint-selection picker rejects connect with cancellation and does not spawn', async () => {
		service.execResponses = discoveryResponses([
			makeEndpoint({ type: 'standalone', pid: 100, instanceId: 'inst-a' }),
			makeEndpoint({ type: 'standalone', pid: 200, instanceId: 'inst-b' }),
		]);

		const requestIds: string[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => requestIds.push(r.requestId)));

		// Wait for the picker request to actually fire (after registry discovery
		// completes) rather than guessing a fixed number of microtask ticks.
		const requestPromise = Event.toPromise(service.onDidRequestEndpointSelection);
		const connectPromise = service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const request = await requestPromise;
		assert.strictEqual(requestIds.length, 1);
		await service.respondEndpointSelection(request.requestId, undefined);

		await assert.rejects(connectPromise, error => isCancellationError(error));
		assert.strictEqual(service.startCalled, 0);
		assert.strictEqual(service.relayCalled, 0);
	});

	// --- Silent/background reconnect policy: userInitiated: false (review-finding fix) ---
	//
	// A cold-start reconnect (no prior in-memory connection for the key —
	// e.g. the very first auto-reconnect attempt after startup) must never
	// open the endpoint-selection picker, and must never silently attach to
	// an `editor`-owned endpoint even if that is the only live endpoint.
	// Regardless of how many editors/standalones are live, it deterministically
	// reuses a live standalone (newest-published first) when one exists,
	// or spawns a new dedicated one (with `--new-instance`) otherwise.

	test('silent reconnect (userInitiated: false) with only an editor entry never prompts and spawns a new dedicated standalone rather than reusing the editor', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const spawned = makeEndpoint({ type: 'standalone', pid: 999, instanceId: 'spawned-3' });
		service.execResponses = [
			...discoveryResponses([editor]),
			{ stdout: '', code: 0 },                                      // spawn command (fire-and-forget)
			{ stdout: agentEndpointsStdout([editor, spawned]), code: 0 }, // wait-poll finds the new standalone
		];

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: false }));

		assert.deepStrictEqual(events, [], 'silent reconnect must never fire an endpoint-selection request');
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'spawned-3');
		assert.strictEqual(result.lifecycle, 'managed');
		const execCalls = service.mockClients[0].execCalls;
		assert.ok(execCalls.some(c => c.includes('--new-instance')), `spawn must request a genuinely new instance; saw: ${JSON.stringify(execCalls)}`);
	});

	test('silent reconnect (userInitiated: false) reuses the single live standalone deterministically without a picker', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: false }));

		assert.deepStrictEqual(events, []);
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-1');
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
	});

	test('silent reconnect (userInitiated: false) with multiple live standalones and an editor reuses the first standalone in newest-first registry order without a picker', async () => {
		// Mixes an editor entry in on purpose: even with editors live, the
		// silent path must still skip the picker and prefer a standalone.
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const s1 = makeEndpoint({ type: 'standalone', pid: 100, instanceId: 'inst-b' });
		const s2 = makeEndpoint({ type: 'standalone', pid: 200, instanceId: 'inst-a' });
		service.execResponses = discoveryResponses([editor, s1, s2]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: false }));

		assert.deepStrictEqual(events, [], 'silent reconnect must never fire an endpoint-selection request, even with multiple candidates');
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-b', 'must pick the first standalone in registry order');
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
	});

	test('cold-start reconnect() via userInitiated=false param never prompts and reuses a live standalone (proves the reconnect() API, not just connect())', async () => {
		// Exercises reconnect() directly with no prior connect() call for this
		// key — the true "cold start" shape of the background auto-reconnect
		// call site in remoteAgentHost.contribution.ts, which has no existing
		// in-memory connection to fast-path off of.
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const standalone = makeEndpoint({ type: 'standalone', pid: 400, instanceId: 'inst-c' });
		service.execResponses = discoveryResponses([editor, standalone]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.reconnect('myhost', 'test-host', undefined, undefined, /* userInitiated */ false);

		assert.deepStrictEqual(events, [], 'cold-start silent reconnect() must never fire an endpoint-selection request');
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-c');
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
	});

	test('cold-start reconnect() via userInitiated=true param still prompts when an editor entry exists', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		service.execResponses = discoveryResponses([editor]);

		let seenCandidates: ISSHEndpointSelectionRequest | undefined;
		disposables.add(service.onDidRequestEndpointSelection(r => { seenCandidates = r; }));

		const result = await service.withEndpointSelectionResponse(
			{ kind: 'candidate', type: 'editor', pid: 300, instanceId: 'editor-1' },
			() => service.reconnect('myhost', 'test-host', undefined, undefined, /* userInitiated */ true),
		);

		assert.ok(seenCandidates, 'user-initiated reconnect() must still show the picker when an editor entry exists');
		assert.strictEqual(result.serverType, 'editor');
	});

	test('user-initiated reconnect (userInitiated: true) still prompts when an editor entry exists, contrasting with the silent path', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		service.execResponses = discoveryResponses([editor]);

		let seenCandidates: ISSHEndpointSelectionRequest | undefined;
		disposables.add(service.onDidRequestEndpointSelection(r => { seenCandidates = r; }));

		const result = await service.withEndpointSelectionResponse(
			{ kind: 'candidate', type: 'editor', pid: 300, instanceId: 'editor-1' },
			() => service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: true })),
		);

		assert.ok(seenCandidates, 'user-initiated connects must still show the picker when an editor entry exists');
		assert.strictEqual(result.serverType, 'editor');
		assert.strictEqual(result.instanceId, 'editor-1');
	});

	// --- Stored preference hint (`config.preferredAgentLocation`): a
	// renderer-derived `IRemoteAgentHostLocationPreferenceService` choice
	// threaded through `ISSHAgentHostConfig` so the main process can honor
	// it directly, without ever emitting an endpoint-selection request —
	// for both user-initiated and silent/background connects.

	test('stored "editor" preference selects the first live editor in registry order without a request, even for a silent reconnect', async () => {
		const editorA = makeEndpoint({ type: 'editor', pid: 100, instanceId: 'editor-b', endpoint: { type: 'socket', path: '/tmp/a.sock' } });
		const editorB = makeEndpoint({ type: 'editor', pid: 200, instanceId: 'editor-a', endpoint: { type: 'socket', path: '/tmp/b.sock' } });
		const standalone = makeEndpoint({ type: 'standalone', pid: 300, instanceId: 'inst-c' });
		service.execResponses = discoveryResponses([editorA, editorB, standalone]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: false, preferredAgentLocation: 'editor' }));

		assert.deepStrictEqual(events, [], 'a stored preference must never fire an endpoint-selection request');
		assert.strictEqual(result.serverType, 'editor');
		assert.strictEqual(result.instanceId, 'editor-b', 'must pick the first editor in registry order');
		assert.strictEqual(result.lifecycle, 'external');
	});

	test('stored "editor" preference with no live editor falls back to dedicated selection without a request', async () => {
		const s1 = makeEndpoint({ type: 'standalone', pid: 100, instanceId: 'inst-b' });
		const s2 = makeEndpoint({ type: 'standalone', pid: 200, instanceId: 'inst-a' });
		service.execResponses = discoveryResponses([s1, s2]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: true, preferredAgentLocation: 'editor' }));

		assert.deepStrictEqual(events, [], 'unavailable-editor fallback must never fire an endpoint-selection request');
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-b', 'must pick the first standalone in registry order');
		assert.strictEqual(result.lifecycle, 'external');
	});

	test('stored "editor" preference with nothing live spawns a new dedicated agent host without a request', async () => {
		const spawned = makeEndpoint({ type: 'standalone', pid: 999, instanceId: 'spawned-4' });
		service.execResponses = [
			...discoveryResponses([]),
			{ stdout: '', code: 0 },                                  // spawn command
			{ stdout: agentEndpointsStdout([spawned]), code: 0 },     // wait-poll finds the new standalone
		];

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: false, preferredAgentLocation: 'editor' }));

		assert.deepStrictEqual(events, []);
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'spawned-4');
		assert.strictEqual(result.lifecycle, 'managed');
	});

	test('stored "dedicated" preference selects dedicated even when an editor is live, without a request', async () => {
		const editor = makeEndpoint({ type: 'editor', pid: 300, instanceId: 'editor-1', endpoint: { type: 'socket', path: '/tmp/agent.sock' } });
		const standalone = makeEndpoint({ type: 'standalone', pid: 400, instanceId: 'inst-c' });
		service.execResponses = discoveryResponses([editor, standalone]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: true, preferredAgentLocation: 'dedicated' }));

		assert.deepStrictEqual(events, [], 'stored "dedicated" preference must never fire an endpoint-selection request, even user-initiated');
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'inst-c');
		assert.strictEqual(result.lifecycle, 'external');
		assert.strictEqual(service.startCalled, 0);
	});

	test('stored "dedicated" preference with nothing live spawns a new dedicated agent host without a request', async () => {
		const spawned = makeEndpoint({ type: 'standalone', pid: 999, instanceId: 'spawned-5' });
		service.execResponses = [
			...discoveryResponses([]),
			{ stdout: '', code: 0 },
			{ stdout: agentEndpointsStdout([spawned]), code: 0 },
		];

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost', userInitiated: true, preferredAgentLocation: 'dedicated' }));

		assert.deepStrictEqual(events, []);
		assert.strictEqual(result.serverType, 'standalone');
		assert.strictEqual(result.instanceId, 'spawned-5');
		assert.strictEqual(result.lifecycle, 'managed');
	});

	test('cold-start reconnect() threads preferredAgentLocation through to selectEndpoint and never prompts when a preference is stored', async () => {
		const editorA = makeEndpoint({ type: 'editor', pid: 100, instanceId: 'editor-b', endpoint: { type: 'socket', path: '/tmp/a.sock' } });
		const editorB = makeEndpoint({ type: 'editor', pid: 200, instanceId: 'editor-a', endpoint: { type: 'socket', path: '/tmp/b.sock' } });
		service.execResponses = discoveryResponses([editorA, editorB]);

		const events: ISSHEndpointSelectionRequest[] = [];
		disposables.add(service.onDidRequestEndpointSelection(r => events.push(r)));

		// userInitiated: true would normally still prompt when an editor is
		// live (see the contrasting test above) — a stored preference must
		// pre-empt that entirely.
		const result = await service.reconnect('myhost', 'test-host', undefined, undefined, /* userInitiated */ true, /* preferredAgentLocation */ 'editor');

		assert.deepStrictEqual(events, []);
		assert.strictEqual(result.serverType, 'editor');
		assert.strictEqual(result.instanceId, 'editor-b');
	});

	// --- Failure/race handling (requirement 7) ---

	test('relay failure to a selected endpoint rereads the registry once and throws, never silently promotes or spawns', async () => {
		service.execResponses = [
			...discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]),
			{ stdout: agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]), code: 0 }, // diagnostic reread
		];
		service.relayResult = new Error('connection refused');

		await assert.rejects(
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
			/Failed to connect to the selected remote agent host/,
		);
		assert.strictEqual(service.startCalled, 0);
		assert.strictEqual(service.relayCalled, 1);
		// Exactly one reread `agent endpoints` call — no additional spawn/selection.
		const agentEndpointsCalls = service.mockClients[0].execCalls.filter(c => c.includes('agent endpoints'));
		assert.strictEqual(agentEndpointsCalls.length, 2);
	});

	test('does not retry when relay fails on a freshly spawned agent', async () => {
		const newEntry = makeEndpoint({ type: 'standalone', pid: 555, instanceId: 'spawned-1' });
		service.execResponses = [
			...discoveryResponses([]),
			{ stdout: '', code: 0 },
			{ stdout: agentEndpointsStdout([newEntry]), code: 0 },
			{ stdout: agentEndpointsStdout([newEntry]), code: 0 }, // diagnostic reread after relay failure
		];
		service.relayResult = new Error('connection refused');

		await assert.rejects(
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
			/connection refused/,
		);
		assert.strictEqual(service.startCalled, 0); // spawn happens via exec, not _startRemoteAgentHost
		assert.strictEqual(service.relayCalled, 1);
	});

	test('cleans up SSH client on error', async () => {
		service.execResponses = discoveryResponses([]);
		service.execResponses.push({ stdout: '', code: 0 }); // spawn command
		service.execResponses.push({ stdout: agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1, instanceId: 'i1' })]), code: 0 });
		service.execResponses.push({ stdout: agentEndpointsStdout([]), code: 0 }); // diagnostic reread

		service.relayResult = new Error('boom');

		await assert.rejects(() => service.connect(makeConfig({ sshConfigHost: 'myhost' })));

		// SSH client should have been ended in the catch block
		assert.strictEqual(service.mockClients[0].ended, true);
	});

	// --- Config sanitization / connection bookkeeping (override path; no discovery) ---

	test('sanitizes config in result (strips password and privateKeyPath)', async () => {
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
			authMethod: SSHAuthMethod.Password,
			password: 'secret123',
			privateKeyPath: '/home/user/.ssh/id_rsa',
		}));

		assert.strictEqual((result.config as Record<string, unknown>)['password'], undefined);
		assert.strictEqual((result.config as Record<string, unknown>)['privateKeyPath'], undefined);
		assert.strictEqual(result.config.host, '10.0.0.1');
	});

	test('disconnect removes connection and allows reconnect', async () => {
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));

		// Disconnect
		await service.disconnect(result.address);

		// Next connect should create a new connection
		service.startCalled = 0;

		const result2 = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));
		assert.strictEqual(service.startCalled, 1);
		assert.notStrictEqual(result2.connectionId, result.connectionId);
	});

	test('fires onDidChangeConnections on connect and disconnect', async () => {
		const events: string[] = [];
		disposables.add(service.onDidChangeConnections(() => events.push('changed')));
		disposables.add(service.onDidCloseConnection(id => events.push(`closed:${id}`)));

		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));
		assert.deepStrictEqual(events, ['changed', 'changed']);

		await service.disconnect(result.address);
		// disconnect fires close before change
		assert.deepStrictEqual(events, [
			'changed',
			'changed',
			`closed:${result.connectionId}`,
			'changed',
		]);
	});

	// --- Relay message routing ---

	test('relay messages fire onDidRelayMessage with correct connectionId', async () => {
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));

		const messages: Array<{ connectionId: string; data: string }> = [];
		disposables.add(service.onDidRelayMessage(msg => messages.push(msg)));

		service.simulateRelayMessage('{"jsonrpc":"2.0","id":1}');
		service.simulateRelayMessage('{"jsonrpc":"2.0","id":2}');

		assert.deepStrictEqual(messages, [
			{ connectionId: result.connectionId, data: '{"jsonrpc":"2.0","id":1}' },
			{ connectionId: result.connectionId, data: '{"jsonrpc":"2.0","id":2}' },
		]);
	});

	test('relay close fires onDidRelayClose with correct connectionId', async () => {
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));

		const closes: string[] = [];
		disposables.add(service.onDidRelayClose(id => closes.push(id)));

		service.simulateCurrentRelayClose();

		assert.deepStrictEqual(closes, [result.connectionId]);
	});

	test('relay activity fires onDidRelayActivity for the initial and replacement relays', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);
		const result = await service.connect(makeConfig({ sshConfigHost: 'myalias' }));

		const activity: string[] = [];
		disposables.add(service.onDidRelayActivity(id => activity.push(id)));

		service.simulateRelayActivity();
		const replacement = await service.reconnect('myalias', 'test-agent', undefined, undefined, undefined, undefined, result.connectionId);
		service.simulateRelayActivity();

		assert.deepStrictEqual(activity, [result.connectionId, replacement.connectionId]);
	});

	test('relaySend delivers data to the correct connection', async () => {
		const sentData: string[] = [];
		service.relayResult = {
			send: (data: string) => sentData.push(data),
			close: () => { },
		};

		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));

		await service.relaySend(result.connectionId, 'hello');
		await service.relaySend(result.connectionId, 'world');

		assert.deepStrictEqual(sentData, ['hello', 'world']);
	});

	test('relaySend to unknown connectionId is a no-op', async () => {
		await service.connect(makeConfig({ remoteAgentHostCommand: '/agent' }));

		// Should not throw
		await service.relaySend('nonexistent', 'data');
	});

	// --- Multiple independent connections ---

	test('connects to two different hosts independently', async () => {
		const r1 = await service.connect(makeConfig({
			host: '10.0.0.1', remoteAgentHostCommand: '/agent',
		}));

		const r2 = await service.connect(makeConfig({
			host: '10.0.0.2', remoteAgentHostCommand: '/agent',
		}));

		assert.notStrictEqual(r1.connectionId, r2.connectionId);
		assert.strictEqual(service.startCalled, 2);
		assert.strictEqual(service.relayCalled, 2);
	});

	test('disconnect one host does not affect the other', async () => {
		const r1 = await service.connect(makeConfig({
			host: '10.0.0.1', remoteAgentHostCommand: '/agent',
		}));

		const r2 = await service.connect(makeConfig({
			host: '10.0.0.2', remoteAgentHostCommand: '/agent',
		}));

		await service.disconnect(r1.address);

		// r2 should still be live — it gets another relay lease over its shared session.
		const r2Again = await service.connect(makeConfig({
			host: '10.0.0.2', remoteAgentHostCommand: '/agent',
		}));
		assert.notStrictEqual(r2Again.connectionId, r2.connectionId);
		// No new SSH session was needed, but a separate relay lease was created.
		assert.strictEqual(service.startCalled, 2);
		assert.strictEqual(service.relayCalled, 3);
	});

	// --- Relay messages route to correct connection when multiple exist ---

	test('relay messages from two connections are distinguished by connectionId', async () => {
		const r1 = await service.connect(makeConfig({
			host: '10.0.0.1', remoteAgentHostCommand: '/agent',
		}));

		const r2 = await service.connect(makeConfig({
			host: '10.0.0.2', remoteAgentHostCommand: '/agent',
		}));

		const messages: Array<{ connectionId: string; data: string }> = [];
		disposables.add(service.onDidRelayMessage(msg => messages.push(msg)));

		// Message on first connection's relay (index 0)
		service.simulateRelayMessage('msg-from-host1', 0);
		// Message on second connection's relay (index 1)
		service.simulateRelayMessage('msg-from-host2', 1);

		assert.deepStrictEqual(messages, [
			{ connectionId: r1.connectionId, data: 'msg-from-host1' },
			{ connectionId: r2.connectionId, data: 'msg-from-host2' },
		]);
	});

	// --- Reconnect creates fresh SSH connection after disconnect ---

	test('reconnect after disconnect establishes a new SSH connection', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);
		const r1 = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		assert.strictEqual(service.mockClients.length, 1);

		await service.disconnect(r1.address);

		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const r2 = await service.reconnect('myhost', 'test-host');
		// Should have created a fresh SSH client (not reused the old one)
		assert.strictEqual(service.mockClients.length, 2);
		assert.notStrictEqual(r2.connectionId, r1.connectionId);
	});

	// --- Progress events ---

	test('fires progress events during connect', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const progress: ISSHConnectProgress[] = [];
		disposables.add(service.onDidReportConnectProgress(p => progress.push(p)));

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		// Expect at least: SSH connecting, platform detection, CLI check, agent discovery, relay
		assert.ok(progress.length >= 3, `expected at least 3 progress events, got ${progress.length}`);
		assert.ok(progress.every(p => p.connectionKey === 'ssh:myhost'));
		assert.ok(progress.every(p => p.message.length > 0), 'all progress messages should be non-empty');
	});

	test('cancelling keyboard-interactive prompt rejects connect with cancellation', async () => {
		const kbiService = disposables.add(new KeyboardInteractiveConnectTestService(
			new NullLogService(),
			{
				_serviceBrand: undefined,
				quality,
				dataFolderName,
			} as IProductService,
			NullTelemetryService,
		));
		const request = new DeferredPromise<ISSHKeyboardInteractiveRequest>();
		disposables.add(kbiService.onDidRequestKeyboardInteractive(kbiRequest => request.complete(kbiRequest)));

		const connectPromise = kbiService.connectSSHForTest(makeConfig({ sshConfigHost: 'test-host' }));
		const kbiRequest = await request.p;
		await kbiService.respondKeyboardInteractive(kbiRequest.requestId, undefined);

		await assert.rejects(connectPromise, error => isCancellationError(error));
		assert.deepStrictEqual({
			ended: kbiService.client.ended,
			finishResponses: kbiService.client.finishResponses,
		}, {
			ended: true,
			finishResponses: [],
		});
	});

	test('prompts for a password when the server offers password but not keyboard-interactive', async () => {
		const passwordService = disposables.add(new KeyboardInteractiveConnectTestService(new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
		passwordService.client.methodsAfterNone = ['publickey', 'password'];
		const request = new DeferredPromise<ISSHKeyboardInteractiveRequest>();
		disposables.add(passwordService.onDidRequestKeyboardInteractive(passwordRequest => request.complete(passwordRequest)));

		const connectPromise = passwordService.connectSSHForTest(makeConfig({ sshConfigHost: 'test-host' }));
		const passwordRequest = await request.p;
		await passwordService.respondKeyboardInteractive(passwordRequest.requestId, ['secret']);
		await connectPromise;

		assert.deepStrictEqual({
			displayHost: passwordRequest.displayHost,
			prompts: passwordRequest.prompts,
			authMethods: passwordService.client.authMethods,
			passwords: passwordService.client.passwords,
		}, {
			displayHost: 'test-host',
			prompts: [{ prompt: 'Enter the password for testuser@10.0.0.1.', echo: false }],
			authMethods: ['none', 'password'],
			passwords: ['secret'],
		});
	});

	test('forwards the Windows OpenSSH agent and continues authentication after an agent error', async () => {
		const logService = new RecordingLogService();
		const agentService = disposables.add(new KeyboardInteractiveConnectTestService(logService, { quality, dataFolderName } as IProductService, NullTelemetryService));
		agentService.agentHost = { platform: 'win32', environment: {}, exists: async path => path === windowsOpenSshAgentPipe };
		agentService.agentAttempts = [{ type: 'agent', username: 'testuser', agent: windowsOpenSshAgentPipe }];
		agentService.client.methodsAfterNone = ['publickey', 'password'];
		const request = new DeferredPromise<ISSHKeyboardInteractiveRequest>();
		disposables.add(agentService.onDidRequestKeyboardInteractive(passwordRequest => request.complete(passwordRequest)));

		const connectPromise = agentService.connectSSHForTest(makeConfig({ sshConfigHost: 'test-host', agentForward: true }));
		const passwordRequest = await request.p;
		await agentService.respondKeyboardInteractive(passwordRequest.requestId, ['secret']);
		await connectPromise;

		assert.deepStrictEqual({
			agent: agentService.client.connectConfig?.agent,
			agentForward: agentService.client.connectConfig?.agentForward,
			authMethods: agentService.client.authMethods,
			warnings: logService.warnings,
			errors: logService.errors,
		}, {
			agent: windowsOpenSshAgentPipe,
			agentForward: true,
			authMethods: ['none', 'agent', 'password'],
			warnings: ['[SSHRemoteAgentHost] SSH agent error: Failed to connect to agent'],
			errors: [],
		});
	});

	test('manual hosts resolve SSH configuration and release a failed proxy while authentication is pending', async () => {
		const proxyService = disposables.add(new KeyboardInteractiveConnectTestService(new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
		proxyService.proxyCommand = 'exit 42';
		await assert.rejects(proxyService.connectSSHForTest(makeConfig({ host: 'sandbox.sbx' })), /SSH ProxyCommand exited/);
		assert.deepStrictEqual({
			resolvedHosts: proxyService.resolvedHosts,
			host: proxyService.client.connectConfig?.host,
			hasProxy: !!proxyService.client.connectConfig?.sock,
			authMethods: proxyService.client.authMethods,
			ended: proxyService.client.ended,
			proxyCount: proxyService.proxyCount,
		}, {
			resolvedHosts: ['sandbox.sbx'],
			host: '10.0.0.1',
			hasProxy: true,
			authMethods: ['none', 'keyboard-interactive'],
			ended: true,
			proxyCount: 0,
		});
	});

	(isWindows ? test.skip : test)('reports why a ProxyCommand dropped the connection when the SSH client notices first', async () => {
		const proxyService = disposables.add(new KeyboardInteractiveConnectTestService(new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
		proxyService.proxyCommand = 'printf "proxy failed" >&2; exec >&-; sleep 0.1; exit 42';
		proxyService.client.loseConnectionWhenProxyCloses = true;
		const error = await proxyService.connectSSHForTest(makeConfig({ host: 'sandbox.sbx' })).then(() => undefined, (error: Error) => error);
		assert.deepStrictEqual({
			message: error?.message,
			ended: proxyService.client.ended,
			proxyCount: proxyService.proxyCount,
		}, {
			message: 'Connection lost before handshake (SSH ProxyCommand exited (42): proxy failed)',
			ended: false,
			proxyCount: 0,
		});
	});

	test('manual hosts connect with their own settings when SSH configuration cannot be resolved', async () => {
		const unresolvedService = disposables.add(new KeyboardInteractiveConnectTestService(new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
		unresolvedService.proxyCommand = 'exit 42';
		unresolvedService.resolveFailure = new Error('ssh -G failed for sandbox.sbx: spawn ssh ENOENT');
		const request = new DeferredPromise<ISSHKeyboardInteractiveRequest>();
		disposables.add(unresolvedService.onDidRequestKeyboardInteractive(kbiRequest => request.complete(kbiRequest)));

		const connectPromise = unresolvedService.connectSSHForTest(makeConfig({ host: 'sandbox.sbx', port: 2222 }));
		const kbiRequest = await request.p;
		await unresolvedService.respondKeyboardInteractive(kbiRequest.requestId, undefined);

		await assert.rejects(connectPromise, error => isCancellationError(error));
		assert.deepStrictEqual({
			host: unresolvedService.client.connectConfig?.host,
			port: unresolvedService.client.connectConfig?.port,
			hasProxy: !!unresolvedService.client.connectConfig?.sock,
			proxyCount: unresolvedService.proxyCount,
		}, {
			host: 'sandbox.sbx',
			port: 2222,
			hasProxy: false,
			proxyCount: 0,
		});
	});

	test('responding to keyboard-interactive prompt does not cancel connection attempt', async () => {
		let finished: readonly string[] | undefined;
		let cancelled = false;

		const requestId = service.startKeyboardInteractiveForTest([
			{ prompt: 'Password: ', echo: false },
		], responses => { finished = responses; }, () => { cancelled = true; });

		await service.respondKeyboardInteractive(requestId, ['secret']);

		assert.deepStrictEqual({ finished, cancelled }, {
			finished: ['secret'],
			cancelled: false,
		});
	});

	// --- SSH client close triggers connection disposal ---

	test('SSH client close event disposes the connection', async () => {
		const result = await service.connect(makeConfig({
			remoteAgentHostCommand: '/agent',
		}));

		const closeEvents: string[] = [];
		disposables.add(service.onDidCloseConnection(id => closeEvents.push(id)));

		// Simulate the SSH client closing (e.g. network drop)
		service.mockClients[0].fireClose();

		assert.deepStrictEqual(closeEvents, [result.connectionId]);
	});

	// --- CLI install flow ---

	test('refreshes an installed CLI instead of downloading it directly', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		const execCalls = service.mockClients[0].execCalls;
		assert.deepStrictEqual({
			refreshAttempted: execCalls.some(c => c.includes('code-insiders update')),
			downloadAttempted: execCalls.some(c => c.includes('curl') || c.includes('tar')),
		}, {
			refreshAttempted: true,
			downloadAttempted: false,
		});
	});

	test('downloads CLI when version check fails', async () => {
		service.execResponses = [
			{ stdout: 'Linux\n', code: 0 },       // uname -s
			{ stdout: 'x86_64\n', code: 0 },      // uname -m
			{ stdout: '', code: 127 },             // CLI --version fails (not found)
			{ stdout: '', code: 0 },               // curl | tar install
			{ stdout: agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]), code: 0 }, // agent endpoints
			{ stdout: '', code: 0 },                // kill -0 (alive)
		];

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		const execCalls = service.mockClients[0].execCalls;
		assert.ok(execCalls.some(c => c.includes('curl')),
			'should download CLI when not installed');
	});

	test('uses the selected host proxy to download a missing CLI', async () => {
		const proxy = 'http://user:p%40ss@proxy.example.test:3128';
		await configuration.setUserConfiguration('chat.sshRemoteAgentHostProxies', {
			'ssh:myhost': { httpsProxy: proxy },
			'ssh:other': { httpsProxy: 'http://other.example.test:3128' },
		});
		service.execResponses = [
			{ stdout: 'Linux\n', code: 0 },
			{ stdout: 'x86_64\n', code: 0 },
			{ stdout: '', code: 127 },
			{ stdout: '', code: 0 },
			{ stdout: agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]), code: 0 },
			{ stdout: '', code: 0 },
		];

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		const { execCalls, execInputs } = service.mockClients[0];
		const installScript = execInputs.find(input => input.includes('curl -fsSL'));
		assert.ok(installScript?.startsWith('export '));
		assert.ok(installScript.includes(proxy));
		assert.ok(!installScript.includes('other.example.test'));
		assert.ok(execCalls.every(command => !command.includes(proxy) && !command.includes('curl -fsSL')));
	});

	test('warns and reuses the installed CLI when refresh fails', async () => {
		const logService = new RecordingLogService();
		const productService: Pick<IProductService, '_serviceBrand' | 'quality' | 'dataFolderName'> = {
			_serviceBrand: undefined,
			quality,
			dataFolderName,
		};
		const loggingService = disposables.add(new TestableSSHRemoteAgentHostMainService(
			logService,
			productService as IProductService,
			NullTelemetryService,
		));
		loggingService.execResponses = [
			{ stdout: 'Linux\n', code: 0 },
			{ stdout: 'x86_64\n', code: 0 },
			{ stdout: '1.0.0\nupdate failed\n__vscode_cli_update_exit_code__:1\n', code: 0 },
			{ stdout: agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]), code: 0 },
			{ stdout: '', code: 0 },
		];

		await loggingService.connect(makeConfig({ sshConfigHost: 'myhost' }));

		assert.deepStrictEqual(logService.warnings, [
			'[SSHRemoteAgentHost] Desktop has no product commit; falling back to non-pinned CLI install at ~/.vscode-server-oss/code-insiders.',
			'[SSHRemoteAgentHost] Could not refresh the dev-build remote CLI at ~/.vscode-server-oss/code-insiders; reusing the existing executable: update exited 1',
		]);
	});

	test('logs connection failures in the shared service', async () => {
		const logService = new RecordingLogService();
		const productService: Pick<IProductService, '_serviceBrand' | 'quality' | 'dataFolderName'> = {
			_serviceBrand: undefined,
			quality,
			dataFolderName,
		};
		const loggingService = disposables.add(new TestableSSHRemoteAgentHostMainService(
			logService,
			productService as IProductService,
			NullTelemetryService,
		));
		loggingService.execResponses = [
			{ stdout: 'Linux\n', code: 0 },
			{ stdout: 'x86_64\n', code: 0 },
			{ stdout: '1.0.0\n', code: 0 },
			{ stdout: 'not json', code: 0 },
		];

		await assert.rejects(loggingService.connect(makeConfig({ sshConfigHost: 'myhost' })));

		assert.deepStrictEqual(logService.errors, [
			`[SSHRemoteAgentHost] Failed to connect to myhost 'agent endpoints' produced unparsable output (8 characters)`,
		]);
	});

	// --- Commit-pinned install flow (release builds with productService.commit) ---

	suite('commit-pinned install', () => {
		const commit = 'abcdef0123456789abcdef0123456789abcdef01';
		const cliBin = `~/.vscode-insiders/code-insiders-${commit}`;
		let pinnedService: TestableSSHRemoteAgentHostMainService;

		setup(() => {
			const logService = new NullLogService();
			const productService: Pick<IProductService, '_serviceBrand' | 'quality' | 'dataFolderName' | 'serverDataFolderName' | 'commit'> = {
				_serviceBrand: undefined,
				quality,
				dataFolderName,
				serverDataFolderName: '.vscode-insiders',
				commit,
			};
			pinnedService = new TestableSSHRemoteAgentHostMainService(
				logService,
				productService as IProductService,
				NullTelemetryService,
			);
			disposables.add(pinnedService);
		});

		const oneStandaloneEndpoints = () => agentEndpointsStdout([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		test('always invokes cleanup of old commit-keyed CLIs', async () => {
			pinnedService.execResponses = [
				{ stdout: 'Linux\n', code: 0 },
				{ stdout: 'x86_64\n', code: 0 },
				{ stdout: '', code: 0 },               // test -x cliBin → present
				{ stdout: '', code: 0 },               // touch cliBin (refresh mtime on reuse)
				{ stdout: '', code: 0 },               // cleanup (runs after reuse decision)
				{ stdout: oneStandaloneEndpoints(), code: 0 }, // agent endpoints
				{ stdout: '', code: 0 },               // kill -0 (alive)
			];
			await pinnedService.connect(makeConfig({ sshConfigHost: 'myhost' }));

			const execCalls = pinnedService.mockClients[0].execCalls;
			// Retention snippet: `ls -1t ... | awk 'NR>5' | xargs rm`
			assert.ok(execCalls.some(c => /ls -1t .*code-insiders-/.test(c) && /awk\s+'NR>5'/.test(c)),
				`cleanup command should have run; saw: ${JSON.stringify(execCalls)}`);
		});

		test('reuses existing commit-keyed CLI without re-downloading', async () => {
			pinnedService.execResponses = [
				{ stdout: 'Linux\n', code: 0 },
				{ stdout: 'x86_64\n', code: 0 },
				{ stdout: '', code: 0 },               // test -x cliBin → 0 (present)
				{ stdout: '', code: 0 },               // touch cliBin
				{ stdout: '', code: 0 },               // cleanup
				{ stdout: oneStandaloneEndpoints(), code: 0 }, // agent endpoints
				{ stdout: '', code: 0 },               // kill -0 (alive)
			];

			await pinnedService.connect(makeConfig({ sshConfigHost: 'myhost' }));

			const execCalls = pinnedService.mockClients[0].execCalls;
			assert.ok(execCalls.some(c => c.includes(`test -x ${cliBin}`)),
				`should test for commit-keyed CLI; saw: ${JSON.stringify(execCalls)}`);
			assert.ok(!execCalls.some(c => c.includes('curl')),
				`should not download when commit-keyed CLI present; saw: ${JSON.stringify(execCalls)}`);
		});

		test('downloads from commit-pinned URL when CLI is missing', async () => {
			pinnedService.execResponses = [
				{ stdout: 'Linux\n', code: 0 },
				{ stdout: 'x86_64\n', code: 0 },
				{ stdout: '', code: 1 },               // test -x → missing
				{ stdout: '', code: 0 },               // mkdir temporary directory
				{ stdout: '', code: 0 },               // curl or wget download
				{ stdout: '', code: 0 },               // tar+mv+chmod
				{ stdout: '', code: 0 },               // rm temporary directory
				{ stdout: '1.0.0\n', code: 0 },       // <cliBin> --version validation
				{ stdout: '', code: 0 },               // cleanup (after successful install)
				{ stdout: oneStandaloneEndpoints(), code: 0 }, // agent endpoints
				{ stdout: '', code: 0 },               // kill -0 (alive)
			];

			await pinnedService.connect(makeConfig({ sshConfigHost: 'myhost' }));

			const execCalls = pinnedService.mockClients[0].execCalls;
			const downloadCall = execCalls.find(c => c.includes('curl'));
			assert.ok(downloadCall, `should have run curl download; saw: ${JSON.stringify(execCalls)}`);
			assert.ok(downloadCall!.includes(`commit:${commit}`),
				`download URL should be commit-pinned; got: ${downloadCall}`);
			assert.ok(execCalls.some(c => c.includes('tar xzf') && c.includes(`mv `) && c.includes(cliBin)),
				`install should mv into commit-keyed path; saw: ${JSON.stringify(execCalls)}`);
		});

		test('falls back to any usable CLI when commit-pinned download fails', async () => {
			const fallbackBin = `~/.vscode-insiders/code-insiders-0000000000000000000000000000000000000000`;
			pinnedService.execResponses = [
				{ stdout: 'Linux\n', code: 0 },
				{ stdout: 'x86_64\n', code: 0 },
				{ stdout: '', code: 1 },               // test -x → missing
				{ stdout: '', code: 0 },               // mkdir temporary directory
				{ stdout: '', code: 7 },               // download fails (curl exit 7)
				{ stdout: '', code: 0 },               // rm temporary directory
				{ stdout: `${fallbackBin}\n`, code: 0 }, // fallback finder lists old commit-keyed
				{ stdout: '1.0.0\n', code: 0 },       // fallback --version succeeds
				{ stdout: oneStandaloneEndpoints(), code: 0 }, // agent endpoints
				{ stdout: '', code: 0 },               // kill -0 (alive)
			];

			await pinnedService.connect(makeConfig({ sshConfigHost: 'myhost' }));

			const execCalls = pinnedService.mockClients[0].execCalls;
			// Fallback finder snippet enumerates commit-keyed candidates by mtime.
			assert.ok(execCalls.some(c => /ls -1t .*code-insiders-/.test(c) && c.includes('.vscode-cli-insider/code-insiders')),
				`should have run fallback finder; saw: ${JSON.stringify(execCalls)}`);
			// Should have --version-validated the fallback candidate.
			assert.ok(execCalls.some(c => c.includes(`${fallbackBin} --version`)),
				`should --version-validate fallback; saw: ${JSON.stringify(execCalls)}`);
		});

		test('propagates install error when no fallback CLI exists', async () => {
			pinnedService.execResponses = [
				{ stdout: 'Linux\n', code: 0 },
				{ stdout: 'x86_64\n', code: 0 },
				{ stdout: '', code: 1 },               // test -x → missing
				{ stdout: '', code: 0 },               // mkdir temporary directory
				{ stdout: '', code: 7 },               // download fails
				{ stdout: '', code: 0 },               // rm temporary directory
				{ stdout: '', code: 0 },               // fallback finder returns nothing
			];

			await assert.rejects(pinnedService.connect(makeConfig({ sshConfigHost: 'myhost' })));
		});
	});

	// --- Connection key formats ---

	test('uses host:port as connection key without sshConfigHost', async () => {
		const result = await service.connect(makeConfig({
			host: '192.168.1.1',
			port: 2222,
			remoteAgentHostCommand: '/agent',
		}));
		assert.strictEqual(result.address, 'testuser@192.168.1.1:2222');
	});

	test('defaults to port 22 in connection key', async () => {
		const result = await service.connect(makeConfig({
			host: '192.168.1.1',
			remoteAgentHostCommand: '/agent',
		}));
		assert.strictEqual(result.address, 'testuser@192.168.1.1:22');
	});

	// --- Reconnect preserves connection token from initial connect ---

	test('reconnect preserves connection token and address', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const original = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		const reconnected = await service.reconnect('myhost', 'new-name', undefined, undefined, undefined, undefined, original.connectionId);
		assert.strictEqual(reconnected.connectionToken, original.connectionToken);
		assert.strictEqual(reconnected.address, original.address);
		assert.notStrictEqual(reconnected.connectionId, original.connectionId);
	});

	// --- Relay messages from superseded relay are still routed (not gated) ---

	test('messages from superseded relay still arrive (only close is suppressed)', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const result = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));

		const messages: Array<{ connectionId: string; data: string }> = [];
		disposables.add(service.onDidRelayMessage(msg => messages.push(msg)));

		// Reconnect replaces the relay
		const replacement = await service.reconnect('myhost', 'test-host', undefined, undefined, undefined, undefined, result.connectionId);

		// Simulate a message arriving from the OLD relay (index 0)
		service.simulateRelayMessage('stale-message', 0);
		// And from the NEW relay (index 1)
		service.simulateRelayMessage('fresh-message', 1);

		// Both messages arrive — message suppression is deliberately NOT done
		assert.deepStrictEqual(messages, [
			{ connectionId: result.connectionId, data: 'stale-message' },
			{ connectionId: replacement.connectionId, data: 'fresh-message' },
		]);
	});

	// --- Reconnect failure cleans up detached SSH client ---

	test('failed lease renewal closes all leases and the next reconnect discovers a fresh SSH session', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const original = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const other = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const originalClient = service.mockClients[0];

		// Make relay creation fail on the reconnect attempt.
		service.relayHook = call => {
			if (call === 3) {
				return new Error('relay failed');
			}
			return undefined;
		};

		const closeEvents: string[] = [];
		const relayCloseEvents: string[] = [];
		disposables.add(service.onDidCloseConnection(id => closeEvents.push(id)));
		disposables.add(service.onDidRelayClose(id => relayCloseEvents.push(id)));

		await assert.rejects(
			() => service.reconnect('myhost', 'test-host', undefined, undefined, undefined, undefined, original.connectionId),
			/relay failed/,
		);

		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 5678, instanceId: 'inst-2', endpoint: { type: 'tcp', host: '127.0.0.1', port: 9090 } })]);
		const replacement = await service.reconnect('myhost', 'test-host', undefined, undefined, undefined, undefined, original.connectionId);

		assert.deepStrictEqual({
			ended: originalClient.ended,
			listeners: [originalClient.closeListenerCount, originalClient.errorListenerCount],
			closeEvents,
			relayCloseEvents,
			clientCount: service.mockClients.length,
			discoveryCalls: service.mockClients[1].execCalls.filter(command => command.includes('agent endpoints')).length,
			instanceId: replacement.instanceId,
		}, {
			ended: true,
			listeners: [0, 0],
			closeEvents: [original.connectionId, other.connectionId],
			relayCloseEvents: [original.connectionId, other.connectionId],
			clientCount: 2,
			discoveryCalls: 1,
			instanceId: 'inst-2',
		});
	});

	test('a timed-out lease renewal closes all leases even when diagnostic SSH exec never resolves', async () => {
		// Repro for: after a silent network drop, the SSH client's TCP is
		// half-open but ssh2 hasn't seen 'close' yet. Reusing it for a fresh
		// relay calls forwardOut, whose callback never fires. Without a
		// timeout the whole connect() call hangs forever, so the renderer
		// never sees a rejection and never retries — even after a window
		// reload, since the shared-process state survives.
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		const original = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const other = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const originalClient = service.mockClients[0];
		const execCallsBefore = originalClient.execCalls.length;
		originalClient.hangExec = true;

		// Use a short timeout so the test completes quickly.
		service.setRelayCreationTimeoutForTest(50);
		// Make the reconnect call's relay creation hang.
		service.hangRelayCreationOnCall = 3;

		const closeEvents: string[] = [];
		const relayCloseEvents: string[] = [];
		disposables.add(service.onDidCloseConnection(id => closeEvents.push(id)));
		disposables.add(service.onDidRelayClose(id => relayCloseEvents.push(id)));

		await assert.rejects(
			() => service.reconnect('myhost', 'test-host', undefined, undefined, undefined, undefined, original.connectionId),
			/timed out|timeout/i,
			'reconnect should reject (with a timeout error) instead of hanging when relay creation never settles'
		);

		assert.deepStrictEqual({
			ended: originalClient.ended,
			diagnosticExecCalls: originalClient.execCalls.length - execCallsBefore,
			closeEvents,
			relayCloseEvents,
		}, {
			ended: true,
			diagnosticExecCalls: 0,
			closeEvents: [original.connectionId, other.connectionId],
			relayCloseEvents: [original.connectionId, other.connectionId],
		});
	});

	test('bounds diagnostic SSH exec after a failed lease renewal', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);
		const original = await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const client = service.mockClients[0];
		const execCallsBefore = client.execCalls.length;
		client.hangExec = true;
		service.setRelayCreationTimeoutForTest(10);
		service.relayResult = new Error('relay failed');

		await assert.rejects(
			service.reconnect('myhost', 'test-host', undefined, undefined, undefined, undefined, original.connectionId),
			/relay failed/,
		);

		assert.deepStrictEqual({
			ended: client.ended,
			diagnosticExecCalls: client.execCalls.length - execCallsBefore,
		}, {
			ended: true,
			diagnosticExecCalls: 1,
		});
	});

	test('closes a relay that resolves after lease acquisition times out', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);
		service.setRelayCreationTimeoutForTest(10);
		const deferredRelay = new DeferredPromise<{ send: (data: string) => void; close: () => void }>();
		const relayClosed = new DeferredPromise<void>();
		service.deferredRelayCreation = deferredRelay;

		await assert.rejects(
			() => service.connect(makeConfig({ sshConfigHost: 'myhost' })),
			/timed out|timeout/i,
		);

		deferredRelay.complete({
			send: () => { },
			close: () => relayClosed.complete(),
		});
		await relayClosed.p;

		assert.strictEqual(relayClosed.isSettled, true);
	});

	// --- Reconnect cleans up old SSH client listeners ---

	test('reconnect removes old close/error listeners from shared SSH client', async () => {
		service.execResponses = discoveryResponses([makeEndpoint({ type: 'standalone', pid: 1234, instanceId: 'inst-1' })]);

		await service.connect(makeConfig({ sshConfigHost: 'myhost' }));
		const client = service.mockClients[0];

		// After initial connect, the SSH client has close/error listeners from SSHConnection
		const closeListenersBefore = client.closeListenerCount;
		const errorListenersBefore = client.errorListenerCount;
		assert.ok(closeListenersBefore > 0, 'should have close listeners after connect');
		assert.ok(errorListenersBefore > 0, 'should have error listeners after connect');

		// Reconnect replaces the SSHConnection — old listeners should be removed
		await service.reconnect('myhost', 'test-host');

		// Listener count should not grow — old ones removed, new ones added
		assert.strictEqual(client.closeListenerCount, closeListenersBefore);
		assert.strictEqual(client.errorListenerCount, errorListenersBefore);
	});
});


/**
 * Subclass that exposes `_buildAuthAttempts` and stubs out the disk/env seams
 * so the auth-attempt building logic can be tested in isolation.
 */
class AuthAttemptsTestService extends SSHRemoteAgentHostMainService {

	agentSock: string | undefined = undefined;
	platform: NodeJS.Platform = 'linux';
	windowsAgentRunning = false;
	keyFiles: Map<string, Buffer> = new Map();

	async testBuildAuthAttempts(config: ISSHAgentHostConfig, resolved?: ISSHResolvedConfig): Promise<SSHAuthAttempt[]> {
		return this._buildAuthAttempts(config, resolved);
	}

	protected override _getAgentHost(): Pick<IClientForwardingHost, 'platform' | 'environment' | 'exists'> {
		return {
			platform: this.platform,
			environment: { SSH_AUTH_SOCK: this.agentSock },
			exists: async path => this.windowsAgentRunning && path === windowsOpenSshAgentPipe,
		};
	}

	protected override async _readKeyFileIfExists(keyPath: string): Promise<Buffer | undefined> {
		return this.keyFiles.get(keyPath);
	}
}

suite('SSHRemoteAgentHostMainService - SSH config Includes', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let directory: string;
	let service: SSHRemoteAgentHostMainService;
	let logService: RecordingLogService;

	setup(async () => {
		directory = await fsp.mkdtemp(join(os.tmpdir(), 'vscode-ssh-includes-'));
		logService = new RecordingLogService();
		service = disposables.add(new SSHRemoteAgentHostMainService(
			logService,
			{ _serviceBrand: undefined, quality, dataFolderName } as IProductService,
			NullTelemetryService,
		));
	});

	teardown(async () => {
		await fsp.rm(directory, { recursive: true, force: true });
	});

	test('discovers the same hosts through quoted and unquoted Include paths', async () => {
		const file = join(directory, 'ssh_config');
		await fsp.writeFile(file, 'Host pj-jump pj-target\n');
		const values = ['ssh_config', '"ssh_config"', JSON.stringify(file)];
		const hosts: string[][] = [];
		for (const value of values) {
			hosts.push(await service['_parseSSHConfigHosts'](`Include ${value}`, directory));
		}
		assert.deepStrictEqual(hosts, values.map(() => ['pj-jump', 'pj-target']));
	});

	test('follows multiple quoted paths, nested Includes and globs without following comments', async () => {
		const includeDirectory = join(directory, 'included files');
		const globDirectory = join(directory, 'more configs');
		await fsp.mkdir(includeDirectory);
		await fsp.mkdir(globDirectory);
		const jumpFile = join(includeDirectory, 'jump config');
		const ignoredFile = join(directory, 'ignored');
		await fsp.writeFile(jumpFile, 'Host pj-jump\nInclude "nested # config"\n');
		await fsp.writeFile(join(includeDirectory, 'nested # config'), `Host pj-target\nInclude ${JSON.stringify(jumpFile)}\n`);
		await fsp.writeFile(join(globDirectory, 'other.conf'), 'Host pj-other\n');
		await fsp.writeFile(ignoredFile, 'Host must-not-appear\n');

		assert.deepStrictEqual(await service['_parseSSHConfigHosts'](
			`Include "included files/jump config" ${JSON.stringify(join(globDirectory, '*.conf'))}\t# ${JSON.stringify(ignoredFile)}`,
			directory,
		), ['pj-jump', 'pj-target', 'pj-other']);
	});

	test('warns about malformed Includes and continues discovering other hosts', async () => {
		const file = join(directory, 'ssh_config');
		await fsp.writeFile(file, 'Host included\n');
		const hosts = await service['_parseSSHConfigHosts']([
			'Host direct',
			'Include "unterminated',
			`Include "" ${JSON.stringify(file)}`,
			`Include ${JSON.stringify(file)}`,
		].join('\n'), directory);

		assert.deepStrictEqual({ hosts, warnings: logService.warnings.length }, {
			hosts: ['direct', 'included'],
			warnings: 2,
		});
	});
});

suite('SSHRemoteAgentHostMainService - resolveSSHConfig', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class ResolveConfigTestService extends SSHRemoteAgentHostMainService {
		readonly resolvedHosts: string[] = [];
		failNext = false;
		hostname = 'original-target';
		nextResolution: Promise<ISSHResolvedConfig> | undefined;

		protected override async _doResolveSSHConfig(host: string): Promise<ISSHResolvedConfig> {
			this.resolvedHosts.push(host);
			if (this.failNext) {
				this.failNext = false;
				throw new Error(`ssh -G failed for ${host}`);
			}
			return this.nextResolution ?? { hostname: this.hostname, user: 'testuser', port: 22, identityFile: [], identityAgent: undefined, forwardAgent: false, userKnownHostsFiles: [], globalKnownHostsFiles: [], strictHostKeyChecking: undefined };
		}
	}

	function createService(): ResolveConfigTestService {
		return disposables.add(new ResolveConfigTestService(
			new NullLogService(),
			{ _serviceBrand: undefined, quality, dataFolderName } as IProductService,
			NullTelemetryService,
		));
	}

	test('independent queries observe edited settings immediately, including after a failure', async () => {
		const service = createService();
		const first = await service.resolveSSHConfig('myhost');
		service.hostname = 'edited-target';
		const second = await service.resolveSSHConfig('myhost');
		service.failNext = true;
		await assert.rejects(service.resolveSSHConfig('myhost'), /ssh -G failed for myhost/);
		const recovered = await service.resolveSSHConfig('myhost');

		assert.deepStrictEqual({
			hostnames: [first.hostname, second.hostname, recovered.hostname],
			resolvedHosts: service.resolvedHosts,
		}, {
			hostnames: ['original-target', 'edited-target', 'edited-target'],
			resolvedHosts: ['myhost', 'myhost', 'myhost', 'myhost'],
		});
	});

	for (const failOlder of [false, true]) {
		test(`an older in-flight resolution cannot affect later queries when it ${failOlder ? 'fails' : 'succeeds'}`, async () => {
			const service = createService();
			const original = await service.resolveSSHConfig('myhost');
			const older = new DeferredPromise<ISSHResolvedConfig>();
			service.nextResolution = older.p;
			const first = service.resolveSSHConfig('myhost');
			const firstSettled = failOlder ? assert.rejects(first, /old resolution failed/) : first;
			service.nextResolution = undefined;
			service.hostname = 'edited-target';
			const second = await service.resolveSSHConfig('myhost');
			if (failOlder) {
				await older.error(new Error('old resolution failed'));
			} else {
				await older.complete(original);
			}
			await firstSettled;
			const third = await service.resolveSSHConfig('myhost');

			assert.deepStrictEqual({
				hostnames: [second.hostname, third.hostname],
				resolutions: service.resolvedHosts.length,
			}, { hostnames: ['edited-target', 'edited-target'], resolutions: 4 });
		});
	}

	test('observes an included config edit without modifying the root config', async function () {
		const directory = await fsp.mkdtemp(join(os.tmpdir(), 'vscode-ssh-freshness-'));
		const configPath = join(directory, 'config');
		const includedPath = join(directory, 'included');
		class IncludedConfigTestService extends SSHRemoteAgentHostMainService {
			protected override async _doResolveSSHConfig(host: string): Promise<ISSHResolvedConfig> {
				const { stdout } = await promisify(execFile)('ssh', ['-G', '-F', configPath, '--', host], { timeout: 5000 });
				return parseSSHGOutput(stdout);
			}
		}
		const service = disposables.add(new IncludedConfigTestService(new NullLogService(), { quality, dataFolderName } as IProductService, NullTelemetryService));
		try {
			await fsp.writeFile(configPath, `Include "${includedPath.replace(/\\/g, '/')}"\n`);
			await fsp.writeFile(includedPath, 'Host myhost\n HostName original-target\n User original-user\n');
			let first: ISSHResolvedConfig;
			try {
				first = await service.resolveSSHConfig('myhost');
			} catch (error) {
				if (getErrorCode(error) === 'ENOENT') {
					this.skip();
				}
				throw error;
			}
			await fsp.writeFile(includedPath, 'Host myhost\n HostName edited-target\n User edited-user\n');
			const second = await service.resolveSSHConfig('myhost');
			assert.deepStrictEqual(
				[first, second].map(config => ({ hostname: config.hostname, user: config.user })),
				[{ hostname: 'original-target', user: 'original-user' }, { hostname: 'edited-target', user: 'edited-user' }],
			);
		} finally {
			await fsp.rm(directory, { recursive: true, force: true });
		}
	});
});

suite('SSHRemoteAgentHostMainService - WebSocket relay', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** Runs the real relay over a loopback TCP socket standing in for the forwarded SSH channel. */
	class RelayTestService extends SSHRemoteAgentHostMainService {
		protected override async _getNativeRequire(): Promise<NodeJS.Require> {
			return createRequire(import.meta.url);
		}

		createRelay(port: number, onMessage: (data: string) => void, onClose: () => void, onActivity: () => void): Promise<{ send: (data: string) => void; close: () => void }> {
			const client = {
				forwardOut: (_srcIP: string, _srcPort: number, _dstIP: string, _dstPort: number, callback: (err: Error | undefined, channel: net.Socket) => void) => {
					const channel = net.createConnection({ host: '127.0.0.1', port }, () => callback(undefined, channel));
				},
			};
			return this._createWebSocketRelay(client as never, { type: 'tcp', host: '127.0.0.1', port }, '', '', '', '', undefined, onMessage, onClose, onActivity);
		}
	}

	/** Opens a relay to a loopback `ws` server and returns the agent host's raw end of the channel. */
	async function openRelay(onMessage: (data: string) => void, onClose: () => void, onActivity: () => void): Promise<{ relay: { send: (data: string) => void; close: () => void }; host: net.Socket }> {
		const { WebSocketServer } = await import('ws');
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		disposables.add(toDisposable(() => server.close()));
		await new Promise<void>(resolve => server.once('listening', resolve));
		const hostSocket = new Promise<net.Socket>(resolve => server.once('connection', (_webSocket, request) => resolve(request.socket)));

		const service = disposables.add(new RelayTestService(new NullLogService(), { _serviceBrand: undefined, quality, dataFolderName } as IProductService, NullTelemetryService));
		const relay = await service.createRelay((server.address() as net.AddressInfo).port, onMessage, onClose, onActivity);
		disposables.add(toDisposable(() => relay.close()));
		const host = await hostSocket;
		disposables.add(toDisposable(() => host.destroy()));
		return { relay, host };
	}

	/** Encodes the header of one unmasked text frame, as the agent host sends it. */
	function textFrameHeader(payloadLength: number): Buffer {
		const header = Buffer.alloc(10);
		header[0] = 0x81; // FIN, text frame
		header[1] = 127; // 64-bit payload length follows
		header.writeBigUInt64BE(BigInt(payloadLength), 2);
		return header;
	}

	test('reports activity while a large message is still arriving over the channel', async () => {
		const activity = new DeferredPromise<void>();
		const message = new DeferredPromise<string>();
		const { host } = await openRelay(data => message.complete(data), () => { }, () => activity.complete());

		// One text frame, delivered in two halves as a slow link would.
		const payload = Buffer.alloc(100_000, 'x');
		host.write(Buffer.concat([textFrameHeader(payload.length), payload.subarray(0, payload.length / 2)]));
		await activity.p;
		const completedBeforeLastHalf = message.isSettled;
		host.write(payload.subarray(payload.length / 2));

		assert.deepStrictEqual({ completedBeforeLastHalf, messageLength: (await message.p).length }, { completedBeforeLastHalf: false, messageLength: payload.length });
	});

	test('stops reporting activity once the relay is closed', async () => {
		let activityReports = 0;
		const closed = new DeferredPromise<void>();
		const { relay, host } = await openRelay(() => { }, () => closed.complete(), () => activityReports++);

		// The host keeps sending until it sees the close frame, so these bytes arrive mid-handshake.
		relay.close();
		host.write(Buffer.concat([textFrameHeader(100_000), Buffer.alloc(50_000, 'x')]));
		await closed.p;

		assert.strictEqual(activityReports, 0);
	});
});

suite('SSHRemoteAgentHostMainService - _buildAuthAttempts', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let service: AuthAttemptsTestService;

	setup(() => {
		const logService = new NullLogService();
		const productService: Pick<IProductService, '_serviceBrand' | 'quality' | 'dataFolderName'> = {
			_serviceBrand: undefined,
			quality,
			dataFolderName,
		};
		service = new AuthAttemptsTestService(
			logService,
			productService as IProductService,
			NullTelemetryService,
		);
		disposables.add(service);
	});

	const RSA = Buffer.from('rsa-key-bytes');
	const ED = Buffer.from('ed25519-key-bytes');
	const EXPLICIT = Buffer.from('explicit-key-bytes');
	const interactiveFallbacks = [
		{ type: 'keyboard-interactive', username: 'testuser' },
		{ type: 'password', username: 'testuser' },
	];

	function sshString(value: string): Buffer {
		const valueBuffer = Buffer.from(value, 'utf8');
		const lengthBuffer = Buffer.alloc(4);
		lengthBuffer.writeUInt32BE(valueBuffer.length, 0);
		return Buffer.concat([lengthBuffer, valueBuffer]);
	}

	function openSSHPrivateKeyWithCipher(cipher: string): Buffer {
		const data = Buffer.concat([
			Buffer.from('openssh-key-v1\0', 'utf8'),
			sshString(cipher),
		]);
		return Buffer.from([
			'-----BEGIN OPENSSH PRIVATE KEY-----',
			data.toString('base64'),
			'-----END OPENSSH PRIVATE KEY-----',
		].join('\n'));
	}

	test('Agent + no SSH_AUTH_SOCK + only id_rsa exists → publickey id_rsa, then interactive fallbacks', async () => {
		service.agentSock = undefined;
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent }));

		assert.deepStrictEqual(attempts, [
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + SSH_AUTH_SOCK + only id_rsa exists → agent then publickey id_rsa, then interactive fallbacks', async () => {
		// This is the regression-driving case: agent is set but doesn't have
		// the key, so we must still fall through to the on-disk default key.
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent }));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + SSH_AUTH_SOCK + id_ed25519 and id_rsa exist → agent then both keys in default order, then interactive fallbacks', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('~/.ssh/id_ed25519', ED);
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent }));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			{ type: 'publickey', username: 'testuser', key: ED, keyPath: '~/.ssh/id_ed25519' },
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + SSH_AUTH_SOCK + no default keys → agent then interactive fallbacks', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';

		const attempts = await service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent }));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			...interactiveFallbacks,
		]);
	});

	test('Agent skips methods that SSH config disables or does not prefer', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		const encrypted = openSSHPrivateKeyWithCipher('aes256-ctr');
		service.keyFiles.set('~/.ssh/id_ed25519', encrypted);
		const build = (sshGOutput: string) => service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent }), parseSSHGOutput(sshGOutput));
		const keys = [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			{ type: 'publickey', username: 'testuser', key: encrypted, keyPath: '~/.ssh/id_ed25519', encrypted: true },
		];
		const keyboardInteractive = { type: 'keyboard-interactive', username: 'testuser' };

		assert.deepStrictEqual({
			pubkeyDisabled: await build('pubkeyauthentication false\npreferredauthentications gssapi-with-mic,hostbased,publickey,keyboard-interactive,password'),
			publickeyNotPreferred: await build('pubkeyauthentication true\npreferredauthentications keyboard-interactive,password'),
			passwordPreferred: await build('pubkeyauthentication true\npreferredauthentications password'),
			publickeyPreferredLast: await build('pubkeyauthentication true\npreferredauthentications keyboard-interactive,publickey'),
			passwordDisabled: await build('passwordauthentication no\npreferredauthentications gssapi-with-mic,hostbased,publickey,keyboard-interactive,password'),
			defaults: await build('pubkeyauthentication true\npasswordauthentication yes\npreferredauthentications gssapi-with-mic,hostbased,publickey,keyboard-interactive,password'),
		}, {
			pubkeyDisabled: interactiveFallbacks,
			publickeyNotPreferred: interactiveFallbacks,
			passwordPreferred: interactiveFallbacks,
			publickeyPreferredLast: [...keys, keyboardInteractive],
			passwordDisabled: [...keys, keyboardInteractive],
			defaults: [...keys, ...interactiveFallbacks],
		});
	});

	test('Agent + IdentityAgent uses configured agent endpoint before default keys', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			identityAgent: '//./pipe/pageant.user.1234',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '//./pipe/pageant.user.1234' },
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + IdentityAgent SSH_AUTH_SOCK uses the default agent endpoint', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			identityAgent: 'SSH_AUTH_SOCK',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + IdentityAgent none disables the default SSH_AUTH_SOCK fallback', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			identityAgent: 'none',
		}));

		assert.deepStrictEqual(attempts, interactiveFallbacks);
	});

	test('Agent falls back to the running Windows OpenSSH agent like ssh.exe when SSH_AUTH_SOCK is not set', async () => {
		const agentOf = async (platform: NodeJS.Platform, windowsAgentRunning: boolean, identityAgent?: string, agentSock?: string) => {
			service.platform = platform;
			service.windowsAgentRunning = windowsAgentRunning;
			service.agentSock = agentSock;
			const attempts = await service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.Agent, identityAgent }));
			return attempts.find(attempt => attempt.type === 'agent')?.agent;
		};

		assert.deepStrictEqual({
			running: await agentOf('win32', true),
			stopped: await agentOf('win32', false),
			notWindows: await agentOf('linux', true),
			authSockSet: await agentOf('win32', true, undefined, '//./pipe/custom-agent'),
			identityAgentAuthSock: await agentOf('win32', true, 'SSH_AUTH_SOCK'),
			identityAgentAuthSockVariable: await agentOf('win32', true, '$SSH_AUTH_SOCK'),
			identityAgentAuthSockBraced: await agentOf('win32', true, '${SSH_AUTH_SOCK}'),
			identityAgentNone: await agentOf('win32', true, 'none'),
		}, {
			running: windowsOpenSshAgentPipe,
			stopped: undefined,
			notWindows: undefined,
			authSockSet: '//./pipe/custom-agent',
			identityAgentAuthSock: windowsOpenSshAgentPipe,
			identityAgentAuthSockVariable: windowsOpenSshAgentPipe,
			identityAgentAuthSockBraced: windowsOpenSshAgentPipe,
			identityAgentNone: undefined,
		});
	});

	test('Agent + explicit privateKeyPath + SSH_AUTH_SOCK + id_rsa → agent first, then explicit, id_rsa, interactive fallbacks', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('/some/explicit/key', EXPLICIT);
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			privateKeyPath: '/some/explicit/key',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			{ type: 'publickey', username: 'testuser', key: EXPLICIT, keyPath: '/some/explicit/key' },
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + explicit privateKeyPath that matches a default → explicit added once, then interactive fallbacks', async () => {
		// When the user pins ~/.ssh/id_rsa explicitly, we shouldn't end up
		// with the same key twice in the queue.
		service.agentSock = undefined;
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			privateKeyPath: '~/.ssh/id_rsa',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'publickey', username: 'testuser', key: RSA, keyPath: '~/.ssh/id_rsa' },
			...interactiveFallbacks,
		]);
	});

	test('Agent + explicit privateKeyPath as absolute default path → agent first, key added once', async () => {
		// Regression: `ssh -G` always returns absolute identity-file paths, so
		// /Users/<me>/.ssh/id_ed25519 must be recognized as a default and not
		// promoted to an explicit (encrypted) attempt that would fire a
		// passphrase prompt before the agent ever gets a chance.
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('~/.ssh/id_ed25519', ED);
		const absoluteDefault = `${os.homedir()}/.ssh/id_ed25519`;

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Agent,
			privateKeyPath: absoluteDefault,
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'agent', username: 'testuser', agent: '/tmp/ssh-agent.sock' },
			{ type: 'publickey', username: 'testuser', key: ED, keyPath: '~/.ssh/id_ed25519' },
			...interactiveFallbacks,
		]);
	});

	test('KeyFile + explicit path → publickey only', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('/some/explicit/key', EXPLICIT);
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.KeyFile,
			privateKeyPath: '/some/explicit/key',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'publickey', username: 'testuser', key: EXPLICIT, keyPath: '/some/explicit/key' },
		]);
	});

	test('KeyFile + encrypted OpenSSH key marks attempt as encrypted', async () => {
		const encryptedKey = openSSHPrivateKeyWithCipher('aes256-ctr');
		service.keyFiles.set('/some/encrypted/key', encryptedKey);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.KeyFile,
			privateKeyPath: '/some/encrypted/key',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'publickey', username: 'testuser', key: encryptedKey, keyPath: '/some/encrypted/key', encrypted: true },
		]);
	});

	test('KeyFile + missing privateKeyPath throws', async () => {
		await assert.rejects(
			() => service.testBuildAuthAttempts(makeConfig({ authMethod: SSHAuthMethod.KeyFile })),
			/private key path/i,
		);
	});

	test('KeyFile + unreadable key throws with the path in the message', async () => {
		await assert.rejects(
			() => service.testBuildAuthAttempts(makeConfig({
				authMethod: SSHAuthMethod.KeyFile,
				privateKeyPath: '/missing/key',
			})),
			/\/missing\/key/,
		);
	});

	test('Password → password only', async () => {
		service.agentSock = '/tmp/ssh-agent.sock';
		service.keyFiles.set('~/.ssh/id_rsa', RSA);

		const attempts = await service.testBuildAuthAttempts(makeConfig({
			authMethod: SSHAuthMethod.Password,
			password: 'pw',
		}));

		assert.deepStrictEqual(attempts, [
			{ type: 'password', username: 'testuser', password: 'pw' },
		]);
	});
});

suite('SSHRemoteAgentHostMainService - makeAuthHandler', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = Buffer.from('k');
	const attempts: SSHAuthAttempt[] = [
		{ type: 'agent', username: 'u', agent: '/sock' },
		{ type: 'publickey', username: 'u', key: KEY, keyPath: '~/.ssh/id_rsa' },
	];

	test('tries none before credentials and continues with the advertised methods when rejected', () => {
		const handler = makeAuthHandler([{ type: 'none', username: 'u' }, ...attempts], new NullLogService());
		const calls: Array<object | false> = [];
		handler(null, false, next => calls.push(next));
		handler(['publickey'], false, next => calls.push(next));
		handler(['publickey'], false, next => calls.push(next));
		handler(['publickey'], false, next => calls.push(next));
		assert.deepStrictEqual(calls, [
			{ type: 'none', username: 'u' },
			{ type: 'agent', username: 'u', agent: '/sock' },
			{ type: 'publickey', username: 'u', key: KEY },
			false,
		]);
	});

	test('walks attempts in order, then signals exhaustion', () => {
		const handler = makeAuthHandler(attempts, new NullLogService());
		const calls: Array<object | false> = [];
		handler(null, false, next => calls.push(next));
		handler(['publickey'], false, next => calls.push(next));
		handler(['publickey'], false, next => calls.push(next));

		assert.deepStrictEqual(calls, [
			{ type: 'agent', username: 'u', agent: '/sock' },
			{ type: 'publickey', username: 'u', key: KEY }, // keyPath stripped
			false,
		]);
	});

	test('skips attempts whose method the server has rejected', () => {
		const handler = makeAuthHandler(attempts, new NullLogService());
		const calls: Array<object | false> = [];
		// Server only allows password — both attempts should be skipped and
		// the handler should signal exhaustion immediately.
		handler(['password'], false, next => calls.push(next));

		assert.deepStrictEqual(calls, [false]);
	});

	test('agent attempts are kept when server allows publickey', () => {
		// `agent` is a publickey-flavored method; servers advertise `publickey`,
		// not `agent`, so the agent attempt must not be filtered out here.
		const handler = makeAuthHandler(
			[{ type: 'agent', username: 'u', agent: '/sock' }],
			new NullLogService(),
		);
		const calls: Array<object | false> = [];
		handler(['publickey'], false, next => calls.push(next));

		assert.deepStrictEqual(calls, [{ type: 'agent', username: 'u', agent: '/sock' }]);
	});

	test('keyboard-interactive routes prompts to the kbi handler and is skipped without one', () => {
		const kbiAttempts: SSHAuthAttempt[] = [
			{ type: 'keyboard-interactive', username: 'u' },
			{ type: 'publickey', username: 'u', key: KEY, keyPath: '~/.ssh/id_rsa' },
		];

		// Without a kbi handler the kbi attempt is skipped entirely.
		const handlerNoKbi = makeAuthHandler(kbiAttempts, new NullLogService());
		const callsNoKbi: Array<object | false> = [];
		handlerNoKbi(null, false, next => callsNoKbi.push(next));
		assert.deepStrictEqual(callsNoKbi, [{ type: 'publickey', username: 'u', key: KEY }]);

		// With a kbi handler we get an auth method whose `prompt` callback
		// forwards into the handler.
		let promptArgs: { name: string; instructions: string; prompts: ReadonlyArray<{ prompt: string; echo: boolean }> } | undefined;
		const handlerWithKbi = makeAuthHandler(kbiAttempts, new NullLogService(), (name, instructions, prompts, finish) => {
			promptArgs = { name, instructions, prompts };
			finish(['secret']);
		});
		const callsWithKbi: Array<{ type: string; username: string; prompt?: Function } | false> = [];
		handlerWithKbi(null, false, next => callsWithKbi.push(next as { type: string; username: string; prompt?: Function }));
		assert.strictEqual(callsWithKbi.length, 1);
		assert.strictEqual((callsWithKbi[0] as { type: string }).type, 'keyboard-interactive');
		const finishCalls: ReadonlyArray<string>[] = [];
		(callsWithKbi[0] as { prompt: Function }).prompt('n', 'i', 'lang', [{ prompt: 'Password:', echo: false }], (responses: ReadonlyArray<string>) => finishCalls.push(responses));
		assert.deepStrictEqual(promptArgs, { name: 'n', instructions: 'i', prompts: [{ prompt: 'Password:', echo: false }] });
		assert.deepStrictEqual(finishCalls, [['secret']]);
	});

	test('encrypted publickey requests passphrase and passes it to ssh2', () => {
		const encryptedAttempts: SSHAuthAttempt[] = [
			{ type: 'publickey', username: 'u', key: KEY, keyPath: '~/.ssh/id_rsa', encrypted: true },
		];

		const calls: Array<object | false> = [];
		const handler = makeAuthHandler(encryptedAttempts, new NullLogService(), undefined, (keyPath, finish) => {
			assert.strictEqual(keyPath, '~/.ssh/id_rsa');
			finish('passphrase');
		});

		handler(null, false, next => calls.push(next));

		assert.deepStrictEqual(calls, [
			{ type: 'publickey', username: 'u', key: KEY, passphrase: 'passphrase' },
		]);
	});

	test('password without a configured value prompts for it when the server does not offer keyboard-interactive', () => {
		const fallbacks: SSHAuthAttempt[] = [
			{ type: 'keyboard-interactive', username: 'u' },
			{ type: 'password', username: 'u' },
		];
		const run = (attempts: SSHAuthAttempt[], passwordHandler?: SSHPasswordPromptHandler) => {
			const calls: Array<object | false> = [];
			makeAuthHandler(attempts, new NullLogService(), undefined, undefined, passwordHandler)(['publickey', 'password'], false, next => calls.push(next));
			return calls;
		};

		assert.deepStrictEqual({
			answered: run(fallbacks, finish => finish('secret')),
			cancelled: run(fallbacks, finish => finish(undefined)),
			noHandler: run(fallbacks),
			configured: run([{ type: 'password', username: 'u', password: 'pw' }]),
		}, {
			answered: [{ type: 'password', username: 'u', password: 'secret' }],
			cancelled: [false],
			noHandler: [false],
			configured: [{ type: 'password', username: 'u', password: 'pw' }],
		});
	});
});
