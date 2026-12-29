/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Schemas } from '../../../../base/common/network.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostIpcChannelTransport } from '../../browser/agentHostIpcChannelTransport.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import type { IAgentHostIpcConnectionOptions } from '../../common/agentService.js';
import { AhpJsonlLogger } from '../../common/ahpJsonlLogger.js';
import { getProtocolMessageSize } from '../../common/state/sessionTransport.js';

class FakeChannel extends Disposable implements IChannel {
	readonly frameEmitter = this._register(new Emitter<string>());
	readonly closeEmitter = this._register(new Emitter<void>());
	readonly calls: { command: string; arg: unknown }[] = [];
	readonly connectCalled = new DeferredPromise<void>();
	connectResult: Promise<void> = Promise.resolve();
	sendResult: Promise<void> = Promise.resolve();

	call<T>(command: string, arg?: unknown): Promise<T> {
		this.calls.push({ command, arg });
		if (command === 'connect') {
			this.connectCalled.complete();
			return this.connectResult as Promise<T>;
		}
		if (command === 'send') {
			return this.sendResult as Promise<T>;
		}
		return Promise.resolve(undefined as T);
	}

	listen<T>(event: string): Event<T> {
		if (event === 'frame') {
			return this.frameEmitter.event as Event<unknown> as Event<T>;
		}
		if (event === 'close') {
			return this.closeEmitter.event as Event<unknown> as Event<T>;
		}
		throw new Error(`Unknown event: ${event}`);
	}
}

