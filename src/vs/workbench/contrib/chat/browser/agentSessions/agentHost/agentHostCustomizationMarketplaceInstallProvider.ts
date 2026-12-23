/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentCustomizationInstallation, IAgentCustomizationInstallationAnswers, IAgentCustomizationInstallationApplyResult, IAgentCustomizationInstallationPreparation, IAgentCustomizationInstallationRequest, IAgentCustomizationInstallationReview, IAgentPluginInstallation, IAgentPluginMarketplace, IAgentPluginMarketplaceItem, IAgentPluginUninstallRequest } from '../../../../../../platform/agentHost/common/agent.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isAuthRequiredError, readAuthRequiredResources } from '../../../../../../platform/agentHost/common/agentHostCredentials.js';
import { IAgentHostService, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { CustomizationMarketplaceMediaType, CustomizationMarketplaceRecoveryGroup, ICustomizationMarketplaceResource, ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery, ICustomizationMarketplaceSourceRecoveryAction } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceSources } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IMcpGalleryManifestService } from '../../../../../../platform/mcp/common/mcpGalleryManifest.js';
import { IMcpGalleryService, McpGalleryResolveStatus } from '../../../../../../platform/mcp/common/mcpManagement.js';
import type { IMcpServerConfiguration } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IRecordedCustomizationMarketplaceResource } from '../../../common/customizationMarketplaceInstallService.js';
import { ICustomizationMarketplaceInfo, ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateProvider, ICustomizationPluginUpdateResult } from '../../../common/customizationHarnessService.js';
import { ICustomizationMarketplacePluginEntry, ICustomizationMarketplacePluginPage } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';
import { customizationSearchMatchesAny } from '../../../common/aiCustomizationSearch.js';
import { IAgentHostCustomizationService } from './agentHostCustomizationService.js';
import { AgentHostOperationSignIn } from './agentHostOperationSignIn.js';
import { ICustomizationInstallationConfigurationService } from './customizationInstallationConfigurationService.js';
import { getVerifiedRepositoryUri, IAgentHostCustomizationInstallationsOptions, IAgentHostCustomizationManagement } from './agentHostCustomizationHarness.js';
import { getGitHubMcpRegistryIcon } from '../../../common/githubMcpRegistryIcons.js';
import { getCopilotCliPluginSourceId } from '../../../common/plugins/copilotCliPluginInstallation.js';

const maxCachedReceiptSessions = 50;
const maxCatalogAssociations = 1000;
const githubLoginPattern = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** The shape of an MCP registry server name: a reverse-DNS namespace and a name, such as `io.github.owner/server`. */
const mcpRegistryServerNamePattern = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\/[A-Za-z0-9._-]+$/;
/** How long to wait before asking the registry again about a server it could not answer for. */
const registryNameRetryDelay = 5 * 60 * 1000;
/**
 * Shows a command and its arguments on one line. A part that is empty or contains whitespace or a
 * quote is quoted, so where one argument ends and the next begins can always be told.
 */
