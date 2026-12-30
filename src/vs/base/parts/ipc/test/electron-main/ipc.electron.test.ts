/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { timeout } from '../../../../common/async.js';
import { VSBuffer } from '../../../../common/buffer.js';
import { Emitter, Event } from '../../../../common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { IPCClient } from '../../common/ipc.js';
import { Server } from '../../electron-main/ipc.electron.js';

suite('Electron IPC server', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a replacement renderer does not receive old events with reused request IDs', async () => {
		const messageSource = new EventEmitter();
		const server = store.add(new Server(messageSource));
		const pending: VSBuffer[] = [];
		const sender = Object.assign(new EventEmitter(), {
			id: 1,
			send: (_channel: string, data: Uint8Array) => pending.push(VSBuffer.wrap(data))
		});
		const events = new EventEmitter();
		server.registerChannel('test', {
			listen: <T>(_ctx: string, event: string) => Event.fromNodeEventEmitter<T>(events, event),
			call: () => { throw new Error('Unexpected call'); }
		});
		// Disposing one subscription can synchronously resume another paused producer.
		events.once('removeListener', () => events.emit('second', 'during disconnect'));

		function connect() {
			messageSource.emit('vscode:hello', { sender });
			const messages = store.add(new Emitter<VSBuffer>());
			const client = store.add(new IPCClient({
				send: message => messageSource.emit('vscode:message', { sender }, message.buffer),
				onMessage: messages.event
			}, 'window:1'));
			const received: string[] = [];
			const channel = client.getChannel('test');
			store.add(channel.listen('first')(() => { }));
			store.add(channel.listen<string>('second')(value => received.push(value)));
			return { received, deliver: () => pending.splice(0).forEach(message => messages.fire(message)) };
		}

		const first = connect();
		first.deliver();
		await timeout(0);
		events.emit('second', 'before disconnect');
		const replacement = connect();
		const queued = pending.length;
		replacement.deliver();
		await timeout(0);
		events.emit('second', 'fresh');
		replacement.deliver();
		assert.deepStrictEqual({ queued, received: replacement.received }, { queued: 2 /* old event and new handshake */, received: ['fresh'] });
	});

	for (const reason of ['render-process-gone', 'destroyed', 'did-navigate', 'reconnect', 'disconnect']) {
		test(`releases active subscriptions on ${reason}`, async () => {
			const messageSource = new EventEmitter();
			const server = store.add(new Server(messageSource));
			const messages = store.add(new Emitter<VSBuffer>());
			const sender = Object.assign(new EventEmitter(), {
				id: 1,
				send: (_channel: string, data: Uint8Array) => queueMicrotask(() => messages.fire(VSBuffer.wrap(data)))
			});
			let removed = 0;
			store.add(server.onDidRemoveConnection(() => removed++));
			const events = new EventEmitter();
			server.registerChannel('test', {
				listen: <T>() => Event.fromNodeEventEmitter<T>(events, 'event'),
				call: () => { throw new Error('Unexpected call'); }
			});

			const hello = () => messageSource.emit('vscode:hello', { sender });
			hello();
			hello(); // Replace a connection that never completed its handshake.
			const client = store.add(new IPCClient({
				send: message => messageSource.emit('vscode:message', { sender }, message.buffer),
				onMessage: messages.event
			}, 'test'));
			await Promise.resolve();
			store.add(client.getChannel('test').listen('event')(() => { }));
			sender.emit('did-navigate-in-page');
			assert.strictEqual(events.listenerCount('event'), 1);

			if (reason === 'reconnect') {
				hello();
			} else if (reason === 'disconnect') {
				messageSource.emit('vscode:disconnect', { sender }, null);
			} else {
				sender.emit(reason);
			}
			assert.deepStrictEqual({ removed, active: server.connections.length, listeners: events.eventNames() }, { removed: 1, active: 0, listeners: [] });
			sender.emit('destroyed');
			assert.deepStrictEqual({ removed, listeners: sender.eventNames(), messages: messageSource.listenerCount('vscode:message') }, { removed: 1, listeners: [], messages: 0 });
		});
	}
});
