/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkbenchContribution } from '../../../../../workbench/common/contributions.js';
import { isAgentHostProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';

/**
 * Applies a changed agent run behavior to live connections immediately.
 *
 * A host's preferred agent location is only read when its connection is
 * established, so a connected host keeps its old agent host until it
 * reconnects. Whenever a preference changes — from any UI, or from another
 * window — this reconnects every connected host using that preference key.
 *
 * Connect-time code that records a first choice runs while the host is still
 * connecting, so it is not interrupted. The reconnect starts synchronously,
 * so a caller that reconnects explicitly right after saving joins this dial
 * instead of starting another one.
 */
export class RemoteAgentHostLocationPreferenceReconnectContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteAgentHostLocationPreferenceReconnect';

	constructor(
		@IRemoteAgentHostLocationPreferenceService locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(locationPreferenceService.onDidChangePreference(hostKey => this._reconnectHosts(hostKey)));
	}

	private _reconnectHosts(hostKey: string): void {
		for (const provider of this._sessionsProvidersService.getProviders()) {
			if (!isAgentHostProvider(provider) || !provider.remoteAddress) {
				continue;
			}
			if ((provider.remoteLocationPreferenceKey ?? provider.remoteAddress) !== hostKey) {
				continue;
			}
			const address = provider.remoteAddress;
			const status = this._remoteAgentHostService.connections.find(connection => connection.address === address)?.status;
			if (!RemoteAgentHostConnectionStatus.isConnected(status)) {
				continue;
			}
			this._logService.info(`[RemoteAgentHost] Agent run behavior changed for ${hostKey}; reconnecting ${address} to apply it`);
			this._remoteAgentHostService.reconnect(address, true);
		}
	}
}
