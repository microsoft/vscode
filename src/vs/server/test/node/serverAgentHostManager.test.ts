/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, mkdtemp, realpath, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { DeferredPromise, timeout } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { join, parse, win32 } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IChannel, IChannelClient, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IAgentHostConnection, IAgentHostStarter } from '../../../platform/agentHost/common/agent.js';
import { AgentHostIpcChannels } from '../../../platform/agentHost/common/agentService.js';
import { AgentHostReplacedExitCode, AgentHostRestartRequestedExitCode } from '../../../platform/agentHost/common/agentHostProcessExit.js';
import { getConnectionDiagnosticError } from '../../../platform/agentHost/common/connectionDiagnostics.js';
import { MissionControlPolicyDisabledError } from '../../../platform/agentHost/common/missionControlEnvironment.js';
import { NullLogService, NullLoggerService } from '../../../platform/log/common/log.js';
import { NullTelemetryServiceShape } from '../../../platform/telemetry/common/telemetryUtils.js';
import { readGithubEnvironmentOptions, ServerAgentHostManager, type IServerAgentHostManagerOptions } from '../../node/serverAgentHostManager.js';
import { IServerLifetimeService } from '../../node/serverLifetimeService.js';

// ---- Mock helpers -----------------------------------------------------------

class MockChannel implements IChannel {
	private readonly _listeners = new Map<string, Emitter<unknown>>();
	private readonly _callResults = new Map<string, unknown>();
	readonly calls: { command: string; arg: unknown }[] = [];
	onCall: ((command: string) => void) | undefined;

	getEmitter(event: string): Emitter<unknown> {
		let emitter = this._listeners.get(event);
		if (!emitter) {
			emitter = new Emitter<unknown>();
			this._listeners.set(event, emitter);
		}
		return emitter;
	}

	setCallResult(command: string, value: unknown): void {
		this._callResults.set(command, value);
	}

	call<T>(command: string, _arg?: unknown): Promise<T> {
		this.calls.push({ command, arg: _arg });
		this.onCall?.(command);
		return Promise.resolve((this._callResults.get(command) ?? undefined) as T);
	}

	listen<T>(event: string, _arg?: unknown): Event<T> {
		return this.getEmitter(event).event as Event<T>;
	}

	dispose(): void {
		for (const emitter of this._listeners.values()) {
			emitter.dispose();
		}
		this._listeners.clear();
	}
}

class MockAgentHostStarter implements IAgentHostStarter {
	private readonly _onDidProcessExit = new Emitter<{ code: number; signal: string }>();
	private _startError: Error | undefined;
	readonly connectionStores: DisposableStore[] = [];
	startCount = 0;
	shutdownCount = 0;

	readonly agentHostChannel = new MockChannel();
	readonly loggerChannel: MockChannel;
	readonly connectionTrackerChannel = new MockChannel();
	/** Replaces {@link connectionTrackerChannel} for tests that need the real proxy channel's event handling. */
	connectionTrackerOverride: IChannel | undefined;
	/** Runs while the host is shutting down, before shutdown resolves. */
	onShutdown: (() => void) | undefined;
	readonly managementChannel = new MockChannel();

	constructor() {
		this.loggerChannel = new MockChannel();
		this.loggerChannel.setCallResult('getRegisteredLoggers', []);
	}

	async start(): Promise<IAgentHostConnection> {
		this.startCount++;
		if (this._startError) {
			const error = this._startError;
			this._startError = undefined;
			throw error;
		}

		const store = new DisposableStore();
		this.connectionStores.push(store);
		const client: IChannelClient = {
			getChannel: <T extends IChannel>(name: string): T => {
				switch (name) {
					case AgentHostIpcChannels.AgentHost:
						return this.agentHostChannel as unknown as T;
					case AgentHostIpcChannels.Logger:
						return this.loggerChannel as unknown as T;
					case AgentHostIpcChannels.ConnectionTracker:
						return (this.connectionTrackerOverride ?? this.connectionTrackerChannel) as unknown as T;
					case AgentHostIpcChannels.Management:
						return this.managementChannel as unknown as T;
					default:
						throw new Error(`Unknown channel: ${name}`);
				}
			},
		};
		return {
			client,
			store,
			onDidProcessExit: this._onDidProcessExit.event,
			shutdown: async () => {
				this.shutdownCount++;
				this.onShutdown?.();
			},
		};
	}

