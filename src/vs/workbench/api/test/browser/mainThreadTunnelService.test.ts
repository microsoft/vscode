/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { ITunnelService, PortAttributesProvider } from '../../../../platform/tunnel/common/tunnel.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { TunnelModel } from '../../../services/remote/common/tunnelModel.js';
import { MainThreadTunnelService } from '../../browser/mainThreadTunnelService.js';
import { ExtHostTunnelServiceShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadTunnelService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes its port attributes provider when disposed', async () => {
		const providers = new Set<PortAttributesProvider>();
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const service = store.add(new MainThreadTunnelService(
			SingleProxyRPCProtocol(new class extends mock<ExtHostTunnelServiceShape>() { }),
			new class extends mock<IRemoteExplorerService>() {
				override readonly tunnelModel = new class extends mock<TunnelModel>() {
					override addAttributesProvider(provider: PortAttributesProvider) {
						providers.add(provider);
						return toDisposable(() => providers.delete(provider));
					}
				};
			},
			new class extends mock<ITunnelService>() {
				override readonly onTunnelOpened = Event.None;
				override readonly onTunnelClosed = Event.None;
			},
			new TestNotificationService(),
			configurationService,
			new NullLogService(),
			new class extends mock<IRemoteAgentService>() { },
			store.add(new MockContextKeyService())
		));
		await service.$registerPortsAttributesProvider({ portRange: 3000 }, 1);
		await service.$registerPortsAttributesProvider({ portRange: 4000 }, 2);
		const registered = providers.size;

		service.dispose();

		assert.deepStrictEqual({ registered, remaining: providers.size }, { registered: 1, remaining: 0 });
	});
});