suite('AgentHostIpcChannelTransport', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves original IPC JSON sizes for windowed delivery', async () => {
		const channel = ds.add(new FakeChannel());
		const transport = ds.add(new AgentHostIpcChannelTransport(channel));
		const sizes: number[] = [];
		ds.add(transport.onMessage(message => sizes.push(getProtocolMessageSize(message))));
		await transport.connect();
		const text = '{ "jsonrpc":"2.0", "method":"tcp/data", "params": { "channel":"ahp-tcp:/test", "data":"\\u005aA==" } }';
		channel.frameEmitter.fire(text);
		assert.deepStrictEqual(sizes, [text.length * 2]);
	});

	test('round-trips frames in both directions', async () => {
		const channel = ds.add(new FakeChannel());
		const transport = ds.add(new AgentHostIpcChannelTransport(channel));

		const received: unknown[] = [];
		ds.add(transport.onMessage(msg => received.push(msg)));

		let closed = 0;
		ds.add(transport.onClose(() => closed++));

		await transport.connect();
		assert.deepStrictEqual(channel.calls, [{ command: 'connect', arg: undefined }]);
		assert.strictEqual(transport.isOpen, true);

		// Inbound frame from server
		channel.frameEmitter.fire('{"jsonrpc":"2.0","id":1,"result":{}}');
		assert.deepStrictEqual(received, [{ jsonrpc: '2.0', id: 1, result: {} }]);

		// Outbound send is serialized to a string
		transport.send({ jsonrpc: '2.0', id: 2, result: {} });
		assert.deepStrictEqual(channel.calls.at(-1), {
			command: 'send',
			arg: '{"jsonrpc":"2.0","id":2,"result":{}}',
		});

		// Server-initiated close
		channel.closeEmitter.fire();
		assert.strictEqual(closed, 1);
		assert.strictEqual(transport.isOpen, false);
	});

	test('drops send when transport is not open', async () => {
		const channel = ds.add(new FakeChannel());
		const transport = ds.add(new AgentHostIpcChannelTransport(channel));

		let closed = 0;
		ds.add(transport.onClose(() => closed++));

		// send before connect → drops + forces close once
		transport.send({ jsonrpc: '2.0', id: 1, result: {} });
		assert.strictEqual(closed, 1);
		assert.strictEqual(channel.calls.find(c => c.command === 'send'), undefined);
	});

	for (const close of ['close', 'dispose'] as const) {
		test(`rejects a pending IPC connect on ${close} without waiting for the channel`, async () => {
			const channel = ds.add(new FakeChannel());
			const connectResult = new DeferredPromise<void>();
			channel.connectResult = connectResult.p;
			const transport = ds.add(new AgentHostIpcChannelTransport(channel));
			let closed = 0;
			ds.add(transport.onClose(() => closed++));
			const rejected = assert.rejects(transport.connect(), /Transport is (closed|disposed)/);
			await channel.connectCalled.p;

			if (close === 'close') {
				channel.closeEmitter.fire();
			} else {
				transport.dispose();
			}
			await rejected;
			await connectResult.complete();
			await assert.rejects(transport.connect(), /Transport is (closed|disposed)/);
			channel.closeEmitter.fire();
			transport.dispose();

			assert.deepStrictEqual({ closed, isOpen: transport.isOpen, calls: channel.calls.map(call => call.command) }, {
				closed: 1,
				isOpen: false,
				calls: close === 'dispose' ? ['connect', 'close'] : ['connect'],
			});
		});

		test(`rejects connect if ${close} races with successful IPC completion`, async () => {
			const channel = ds.add(new FakeChannel());
			const connectResult = new DeferredPromise<void>();
			channel.connectResult = connectResult.p;
			const transport = ds.add(new AgentHostIpcChannelTransport(channel));
			const rejected = assert.rejects(transport.connect(), /Transport is (closed|disposed)/);
			await channel.connectCalled.p;

			connectResult.complete();
			if (close === 'close') {
				channel.closeEmitter.fire();
			} else {
				transport.dispose();
			}

			await rejected;
			assert.strictEqual(transport.isOpen, false);
		});
	}

	test('preserves IPC connect errors', async () => {
		const channel = ds.add(new FakeChannel());
		const error = new Error('IPC connection failed');
		channel.connectResult = Promise.reject(error);
		const transport = ds.add(new AgentHostIpcChannelTransport(channel));

		await assert.rejects(transport.connect(), error);
		assert.strictEqual(transport.isOpen, false);
	});

	test('waits for the resolver environment before connecting', async () => {
		const channel = ds.add(new FakeChannel());
		const options = new DeferredPromise<IAgentHostIpcConnectionOptions>();
		const transport = ds.add(new AgentHostIpcChannelTransport(channel, undefined, AgentHostClientConnectionKind.RemoteExtensionHost, () => options.p));
		const connecting = transport.connect();
		const callsBeforeResolution = channel.calls.length;
		await options.complete({ env: { GITHUB_TOKEN: 'codespace-token', GH_TOKEN: null } });
		await connecting;

		assert.deepStrictEqual({ callsBeforeResolution, calls: channel.calls }, {
			callsBeforeResolution: 0,
			calls: [{ command: 'connect', arg: { env: { GITHUB_TOKEN: 'codespace-token', GH_TOKEN: null } } }],
		});
	});

	test('does not connect after disposal while resolving the environment', async () => {
		const channel = ds.add(new FakeChannel());
		const options = new DeferredPromise<IAgentHostIpcConnectionOptions>();
		const transport = ds.add(new AgentHostIpcChannelTransport(channel, undefined, AgentHostClientConnectionKind.RemoteExtensionHost, () => options.p));
		const rejected = assert.rejects(transport.connect(), /Transport is disposed/);
		transport.dispose();
		await rejected;
		await options.complete({ env: { GITHUB_TOKEN: 'codespace-token' } });

		assert.deepStrictEqual(channel.calls, []);
	});

	test('connects without overrides when the connection options are unavailable', async () => {
		const channel = ds.add(new FakeChannel());
		const transport = ds.add(new AgentHostIpcChannelTransport(channel, undefined, AgentHostClientConnectionKind.RemoteExtensionHost, async () => undefined));

		await transport.connect();

		assert.deepStrictEqual({ calls: channel.calls, isOpen: transport.isOpen }, {
			calls: [{ command: 'connect', arg: undefined }],
			isOpen: true,
		});
	});

	test('surfaces unexpected connection option errors without starting the host', async () => {
		const channel = ds.add(new FakeChannel());
		const transport = ds.add(new AgentHostIpcChannelTransport(channel, undefined, AgentHostClientConnectionKind.RemoteExtensionHost, async () => {
			throw new Error('Remote authority resolution failed');
		}));

		await assert.rejects(transport.connect(), /Remote authority resolution failed/);
		assert.deepStrictEqual(channel.calls, []);
	});

	test('logs real frames and redacts authentication tokens', async () => {
		const channel = ds.add(new FakeChannel());
		const fileService = createInMemoryFileService(ds, Schemas.file);
		const logger = ds.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'local-client', connectionId: 'local-client', transport: 'local' },
			fileService,
			new NullLogService(),
		));
		const transport = ds.add(new AgentHostIpcChannelTransport(channel, logger, AgentHostClientConnectionKind.RemoteExtensionHost, async () => ({
			env: { GITHUB_TOKEN: 'secret-environment-token' },
		})));

		await transport.connect();
		transport.send({ jsonrpc: '2.0', id: 1, method: 'authenticate', params: { channel: 'ahp-root://', resource: 'https://example.com', token: 'secret-token' } });
		channel.frameEmitter.fire('{"jsonrpc":"2.0","id":1,"result":{}}');
		await logger.flush();

		const entries = (await fileService.readFile(logger.resource)).value.toString().split('\n').filter(Boolean).map(line => JSON.parse(line));
		assert.deepStrictEqual(entries.map(entry => ({
			id: entry.id,
			method: entry.method,
			params: entry.params,
			dir: entry._ahpLog.dir,
			byteLength: entry._ahpLog.byteLength,
		})), [
			{ id: 1, method: 'authenticate', params: { channel: 'ahp-root://', resource: 'https://example.com', token: '<redacted>' }, dir: 'c2s', byteLength: 139 },
			{ id: 1, method: undefined, params: undefined, dir: 's2c', byteLength: 36 },
		]);
	});
});
