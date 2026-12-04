/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { connectLoopbackPair } from '../../node/extensionHostConnection.js';

suite('ExtensionHostConnection', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('connectLoopbackPair returns the two ends of one connection, the accepted end paused', async () => {
		const { local, remote } = await connectLoopbackPair();
		try {
			const pausedOnConnect = remote.isPaused();
			const received = new Promise<string>(resolve => remote.once('data', data => resolve(data.toString())));
			local.write('written before the accepted end reads');
			remote.resume();

			assert.deepStrictEqual(
				{ pausedOnConnect, remotePort: remote.remotePort, received: await received },
				{ pausedOnConnect: true, remotePort: local.localPort, received: 'written before the accepted end reads' }
			);
		} finally {
			local.destroy();
			remote.destroy();
		}
	});
});
