/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { VSBuffer } from '../../../../common/buffer.js';
import { Emitter, Event } from '../../../../common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { IPCClient } from '../../common/ipc.js';
import { Server } from '../../electron-main/ipc.electron.js';

suite('Electron IPC server', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const reason of ['render-process-gone', 'destroyed', 'reconnect', 'disconnect']) {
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
