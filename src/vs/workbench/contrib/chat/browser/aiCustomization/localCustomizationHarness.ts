/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, IReader, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICustomizationMarketplaceSourceQuery } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IMcpServerConfiguration } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { isWorkspaceFolder, IWorkspaceContextService, IWorkspaceFolder, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchMcpManagementService, LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IMcpWorkspaceInstallTargetService } from '../../../../services/mcp/common/mcpWorkspaceInstallTargetService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, IWorkbenchMcpServer, McpConnectionState } from '../../../mcp/common/mcpTypes.js';
import { AICustomizationScope } from '../../common/aiCustomizationWorkspaceService.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ICustomizationHarnessOperations } from '../../common/customizationHarness/customizationHarness.js';
import { CustomizationHarnessBase } from '../../common/customizationHarness/customizationHarnessBase.js';
import { CustomizationEnablementScope, ICustomizationEnablement, ICustomizationInventory } from '../../common/customizationHarness/customizationHarnessTypes.js';
import { getMarketplacePluginName, ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginPage, ICustomizationMarketplaceRefreshResult, ICustomizationMarketplaceRemoveResult } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { CustomizationMcpServerState, ICustomizationMcpServer, ICustomizationMcpServerInstallTarget, ICustomizationMcpServerOperations } from '../../common/customizationHarness/customizationMcpServerOperations.js';
import { CustomizationPluginInstallSource, ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations, toCustomizationPluginContent } from '../../common/customizationHarness/customizationPluginOperations.js';
import { ContributionEnablementState, IEnablementModel, isContributionEnabled } from '../../common/enablement.js';
import { clearAgentPluginWorkspaceEnablement, IAgentPlugin, IAgentPluginService, setAgentPluginEnablement, setAgentPluginGlobalEnablement } from '../../common/plugins/agentPluginService.js';
import { IAgentPluginRepositoryService } from '../../common/plugins/agentPluginRepositoryService.js';
import { IMarketplaceReference, deduplicateMarketplaceReferences, parseMarketplaceReference, parseMarketplaceReferences, readConfiguredMarketplaces } from '../../common/plugins/marketplaceReference.js';
import { readPluginContents } from '../../common/plugins/pluginContentsReader.js';
import { IPluginInstallService } from '../../common/plugins/pluginInstallService.js';
import { getGitHubRepositoryUri, getMarketplacePluginRepositoryUri, IMarketplacePlugin, IPluginMarketplaceService, isMarketplacePluginRecommended } from '../../common/plugins/pluginMarketplaceService.js';
import { ICustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { removePluginWithMarketplaceOwnership } from '../agentPluginActions.js';
import { getMcpCollectionProvenance, getMcpExtensionSupplier, getMcpServerDefinitionUri } from './mcpServerProvenance.js';
import { PluginCustomizationMarketplaceProvider } from './pluginCustomizationMarketplaceProvider.js';

const USER_MCP_TARGET_ID = 'user';
const REMOTE_MCP_TARGET_ID = 'remote';
const WORKSPACE_MCP_TARGET_ID = 'workspace';
const WORKSPACE_FOLDER_MCP_TARGET_PREFIX = 'folder:';

/**
 * Customization operations of the Local harness, implemented with VS Code's
 * own plugin, marketplace, and MCP services. Catalog installation remains in
 * the customization marketplace install service for now.
 */
export class LocalCustomizationHarness extends CustomizationHarnessBase {

	/** Marketplace edits rewrite the whole setting, so every session's edits take turns. */
	private readonly _marketplaceEdits = new Sequencer();

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super(SessionType.Local);
	}

	protected createOperations(sessionResource: URI): LocalCustomizationOperations {
		return this._instantiationService.createInstance(LocalCustomizationOperations, sessionResource, this._marketplaceEdits);
	}
}

class LocalCustomizationOperations extends Disposable implements ICustomizationHarnessOperations {

	readonly marketplaces: IObservable<ICustomizationMarketplaceOperations>;
	readonly plugins: IObservable<ICustomizationPluginOperations>;
	readonly mcpServers: IObservable<ICustomizationMcpServerOperations>;
	readonly catalog = constObservable(undefined);

