/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AgentHostDevTunnelError, IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import type { IAgentHostDevTunnel } from '../../../../platform/agentHost/common/meta/agentHostDevTunnelMeta.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ConnectionInfo, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';

/** Dev Tunnels use the GitHub account of the GitHub environment, which a client can't sign in to on this computer. */
const GITHUB_PROVIDER_ID = 'github';
/** How long a request may take until the tunnel connects; the agent host gives the request two minutes from sending it. */
const START_TIMEOUT = 110 * 1000;

function toDevTunnel(info: ConnectionInfo): IAgentHostDevTunnel | undefined {
	return info.tunnelId !== undefined ? { name: info.tunnelName, tunnelId: info.tunnelId } : undefined;
}

function timedOutError(): AgentHostDevTunnelError {
	return new AgentHostDevTunnelError('timedOut', localize('gitHubEnvironmentDevTunnel.timedOut', "The Dev Tunnel on the shared computer didn't connect in time. See the Remote Tunnel Service log on the shared computer for details."));
}

/**
 * Shares this computer through its Dev Tunnel next to its GitHub environment when a client of that environment asks
 * for it, so that editor windows on the client's computer can connect, and reports that tunnel to the agent host.
 * The tunnel uses a Dev Tunnels sign-in this application already has for the environment's GitHub account, because
 * nobody may be at this computer to sign in.
 */
export class GitHubEnvironmentDevTunnelContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.gitHubEnvironmentDevTunnel';

	private _mode: TunnelMode = INACTIVE_TUNNEL_MODE;
	private _status: TunnelStatus = { type: 'uninitialized' };
	private _hasReceivedMode = false;
	private _hasReceivedStatus = false;

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IProductService private readonly _productService: IProductService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		if (!this._agentHostService.registerDevTunnelSharingHandler || !this._agentHostService.setDevTunnelSharingStatus) {
			return;
		}
		this._register(this._agentHostService.registerDevTunnelSharingHandler({
			share: accountId => this._share(accountId),
			stop: () => this._remoteTunnelService.stopSecondaryTunnel(),
		}));
		this._register(this._remoteTunnelService.onDidChangeMode(mode => {
			this._hasReceivedMode = true;
			this._mode = mode;
			this._reportStatus();
		}));
		this._register(this._remoteTunnelService.onDidChangeTunnelStatus(status => {
			this._hasReceivedStatus = true;
			this._status = status;
			this._reportStatus();
		}));
		void this._loadState();
	}

	private async _loadState(): Promise<void> {
		try {
			const [mode, status] = await Promise.all([this._remoteTunnelService.getMode(), this._remoteTunnelService.getTunnelStatus()]);
			if (this._store.isDisposed) {
				return;
			}
			if (!this._hasReceivedMode) {
				this._mode = mode;
			}
			if (!this._hasReceivedStatus) {
				this._status = status;
			}
			this._reportStatus();
		} catch (error) {
			this._logService.error('Failed to read the Dev Tunnel status', error);
		}
	}

	private _reportStatus(): void {
		// Reported as shared also while the tunnel reconnects, so that clients keep listing it with the GitHub environment.
		const shared = this._mode.active && !!this._mode.secondary;
		const tunnel = shared && this._status.type === 'connected' ? toDevTunnel(this._status.info) : undefined;
		this._agentHostService.setDevTunnelSharingStatus?.(shared ? { shared, ...(tunnel ? { tunnel } : {}) } : {});
	}

	private async _share(accountId: string): Promise<IAgentHostDevTunnel> {
		// Measured from the start, so that the request ends before the agent host gives up on it and serves a retry.
		const deadline = Date.now() + START_TIMEOUT;
		const store = new DisposableStore();
		try {
			const started = Event.toPromise(Event.filter(this._remoteTunnelService.onDidChangeTunnelStatus, status => status.type === 'connected' || status.type === 'disconnected'), store);
			const waitForStarted = () => raceTimeout(started, Math.max(0, deadline - Date.now()));
			const [mode, status] = await Promise.all([this._remoteTunnelService.getMode(), this._remoteTunnelService.getTunnelStatus()]);
			if (mode.active && status.type !== 'disconnected') {
				// Already shared, e.g. for another client of the GitHub environment.
				return this._toDevTunnel(status.type === 'connected' ? status : await waitForStarted());
			}
			const scopes = this._productService.tunnelApplicationConfig?.authenticationProviders[GITHUB_PROVIDER_ID]?.scopes;
			if (!scopes) {
				throw new AgentHostDevTunnelError('unsupported', localize('gitHubEnvironmentDevTunnel.unsupported', "VS Code on the shared computer doesn't support Dev Tunnels."));
			}
			const sessions = await this._authenticationService.getSessions(GITHUB_PROVIDER_ID, scopes, undefined, true);
			const session = sessions.find(session => session.account.id === accountId);
			if (!session) {
				throw new AgentHostDevTunnelError('signInRequired', localize('gitHubEnvironmentDevTunnel.signInRequired', "VS Code on the shared computer has no Dev Tunnels sign-in for the GitHub account that the computer is shared with. On the shared computer, run 'Remote Tunnels: Turn on Remote Tunnel Access...' from the Command Palette and sign in with that account, then try again."));
			}
			if (Date.now() >= deadline) {
				// Don't share the computer for a request that the agent host gave up on.
				throw timedOutError();
			}
			// An active tunnel that disconnected, e.g. after its sign-in expired, starts again with a current sign-in.
			// Starting is bounded by the deadline too, as it can wait for the tunnel's sign-in.
			const result = await raceTimeout(this._remoteTunnelService.startSecondaryTunnel({ providerId: GITHUB_PROVIDER_ID, sessionId: session.id, accountLabel: session.account.label, token: session.accessToken }), Math.max(0, deadline - Date.now()));
			const final = !result || result.type === 'connected' || result.type === 'disconnected' ? result : await waitForStarted();
			try {
				return this._toDevTunnel(final);
			} catch (error) {
				// Don't leave the computer shared through a tunnel the client didn't get, also one that is still starting,
				// unless the user shares it through that tunnel by now, or it connected in the meantime, e.g. for a retry
				// of this request.
				try {
					await this._remoteTunnelService.stopSecondaryTunnel({ unlessConnected: true });
				} catch (stopError) {
					this._logService.error('Failed to stop the Dev Tunnel that did not start', stopError);
				}
				throw error;
			}
		} finally {
			store.dispose();
		}
	}

	/** The tunnel of a final status, or why there is none; `undefined` when the tunnel didn't connect in time. */
	private _toDevTunnel(status: TunnelStatus | undefined): IAgentHostDevTunnel {
		if (!status) {
			throw timedOutError();
		}
		const tunnel = status.type === 'connected' ? toDevTunnel(status.info) : undefined;
		if (tunnel) {
			return tunnel;
		}
		if (status.type === 'disconnected' && status.onTokenFailed) {
			throw new AgentHostDevTunnelError('signInRejected', localize('gitHubEnvironmentDevTunnel.signInRejected', "Dev Tunnels rejected the sign-in that VS Code on the shared computer has for the GitHub account that the computer is shared with. On the shared computer, run 'Remote Tunnels: Turn on Remote Tunnel Access...' from the Command Palette and sign in with that account again, then retry."));
		}
		throw new AgentHostDevTunnelError('failed', localize('gitHubEnvironmentDevTunnel.failed', "The Dev Tunnel on the shared computer couldn't start. See the Remote Tunnel Service log on the shared computer for details."));
	}
}