	fireProcessExit(code: number): void {
		this._onDidProcessExit.fire({ code, signal: '' });
	}

	failNextStart(error: Error): void {
		this._startError = error;
	}

	dispose(): void {
		this._onDidProcessExit.dispose();
		this.agentHostChannel.dispose();
		this.loggerChannel.dispose();
		this.connectionTrackerChannel.dispose();
		this.managementChannel.dispose();
	}
}

class MockServerLifetimeService extends Disposable implements IServerLifetimeService {
	declare readonly _serviceBrand: undefined;

	private readonly _onWillShutdown = this._register(new Emitter<{ join(promise: Promise<void>): void }>());
	readonly onWillShutdown = this._onWillShutdown.event;
	private readonly _onDidAbortShutdown = this._register(new Emitter<void>());
	readonly onDidAbortShutdown = this._onDidAbortShutdown.event;
	private _activeCount = 0;

	get hasActiveConsumers(): boolean {
		return this._activeCount > 0;
	}

	active(_consumer: string): IDisposable {
		this._activeCount++;
		return toDisposable(() => { this._activeCount--; });
	}

	delay(): void { }

	requestShutdown(): Promise<void> {
		const joins: Promise<void>[] = [];
		this._onWillShutdown.fire({ join: promise => joins.push(promise) });
		return Promise.all(joins).then(() => undefined);
	}

	abortShutdown(): void {
		this._onDidAbortShutdown.fire();
	}
}

class TestTelemetryService extends NullTelemetryServiceShape {
	readonly errorEvents: { eventName: string; data: unknown }[] = [];

	override publicLogError2(eventName?: string, data?: unknown): void {
		if (eventName) {
			this.errorEvents.push({ eventName, data });
		}
	}
}

function readWillRestart(data: unknown): boolean | undefined {
	if (typeof data === 'object' && data !== null) {
		const willRestart = Reflect.get(data, 'willRestart');
		return typeof willRestart === 'boolean' ? willRestart : undefined;
	}
	return undefined;
}

