/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { structuralEquals } from '../../../../../../base/common/equals.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { derived, IObservable, observableFromEventOpts, observableSignalFromEvent, observableValue } from '../../../../../../base/common/observable.js';
import { isEqualOrParent } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentPluginInstallation, IAgentPluginMarketplace, IAgentPluginMarketplaceRefreshResult, IAgentPluginMarketplaceRemoveResult, IAgentPluginUninstallRequest } from '../../../../../../platform/agentHost/common/agent.js';
import { getCustomizationScopeEnablement } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { CustomizationEnablementKind, McpServerStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { CustomizationType, type ChildCustomization } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ICustomizationMarketplaceResource, ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery, ICustomizationMarketplaceSourceRecoveryAction } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IMcpServerConfiguration } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { readPluginHooksAndAutomations } from '../../../common/plugins/pluginContentsReader.js';
import { AICustomizationScope, AICustomizationScopes } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { CustomizationHarnessBase } from '../../../common/customizationHarness/customizationHarnessBase.js';
import { ICustomizationCatalogOperations, ICustomizationCatalogSearch } from '../../../common/customizationHarness/customizationCatalogOperations.js';
import { CustomizationEnablementScope, ICustomizationEnablement, ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { CustomizationInventoryLoader } from '../../../common/customizationHarness/customizationInventoryLoader.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginPage, ICustomizationMarketplaceRefreshResult, ICustomizationMarketplaceRemoveResult } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';
import { CustomizationMcpServerState, ICustomizationMcpServer, ICustomizationMcpServerInstallTarget, ICustomizationMcpServerOperations, ICustomizationMcpServerSupplier } from '../../../common/customizationHarness/customizationMcpServerOperations.js';
import { CustomizationPluginInstallSource, ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations, toCustomizationPluginContent } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { IRecordedCustomizationMarketplaceResource } from '../../../common/customizationMarketplaceInstallService.js';
import { IAgentHostClientCustomizationsService } from './agentHostClientCustomizationsService.js';
import { getMcpServerDisplayLabel, IAgentHostCustomizationService } from './agentHostCustomizationService.js';

/** The identity of the runtime-owned MCP configuration that new servers are added to. */
const RUNTIME_MCP_CONFIGURATION_TARGET_ID = 'runtime';

type IAgentHostMcpServer = ReturnType<IAgentHostCustomizationService['getMcpServers']>[number];

/**
 * Plugin, marketplace, and catalog management of one Agent Host connection,
 * bound to the backend session and chat of each chat session.
 */
export interface IAgentHostCustomizationManagement {
	/** Fires when installations, the host, or catalog metadata change. */
	readonly onDidChange: Event<void>;
	readonly onDidChangeMarketplaces: Event<void>;

	list(sessionResource: URI): Promise<readonly IAgentPluginMarketplace[]>;
	add(sessionResource: URI | undefined, source: string): Promise<IAgentPluginMarketplace>;
	remove(sessionResource: URI, name: string, force?: boolean): Promise<IAgentPluginMarketplaceRemoveResult>;
	refresh(sessionResource: URI, name?: string): Promise<readonly IAgentPluginMarketplaceRefreshResult[]>;
	queryMarketplace(sessionResource: URI, marketplace: IAgentPluginMarketplace, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplacePluginPage>;
	/** Turns automatic plugin updates from one marketplace on or off. */
	setAutoUpdate?(name: string, enabled: boolean): Promise<void>;

	listPluginInstallations(sessionResource: URI, token: CancellationToken): Promise<readonly IAgentPluginInstallation[]>;
	installFromSource(sessionResource: URI, source: string): Promise<void>;
	uninstallPluginInstallation(sessionResource: URI, installation: IAgentPluginUninstallRequest): Promise<void>;
	setPluginInstallationEnabled(sessionResource: URI, installation: IAgentPluginUninstallRequest, enabled: boolean | null, scope: 'global' | 'repository'): Promise<void>;

	/** Adds a server to the runtime-owned MCP configuration. */
	addGlobal(name: string, config: IMcpServerConfiguration): Promise<void>;

	getInstallations(sessionResource: URI, token: CancellationToken, options?: IAgentHostCustomizationInstallationsOptions): Promise<readonly IRecordedCustomizationMarketplaceResource[]>;
	getInstallUnavailableMessage(resource: ICustomizationMarketplaceResource): string | undefined;
	install(sessionResource: URI, resource: ICustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	repair(sessionResource: URI, installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	uninstall(sessionResource: URI, installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void>;
	/** Searches the host's own catalog. Resolves `undefined` when the session can't search it. */
	query(sessionResource: URI, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage | undefined>;
	getFeed(sessionResource: URI, feedId: string, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
	getRecoveryAction(): ICustomizationMarketplaceSourceRecoveryAction | undefined;
}

/** Which installations {@link IAgentHostCustomizationManagement.getInstallations} reads. Both default to `true`. */
export interface IAgentHostCustomizationInstallationsOptions {
	/** Plugin installations, which need plugin management. */
	readonly plugins?: boolean;
	/** Catalog installation records, which need catalog management. */
	readonly receipts?: boolean;
}

/** The customization management that an Agent Host advertises over the Agent Host Protocol. */
export interface IAgentHostCustomizationCapabilities {
	/** Plugin installation, inventory, removal, and enablement, and marketplace management. */
	readonly pluginManagement: boolean;
	/** Catalog search and installation, and adding servers to the runtime-owned MCP configuration. */
	readonly catalogManagement: boolean;
}

export interface IAgentHostCustomizationHarnessOptions {
	/**
	 * Plugin, marketplace, and catalog management on the owning connection.
	 * Absent when the harness offers none of them; MCP servers remain available.
	 */
	readonly management: IAgentHostCustomizationManagement | undefined;
	/** What the host currently advertises. A host can advertise more once it has connected. */
	readonly capabilities: IObservable<IAgentHostCustomizationCapabilities>;
	/** Label of the runtime-owned MCP configuration that new servers are added to. */
	readonly mcpConfigurationLabel: string;
}

/**
 * Customization operations of an Agent Host harness. Local and remote hosts
 * work the same way: everything is forwarded to the host that owns the chat
 * session, which implements it with its agent's SDK.
 */
export class AgentHostCustomizationHarness extends CustomizationHarnessBase {

	constructor(
		id: string,
		private readonly _options: IAgentHostCustomizationHarnessOptions,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super(id);
	}

	protected createOperations(sessionResource: URI): AgentHostCustomizationOperations {
		return this._instantiationService.createInstance(AgentHostCustomizationOperations, sessionResource, this._options);
	}
}

class AgentHostCustomizationOperations extends Disposable implements ICustomizationHarnessOperations {

	readonly marketplaces: IObservable<ICustomizationMarketplaceOperations | undefined>;
	readonly plugins: IObservable<ICustomizationPluginOperations | undefined>;
	readonly mcpServers: IObservable<ICustomizationMcpServerOperations>;
	readonly catalog: IObservable<ICustomizationCatalogOperations | undefined>;

	private _marketplaces: AgentHostMarketplaceOperations | undefined;
	private _plugins: AgentHostPluginOperations | undefined;
	private _mcpServers: AgentHostMcpServerOperations | undefined;
	private _catalog: AgentHostCatalogOperations | undefined;
	private _catalogInstallations: CustomizationInventoryLoader<IRecordedCustomizationMarketplaceResource> | undefined;

	constructor(
		readonly sessionResource: URI,
		options: IAgentHostCustomizationHarnessOptions,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const { management, capabilities } = options;
		// Each group is created once, when the host first advertises it, and kept for later reconnections.
		this.marketplaces = derived(this, reader => management && capabilities.read(reader).pluginManagement
			? this._marketplaces ??= this._register(new AgentHostMarketplaceOperations(sessionResource, management))
			: undefined);
		this.plugins = derived(this, reader => management && capabilities.read(reader).pluginManagement
			? this._plugins ??= this._register(instantiationService.createInstance(AgentHostPluginOperations, sessionResource, management))
			: undefined);
		this.mcpServers = derived(this, () => this._mcpServers ??= this._register(instantiationService.createInstance(AgentHostMcpServerOperations,
			sessionResource,
			management,
			options.mcpConfigurationLabel,
			capabilities,
			management ? this.getCatalogInstallations(management, capabilities).inventory : undefined,
		)));
		this.catalog = derived(this, reader => {
			const { pluginManagement, catalogManagement } = capabilities.read(reader);
			return management && (pluginManagement || catalogManagement)
				? this._catalog ??= this._register(new AgentHostCatalogOperations(sessionResource, management, this.getCatalogInstallations(management, capabilities), capabilities))
				: undefined;
		});
	}

	private getCatalogInstallations(management: IAgentHostCustomizationManagement, capabilities: IObservable<IAgentHostCustomizationCapabilities>): CustomizationInventoryLoader<IRecordedCustomizationMarketplaceResource> {
		this._catalogInstallations ??= this._register(new CustomizationInventoryLoader(
			token => {
				const { pluginManagement, catalogManagement } = capabilities.get();
				return management.getInstallations(this.sessionResource, token, { plugins: pluginManagement, receipts: catalogManagement });
			},
			Event.any(management.onDidChange, Event.fromObservableLight(capabilities)),
		));
		return this._catalogInstallations;
	}
}

class AgentHostMarketplaceOperations extends Disposable implements ICustomizationMarketplaceOperations {

	private readonly _loader: CustomizationInventoryLoader<ICustomizationMarketplace>;
	readonly marketplaces: IObservable<ICustomizationInventory<ICustomizationMarketplace>>;

	constructor(
		private readonly _sessionResource: URI,
		private readonly _management: IAgentHostCustomizationManagement,
	) {
		super();
		this._loader = this._register(new CustomizationInventoryLoader(
			async () => (await _management.list(_sessionResource)).map(toMarketplace),
			_management.onDidChangeMarketplaces,
		));
		this.marketplaces = this._loader.inventory;
	}

	async add(source: string): Promise<ICustomizationMarketplace> {
		const marketplace = await this._management.add(this._sessionResource, source);
		await this._loader.refresh();
		return toMarketplace(marketplace);
	}

	async remove(marketplaceId: string, options?: { readonly force?: boolean }): Promise<ICustomizationMarketplaceRemoveResult> {
		const result = await this._management.remove(this._sessionResource, marketplaceId, options?.force);
		await this._loader.refresh();
		return result;
	}

	async refresh(marketplaceId?: string): Promise<readonly ICustomizationMarketplaceRefreshResult[]> {
		try {
			const results = await this._management.refresh(this._sessionResource, marketplaceId);
			return results.map(result => ({
				marketplaceId: result.name,
				...(result.success ? {} : { error: result.error ?? localize('agentHost.marketplaceRefresh.failed', "The marketplace could not be refreshed.") }),
			}));
		} finally {
			// Also lists the marketplaces again after listing them failed, when refreshing fails too.
			await this._loader.refresh();
		}
	}

	async query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplacePluginPage> {
		const marketplace = this._loader.inventory.get().items.find(candidate => candidate.id === marketplaceId)
			?? (await this._management.list(this._sessionResource)).map(toMarketplace).find(candidate => candidate.id === marketplaceId);
		if (!marketplace) {
			throw new Error(localize('agentHost.marketplaceQuery.unknown', "The marketplace '{0}' is not configured.", marketplaceId));
		}
		return this._management.queryMarketplace(this._sessionResource, toAgentPluginMarketplace(marketplace), query, token);
	}

	async setAutoUpdate(marketplaceId: string, enabled: boolean): Promise<void> {
		if (!this._management.setAutoUpdate) {
			throw new Error(localize('agentHost.marketplaceAutoUpdate.unsupported', "The selected agent does not support marketplace auto-update."));
		}
		await this._management.setAutoUpdate(marketplaceId, enabled);
		await this._loader.refresh();
	}
}

function toMarketplace(marketplace: IAgentPluginMarketplace): ICustomizationMarketplace {
	return {
		id: marketplace.name,
		label: marketplace.name,
		source: marketplace.source,
		isDefault: marketplace.isDefault,
		managed: marketplace.managed,
		available: marketplace.available,
		...(marketplace.team !== undefined ? { teamProvided: marketplace.team } : {}),
		...(marketplace.autoUpdate !== undefined ? { autoUpdate: marketplace.autoUpdate } : {}),
		...(marketplace.autoUpdateManaged !== undefined ? { autoUpdateManaged: marketplace.autoUpdateManaged } : {}),
	};
}

function toAgentPluginMarketplace(marketplace: ICustomizationMarketplace): IAgentPluginMarketplace {
	return {
		name: marketplace.id,
		source: marketplace.source,
		isDefault: marketplace.isDefault,
		managed: marketplace.managed,
		available: marketplace.available,
		...(marketplace.teamProvided !== undefined ? { team: marketplace.teamProvided } : {}),
		...(marketplace.autoUpdate !== undefined ? { autoUpdate: marketplace.autoUpdate } : {}),
		...(marketplace.autoUpdateManaged !== undefined ? { autoUpdateManaged: marketplace.autoUpdateManaged } : {}),
	};
}

class AgentHostPluginOperations extends Disposable implements ICustomizationPluginOperations {

	readonly enablementScopes: readonly CustomizationEnablementScope[] = ['global', 'workspace'];
	private readonly _loader: CustomizationInventoryLoader<IAgentPluginInstallation>;
	/** The enablement changes that the host is still applying, by plugin ID. */
	private readonly _pendingEnablement = observableValue<ReadonlyMap<string, PendingPluginEnablement>>(this, new Map());
	/** How many enablement requests of each plugin haven't completed yet. */
	private readonly _pendingRequests = new Map<string, number>();
	readonly plugins: IObservable<ICustomizationInventory<ICustomizationPlugin>>;

	constructor(
		private readonly _sessionResource: URI,
		private readonly _management: IAgentHostCustomizationManagement,
		@IAgentHostCustomizationService agentHostCustomizationService: IAgentHostCustomizationService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._loader = this._register(new CustomizationInventoryLoader(
			token => _management.listPluginInstallations(_sessionResource, token),
			_management.onDidChange,
		));
		const contents = observeHostPluginContents(this, _sessionResource, agentHostCustomizationService);
		this.plugins = derived(this, reader => {
			const pluginContents = contents.read(reader);
			const pending = this._pendingEnablement.read(reader);
			const inventory = this._loader.inventory.read(reader);
			return toPluginInventory(
				pending.size ? { ...inventory, items: inventory.items.map(installation => withPendingEnablement(installation, pending.get(getPluginId(installation)))) } : inventory,
				installation => installation.resource && pluginContents.get(installation.resource),
			);
		});
	}

	async install(source: CustomizationPluginInstallSource, token: CancellationToken): Promise<string | undefined> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const spec = source.kind === 'marketplace' ? getPluginId({ name: source.plugin, marketplace: source.marketplaceId }) : source.source;
		await this._management.installFromSource(this._sessionResource, spec);
		await this._loader.refresh();
		// The host derives the ID of a plugin installed from a direct source itself.
		return source.kind === 'marketplace' ? spec : undefined;
	}

	async uninstall(pluginId: string): Promise<void> {
		const installation = this.findInstallation(pluginId);
		if (installation.managedDesiredEnabled !== undefined) {
			throw new Error(localize('agentHost.plugin.managed', "This plugin is managed by your organization."));
		}
		await this._management.uninstallPluginInstallation(this._sessionResource, installation);
		await this._loader.refresh();
	}

	async setEnabled(pluginId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void> {
		if (scope === 'session') {
			throw new Error(localize('agentHost.plugin.sessionEnablement', "Plugins can't be enabled or disabled for a single session."));
		}
		const installation = this.findInstallation(pluginId);
		if (installation.managedDesiredEnabled !== undefined) {
			throw new Error(localize('agentHost.plugin.managed', "This plugin is managed by your organization."));
		}
		// The host saves the change right away, but the chat only applies it once its plugins reload, which takes
		// a few seconds. Inventories listed in between report the chat's previous activation, so show the requested
		// enablement until the change is applied.
		const requested: PendingPluginEnablement = scope === 'workspace' ? { repositoryEnabled: enabled } : enabled === null ? {} : { enabled };
		// Keeps a change of the other level of the same plugin that the host is still applying.
		this._pendingEnablement.set(new Map([...this._pendingEnablement.get(), [pluginId, { ...this._pendingEnablement.get().get(pluginId), ...requested }]]), undefined);
		this._pendingRequests.set(pluginId, (this._pendingRequests.get(pluginId) ?? 0) + 1);
		try {
			await this._management.setPluginInstallationEnabled(this._sessionResource, installation, enabled, scope === 'workspace' ? 'repository' : 'global');
		} finally {
			// Also when the change failed, for example in another chat, the host may have applied it to this chat.
			await this._loader.refresh();
			// The host may complete the changes of a plugin in any order, so keep showing them until all have completed.
			const remainingRequests = this._pendingRequests.get(pluginId)! - 1;
			if (remainingRequests > 0) {
				this._pendingRequests.set(pluginId, remainingRequests);
			} else {
				this._pendingRequests.delete(pluginId);
				const remaining = new Map(this._pendingEnablement.get());
				remaining.delete(pluginId);
				this._pendingEnablement.set(remaining, undefined);
			}
		}
	}

	// TODO@aeschli Remove once the host publishes hook events and automations (microsoft/agent-host-protocol#753).
	async resolveContentDetails(pluginId: string, token: CancellationToken): Promise<Pick<ICustomizationPluginContents, 'hooks' | 'automations'> | undefined> {
		const resource = this._loader.inventory.get().items.find(installation => getPluginId(installation) === pluginId)?.resource;
		if (!resource) {
			return undefined;
		}
		try {
			return await readPluginHooksAndAutomations(resource, this._fileService, await this._pathService.userHome(), this._logService, token);
		} catch (error) {
			if (!isCancellationError(error)) {
				this._logService.trace(`[AgentHostCustomizationHarness] Could not read the hooks and automations of the plugin at '${resource.toString()}': ${getErrorMessage(error)}`);
			}
			return undefined;
		}
	}

	private findInstallation(pluginId: string): IAgentPluginInstallation {
		const matches = this._loader.inventory.get().items.filter(installation => getPluginId(installation) === pluginId);
		if (matches.length !== 1 || !matches[0].marketplace && !matches[0].directSourceId) {
			throw new Error(localize('agentHost.plugin.identityUnavailable', "The plugin installation identity is unavailable. Refresh the plugin inventory and try again."));
		}
		return matches[0];
	}
}

/** The runtime's plugin spec, which identifies an installation in enablement and removal requests. */
function getPluginId(installation: IAgentPluginUninstallRequest): string {
	return installation.directSourceId ?? (installation.marketplace ? `${installation.name}@${installation.marketplace}` : installation.name);
}

/** The enablement levels that were requested for a plugin and that the host is still applying. */
type PendingPluginEnablement = Pick<IAgentPluginInstallation, 'enabled' | 'repositoryEnabled'>;

/** `installation` as it is once the host has applied `pending` to the chat. */
function withPendingEnablement(installation: IAgentPluginInstallation, pending: PendingPluginEnablement | undefined): IAgentPluginInstallation {
	if (!pending) {
		return installation;
	}
	const requested: IAgentPluginInstallation = { ...installation, ...pending };
	// Before the chat's session is ready, the runtime reports no activation, and the plugin stays pending.
	return installation.effectiveEnabled === undefined
		? requested
		: { ...requested, effectiveEnabled: requested.repositoryEnabled ?? requested.enabled ?? false };
}

/** The GitHub repository the runtime verified an installed plugin's source comes from. */
export function getVerifiedRepositoryUri({ verifiedSource }: Pick<IAgentPluginInstallation, 'verifiedSource'>): URI | undefined {
	return verifiedSource ? URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${verifiedSource.repository}` }) : undefined;
}

export function toPluginInventory(inventory: ICustomizationInventory<IAgentPluginInstallation>, getContents?: (installation: IAgentPluginInstallation) => ICustomizationPluginContents | undefined): ICustomizationInventory<ICustomizationPlugin> {
	const counts = new Map<string, number>();
	for (const installation of inventory.items) {
		const id = getPluginId(installation);
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	return {
		...inventory,
		items: inventory.items.map(installation => {
			const id = getPluginId(installation);
			const managed = installation.managedDesiredEnabled !== undefined;
			const contents = getContents?.(installation);
			const repositoryUri = getVerifiedRepositoryUri(installation);
			// The runtime decides a plugin's activation for the chat once its session is ready.
			const lockedReason = managed
				? localize('agentHost.plugin.managed', "This plugin is managed by your organization.")
				: installation.effectiveEnabled === undefined
					? localize('agentHost.plugin.sessionNotReady', "Plugin enablement is unavailable until this chat's session is ready.")
					: undefined;
			const enablement: ICustomizationEnablement = {
				effective: installation.effectiveEnabled ?? installation.managedDesiredEnabled ?? installation.repositoryEnabled ?? installation.enabled ?? false,
				global: installation.enabled ?? false,
				...(installation.repositoryEnabled !== undefined ? { workspace: installation.repositoryEnabled } : {}),
				...(lockedReason ? { lockedReason } : {}),
				...(managed ? { organizationRequiredEnabled: installation.managedDesiredEnabled } : {}),
			};
			return {
				id,
				label: installation.name,
				...(installation.description ? { description: installation.description } : {}),
				...(installation.version ? { version: installation.version } : {}),
				scope: AICustomizationScopes.user,
				...(installation.marketplace ? { marketplaceId: installation.marketplace, marketplacePlugin: installation.name } : {}),
				...(repositoryUri ? { repositoryUri } : {}),
				...(installation.resource ? { contentUri: installation.resource } : {}),
				enablement,
				removable: !managed && counts.get(id) === 1 && (!!installation.marketplace || !!installation.directSourceId),
				...(installation.team !== undefined ? { teamProvided: installation.team } : {}),
				...(contents ? { contents } : {}),
			};
		}),
	};
}

/**
 * What the plugins that the host published for the session contain, by content folder in the client's URI space.
 * The host parses its installed plugins and publishes their customizations as the plugins' children.
 */
function observeHostPluginContents(owner: object, sessionResource: URI, agentHostCustomizationService: IAgentHostCustomizationService): IObservable<ResourceMap<ICustomizationPluginContents>> {
	// The host republishes all of the session's customizations, also when a plugin's children don't change.
	const hostPlugins = observableFromEventOpts({ owner, equalsFn: structuralEquals }, agentHostCustomizationService.onDidChangeCustomizations, () =>
		agentHostCustomizationService.getCustomizations(sessionResource).flatMap(customization =>
			customization.type === CustomizationType.Plugin && customization.clientId === undefined && customization.children
				? [{ uri: customization.uri, children: customization.children }]
				: []));
	return derived(owner, reader => {
		const contents = new ResourceMap<ICustomizationPluginContents>();
		for (const plugin of hostPlugins.read(reader)) {
			const uri = agentHostCustomizationService.getHostCustomizationUri(sessionResource, plugin.uri);
			if (uri) {
				contents.set(uri, toPluginContents(plugin.children, child => agentHostCustomizationService.getHostCustomizationUri(sessionResource, child)));
			}
		}
		return contents;
	});
}

function toPluginContents(children: readonly ChildCustomization[], toClientUri: (uri: string) => URI | undefined): ICustomizationPluginContents {
	const select = (type: ChildCustomization['type']) => children
		.filter(child => child.type === type)
		.map(child => toCustomizationPluginContent({
			name: child.name,
			description: child.type === CustomizationType.Hook || child.type === CustomizationType.McpServer ? undefined : child.description,
			uri: toClientUri(child.uri),
		}));
	return {
		agents: select(CustomizationType.Agent),
		skills: select(CustomizationType.Skill),
		commands: select(CustomizationType.Prompt),
		instructions: select(CustomizationType.Rule),
		// The host publishes hook files, without their events.
		hooks: select(CustomizationType.Hook),
		mcpServers: select(CustomizationType.McpServer),
		automations: [],
	};
}

class AgentHostMcpServerOperations extends Disposable implements ICustomizationMcpServerOperations {

	readonly enablementScopes: readonly CustomizationEnablementScope[] = ['global', 'workspace', 'session'];
	readonly installTargets: IObservable<readonly ICustomizationMcpServerInstallTarget[]>;
	readonly servers: IObservable<ICustomizationInventory<ICustomizationMcpServer>>;

	constructor(
		private readonly _sessionResource: URI,
		private readonly _management: IAgentHostCustomizationManagement | undefined,
		mcpConfigurationLabel: string,
		capabilities: IObservable<IAgentHostCustomizationCapabilities>,
		private readonly _catalogInstallations: IObservable<ICustomizationInventory<IRecordedCustomizationMarketplaceResource>> | undefined,
		@IAgentHostCustomizationService private readonly _agentHostCustomizationService: IAgentHostCustomizationService,
		@IAgentHostClientCustomizationsService private readonly _clientCustomizations: IAgentHostClientCustomizationsService,
	) {
		super();
		const runtimeConfiguration: readonly ICustomizationMcpServerInstallTarget[] = [{ id: RUNTIME_MCP_CONFIGURATION_TARGET_ID, label: mcpConfigurationLabel, scope: 'user' }];
		this.installTargets = derived(this, reader => _management && capabilities.read(reader).catalogManagement ? runtimeConfiguration : []);

		const ready = observableValue<{ readonly resolved: boolean; readonly error?: string }>(this, { resolved: false });
		const cts = new CancellationTokenSource();
		this._register(toDisposable(() => cts.dispose(true)));
		const unavailable = localize('agentHost.mcpServers.unavailable', "The session's MCP servers are unavailable.");
		// The session's snapshot can become available later, for example once an untitled session starts.
		let checking = false;
		let recheck = false;
		const checkReady = () => {
			if (ready.get().resolved || cts.token.isCancellationRequested) {
				return;
			}
			if (checking) {
				recheck = true;
				return;
			}
			checking = true;
			recheck = false;
			const settle = (state: { readonly resolved: boolean; readonly error?: string }) => {
				checking = false;
				if (cts.token.isCancellationRequested) {
					return;
				}
				ready.set(state, undefined);
				if (recheck) {
					checkReady();
				}
			};
			_agentHostCustomizationService.whenCustomizationsReady(_sessionResource, cts.token).then(
				available => settle(available ? { resolved: true } : { resolved: false, error: unavailable }),
				error => settle({ resolved: false, error: getErrorMessage(error) }),
			);
		};
		this._register(_agentHostCustomizationService.onDidChangeCustomizations(checkReady));
		checkReady();

		const changed = observableSignalFromEvent(this, _agentHostCustomizationService.onDidChangeCustomizations);
		this.servers = derived(this, reader => {
			changed.read(reader);
			const installations = this._catalogInstallations?.read(reader).items ?? [];
			// The servers' definitions are in client space, like these roots.
			const workingDirectories = _agentHostCustomizationService.getClientWorkingDirectoryUris(_sessionResource);
			return {
				...ready.read(reader),
				items: _agentHostCustomizationService.getMcpServers(_sessionResource).map(server => toMcpServer(server, {
					installation: findAgentHostMcpServerInstallation(server, installations),
					clientServer: server.isClientBundled ? _clientCustomizations.getMcpServer(server.name) : undefined,
					workingDirectories,
				})),
			};
		});
	}

	async install(name: string, configuration: IMcpServerConfiguration, targetId: string, token: CancellationToken): Promise<void> {
		if (!this._management || !this.installTargets.get().some(target => target.id === targetId)) {
			throw new Error(localize('agentHost.mcpInstall.unknownTarget', "The selected agent cannot add MCP servers to this destination."));
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		await this._management.addGlobal(name, configuration);
	}

	async uninstall(serverId: string): Promise<void> {
		const server = this.findServer(serverId);
		const installation = findAgentHostMcpServerInstallation(server, this._catalogInstallations?.get().items ?? []);
		if (!installation || !this._management) {
			throw new Error(localize('agentHost.mcpUninstall.unavailable', "The MCP server '{0}' can't be removed here. Remove it from its configuration instead.", getMcpServerDisplayLabel(server)));
		}
		await this._management.uninstall(this._sessionResource, installation, CancellationToken.None);
	}

	async setEnabled(serverId: string, scope: CustomizationEnablementScope, enabled: boolean | null): Promise<void> {
		const server = this.findServer(serverId);
		if (scope === 'global' && server.isClientBundled) {
			await this.setClientGlobalEnabled(server, enabled);
			return;
		}
		if (scope === 'workspace' && enabled !== null
			&& !this._agentHostCustomizationService.getWorkingDirectory(this._sessionResource)
			&& this._agentHostCustomizationService.getWorkingDirectories(this._sessionResource).length === 0) {
			throw new Error(localize('agentHost.mcpServer.noWorkspace', "This session has no workspace folder to enable or disable the MCP server for."));
		}
		this._agentHostCustomizationService.setCustomizationEnablement(this._sessionResource, server.id, server.enablement, toEnablementKind(scope), enabled);
	}

	async start(serverId: string): Promise<void> {
		await this.findServer(serverId).start();
	}

	async stop(serverId: string): Promise<void> {
		await this.findServer(serverId).stop();
	}

	async restart(serverId: string): Promise<void> {
		// Starting a running server restarts it.
		await this.findServer(serverId).start();
	}

	async signIn(serverId: string): Promise<boolean> {
		return this._agentHostCustomizationService.authenticateMcpServer(this._sessionResource, this.findServer(serverId).id);
	}

	async showOutput(serverId: string): Promise<void> {
		await this._agentHostCustomizationService.showMcpServerLog(this._sessionResource, this.findServer(serverId).id);
	}

	private findServer(serverId: string): IAgentHostMcpServer {
		const server = this._agentHostCustomizationService.getMcpServers(this._sessionResource).find(candidate => candidate.id === serverId);
		if (!server) {
			throw new Error(localize('agentHost.mcpServer.unknown', "The MCP server is no longer available in this session."));
		}
		return server;
	}

	/**
	 * The client publishes the global decision of a server it bundled for the host as the base of the host's
	 * decisions, so it is changed on the client, like the global decision of a plugin the client forwards. The host
	 * would store a decision of its own on top that the client's later decisions don't change.
	 */
	private async setClientGlobalEnabled(server: IAgentHostMcpServer, enabled: boolean | null): Promise<void> {
		if (enabled === null) {
			throw new Error(localize('agentHost.mcpServer.globalInheritance', "Global enablement must be enabled or disabled."));
		}
		const clientServer = this._clientCustomizations.getMcpServer(server.name);
		if (!clientServer) {
			throw new Error(localize('agentHost.mcpServer.clientUnavailable', "The MCP server '{0}' isn't available in this window, which decides whether it is enabled globally.", getMcpServerDisplayLabel(server)));
		}
		await clientServer.setEnabled(enabled);
	}
}

/**
 * Returns the catalog installation that owns an Agent Host MCP server. Only a server from the user's
 * runtime configuration can be owned by one, and only by a single installed receipt for exactly that
 * server: the host names a receipt's server by configuration key, which other sources can share.
 */
export function findAgentHostMcpServerInstallation(server: IAgentHostMcpServer, installations: readonly IRecordedCustomizationMarketplaceResource[]): IRecordedCustomizationMarketplaceResource | undefined {
	if (server.isClientBundled || server.isPluginProvided || server.connectorName || server.hostConfiguration || (server.source && server.source !== 'user')) {
		return undefined;
	}
	const matches = installations.filter(installation => {
		const target = installation.state.target;
		return !!installation.installationId && installation.state.kind === 'installed' && target.kind === 'mcp'
			&& target.id === server.id && (target.name === undefined || target.name === server.name);
	});
	return matches.length === 1 ? matches[0] : undefined;
}

function toEnablementKind(scope: CustomizationEnablementScope): CustomizationEnablementKind {
	switch (scope) {
		case 'global': return CustomizationEnablementKind.Global;
		case 'workspace': return CustomizationEnablementKind.Workspace;
		case 'session': return CustomizationEnablementKind.Session;
	}
}

/** What the harness knows about a server the host reports, beyond the report. */
export interface IAgentHostMcpServerContext {
	/** The catalog installation that owns the server, which names it, gives its icon, and can remove it. */
	readonly installation?: IRecordedCustomizationMarketplaceResource;
	/** For a server the client bundled for the host, where the client's own server comes from. */
	readonly clientServer?: Pick<ICustomizationMcpServer, 'scope' | 'definitionUri' | 'supplier'>;
	/** The session's working directories. A server defined in one of them applies to the workspace. */
	readonly workingDirectories?: readonly URI[];
}

export function toMcpServer(server: IAgentHostMcpServer, context: IAgentHostMcpServerContext = {}): ICustomizationMcpServer {
	const decision = (kind: CustomizationEnablementKind) => server.enablement?.find(candidate => candidate.kind === kind)?.enabled ?? null;
	const { installation, clientServer } = context;
	const catalogLabel = server.displayName === undefined ? installation?.resource.displayName : undefined;
	const icon = installation?.resource.icon;
	// A server the client bundled is presented by where the client's own server comes from: the bundle is internal.
	const definitionUri = clientServer ? clientServer.definitionUri : server.sourceUri;
	const supplier = clientServer ? clientServer.supplier : getAgentHostMcpServerSupplier(server);
	return {
		id: server.id,
		label: catalogLabel ?? getMcpServerDisplayLabel(server),
		...(icon ? { icon } : {}),
		scope: clientServer?.scope ?? getAgentHostMcpServerScope(server, context.workingDirectories ?? []),
		...(definitionUri ? { definitionUri } : {}),
		...(server.pluginId && !server.isClientBundled ? { pluginId: server.pluginId } : {}),
		...(supplier ? { supplier } : {}),
		removable: installation !== undefined,
		state: toMcpServerState(server.status),
		...(server.state.kind === McpServerStatus.Error ? { stateMessage: server.state.error.message } : {}),
		enablement: {
			effective: server.enabled,
			global: getCustomizationScopeEnablement(server).global,
			workspace: decision(CustomizationEnablementKind.Workspace),
			session: decision(CustomizationEnablementKind.Session),
			...(server.disabledReason?.source === 'plugin'
				? { inactiveReason: localize('agentHost.mcpServer.pluginDisabled', "The plugin '{0}' that provides this server is disabled.", server.disabledReason.plugin.name) }
				: {}),
		},
	};
}

/**
 * Returns where a server the host reports applies. Servers of plugins, of the account, and of a host-managed catalog
 * belong to the user, like servers of the host's own configuration; only the provider's own servers are built in.
 */
function getAgentHostMcpServerScope(server: IAgentHostMcpServer, workingDirectories: readonly URI[]): AICustomizationScope {
	switch (server.source) {
		case 'workspace':
			return 'workspace';
		case 'builtin':
			return 'application';
		case undefined: {
			// A server with no reported source still has a known location.
			const sourceUri = server.sourceUri;
			return !server.hostConfiguration && sourceUri && workingDirectories.some(directory => isEqualOrParent(sourceUri, directory)) ? 'workspace' : 'user';
		}
		default:
			return 'user';
	}
}

function getAgentHostMcpServerSupplier(server: IAgentHostMcpServer): ICustomizationMcpServerSupplier | undefined {
	if (server.connectorName) {
		return { kind: 'connector', id: server.connectorName, ...(server.displayName ? { label: server.displayName } : {}) };
	}
	return server.source === 'account' || server.source === 'managed' ? { kind: 'account', id: server.source } : undefined;
}

function toMcpServerState(status: McpServerStatus): CustomizationMcpServerState {
	switch (status) {
		case McpServerStatus.Starting: return CustomizationMcpServerState.Starting;
		case McpServerStatus.Ready: return CustomizationMcpServerState.Running;
		case McpServerStatus.AuthRequired: return CustomizationMcpServerState.AuthenticationRequired;
		case McpServerStatus.Error: return CustomizationMcpServerState.Error;
		case McpServerStatus.Stopped: return CustomizationMcpServerState.Stopped;
		default: return CustomizationMcpServerState.Stopped;
	}
}

class AgentHostCatalogOperations extends Disposable implements ICustomizationCatalogOperations {

	readonly installations: IObservable<ICustomizationInventory<IRecordedCustomizationMarketplaceResource>>;
	readonly search: IObservable<ICustomizationCatalogSearch | undefined>;

	constructor(
		private readonly _sessionResource: URI,
		private readonly _management: IAgentHostCustomizationManagement,
		private readonly _loader: CustomizationInventoryLoader<IRecordedCustomizationMarketplaceResource>,
		private readonly _capabilities: IObservable<IAgentHostCustomizationCapabilities>,
	) {
		super();
		this.installations = _loader.inventory;
		const search: ICustomizationCatalogSearch = {
			query: async (query, token) => {
				const page = await _management.query(_sessionResource, query, token);
				if (!page) {
					throw new Error(localize('agentHost.catalogSearch.unavailable', "The selected agent can't search its catalog in this session."));
				}
				return page;
			},
			getFeed: (feedId, token) => _management.getFeed(_sessionResource, feedId, token),
			getRecoveryAction: () => _management.getRecoveryAction(),
		};
		this.search = derived(this, reader => _capabilities.read(reader).catalogManagement ? search : undefined);
	}

	getInstallUnavailableMessage(resource: ICustomizationMarketplaceResource): string | undefined {
		if (!this.supports(getRequiredCapabilities(resource))) {
			return localize('agentHost.catalogInstall.unsupported', "The selected agent doesn't support installing this customization.");
		}
		return this._management.getInstallUnavailableMessage(resource);
	}

	async install(resource: ICustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		const unavailable = this.getInstallUnavailableMessage(resource);
		if (unavailable) {
			throw new Error(unavailable);
		}
		await this._management.install(this._sessionResource, resource, token);
		await this._loader.refresh();
	}

	async repair(installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		if (!this.supports({ catalogManagement: true })) {
			throw new Error(localize('agentHost.catalogRepair.unsupported', "The selected agent can't repair this installation."));
		}
		await this._management.repair(this._sessionResource, installation, token);
		await this._loader.refresh();
	}

	async uninstall(installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		if (!this.supports(installation.state.target.kind === 'plugin' ? { pluginManagement: true } : { catalogManagement: true })) {
			throw new Error(localize('agentHost.catalogUninstall.unsupported', "The selected agent can't remove this installation."));
		}
		await this._management.uninstall(this._sessionResource, installation, token);
		await this._loader.refresh();
	}

	private supports(required: Partial<IAgentHostCustomizationCapabilities>): boolean {
		const capabilities = this._capabilities.get();
		return (!required.pluginManagement || capabilities.pluginManagement) && (!required.catalogManagement || capabilities.catalogManagement);
	}
}

/**
 * The capabilities that installing a catalog resource needs. Marketplace plugins are installed through
 * plugin management; everything else is prepared and applied through catalog management, and a
 * catalog plugin is then activated through plugin management.
 */
function getRequiredCapabilities({ installation }: ICustomizationMarketplaceResource): Partial<IAgentHostCustomizationCapabilities> {
	if (installation?.kind === 'providerPlugin' || installation?.kind === 'configuredPlugin') {
		return { pluginManagement: true };
	}
	return { catalogManagement: true, ...(installation?.kind === 'providerCatalog' && installation.resourceKind === 'plugin' ? { pluginManagement: true } : {}) };
}
