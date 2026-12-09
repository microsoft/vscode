/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { AgentHostConfigKey, getAgentHostConfiguredCustomizations } from '../../../../../platform/agentHost/common/agentHostCustomizationConfig.js';
import { agentHostUri } from '../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import type { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { readRuntimePluginEnablement } from '../../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { readCustomizationOrganizationMeta } from '../../../../../platform/agentHost/common/meta/customizationOrganizationMeta.js';
import { ActionType } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI, customizationId, type Customization } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { AICustomizationManagementSection, IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationSyncProvider, type IHarnessDescriptor, type ICustomizationItemAction, type ICustomizationMarketplaceManagementProvider, type ICustomizationPluginInstallProvider, type ICustomizationMarketplaceSearchProvider, type ICustomizationMcpConfigurationProvider } from '../../common/customizationHarnessService.js';
import type { ICustomizationMarketplaceInstallProvider } from '../../common/customizationMarketplaceInstallService.js';
import type { ICustomizationHarness } from '../../common/customizationHarness/customizationHarness.js';
import { AgentCustomizationItemProvider } from '../agentSessions/agentHost/agentCustomizationItemProvider.js';
import { CustomizationType } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { Target } from '../../common/promptSyntax/promptTypes.js';
import type { IObservable } from '../../../../../base/common/observable.js';
import type { AgentModelCatalogStatus } from '../../../../../platform/agentHost/common/agentModelCatalogStatus.js';

function customizationKey(customization: Customization): string {
	return customization.uri;
}

type RemotePluginManagementProvider = ICustomizationMarketplaceInstallProvider & ICustomizationMarketplaceManagementProvider & ICustomizationPluginInstallProvider;

/** Owns plugin commands targeting the selected remote host's runtime or root configuration. */
export class RemoteAgentPluginController extends Disposable {
	readonly pluginActions: readonly ICustomizationItemAction[];

	constructor(
		private readonly _hostLabel: string,
		private readonly _connectionAuthority: string,
		private readonly _connection: IAgentConnection,
		@IFileDialogService private readonly _fileDialogService: IFileDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IAICustomizationWorkspaceService _workspaceService: IAICustomizationWorkspaceService,
	) {
		super();

		this.pluginActions = [
			{
				id: 'remoteAgentHost.addPlugin',
				label: localize('remoteAgentHost.addPlugin', "Add Remote Plugin"),
				tooltip: localize('remoteAgentHost.addPluginTooltip', "Add a plugin folder that already exists on this remote agent host."),
				icon: Codicon.remote,
				run: () => this.addConfiguredPlugin(),
			},
		];
	}

	getItemActions(customization: Customization, clientId: string | undefined, sessionResource: URI, pluginManagement: RemotePluginManagementProvider | undefined): ICustomizationItemAction[] | undefined {
		if (clientId !== undefined) {
			return undefined;
		}
		const runtime = readRuntimePluginEnablement(customization);
		if (runtime) {
			if (!pluginManagement) {
				return undefined;
			}
			const managed = runtime.managedDesiredEnabled !== undefined || readCustomizationOrganizationMeta(customization)?.requiredEnabled !== undefined;
			return [{
				id: 'remoteAgentHost.uninstallPlugin',
				label: localize('remoteAgentHost.uninstallPlugin', "Uninstall"),
				icon: Codicon.trash,
				enabled: !managed,
				tooltip: managed ? localize('remoteAgentHost.pluginManaged', "This plugin is managed by your organization.") : undefined,
				run: async () => {
					const uri = this._connection.resourceUris.fromAgentHost(URI.parse(customization.uri));
					const installations = await pluginManagement.getInstallations(sessionResource, CancellationToken.None);
					const matches = installations.filter(installation => installation.state.target.kind === 'plugin' && isEqual(installation.state.target.uri, uri));
					if (matches.length !== 1) {
						throw new Error(localize('remoteAgentHost.pluginIdentityUnavailable', "The plugin installation identity is unavailable. Refresh the plugin inventory and try again."));
					}
					await pluginManagement.uninstall(sessionResource, matches[0], CancellationToken.None);
				},
			}];
		}
		return [{
			id: 'remoteAgentHost.removeConfiguredPlugin',
			label: localize('remoteAgentHost.removeConfiguredPlugin', "Remove from Remote Host"),
			icon: Codicon.trash,
			run: () => this.removeConfiguredPlugin(customization),
		}];
	}