suite('ServerAgentHostManager', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	let starter: MockAgentHostStarter;
	let lifetimeService: MockServerLifetimeService;
	let telemetryService: TestTelemetryService;

	setup(() => {
		starter = new MockAgentHostStarter();
		lifetimeService = ds.add(new MockServerLifetimeService());
		telemetryService = new TestTelemetryService();
	});

	function createManager(options: IServerAgentHostManagerOptions = {}): ServerAgentHostManager {
		return ds.add(new ServerAgentHostManager(
			starter,
			options,
			new NullLogService(),
			ds.add(new NullLoggerService()),
			lifetimeService,
			telemetryService,
		));
	}

	// `ServerAgentHostManager` reports startup complete only once the agent host
	// confirms its configured WebSocket listener is bound, so wait for the real
	// signal rather than a fixed number of microtasks.
	async function waitForStart(manager: ServerAgentHostManager): Promise<void> {
		await manager.ensureStarted();
	}

	function fireActiveSessions(count: number): void {
		starter.agentHostChannel.getEmitter('onDidAction').fire({
			action: { type: 'root/activeSessionsChanged', activeSessions: count },
			serverSeq: 1,
			origin: undefined,
		});
	}

	function fireConnectionCount(count: number): void {
		starter.connectionTrackerChannel.getEmitter('onDidChangeConnectionCount').fire(count);
	}

	function fireGitHubEnvironmentRegistered(registered: boolean): void {
		starter.connectionTrackerChannel.getEmitter('onDidChangeGitHubEnvironmentRegistered').fire(registered);
	}

	function fireScheduledWork(hasScheduledWork: boolean): void {
		starter.connectionTrackerChannel.getEmitter('onDidChangeScheduledWork').fire(hasScheduledWork);
	}

	test('no lifetime token initially', async () => {
		const manager = createManager();
		await waitForStart(manager);
		assert.strictEqual(lifetimeService.hasActiveConsumers, false);
	});

	const githubEnvironment = {
		baseUrl: 'https://api.github.com', accountId: '123', credential: 'test-credential',
		roots: ['/project'], name: 'build-machine', live: true,
	};

	test('consumes only trusted GitHub environment bootstrap fields', () => {
		const env = { VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS: JSON.stringify({ ...githubEnvironment, useLocalCredentials: true }) };
		assert.deepStrictEqual({ options: readGithubEnvironmentOptions(env), env }, {
			options: githubEnvironment, env: {},
		});
	});

	test('does not enable GitHub environments without an explicit bootstrap', () => {
		assert.strictEqual(readGithubEnvironmentOptions({}), undefined);
	});

	test('keeps GitHub environment filesystem grants separate from projects and the default directory', () => {
		const options = { ...githubEnvironment, roots: ['C:\\project', 'C:\\', 'Q:\\'], optionalRoots: ['C:\\', 'Q:\\'], projects: ['C:\\project'], defaultDirectory: 'C:\\project' };
		const env = { VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS: JSON.stringify(options) };
		assert.deepStrictEqual({ options: readGithubEnvironmentOptions(env), env }, { options, env: {} });
	});

	(isWindows ? test : test.skip)('normalizes only extended Windows drive roots in GitHub environment bootstrap', () => {
		const directory = `\\\\?\\Q:\\${'directory\\'.repeat(30)}`;
		const options = {
			...githubEnvironment,
			roots: ['\\\\?\\C:\\', '\\\\?\\Q:\\', directory],
			optionalRoots: ['\\\\?\\Q:\\'],
			projects: ['\\\\?\\C:\\', directory],
			defaultDirectory: '\\\\?\\C:\\',
		};
		assert.deepStrictEqual(readGithubEnvironmentOptions({ VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS: JSON.stringify(options) }), {
			...options,
			roots: ['C:\\', 'Q:\\', directory],
			optionalRoots: ['Q:\\'],
			projects: ['C:\\', directory],
			defaultDirectory: 'C:\\',
		});
	});

	test('rejects malformed GitHub environment bootstrap and still removes the credential', () => {
		for (const value of [
			'', 'null', '{}', JSON.stringify({ ...githubEnvironment, baseUrl: 'https://untrusted.example' }),
			JSON.stringify({ ...githubEnvironment, credential: '' }),
			JSON.stringify({ ...githubEnvironment, roots: [] }),
			JSON.stringify({ ...githubEnvironment, roots: [123] }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: null }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: [123] }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: [''] }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: ['/not-granted'] }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: ['/project'], projects: ['/project'] }),
			JSON.stringify({ ...githubEnvironment, optionalRoots: ['/project'], defaultDirectory: '/project' }),
			JSON.stringify({ ...githubEnvironment, projects: null }),
			JSON.stringify({ ...githubEnvironment, projects: [123] }),
			JSON.stringify({ ...githubEnvironment, projects: [''] }),
			JSON.stringify({ ...githubEnvironment, defaultDirectory: null }),
			JSON.stringify({ ...githubEnvironment, defaultDirectory: 123 }),
			JSON.stringify({ ...githubEnvironment, defaultDirectory: '' }),
			JSON.stringify({ ...githubEnvironment, accountId: 'not-an-owner' }),
			JSON.stringify({ ...githubEnvironment, name: '' }),
			JSON.stringify({ ...githubEnvironment, name: null }),
			JSON.stringify({ ...githubEnvironment, live: false }),
		]) {
			const env = { VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS: value };
			assert.throws(() => readGithubEnvironmentOptions(env));
			assert.deepStrictEqual(env, {});
		}
	});

	test('waits for GitHub environment registration before reporting ready and reconfigures after a crash', async () => {
		const registration = new DeferredPromise<void>();
		starter.managementChannel.setCallResult('configureMissionControl', registration.p);
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		const ready: string[] = [];
		const manager = createManager({ githubEnvironment, onGithubEnvironmentReady: id => ready.push(id) });
		await Promise.resolve();
		assert.deepStrictEqual(ready, []);
		await registration.complete();
		await manager.ensureStarted();
		starter.fireProcessExit(1);
		await manager.ensureStarted();
		assert.deepStrictEqual({
			ready, configurations: starter.managementChannel.calls.filter(call => call.command === 'configureMissionControl'),
		}, {
			ready: ['environment-123', 'environment-123'],
			configurations: [
				{ command: 'configureMissionControl', arg: [{ ...githubEnvironment, useLocalCredentials: true }] },
				{ command: 'configureMissionControl', arg: [{ ...githubEnvironment, useLocalCredentials: true }] },
			],
		});
	});

	test('installs the host OAuth credential before registration and reinstalls it after a crash', async () => {
		const authentication = new DeferredPromise<void>();
		const authenticationRequested = new DeferredPromise<void>();
		starter.managementChannel.onCall = command => {
			if (command === 'setHostExecutionCredentials') {
				void authenticationRequested.complete();
			}
		};
		starter.managementChannel.setCallResult('setHostExecutionCredentials', authentication.p);
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		const manager = createManager({ githubEnvironment });
		await authenticationRequested.p;
		assert.deepStrictEqual(starter.managementChannel.calls.map(call => call.command), ['setHostExecutionCredentials']);
		await authentication.complete();
		await manager.ensureStarted();
		starter.fireProcessExit(1);
		await manager.ensureStarted();
		const expected = [[
			{ resource: 'https://api.github.com', scopes: ['read:user', 'user:email'], token: 'test-credential' },
			{ resource: 'https://api.github.com/repos', scopes: ['repo'], token: 'test-credential' },
		]];
		assert.deepStrictEqual(starter.managementChannel.calls.filter(call => call.command === 'setHostExecutionCredentials').map(call => call.arg), [expected, expected]);
	});

	test('does not register or report ready when the host credential is rejected', async () => {
		starter.managementChannel.onCall = command => {
			if (command === 'setHostExecutionCredentials') {
				throw new Error('Rejected host execution credential');
			}
		};
		const ready: string[] = [];
		const manager = createManager({ githubEnvironment, onGithubEnvironmentReady: id => ready.push(id) });
		await assert.rejects(manager.ensureStarted(), /Rejected host execution credential/);
		assert.deepStrictEqual({
			ready,
			configured: starter.managementChannel.calls.some(call => call.command === 'configureMissionControl'),
			disposed: starter.connectionStores.every(store => store.isDisposed),
		}, { ready: [], configured: false, disposed: true });
	});

	test('does not report ready when GitHub environment registration fails', async () => {
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', undefined);
		const ready: string[] = [];
		const manager = createManager({ githubEnvironment, onGithubEnvironmentReady: id => ready.push(id) });
		await assert.rejects(manager.ensureStarted(), /did not return an environment ID/);
		assert.deepStrictEqual({ ready, disposed: starter.connectionStores.every(store => store.isDisposed) }, {
			ready: [], disposed: true,
		});
	});

	test('rechecks automatic GitHub environment roots after a crash without dropping explicit roots', async () => {
		const directory = await realpath(await mkdtemp(join(tmpdir(), 'vscode-github-environment-')));
		const drive = join(directory, 'drive');
		try {
			await mkdir(drive);
			const configuration = { ...githubEnvironment, roots: [directory, drive], projects: [directory], defaultDirectory: directory, useLocalCredentials: true };
			starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
			const manager = createManager({ githubEnvironment: { ...configuration, optionalRoots: [drive] } });
			await manager.ensureStarted();
			await rm(drive, { recursive: true });
			starter.fireProcessExit(1);
			await manager.ensureStarted();
			await mkdir(drive);
			starter.fireProcessExit(1);
			await manager.ensureStarted();
			assert.deepStrictEqual(starter.managementChannel.calls.filter(call => call.command === 'configureMissionControl').map(call => call.arg), [
				[configuration],
				[{ ...configuration, roots: [directory] }],
				[configuration],
			]);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	(isWindows ? test : test.skip)('keeps canonical Windows drive roots through GitHub environment registration', async () => {
		const directory = await realpath(tmpdir());
		const drive = parse(directory).root;
		const project = win32.toNamespacedPath(directory);
		const root = win32.toNamespacedPath(drive);
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		for (const scope of [
			{ roots: [project, root], optionalRoots: [root], projects: [project], defaultDirectory: project },
			{ roots: [root], projects: [root], defaultDirectory: root },
		]) {
			const manager = createManager({
				githubEnvironment: readGithubEnvironmentOptions({
					VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS: JSON.stringify({ ...githubEnvironment, ...scope }),
				}),
			});
			await manager.ensureStarted();
		}
		assert.deepStrictEqual(starter.managementChannel.calls.filter(call => call.command === 'configureMissionControl').map(call => call.arg), [
			[{ ...githubEnvironment, roots: [project, drive], projects: [project], defaultDirectory: project, useLocalCredentials: true }],
			[{ ...githubEnvironment, roots: [drive], projects: [drive], defaultDirectory: drive, useLocalCredentials: true }],
		]);
	});

	test('preserves a structured GitHub environment configuration failure instead of reporting a missing ID', async () => {
		const failure = new Error('Socket error', {
			cause: Object.assign(new Error('Network timed out'), { code: 'ETIMEDOUT' }),
		});
		const diagnostic = getConnectionDiagnosticError(failure);
		starter.managementChannel.setCallResult('configureMissionControl', { error: diagnostic });
		const ready: string[] = [];
		const manager = createManager({ githubEnvironment, onGithubEnvironmentReady: id => ready.push(id) });
		let received: ReturnType<typeof getConnectionDiagnosticError> | undefined;
		try {
			await manager.ensureStarted();
			assert.fail('Configuration must fail');
		} catch (error) {
			received = getConnectionDiagnosticError(error);
		}
		assert.deepStrictEqual({
			error: received, ready,
			lookedUpId: starter.managementChannel.calls.some(call => call.command === 'getMissionControlEnvironmentId'),
			disposed: starter.connectionStores.every(store => store.isDisposed),
		}, { error: diagnostic, ready: [], lookedUpId: false, disposed: true });
	});

	test('stops the GitHub environment without retrying when enterprise policy prohibits it', async () => {
		starter.managementChannel.setCallResult('configureMissionControl', { error: getConnectionDiagnosticError(new MissionControlPolicyDisabledError('Disabled by policy')) });
		const disabled: string[] = [];
		const manager = createManager({ githubEnvironment, onGithubEnvironmentPolicyDisabled: reason => disabled.push(reason) });
		await assert.rejects(manager.ensureStarted(), /Disabled by policy/);
		starter.managementChannel.setCallResult('configureMissionControl', undefined);
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		await manager.ensureStarted();
		starter.connectionTrackerChannel.getEmitter('onDidWithdrawGitHubEnvironmentForPolicy').fire('Withdrawn by policy');
		assert.deepStrictEqual({ disabled, starts: starter.startCount }, { disabled: ['Disabled by policy', 'Withdrawn by policy'], starts: 2 });
	});

	test('allows the CLI to gracefully shut down a registered GitHub environment', async () => {
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		const manager = createManager({ githubEnvironment });
		await manager.ensureStarted();
		await manager.shutdown();
		assert.deepStrictEqual({
			shutdowns: starter.shutdownCount, disposed: starter.connectionStores[0].isDisposed,
		}, {
			shutdowns: 1, disposed: true,
		});
	});

	test('notifies the GitHub environment supervisor when inner-host crash recovery is exhausted', async () => {
		starter.managementChannel.setCallResult('getMissionControlEnvironmentId', 'environment-123');
		let failures = 0;
		const manager = createManager({ githubEnvironment, onRestartLimitReached: () => failures++ });
		await manager.ensureStarted();
		for (let i = 0; i < 5; i++) {
			starter.fireProcessExit(1);
			await manager.ensureStarted();
		}
		starter.fireProcessExit(1);
		assert.deepStrictEqual({
			failures, starts: starter.startCount, disposed: starter.connectionStores.every(store => store.isDisposed),
		}, {
			failures: 1, starts: 6, disposed: true,
		});
	});

	test('notifies the GitHub environment supervisor when inner-host registration retries are exhausted', async () => {
		let failures = 0;
		const manager = createManager({ githubEnvironment, onRestartLimitReached: () => failures++ });
		await assert.rejects(manager.ensureStarted(), /did not return an environment ID/);
		assert.deepStrictEqual({
			failures, starts: starter.startCount, disposed: starter.connectionStores.every(store => store.isDisposed),
		}, {
			failures: 1, starts: 6, disposed: true,
		});
	});

	test('joins graceful Agent Host shutdown before server exit', async () => {
		const manager = createManager();
		await waitForStart(manager);

		await lifetimeService.requestShutdown();

		assert.deepStrictEqual({
			shutdownCount: starter.shutdownCount,
			connectionDisposed: starter.connectionStores[0].isDisposed,
		}, {
			shutdownCount: 1,
			connectionDisposed: true,
		});
	});

	test('restarts an eager Agent Host after server shutdown is aborted', async () => {
		const manager = createManager();
		await waitForStart(manager);
		await lifetimeService.requestShutdown();

		lifetimeService.abortShutdown();
		await manager.ensureStarted();

		assert.deepStrictEqual({
			startCount: starter.startCount,
			shutdownCount: starter.shutdownCount,
		}, {
			startCount: 2,
			shutdownCount: 1,
		});
	});

	test('acquires token when sessions become active', async () => {
		const manager = createManager();
		await waitForStart(manager);
		fireActiveSessions(1);
		assert.strictEqual(lifetimeService.hasActiveConsumers, true);
	});

	test('acquires token when standalone WebSocket clients connect', async () => {
		const manager = createManager();
		await waitForStart(manager);
		fireConnectionCount(2);
		assert.strictEqual(lifetimeService.hasActiveConsumers, true);
	});

	test('releases token only when sessions, standalone WebSocket connections, client GitHub environment registration and scheduled Automation work are gone', async () => {
		const manager = createManager();
		await waitForStart(manager);
		const states: boolean[] = [];
		for (const fire of [
			() => fireActiveSessions(1),
			() => fireConnectionCount(1),
			() => fireGitHubEnvironmentRegistered(true),
			() => fireScheduledWork(true),
			() => fireActiveSessions(0),
			() => fireConnectionCount(0),
			() => fireGitHubEnvironmentRegistered(false),
			() => fireScheduledWork(false),
		]) {
			fire();
			states.push(lifetimeService.hasActiveConsumers);
		}
		assert.deepStrictEqual(states, [true, true, true, true, true, true, true, false]);
	});

	test('scheduled Automation work alone keeps the server alive and is reported again by a restarted host', async () => {
		const manager = createManager();
		await waitForStart(manager);
		fireScheduledWork(true);
		const states = [lifetimeService.hasActiveConsumers];
		starter.fireProcessExit(1);
		states.push(lifetimeService.hasActiveConsumers);
		await manager.ensureStarted();
		fireScheduledWork(true);
		states.push(lifetimeService.hasActiveConsumers);
		assert.deepStrictEqual(states, [true, false, true]);
	});

	test('scheduled Automation work a host reports before the server subscribes keeps the server alive until it ends', async () => {
		// The host reports its state as soon as it registers the channel, before the server subscribes.
		const scheduledWork = ds.add(new Emitter<boolean>());
		const tracker = {
			onDidChangeConnectionCount: Event.None,
			onDidChangeGitHubEnvironmentRegistered: Event.None,
			onDidChangeScheduledWork: scheduledWork.event,
			onDidWithdrawGitHubEnvironmentForPolicy: Event.None,
			waitForConfiguredWebSocketServer: async () => { },
			setAutomationOnly: async () => false,
		};
		const serverChannel = ProxyChannel.fromService(tracker, ds.add(new DisposableStore()));
		starter.connectionTrackerOverride = {
			call: <T>(command: string, arg?: unknown) => serverChannel.call(undefined, command, arg) as Promise<T>,
			listen: <T>(event: string, arg?: unknown) => serverChannel.listen(undefined, event, arg) as Event<T>,
		};
		scheduledWork.fire(true);

		const manager = createManager({ startMode: 'lazy' });
		await manager.ensureStarted();
		// The channel replays earlier reports on a timeout after the first listener.
		await timeout(0);
		const states = [lifetimeService.hasActiveConsumers];
		scheduledWork.fire(false);
		states.push(lifetimeService.hasActiveConsumers);
		assert.deepStrictEqual(states, [true, false]);
	});

	test('a host that reports scheduled Automation work and then fails startup does not keep the server alive', async () => {
		const ready = new DeferredPromise<void>();
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', ready.p);
		const manager = createManager({ startMode: 'lazy' });
		const start = manager.ensureStarted();

		await Promise.resolve();
		fireScheduledWork(true);
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', Promise.resolve());
		ready.error(new Error('listener failed'));
		await start;

		assert.deepStrictEqual({ starts: starter.startCount, held: lifetimeService.hasActiveConsumers }, { starts: 2, held: false });
	});

	test('a lazy manager does not stay alive for scheduled Automation work its stopped host reported during shutdown', async () => {
		const manager = createManager({ startMode: 'lazy' });
		await manager.ensureStarted();
		starter.onShutdown = () => fireScheduledWork(true);

		await lifetimeService.requestShutdown();
		const states = [lifetimeService.hasActiveConsumers];
		lifetimeService.abortShutdown();
		states.push(lifetimeService.hasActiveConsumers);

		assert.deepStrictEqual({ states, starts: starter.startCount }, { states: [true, false], starts: 1 });
	});

	test('a lazy host advertises when scheduled Automations are its only work and clears that on other activity', async () => {
		starter.connectionTrackerChannel.setCallResult('setAutomationOnly', true);
		const manager = createManager({ startMode: 'lazy' });
		await manager.ensureStarted();
		for (const fire of [
			() => fireScheduledWork(true),
			() => fireConnectionCount(1),
			() => fireConnectionCount(0),
			() => fireActiveSessions(1),
			() => fireActiveSessions(0),
			() => fireGitHubEnvironmentRegistered(true),
			() => fireGitHubEnvironmentRegistered(false),
			() => fireScheduledWork(false),
		]) {
			fire();
		}
		const requests = starter.connectionTrackerChannel.calls.filter(call => call.command === 'setAutomationOnly').map(call => (call.arg as boolean[])[0]);
		assert.deepStrictEqual(requests, [true, false, true, false, true, false, true, false]);
	});

	for (const replaced of [true, false]) {
		test(`a lazy host that ${replaced ? 'yields to another server' : 'crashes'} while kept alive only for scheduled Automations is ${replaced ? 'not ' : ''}restarted`, async () => {
			starter.connectionTrackerChannel.setCallResult('setAutomationOnly', true);
			const manager = createManager({ startMode: 'lazy' });
			await manager.ensureStarted();
			fireScheduledWork(true);
			await timeout(0);

			starter.fireProcessExit(replaced ? AgentHostReplacedExitCode : 1);
			const afterExit = { starts: starter.startCount, held: lifetimeService.hasActiveConsumers, errors: telemetryService.errorEvents.length };
			await manager.ensureStarted();

			assert.deepStrictEqual({ afterExit, starts: starter.startCount }, {
				afterExit: { starts: replaced ? 1 : 2, held: false, errors: replaced ? 0 : 1 },
				starts: 2,
			});
		});
	}

	test('process exit resets all signals and clears token', async () => {
		const manager = createManager();
		await waitForStart(manager);
		fireActiveSessions(2);
		fireConnectionCount(1);
		fireGitHubEnvironmentRegistered(true);
		fireScheduledWork(true);
		assert.strictEqual(lifetimeService.hasActiveConsumers, true);

		starter.fireProcessExit(1);
		assert.strictEqual(lifetimeService.hasActiveConsumers, false);
	});

	test('reports unexpected process exit', async () => {
		const manager = createManager();
		await waitForStart(manager);

		starter.fireProcessExit(17);

		assert.deepStrictEqual(telemetryService.errorEvents, [{
			eventName: 'agentHost.processError',
			data: {
				hostLaunchKind: 'vscode_cli',
				kind: 'unexpectedExit',
				code: 17,
				restartCount: 0,
				willRestart: true,
				isError: true,
			},
		}]);
	});

	test('restarts a host that exits at a client\'s request without reporting a crash or using the restart budget', async () => {
		const manager = createManager();
		await waitForStart(manager);

		for (let i = 0; i < 7; i++) {
			starter.fireProcessExit(AgentHostRestartRequestedExitCode);
			await waitForStart(manager);
		}

		assert.deepStrictEqual({ startCount: starter.startCount, errors: telemetryService.errorEvents }, { startCount: 8, errors: [] });
	});

	test('reports process start failure', async () => {
		const error = new Error('test start failure');
		error.stack = 'test start failure stack';
		starter.failNextStart(error);
		const manager = createManager();
		await waitForStart(manager);

		assert.deepStrictEqual(telemetryService.errorEvents, [{
			eventName: 'agentHost.processError',
			data: {
				hostLaunchKind: 'vscode_cli',
				kind: 'startFailed',
				restartCount: 0,
				willRestart: true,
				isError: true,
				callstack: 'test start failure stack',
				msg: 'test start failure',
			},
		}]);
	});

	test('starts eagerly by default', async () => {
		const manager = createManager();

		await manager.ensureStarted();
		assert.strictEqual(starter.startCount, 1);
	});

	test('does not start lazily until requested', async () => {
		const manager = createManager({ startMode: 'lazy' });

		assert.strictEqual(starter.startCount, 0);
		await manager.ensureStarted();
		assert.strictEqual(starter.startCount, 1);
	});

	test('shares concurrent lazy startup', async () => {
		const manager = createManager({ startMode: 'lazy' });

		await Promise.all([
			manager.ensureStarted(),
			manager.ensureStarted(),
		]);
		assert.strictEqual(starter.startCount, 1);
	});

	test('restarts after a lazy agent host crash', async () => {
		const manager = createManager({ startMode: 'lazy' });
		await manager.ensureStarted();

		starter.fireProcessExit(1);
		await manager.ensureStarted();
		assert.strictEqual(starter.startCount, 2);
	});

	test('waits for the configured WebSocket listener before resolving startup', async () => {
		const ready = new DeferredPromise<void>();
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', ready.p);
		const manager = createManager({ startMode: 'lazy' });
		const start = manager.ensureStarted();
		let started = false;
		void start.then(() => started = true);

		await Promise.resolve();
		assert.strictEqual(started, false);

		await ready.complete();
		await start;
		assert.strictEqual(started, true);
	});

	test('disposes the agent host connection when the manager shuts down during startup', async () => {
		const ready = new DeferredPromise<void>();
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', ready.p);
		const manager = createManager({ startMode: 'lazy' });
		const start = manager.ensureStarted();

		await Promise.resolve();
		manager.dispose();
		await ready.complete();
		await start;

		assert.strictEqual(starter.connectionStores[0].isDisposed, true);
	});

	test('allows a new explicit start after exhausting crash restarts', async () => {
		const manager = createManager({ startMode: 'lazy' });
		await manager.ensureStarted();

		for (let i = 0; i <= 5; i++) {
			starter.fireProcessExit(1);
			await manager.ensureStarted();
		}
		starter.fireProcessExit(1);
		await manager.ensureStarted();

		assert.strictEqual(starter.startCount, 8);
	});

	test('keeps the original request pending while a transient start failure is retried', async () => {
		const manager = createManager({ startMode: 'lazy' });
		starter.failNextStart(new Error('transient'));

		await manager.ensureStarted();

		assert.strictEqual(starter.startCount, 2);
	});

	test('does not double-restart when the host exits during startup', async () => {
		const ready = new DeferredPromise<void>();
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', ready.p);
		const manager = createManager({ startMode: 'lazy' });
		const start = manager.ensureStarted();

		await Promise.resolve();
		// The IPC client rejects in-flight requests before surfacing the exit, so
		// both the readiness rejection and the exit event race to restart.
		starter.connectionTrackerChannel.setCallResult('waitForConfiguredWebSocketServer', Promise.resolve());
		ready.error(new Error('canceled'));
		starter.fireProcessExit(1);
		await start;

		assert.strictEqual(starter.startCount, 2);
	});

	test('stops after five restarts and disposes every exited connection', async () => {
		const manager = createManager();
		await waitForStart(manager);

		for (let restartCount = 0; restartCount < 5; restartCount++) {
			starter.fireProcessExit(17);
			await waitForStart(manager);
		}

		// The next crash exhausts the restart budget, so no automatic restart follows.
		starter.fireProcessExit(17);
		await Promise.resolve();

		assert.deepStrictEqual({
			startCount: starter.startCount,
			allConnectionsDisposed: starter.connectionStores.every(store => store.isDisposed),
			willRestart: telemetryService.errorEvents.map(event => readWillRestart(event.data)),
		}, {
			startCount: 6,
			allConnectionsDisposed: true,
			willRestart: [true, true, true, true, true, false],
		});
	});
});