	private _marketplaces: LocalMarketplaceOperations | undefined;
	private _plugins: LocalPluginOperations | undefined;
	private _mcpServers: LocalMcpServerOperations | undefined;

	constructor(
		readonly sessionResource: URI,
		marketplaceEdits: Sequencer,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		// Each group is created when it is first read.
		this.marketplaces = derived(this, () => this._marketplaces ??= this._register(instantiationService.createInstance(LocalMarketplaceOperations, marketplaceEdits)));
		this.plugins = derived(this, () => this._plugins ??= this._register(instantiationService.createInstance(LocalPluginOperations)));
		this.mcpServers = derived(this, () => this._mcpServers ??= this._register(instantiationService.createInstance(LocalMcpServerOperations)));
	}
}

interface ILocalMarketplace {
	readonly marketplace: ICustomizationMarketplace;
	readonly reference: IMarketplaceReference;
}

class LocalMarketplaceOperations extends Disposable implements ICustomizationMarketplaceOperations {

	readonly marketplaces: IObservable<ICustomizationInventory<ICustomizationMarketplace>>;

	constructor(
		private readonly _edits: Sequencer,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IPluginMarketplaceService private readonly _marketplaceService: IPluginMarketplaceService,
		@IAgentPluginRepositoryService private readonly _repositoryService: IAgentPluginRepositoryService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		const changed = observableSignalFromEvent(this, Event.any(
			Event.filter(_configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.PluginMarketplaces) || e.affectsConfiguration(ChatConfiguration.ExtraMarketplaces)),
			_marketplaceService.onDidChangeMarketplaces,
		));
		this.marketplaces = derived(this, reader => {
			changed.read(reader);
			// Query results say which plugins the workspace recommends.
			_marketplaceService.recommendedPlugins.read(reader);
			return { resolved: true, items: this.readMarketplaces().map(entry => entry.marketplace) };
		});
	}

	async add(source: string): Promise<ICustomizationMarketplace> {
		const reference = parseMarketplaceReference(source);
		if (!reference) {
			throw new Error(localize('localHarness.marketplace.invalid', "'{0}' is not a valid plugin marketplace source.", source));
		}
		return this._edits.queue(async () => {
			const existing = this.findMarketplace(reference.canonicalId);
			if (existing) {
				return existing.marketplace;
			}
			await this._configurationService.updateValue(ChatConfiguration.PluginMarketplaces, [...readConfiguredMarketplaces(this._configurationService).userValues, reference.rawValue], ConfigurationTarget.USER);
			const added = this.findMarketplace(reference.canonicalId);
			if (!added) {
				throw new Error(localize('localHarness.marketplace.notAdded', "The marketplace '{0}' could not be added.", reference.displayLabel));
			}
			return added.marketplace;
		});
	}

	async remove(marketplaceId: string): Promise<ICustomizationMarketplaceRemoveResult> {
		return this._edits.queue(async () => {
			const entry = this.findMarketplace(marketplaceId);
			if (!entry) {
				return { removed: false };
			}
			if (entry.marketplace.managed) {
				throw new Error(localize('localHarness.marketplace.managed', "The marketplace '{0}' is managed by your organization.", entry.marketplace.label));
			}
			const { userValues } = readConfiguredMarketplaces(this._configurationService);
			const remaining = userValues.filter(value => typeof value !== 'string' || parseMarketplaceReference(value)?.canonicalId !== marketplaceId);
			if (remaining.length === userValues.length) {
				throw new Error(localize('localHarness.marketplace.notInUserSettings', "The marketplace '{0}' is not configured in your user settings, so it can't be removed here.", entry.marketplace.label));
			}
			await this._configurationService.updateValue(ChatConfiguration.PluginMarketplaces, remaining, ConfigurationTarget.USER);
			return { removed: true };
		});
	}

	async refresh(marketplaceId?: string): Promise<readonly ICustomizationMarketplaceRefreshResult[]> {
		const errors = new Map<string, string>();
		await this._marketplaceService.fetchMarketplacePlugins(CancellationToken.None, marketplaceId ? new Set([marketplaceId]) : undefined, {
			refresh: true,
			onMarketplaceError: (reference, error) => errors.set(reference.canonicalId, getErrorMessage(error)),
		});
		const marketplaceIds = marketplaceId ? [marketplaceId] : this.readMarketplaces().map(entry => entry.marketplace.id);
		return marketplaceIds.map(id => {
			const error = errors.get(id);
			return error !== undefined ? { marketplaceId: id, error } : { marketplaceId: id };
		});
	}

	async query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplacePluginPage> {
		const entry = this.findMarketplace(marketplaceId);
		if (!entry) {
			throw new Error(localize('localHarness.marketplace.unknown', "The marketplace '{0}' is not configured.", marketplaceId));
		}
		const recommended = this._marketplaceService.recommendedPlugins.get();
		const page = await this._instantiationService.createInstance(PluginCustomizationMarketplaceProvider, entry.reference).query(query, token);
		if (!recommended.size) {
			return page;
		}
		// The query result carries the label the plugin's marketplace was fetched with, which is the alias when the
		// workspace's `extraKnownMarketplaces` also lists the marketplace, and the name its manifest declares.
		return {
			...page,
			items: page.items.map(item => isMarketplacePluginRecommended(recommended, {
				name: getMarketplacePluginName(item),
				marketplace: item.originLabel ?? entry.marketplace.label,
				marketplaceName: item.installation?.kind === 'configuredPlugin' ? item.installation.marketplace : undefined,
			}) ? { ...item, recommendation: { source: 'workspace' } } : item),
		};
	}

	async resolvePluginContents(marketplaceId: string, plugin: string, token: CancellationToken): Promise<ICustomizationPluginContents | undefined> {
		const marketplacePlugin = await findMarketplacePlugin(this._marketplaceService, marketplaceId, plugin, token);
		if (!marketplacePlugin) {
			return undefined;
		}
		await this._repositoryService.ensurePluginSource(marketplacePlugin, { token });
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		return readPluginContents(this._repositoryService.getPluginInstallUri(marketplacePlugin), this._fileService, await this._pathService.userHome(), this._logService);
	}

	private findMarketplace(marketplaceId: string): ILocalMarketplace | undefined {
		return this.readMarketplaces().find(entry => entry.marketplace.id === marketplaceId);
	}

	private readMarketplaces(): readonly ILocalMarketplace[] {
		const { effectiveValues, extraValues } = readConfiguredMarketplaces(this._configurationService);
		const configured = parseMarketplaceReferences(effectiveValues);
		const configuredIds = new Set(configured.map(reference => reference.canonicalId));
		const managed = new Set(parseMarketplaceReferences(extraValues).map(reference => reference.canonicalId));
		const defaults = new Set(parseMarketplaceReferences(this._configurationService.inspect<readonly unknown[]>(ChatConfiguration.PluginMarketplaces)?.defaultValue ?? []).map(reference => reference.canonicalId));
		const strictPolicy = this._marketplaceService.isStrictMarketplacePolicyActive();
		// The service's effective list adds the marketplaces that a trusted workspace provides.
		return deduplicateMarketplaceReferences(configured, this._marketplaceService.getMarketplaceReferences()).map(reference => ({
			reference,
			marketplace: {
				id: reference.canonicalId,
				label: reference.displayLabel,
				source: reference.rawValue,
				isDefault: defaults.has(reference.canonicalId),
				managed: managed.has(reference.canonicalId),
				available: !strictPolicy || this._marketplaceService.isMarketplaceTrusted(reference),
				...(configuredIds.has(reference.canonicalId) ? {} : { workspaceProvided: true }),
				contentUri: this._repositoryService.getRepositoryUri(reference),
			},
		}));
	}
}

