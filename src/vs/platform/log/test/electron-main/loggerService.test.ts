/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { BufferReader, BufferWriter, deserialize, IChannel, serialize } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AbstractMessageLogger, LogLevel } from '../../common/log.js';
import { LoggerChannelClient } from '../../common/logIpc.js';
import { LoggerChannel } from '../../electron-main/logIpc.js';
import { LoggerMainService } from '../../electron-main/loggerService.js';

class TestLogger extends AbstractMessageLogger {
	readonly messages: string[] = [];

	protected log(_level: LogLevel, message: string): void {
		this.messages.push(message);
	}
}

class TestLoggerMainService extends LoggerMainService {
	protected override doCreateLogger(_resource: URI, level: LogLevel): TestLogger {
		const logger = new TestLogger();
		logger.setLevel(level);
		return logger;
	}
}

/**
 * Connects a client to the main process channel with serialized values. Requests and notifications are
 * queued so that tests can deliver them in the same order as IPC would, including stale notifications.
 */
class QueuedChannel extends Disposable implements IChannel {
	private readonly requests: (() => Promise<void>)[] = [];
	private readonly notifications: (() => void)[] = [];

	constructor(private readonly server: LoggerChannel) {
		super();
	}

	private roundTrip<T>(value: T): T {
		const writer = new BufferWriter();
		try {
			serialize(writer, value);
			return deserialize(new BufferReader(writer.buffer));
		} finally {
			writer.dispose();
		}
	}

	call<T>(command: string, arg?: object): Promise<T> {
		return new Promise<T>(resolve => this.requests.push(async () => {
			resolve(this.roundTrip(await this.server.call(undefined, command, this.roundTrip(arg))));
		}));
	}

	listen<T>(event: string, windowId?: number): Event<T> {
		const emitter = this._register(new Emitter<T>());
		this._register(this.server.listen(undefined, event, windowId)((value: T) => {
			const serialized = this.roundTrip(value);
			this.notifications.push(() => emitter.fire(serialized));
		}));
		return emitter.event;
	}

	async flushRequests(): Promise<void> {
		while (this.requests.length) {
			await this.requests.shift()!();
		}
	}

	flushNotifications(): void {
		while (this.notifications.length) {
			this.notifications.shift()!();
		}
	}
}

suite('LoggerMainService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const logsHome = URI.file('/logs');
	const resource = URI.file('/logs/terminal.log');

	function setup(...windowIds: (number | undefined)[]) {
		const main = store.add(new TestLoggerMainService(LogLevel.Info, logsHome));
		const server = store.add(new LoggerChannel(main));
		const channels = windowIds.map(() => store.add(new QueuedChannel(server)));
		const clients = windowIds.map((windowId, index) => store.add(new LoggerChannelClient(windowId, LogLevel.Info, logsHome, [], channels[index])));
		const flush = async () => {
			// Requests of one client can notify all clients
			for (const channel of channels) {
				await channel.flushRequests();
			}
			for (const channel of channels) {
				channel.flushNotifications();
			}
		};
		return { main, clients, flush };
	}

	for (const closedWindow of [1, 2]) {
		test(`keeps a logger shared by two windows when window ${closedWindow} closes`, async () => {
			const { main, clients, flush } = setup(1, 2);
			const loggers = clients.map(client => client.createLogger(resource));
			await flush();

			main.deregisterLoggers(closedWindow);
			const survivor = closedWindow === 1 ? 1 : 0;
			main.setLogLevel(resource, LogLevel.Trace);
			await flush();
			loggers[survivor].trace('still logging');
			await flush();

			assert.deepStrictEqual({
				clientLogger: clients[survivor].getLogger(resource) === loggers[survivor],
				level: loggers[survivor].getLevel(),
				messages: (main.getLogger(resource) as TestLogger).messages,
			}, { clientLogger: true, level: LogLevel.Trace, messages: ['still logging'] });

			main.deregisterLoggers(survivor + 1);
			assert.strictEqual(main.getRegisteredLogger(resource), undefined);
		});
	}

	test('keeps a replacement logger when the removal of the previous logger arrives late', async () => {
		const { main, clients: [client], flush } = setup(1);
		client.createLogger(resource);
		await flush();

		client.deregisterLogger(resource);
		const replacement = client.createLogger(resource);
		await flush();
		main.setLogLevel(resource, LogLevel.Trace);
		await flush();
		replacement.trace('after replacement');
		await flush();

		assert.deepStrictEqual({
			clientLogger: client.getLogger(resource) === replacement,
			level: replacement.getLevel(),
			messages: (main.getLogger(resource) as TestLogger).messages,
		}, { clientLogger: true, level: LogLevel.Trace, messages: ['after replacement'] });
	});

	test('keeps a shared process logger when a window with the same logger closes', async () => {
		const { main, clients: [sharedProcess, window], flush } = setup(undefined, 1);
		const logger = sharedProcess.createLogger(resource);
		window.createLogger(resource);
		await flush();

		main.deregisterLoggers(1);
		await flush();
		logger.info('shared process');
		await flush();

		assert.deepStrictEqual({
			clientLogger: sharedProcess.getLogger(resource) === logger,
			messages: (main.getLogger(resource) as TestLogger).messages,
		}, { clientLogger: true, messages: ['shared process'] });
	});

	test('removes the logger of a closed window from other clients', async () => {
		const { main, clients: [sharedProcess, window], flush } = setup(undefined, 1);
		window.createLogger(resource);
		await flush();
		const registeredBeforeClose = !!sharedProcess.getRegisteredLogger(resource);

		main.deregisterLoggers(1);
		await flush();

		assert.deepStrictEqual({ registeredBeforeClose, registeredAfterClose: !!sharedProcess.getRegisteredLogger(resource) }, { registeredBeforeClose: true, registeredAfterClose: false });
	});
});
