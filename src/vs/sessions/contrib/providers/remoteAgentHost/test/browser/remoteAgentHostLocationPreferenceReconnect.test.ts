/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RemoteAgentHostLocationPreferenceService } from '../../../../../../platform/agentHost/browser/remoteAgentHostLocationPreferenceService.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostPendingConnection, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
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

	function setup(providers: ISessionsProvider[]) {
		const locationPreferences = disposables.add(new RemoteAgentHostLocationPreferenceService(disposables.add(new InMemoryStorageService())));
		const connectionsChanged = disposables.add(new Emitter<void>());
		const state = { connections: [] as IRemoteAgentHostConnectionInfo[], pending: [] as IRemoteAgentHostPendingConnection[] };
		const reconnects: string[] = [];
		disposables.add(new RemoteAgentHostLocationPreferenceReconnectContribution(
			locationPreferences,
			new class extends mock<ISessionsProvidersService>() { override getProviders() { return providers; } }(),
			new class extends mock<IRemoteAgentHostService>() {
				override readonly onDidChangeConnections = connectionsChanged.event;
				override readonly onDidChangePendingConnections = connectionsChanged.event;
				override get connections() { return state.connections; }
				override get pendingConnections() { return state.pending; }
				override reconnect(address: string, userInitiated?: boolean) { reconnects.push(`${address}:${userInitiated}`); }
			}(),
			new NullLogService(),
		));
		const setStatus = (address: string, status: RemoteAgentHostConnectionStatus | 'pending') => {
			state.pending = status === 'pending' ? [{ address, startedAt: 0, userInitiated: true }] : [];
			state.connections = [
				...state.connections.filter(connection => connection.address !== address),
				...status === 'pending' ? [] : [{ address, name: address, status }],
			];
			connectionsChanged.fire();
		};
		return { locationPreferences, reconnects, setStatus };
	}

	test('reconnects connected hosts whose agent run behavior changed', () => {
		const { locationPreferences, reconnects, setStatus } = setup([
			provider('localhost:4321', 'ssh:build'),
			provider('tunnel:laptop'),
			provider('tunnel:offline'),
		]);
		setStatus('localhost:4321', RemoteAgentHostConnectionStatus.connected);
		setStatus('tunnel:laptop', RemoteAgentHostConnectionStatus.connected);
		setStatus('tunnel:offline', RemoteAgentHostConnectionStatus.disconnected);

		locationPreferences.setPreference('ssh:build', 'dedicated');
		locationPreferences.setPreference('ssh:build', 'dedicated');
		locationPreferences.setPreference('tunnel:laptop', 'editor');
		locationPreferences.setPreference('tunnel:offline', 'editor');

		assert.deepStrictEqual(reconnects, ['localhost:4321:true', 'tunnel:laptop:true']);
	});

	test('reconnects after connecting when the preference changed during the connection, but not for a first choice', () => {
		const { locationPreferences, reconnects, setStatus } = setup([provider('tunnel:laptop')]);

		setStatus('tunnel:laptop', 'pending');
		locationPreferences.setPreference('tunnel:laptop', 'editor');
		setStatus('tunnel:laptop', RemoteAgentHostConnectionStatus.connected);
		const afterFirstChoice = [...reconnects];

		setStatus('tunnel:laptop', 'pending');
		locationPreferences.setPreference('tunnel:laptop', 'dedicated');
		setStatus('tunnel:laptop', RemoteAgentHostConnectionStatus.connecting);
		const whileConnecting = [...reconnects];
		setStatus('tunnel:laptop', RemoteAgentHostConnectionStatus.connected);
		setStatus('tunnel:laptop', RemoteAgentHostConnectionStatus.connected);

		assert.deepStrictEqual({ afterFirstChoice, whileConnecting, reconnects }, {
			afterFirstChoice: [], whileConnecting: [], reconnects: ['tunnel:laptop:true'],
		});
	});
});
