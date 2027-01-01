/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../base/common/event.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { derived } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { isCopilotAgentHostProvider, parseAgentHostHarness } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { withCustomizationEnablement } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { CustomizationEnablementKind } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IAllowedMcpServersService } from '../../../../../../platform/mcp/common/mcpManagement.js';
import { IMcpServer, IMcpService, MCP_PLUGIN_COLLECTION_ID_PREFIX } from '../../../../mcp/common/mcpTypes.js';
import { IConfigurationResolverService } from '../../../../../services/configurationResolver/common/configurationResolver.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { AICustomizationSource } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationMcpServer } from '../../../common/customizationHarness/customizationMcpServerOperations.js';
import { type ICustomizationSyncProvider } from '../../../common/customizationHarnessService.js';
import { ContributionEnablementState, isContributionEnabled } from '../../../common/enablement.js';
import { IAgentPlugin, IAgentPluginAgent, IAgentPluginService, setAgentPluginGlobalEnablement } from '../../../common/plugins/agentPluginService.js';
import { PromptFileSource, PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { IAgenticSkillsService } from '../../../common/promptSyntax/service/agenticSkillsService.js';
import { IChatExtensionCustomizationsService } from '../../../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { IPromptPath, IPromptsService, matchesSessionType, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { AgentHostMcpServerDelivery, resolveMcpServersForAgentHostDelivery } from './agentHostMcpServerSupport.js';
import { type ISyncableMcpServer } from './syncedCustomizationBundler.js';
import { getMcpCollectionProvenance, getMcpExtensionSupplier, getMcpServerDefinitionUri } from '../../aiCustomization/mcpServerProvenance.js';

export const IAgentHostClientCustomizationsService = createDecorator<IAgentHostClientCustomizationsService>('agentHostClientCustomizationsService');

/**
 * Prompt types that participate in auto-sync to an agent host harness.
 *
 * Hooks are intentionally excluded — bundling hooks requires merging into
 * `hooks/hooks.json`.
 */
const SYNCABLE_PROMPT_TYPES: readonly PromptsType[] = [
	PromptsType.agent,
	PromptsType.skill,
	PromptsType.instructions,
	PromptsType.prompt,
];

export interface IClientCustomizationCollectOptions {
	/** The session's working directories, against which workspace MCP servers are resolved. */
	readonly roots: readonly URI[];
	/** The harness's opt-outs; opted-out files are reported as disabled. */
	readonly syncProvider: ICustomizationSyncProvider;
	/** Ships user prompt files to a host that doesn't share the client's file system. */
	readonly includeUserStorage?: boolean;
}

/** A customization file that only the client knows about. */
export interface ILocalCustomizationFile {
	readonly uri: URI;
	readonly type: PromptsType;
	readonly source: AICustomizationSource;
	readonly disabled: boolean;
	readonly extensionId?: string;
	/** Display name of the contributing extension, when {@link extensionId} is set. */
	readonly extensionLabel?: string;
}

/** A plugin that the client knows about, with its client-owned global enablement. */
export interface IClientPlugin {
	readonly plugin: IAgentPlugin;
	/** The client's global decision for the plugin. */
	readonly enabled: boolean;
	/** `false` for a plugin that the harness's runtime installed, which only provides agents for the picker. */
	readonly forwarded: boolean;
	/**
	 * The plugin's agents that can be selected before the host reports the session's customizations: none when the
	 * plugin is effectively disabled, and none that the user opted out of syncing.
	 */
	readonly selectableAgents: readonly IAgentPluginAgent[];
}

/** Everything the client contributes to an agent host session of one harness. */
export interface IClientCustomizationSnapshot {
	readonly files: readonly ILocalCustomizationFile[];
	readonly plugins: readonly IClientPlugin[];
	/** MCP servers that the client forwards, outside of plugins. */
	readonly mcpServers: readonly ISyncableMcpServer[];
}

/** Control over the global enablement of a plugin that the client forwards, which the client owns. */
export interface IClientPluginEnablement {
	/** The enabled state the user's organization requires, when it manages the plugin's enablement. */
	readonly organizationRequiredEnabled?: boolean;
	/** Changes the client's global decision, which agent host sessions receive with their next update. */
	setEnabled(enabled: boolean): Promise<void>;
}

/** An MCP server that the client bundles for agent host sessions: where it comes from, and its client-owned global decision. */
export interface IClientMcpServer extends Pick<ICustomizationMcpServer, 'scope' | 'definitionUri' | 'supplier'> {
	/** Changes the client's global decision, which agent host sessions receive with their next update. */
	setEnabled(enabled: boolean): Promise<void>;
}

/**
 * Collects the customizations that the client contributes to agent host sessions: files that only the client knows
 * (extension contributions, built-in skills, configured locations), plugins, and MCP servers.
 *
 * Owns no publication state; {@link IAgentHostActiveClientService} turns snapshots into published customizations.
 */
export interface IAgentHostClientCustomizationsService {
	readonly _serviceBrand: undefined;

	/** Fires when any source that a snapshot depends on may have changed. */
	readonly onDidChange: Event<void>;

	collect(sessionType: string, options: IClientCustomizationCollectOptions, token: CancellationToken): Promise<IClientCustomizationSnapshot>;

	/** Control over the global enablement of `pluginUri`, or `undefined` when the client doesn't forward that plugin. */
	getPluginEnablement(pluginUri: URI): IClientPluginEnablement | undefined;

	/** The MCP server that the client bundles as `name`, or `undefined` when it bundles none by that name. */
	getMcpServer(name: string): IClientMcpServer | undefined;
}

export class AgentHostClientCustomizationsService implements IAgentHostClientCustomizationsService {
	declare readonly _serviceBrand: undefined;

	readonly onDidChange: Event<void>;

	constructor(
		@IPromptsService private readonly _promptsService: IPromptsService,
		@IChatExtensionCustomizationsService private readonly _extensionCustomizations: IChatExtensionCustomizationsService,
		@IAgenticSkillsService private readonly _agenticSkills: IAgenticSkillsService,
		@IAgentPluginService private readonly _agentPluginService: IAgentPluginService,
		@IMcpService private readonly _mcpService: IMcpService,
		@IConfigurationResolverService private readonly _configurationResolverService: IConfigurationResolverService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IAllowedMcpServersService private readonly _allowedMcpServersService: IAllowedMcpServersService,
		@IExtensionService private readonly _extensionService: IExtensionService,
	) {
		// Each recomputation returns a new object, so any change of a read observable fires the event.
		// Plugins and MCP servers are published with their global decision, which a workspace override
		// hides from their effective enablement, so the global decision is read as well.
		const pluginsAndMcpServers = derived(reader => {
			for (const plugin of this._agentPluginService.plugins.read(reader)) {
				plugin.enablement.read(reader);
				this._agentPluginService.enablementModel.readProfileEnabled(plugin.uri.toString(), reader);
				plugin.hooks.read(reader);
				plugin.commands.read(reader);
				plugin.skills.read(reader);
				plugin.agents.read(reader);
				plugin.instructions.read(reader);
				plugin.mcpServerDefinitions.read(reader);
			}
			for (const server of this._mcpService.servers.read(reader)) {
				server.enablement.read(reader);
				this._mcpService.enablementModel.readProfileEnabled(server.definition.id, reader);
				server.readDefinitions().read(reader);
			}
			return {};
		});
		this.onDidChange = Event.any<unknown>(
			this._promptsService.onDidChangeCustomAgents,
			this._promptsService.onDidChangeSlashCommands,
			this._promptsService.onDidChangeSkills,
			this._promptsService.onDidChangeInstructions,
			this._extensionCustomizations.onDidChange,
			this._agenticSkills.onDidChange,
			this._allowedMcpServersService.onDidChangeAllowedMcpServers,
			Event.fromObservableLight(pluginsAndMcpServers),
		) as Event<void>;
	}

	async collect(sessionType: string, options: IClientCustomizationCollectOptions, token: CancellationToken): Promise<IClientCustomizationSnapshot> {
		const [files, mcpServers] = await Promise.all([
			this._collectFiles(sessionType, options, token),
			this._collectMcpServers(sessionType, options.roots),
		]);
		return { files, plugins: this._collectPlugins(sessionType, options.syncProvider), mcpServers };
	}

	getPluginEnablement(pluginUri: URI): IClientPluginEnablement | undefined {
		const plugin = this._findForwardedPlugin(pluginUri);
		if (!plugin) {
			return undefined;
		}
		const organizationRequiredEnabled = plugin.policyBlocked?.get() ? false : plugin.policyEnablement?.get();
		return {
			...(organizationRequiredEnabled !== undefined ? { organizationRequiredEnabled } : {}),
			setEnabled: async enabled => {
				const current = this._findForwardedPlugin(pluginUri);
				if (!current) {
					throw new Error(localize('agentHostClientPlugin.unavailable', "The plugin is no longer installed."));
				}
				await setAgentPluginGlobalEnablement(current, this._agentPluginService.enablementModel, enabled);
			},
		};
	}

	/** Plugins that a harness's runtime installed are never forwarded, see {@link _collectPlugins}. */
	private _findForwardedPlugin(pluginUri: URI): IAgentPlugin | undefined {
		return this._agentPluginService.plugins.get().find(plugin => plugin.discovery !== 'harness' && isEqual(plugin.uri, pluginUri));
	}

	getMcpServer(name: string): IClientMcpServer | undefined {
		const server = this._findBundledMcpServer(name);
		if (!server) {
			return undefined;
		}
		const definitions = server.readDefinitions().get();
		const { scope, extensionId } = getMcpCollectionProvenance(server.collection.id, definitions.collection);
		const definitionUri = getMcpServerDefinitionUri(definitions);
		return {
			scope,
			...(definitionUri ? { definitionUri } : {}),
			...(extensionId ? { supplier: getMcpExtensionSupplier(extensionId, this._extensionService.extensions) } : {}),
			setEnabled: async enabled => {
				const current = this._findBundledMcpServer(name);
				if (!current) {
					throw new Error(localize('agentHostClientMcpServer.unavailable', "The MCP server '{0}' is no longer configured.", name));
				}
				const model = this._mcpService.enablementModel;
				if (model.setGlobalEnabled) {
					model.setGlobalEnabled(current.definition.id, enabled);
				} else {
					model.setEnabled(current.definition.id, enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
				}
			},
		};
	}

	/** Servers are bundled by their label, and never from plugins, see {@link _collectMcpServers}. */
	private _findBundledMcpServer(name: string): IMcpServer | undefined {
		return this._mcpService.servers.get().find(server => server.definition.label === name && !server.collection.id.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX));
	}

	/**
	 * Lists the files that only the client knows: extension contributions, built-in skills bundled with the Agents
	 * app, files in non-default configured locations, and, for remote hosts, user prompt files. Default locations
	 * remain host-discovered.
	 */
	private async _collectFiles(sessionType: string, options: IClientCustomizationCollectOptions, token: CancellationToken): Promise<readonly ILocalCustomizationFile[]> {
		const result: ILocalCustomizationFile[] = [];
		const seenUris = new ResourceSet();
		const harnessSessionType = parseAgentHostHarness(sessionType) ?? sessionType;
		// Of the profile-wide disabled states, agent hosts honor only those of built-in skills.
		const disabledBuiltinSkills = this._agenticSkills.getDisabledSkills();
		for (const type of SYNCABLE_PROMPT_TYPES) {
			// Standalone files are forwarded from configured locations, and remote hosts also get all user files.
			const standaloneStorages = type === PromptsType.prompt
				? (options.includeUserStorage ? [PromptsStorage.user] : [])
				: [PromptsStorage.local, PromptsStorage.user];
			const lists = await Promise.all([
				...standaloneStorages.map(async storage => (await this._promptsService.listPromptFilesForStorage(type, storage, token))
					.filter(file => (storage === PromptsStorage.user && options.includeUserStorage)
						|| file.source === PromptFileSource.ConfigWorkspace
						|| file.source === PromptFileSource.ConfigPersonal)),
				this._extensionCustomizations.getExtensionPromptFiles(type, token),
				type === PromptsType.skill ? this._agenticSkills.getSkills(token) : Promise.resolve([]),
			]);
			for (const file of lists.flat() as IPromptPath[]) {
				if (!matchesSessionType(file.sessionTypes, harnessSessionType) || seenUris.has(file.uri)) {
					continue;
				}
				seenUris.add(file.uri);
				result.push({
					uri: file.uri,
					type,
					source: file.storage,
					extensionId: file.extension?.identifier.value,
					extensionLabel: file.extension ? file.extension.displayName || file.extension.identifier.value : undefined,
					disabled: options.syncProvider.isDisabled(file.uri)
						|| (file.storage === PromptsStorage.builtIn && disabledBuiltinSkills.has(file.uri)),
				});
			}
		}
		return result;
	}

	/**
	 * Lists the installed plugins to forward. Plugins that a harness's runtime installed belong to that runtime:
	 * they are never forwarded, and only that harness, which discovers them natively, shows their agents early.
	 */
	private _collectPlugins(sessionType: string, syncProvider: ICustomizationSyncProvider): readonly IClientPlugin[] {
		const nativeHarnessPlugins = isCopilotAgentHostProvider(parseAgentHostHarness(sessionType) ?? sessionType);
		return this._agentPluginService.plugins.get().flatMap(plugin => {
			const harnessOwned = plugin.discovery === 'harness';
			if (harnessOwned && !nativeHarnessPlugins) {
				return [];
			}
			return [{
				selectableAgents: isContributionEnabled(plugin.enablement.get())
					? plugin.agents.get().filter(agent => !syncProvider.isDisabled(agent.uri))
					: [],
				plugin,
				enabled: this._agentPluginService.enablementModel.readProfileEnabled(plugin.uri.toString()),
				forwarded: !harnessOwned,
			}];
		});
	}

	/**
	 * Collects MCP servers with resolved, representable configurations, excluding policy-blocked servers, plugin-sourced servers, duplicate built-ins, and workspace-discovered servers other than `.vscode/mcp.json` entries.
	 * Copilot-home `mcp-config.json` (`COPILOT_HOME`, otherwise `~/.copilot`) is runtime-discovered only by the window's own Copilot host on the same machine and is never forwarded.
	 */
	private async _collectMcpServers(sessionType: string, roots: readonly URI[]): Promise<ISyncableMcpServer[]> {
		const resolved = await resolveMcpServersForAgentHostDelivery(this._mcpService.servers.get(), this._configurationResolverService, this._allowedMcpServersService, sessionType, roots, this._environmentService.remoteAuthority ?? null);
		return resolved.flatMap(({ server, definition, delivery, projectedConfiguration }) => {
			if (delivery !== AgentHostMcpServerDelivery.ClientForwarded || !definition || !projectedConfiguration) {
				return [];
			}
			return [{
				name: server.definition.label,
				configuration: projectedConfiguration,
				...(definition.defaultCwd && { defaultCwd: definition.defaultCwd }),
				enablement: withCustomizationEnablement(undefined, CustomizationEnablementKind.Global, {
					kind: CustomizationEnablementKind.Global,
					enabled: this._mcpService.enablementModel.readProfileEnabled(server.definition.id),
				}),
			} satisfies ISyncableMcpServer];
		});
	}
}

registerSingleton(IAgentHostClientCustomizationsService, AgentHostClientCustomizationsService, InstantiationType.Delayed);
