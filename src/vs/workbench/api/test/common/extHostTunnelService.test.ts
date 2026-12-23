/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { MainThreadTunnelServiceShape, TunnelDto } from '../../common/extHost.protocol.js';
import { IExtHostInitDataService } from '../../common/extHostInitDataService.js';
import { ExtHostTunnelService } from '../../common/extHostTunnelService.js';
import { SingleProxyRPCProtocol } from './testRPCProtocol.js';

suite('Extension host tunnel disposal', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: ExtHostTunnelService;
	let closed: number[];

	setup(() => {
		closed = [];
		const proxy = new class extends mock<MainThreadTunnelServiceShape>() {
			override async $setTunnelProvider(): Promise<void> { }
			override async $openTunnel(options: { remoteAddress: { host: string; port: number } }): Promise<TunnelDto> {
				return { remoteAddress: options.remoteAddress, localAddress: 'localhost:3000', privacy: 'private', public: false, protocol: 'http' };
			}
			override async $closeTunnel(remote: { port: number }): Promise<void> {
				closed.push(remote.port);
			}
		};
		service = store.add(new ExtHostTunnelService(SingleProxyRPCProtocol(proxy), new class extends mock<IExtHostInitDataService>() { }, new NullLogService()));
	});

	test('forgets a tunnel when its caller disposes it', async () => {
		const tunnel = await service.openTunnel(nullExtensionDescription, { remoteAddress: { host: 'localhost', port: 3000 } });
		assert.ok(tunnel);
		await tunnel.dispose();
		assert.deepStrictEqual(closed, [3000]);
		service.dispose();
		assert.deepStrictEqual(closed, [3000]);
	});

	test('still closes live tunnels when the service is disposed', async () => {
		await service.openTunnel(nullExtensionDescription, { remoteAddress: { host: 'localhost', port: 3000 } });
		await service.openTunnel(nullExtensionDescription, { remoteAddress: { host: 'localhost', port: 3001 } });
		service.dispose();
		assert.deepStrictEqual(closed, [3000, 3001]);
	});

	for (const silent of [false, true]) {
		test(`releases the provider disposal listener when closing a tunnel (silent=${silent})`, async () => {
			let disposedListeners = 0;
			const remoteAddress = { host: 'localhost', port: 3000 };
			const onDidDispose = store.add(new Emitter<void>());
			store.add(await service.registerTunnelProvider({
				provideTunnel: async () => ({
					remoteAddress,
					localAddress: 'localhost:3000',
					onDidDispose: listener => {
						const subscription = onDidDispose.event(listener);
						// Count every call, so a listener left in the service's store is disposed again below.
						return { dispose: () => { disposedListeners++; subscription.dispose(); } };
					},
					dispose: async () => onDidDispose.fire()
				})
			}, {}));
			assert.ok(await service.$forwardPort({ remoteAddress }, { elevationRequired: false }));
			await service.$closeTunnel(remoteAddress, silent);
			const afterClose = { closed: [...closed], disposedListeners };
			service.dispose();
			assert.deepStrictEqual({ afterClose, afterServiceDispose: disposedListeners }, { afterClose: { closed: silent ? [] : [3000], disposedListeners: 1 }, afterServiceDispose: 1 });
		});
	}

	for (const silent of [false, true]) {
		test(`keeps a replacement tunnel at the same address when the previous close rejects (silent=${silent})`, async () => {
			const remoteAddress = { host: 'localhost', port: 3000 };
			const firstDispose = new DeferredPromise<void>();
			const replacementOnDidDispose = store.add(new Emitter<void>());
			let replacementDisposeCalls = 0;
			let replacementDisposedListeners = 0;
			const tunnels = [
				{ remoteAddress, localAddress: 'localhost:3000', onDidDispose: store.add(new Emitter<void>()).event, dispose: () => firstDispose.p },
				{
					remoteAddress,
					localAddress: 'localhost:3001',
					onDidDispose: (listener: () => void) => {
						const subscription = replacementOnDidDispose.event(listener);
						return { dispose: () => { replacementDisposedListeners++; subscription.dispose(); } };
					},
					dispose: async () => { replacementDisposeCalls++; replacementOnDidDispose.fire(); }
				}
			];
			store.add(await service.registerTunnelProvider({ provideTunnel: async () => tunnels.shift() }, {}));

			assert.ok(await service.$forwardPort({ remoteAddress }, { elevationRequired: false }));
			// The first provider's dispose() stays pending while a replacement takes the same address.
			const firstClose = service.$closeTunnel(remoteAddress, silent);
			assert.ok(await service.$forwardPort({ remoteAddress }, { elevationRequired: false }));
			firstDispose.error(new Error('dispose failed'));
			await assert.rejects(firstClose, /dispose failed/);

			// Closing the replacement only works if the failed close left its map entry in place.
			await service.$closeTunnel(remoteAddress, silent);
			const afterClose = { closed: [...closed], replacementDisposeCalls, replacementDisposedListeners };
			service.dispose();
			assert.deepStrictEqual(
				{ afterClose, afterServiceDispose: replacementDisposedListeners },
				{ afterClose: { closed: silent ? [] : [3000], replacementDisposeCalls: 1, replacementDisposedListeners: 1 }, afterServiceDispose: 1 }
			);
		});
	}
});
