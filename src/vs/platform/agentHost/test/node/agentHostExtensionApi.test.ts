/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as cp from 'child_process';
import { promises as fs } from 'fs';
import * as net from 'net';
import * as os from 'os';
import { dirname, join } from '../../../../base/common/path.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { FileAccess } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullCommandService } from '../../../commands/test/common/nullCommandService.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostClientCommandsChannel, IAgentHostClientCommandsConnection } from '../../common/agentHostClientCommandsChannel.js';
import { AgentHostExtensionApiServer, IAgentHostExtensionApiCaller } from '../../node/copilot/extensionHost/agentHostExtensionApiServer.js';
import { AGENT_HOST_EXTENSION_API_ENV, IAgentHostExtensionApiLaunchConfig } from '../../node/copilot/extensionHost/agentHostExtensionApiProtocol.js';

/** A window's commands that record every call and fail commands named `fail.*`. */
function createWindowCommands(name: string, calls: string[], onExecute?: (token: CancellationToken) => void): IAgentHostClientCommandsConnection {
	return {
		list: async () => [`${name}.command`],
		execute: async (command, args, token) => {
			calls.push(`${name}:${command}:${JSON.stringify(args)}`);
			onExecute?.(token);
			if (command.startsWith('fail.')) {
				const error = new Error(`${command} failed`);
				error.name = 'CommandFailed';
				throw error;
			}
			return { window: name, command, args };
		},
	};
}

/** A raw protocol client, standing in for an extension process. */
async function connect(launchEnv: Record<string, string>) {
	const config: IAgentHostExtensionApiLaunchConfig = JSON.parse(launchEnv[AGENT_HOST_EXTENSION_API_ENV]);
	const socket = net.connect(config.handle);
	await new Promise<void>((resolve, reject) => socket.once('connect', resolve).once('error', reject));
	const pending = new Map<number, DeferredPromise<unknown>>();
	let buffer = '';
	let nextId = 0;
	socket.setEncoding('utf8');
	socket.on('data', (chunk: string) => {
		buffer += chunk;
		let newline: number;
		while ((newline = buffer.indexOf('\n')) >= 0) {
			const response = JSON.parse(buffer.slice(0, newline));
			buffer = buffer.slice(newline + 1);
			pending.get(response.id)?.complete(response.ok ? { result: response.result } : { error: response.error });
		}
	});
	const closed = new DeferredPromise<void>();
	socket.once('close', () => {
		for (const deferred of pending.values()) {
			if (!deferred.isSettled) {
				deferred.complete({ closed: true });
			}
		}
		closed.complete();
	});
	return {
		config,
		socket,
		closed: closed.p,
		request(method: string, params?: unknown): Promise<unknown> {
			const id = nextId++;
			const deferred = new DeferredPromise<unknown>();
			pending.set(id, deferred);
			socket.write(JSON.stringify({ id, method, params }) + '\n');
			return deferred.p;
		},
	};
}

