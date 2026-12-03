/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RemoteAgentHostLocationPreferenceService } from '../../../../../../platform/agentHost/browser/remoteAgentHostLocationPreferenceService.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { RemoteAgentHostLocationPreferenceReconnectContribution } from '../../browser/remoteAgentHostLocationPreferenceReconnect.js';

suite('RemoteAgentHostLocationPreferenceReconnectContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function provider(remoteAddress: string, remoteLocationPreferenceKey?: string): IAgentHostSessionsProvider {
		return new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = `agenthost-${remoteAddress}`;
			override readonly remoteAddress = remoteAddress;
			override readonly remoteLocationPreferenceKey = remoteLocationPreferenceKey;
		}();
	}

	test('reconnects connected hosts whose agent run behavior changed', () => {
		const locationPreferences = disposables.add(new RemoteAgentHostLocationPreferenceService(disposables.add(new InMemoryStorageService())));
		const providers: ISessionsProvider[] = [
			provider('localhost:4321', 'ssh:build'),
			provider('tunnel:laptop'),
			provider('tunnel:offline'),
		];
		const connections: IRemoteAgentHostConnectionInfo[] = [
			{ address: 'localhost:4321', name: 'Build', status: RemoteAgentHostConnectionStatus.connected },
			{ address: 'tunnel:laptop', name: 'Laptop', status: RemoteAgentHostConnectionStatus.connected },
			{ address: 'tunnel:offline', name: 'Offline', status: RemoteAgentHostConnectionStatus.disconnected },
		];
		const reconnects: { address: string; userInitiated: boolean | undefined }[] = [];
		disposables.add(new RemoteAgentHostLocationPreferenceReconnectContribution(
			locationPreferences,
			new class extends mock<ISessionsProvidersService>() { override getProviders() { return providers; } }(),
			new class extends mock<IRemoteAgentHostService>() {
				override readonly connections = connections;
				override reconnect(address: string, userInitiated?: boolean) { reconnects.push({ address, userInitiated }); }
			}(),
			new NullLogService(),
		));

		locationPreferences.setPreference('ssh:build', 'dedicated');
		locationPreferences.setPreference('ssh:build', 'dedicated');
		locationPreferences.setPreference('tunnel:laptop', 'editor');
		locationPreferences.setPreference('tunnel:offline', 'editor');

		assert.deepStrictEqual(reconnects, [
			{ address: 'localhost:4321', userInitiated: true },
			{ address: 'tunnel:laptop', userInitiated: true },
		]);
	});
});
