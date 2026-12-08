/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { waitForState } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IMissionControlSharingService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { getGitHubEnvironmentsDetail, RemoteConnectionsSharing, RemoteConnectionsState } from '../../chat/electron-browser/remoteConnectionsSharing.js';
import { executeToggleRemoteConnections } from '../../chat/electron-browser/tunnelHost.contribution.js';
import { SHARE_THIS_COMPUTER_COMMAND_ID } from '../common/sessionCommands.js';

/** Shares this computer as a GitHub environment, so that its sessions can be continued on the web and in GitHub Mobile. */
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
			const { confirmed } = await accessor.get(IDialogService).confirm({
				message: localize('shareThisComputer.confirm', "Share this computer as a GitHub environment?"),
				detail: getGitHubEnvironmentsDetail('enabled'),
				primaryButton: localize({ key: 'shareThisComputer.share', comment: ['&& denotes a mnemonic'] }, "&&Share"),
			});
			if (!confirmed) {
				return false;
			}
			const state = instantiationService.createInstance(RemoteConnectionsState);
			const sharing = instantiationService.createInstance(RemoteConnectionsSharing, state, () => instantiationService.invokeFunction(executeToggleRemoteConnections), 'continueOn');
			try {
				await sharing.selectMethod('githubEnvironment');
			} finally {
				sharing.dispose();
				state.dispose();
			}
		}
		// Sharing may still be connecting, e.g. when it was turned on again at startup.
		return await waitForState(sharingService.state, state => state !== 'connecting') === 'enabled';
	}
});