/** The plugin named `plugin` of the marketplace `marketplaceId`, as the marketplace currently describes it. */
async function findMarketplacePlugin(marketplaceService: IPluginMarketplaceService, marketplaceId: string, plugin: string, token: CancellationToken, refresh?: boolean): Promise<IMarketplacePlugin | undefined> {
	const plugins = await marketplaceService.fetchMarketplacePlugins(token, new Set([marketplaceId]), refresh ? { refresh } : undefined);
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
	return plugins.find(candidate => candidate.name === plugin && candidate.marketplaceReference.canonicalId === marketplaceId);
}

class LocalPluginOperations extends Disposable implements ICustomizationPluginOperations {

	readonly enablementScopes: readonly CustomizationEnablementScope[];
	readonly plugins: IObservable<ICustomizationInventory<ICustomizationPlugin>>;

	constructor(
		@IAgentPluginService private readonly _agentPluginService: IAgentPluginService,
		@IPluginInstallService private readonly _pluginInstallService: IPluginInstallService,
		@IPluginMarketplaceService private readonly _marketplaceService: IPluginMarketplaceService,
		@ICustomizationMarketplaceInstallService private readonly _marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();
		const hasWorkspace = workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY;
		this.enablementScopes = hasWorkspace ? ['global', 'workspace'] : ['global'];
		this.plugins = derived(this, reader => {
			const installations = _marketplaceInstallService.installations.read(reader);
			return {
				resolved: true,
				items: _agentPluginService.plugins.read(reader).map(plugin => toLocalPlugin(plugin, _agentPluginService.enablementModel, installations, hasWorkspace, reader)),
			};
		});
	}

