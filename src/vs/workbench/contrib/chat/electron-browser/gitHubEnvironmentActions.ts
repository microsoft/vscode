/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { agentHostUri } from '../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlEnvironmentService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { VirtualWorkspaceContext } from '../../../common/contextkeys.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IAgentHostTerminalService } from '../../terminal/browser/agentHostTerminalService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { getGitHubEnvironmentWorkspaceFolders } from '../browser/remoteAgentHost/gitHubEnvironmentWorkspaceConnector.js';
import { ConnectMissionControlEnvironmentCommand, missionControlConnectPrecondition } from '../browser/remoteAgentHost/missionControlEnvironmentActions.js';

export const ConnectGitHubEnvironmentWorkspaceCommand = 'workbench.action.remote.connectGitHubEnvironment';
const OpenGitHubEnvironmentTerminalCommand = 'workbench.action.remote.openGitHubEnvironmentTerminal';
/** Group in the Remote indicator menu; must match the `virtualfs_<order>_<scheme>_<grouping>` format the indicator expects. */
const GitHubEnvironmentRemoteIndicatorMenuGroup = `virtualfs_45_${AGENT_HOST_SCHEME}_github`;

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ConnectGitHubEnvironmentWorkspaceCommand,
			title: localize2('connectGitHubEnvironmentWorkspace', "Connect to GitHub Environment..."),
			category: localize2('remote.category', "Remote"),
			f1: true,
			precondition: missionControlConnectPrecondition,
			menu: {
				id: MenuId.StatusBarRemoteIndicatorMenu,
				group: GitHubEnvironmentRemoteIndicatorMenuGroup,
				order: 1,
				when: missionControlConnectPrecondition,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const commands = accessor.get(ICommandService);
		const inventory = accessor.get(IMissionControlEnvironmentService);
		const remote = accessor.get(IRemoteAgentHostService);
		const fileDialog = accessor.get(IFileDialogService);
		const host = accessor.get(IHostService);
		const notifications = accessor.get(INotificationService);

		const environmentId = await commands.executeCommand<string>(ConnectMissionControlEnvironmentCommand);
		if (!environmentId) {
			return;
		}
		const address = cloudSandboxAddress(environmentId);
		const environment = inventory.hosts.get().find(candidate => candidate.id === environmentId);
		const label = environment?.displayName ?? environment?.name ?? environmentId;
		const defaultDirectory = remote.connections.find(connection => connection.address === address)?.defaultDirectory ?? '/';
		try {
			const selected = await fileDialog.showOpenDialog({
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				title: localize('selectGitHubEnvironmentFolder', "Select Folder on {0}", label),
				availableFileSystems: [AGENT_HOST_SCHEME],
				defaultUri: agentHostUri(agentHostAuthority(address), defaultDirectory),
			});
			if (selected?.[0]) {
				// A remote window would otherwise open the folder in a window on its own remote.
				await host.openWindow([{ folderUri: selected[0] }], { remoteAuthority: null });
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				notifications.error(localize('browseGitHubEnvironmentFailed', "Failed to browse folders on '{0}': {1}", label, toErrorMessage(error)));
			}
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		const precondition = ContextKeyExpr.and(missionControlConnectPrecondition, VirtualWorkspaceContext.isEqualTo(AGENT_HOST_SCHEME));
		super({
			id: OpenGitHubEnvironmentTerminalCommand,
			title: localize2('openGitHubEnvironmentTerminal', "Open Terminal on GitHub Environment"),
			category: localize2('remote.category', "Remote"),
			f1: true,
			precondition,
			menu: {
				id: MenuId.StatusBarRemoteIndicatorMenu,
				group: GitHubEnvironmentRemoteIndicatorMenuGroup,
				order: 2,
				when: precondition,
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const agentHostTerminals = accessor.get(IAgentHostTerminalService);
		const terminals = accessor.get(ITerminalService);
		const labels = accessor.get(ILabelService);
		const notifications = accessor.get(INotificationService);

		const [first] = getGitHubEnvironmentWorkspaceFolders(workspace);
		if (!first) {
			notifications.info(localize('noGitHubEnvironmentFolder', "No folder of this window is on a GitHub Environment."));
			return;
		}
		const [environmentId, folder] = first;
		const instance = await agentHostTerminals.createTerminalForEntry(cloudSandboxAddress(environmentId), { cwd: folder });
		if (!instance) {
			notifications.warn(localize('gitHubEnvironmentTerminalNotConnected', "Cannot open a terminal on '{0}' because it is not connected.", labels.getHostLabel(AGENT_HOST_SCHEME, folder.authority)));
			return;
		}
		await terminals.focusInstance(instance);
	}
});