function formatCommandLine(parts: readonly string[]): string {
	return parts.map(part => /^[^\s"]+$/.test(part) ? part : JSON.stringify(part)).join(' ');
}

type AppliedPluginIdentity = Extract<IAgentCustomizationInstallationApplyResult, { readonly kind: 'plugin' }>;
type MarketplaceConnection = Pick<IAgentHostService, 'authenticate' | 'installPlugin' | 'uninstallPlugin' | 'setPluginEnabled' | 'listPluginInstallations' | 'listPluginMarketplaces' | 'addPluginMarketplace' | 'browsePluginMarketplace' | 'removePluginMarketplace' | 'refreshPluginMarketplaces' | 'searchCustomizationMarketplace' | 'listCustomizationInstallations' | 'prepareCustomizationInstallation' | 'applyCustomizationInstallation' | 'recoverCustomizationInstallations' | 'addMcpServerConfiguration'> & Partial<Pick<IAgentHostService, 'checkPluginUpdates' | 'updatePlugins' | 'setPluginMarketplaceAutoUpdate'>>;

export interface IAgentHostCustomizationMarketplaceTarget {
	readonly connection: IAgentConnection;
	/** The address the connection was made to, which selects how credentials are handed to it. */
	readonly address: string;
	readonly connectionAuthority: string;
	readonly onDidChange: Event<void>;
}

export class AgentHostCustomizationMarketplaceInstallProvider extends Disposable implements IAgentHostCustomizationManagement, ICustomizationPluginUpdateProvider {
	private readonly agentHostService: MarketplaceConnection;
	private readonly _onDidChange = this._register(new Emitter<void>());
	private readonly _onDidChangeMarketplaces = this._register(new Emitter<void>());
	private readonly receiptInstallations = new ResourceMap<readonly IRecordedCustomizationMarketplaceResource[]>();
	private readonly unavailableCatalogItems = new Map<string, string>();
	private readonly catalogAssociations = new Map<string, ICustomizationMarketplaceResource>();
	private readonly catalogAuthenticationRequired = new Set<string>();
	/**
	 * What the current MCP registry calls configured servers whose configuration key is a registry
	 * server name. An entry without a name records that the registry has none, or when to ask it
	 * again. Replaced when the registry changes, so answers from the previous one are not used.
	 */
	private registryNames = new Map<string, { readonly displayName?: string; readonly retryAt?: number }>();
	readonly onDidChange: Event<void>;
	readonly onDidChangeMarketplaces: Event<void>;

	constructor(
		private readonly providerId: string,
		private readonly resolveAuthentication: () => Promise<boolean>,
		private readonly target: IAgentHostCustomizationMarketplaceTarget | undefined,
		@IAgentHostService agentHostService: IAgentHostService,
		@IAgentHostConnectionsService private readonly agentHostConnectionsService: IAgentHostConnectionsService,
		@IAgentHostCustomizationService private readonly agentHostCustomizationService: IAgentHostCustomizationService,
		@IDialogService private readonly dialogService: IDialogService,
		@ILogService private readonly logService: ILogService,
		@ICustomizationInstallationConfigurationService private readonly configurationService: ICustomizationInstallationConfigurationService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IMcpGalleryService private readonly mcpGalleryService: IMcpGalleryService,
		@IMcpGalleryManifestService mcpGalleryManifestService: IMcpGalleryManifestService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.agentHostService = target ? target.connection : agentHostService;
		// Fires only when the registry's address or version changes.
		this._register(mcpGalleryManifestService.onDidChangeMcpGalleryManifest(() => {
			this.registryNames = new Map();
			this._onDidChange.fire();
		}));
		const hostChanged = target?.onDidChange ?? Event.any(agentHostService.onAgentHostStart, Event.map(agentHostService.onAgentHostExit, () => undefined));
		this.onDidChange = Event.any(
			this._onDidChange.event,
			// Runtime MCP status changes can arrive one at a time in a burst.
			Event.debounce(this.agentHostCustomizationService.onDidChangeCustomizations, () => undefined, 100, false, false, undefined, this._store),
			hostChanged,
		);
		this.onDidChangeMarketplaces = Event.any(
			this._onDidChangeMarketplaces.event,
			...(target ? [] : [hostChanged]),
		);
	}

	private fireMarketplacesChanged(): void {
		this._onDidChangeMarketplaces.fire();
		this._onDidChange.fire();
	}

	getInstallUnavailableMessage(resource: ICustomizationMarketplaceResource): string | undefined {
		const installation = resource.installation;
		if (this.target && !this.agentHostService.prepareCustomizationInstallation && installation?.kind !== 'providerPlugin' && installation?.kind !== 'configuredPlugin') {
			return localize('agentHost.customizationInstall.remoteUnsupported', "The selected remote agent does not support installing this customization.");
		}
		if (installation?.kind === 'providerCatalog') {
			if (installation.resourceKind === 'plugin' && !this.agentHostService.setPluginEnabled) {
				return localize('agentHost.customizationInstall.activationUnavailable', "Runtime plugin enablement is unavailable.");
			}
			return this.unavailableCatalogItems.get(installation.selectionId);
		}

		if (installation?.kind === 'plugin') {
			return localize('agentHost.customizationInstall.directPluginUnavailable', "Catalog plugins at pinned revisions are not yet supported.");
		}
		if (installation?.kind === 'providerPlugin' && !installation.marketplaceSource) {
			return localize('agentHost.customizationInstall.pluginSourceUnavailable', "The plugin marketplace source is unavailable.");
		}
		if (installation?.kind === 'configuredPlugin' && (!installation.name || !installation.marketplace || !installation.marketplaceId || !installation.marketplaceSource)) {
			return localize('agentHost.customizationInstall.pluginIdentityUnavailable', "The plugin installation identity is unavailable.");
		}
		if (installation?.kind === 'mcpGallery' && !installation.cardUrl) {
			return localize('agentHost.customizationInstall.mcpGalleryIdentityUnavailable', "This MCP Gallery entry does not provide the server card URL required for Copilot installation.");
		}
		if ((installation?.kind === 'skill' || installation?.kind === 'mcp') && !resource.externalUrl && !resource.url) {
			return localize('agentHost.customizationInstall.catalogIdentityUnavailable', "This customization does not provide the catalog identity required for installation.");
		}
		return undefined;
	}

	async installFromSource(sessionResource: URI, source: string): Promise<void> {
		if (!this.agentHostService.installPlugin) {
			throw new Error(localize('agentHost.pluginInstall.unavailable', "The selected agent does not support installing plugins from source."));
		}
		await this.agentHostService.installPlugin(this.providerId, { source }, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		this._onDidChange.fire();
	}

	async addGlobal(name: string, config: IMcpServerConfiguration): Promise<void> {
		if (!this.agentHostService.addMcpServerConfiguration) {
			throw new Error(localize('agentHost.mcpConfiguration.addUnavailable', "The selected agent does not support global MCP configuration."));
		}
		await this.agentHostService.addMcpServerConfiguration(this.providerId, name, config);
	}

	async list(sessionResource: URI): Promise<readonly IAgentPluginMarketplace[]> {
		if (!this.agentHostService.listPluginMarketplaces) {
			throw new Error(localize('agentHost.marketplaceManagement.listUnavailable', "The selected agent does not support marketplace management."));
		}
		const marketplaces = await this.agentHostService.listPluginMarketplaces(this.providerId, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		return this.agentHostService.setPluginMarketplaceAutoUpdate
			? marketplaces
			: marketplaces.map(({ autoUpdate, autoUpdateManaged, ...marketplace }) => marketplace);
	}

	async add(sessionResource: URI | undefined, source: string) {
		if (!this.agentHostService.addPluginMarketplace) {
			throw new Error(localize('agentHost.marketplaceManagement.addUnavailable', "The selected agent does not support adding marketplaces."));
		}
		const session = sessionResource ? this.getBackendSession(sessionResource) : undefined;
		const chat = sessionResource ? this.agentHostCustomizationService.getBackendChatResource?.(sessionResource) : undefined;
		let result: IAgentPluginMarketplace;
		try {
			result = await this.agentHostService.addPluginMarketplace(this.providerId, session, source, chat);
		} catch (error) {
			await this.signInForMarketplace(error, source);
			result = await this.agentHostService.addPluginMarketplace(this.providerId, session, source, chat);
		}
		this.fireMarketplacesChanged();
		return result;
	}

	/**
	 * Offers to sign in again when the host refused a marketplace for the credentials it names, such as a GitHub
	 * sign-in that an organization's single sign-on has not authorized, and hands the new credentials to the host.
	 * Throws the host's error unless the user signed in.
	 */
	private async signInForMarketplace(error: unknown, source: string): Promise<void> {
		const resources = isAuthRequiredError(error) ? readAuthRequiredResources(error.data) : [];
		if (resources.length === 0) {
			throw error;
		}
		const { confirmed } = await this.dialogService.confirm({
			type: 'info',
			message: localize('agentHost.marketplaceManagement.signInRequired', "Sign in again to add the marketplace '{0}'?", source),
			detail: getErrorMessage(error),
			primaryButton: localize({ key: 'agentHost.marketplaceManagement.signIn', comment: ['&& denotes a mnemonic'] }, "&&Sign In"),
		});
		if (!confirmed) {
			throw error;
		}
		try {
			await this.instantiationService.createInstance(AgentHostOperationSignIn, this.target?.address)
				.signIn(this.agentHostService, resources, () => !this._store.isDisposed);
		} catch (signInError) {
			// Closing the sign-in dialog leaves the host's refusal as the outcome.
			throw isCancellationError(signInError) ? error : signInError;
		}
	}

	async queryMarketplace(sessionResource: URI, marketplace: ICustomizationMarketplaceInfo, options: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplacePluginPage> {
		this.throwIfCancelled(token);
		if (options.mediaType && options.mediaType !== CustomizationMarketplaceMediaType.CopilotPlugin) {
			return { items: [], total: 0 };
		}
		if (!this.agentHostService.browsePluginMarketplace) {
			throw new Error(localize('agentHost.marketplaceManagement.browseUnavailable', "The selected agent does not support browsing marketplaces."));
		}
		const plugins = await this.agentHostService.browsePluginMarketplace(this.providerId, this.getBackendSession(sessionResource), marketplace.name, this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		this.throwIfCancelled(token);
		const query = options.query?.trim() ?? '';
		const matching = query
			? plugins.filter(plugin => customizationSearchMatchesAny(query, [plugin.name, plugin.description]))
			: plugins;
		const offset = Number(options.cursor ?? 0);
		const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
		const pageSize = options.pageSize ?? matching.length;
		const end = Math.min(start + pageSize, matching.length);
		return {
			items: matching.slice(start, end).map(plugin => ({
				identifier: JSON.stringify([marketplace.source, marketplace.name, plugin.name]),
				displayName: plugin.name,
				description: plugin.description ?? '',
				mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
				tags: [],
				capabilities: [],
				representativeQueries: [],
				installation: {
					kind: 'providerPlugin' as const,
					name: plugin.name,
					marketplace: marketplace.name,
					marketplaceSource: marketplace.source,
					providerManaged: true,
				},
				...toOrganizationPluginInfo(plugin),
			})),
			total: matching.length,
			nextCursor: end < matching.length ? String(end) : undefined,
		};
	}

	async remove(sessionResource: URI, name: string, force?: boolean) {
		if (!this.agentHostService.removePluginMarketplace) {
			throw new Error(localize('agentHost.marketplaceManagement.removeUnavailable', "The selected agent does not support removing marketplaces."));
		}
		const result = await this.agentHostService.removePluginMarketplace(this.providerId, this.getBackendSession(sessionResource), name, force, this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		if (result.removed) {
			this.fireMarketplacesChanged();
		}
		return result;
	}

	async refresh(sessionResource: URI, name?: string) {
		if (!this.agentHostService.refreshPluginMarketplaces) {
			throw new Error(localize('agentHost.marketplaceManagement.refreshUnavailable', "The selected agent does not support refreshing marketplaces."));
		}
		const result = await this.agentHostService.refreshPluginMarketplaces(this.providerId, this.getBackendSession(sessionResource), name, this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		this.fireMarketplacesChanged();
		return result;
	}

	async setAutoUpdate(name: string, enabled: boolean): Promise<void> {
		if (!this.agentHostService.setPluginMarketplaceAutoUpdate) {
			throw new Error(localize('agentHost.marketplaceManagement.autoUpdateUnavailable', "The selected agent does not support marketplace auto-update."));
		}
		await this.agentHostService.setPluginMarketplaceAutoUpdate(this.providerId, name, enabled);
		this.fireMarketplacesChanged();
	}

	get onDidChangeUpdates(): Event<void> {
		return this.onDidChange;
	}

	async checkForUpdates(sessionResource: URI): Promise<readonly ICustomizationPluginUpdateCheck[]> {
		if (!this.agentHostService.checkPluginUpdates) {
			throw new Error(localize('agentHost.pluginUpdates.checkUnavailable', "The selected agent does not support checking for plugin updates."));
		}
		return this.agentHostService.checkPluginUpdates(this.providerId, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
	}

	async refreshAndCheckForUpdates(sessionResource: URI, marketplace?: string): Promise<readonly ICustomizationPluginUpdateCheck[]> {
		const refreshed = await this.refresh(sessionResource, marketplace);
		const failures = new Map(refreshed.filter(result => !result.success).map(result => [result.name, result.error ?? localize('agentHost.pluginUpdates.refreshFailed', "The marketplace could not be refreshed.")]));
		if (marketplace && !refreshed.some(result => result.name === marketplace)) {
			failures.set(marketplace, localize('agentHost.pluginUpdates.refreshMissing', "The marketplace refresh result is unavailable."));
		}
		const checks = await this.checkForUpdates(sessionResource);
		return checks.map(check => {
			const error = failures.get(check.marketplace);
			return error !== undefined ? { ...check, updateAvailable: false, error } : check;
		});
	}

	async update(plugins?: readonly string[], sessionResource?: URI): Promise<readonly ICustomizationPluginUpdateResult[]> {
		if (!this.agentHostService.updatePlugins) {
			throw new Error(localize('agentHost.pluginUpdates.updateUnavailable', "The selected agent does not support updating plugins."));
		}
		const results = await this.agentHostService.updatePlugins(
			this.providerId,
			plugins,
			sessionResource ? this.getBackendSession(sessionResource) : undefined,
			sessionResource ? this.agentHostCustomizationService.getBackendChatResource?.(sessionResource) : undefined,
		);
		this._onDidChange.fire();
		return results;
	}

	getRecoveryAction(): ICustomizationMarketplaceSourceRecoveryAction | undefined {
		if (this.catalogAuthenticationRequired.size === 0) {
			return undefined;
		}
		return {
			label: localize('agentHost.customizationSearch.signIn', "Sign In"),
			kind: 'signIn',
			groupId: CustomizationMarketplaceRecoveryGroup.GitHubDefaultAccount,
			run: async token => {
				if (!await this.resolveAuthentication()) {
					throw new CancellationError();
				}
				this.throwIfCancelled(token);
				this.catalogAuthenticationRequired.clear();
			},
		};
	}

	async query(sessionResource: URI, options: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage | undefined> {
		return this.queryCatalog(sessionResource, options, token);
	}

	async getFeed(sessionResource: URI, feedId: string, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage> {
		const page = await this.queryCatalog(sessionResource, {}, token, feedId);
		if (!page) {
			throw new Error(localize('agentHost.customizationFeed.unavailable', "The selected agent cannot retrieve curated customizations."));
		}
		return page;
	}

	private async queryCatalog(sessionResource: URI, options: ICustomizationMarketplaceSourceQuery, token: CancellationToken, feedId?: string): Promise<ICustomizationMarketplaceSourcePage | undefined> {
		this.throwIfCancelled(token);
		const query = options.query?.trim() ?? '';
		if (!this.agentHostService.searchCustomizationMarketplace) {
			return undefined;
		}
		let backendSession: URI;
		try {
			backendSession = this.getBackendSession(sessionResource);
		} catch {
			return undefined;
		}
		const search = () => this.agentHostService.searchCustomizationMarketplace!(this.providerId, backendSession, {
			query,
			mediaType: options.mediaType,
			limit: options.pageSize ?? 30,
			cursor: options.cursor,
			...(feedId !== undefined ? { feedId } : {}),
		});
		const result = await search();
		this.throwIfCancelled(token);
		const authenticationKey = feedId ?? '';
		if (result.kind === 'unavailable') {
			if (result.reason === 'authentication') {
				this.catalogAuthenticationRequired.add(authenticationKey);
			} else {
				this.catalogAuthenticationRequired.delete(authenticationKey);
			}
			switch (result.reason) {
				case 'authentication':
					throw new Error(localize('agentHost.customizationSearch.authenticationRequired', "Sign in to Copilot to search the GitHub Feed."));
				case 'session':
					throw new Error(localize('agentHost.customizationSearch.sessionUnavailable', "The selected Copilot session is unavailable for GitHub Feed search."));
				case 'unsupported':
					throw new Error(localize('agentHost.customizationSearch.unsupported', "The active Copilot runtime does not support GitHub Feed search."));
			}
		}
		this.catalogAuthenticationRequired.delete(authenticationKey);
		return {
			items: result.items.map(item => {
				if (item.unavailableMessage) {
					this.unavailableCatalogItems.set(item.selectionId, item.unavailableMessage);
					while (this.unavailableCatalogItems.size > maxCatalogAssociations) {
						this.unavailableCatalogItems.delete(this.unavailableCatalogItems.keys().next().value!);
					}
				} else {
					this.unavailableCatalogItems.delete(item.selectionId);
				}
				const publisher = getGitHubPublisher(item.publisher);
				const registryIcon = item.kind === 'mcp' ? getGitHubMcpRegistryIcon(item.itemUrl) : undefined;
				const providerPlugin = !item.unavailableMessage && item.kind === 'plugin' && item.pluginName && item.marketplace && item.marketplaceSource
					? { kind: 'providerPlugin' as const, name: item.pluginName, marketplace: item.marketplace, marketplaceSource: item.marketplaceSource }
					: undefined;
				return {
					identifier: item.identifier ?? (providerPlugin ? JSON.stringify([providerPlugin.marketplaceSource, providerPlugin.marketplace, providerPlugin.name]) : item.itemUrl ?? item.selectionId),
					displayName: item.displayName,
					description: item.description ?? '',
					mediaType: getCatalogMediaType(item.kind),
					tags: item.categories ?? [],
					...(item.compatibilityTags?.length ? { compatibilityTags: item.compatibilityTags } : {}),
					capabilities: [],
					representativeQueries: [],
					connectorIds: item.connectorIds,
					...(item.installCount !== undefined ? { installCount: item.installCount } : {}),
					version: item.version,
					repository: item.repository ? URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${item.repository}` }) : undefined,
					publisher: item.publisher,
					publisherUrl: publisher?.profile,
					icon: item.iconUrl ? URI.parse(item.iconUrl) : publisher?.avatar ?? registryIcon,
					installation: providerPlugin ?? {
						kind: 'providerCatalog' as const,
						resourceKind: item.kind,
						selectionId: item.selectionId,
						...(item.catalogIdentity ? { catalogIdentity: item.catalogIdentity } : {}),
						itemUrl: item.itemUrl,
						installable: item.installable,
						...(item.repository ? { repository: item.repository } : {}),
						...(item.path ? { path: item.path } : {}),
					},
				};
			}),
			nextCursor: result.nextCursor,
		};
	}

	async getInstallations(sessionResource: URI, token: CancellationToken, options?: IAgentHostCustomizationInstallationsOptions): Promise<readonly IRecordedCustomizationMarketplaceResource[]> {
		this.throwIfCancelled(token);
		const pluginInstallations = options?.plugins === false ? [] : await this.getPluginInstallations(sessionResource, token);
		if (options?.receipts === false || !this.agentHostService.listCustomizationInstallations) {
			return pluginInstallations;
		}
		let backendSession: URI;
		try {
			backendSession = this.getBackendSession(sessionResource);
		} catch (error) {
			this.throwIfCancelled(token);
			this.logService.error('[AgentHostCustomizationMarketplace] Unable to resolve the session for SDK installation receipts', error);
			return pluginInstallations;
		}
		let installations: readonly IAgentCustomizationInstallation[];
		try {
			installations = await this.agentHostService.listCustomizationInstallations(this.providerId, backendSession);
		} catch (error) {
			this.throwIfCancelled(token);
			this.logService.error('[AgentHostCustomizationMarketplace] Unable to load session-bound SDK installation receipts', error);
			const receiptInstallations = this.receiptInstallations.get(backendSession) ?? [];
			return [...receiptInstallations, ...pluginInstallations];
		}
		this.throwIfCancelled(token);
		void this.resolveRegistryNames(installations);
		const receiptInstallations = installations.map(installation => this.toRecordedInstallation(sessionResource, installation));
		this.receiptInstallations.set(backendSession, receiptInstallations);
		while (this.receiptInstallations.size > maxCachedReceiptSessions) {
			this.receiptInstallations.delete(this.receiptInstallations.keys().next().value!);
		}
		return [
			...receiptInstallations,
			...pluginInstallations,
		];
	}

	async install(sessionResource: URI, resource: ICustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		this.throwIfCancelled(token);
		if (this.target) {
			const unavailable = this.getInstallUnavailableMessage(resource);
			if (unavailable) {
				throw new Error(unavailable);
			}
		}
		const installation = resource.installation;
		if (installation?.kind === 'providerCatalog') {
			if (!await this.resolveAuthentication()) {
				throw new CancellationError();
			}
			this.throwIfCancelled(token);
			const prepared = await this.prepare(sessionResource, {
				mediaType: resource.mediaType,
				identifier: resource.identifier,
				displayName: resource.displayName,
				description: resource.description,
				version: resource.version,
				itemUrl: installation.itemUrl,
				selectionId: installation.selectionId,
				...(installation.catalogIdentity ? { catalogIdentity: installation.catalogIdentity } : {}),
				installation: { kind: installation.resourceKind },
			}, token, installation.resourceKind === 'mcp');
			await this.confirmAndApplyCatalogResource(sessionResource, prepared, resource, token);
			return;
		}
		if (installation?.kind === 'configuredPlugin') {
			if (!installation.name || !installation.marketplace || !installation.marketplaceId || !installation.marketplaceSource) {
				throw new Error(localize('agentHost.customizationInstall.pluginIdentityUnavailable', "The plugin installation identity is unavailable."));
			}
			if (!this.agentHostService.installPlugin) {
				throw new Error(localize('agentHost.customizationInstall.pluginUnavailable', "The selected agent does not support plugin installation."));
			}
			await this.agentHostService.installPlugin(this.providerId, { source: `${installation.name}@${installation.marketplace}` }, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
			this.throwIfCancelled(token);
			this._onDidChange.fire();
			return;
		}
		if (installation?.kind === 'providerPlugin') {
			if (!this.agentHostService.installPlugin) {
				throw new Error(localize('agentHost.customizationInstall.pluginUnavailable', "The selected agent does not support plugin installation."));
			}
			await this.agentHostService.installPlugin(this.providerId, { source: `${installation.name}@${installation.marketplace}` }, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
			this.throwIfCancelled(token);
			this._onDidChange.fire();
			return;
		}
		if (installation?.kind === 'plugin') {
			throw new Error(this.getInstallUnavailableMessage(resource)!);
		}
		if (installation?.kind === 'mcpGallery') {
			if (!installation.cardUrl) {
				throw new Error(this.getInstallUnavailableMessage(resource)!);
			}
			if (!await this.resolveAuthentication()) {
				throw new CancellationError();
			}
			this.throwIfCancelled(token);
			const prepared = await this.prepare(sessionResource, {
				mediaType: resource.mediaType,
				identifier: resource.identifier,
				displayName: resource.displayName,
				description: resource.description,
				version: resource.version,
				itemUrl: installation.cardUrl,
				installation: {
					kind: 'mcp',
					source: { kind: 'url', mediaType: CustomizationMarketplaceMediaType.McpServer, url: installation.cardUrl },
				},
			}, token, true);
			await this.confirmAndApplyCatalogResource(sessionResource, prepared, resource, token);
			return;
		}
		if (installation?.kind !== 'skill' && installation?.kind !== 'mcp') {
			throw new Error(localize('agentHost.customizationInstall.unsupported', "The selected agent does not support installing this customization."));
		}
		if (!await this.resolveAuthentication()) {
			throw new CancellationError();
		}
		this.throwIfCancelled(token);
		const prepared = await this.prepare(sessionResource, {
			mediaType: resource.mediaType,
			identifier: resource.identifier,
			displayName: resource.displayName,
			description: resource.description,
			version: resource.version,
			itemUrl: resource.externalUrl ?? resource.url?.toString(true),
			installation: { kind: installation.kind },
		}, token, installation.kind === 'mcp');
		await this.confirmAndApply(sessionResource, prepared, token);
	}

	async repair(sessionResource: URI, installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		this.throwIfCancelled(token);
		if (!installation.installationId || !this.agentHostService.recoverCustomizationInstallations) {
			throw new Error(localize('agentHost.customizationInstall.repairUnavailable', "The selected agent cannot repair this installation."));
		}
		const recovered = await this.agentHostService.recoverCustomizationInstallations(this.providerId, this.getBackendSession(sessionResource));
		this.throwIfCancelled(token);
		const current = recovered.find(candidate => candidate.installationId === installation.installationId);
		if (!current || current.state !== 'installed') {
			throw new Error(current?.errorMessage ?? localize('agentHost.customizationInstall.repairIncomplete', "Could not repair this customization installation."));
		}
		this._onDidChange.fire();
	}

	async uninstall(sessionResource: URI, installation: IRecordedCustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		this.throwIfCancelled(token);
		if (installation.state.kind === 'installed' && installation.state.uninstallUnavailableMessage) {
			throw new Error(installation.state.uninstallUnavailableMessage);
		}
		if (installation.state.target.kind === 'plugin') {
			const plugins = await this.listPluginInstallations(sessionResource, token);
			const matches = plugins.filter(candidate => getPluginInstallationId(candidate) === installation.installationId);
			const identity = matches.length === 1 ? matches[0] : undefined;
			if (!identity || !identity.marketplace && !identity.directSourceId || !this.agentHostService.uninstallPlugin) {
				this._onDidChange.fire();
				throw new Error(localize('agentHost.customizationInstall.pluginRemovalUnavailable', "The plugin installation identity is unavailable."));
			}
			await this.uninstallPluginInstallation(sessionResource, identity);
			this.throwIfCancelled(token);
			return;
		}
		if (!installation.installationId) {
			throw new Error(localize('agentHost.customizationInstall.removalUnavailable', "The installation identity is unavailable."));
		}
		const prepared = await this.prepare(sessionResource, { installationId: installation.installationId }, token);
		await this.confirmAndApply(sessionResource, prepared, token);
	}

	/**
	 * Prepares a review or configuration request on the local Agent Host.
	 * MCP installs require workspace trust before anything reaches the host.
	 */
	private async prepare(sessionResource: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }, token: CancellationToken, requiresWorkspaceTrust = false): Promise<IAgentCustomizationInstallationPreparation> {
		if (!this.agentHostService.prepareCustomizationInstallation) {
			throw new Error(localize('agentHost.customizationInstall.prepareUnavailable', "The selected agent does not support installation review."));
		}
		const backendSession = this.getBackendSession(sessionResource);
		if (requiresWorkspaceTrust) {
			await this.requireWorkspaceTrust(token);
		}
		const preparation = await this.agentHostService.prepareCustomizationInstallation(this.providerId, backendSession, request);
		this.throwIfCancelled(token);
		return preparation;
	}

	private async requireWorkspaceTrust(token: CancellationToken): Promise<void> {
		if (this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			return;
		}
		const trusted = await this.workspaceTrustRequestService.requestWorkspaceTrust({
			message: localize('agentHost.customizationInstall.trustRequired', "Installing MCP servers requires a trusted workspace."),
			buttons: [
				{ label: localize('agentHost.customizationInstall.trustAndContinue', "Trust Workspace and Continue"), type: 'ContinueWithTrust' },
				{ label: localize('agentHost.customizationInstall.trustCancel', "Cancel"), type: 'Cancel' },
			],
		});
		this.throwIfCancelled(token);
		if (!trusted) {
			throw new CancellationError();
		}
	}

	/**
	 * Confirms and applies a prepared installation. An MCP server installation is
	 * confirmed in the form that shows what will be configured and collects the
	 * values and secrets it needs, if any; those are sent once with the apply.
	 * Everything else is confirmed in a dialog. Apply is never resent after a failure.
	 */
	private async confirmAndApply(
		sessionResource: URI,
		preparation: IAgentCustomizationInstallationPreparation,
		token: CancellationToken,
		beforeChange?: (result: IAgentCustomizationInstallationApplyResult | undefined) => Promise<void> | void,
	): Promise<void> {
		const review = preparation.kind === 'review' ? preparation.review : undefined;
		const activatePlugin = review?.action === 'install' && review.kind === 'plugin';
		let answers: IAgentCustomizationInstallationAnswers | undefined;
		if (preparation.kind === 'configuration') {
			answers = await this.configurationService.collect(preparation, token);
			this.throwIfCancelled(token);
			if (!answers) {
				throw new CancellationError();
			}
		} else if (preparation.review.kind === 'mcp' && preparation.review.action === 'install') {
			// Nothing to fill in: the same form shows what will be configured, and a review is applied without answers.
			const { review, hostGeneration, ownershipToken } = preparation;
			const confirmed = await this.configurationService.collect({
				kind: 'configuration',
				operationId: review.operationId,
				hostGeneration,
				ownershipToken,
				displayName: review.displayName,
				serverName: review.serverName,
				target: review.target,
				choices: [{
					choiceId: review.operationId,
					transport: review.command !== undefined ? 'stdio' : 'http',
					...(review.command !== undefined
						? { command: formatCommandLine([review.command, ...(review.args ?? [])]), ...(review.env ? { env: review.env } : {}) }
						: { endpointSummary: review.endpoint }),
					configurationFields: review.configurationFields,
					values: [],
					secrets: [],
				}],
			}, token);
			this.throwIfCancelled(token);
			if (!confirmed) {
				throw new CancellationError();
			}
		} else {
			await this.confirm(preparation.review.action, activatePlugin, preparation.review.displayName, this.getReviewDetail(preparation.review), token);
		}
		if (!this.agentHostService.applyCustomizationInstallation) {
			throw new Error(localize('agentHost.customizationInstall.applyUnavailable', "The selected agent cannot apply this installation."));
		}
		let result: IAgentCustomizationInstallationApplyResult | undefined;
		try {
			result = await this.agentHostService.applyCustomizationInstallation(this.providerId, {
				hostGeneration: preparation.hostGeneration,
				ownershipToken: preparation.ownershipToken,
				operationId: preparation.kind === 'review' ? preparation.review.operationId : preparation.operationId,
				...(answers ? { answers } : {}),
			});
		} catch (error) {
			// Never resend: refresh the inventory so the host can report the outcome.
			this._onDidChange.fire();
			throw error;
		}
		await beforeChange?.(result);
		if (activatePlugin) {
			try {
				if (result?.kind !== 'plugin') {
					throw new Error(localize('agentHost.customizationInstall.activationIdentityMissing', "The runtime did not return the installed plugin identity."));
				}
				await this.activateInstalledPlugin(sessionResource, result, token);
			} catch (error) {
				this._onDidChange.fire();
				this.throwIfCancelled(token);
				throw new Error(localize('agentHost.customizationInstall.activationFailed', "Plugin '{0}' was installed, but activation failed: {1}. Enable it from Plugins to retry.", review!.displayName, getErrorMessage(error)));
			}
		}
		this._onDidChange.fire();
		this.throwIfCancelled(token);
	}

	/** Throws a {@link CancellationError} unless the user confirms. */
	private async confirm(action: 'install' | 'uninstall', activatePlugin: boolean, displayName: string, detail: string, token: CancellationToken): Promise<void> {
		const confirmation = await this.dialogService.confirm({
			type: 'question',
			message: activatePlugin
				? localize('agentHost.customizationInstall.confirmInstallAndEnable', "Install and enable '{0}'?", displayName)
				: action === 'install'
					? localize('agentHost.customizationInstall.confirmInstall', "Install '{0}'?", displayName)
					: localize('agentHost.customizationInstall.confirmUninstall', "Uninstall '{0}'?", displayName),
			detail,
			primaryButton: activatePlugin
				? localize('agentHost.customizationInstall.installAndEnableButton', "Install and Enable")
				: action === 'install'
					? localize('agentHost.customizationInstall.installButton', "Install")
					: localize('agentHost.customizationInstall.uninstallButton', "Uninstall"),
			custom: { icon: Codicon.shield },
		});
		this.throwIfCancelled(token);
		if (!confirmation.confirmed) {
			throw new CancellationError();
		}
	}

	private async activateInstalledPlugin(sessionResource: URI, identity: AppliedPluginIdentity, token: CancellationToken): Promise<void> {
		this.throwIfCancelled(token);
		const directSourceId = await getAppliedPluginSourceId(identity);
		const matches = (await this.listPluginInstallations(sessionResource, token)).filter(plugin => !plugin.marketplace && plugin.directSourceId === directSourceId);
		if (matches.length !== 1) {
			throw new Error(localize('agentHost.customizationInstall.activationIdentityUnavailable', "The runtime did not report a unique installation for the verified plugin source."));
		}
		if (!this.agentHostService.setPluginEnabled) {
			throw new Error(localize('agentHost.customizationInstall.activationUnavailable', "Runtime plugin enablement is unavailable."));
		}
		this.throwIfCancelled(token);
		await this.agentHostService.setPluginEnabled(this.providerId, directSourceId, true, 'global', this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
	}

	private async confirmAndApplyCatalogResource(sessionResource: URI, prepared: IAgentCustomizationInstallationPreparation, resource: ICustomizationMarketplaceResource, token: CancellationToken): Promise<void> {
		await this.confirmAndApply(sessionResource, prepared, token, async result => {
			const installation = resource.installation;
			if (installation?.kind !== 'providerCatalog' && installation?.kind !== 'mcpGallery') {
				return;
			}
			if (result?.kind === 'receipt') {
				this.rememberCatalogAssociation(result.installationId, resource);
				return;
			}
			if (result?.kind === 'plugin') {
				this.rememberCatalogAssociation(getPluginInstallationId({ name: result.name, marketplace: '', directSourceId: await getAppliedPluginSourceId(result) }), resource);
			}
		});
	}

	/** Describes what a dialog asks the user to confirm. */
	private getReviewDetail(review: IAgentCustomizationInstallationReview): string {
		if (review.kind === 'skill') {
			const modifiedDetail = review.filesModified
				? localize('agentHost.customizationInstall.skillFilesModified', "\n\nThe installed files have been modified. Removal will be blocked if they change after this review.")
				: '';
			return review.action === 'install'
				? localize('agentHost.customizationInstall.skillInstallDetail', "Skills can supply instructions and scripts that an agent may run. Only install resources from sources you trust.\n\nSource: {0}\nDestination: {1}\nFiles: {2}\nSize: {3} bytes", review.source, review.target, review.fileCount, review.totalBytes)
				: localize('agentHost.customizationInstall.skillUninstallDetail', "Remove {0} owned files ({1} bytes) from {2}.{3}", review.fileCount, review.totalBytes, review.target, modifiedDetail);
		}
		if (review.kind === 'plugin') {
			const status = localize('agentHost.customizationInstall.pluginActivated', "The plugin will be enabled for your profile after installation, and running chats will reload its contributions.");
			const mcpServers = review.mcpServerCount
				? localize('agentHost.customizationInstall.pluginMcpServers', "\nDeclared MCP servers: {0}", review.mcpServerCount)
				: '';
			return localize('agentHost.customizationInstall.pluginInstallDetail', "Plugins can supply agents, skills, hooks, and MCP servers. Only install resources from sources you trust.\n\nSource: {0}\nDestination: {1}\nFiles: {2}\nSize: {3} bytes\n\n{4}{5}", review.source, review.target, review.fileCount, review.totalBytes, status, mcpServers);
		}
		// An MCP server installation is reviewed in the install form instead.
		return localize('agentHost.customizationInstall.mcpUninstallDetail', "Server: {0}\nRestores previous configuration: {1}\nShared authentication is preserved: {2}", review.serverName, review.restoresPreviousConfiguration ? localize('agentHost.customizationInstall.yes', "Yes") : localize('agentHost.customizationInstall.no', "No"), review.preservesSharedAuthentication ? localize('agentHost.customizationInstall.yes', "Yes") : localize('agentHost.customizationInstall.no', "No"));
	}

	private toRecordedInstallation(sessionResource: URI, installation: IAgentCustomizationInstallation): IRecordedCustomizationMarketplaceResource {
		const catalogResource = this.catalogAssociations.get(installation.installationId);
		const resource = catalogResource ?? this.toMarketplaceResource(installation);
		const state = installation.state === 'error'
			? { kind: 'error' as const, message: installation.errorMessage ?? localize('agentHost.customizationInstall.inventoryError', "Could not verify this installation."), target: this.getTarget(sessionResource, installation) }
			: { kind: installation.state, target: this.getTarget(sessionResource, installation) };
		return catalogResource || installation.catalogue
			? { installationId: installation.installationId, resource, state }
			: { installationId: installation.installationId, resource, state, uncatalogued: true };
	}

	private toMarketplaceResource(installation: IAgentCustomizationInstallation): ICustomizationMarketplaceResource {
		const catalogue = installation.catalogue;
		const publisher = getGitHubPublisher(catalogue?.publisher);
		const registryIcon = installation.kind === 'mcp' ? getGitHubMcpRegistryIcon(catalogue?.itemUrl, catalogue?.resourceId) : undefined;
		return {
			sourceId: this.getSourceId(catalogue?.source),
			identifier: catalogue?.resourceId ?? catalogue?.itemUrl ?? (installation.kind === 'mcp' ? installation.serverName : installation.installationId),
			displayName: catalogue?.displayName ?? (installation.kind === 'skill' ? installation.name : this.registryNames.get(installation.serverName)?.displayName ?? installation.serverName),
			description: catalogue?.description ?? '',
			mediaType: installation.mediaType,
			tags: [],
			capabilities: [],
			representativeQueries: [],
			version: catalogue?.version,
			externalUrl: catalogue?.itemUrl,
			url: catalogue?.itemUrl ? URI.parse(catalogue.itemUrl) : undefined,
			publisher: catalogue?.publisher,
			publisherUrl: publisher?.profile,
			icon: publisher?.avatar ?? registryIcon,
		};
	}

	/**
	 * Asks the MCP registry what it calls configured servers that have no catalog metadata, such
	 * as Gallery servers installed before this window opened. Inventory does not wait for the
	 * answer: a name that is found refreshes it.
	 */
	private async resolveRegistryNames(installations: readonly IAgentCustomizationInstallation[]): Promise<void> {
		const registryNames = this.registryNames;
		const now = Date.now();
		const names = [...new Set(installations.flatMap(installation => {
			// Only a key shaped like a registry server name is sent to the registry.
			if (installation.kind !== 'mcp' || installation.catalogue || !mcpRegistryServerNamePattern.test(installation.serverName)) {
				return [];
			}
			const known = registryNames.get(installation.serverName);
			return known && (known.retryAt === undefined || known.retryAt > now) ? [] : [installation.serverName];
		}))];
		if (!names.length) {
			return;
		}
		const retry = { retryAt: now + registryNameRetryDelay };
		for (const name of names) {
			// Claimed, so inventory read in the meantime does not ask again.
			registryNames.set(name, retry);
		}
		let found = false;
		try {
			const resolved = await this.mcpGalleryService.resolveMcpServersFromGallery(names.map(name => ({ name })));
			for (const name of names) {
				const result = resolved.get(name);
				if (result?.status === McpGalleryResolveStatus.Found) {
					registryNames.set(name, { displayName: result.server.displayName });
					found = true;
				} else if (result?.status === McpGalleryResolveStatus.NotFound) {
					registryNames.set(name, {});
				}
			}
		} catch (error) {
			this.logService.trace('[AgentHostCustomizationMarketplace] Unable to look up MCP registry names', error);
		}
		// An answer from a registry that was replaced in the meantime says nothing about the current one.
		if (found && registryNames === this.registryNames && !this._store.isDisposed) {
			this._onDidChange.fire();
		}
	}

	private rememberCatalogAssociation(installationId: string, resource: ICustomizationMarketplaceResource): void {
		this.catalogAssociations.set(installationId, resource);
		while (this.catalogAssociations.size > maxCatalogAssociations) {
			this.catalogAssociations.delete(this.catalogAssociations.keys().next().value!);
		}
	}

	private getTarget(sessionResource: URI, installation: IAgentCustomizationInstallation) {
		if (installation.kind === 'mcp') {
			const server = this.agentHostCustomizationService.getMcpServers(sessionResource).find(candidate => candidate.name === installation.serverName);
			return { kind: 'mcp' as const, id: server?.id, name: installation.serverName };
		}
		return { kind: 'skill' as const, uri: installation.targetUri, name: installation.name };
	}

	/** Lists the runtime's persisted plugin installations, as seen from the session's chat. */
	async listPluginInstallations(sessionResource: URI, token: CancellationToken): Promise<readonly IAgentPluginInstallation[]> {
		const backendSession = this.getBackendSession(sessionResource);
		if (!this.agentHostService.listPluginInstallations) {
			return [];
		}
		const installations = await this.agentHostService.listPluginInstallations(this.providerId, backendSession, this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		this.throwIfCancelled(token);
		return installations;
	}

	/** Uninstalls a plugin installation reported by {@link listPluginInstallations}. */
	async uninstallPluginInstallation(sessionResource: URI, installation: IAgentPluginUninstallRequest): Promise<void> {
		if (!this.agentHostService.uninstallPlugin) {
			throw new Error(localize('agentHost.pluginUninstall.unavailable', "The selected agent does not support uninstalling plugins."));
		}
		await this.agentHostService.uninstallPlugin(this.providerId, {
			name: installation.name,
			marketplace: installation.marketplace,
			directSourceId: installation.directSourceId,
		}, this.getBackendSession(sessionResource), this.agentHostCustomizationService.getBackendChatResource?.(sessionResource));
		this.catalogAssociations.delete(getPluginInstallationId(installation));
		this._onDidChange.fire();
	}

	/**
	 * Sets a plugin installation's runtime enablement. `null` removes the
	 * repository override, which requires an initialized chat.
	 */
	async setPluginInstallationEnabled(sessionResource: URI, installation: IAgentPluginUninstallRequest, enabled: boolean | null, scope: 'global' | 'repository'): Promise<void> {
		if (!this.agentHostService.setPluginEnabled) {
			throw new Error(localize('agentHost.customizationInstall.activationUnavailable', "Runtime plugin enablement is unavailable."));
		}
		if (scope === 'global' && enabled === null) {
			throw new Error(localize('agentHost.pluginEnablement.globalInheritance', "Global plugin enablement must be enabled or disabled."));
		}
		const chat = this.agentHostCustomizationService.getBackendChatResource?.(sessionResource);
		if (scope === 'repository' && !chat) {
			throw new Error(localize('agentHost.pluginEnablement.repositoryUnavailable', "Repository plugin enablement requires an initialized chat."));
		}
		await this.agentHostService.setPluginEnabled(this.providerId, installation.directSourceId ?? `${installation.name}@${installation.marketplace}`, enabled, scope, this.getBackendSession(sessionResource), chat);
		this._onDidChange.fire();
	}

	private async getPluginInstallations(sessionResource: URI, token: CancellationToken): Promise<readonly IRecordedCustomizationMarketplaceResource[]> {
		const installations = await this.listPluginInstallations(sessionResource, token);
		const matchCounts = new Map<string, number>();
		for (const installation of installations) {
			const key = getPluginInstallationId(installation);
			matchCounts.set(key, (matchCounts.get(key) ?? 0) + 1);
		}
		const result: IRecordedCustomizationMarketplaceResource[] = [];
		for (const installation of installations) {
			const installationId = getPluginInstallationId(installation);
			const resource = this.catalogAssociations.get(installationId);
			const uninstallUnavailableMessage = (!installation.marketplace && !installation.directSourceId || matchCounts.get(installationId) !== 1)
				? localize('agentHost.customizationInstall.pluginRemovalIdentityUnavailable', "Uninstall is unavailable because the runtime has not reported a unique plugin installation identity. Refresh the plugin inventory and try again.")
				: undefined;
			result.push({
				installationId,
				resource: resource ?? toPluginMarketplaceResource(installation, this.logService),
				state: {
					kind: 'installed',
					target: { kind: 'plugin', name: installation.name, ...(installation.resource ? { uri: installation.resource } : {}) },
					...(uninstallUnavailableMessage ? { uninstallUnavailableMessage } : {}),
				},
			});
		}
		return result;
	}

	private getSourceId(source: string | undefined): string {
		if (!source) {
			return CustomizationMarketplaceSources.AgentFinderPublicFeed.id;
		}
		if (source === 'agentfinder.github.com') {
			return CustomizationMarketplaceSources.AgentFinderPublicFeed.id;
		}
		try {
			const sourceUri = URI.parse(source);
			return (sourceUri.authority || sourceUri.path) === 'agentfinder.github.com'
				? CustomizationMarketplaceSources.AgentFinderPublicFeed.id
				: source;
		} catch {
			return source;
		}
	}

	private throwIfCancelled(token: CancellationToken): void {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	private getBackendSession(sessionResource: URI): URI {
		const identity = this.agentHostConnectionsService.resolveSessionResourceIdentity(sessionResource);
		if (!identity) {
			if (this.target) {
				throw new Error(localize('agentHost.customizationInstall.remoteSessionUnavailable', "The selected remote Agent Host session is unavailable."));
			}
			return sessionResource;
		}
		if (identity.connectionAuthority !== (this.target?.connectionAuthority ?? AMBIENT_AGENT_HOST_AUTHORITY)) {
			throw new Error(this.target
				? localize('agentHost.customizationInstall.wrongConnection', "The selected Agent Host session belongs to another connection.")
				: localize('agentHost.customizationInstall.sessionUnavailable', "The selected local Agent Host session is unavailable."));
		}
		return identity.backendSession;
	}

}

function getAppliedPluginSourceId(identity: AppliedPluginIdentity): Promise<string> {
	return getCopilotCliPluginSourceId({ kind: 'github', repository: identity.repository, sha: identity.ref, path: identity.path });
}

/**
 * What the organization's managed settings say about a marketplace plugin: a `defaultEnabled` assignment is a
 * recommendation, and a required enabled state controls whether it can be installed. Other assignments are ignored.
 */
function toOrganizationPluginInfo(plugin: IAgentPluginMarketplaceItem): Pick<ICustomizationMarketplacePluginEntry, 'recommendation' | 'organizationRequiredEnabled'> {
	return {
		...(plugin.assignment?.state === 'defaultEnabled' ? { recommendation: { source: 'organization', ...(plugin.assignment.reason ? { reason: plugin.assignment.reason } : {}) } } : {}),
		...(plugin.managedDesiredEnabled !== undefined ? { organizationRequiredEnabled: plugin.managedDesiredEnabled } : {}),
	};
}

function toPluginMarketplaceResource(installation: IAgentPluginInstallation, logService: ILogService): ICustomizationMarketplaceResource {
	const configured = installation.marketplace
		? { kind: 'configuredPlugin' as const, name: installation.name, marketplace: installation.marketplace }
		: undefined;
	return {
		sourceId: configured ? CustomizationMarketplaceSources.PluginMarketplaces.id : CustomizationMarketplaceSources.AgentFinderPublicFeed.id,
		identifier: configured ? JSON.stringify([installation.marketplace, installation.name]) : installation.directSourceId ?? installation.name,
		displayName: installation.name,
		description: installation.description ?? '',
		mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
		tags: [],
		capabilities: [],
		representativeQueries: [],
		version: installation.version,
		icon: getPluginIcon(installation.iconUrl, logService),
		repository: getVerifiedRepositoryUri(installation),
		installation: configured,
	};
}

function getPluginIcon(value: string | undefined, logService: ILogService): URI | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (URL.canParse(value)) {
		const url = new URL(value);
		if (url.protocol === `${Schemas.https}:` && url.hostname && !url.username && !url.password) {
			return URI.parse(url.href);
		}
	}
	logService.warn('[AgentHostCustomizationMarketplace] Ignoring an invalid SDK plugin icon URL');
	return undefined;
}

function getPluginInstallationId(installation: IAgentPluginInstallation): string {
	return installation.marketplace
		? JSON.stringify(['plugin', installation.marketplace, installation.name])
		: installation.directSourceId
			? JSON.stringify(['plugin', 'direct', installation.directSourceId])
			: JSON.stringify(['plugin', 'unresolved', installation.name]);
}

function getCatalogMediaType(kind: 'skill' | 'mcp' | 'plugin'): CustomizationMarketplaceMediaType {
	switch (kind) {
		case 'skill': return CustomizationMarketplaceMediaType.Skill;
		case 'mcp': return CustomizationMarketplaceMediaType.McpServer;
		case 'plugin': return CustomizationMarketplaceMediaType.CopilotPlugin;
	}
}

function getGitHubPublisher(publisher: string | undefined): { readonly profile: URI; readonly avatar: URI } | undefined {
	const login = publisher?.trim();
	if (!login || !githubLoginPattern.test(login)) {
		return undefined;
	}
	return {
		profile: URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${login}` }),
		avatar: URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${login}.png` }),
	};
}