	async install(source: CustomizationPluginInstallSource, token: CancellationToken): Promise<string | undefined> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (source.kind === 'source') {
			const result = await this._pluginInstallService.installPluginFromSource(source.source);
			if (!result.success) {
				throw result.message ? new Error(result.message) : new CancellationError();
			}
			return result.installedUri?.toString();
		}
		const plugin = await findMarketplacePlugin(this._marketplaceService, source.marketplaceId, source.plugin, token);
		if (!plugin) {
			throw new Error(localize('localHarness.plugin.notInMarketplace', "The marketplace doesn't contain a plugin named '{0}'.", source.plugin));
		}
		await this._pluginInstallService.installPlugin(plugin, token);
		// installPlugin reports its failures and a declined confirmation itself, without rejecting.
		const uri = this._pluginInstallService.getPluginInstallUri(plugin);
		if (!this._marketplaceService.installedPlugins.get().some(candidate => isEqual(candidate.pluginUri, uri))) {
			throw new Error(localize('localHarness.plugin.installIncomplete', "The plugin could not be installed. Review the installation error and try again."));
		}
		return uri.toString();
	}

	validateSource(source: string): string | undefined {
		return this._pluginInstallService.validatePluginSource(source);
	}

	async update(pluginId?: string): Promise<readonly string[]> {
		if (pluginId === undefined) {
			const result = await this._pluginInstallService.updateAllPlugins({}, CancellationToken.None);
			if (result.failedNames.length) {
				throw new Error(localize('localHarness.plugin.updateFailed', "These plugins could not be updated: {0}", result.failedNames.join(', ')));
			}
			return result.updatedNames;
		}
		const installed = this.findPlugin(pluginId);
		if (!installed.fromMarketplace) {
			throw new Error(localize('localHarness.plugin.notUpdatable', "The plugin '{0}' wasn't installed from a marketplace, so it can't be updated.", installed.label));
		}
		// Like updating all plugins, update to the marketplace's current descriptor rather than the installed one.
		const { name, marketplaceReference } = installed.fromMarketplace;
		const current = await findMarketplacePlugin(this._marketplaceService, marketplaceReference.canonicalId, name, CancellationToken.None, true);
		if (!current) {
			throw new Error(localize('localHarness.plugin.notInMarketplaceAnymore', "The marketplace no longer contains the plugin '{0}'.", installed.label));
		}
		return await this._pluginInstallService.updatePlugin(current) ? [installed.label] : [];
	}

	async uninstall(pluginId: string): Promise<void> {
		const plugin = this.findPlugin(pluginId);
		if (plugin.policyEnablement?.get() === true) {
			throw new Error(localize('localHarness.plugin.requiredByPolicy', "The plugin '{0}' is required by your organization, so it can't be uninstalled.", plugin.label));
		}
		// A plugin installed from a catalog is removed together with its installation record.
		if (!plugin.remove || !await removePluginWithMarketplaceOwnership(plugin, this._marketplaceInstallService)) {
			throw new Error(localize('localHarness.plugin.notRemovable', "The plugin '{0}' could not be uninstalled.", plugin.label));
		}
	}

	async setEnabled(pluginId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void> {
		const plugin = this.findPlugin(pluginId);
		const model = this._agentPluginService.enablementModel;
		if (scope === 'global') {
			if (enabled === null) {
				throw new Error(localize('localHarness.enablement.globalInheritance', "Global enablement must be enabled or disabled."));
			}
			await setAgentPluginGlobalEnablement(plugin, model, enabled);
			// Enabling a plugin that a colliding plugin blocks selects it instead, as enabling it for the workspace does.
			const key = plugin.uri.toString();
			if (enabled && !plugin.setEnabled && model.readWorkspaceEnabled?.(key) === undefined && !isContributionEnabled(model.readEnabled(key))) {
				await setAgentPluginEnablement(plugin, model, ContributionEnablementState.EnabledProfile);
			}
			return;
		}
		if (!this.enablementScopes.includes(scope)) {
			throw new Error(localize('localHarness.enablement.scopeUnavailable', "Enablement can't be changed for this scope here."));
		}
		if (enabled === null) {
			clearAgentPluginWorkspaceEnablement(plugin, model);
			return;
		}
		await setAgentPluginEnablement(plugin, model, enabled ? ContributionEnablementState.EnabledWorkspace : ContributionEnablementState.DisabledWorkspace);
	}

	private findPlugin(pluginId: string): IAgentPlugin {
		const plugin = this._agentPluginService.plugins.get().find(candidate => candidate.uri.toString() === pluginId);
		if (!plugin) {
			throw new Error(localize('localHarness.plugin.unknown', "The plugin is no longer installed."));
		}
		return plugin;
	}
}

