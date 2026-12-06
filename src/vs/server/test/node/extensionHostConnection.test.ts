/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcess } from 'child_process';
import { Socket } from 'net';
import { DeferredPromise, raceTimeout } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { NodeSocket } from '../../../base/parts/ipc/node/ipc.net.js';
import { mock } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { NullLogService } from '../../../platform/log/common/log.js';
import { connectLoopbackPair, ExtensionHostConnection } from '../../node/extensionHostConnection.js';
import { IExtensionHostStatusService } from '../../node/extensionHostStatusService.js';
import { IServerEnvironmentService, ServerParsedArgs } from '../../node/serverEnvironmentService.js';

suite('ExtensionHostConnection', () => {

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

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

	test('the loopback closes the extension host\'s end when the client left before the handoff', async () => {
		// The client's connection to the server, as a TCP pair
		const { local: client, remote: server } = await connectLoopbackPair();
		server.resume();
		const connection = ds.add(new ExtensionHostConnection('token', 'remote', new NodeSocket(server), VSBuffer.alloc(0),
			new class extends mock<IServerEnvironmentService>() { override readonly args = {} as ServerParsedArgs; },
			new NullLogService(),
			new class extends mock<IExtensionHostStatusService>() { },
			new class extends mock<IConfigurationService>() { }
		));

		// The client disconnects before its connection reaches the extension host
		const serverClosed = new Promise<void>(resolve => server.once('close', () => resolve()));
		client.destroy();
		await serverClosed;

		const handedOver = new DeferredPromise<Socket>();
		const extensionHost = {
			send(_message: unknown, handle: Socket, callback: (error: Error | null) => void): boolean {
				handedOver.complete(handle);
				callback(null);
				return true;
			}
		} as unknown as ChildProcess;
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Hand over the connection without starting a real extension host.
		await connection['_sendSocketViaLoopback'](extensionHost, connection['_connectionData']!);

		const extensionHostEnd = await handedOver.p;
		try {
			const closed = new Promise<boolean>(resolve => extensionHostEnd.once('close', () => resolve(true)));
			extensionHostEnd.resume();
			assert.deepStrictEqual(await raceTimeout(closed, 2000), true);
		} finally {
			extensionHostEnd.destroy();
		}
	});
});
