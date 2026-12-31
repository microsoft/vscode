/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { MockContextKeyService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { ITunnelService } from '../../../../platform/tunnel/common/tunnel.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { TunnelModel } from '../../../services/remote/common/tunnelModel.js';
import { MainThreadTunnelService } from '../../browser/mainThreadTunnelService.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadTunnelService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes its port attributes provider when disposed', async () => {
		const calls: string[] = [];
		const service = store.add(new MainThreadTunnelService(
			SingleProxyRPCProtocol(null),
			new class extends mock<IRemoteExplorerService>() {
				override readonly tunnelModel = new class extends mock<TunnelModel>() {
					override addAttributesProvider() {
						calls.push('add');
						return toDisposable(() => calls.push('remove'));
					}
				};
			},
			new class extends mock<ITunnelService>() {
				override readonly onTunnelOpened = Event.None;
				override readonly onTunnelClosed = Event.None;
			},
			new TestNotificationService(),
			new class extends mock<IConfigurationService>() { },
			new NullLogService(),
			new class extends mock<IRemoteAgentService>() { },
			new MockContextKeyService()
		));
		await service.$registerPortsAttributesProvider({ portRange: 3000 }, 1);
		await service.$registerPortsAttributesProvider({ portRange: 4000 }, 2);

		calls.push('dispose');
		service.dispose();

		assert.deepStrictEqual(calls, ['add', 'dispose', 'remove']);
	});
});