function toLocalPlugin(plugin: IAgentPlugin, model: IEnablementModel, installations: ICustomizationMarketplaceInstallationSnapshot, hasWorkspace: boolean, reader: IReader): ICustomizationPlugin {
	const state = plugin.enablement.read(reader);
	const policy = plugin.policyEnablement?.read(reader);
	const blocked = plugin.policyBlocked?.read(reader) ?? false;
	const runtimeOwned = plugin.copilotCliInstallation !== undefined;
	const version = plugin.version?.read(reader);
	const teamProvided = plugin.teamProvided?.read(reader);
	const fromMarketplace = plugin.fromMarketplace;
	const repositoryUri = (fromMarketplace && getMarketplacePluginRepositoryUri(fromMarketplace))
		?? getGitHubRepositoryUri(installations.findByTarget({ kind: 'plugin', uri: plugin.uri })?.resource.repository);
	const key = plugin.uri.toString();
	const lockedReason = blocked
		? localize('localHarness.plugin.blocked', "This plugin is blocked by your organization.")
		: policy !== undefined ? localize('localHarness.plugin.managed', "This plugin is managed by your organization.") : undefined;
	const organizationRequiredEnabled = blocked ? false : policy;
	const enablement: ICustomizationEnablement = {
		effective: !blocked && (policy ?? isContributionEnabled(state)),
		global: runtimeOwned ? isContributionEnabled(state) : model.readProfileEnabled(key, reader),
		...(hasWorkspace && !runtimeOwned ? { workspace: model.readWorkspaceEnabled?.(key, reader) ?? null } : {}),
		...(lockedReason ? { lockedReason } : {}),
		...(organizationRequiredEnabled !== undefined ? { organizationRequiredEnabled } : {}),
	};
	const description = fromMarketplace?.description;
	return {
		id: key,
		label: plugin.label,
		...(description ? { description } : {}),
		...(version ? { version } : {}),
		scope: 'user',
		...(fromMarketplace ? { marketplaceId: fromMarketplace.marketplaceReference.canonicalId, marketplacePlugin: fromMarketplace.name } : {}),
		...(repositoryUri ? { repositoryUri } : {}),
		contentUri: plugin.uri,
		enablement,
		// Only a plugin the organization requires can't be uninstalled; a blocked one can.
		removable: !!plugin.remove && policy !== true,
		...(teamProvided !== undefined ? { teamProvided } : {}),
		contents: {
			agents: plugin.agents.read(reader).map(toCustomizationPluginContent),
			skills: plugin.skills.read(reader).map(toCustomizationPluginContent),
			commands: plugin.commands.read(reader).map(toCustomizationPluginContent),
			instructions: plugin.instructions.read(reader).map(toCustomizationPluginContent),
			hooks: plugin.hooks.read(reader).map(hook => ({ name: hook.originalId, uri: hook.uri, commandCount: hook.hooks.length })),
			mcpServers: plugin.mcpServerDefinitions.read(reader).map(server => ({ name: server.name, uri: server.uri })),
			automations: plugin.automations.read(reader).map(automation => toCustomizationPluginContent({ name: automation.blueprint.name, description: automation.blueprint.description, uri: automation.uri })),
		},
	};
}

