/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { raceCancellationError, raceTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { asGitHubAccount } from '../../../../../base/common/defaultAccount.js';
import { getErrorMessage, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { compareIgnoreCase } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IPlatformCustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/platformCustomizationMarketplaceService.js';
import { createLazyCustomizationMarketplaceProvider, CustomizationMarketplaceQueryProgressCallback, CustomizationMarketplaceRecoveryGroup, CustomizationMarketplaceService, ICustomizationMarketplaceBrowseSection, ICustomizationMarketplaceBrowseSections, ICustomizationMarketplaceBrowseSectionsProgress, ICustomizationMarketplacePage, ICustomizationMarketplaceQuery, ICustomizationMarketplaceQueryProgress, ICustomizationMarketplaceService, ICustomizationMarketplaceSourceInfo, ICustomizationMarketplaceSourceRecoveryAction, ICustomizationMarketplaceSourcesChangeEvent } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { affectsCustomizationMarketplaceSources, CustomizationMarketplaceConfiguration, CustomizationMarketplaceSources, getEnabledCustomizationMarketplaceSources, queryEnabledCustomizationMarketplaceSources } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { createMcpGalleryMarketplaceProviders, getAllMcpGalleryMarketplaceSourceInfos, getCustomizationMarketplaceSourceInfos } from '../../../../../platform/customizationMarketplace/common/mcpGalleryMarketplaceProvider.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IMcpGalleryManifestService } from '../../../../../platform/mcp/common/mcpGalleryManifest.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ICustomizationHarnessService, ICustomizationMarketplaceInfo, ICustomizationMarketplaceManagementProvider, ICustomizationMarketplaceSearchProvider } from '../../common/customizationHarnessService.js';
import { IPluginMarketplaceService, parseMarketplaceReference } from '../../common/plugins/pluginMarketplaceService.js';
import { CopilotConnectorsMarketplaceProvider, ICopilotConnectorsService } from './copilotConnectorsService.js';
import { isAgentFinderPublicFeedAvailable } from './customizationMarketplaceConfiguration.js';
import { isTeamProvidedVisible } from './customizationTeamProvenance.js';
import { createPluginCustomizationMarketplaceProviders, getAllPluginCustomizationMarketplaceSourceInfos, getPluginCustomizationMarketplaceNavigationSourceId, getPluginCustomizationMarketplaceSourceInfos, isPluginMarketplaceAvailableInDiscover } from './pluginCustomizationMarketplaceProvider.js';

export function getProviderMarketplaceSourceId(name: string): string {
	return `providerPluginMarketplace.${encodeURIComponent(name)}`;
}

/** Compares the fields that determine a provider marketplace's source identity, availability, provenance label, and queries. */
function providerMarketplacesEqual(a: ICustomizationMarketplaceInfo, b: ICustomizationMarketplaceInfo): boolean {
	return a.name === b.name && a.source === b.source && a.available === b.available
		&& isTeamProvidedVisible(a.team, a.managed) === isTeamProvidedVisible(b.team, b.managed);
}

interface IAgentFinderBrowseFeed {
	readonly id: string;
	readonly slot: AgentFinderBrowseFeedSlot;
	readonly title: string;
}

type AgentFinderBrowseFeedSlot = 'editorsPicks' | 'planBuildAndShip' | 'connectYourWork';
type AgentFinderBrowseFeedOutcome = 'success' | 'authentication' | 'timeout' | 'error' | 'cancelled';
type AgentFinderBrowseFeedCacheStatus = 'hit' | 'miss';

type AgentFinderBrowseFeedLoadedEvent = {
	feedSlot: AgentFinderBrowseFeedSlot;
	outcome: AgentFinderBrowseFeedOutcome;
	durationMs: number;
	availableCount: number;
	unavailableCount: number;
	cacheStatus: AgentFinderBrowseFeedCacheStatus;
};

type AgentFinderBrowseFeedLoadedClassification = {
	owner: 'pwang347';
	comment: 'Tracks bounded health outcomes for curated customization feed slots without collecting feed identifiers or customization content.';
	feedSlot: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Stable editorial feed slot: editors picks, plan/build/ship, or connect your work.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether this feed slot loaded, required authentication, timed out, failed, or was cancelled.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Feed load duration in milliseconds.' };
	availableCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of feed entries returned as installable.' };
	unavailableCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of feed entries returned as unavailable.' };
	cacheStatus: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether a valid in-memory result for this feed slot was available while it refreshed.' };
};

const agentFinderBrowseFeedTimeoutMs = 10_000;
const agentFinderBrowseFeedCacheLifetimeMs = 10 * 60_000;

interface IAgentFinderBrowseFeedCacheEntry {
	readonly section: ICustomizationMarketplaceBrowseSection;
	readonly expiresAt: number;
}

type CustomizationMarketplaceBrowseSourceCategory = 'mcpGallery' | 'copilotConnectors' | 'publicFeed' | 'pluginMarketplace' | 'providerMarketplace' | 'other';

type CustomizationMarketplaceBrowseSourceLoadedEvent = {
	sourceCategory: CustomizationMarketplaceBrowseSourceCategory;
	outcome: 'success' | 'error';
	cacheStatus: AgentFinderBrowseFeedCacheStatus;
	timeToSourceSettledMs: number;
};

type CustomizationMarketplaceBrowseSourceLoadedClassification = {
	owner: 'houghj16';
	comment: 'Tracks bounded Browse source health and cache use without collecting configured source names, URLs, queries, or customization content.';
	sourceCategory: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded category of the marketplace source.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether the source completed successfully or with an error.' };
	cacheStatus: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether a valid in-memory result for the source was available while it refreshed.' };
	timeToSourceSettledMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Milliseconds from the start of the overall query until the source settled.' };
};

function getBrowseSourceCategory(sourceId: string): CustomizationMarketplaceBrowseSourceCategory {
	if (sourceId === CustomizationMarketplaceSources.McpGallery.id) {
		return 'mcpGallery';
	}
	if (sourceId === CustomizationMarketplaceSources.CopilotConnectors.id) {
		return 'copilotConnectors';
	}
	if (sourceId === CustomizationMarketplaceSources.AgentFinderPublicFeed.id) {
		return 'publicFeed';
	}
	if (sourceId.startsWith(CustomizationMarketplaceSources.PluginMarketplaces.id)) {
		return 'pluginMarketplace';
	}
	if (sourceId.startsWith('providerPluginMarketplace.')) {
		return 'providerMarketplace';
	}
	return 'other';
}

const agentFinderBrowseFeeds: readonly IAgentFinderBrowseFeed[] = [
	{
		id: 'feed_OufQ29dQsJosnkuqn7nf-Q',
		slot: 'editorsPicks',
		title: localize('customizationMarketplace.editorsPicks', "Editor's picks"),
	},
	{
		id: 'feed_mi1XpaezpCJqxQXaxB1FZg',
		slot: 'planBuildAndShip',
		title: localize('customizationMarketplace.planBuildAndShip', "Plan, build, and ship"),
	},
	{
		id: 'feed__PqOfrWzroUguZ-KABZICA',
		slot: 'connectYourWork',
		title: localize('customizationMarketplace.connectYourWork', "Connect your work"),
	},
];

function sortMarketplaceSources(sources: readonly ICustomizationMarketplaceSourceInfo[]): readonly ICustomizationMarketplaceSourceInfo[] {
	return [...sources].sort((first, second) => compareIgnoreCase(first.displayName ?? first.id, second.displayName ?? second.id));
}

export class PlatformCustomizationMarketplaceWorkbenchService implements ICustomizationMarketplaceService {
	declare readonly _serviceBrand: undefined;
	readonly allSources = getAllMcpGalleryMarketplaceSourceInfos();
	readonly onDidChangeSources: Event<ICustomizationMarketplaceSourcesChangeEvent>;
	get sources() { return getCustomizationMarketplaceSourceInfos(this.mcpGalleryManifestService.mcpGalleryManifestStatus, this.configurationService, this.productService); }
	private readonly service: Lazy<CustomizationMarketplaceService>;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMcpGalleryManifestService private readonly mcpGalleryManifestService: IMcpGalleryManifestService,
		@IProductService private readonly productService: IProductService,
	) {
		this.onDidChangeSources = Event.map(mcpGalleryManifestService.onDidChangeMcpGalleryManifestStatus, () => ({ sourceIds: this.allSources.map(source => source.id) }));
		void mcpGalleryManifestService.getMcpGalleryManifest();
		this.service = new Lazy(() => new CustomizationMarketplaceService([
			...createMcpGalleryMarketplaceProviders(instantiationService),
		]));
	}

	query(options: ICustomizationMarketplaceQuery, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage> {
		return queryEnabledCustomizationMarketplaceSources(
			this.configurationService, this.sources, options, token,
			(request, token, onProgress) => this.service.value.query(request, token, onProgress),
			onProgress,
		);
	}
}

export class CustomizationMarketplaceWorkbenchService extends Disposable implements ICustomizationMarketplaceService {
	declare readonly _serviceBrand: undefined;
	get allSources() {
		const pluginSources = this.marketplaceManagementProvider
			? []
			: getAllPluginCustomizationMarketplaceSourceInfos(this.pluginMarketplaceService);
		return [
			...(this.platformService.allSources ?? this.platformService.sources),
			CustomizationMarketplaceSources.AgentFinderPublicFeed,
			CustomizationMarketplaceSources.CopilotConnectors,
			...sortMarketplaceSources([
				...pluginSources,
				...this.getProviderMarketplaceSources(true),
			]),
		];
	}
	readonly onDidChangeSources: Event<ICustomizationMarketplaceSourcesChangeEvent>;
	get sources(): readonly ICustomizationMarketplaceSourceInfo[] {
		const githubFeedAvailable = this.isGitHubFeedAvailable();
		const pluginSources = this.marketplaceManagementProvider
			? []
			: getPluginCustomizationMarketplaceSourceInfos(this.configurationService, this.pluginMarketplaceService, githubFeedAvailable);
		const harnessSources = githubFeedAvailable
			? [CustomizationMarketplaceSources.AgentFinderPublicFeed]
			: [];
		return [
			...this.platformService.sources.filter(source => source.id !== CustomizationMarketplaceSources.AgentFinderPublicFeed.id),
			...harnessSources,
			CustomizationMarketplaceSources.CopilotConnectors,
			...sortMarketplaceSources([
				...pluginSources,
				...this.getProviderMarketplaceSources(false),
			]),
		];
	}
	private readonly harnessBindingCancellation: MutableDisposable<CancellationTokenSource>;
	private readonly marketplaceManagementBinding = this._register(new MutableDisposable<DisposableStore>());
	private readonly _onDidChangeSources = this._register(new Emitter<ICustomizationMarketplaceSourcesChangeEvent>());
	private providerMarketplaces: readonly ICustomizationMarketplaceInfo[] = [];
	private marketplaceSessionResource: URI | undefined;
	private marketplaceSearchProvider: ICustomizationMarketplaceSearchProvider | undefined;
	private marketplaceManagementProvider: ICustomizationMarketplaceManagementProvider | undefined;
	private marketplaceManagementVersion = 0;
	private marketplaceManagementRefreshVersion = 0;
	private pendingProviderMarketplaceContentChange = false;
	private service: CustomizationMarketplaceService | undefined;
	private serviceSignature: string | undefined;
	private readonly browseFeedCache = new Map<AgentFinderBrowseFeedSlot, IAgentFinderBrowseFeedCacheEntry>();

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IPlatformCustomizationMarketplaceService private readonly platformService: ICustomizationMarketplaceService,
		@IPluginMarketplaceService private readonly pluginMarketplaceService: IPluginMarketplaceService,
		@ICopilotConnectorsService private readonly copilotConnectorsService: ICopilotConnectorsService,
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IDefaultAccountService defaultAccountService: IDefaultAccountService,
		@IAuthenticationService authenticationService: IAuthenticationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
		this.harnessBindingCancellation = this._register(new MutableDisposable<CancellationTokenSource>());
		this._register(autorun(reader => {
			this.harnessService.availableHarnesses.read(reader);
			const sessionResource = this.harnessService.activeSessionResource.read(reader);
			const descriptor = this.harnessService.getDescriptorForSession(sessionResource);
			this.harnessBindingCancellation.value = new CancellationTokenSource();
			this.bindMarketplaceProviders(
				sessionResource,
				descriptor?.marketplaceSearchProvider,
				descriptor?.marketplaceManagementProvider,
			);
		}));
		const anySource = (): ICustomizationMarketplaceSourcesChangeEvent => ({});
		this.onDidChangeSources = Event.map(Event.any<ICustomizationMarketplaceSourcesChangeEvent>(
			this._onDidChangeSources.event,
			Event.map(pluginMarketplaceService.onDidChangeMarketplaces, anySource),
			Event.map(Event.filter(configurationService.onDidChangeConfiguration, event =>
				affectsCustomizationMarketplaceSources(event, this.allSources)), anySource),
			platformService.onDidChangeSources ?? Event.None,
			Event.map(Event.fromObservableLight(this.harnessService.activeHarness), anySource),
			// Session switches only change the session-bound sources; account-bound sources such as Copilot Connectors keep their results.
			Event.map(Event.fromObservableLight(this.harnessService.activeSessionResource), () => ({ sourceIds: this.getSessionBoundSourceIds() })),
			Event.map(defaultAccountService.onDidChangeDefaultAccount, anySource),
			Event.map(Event.filter(authenticationService.onDidChangeSessions, event => {
				const account = asGitHubAccount(defaultAccountService.currentDefaultAccount);
				return !!account && event.providerId === account.authenticationProvider.id &&
					[...event.event.added ?? [], ...event.event.removed ?? []].some(session => session.id === account.sessionId);
			}), anySource),
		), event => {
			this.service?.clearBrowseCache(event.sourceIds);
			if (!event.sourceIds || event.sourceIds.includes(CustomizationMarketplaceSources.AgentFinderPublicFeed.id)) {
				this.browseFeedCache.clear();
			}
			return event;
		});
	}

	private getSessionBoundSourceIds(): readonly string[] {
		return [
			CustomizationMarketplaceSources.AgentFinderPublicFeed.id,
			...this.getProviderMarketplaceSourceIds(this.providerMarketplaces),
		];
	}

	private getProviderMarketplaceSourceIds(marketplaces: readonly ICustomizationMarketplaceInfo[]): string[] {
		return marketplaces.map(marketplace => getProviderMarketplaceSourceId(marketplace.name));
	}

	private getProviderMarketplaceSources(includeUnavailable: boolean): readonly ICustomizationMarketplaceSourceInfo[] {
		if (this.configurationService.getValue<boolean>(ChatConfiguration.PluginsEnabled) !== true) {
			return [];
		}
		return this.getProviderMarketplaces(includeUnavailable)
			.map(marketplace => ({
				id: getProviderMarketplaceSourceId(marketplace.name),
				displayName: marketplace.name,
				enablementSetting: CustomizationMarketplaceConfiguration.MarketplaceEnabled,
				...(isTeamProvidedVisible(marketplace.team, marketplace.managed) ? { teamProvided: true } : {}),
				configurationDependencies: [ChatConfiguration.PluginsEnabled, CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled],
			}));
	}

	private getProviderMarketplaces(includeUnavailable = false): readonly ICustomizationMarketplaceInfo[] {
		return this.providerMarketplaces.filter(marketplace => includeUnavailable ||
			marketplace.available !== false && isPluginMarketplaceAvailableInDiscover(this.configurationService, marketplace.source, this.isGitHubFeedAvailable()));
	}

	private bindMarketplaceProviders(
		sessionResource: URI,
		searchProvider: ICustomizationMarketplaceSearchProvider | undefined,
		managementProvider: ICustomizationMarketplaceManagementProvider | undefined,
	): void {
		this.marketplaceSessionResource = sessionResource;
		this.marketplaceSearchProvider = searchProvider;
		this.marketplaceManagementProvider = managementProvider;
		const version = ++this.marketplaceManagementVersion;
		const previousSourceIds = this.getProviderMarketplaceSourceIds(this.providerMarketplaces);
		this.providerMarketplaces = [];
		if (previousSourceIds.length) {
			this._onDidChangeSources.fire({ sourceIds: previousSourceIds });
		}
		if (!managementProvider) {
			this.marketplaceManagementBinding.clear();
			return;
		}
		const store = new DisposableStore();
		this.marketplaceManagementBinding.value = store;
		this.pendingProviderMarketplaceContentChange = false;
		store.add(managementProvider.onDidChange(() => void this.refreshProviderMarketplaces(sessionResource, managementProvider, version)));
		store.add(managementProvider.onDidChangeMarketplaces(() => void this.refreshProviderMarketplaces(sessionResource, managementProvider, version, true)));
		void this.refreshProviderMarketplaces(sessionResource, managementProvider, version);
	}

	/**
	 * Lists the provider's marketplaces and signals a source change when the list differs or when
	 * {@link contentChanged} reports that marketplace contents may have changed. Only explicit
	 * marketplace content changes force the signal: the provider's general change event also fires
	 * for unrelated customization activity, and forcing it would repeatedly reset Browse pages.
	 */
	private async refreshProviderMarketplaces(sessionResource: URI, provider: ICustomizationMarketplaceManagementProvider, version: number, contentChanged = false): Promise<void> {
		const refreshVersion = ++this.marketplaceManagementRefreshVersion;
		// A newer refresh supersedes this one, so it must still report the content change.
		this.pendingProviderMarketplaceContentChange ||= contentChanged;
		try {
			const marketplaces = await provider.list(sessionResource);
			if (version !== this.marketplaceManagementVersion || refreshVersion !== this.marketplaceManagementRefreshVersion || this._store.isDisposed) {
				return;
			}
			const previousMarketplaces = this.providerMarketplaces;
			this.providerMarketplaces = marketplaces;
			const forceChangeEvent = this.pendingProviderMarketplaceContentChange;
			this.pendingProviderMarketplaceContentChange = false;
			if (forceChangeEvent || !equals(marketplaces, previousMarketplaces, providerMarketplacesEqual)) {
				this._onDidChangeSources.fire({ sourceIds: [...new Set(this.getProviderMarketplaceSourceIds([...previousMarketplaces, ...marketplaces]))] });
			}
		} catch (error) {
			if (version === this.marketplaceManagementVersion && !this._store.isDisposed) {
				onUnexpectedError(error);
			}
		}
	}

	private isGitHubFeedAvailable(): boolean {
		return isAgentFinderPublicFeedAvailable(
			this.pluginMarketplaceService,
			!!this.marketplaceSearchProvider,
		);
	}

	private getService(): CustomizationMarketplaceService {
		const githubFeedAvailable = this.isGitHubFeedAvailable();
		const managementProvider = this.marketplaceManagementProvider;
		const pluginProviders = managementProvider
			? []
			: createPluginCustomizationMarketplaceProviders(
				this.instantiationService,
				this.configurationService,
				this.pluginMarketplaceService,
				githubFeedAvailable,
			);
		const providerMarketplaceProviders = managementProvider
			? this.getProviderMarketplaces()
				.map(marketplace => createLazyCustomizationMarketplaceProvider(
					getProviderMarketplaceSourceId(marketplace.name),
					() => ({
						id: getProviderMarketplaceSourceId(marketplace.name),
						query: (options, token) => {
							const sessionResource = this.marketplaceSessionResource;
							return sessionResource
								? managementProvider.queryMarketplace(sessionResource, marketplace, options, token)
								: Promise.resolve({ items: [], total: 0 });
						},
					}),
				))
			: [];
		const platformProviders = (this.platformService.allSources ?? this.platformService.sources)
			.filter(source => source.id !== CustomizationMarketplaceSources.AgentFinderPublicFeed.id)
			.map(source => {
				const providerId = `platform.${source.id}`;
				return createLazyCustomizationMarketplaceProvider(providerId, () => ({
					id: providerId,
					query: async (options, token) => {
						const page = await this.platformService.query({ ...options, sourceIds: [source.id], cursor: options.cursor ? { token: options.cursor } : undefined }, token);
						const sourceError = page.sourceErrors?.find(error => error.sourceId === source.id);
						return {
							items: page.items.map(({ sourceId: _sourceId, ...item }) => item),
							total: page.total,
							nextCursor: page.nextCursor?.token,
							...(sourceError
								? page.nextCursor ? { warning: sourceError.message } : { error: sourceError.message }
								: {}),
						};
					},
				}), source.id);
			});
		const signature = JSON.stringify([
			githubFeedAvailable,
			...pluginProviders.map(provider => provider.id),
			...providerMarketplaceProviders.map(provider => provider.id),
			...platformProviders.map(provider => provider.id),
		]);
		if (!this.service || this.serviceSignature !== signature) {
			this.serviceSignature = signature;
			this.service = new CustomizationMarketplaceService([
				...pluginProviders,
				...providerMarketplaceProviders,
				...platformProviders,
				createLazyCustomizationMarketplaceProvider('harness.githubFeed', () => ({
					id: 'harness.githubFeed',
					query: async (options, token) => {
						const cacheToken = this.harnessBindingCancellation.value?.token;
						const provider = this.marketplaceSearchProvider;
						const sessionResource = this.marketplaceSessionResource;
						if (!provider || !sessionResource || !cacheToken || cacheToken.isCancellationRequested) {
							return { items: [], total: 0, ...(cacheToken ? { cacheToken } : {}) };
						}
						const page = await provider.query(sessionResource, options, token);
						return page ? { ...page, cacheToken } : { items: [], total: 0, cacheToken };
					},
				}), CustomizationMarketplaceSources.AgentFinderPublicFeed.id),
				createLazyCustomizationMarketplaceProvider(CustomizationMarketplaceSources.CopilotConnectors.id, () => new CopilotConnectorsMarketplaceProvider(this.copilotConnectorsService, this.configurationService)),
			], ['harness.githubFeed', CustomizationMarketplaceSources.CopilotConnectors.id]);
		}
		return this.service;
	}

	getPluginMarketplaceSourceId(sessionResource: URI, marketplace: { readonly id: string; readonly source: string }): string | undefined {
		const descriptor = this.harnessService.getDescriptorForSession(sessionResource);
		const githubFeedAvailable = isAgentFinderPublicFeedAvailable(this.pluginMarketplaceService, !!descriptor?.marketplaceSearchProvider);
		if (!isPluginMarketplaceAvailableInDiscover(this.configurationService, marketplace.source, githubFeedAvailable)) {
			return undefined;
		}
		if (descriptor?.marketplaceManagementProvider) {
			return getProviderMarketplaceSourceId(marketplace.id);
		}
		const reference = parseMarketplaceReference(marketplace.source);
		return reference && getPluginCustomizationMarketplaceNavigationSourceId(this.configurationService, reference, githubFeedAvailable);
	}

	getSourceRecoveryAction(sourceId: string): ICustomizationMarketplaceSourceRecoveryAction | undefined {
		if (sourceId === CustomizationMarketplaceSources.AgentFinderPublicFeed.id) {
			return this.isGitHubFeedAvailable()
				? this.marketplaceSearchProvider?.getRecoveryAction?.()
				: undefined;
		}
		if (sourceId !== CustomizationMarketplaceSources.CopilotConnectors.id ||
			this.configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) !== true ||
			!this.copilotConnectorsService.authorizationRequired) {
			return undefined;
		}
		return {
			label: localize('customizationMarketplace.signIn', "Sign In"),
			kind: 'signIn',
			groupId: CustomizationMarketplaceRecoveryGroup.GitHubDefaultAccount,
			run: token => this.copilotConnectorsService.signIn(token),
		};
	}

	async getBrowseSections(options: Pick<ICustomizationMarketplaceQuery, 'sourceIds'>, token: CancellationToken, onProgress?: (progress: ICustomizationMarketplaceBrowseSectionsProgress) => void): Promise<ICustomizationMarketplaceBrowseSections | undefined> {
		const source = CustomizationMarketplaceSources.AgentFinderPublicFeed;
		const provider = this.marketplaceSearchProvider;
		const sessionResource = this.marketplaceSessionResource;
		if (!provider?.getFeed || !sessionResource ||
			!getEnabledCustomizationMarketplaceSources(this.configurationService, this.sources).some(candidate => candidate.id === source.id) ||
			(options.sourceIds && !options.sourceIds.includes(source.id))) {
			return undefined;
		}
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource(token));
		store.add(this.onDidChangeSources(event => {
			if (!event.sourceIds || event.sourceIds.includes(source.id)) {
				cancellation.cancel();
			}
		}));
		store.add(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(source.enablementSetting) || event.affectsConfiguration(CustomizationMarketplaceConfiguration.MarketplaceEnabled)) {
				cancellation.cancel();
			}
		}));
		try {
			const cachedSections = agentFinderBrowseFeeds.map(feed => {
				const cached = this.browseFeedCache.get(feed.slot);
				if (!cached || cached.expiresAt <= Date.now()) {
					this.browseFeedCache.delete(feed.slot);
					return undefined;
				}
				return cached.section;
			});
			const results: ({ section?: ICustomizationMarketplaceBrowseSection; error?: string } | undefined)[] =
				cachedSections.map(section => section ? { section } : undefined);
			const completed = new Set<number>();
			const emitProgress = () => {
				if (!onProgress || cancellation.token.isCancellationRequested) {
					return;
				}
				const errors = [...new Set(results.flatMap(result => result?.error ? [result.error] : []))];
				onProgress({
					result: {
						sourceId: source.id,
						sections: results.flatMap(result => result?.section ? [result.section] : []),
						error: errors.length === 0
							? undefined
							: errors.length === 1
								? errors[0]
								: localize('customizationMarketplace.partialFeedsError', "Some curated customization sections could not be loaded. {0}", errors[0]),
					},
					completedSectionCount: completed.size,
					cachedSectionCount: cachedSections.filter(section => section !== undefined).length,
					totalSectionCount: agentFinderBrowseFeeds.length,
				});
			};
			if (cachedSections.some(section => section !== undefined)) {
				emitProgress();
			}
			await raceCancellationError(Promise.all(agentFinderBrowseFeeds.map(async (feed, index) => {
				const startedAt = Date.now();
				const cacheStatus: AgentFinderBrowseFeedCacheStatus = cachedSections[index] ? 'hit' : 'miss';
				const feedCancellation = new CancellationTokenSource(cancellation.token);
				try {
					const page = await raceTimeout(
						provider.getFeed!(sessionResource, feed.id, feedCancellation.token),
						agentFinderBrowseFeedTimeoutMs,
						() => feedCancellation.cancel(),
					);
					if (!page) {
						this.logBrowseFeedLoaded(feed.slot, 'timeout', cacheStatus, startedAt, 0, 0);
						results[index] = { section: cachedSections[index], error: localize('customizationMarketplace.feedTimeout', "The {0} section took too long to load.", feed.title) };
						return;
					}
					const unavailableCount = page.items.filter(item => item.installation?.kind === 'providerCatalog' && item.installation.installable === false).length;
					this.logBrowseFeedLoaded(feed.slot, 'success', cacheStatus, startedAt, page.items.length - unavailableCount, unavailableCount);
					const section = { id: feed.id, title: feed.title, items: page.items.map(item => ({ ...item, sourceId: source.id })) };
					results[index] = { section };
					this.browseFeedCache.set(feed.slot, { section, expiresAt: Date.now() + agentFinderBrowseFeedCacheLifetimeMs });
				} catch (error) {
					if (isCancellationError(error)) {
						if (cancellation.token.isCancellationRequested) {
							this.logBrowseFeedLoaded(feed.slot, 'cancelled', cacheStatus, startedAt, 0, 0);
							throw error;
						}
						this.logBrowseFeedLoaded(feed.slot, 'timeout', cacheStatus, startedAt, 0, 0);
						results[index] = { section: cachedSections[index], error: localize('customizationMarketplace.feedTimeout', "The {0} section took too long to load.", feed.title) };
						return;
					}
					this.logBrowseFeedLoaded(feed.slot, provider.getRecoveryAction?.()?.kind === 'signIn' ? 'authentication' : 'error', cacheStatus, startedAt, 0, 0);
					results[index] = { section: cachedSections[index], error: getErrorMessage(error) };
				} finally {
					feedCancellation.dispose();
					completed.add(index);
					emitProgress();
				}
			})), cancellation.token);
			const errors = [...new Set(results.flatMap(result => result?.error ? [result.error] : []))];
			return {
				sourceId: source.id,
				sections: results.flatMap(result => result?.section ? [result.section] : []),
				error: errors.length === 0
					? undefined
					: errors.length === 1
						? errors[0]
						: localize('customizationMarketplace.partialFeedsError', "Some curated customization sections could not be loaded. {0}", errors[0]),
			};
		} finally {
			store.dispose();
		}
	}

	private logBrowseFeedLoaded(feedSlot: AgentFinderBrowseFeedSlot, outcome: AgentFinderBrowseFeedOutcome, cacheStatus: AgentFinderBrowseFeedCacheStatus, startedAt: number, availableCount: number, unavailableCount: number): void {
		this.telemetryService.publicLog2<AgentFinderBrowseFeedLoadedEvent, AgentFinderBrowseFeedLoadedClassification>('chatCustomizationMarketplace.browseFeedLoaded', {
			feedSlot,
			outcome,
			durationMs: Date.now() - startedAt,
			availableCount,
			unavailableCount,
			cacheStatus,
		});
	}

	async query(options: ICustomizationMarketplaceQuery, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage> {
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource(token));
		const sources = this.sources;
		const queriesPlugins = sources.some(source => (!options.sourceIds || options.sourceIds.includes(source.id)) &&
			(source.id.startsWith(CustomizationMarketplaceSources.PluginMarketplaces.id) || source.id.startsWith('providerPluginMarketplace.')));
		const queriesPublicFeed = sources.some(source => source.id === CustomizationMarketplaceSources.AgentFinderPublicFeed.id &&
			(!options.sourceIds || options.sourceIds.includes(source.id)));
		const strictPolicyActive = this.pluginMarketplaceService.isStrictMarketplacePolicyActive();
		store.add(this.pluginMarketplaceService.onDidChangeMarketplaces(() => {
			if (queriesPlugins || queriesPublicFeed && strictPolicyActive !== this.pluginMarketplaceService.isStrictMarketplacePolicyActive()) {
				cancellation.cancel();
			}
		}));
		const startedAt = Date.now();
		const loggedSourceIds = new Set<string>();
		const reportProgress = onProgress ? (progress: ICustomizationMarketplaceQueryProgress) => {
			for (const sourceId of progress.completedSourceIds) {
				if (loggedSourceIds.has(sourceId)) {
					continue;
				}
				loggedSourceIds.add(sourceId);
				this.telemetryService.publicLog2<CustomizationMarketplaceBrowseSourceLoadedEvent, CustomizationMarketplaceBrowseSourceLoadedClassification>('chatCustomizationMarketplace.browseSourceLoaded', {
					sourceCategory: getBrowseSourceCategory(sourceId),
					outcome: progress.page.sourceErrors?.some(error => error.sourceId === sourceId) ? 'error' : 'success',
					cacheStatus: progress.cachedSourceIds.includes(sourceId) ? 'hit' : 'miss',
					timeToSourceSettledMs: Date.now() - startedAt,
				});
			}
			onProgress(progress);
		} : undefined;
		try {
			return await queryEnabledCustomizationMarketplaceSources(
				this.configurationService, sources, options, cancellation.token,
				(request, token, onProgress) => this.getService().query(request, token, onProgress),
				reportProgress,
			);
		} finally {
			store.dispose();
		}
	}
}