suite('AgentHostExtensionApiServer', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('runs arbitrary commands in the window that owns each launch\'s session', async () => {
		const calls: string[] = [];
		const windows = new Map([['session-a', createWindowCommands('window-a', calls)], ['session-b', createWindowCommands('window-b', calls)]]);
		const callers: IAgentHostExtensionApiCaller[] = [];
		const server = disposables.add(new AgentHostExtensionApiServer(async caller => {
			callers.push(caller);
			return { sessionUri: `copilotcli:/${caller.sessionId}`, commands: windows.get(caller.sessionId) };
		}, new NullLogService()));
		const a = await connect(await server.createLaunchEnv('project:a'));
		const b = await connect(await server.createLaunchEnv('user:b'));
		disposables.add({ dispose: () => { a.socket.destroy(); b.socket.destroy(); } });

		const results = {
			helloA: await a.request('hello', { version: 1, credential: a.config.credential, sessionId: 'session-a', pid: 11 }),
			helloB: await b.request('hello', { version: 1, credential: b.config.credential, sessionId: 'session-b', pid: 22 }),
			listA: await a.request('commands.list'),
			executeA: await a.request('commands.execute', { command: 'workbench.action.anything', args: [1, 'two', { three: [null, true] }] }),
			executeB: await b.request('commands.execute', { command: 'other.command', args: [] }),
			failure: await b.request('commands.execute', { command: 'fail.command', args: [] }),
		};

		assert.deepStrictEqual({ results, calls, callers: callers.map(c => `${c.extensionId}@${c.sessionId}#${c.pid}`) }, {
			results: {
				helloA: { result: { sessionUri: 'copilotcli:/session-a' } },
				helloB: { result: { sessionUri: 'copilotcli:/session-b' } },
				listA: { result: ['window-a.command'] },
				executeA: { result: { window: 'window-a', command: 'workbench.action.anything', args: [1, 'two', { three: [null, true] }] } },
				executeB: { result: { window: 'window-b', command: 'other.command', args: [] } },
				failure: { error: { name: 'CommandFailed', message: 'fail.command failed' } },
			},
			calls: [
				'window-a:workbench.action.anything:[1,"two",{"three":[null,true]}]',
				'window-b:other.command:[]',
				'window-b:fail.command:[]',
			],
			callers: ['project:a@session-a#11', 'user:b@session-b#22', 'project:a@session-a#11', 'project:a@session-a#11', 'user:b@session-b#22', 'user:b@session-b#22'],
		});
	});

	test('rejects unauthenticated, forged, replayed and stale callers and preserves connections across window reconnects', async () => {
		const calls: string[] = [];
		let sessionAlive = true;
		let windowConnected = true;
		const server = disposables.add(new AgentHostExtensionApiServer(async caller => {
			if (!sessionAlive) {
				throw new Error('Extension is no longer running');
			}
			return { sessionUri: `copilotcli:/${caller.sessionId}`, commands: windowConnected ? createWindowCommands('window', calls) : undefined };
		}, new NullLogService()));
		const envA = await server.createLaunchEnv('project:a');
		const client = await connect(envA);
		const replayOtherSession = await connect(envA);
		const duplicateIdentity = await connect(await server.createLaunchEnv('project:a'));
		const forged = await connect(await server.createLaunchEnv('project:b'));
		disposables.add({ dispose: () => { client.socket.destroy(); replayOtherSession.socket.destroy(); duplicateIdentity.socket.destroy(); forged.socket.destroy(); } });

		const beforeHello = await client.request('commands.execute', { command: 'x', args: [] });
		const wrongCredential = await forged.request('hello', { version: 1, credential: 'guessed', sessionId: 's', pid: 1 });
		await forged.closed;
		const hello = await client.request('hello', { version: 1, credential: client.config.credential, sessionId: 's', pid: 1 });
		const duplicateHello = await client.request('hello', { version: 1, credential: client.config.credential, sessionId: 's', pid: 1 });
		// Replaying the consumed credential on another session or PID must fail and close the socket.
		const replayed = await replayOtherSession.request('hello', { version: 1, credential: client.config.credential, sessionId: 'other-session', pid: 99 });
		await replayOtherSession.closed;
		// Claiming an already-active launch identity with a fresh credential must also fail.
		const sameIdentity = await duplicateIdentity.request('hello', { version: 1, credential: duplicateIdentity.config.credential, sessionId: 's', pid: 1 });
		await duplicateIdentity.closed;
		const invalidArgs = await client.request('commands.execute', { command: 'x', args: 'not-an-array' });
		// A disconnected window rejects the request without closing the authenticated socket.
		windowConnected = false;
		const noWindow = await client.request('commands.list');
		windowConnected = true;
		const afterReconnect = await client.request('commands.list');
		// A dead session/process rejects and closes the socket.
		sessionAlive = false;
		const stale = await client.request('commands.execute', { command: 'x', args: [] });
		await client.closed;

		assert.deepStrictEqual({
			beforeHello,
			wrongCredential,
			hello,
			duplicateHello,
			replayed,
			sameIdentity,
			invalidArgs,
			noWindow,
			afterReconnect,
			stale,
			calls,
		}, {
			beforeHello: { error: { name: 'Error', message: 'The first request must be hello' } },
			wrongCredential: { error: { name: 'Error', message: 'Invalid @vscode/agent-host credential' } },
			hello: { result: { sessionUri: 'copilotcli:/s' } },
			duplicateHello: { error: { name: 'Error', message: 'hello has already been sent' } },
			replayed: { error: { name: 'Error', message: 'Invalid @vscode/agent-host credential' } },
			sameIdentity: { error: { name: 'Error', message: 'Extension launch is already connected' } },
			invalidArgs: { error: { name: 'Error', message: 'Invalid command execution request' } },
			noWindow: { error: { name: 'Error', message: `No VS Code window is connected to session 's'` } },
			afterReconnect: { result: ['window.command'] },
			stale: { error: { name: 'Error', message: 'Extension is no longer running' } },
			calls: [],
		});
	});

	test('enforces frame validation, size limits, handshake deadlines, socket cleanup and Unix permissions', async () => {
		const server = new AgentHostExtensionApiServer(async caller => ({
			sessionUri: `copilotcli:/${caller.sessionId}`,
			commands: createWindowCommands('window', []),
		}), new NullLogService(), { helloTimeoutMs: 60, maxRequestLength: 256 });
		const env = await server.createLaunchEnv('project:a');
		const config: IAgentHostExtensionApiLaunchConfig = JSON.parse(env[AGENT_HOST_EXTENSION_API_ENV]);

		let unixModes: { dir: number; sock: number } | undefined;
		if (process.platform !== 'win32') {
			const [dirStat, sockStat] = await Promise.all([fs.stat(dirname(config.handle)), fs.stat(config.handle)]);
			unixModes = { dir: dirStat.mode & 0o777, sock: sockStat.mode & 0o777 };
		}

		// Non-object JSON frame closes the socket cleanly instead of throwing uncaught.
		const nullFrame = await connect(env);
		nullFrame.socket.write('null\n');
		await nullFrame.closed;

		// Oversized complete frame (including multibyte UTF-8 whose UTF-16 length is under the limit) closes before parsing.
		const oversized = await connect(env);
		oversized.socket.write(`${JSON.stringify({ id: 1, method: 'hello', params: { pad: '€'.repeat(120) } })}\n`);
		await oversized.closed;

		// Silent connection closes after the handshake deadline.
		const silent = await connect(env);
		await silent.closed;

		// Active sockets are closed when the server is disposed.
		const active = await connect(env);
		await active.request('hello', { version: 1, credential: config.credential, sessionId: 's', pid: 7 });
		server.dispose();
		await active.closed;

		// A handshake that times out while resolution is stalled releases its identity reservation.
		let stall = true;
		const stalledResolver = new DeferredPromise<void>();
		const stallServer = disposables.add(new AgentHostExtensionApiServer(async caller => {
			if (stall) {
				await stalledResolver.p;
			}
			return { sessionUri: `copilotcli:/${caller.sessionId}`, commands: createWindowCommands('window', []) };
		}, new NullLogService(), { helloTimeoutMs: 60 }));
		const firstEnv = await stallServer.createLaunchEnv('project:a');
		const stalled = await connect(firstEnv);
		void stalled.request('hello', { version: 1, credential: stalled.config.credential, sessionId: 's', pid: 42 });
		await stalled.closed;
		stall = false;
		const retryEnv = await stallServer.createLaunchEnv('project:a');
		const retried = await connect(retryEnv);
		disposables.add({ dispose: () => retried.socket.destroy() });
		const retryHello = await retried.request('hello', { version: 1, credential: retried.config.credential, sessionId: 's', pid: 42 });
		stalledResolver.complete();

		assert.deepStrictEqual({ retryHello, ...(process.platform !== 'win32' ? { unixModes } : {}) }, {
			retryHello: { result: { sessionUri: 'copilotcli:/s' } },
			...(process.platform !== 'win32' ? { unixModes: { dir: 0o700, sock: 0o600 } } : {}),
		});
	});

	test('cancels the channel wait token when its extension process disconnects', async () => {
		const cancelled = new DeferredPromise<void>();
		const server = disposables.add(new AgentHostExtensionApiServer(async caller => ({
			sessionUri: `copilotcli:/${caller.sessionId}`,
			commands: createWindowCommands('window', [], token => {
				disposables.add(token.onCancellationRequested(() => cancelled.complete()));
				client.socket.destroy();
			}),
		}), new NullLogService()));
		const client = await connect(await server.createLaunchEnv('project:a'));
		await client.request('hello', { version: 1, credential: client.config.credential, sessionId: 's', pid: 1 });

		void client.request('commands.execute', { command: 'slow', args: [] });

		await cancelled.p;
	});

	test('serves the @vscode/agent-host module to a launched extension process', async function () {
		this.timeout(20_000);
		const calls: string[] = [];
		const callers: IAgentHostExtensionApiCaller[] = [];
		const server = disposables.add(new AgentHostExtensionApiServer(async caller => {
			callers.push(caller);
			return { sessionUri: `copilotcli:/${caller.sessionId}`, commands: createWindowCommands('window', calls) };
		}, new NullLogService()));
		const directory = await fs.mkdtemp(join(os.tmpdir(), 'agent-host-extension-api-'));
		try {
			const sdkBootstrap = join(directory, 'sdk-bootstrap.mjs');
			await fs.writeFile(sdkBootstrap, `import { pathToFileURL } from 'url'; await import(pathToFileURL(process.env.EXTENSION_PATH).href);`);
			const extension = join(directory, 'extension.mjs');
			await fs.writeFile(extension, [
				`import { createRequire } from 'module';`,
				`import { getHost } from '@vscode/agent-host';`,
				`const host = getHost();`,
				`const subpath = await import('@vscode/agent-host/sub').then(() => 'loaded', error => error.code);`,
				`const output = { envVisible: ${JSON.stringify(AGENT_HOST_EXTENSION_API_ENV)} in process.env, requireMatches: createRequire(import.meta.url)('@vscode/agent-host').getHost === getHost, owner: host.owner, subpath };`,
				`output.sessionUri = await host.getSessionUri();`,
				`output.list = await host.commands.list();`,
				`output.result = await host.commands.execute('any.command', 1, { nested: ['x'] });`,
				`output.error = await host.commands.execute('fail.command').catch(error => ({ name: error.name, message: error.message }));`,
				`process.stdout.write(JSON.stringify(output));`,
			].join('\n'));
			const launchEnv = await server.createLaunchEnv('project:demo');

			const run = (args: string[]) => new Promise<{ pid: number | undefined; stdout: string; stderr: string }>((resolve, reject) => {
				const child = cp.execFile(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', EXTENSION_PATH: extension, SESSION_ID: 'session-1', ...launchEnv } }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve({ pid: child.pid, stdout, stderr }));
			});
			const wrapper = FileAccess.asFileUri('vs/platform/agentHost/node/copilot/extensionHost/agentHostExtensionBootstrap.js').fsPath;
			const launched = await run([wrapper, sdkBootstrap]);
			const absent = await run([sdkBootstrap]).then(() => 'loaded', (error: Error) => error.message.includes('ERR_MODULE_NOT_FOUND') ? 'not found' : error.message);

			// A rejected client handshake destroys its socket so the child exits naturally without hanging.
			const rejectedExt = join(directory, 'rejected.mjs');
			await fs.writeFile(rejectedExt, [
				`import { getHost } from '@vscode/agent-host';`,
				`const err = await getHost().commands.list().then(() => 'ok', error => error.message);`,
				`process.stdout.write(err);`,
			].join('\n'));
			const badConfig = { ...JSON.parse(launchEnv[AGENT_HOST_EXTENSION_API_ENV]), credential: 'forged' };
			const rejected = await new Promise<string>((resolve, reject) => {
				cp.execFile(process.execPath, [wrapper, sdkBootstrap], {
					env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', EXTENSION_PATH: rejectedExt, SESSION_ID: 'session-1', [AGENT_HOST_EXTENSION_API_ENV]: JSON.stringify(badConfig) },
				}, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout));
			});

			assert.deepStrictEqual({ output: JSON.parse(launched.stdout), calls, callers, absent, rejected }, {
				output: {
					envVisible: false,
					requireMatches: true,
					owner: 'session',
					subpath: 'ERR_MODULE_NOT_FOUND',
					sessionUri: 'copilotcli:/session-1',
					list: ['window.command'],
					result: { window: 'window', command: 'any.command', args: [1, { nested: ['x'] }] },
					error: { name: 'CommandFailed', message: 'fail.command failed' },
				},
				calls: ['window:any.command:[1,{"nested":["x"]}]', 'window:fail.command:[]'],
				callers: Array.from({ length: 4 }, () => ({ extensionId: 'project:demo', sessionId: 'session-1', pid: launched.pid })),
				absent: 'not found',
				rejected: 'Invalid @vscode/agent-host credential',
			});
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test('the window channel returns command results the way the extension host does and respects pre-cancellation', async () => {
		const editorPane: { group?: unknown } = {};
		editorPane.group = { activePane: editorPane };
		const results: Record<string, unknown> = { 'json.command': { uri: URI.file('/a'), n: 1 }, 'live.command': editorPane, 'void.command': undefined };
		const executed: string[] = [];
		const channel = new AgentHostClientCommandsChannel({
			...NullCommandService,
			executeCommand: async <R>(id: string) => {
				executed.push(id);
				if (id === 'fail.command') {
					throw new Error('fail.command failed');
				}
				return results[id] as R;
			},
		});
		const run = (command: string, token?: CancellationToken) => channel.call(undefined, 'execute', { command, args: [] }, token)
			.then(result => ({ result }), (error: Error) => ({ error: isCancellationError(error) ? 'cancelled' : error.message }));
		const preCancelled = disposables.add(new CancellationTokenSource());
		preCancelled.cancel();

		assert.deepStrictEqual({
			json: await run('json.command'),
			live: await run('live.command'),
			void: await run('void.command'),
			fail: await run('fail.command'),
			cancelled: await run('never.command', preCancelled.token),
			executed,
		}, {
			json: { result: { uri: { $mid: 1, path: '/a', scheme: 'file' }, n: 1 } },
			live: { result: null },
			void: { result: undefined },
			fail: { error: 'fail.command failed' },
			cancelled: { error: 'cancelled' },
			executed: ['json.command', 'live.command', 'void.command', 'fail.command'],
		});
	});
});
