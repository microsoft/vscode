/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { toMessagePortData } from '../../node/ipc.mp.js';

suite('IPC, Node MessagePorts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the message bytes are cloned for a slice of a Node buffer', () => {
		const pool = Buffer.alloc(64 * 1024);
		const message = VSBuffer.wrap(pool.subarray(32, 35));
		message.set(new Uint8Array([1, 2, 3]));

		const data = structuredClone(toMessagePortData(message));
		assert.deepStrictEqual({ bytes: [...data], backingSize: data.buffer.byteLength }, { bytes: [1, 2, 3], backingSize: 3 });
	});

	test('does not copy an already exact-sized buffer before posting', () => {
		const message = VSBuffer.wrap(Buffer.alloc(1024));
		assert.strictEqual(toMessagePortData(message), message.buffer);
	});
});