class LocalMcpServerOperations extends Disposable implements ICustomizationMcpServerOperations {

	readonly enablementScopes: readonly CustomizationEnablementScope[];
	readonly servers: IObservable<ICustomizationInventory<ICustomizationMcpServer>>;
	readonly installTargets: IObservable<readonly ICustomizationMcpServerInstallTarget[]>;

	constructor(
		@IMcpService private readonly _mcpService: IMcpService,
		@IMcpWorkbenchService private readonly _mcpWorkbenchService: IMcpWorkbenchService,
		@IWorkbenchMcpManagementService private readonly _mcpManagementService: IWorkbenchMcpManagementService,
		@IMcpWorkspaceInstallTargetService private readonly _workspaceInstallTargetService: IMcpWorkspaceInstallTargetService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@ICustomizationMarketplaceInstallService private readonly _marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@IExtensionService extensionService: IExtensionService,
	) {
		super();
		const hasWorkspace = workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY;
		this.enablementScopes = hasWorkspace ? ['global', 'workspace'] : ['global'];

		const loaded = observableValue(this, false);
		_mcpWorkbenchService.whenInitialLocalMcpServersLoaded.then(() => loaded.set(true, undefined), () => loaded.set(true, undefined));
		const configuredChanged = observableSignalFromEvent(this, Event.any(_mcpWorkbenchService.onChange, _mcpWorkbenchService.onReset));
		const extensionsChanged = observableSignalFromEvent(this, extensionService.onDidChangeExtensions);
		this.servers = derived(this, reader => {
			configuredChanged.read(reader);
			extensionsChanged.read(reader);
			const model = _mcpService.enablementModel;
			const installations = _marketplaceInstallService.installations.read(reader);
			const configured = new Map(_mcpWorkbenchService.local.filter(server => server.local).map(server => [server.id, server]));
			const items: ICustomizationMcpServer[] = [];
			const seen = new Set<string>();
			for (const server of _mcpService.servers.read(reader)) {
				seen.add(server.definition.id);
				const definitions = server.readDefinitions().read(reader);
				const workbenchServer = configured.get(server.definition.id);
				let source: ILocalMcpServerSource;
				if (workbenchServer) {
					source = getConfiguredMcpServerSource(workbenchServer, definitions.collection?.presentation?.origin, installations);
				} else {
					const { scope, pluginId, extensionId } = getMcpCollectionProvenance(server.collection.id, definitions.collection);
					const definitionUri = getMcpServerDefinitionUri(definitions);
					source = {
						scope,
						...(definitionUri ? { definitionUri } : {}),
						...(pluginId ? { pluginId } : {}),
						...(extensionId ? { supplier: getMcpExtensionSupplier(extensionId, extensionService.extensions) } : {}),
					};
				}
				items.push(toLocalMcpServer(server.definition.id, server.definition.label, source, workbenchServer !== undefined, server.connectionState.read(reader), model, hasWorkspace, reader));
			}
			for (const server of configured.values()) {
				if (!seen.has(server.id)) {
					items.push(toLocalMcpServer(server.id, server.label, getConfiguredMcpServerSource(server, undefined, installations), true, undefined, model, hasWorkspace, reader));
				}
			}
			return { resolved: loaded.read(reader), items };
		});

		const workspaceChanged = observableSignalFromEvent(this, Event.any(workspaceContextService.onDidChangeWorkbenchState, workspaceContextService.onDidChangeWorkspaceFolders));
		this.installTargets = derived(this, reader => {
			workspaceChanged.read(reader);
			return this.getInstallTargets();
		});
	}

