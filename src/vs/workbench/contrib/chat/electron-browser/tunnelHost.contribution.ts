/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService, type IActionViewItemFactory } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, IMissionControlSharingService, isGitHubEnvironmentBackend } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IsSessionsWindowContext, RemoteNameContext } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { IRemoteTunnelStartOptions, RemoteTunnelCommandIds, RemoteTunnelStartResult } from '../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { RemoteConnectionsActionViewItem } from './toggleRemoteConnectionsActionViewItem.js';
import { GitHubEnvironmentDevTunnelContribution } from './gitHubEnvironmentDevTunnel.js';
import { getRemoteConnectionsToggleFailure, getRemoteTunnelAccessState, RemoteConnectionsCompactMenuSettingId, RemoteConnectionsFailureReason, RemoteConnectionsOfferDevTunnelSettingId, RemoteConnectionsShowConnectedDevicesSettingId, RemoteConnectionsToggleResult } from './remoteConnectionsSharing.js';

export const TUNNEL_HOST_SHARING_KEY = 'tunnelHostSharing';
export const TUNNEL_HOST_SHARING_CONTEXT = new RawContextKey<boolean>(TUNNEL_HOST_SHARING_KEY, false);
export const TOGGLE_SHARING_ID = 'sessions.tunnelHost.toggleSharing';

const CATEGORY = localize2('tunnelHost.category', 'Remote Connections');

export async function executeToggleRemoteConnections(accessor: ServicesAccessor, startOptions?: IRemoteTunnelStartOptions): Promise<RemoteConnectionsToggleResult> {
	const remoteTunnelService = accessor.get(IRemoteTunnelService);
	const configurationService = accessor.get(IConfigurationService);
	if (isGitHubEnvironmentBackend(configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId))) {
		const sharingService = accessor.get(IMissionControlSharingService);
		const logService = accessor.get(ILogService);
		const notificationService = accessor.get(INotificationService);
		const enabled = sharingService.state.get() !== 'disabled';
		const fail = (error: unknown, reason: RemoteConnectionsFailureReason) => {
			logService.error('Failed to toggle GitHub environment sharing', error);
			notificationService.error(enabled
				? localize('tunnelHost.disableSharingFailed', "Failed to disable GitHub environment sharing: {0}", getErrorMessage(error))
				: localize('tunnelHost.enableSharingFailed', "Failed to enable GitHub environment sharing: {0}", getErrorMessage(error)));
			return getRemoteConnectionsToggleFailure(error, reason);
		};
		if (!enabled) {
			try {
				await remoteTunnelService.stopTunnel();
			} catch (error) {
				return isCancellationError(error) ? 'canceled' : fail(error, 'stopDevTunnel');
			}
		}
		try {
			await sharingService.setEnabled(!enabled);
		} catch (error) {
			return isCancellationError(error) ? 'canceled' : fail(error, 'unknown');
		}
		return 'completed';
	}
	const commandService = accessor.get(ICommandService);
	const [mode, status] = await Promise.all([
		remoteTunnelService.getMode(),
		remoteTunnelService.getTunnelStatus(),
	]);
	const state = getRemoteTunnelAccessState(mode, status);
	const command = state.isSharing || state.isConnecting ? RemoteTunnelCommandIds.turnOff : RemoteTunnelCommandIds.turnOn;
	const result = command === RemoteTunnelCommandIds.turnOn && startOptions
		? await commandService.executeCommand<RemoteTunnelStartResult>(command, startOptions)
		: await commandService.executeCommand<RemoteTunnelStartResult>(command);
	return result === 'canceled' ? result : 'completed';
}