	async removeConfiguredPlugin(customizationToRemove: Customization): Promise<void> {
		const updated = this.getConfiguredCustomizations().filter(customization => customizationKey(customization) !== customizationKey(customizationToRemove));
		this.dispatchCustomizations(updated);
	}

	private getConfiguredCustomizations(): readonly Customization[] {
		const rootState = this._connection.rootState.value;
		if (!rootState || rootState instanceof Error) {
			return [];
		}

		return getAgentHostConfiguredCustomizations(rootState.config?.values);
	}

	private dispatchCustomizations(customizations: readonly Customization[]): void {
		this._connection.dispatch(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: {
				[AgentHostConfigKey.Customizations]: customizations.map(c => ({
					uri: c.uri,
					displayName: c.name,
				})),
			},
		});
	}

	private async pickRemotePluginFolder(title: string): Promise<URI | undefined> {
		try {
			const selected = await this._fileDialogService.showOpenDialog({
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				title,
				availableFileSystems: [AGENT_HOST_SCHEME],
				defaultUri: agentHostUri(this._connectionAuthority, '/'),
			});
			return selected?.[0];
		} catch {
			return undefined;
		}
	}

	private async addConfiguredPlugin(): Promise<void> {
		const selected = await this.pickRemotePluginFolder(localize('remoteAgentHost.selectPluginFolder', "Select Plugin Folder on {0}", this._hostLabel));
		if (!selected) {
			return;
		}

		// eslint-disable-next-line local/code-agent-host-uri-mapping -- unwraps a folder selected explicitly from this remote host's Agent Host filesystem provider
		const original = fromAgentHostUri(selected);
		const uriString = original.toString();
		const newCustomization: Customization = {
			type: CustomizationType.Plugin,
			id: customizationId(uriString),
			uri: uriString,
			name: basename(original) || original.path,
		};

		const current = this.getConfiguredCustomizations();
		const nextKey = customizationKey(newCustomization);
		if (current.some(customization => customizationKey(customization) === nextKey)) {
			this._notificationService.info(localize(
				'remoteAgentHost.pluginAlreadyConfigured',
				"'{0}' is already configured on {1}.",
				newCustomization.name,
				this._hostLabel,
			));
			return;
		}

		this.dispatchCustomizations([...current, newCustomization]);
	}
}

/**
 * Creates a {@link IHarnessDescriptor} for a remote agent discovered via
 * the agent host protocol.
 */
export function createRemoteAgentHarnessDescriptor(
	harnessId: string,
	displayName: string,
	controller: RemoteAgentPluginController,
	itemProvider: AgentCustomizationItemProvider,
	syncProvider: ICustomizationSyncProvider,
	customAgentTarget?: Target,
	modelCatalogueStatus?: IObservable<AgentModelCatalogStatus | undefined>,
	agentLabel?: string,
	pluginManagement?: RemotePluginManagementProvider,
	catalogManagement?: ICustomizationMarketplaceInstallProvider & ICustomizationMarketplaceSearchProvider & ICustomizationMcpConfigurationProvider,
	operations?: ICustomizationHarness,
): IHarnessDescriptor {
	return {
		id: harnessId,
		label: displayName,
		agentLabel,
		icon: ThemeIcon.fromId(Codicon.remote.id),
		customAgentTarget,
		modelCatalogueStatus,
		hiddenSections: [AICustomizationManagementSection.Models],
		hideGenerateButton: true,
		itemProvider,
		syncProvider,
		pluginActions: controller.pluginActions,
		marketplaceInstallProvider: catalogManagement ?? pluginManagement,
		marketplaceManagementProvider: pluginManagement,
		pluginInstallProvider: pluginManagement,
		marketplaceSearchProvider: catalogManagement,
		mcpConfigurationProvider: catalogManagement ? {
			label: displayName,
			addGlobal: (name, config) => catalogManagement.addGlobal(name, config),
		} : undefined,
		operations,
	};
}
