/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IRemoteAgentHostLocationPreferenceChange, IRemoteAgentHostLocationPreferenceService } from '../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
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
 * A change that arrives while a host is still connecting may come after the
 * connection read the preference, so that host is reconnected once it
 * connects. A first choice recorded while connecting (the host had no
 * preference before) is what that connection uses, so it is not interrupted.
 * The reconnect starts synchronously, so a caller that reconnects explicitly
 * right after saving joins this dial instead of starting another one.
 */
export class RemoteAgentHostLocationPreferenceReconnectContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteAgentHostLocationPreferenceReconnect';

	/** Addresses whose preference changed while they were connecting. */
	private readonly _stale = new Set<string>();

	constructor(
		@IRemoteAgentHostLocationPreferenceService locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(locationPreferenceService.onDidChangePreference(change => this._onDidChangePreference(change)));
		this._register(_remoteAgentHostService.onDidChangeConnections(() => this._reconnectStale()));
		this._register(_remoteAgentHostService.onDidChangePendingConnections(() => this._reconnectStale()));
	}

	private _onDidChangePreference({ hostKey, previous }: IRemoteAgentHostLocationPreferenceChange): void {
		for (const provider of this._sessionsProvidersService.getProviders()) {
			if (!isAgentHostProvider(provider) || !provider.remoteAddress) {
				continue;
			}
			if ((provider.remoteLocationPreferenceKey ?? provider.remoteAddress) !== hostKey) {
				continue;
			}
			const address = provider.remoteAddress;
			if (this._isConnecting(address)) {
				if (previous !== undefined) {
					this._stale.add(address);
				}
			} else if (RemoteAgentHostConnectionStatus.isConnected(this._getStatus(address))) {
				this._reconnect(address, hostKey);
			}
		}
	}

	private _reconnectStale(): void {
		for (const address of [...this._stale]) {
			if (this._isConnecting(address)) {
				continue;
			}
			// A connection that failed or was closed reads the preference again when it next connects.
			this._stale.delete(address);
			if (RemoteAgentHostConnectionStatus.isConnected(this._getStatus(address))) {
				this._reconnect(address, address);
			}
		}
	}

	/** Whether a connection for `address` is being established and may already have read the preference. */
	private _isConnecting(address: string): boolean {
		const status = this._getStatus(address);
		return this._remoteAgentHostService.pendingConnections.some(pending => pending.address === address)
			|| RemoteAgentHostConnectionStatus.isConnecting(status)
			|| RemoteAgentHostConnectionStatus.isReconnecting(status);
	}

	private _getStatus(address: string): RemoteAgentHostConnectionStatus | undefined {
		return this._remoteAgentHostService.connections.find(connection => connection.address === address)?.status;
	}

	private _reconnect(address: string, hostKey: string): void {
		this._logService.info(`[RemoteAgentHost] Agent run behavior changed for ${hostKey}; reconnecting ${address} to apply it`);
		this._remoteAgentHostService.reconnect(address, true);
	}
}