	async install(name: string, configuration: IMcpServerConfiguration, targetId: string, token: CancellationToken): Promise<void> {
		const target = this.resolveInstallTarget(targetId);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		await this._mcpManagementService.install({ name, config: configuration }, { target });
	}

	async uninstall(serverId: string): Promise<void> {
		const server = this._mcpWorkbenchService.local.find(candidate => candidate.id === serverId && candidate.local);
		if (!server) {
			throw new Error(localize('localHarness.mcp.notRemovable', "This MCP server isn't defined in an MCP configuration file, so it can't be removed here."));
		}
		// A server installed from a catalog is removed with its installation.
		const installation = this._marketplaceInstallService.installations.get().findByTarget({ kind: 'mcp', id: serverId });
		if (installation) {
			await this._marketplaceInstallService.uninstall(installation.resource);
			return;
		}
		await this._mcpWorkbenchService.uninstall(server);
	}

	async setEnabled(serverId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void> {
		const model = this._mcpService.enablementModel;
		if (scope === 'global') {
			if (enabled === null) {
				throw new Error(localize('localHarness.enablement.globalInheritance', "Global enablement must be enabled or disabled."));
			}
			if (!model.setGlobalEnabled) {
				throw new Error(localize('localHarness.mcp.globalEnablementUnavailable', "The global enablement of this MCP server can't be changed."));
			}
			model.setGlobalEnabled(serverId, enabled);
			return;
		}
		if (!this.enablementScopes.includes(scope)) {
			throw new Error(localize('localHarness.enablement.scopeUnavailable', "Enablement can't be changed for this scope here."));
		}
		if (enabled === null) {
			if (!model.clearWorkspaceEnabled) {
				throw new Error(localize('localHarness.mcp.workspaceEnablementUnavailable', "The workspace enablement of this MCP server can't be removed."));
			}
			model.clearWorkspaceEnabled(serverId);
			return;
		}
		model.setEnabled(serverId, enabled ? ContributionEnablementState.EnabledWorkspace : ContributionEnablementState.DisabledWorkspace);
	}

	async start(serverId: string): Promise<void> {
		await this.findServer(serverId).start({ promptType: 'all-untrusted' });
	}

	async stop(serverId: string): Promise<void> {
		await this.findServer(serverId).stop();
	}

	async restart(serverId: string): Promise<void> {
		const server = this.findServer(serverId);
		await server.stop();
		await server.start({ promptType: 'all-untrusted' });
	}

	async signIn(serverId: string): Promise<boolean> {
		// Local servers ask for authentication while starting.
		const state = await this.findServer(serverId).start({ promptType: 'all-untrusted' });
		return state.state === McpConnectionState.Kind.Running;
	}

	async showOutput(serverId: string): Promise<void> {
		await this.findServer(serverId).showOutput();
	}

	private findServer(serverId: string): IMcpServer {
		const server = this._mcpService.servers.get().find(candidate => candidate.definition.id === serverId);
		if (!server) {
			throw new Error(localize('localHarness.mcp.unknown', "The MCP server isn't available in this window."));
		}
		return server;
	}

	private getInstallTargets(): readonly ICustomizationMcpServerInstallTarget[] {
		const targets: ICustomizationMcpServerInstallTarget[] = [{ id: USER_MCP_TARGET_ID, label: localize('localHarness.mcpTarget.user', "Global"), scope: 'user' }];
		if (this._environmentService.remoteAuthority) {
			targets.push({ id: REMOTE_MCP_TARGET_ID, label: localize('localHarness.mcpTarget.remote', "Remote"), scope: 'user' });
		}
		for (const target of this._workspaceInstallTargetService.getTargets()) {
			targets.push(isWorkspaceFolder(target)
				? { id: `${WORKSPACE_FOLDER_MCP_TARGET_PREFIX}${target.uri.toString()}`, label: localize('localHarness.mcpTarget.folder', "Workspace ({0})", target.name), scope: 'workspace' }
				: { id: WORKSPACE_MCP_TARGET_ID, label: localize('localHarness.mcpTarget.workspace', "Workspace"), scope: 'workspace' });
		}
		return targets;
	}

	private resolveInstallTarget(targetId: string): ConfigurationTarget | IWorkspaceFolder {
		if (targetId === USER_MCP_TARGET_ID) {
			return ConfigurationTarget.USER_LOCAL;
		}
		if (targetId === REMOTE_MCP_TARGET_ID && this._environmentService.remoteAuthority) {
			return ConfigurationTarget.USER_REMOTE;
		}
		const target = this._workspaceInstallTargetService.getTargets().find(candidate => isWorkspaceFolder(candidate)
			? targetId === `${WORKSPACE_FOLDER_MCP_TARGET_PREFIX}${candidate.uri.toString()}`
			: targetId === WORKSPACE_MCP_TARGET_ID);
		if (target === undefined) {
			throw new Error(localize('localHarness.mcpTarget.unknown', "MCP servers can't be added to this destination."));
		}
		return target;
	}
}

function getConfiguredScope(scope: LocalMcpServerScope | undefined): AICustomizationScope {
	return scope === LocalMcpServerScope.Workspace ? 'workspace' : 'user';
}

/** Where a server applies, and where it comes from. */
type ILocalMcpServerSource = Pick<ICustomizationMcpServer, 'scope' | 'description' | 'icon' | 'definitionUri' | 'pluginId' | 'supplier'>;

/** Describes a server defined in an MCP configuration file, with the icon of its catalog installation or gallery entry. */
function getConfiguredMcpServerSource(server: IWorkbenchMcpServer, collectionOrigin: URI | undefined, installations: ICustomizationMarketplaceInstallationSnapshot): ILocalMcpServerSource {
	const definitionUri = server.local?.mcpResource ?? collectionOrigin;
	const icon = installations.findByTarget({ kind: 'mcp', id: server.id })?.resource.icon
		?? (server.icon ? { light: URI.parse(server.icon.light), dark: URI.parse(server.icon.dark) } : undefined);
	return {
		scope: getConfiguredScope(server.local?.scope),
		...(server.description ? { description: server.description } : {}),
		...(icon ? { icon } : {}),
		...(definitionUri ? { definitionUri } : {}),
	};
}

function toLocalMcpServer(id: string, label: string, source: ILocalMcpServerSource, removable: boolean, connectionState: McpConnectionState | undefined, model: IEnablementModel, hasWorkspace: boolean, reader: IReader): ICustomizationMcpServer {
	const state = model.readEnabled(id, reader);
	return {
		id,
		label,
		...source,
		removable,
		state: toMcpServerState(connectionState),
		...(connectionState?.state === McpConnectionState.Kind.Error ? { stateMessage: connectionState.message } : {}),
		enablement: {
			effective: isContributionEnabled(state),
			global: model.readProfileEnabled(id, reader),
			...(hasWorkspace ? { workspace: model.readWorkspaceEnabled?.(id, reader) ?? null } : {}),
		},
	};
}

function toMcpServerState(connectionState: McpConnectionState | undefined): CustomizationMcpServerState {
	switch (connectionState?.state) {
		case McpConnectionState.Kind.Starting: return CustomizationMcpServerState.Starting;
		case McpConnectionState.Kind.Running: return CustomizationMcpServerState.Running;
		case McpConnectionState.Kind.Error: return CustomizationMcpServerState.Error;
		default: return CustomizationMcpServerState.Stopped;
	}
}
