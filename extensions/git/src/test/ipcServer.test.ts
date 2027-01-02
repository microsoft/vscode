/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { EventEmitter } from 'events';
import type * as http from 'http';
import { IPCServer } from '../ipc/ipcServer';

suite('IPCServer', () => {
	test('disposing a registered handler deletes its prefixed key', () => {
		const fakeServer = new EventEmitter() as unknown as http.Server;

		const ipcServer = new IPCServer(fakeServer, 'test-ipc-handle');
		const disposable = ipcServer.registerHandler('askpass', {
			handle: async () => 'secret'
		});

		const handlers = Reflect.get(ipcServer, 'handlers') as Map<string, unknown>;
		assert.strictEqual(handlers.has('/askpass'), true);

		disposable.dispose();
		assert.strictEqual(handlers.has('/askpass'), false);
		assert.strictEqual(handlers.size, 0);
	});
});
