/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { agentHostUri } from '../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, IMissionControlEnvironmentService, IMissionControlHost, IRemoteGitHubEnvironmentSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IsSessionsWindowContext, VirtualWorkspaceContext } from '../../../../common/contextkeys.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IAgentHostTerminalService } from '../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getGitHubEnvironmentWorkspaceFolders } from './gitHubEnvironmentWorkspaceConnector.js';

export const ConnectMissionControlEnvironmentCommand = 'workbench.action.chat.connectMissionControlEnvironment';
export const ConnectGitHubEnvironmentWorkspaceCommand = 'workbench.action.remote.connectGitHubEnvironment';
export const OpenGitHubEnvironmentTerminalCommand = 'workbench.action.remote.openGitHubEnvironmentTerminal';
/** Group in the Remote indicator menu; must match the `virtualfs_<order>_<scheme>_<grouping>` format the indicator expects. */
export const GitHubEnvironmentRemoteIndicatorMenuGroup = `virtualfs_45_${AGENT_HOST_SCHEME}_github`;

const missionControlConnectPrecondition = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.not('config.chat.disableAIFeatures'), ContextKeyExpr.equals(`config.${RemoteAgentHostsEnabledSettingId}`, true), ContextKeyExpr.equals(`config.${GitHubEnvironmentsEnabledSettingId}`, true), GitHubEnvironmentsAvailableContext);

interface IEnvironmentPick extends IQuickPickItem {
	readonly environment: IMissionControlHost;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ConnectMissionControlEnvironmentCommand,
			title: localize2('connectMissionControlEnvironment', "Connect to Environment..."),
			f1: true,
			precondition: missionControlConnectPrecondition,
		});
	}

	override async run(accessor: ServicesAccessor, onBack?: () => void): Promise<string | undefined> {
		const inventory = accessor.get(IMissionControlEnvironmentService);
		if (!inventory.enabled) {
			throw new Error(localize('missionControl.connectionsDisabled', "Environment connections require GitHub Environments, remote agent hosts, and AI features to be enabled."));
		}
		const picker = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const remote = accessor.get(IRemoteAgentHostService);
		const remoteSharing = accessor.get(IRemoteGitHubEnvironmentSharingService);
		const resources = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		resources.add(toDisposable(() => cancellation.dispose(true)));
		try {
			await inventory.initialize();
			const account = inventory.accountKey;
			const quickPick = resources.add(picker.createQuickPick<IEnvironmentPick>({ useSeparators: true }));
			const refreshButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.refresh), tooltip: localize('missionControl.refresh', "Refresh Environments") };
			quickPick.title = localize('missionControlEnvironments', "Environments");
			quickPick.placeholder = localize('selectMissionControlEnvironment', "Select an environment to connect");
			quickPick.matchOnDescription = true;
			quickPick.matchOnDetail = true;
			quickPick.keepScrollPosition = true;
			quickPick.ignoreFocusOut = true;
			quickPick.buttons = onBack ? [picker.backButton, refreshButton] : [refreshButton];
			let refreshError: string | undefined;
			const update = () => {
				if (inventory.accountKey !== account || !inventory.enabled) {
					quickPick.hide();
					return;
				}
				const active = new Set(quickPick.activeItems.map(item => item.environment.id));
				const selected = new Set(quickPick.selectedItems.map(item => item.environment.id));
				const ownEnvironmentId = inventory.ownEnvironmentId.get();
				// Remotes shared as environments are already listed through their direct connections.
				const sharedEnvironmentIds = remoteSharing.environmentIds.get();
				const hosts = inventory.hosts.get().filter(host => host.status === 'online' && host.id !== ownEnvironmentId && !sharedEnvironmentIds.has(host.id));
				const items: IEnvironmentPick[] = [...hosts]
					.sort((a, b) => (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name) || a.id.localeCompare(b.id))
					.map(host => {
						const status = remote.connections.find(connection => connection.address === cloudSandboxAddress(host.id))?.status.kind;
						const connection = status === 'connected' ? localize('missionControl.connected', "Connected")
							: status === 'connecting' ? localize('missionControl.connecting', "Connecting")
								: status === 'reconnecting' ? localize('missionControl.reconnecting', "Reconnecting") : undefined;
						const availability = localize('missionControl.online', "Online");
						return {
							label: host.displayName ?? host.name, environment: host, iconClass: ThemeIcon.asClassName(Codicon.remote),
							description: connection ? localize('missionControl.hostStatus', "{0} · {1}", availability, connection) : availability,
						};
					});
				quickPick.items = items;
				const hostItems = items;
				const activeItems = hostItems.filter(item => active.has(item.environment.id));
				if (active.size || !items.length) {
					quickPick.activeItems = activeItems;
				}
				quickPick.selectedItems = hostItems.filter(item => selected.has(item.environment.id));
				quickPick.severity = refreshError ? Severity.Warning : Severity.Info;
				quickPick.validationMessage = refreshError ?? (!inventory.accountKey
					? localize('missionControl.signIn', "Sign in with your GitHub account to discover environments.")
					: !hosts.length ? localize('missionControl.empty', "No online environments found.") : undefined);
			};
			resources.add(autorun(reader => {
				inventory.hosts.read(reader);
				inventory.ownEnvironmentId.read(reader);
				remoteSharing.environmentIds.read(reader);
				update();
			}));
			resources.add(remote.onDidChangeConnections(update));
			const refresh = async () => {
				if (quickPick.busy) {
					return;
				}
				quickPick.busy = true;
				try {
					await inventory.refresh(cancellation.token);
					refreshError = undefined;
				} catch (error) {
					if (!cancellation.token.isCancellationRequested && !isCancellationError(error)) {
						refreshError = localize('missionControl.refreshFailed', "Could not refresh environments. Showing the last known environments. {0}", toErrorMessage(error));
					}
				} finally {
					if (!cancellation.token.isCancellationRequested) {
						quickPick.busy = false;
						update();
					}
				}
			};
			const selection = await new Promise<IEnvironmentPick | undefined>(resolve => {
				resources.add(quickPick.onDidAccept(() => {
					const selected = quickPick.selectedItems[0] ?? quickPick.activeItems[0];
					if (selected) {
						resolve(selected);
						quickPick.hide();
					}
				}));
				resources.add(quickPick.onDidTriggerButton(button => {
					if (button === refreshButton) {
						void refresh();
					} else if (button === picker.backButton) {
						quickPick.hide();
						onBack?.();
					}
				}));
				resources.add(quickPick.onDidHide(() => {
					cancellation.cancel();
					resolve(undefined);
				}));
				quickPick.show();
				void refresh();
			});
			if (!selection) {
				return undefined;
			}
			const progress = notifications.notify({
				severity: Severity.Info,
				message: localize('missionControl.connectProgress', "Connecting to {0}...", selection.label),
				progress: { infinite: true },
			});
			try {
				await inventory.connect(selection.environment.id, CancellationToken.None);
				return selection.environment.id;
			} finally {
				progress.close();
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				notifications.error(error);
			}
			return undefined;
		} finally {
			resources.dispose();
		}
	}
});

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
				when: ContextKeyExpr.and(missionControlConnectPrecondition, IsSessionsWindowContext.negate()),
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
		const precondition = ContextKeyExpr.and(missionControlConnectPrecondition, IsSessionsWindowContext.negate(), VirtualWorkspaceContext.isEqualTo(AGENT_HOST_SCHEME));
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
