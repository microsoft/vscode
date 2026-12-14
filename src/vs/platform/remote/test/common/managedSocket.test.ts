/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { makeRawSocketHeaders } from '../../common/managedSocket.js';

suite('managedSocket', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function requestHead(headers: string): string[] {
		// drop the random `Sec-WebSocket-Key` and the empty lines that end the request
		return headers.split('\r\n').filter(line => line && !line.startsWith('Sec-WebSocket-Key:'));
	}

	test('makeRawSocketHeaders sends a Host header', () => {
		assert.deepStrictEqual([
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '')),
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '', { host: 'example.com', port: 8080 })),
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '', { host: '::1', port: 8080 })),
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '', { host: '[::1]', port: 8080 })),
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '', { host: '::1%1', port: 8080 })),
			requestHead(makeRawSocketHeaders('/hello', 'world=true', '', { host: '[fe80::1%en0]', port: 8080 })),
		], [
			['GET ws://localhost/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: localhost', 'Connection: Upgrade', 'Upgrade: websocket'],
			['GET ws://example.com:8080/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: example.com:8080', 'Connection: Upgrade', 'Upgrade: websocket'],
			['GET ws://[::1]:8080/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: [::1]:8080', 'Connection: Upgrade', 'Upgrade: websocket'],
			['GET ws://[::1]:8080/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: [::1]:8080', 'Connection: Upgrade', 'Upgrade: websocket'],
			['GET ws://[::1]:8080/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: [::1]:8080', 'Connection: Upgrade', 'Upgrade: websocket'],
			['GET ws://[fe80::1]:8080/hello?world=true&skipWebSocketFrames=true HTTP/1.1', 'Host: [fe80::1]:8080', 'Connection: Upgrade', 'Upgrade: websocket'],
		]);
	});
});
