/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { waitForState } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, IMissionControlSharingService, isGitHubEnvironmentBackend } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IRemoteTunnelService } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { getGitHubEnvironmentsDetail, RemoteConnectionsSharing, RemoteConnectionsState } from '../../chat/electron-browser/remoteConnectionsSharing.js';
import { executeToggleRemoteConnections } from '../../chat/electron-browser/tunnelHost.contribution.js';
import { SHARE_THIS_COMPUTER_COMMAND_ID } from '../common/sessionCommands.js';

/** Whether a Dev Tunnel shares this computer as the Remote Connections method. */
async function sharesThroughDevTunnel(configurationService: IConfigurationService, remoteTunnelService: IRemoteTunnelService): Promise<boolean> {
	if (isGitHubEnvironmentBackend(configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId))) {
		return false;
	}
	try {
		return (await remoteTunnelService.getMode()).active;
	} catch {
		return false;
	}
}

/**
 * Shares this computer as a GitHub environment, so that its sessions can be continued on the web and in GitHub Mobile.
 * A Dev Tunnel that shares this computer keeps sharing it as the method, with the GitHub environment shared next to it.
 */
registerAction2(class ShareThisComputerAction extends Action2 {
	constructor() {
		super({
			id: SHARE_THIS_COMPUTER_COMMAND_ID,
			title: localize2('shareThisComputer', "Share This Computer as a GitHub Environment"),
			category: localize2('remoteConnections.category', "Remote Connections"),
			precondition: ChatContextKeys.enabled,
		});
	}

	async run(accessor: ServicesAccessor): Promise<boolean> {
		const sharingService = accessor.get(IMissionControlSharingService);
		if (sharingService.state.get() === 'disabled') {
			const instantiationService = accessor.get(IInstantiationService);
			const configurationService = accessor.get(IConfigurationService);
			const remoteTunnelService = accessor.get(IRemoteTunnelService);
			const notificationService = accessor.get(INotificationService);
			const { confirmed } = await accessor.get(IDialogService).confirm({
				message: localize('shareThisComputer.confirm', "Share this computer as a GitHub environment?"),
				detail: getGitHubEnvironmentsDetail('enabled'),
				primaryButton: localize({ key: 'shareThisComputer.share', comment: ['&& denotes a mnemonic'] }, "&&Share"),
			});
			if (!confirmed) {
				return false;
			}
			if (await sharesThroughDevTunnel(configurationService, remoteTunnelService)) {
				try {
					await sharingService.setEnabled(true, { nextToDevTunnel: true });
				} catch (error) {
					if (!isCancellationError(error)) {
						notificationService.error(localize('shareThisComputer.failed', "Failed to share this computer as a GitHub environment: {0}", getErrorMessage(error)));
					}
					return false;
				}
			} else {
				const state = instantiationService.createInstance(RemoteConnectionsState);
				const sharing = instantiationService.createInstance(RemoteConnectionsSharing, state, () => instantiationService.invokeFunction(executeToggleRemoteConnections), 'continueOn');
				try {
					await sharing.selectMethod('githubEnvironment');
				} finally {
					sharing.dispose();
					state.dispose();
				}
			}
		}
		// Sharing may still be connecting, e.g. when it was turned on again at startup.
		return await waitForState(sharingService.state, state => state !== 'connecting') === 'enabled';
	}
});
