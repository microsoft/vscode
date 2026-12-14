/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { PolicyCategory } from '../../../../../base/common/policy.js';
import { AgentHostOpenOnWebAndMobileSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { CloudSandboxAutoConnectOnOpenSettingId, CloudSandboxPortForwardingEnabledSettingId, CloudSandboxSessionFeedEnabledSettingId, ICloudSandboxAgentHostService, ICloudSandboxApiService, ICloudSandboxDraftPreparationService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { RemoteAgentHostsEnabledSettingId, WorkspaceRemoteAgentHostsSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { SSHRemoteAgentHostProxiesSettingId } from '../../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { COPILOT_REMOTE_CONTROL_MODE_KEY } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { CloudSandboxAgentHostService } from './cloudSandboxAgentHostService.js';
import { CloudSandboxApiService } from './cloudSandboxApiService.js';
import { CloudSandboxDraftPreparationService } from './cloudSandboxDraftPreparationService.js';
import { CloudSandboxModelCatalogService, ICloudSandboxModelCatalogService } from './cloudSandboxModels.js';
import { CloudSandboxTelemetryService, ICloudSandboxTelemetryService } from './cloudSandboxTelemetry.js';
import { EditorCloudSandboxContribution } from './editorCloudSandboxContribution.js';
import { EditorExtensionRemoteAgentHostsContribution } from './editorExtensionRemoteAgentHosts.js';
import { RemoteAgentHostContribution } from './remoteAgentHostChatContribution.js';
import './missionControlEnvironmentActions.js';
import { AgentHostDefaultCloneDirectorySettingId, AgentHostRemoteConnectionsSettingId, GitHubEnvironmentsEnabledSettingId, IGitHubEnvironmentDevTunnelService, IMissionControlAvailabilityService, IMissionControlEnvironmentService, IMissionControlSharingService, IRemoteGitHubEnvironmentSharingService, MissionControlUseLocalCredentialsConfigKey, MissionControlUseLocalCredentialsSettingId } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { MissionControlEnvironmentService } from './missionControlEnvironmentService.js';
import { MissionControlSharingService } from './missionControlSharingService.js';
import { IRemoteAgentHostConnectionCustomizationService, RemoteAgentHostConnectionCustomizationService } from './remoteAgentHostConnectionCustomization.js';
import { IAgentHostAdvertisedAuthenticationResolver } from '../../../../../platform/agentHost/common/agentHostAdvertisedAuthentication.js';
import { RemoteAgentHostAuthenticationResolver } from './remoteAgentHostAuthenticationResolver.js';
import { MissionControlAvailabilityService } from './missionControlAvailabilityService.js';
import { RemoteGitHubEnvironmentSharingService } from './remoteGitHubEnvironmentSharingService.js';
import { GitHubEnvironmentDevTunnelService } from './gitHubEnvironmentDevTunnelService.js';

class MissionControlContribution {
	static readonly ID = 'workbench.contrib.missionControl';
	constructor(
		@IMissionControlSharingService _sharingService: IMissionControlSharingService,
	) { }
}

registerSingleton(ICloudSandboxTelemetryService, CloudSandboxTelemetryService, InstantiationType.Delayed);
registerSingleton(ICloudSandboxApiService, CloudSandboxApiService, InstantiationType.Delayed);
registerSingleton(ICloudSandboxDraftPreparationService, CloudSandboxDraftPreparationService, InstantiationType.Delayed);
registerSingleton(ICloudSandboxModelCatalogService, CloudSandboxModelCatalogService, InstantiationType.Delayed);
registerSingleton(ICloudSandboxAgentHostService, CloudSandboxAgentHostService, InstantiationType.Delayed);
registerSingleton(IMissionControlEnvironmentService, MissionControlEnvironmentService, InstantiationType.Delayed);
registerSingleton(IMissionControlSharingService, MissionControlSharingService, InstantiationType.Delayed);
registerSingleton(IRemoteGitHubEnvironmentSharingService, RemoteGitHubEnvironmentSharingService, InstantiationType.Delayed);
registerSingleton(IGitHubEnvironmentDevTunnelService, GitHubEnvironmentDevTunnelService, InstantiationType.Delayed);
registerSingleton(IMissionControlAvailabilityService, MissionControlAvailabilityService, InstantiationType.Delayed);
registerSingleton(IRemoteAgentHostConnectionCustomizationService, RemoteAgentHostConnectionCustomizationService, InstantiationType.Delayed);
registerSingleton(IAgentHostAdvertisedAuthenticationResolver, RemoteAgentHostAuthenticationResolver, InstantiationType.Delayed);

registerWorkbenchContribution2(RemoteAgentHostContribution.ID, RemoteAgentHostContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(EditorCloudSandboxContribution.ID, EditorCloudSandboxContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(EditorExtensionRemoteAgentHostsContribution.ID, EditorExtensionRemoteAgentHostsContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(MissionControlContribution.ID, MissionControlContribution, WorkbenchPhase.AfterRestored);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	properties: {
		[SSHRemoteAgentHostProxiesSettingId]: {
			type: 'object',
			default: {},
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			restricted: true,
			tags: ['advanced'],
			description: localize('chat.sshRemoteAgentHostProxies', "HTTP and HTTPS proxy URLs used to download or update the VS Code CLI and start a dedicated agent host over SSH. Use ssh:<alias> for an SSH config host or user@host:port for an explicit connection. The proxy must be reachable from the SSH host."),
			additionalProperties: {
				type: 'object',
				additionalProperties: false,
				properties: {
					httpProxy: { type: 'string', description: localize('chat.sshRemoteAgentHostProxies.http', "Proxy URL for HTTP requests.") },
					httpsProxy: { type: 'string', description: localize('chat.sshRemoteAgentHostProxies.https', "Proxy URL for HTTPS requests.") },
				},
			},
		},
		[AgentHostRemoteConnectionsSettingId]: {
			type: 'string',
			enum: ['devTunnel', 'githubEnvironment'],
			enumDescriptions: [
				localize('remoteConnections.devTunnel', "Allow remote connections through a secure Dev Tunnel from VS Code or a browser."),
				localize('remoteConnections.githubEnvironment', "Register this machine as a GitHub environment for remote agent access. Remote clients receive trusted-owner access to sessions, tools, and workspace resources. Session actions are mirrored to GitHub for catalog and history storage. Conversation content is not end-to-end encrypted."),
			],
			description: localize('remoteConnections', "Choose the connection method used by Allow Remote Connections. Selecting a method in the Remote Connections menu updates this setting and enables sharing. Selecting Off disables sharing without changing the preferred method. Changing this setting directly turns sharing off."),
			default: 'devTunnel',
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['advanced'],
		},
		[RemoteAgentHostsEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.remoteAgentHosts.enabled', "Enable connecting to remote agent hosts."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['experimental', 'advanced'],
		},
		[WorkspaceRemoteAgentHostsSettingId]: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					address: { type: 'string', description: localize('chat.workspaceRemoteAgentHosts.address', "The WebSocket address of the remote agent host (e.g. \"localhost:3000\").") },
					name: { type: 'string', description: localize('chat.workspaceRemoteAgentHosts.name', "A display name for this remote agent host.") },
					connectionToken: { type: 'string', description: localize('chat.workspaceRemoteAgentHosts.connectionToken', "An optional connection token for authenticating with the remote agent host.") },
				},
				required: ['address', 'name'],
			},
			markdownDescription: localize('chat.workspaceRemoteAgentHosts', "WebSocket remote agent hosts that editor windows connect to while this workspace is open. Their agents become available in Chat, and their sessions are listed there. Editor windows also connect to the hosts that extensions register, but not to the hosts in `#chat.remoteAgentHosts#`; those belong to the Agents window. Only applies in trusted workspaces; connected hosts receive your GitHub credentials, so only list hosts you trust."),
			default: [],
			scope: ConfigurationScope.WINDOW,
			restricted: true,
			tags: ['experimental', 'advanced'],
		},
		[GitHubEnvironmentsEnabledSettingId]: {
			type: 'boolean',
			description: localize('githubEnvironments.enabled', "Enable sharing this machine as a GitHub environment and discovering and connecting to your other shared machines through Mission Control."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['advanced'],
			policy: {
				name: 'ChatAgentHostGitHubEnvironments',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.144',
				managedSettings: { [COPILOT_REMOTE_CONTROL_MODE_KEY]: { type: 'string' } },
				value: policyData => policyData.managedSettings?.[COPILOT_REMOTE_CONTROL_MODE_KEY] === 'disabled' ? false : undefined,
				localization: {
					description: {
						key: 'githubEnvironments.enabled.policy',
						value: localize('githubEnvironments.enabled.policy', "Controls whether this machine can be shared as a GitHub environment and connect to other shared machines through Mission Control."),
					},
				},
			},
		},
		[AgentHostDefaultCloneDirectorySettingId]: {
			type: 'string',
			markdownDescription: localize('agentHost.defaultCloneDirectory', "Root folder for repositories cloned by remote clients when this machine is shared as a GitHub environment. Repositories are cloned into `<root>/<owner>/<repository>`. Use an absolute path or a path starting with `~` for the local user's home folder. The folder is created if needed. When empty, falls back to `#git.defaultCloneDirectory#`, then the home folder. Changes apply to future clones and do not move existing repositories."),
			default: '',
			scope: ConfigurationScope.APPLICATION_MACHINE,
			restricted: true,
			ignoreSync: true,
		},
		[MissionControlUseLocalCredentialsSettingId]: {
			type: 'boolean',
			description: localize('missionControl.useLocalCredentials', "Use this host's GitHub and Copilot credentials for Mission Control sessions, including repository operations and restored background work, instead of the remote client's credentials. Remote clients must still authenticate as the same GitHub account. Requests use the host account's permissions and usage allowance. Changing this setting disconnects existing Mission Control clients."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['experimental', 'advanced'],
			ignoreSync: true,
			experiment: { mode: 'auto' },
			agentHost: { key: MissionControlUseLocalCredentialsConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[CloudSandboxAutoConnectOnOpenSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.cloudSandbox.autoConnectOnOpen', "Automatically connect to or wake a cloud sandbox environment in the background when opening or restoring its chat in the Agents Window. When disabled, connecting waits until you start composing or explicitly connect."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
		[CloudSandboxSessionFeedEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.cloudSandbox.sessionFeed.enabled', "Try Mission Control push notifications to discover and refresh cloud sandbox sessions when enabled for your GitHub account. If unavailable, use normal polling without repeated connection attempts until the window reloads, the account changes, or this setting is toggled. When disabled, do not request feed credentials or open a feed connection; use normal polling only."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
		},
		[CloudSandboxPortForwardingEnabledSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.cloudSandbox.portForwarding.enabled', "Show a panel for forwarding ports of a cloud sandbox session to private URLs. Requires port forwarding to be enabled for your GitHub account."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
		[AgentHostOpenOnWebAndMobileSettingId]: {
			type: 'boolean',
			description: localize('chat.agentHost.openOnWebAndMobile.enabled', "Offer to continue an agent session on the web or in GitHub Mobile, from the session's context and More Actions menus and from the toolbar of its last response. Available for cloud sessions, for sessions of computers shared as GitHub environments and, while this computer can be shared as a GitHub environment, for its local sessions. Sessions of computers shared through dev tunnels can be continued on the web only."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
	},
});
