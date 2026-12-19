/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as net from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { WebSocketRemoteConnection } from '../../common/remoteAuthorityResolver.js';
import { nodeSocketFactory } from '../../node/nodeSocketFactory.js';

suite('nodeSocketFactory', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('sends the Host header of the remote it connects to', async () => {
		let request = '';
		const server = net.createServer(socket => {
			socket.on('data', data => {
				request += data.toString();
				if (request.includes('\r\n\r\n')) {
					socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n');
				}
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		try {
			const port = (server.address() as net.AddressInfo).port;
			const socket = await nodeSocketFactory.connect(new WebSocketRemoteConnection('127.0.0.1', port), '/hello', 'world=true', '');
			socket.dispose();

			const lines = request.split('\r\n');
			assert.deepStrictEqual(lines.slice(0, 2), [
				`GET ws://127.0.0.1:${port}/hello?world=true&skipWebSocketFrames=true HTTP/1.1`,
				`Host: 127.0.0.1:${port}`,
			]);
		} finally {
			server.close();
		}
	});
});