export class TunnelHostContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.tunnelHost';

	private readonly _sharingContext: IContextKey<boolean>;
	private _mode: TunnelMode = INACTIVE_TUNNEL_MODE;
	private _status: TunnelStatus = { type: 'uninitialized' };
	private _hasReceivedMode = false;
	private _hasReceivedStatus = false;
	private _hasLoadedMode = false;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IRemoteTunnelService private readonly remoteTunnelService: IRemoteTunnelService,
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IMissionControlSharingService private readonly missionControlSharingService: IMissionControlSharingService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();

		this._sharingContext = TUNNEL_HOST_SHARING_CONTEXT.bindTo(contextKeyService);
		this._register(autorun(reader => {
			this.missionControlSharingService.state.read(reader);
			this.missionControlSharingService.enabled.read(reader);
			this.missionControlSharingService.nextToDevTunnel.read(reader);
			void this._enforceSharingBackend();
			void this._enforceNextToDevTunnel();
			this._updateSharingContext();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentHostRemoteConnectionsSettingId)) {
				void this._applySharingBackend();
				this._updateSharingContext();
			}
		}));
		this._register(this.remoteTunnelService.onDidChangeTunnelStatus(status => {
			this._hasReceivedStatus = true;
			this._status = status;
			this._updateSharingContext();
		}));
		this._register(this.remoteTunnelService.onDidChangeMode(mode => {
			this._hasReceivedMode = true;
			this._hasLoadedMode = true;
			this._mode = mode;
			void this._enforceSharingBackend();
			void this._enforceNextToDevTunnel();
			this._updateSharingContext();
		}));

		const viewItemFactory: IActionViewItemFactory = (action, _options, instantiationService) => {
			return instantiationService.createInstance(RemoteConnectionsActionViewItem, action, true, {});
		};
		this._register(actionViewItemService.register(MenuId.ChatInputSecondary, TOGGLE_SHARING_ID, viewItemFactory));
		void this._loadState();
	}

	private async _loadState(): Promise<void> {
		const [mode, status] = await Promise.all([
			this.remoteTunnelService.getMode(),
			this.remoteTunnelService.getTunnelStatus(),
		]);
		if (this._store.isDisposed) {
			return;
		}
		if (!this._hasReceivedMode) {
			this._mode = mode;
		}
		if (!this._hasReceivedStatus) {
			this._status = status;
		}
		this._hasLoadedMode = true;
		void this._enforceSharingBackend();
		void this._enforceNextToDevTunnel();
		this._updateSharingContext();
	}

	private _usesGitHubEnvironment(): boolean {
		return isGitHubEnvironmentBackend(this.configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId));
	}

	/**
	 * Only one method shares this computer, except for a Dev Tunnel shared next to its GitHub environment, which turns
	 * off with it. Choosing Dev Tunnels changes the method before it withdraws the GitHub environment, which keeps the tunnel.
	 */
	private async _enforceSharingBackend(): Promise<void> {
		if (!this._shouldStopDevTunnel()) {
			return;
		}
		// Another window may have chosen Dev Tunnels, keeping the tunnel, before this window read the setting.
		try {
			await this.configurationService.reloadConfiguration(ConfigurationTarget.USER);
		} catch (error) {
			this.logService.warn('Failed to reload the sharing method before stopping the Dev Tunnel', error);
		}
		if (!this._store.isDisposed && this._shouldStopDevTunnel()) {
			this._stopDevTunnelSharing();
		}
	}

	private _shouldStopDevTunnel(): boolean {
		return this._mode.active && this._usesGitHubEnvironment() && (!this._mode.secondary || !this.missionControlSharingService.enabled.get());
	}

	/**
	 * A GitHub environment shared next to the Dev Tunnel turns off with it. Choosing GitHub Environments changes the
	 * method before it stops the tunnel, which keeps the GitHub environment.
	 */
	private async _enforceNextToDevTunnel(): Promise<void> {
		if (!this._shouldWithdrawGitHubEnvironment()) {
			return;
		}
		// Another window may have chosen GitHub Environments, keeping the GitHub environment, before this window read the setting.
		try {
			await this.configurationService.reloadConfiguration(ConfigurationTarget.USER);
		} catch (error) {
			this.logService.warn('Failed to reload the sharing method before withdrawing the GitHub environment', error);
		}
		if (!this._store.isDisposed && this._shouldWithdrawGitHubEnvironment()) {
			void this.missionControlSharingService.setEnabled(false).catch(error => {
				this.logService.error('Failed to withdraw the GitHub environment shared next to the Dev Tunnel', error);
			});
		}
	}

	private _shouldWithdrawGitHubEnvironment(): boolean {
		return this._hasLoadedMode && !this._mode.active && !this._usesGitHubEnvironment() && this.missionControlSharingService.nextToDevTunnel.get();
	}

	/**
	 * Choosing the GitHub environment stops a Dev Tunnel shared on its own. Choosing Dev Tunnels makes one shared next to
	 * the GitHub environment the method, and keeps one that already is, as each window applies the change.
	 */
	private async _applySharingBackend(): Promise<void> {
		if (!this._usesGitHubEnvironment()) {
			try {
				// Changes only a tunnel still shared next to the GitHub environment, so it can't undo a later Off.
				await this.remoteTunnelService.promoteSecondaryTunnel();
			} catch (error) {
				this.logService.error('Failed to keep the Dev Tunnel shared', error);
			}
			return;
		}
		let mode: TunnelMode;
		try {
			mode = await this.remoteTunnelService.getMode();
		} catch (error) {
			this.logService.error('Failed to read the Dev Tunnel sharing mode', error);
			return;
		}
		if (!mode.active || !mode.secondary) {
			this._stopDevTunnelSharing();
		}
	}

	private _stopDevTunnelSharing(): void {
		void this.remoteTunnelService.stopTunnel().catch(error => {
			this.logService.error('Failed to stop Dev Tunnel sharing', error);
			this.notificationService.error(error);
		});
	}

	private _updateSharingContext(): void {
		this._sharingContext.set(this._usesGitHubEnvironment()
			? this.missionControlSharingService.state.get() === 'enabled'
			: getRemoteTunnelAccessState(this._mode, this._status).isSharing);
	}
}

registerAction2(class ToggleRemoteConnectionsAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SHARING_ID,
			title: localize2('toggleSharing', "Allow Remote Connections"),
			category: CATEGORY,
			icon: Codicon.radioTower,
			precondition: ChatContextKeys.enabled,
			toggled: ContextKeyExpr.equals(TUNNEL_HOST_SHARING_KEY, true),
			menu: {
				id: MenuId.ChatInputSecondary,
				order: 10,
				group: 'navigation',
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					IsSessionsWindowContext.toNegated(),
					RemoteNameContext.isEqualTo(''),
					ChatContextKeyExprs.isAgentHostSession,
				)
			}
		});
	}

	run(accessor: ServicesAccessor): Promise<RemoteConnectionsToggleResult> {
		return executeToggleRemoteConnections(accessor);
	}
});

registerWorkbenchContribution2(TunnelHostContribution.ID, TunnelHostContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(GitHubEnvironmentDevTunnelContribution.ID, GitHubEnvironmentDevTunnelContribution, WorkbenchPhase.AfterRestored);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chatSidebar',
	title: localize('chatConfigurationTitle', "Chat"),
	type: 'object',
	properties: {
		[RemoteConnectionsCompactMenuSettingId]: {
			type: 'boolean',
			default: false,
			agentsWindow: { default: true },
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('chat.remoteConnections.compactMenu', "Controls whether the Remote Connections menu shows each connection method on a single line, with its explanation on hover."),
		},
		[RemoteConnectionsShowConnectedDevicesSettingId]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('chat.remoteConnections.showConnectedDevices', "Controls whether the Remote Connections button shows how many of your other devices are connected while this computer is shared."),
		},
		[RemoteConnectionsOfferDevTunnelSettingId]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('chat.remoteConnections.offerDevTunnel', "Controls whether the Agents window's Remote Connections menu and the Remote Environments editor offer Dev Tunnel as a connection method when GitHub Environments can be chosen. When off, they show a switch that shares this computer as a GitHub environment, and turning it off also stops a Dev Tunnel that shares this computer."),
		},
	},
});
