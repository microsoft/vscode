/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../base/common/errors.js';
import { Event } from '../../../base/common/event.js';
import { Lazy } from '../../../base/common/lazy.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { LRUCache } from '../../../base/common/map.js';
import { isEqual } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { isDark, type ColorScheme } from '../../theme/common/theme.js';

const maxContinuations = 32;
const defaultPageSize = 30;
const maxPageSize = 100;
const maxQueryLength = 4096;
const maxRelevanceScore = 100;
const maxFeedPriority = 10;
const continuationLifetimeMs = 30 * 60_000;
const browseCacheLifetimeMs = 10 * 60_000;
const maxBrowseCacheEntries = 64;

export const CustomizationMarketplaceMediaType = {
	Skill: 'application/ai-skill',
	McpServer: 'application/mcp-server+json',
	ClaudePlugin: 'application/vnd.anthropic.claude-plugin+json',
	CopilotPlugin: 'application/vnd.github.copilot-plugin',
	CursorPlugin: 'application/vnd.cursor.cursor-plugin+json',
} as const;

export type CustomizationMarketplaceMediaType = typeof CustomizationMarketplaceMediaType[keyof typeof CustomizationMarketplaceMediaType];

export interface ICustomizationMarketplaceThemedIcon {
	readonly light: URI;
	readonly dark: URI;
}

export type CustomizationMarketplaceIcon = URI | ICustomizationMarketplaceThemedIcon;

export function getCustomizationMarketplaceIconUri(icon: CustomizationMarketplaceIcon | undefined, themeType: ColorScheme): URI | undefined {
	return URI.isUri(icon) ? icon : icon?.[isDark(themeType) ? 'dark' : 'light'];
}

export function isCustomizationMarketplaceIconEqual(
	first: CustomizationMarketplaceIcon | undefined,
	second: CustomizationMarketplaceIcon | undefined,
): boolean {
	if (first === undefined || second === undefined) {
		return first === second;
	}
	if (URI.isUri(first) || URI.isUri(second)) {
		return URI.isUri(first) && URI.isUri(second) && isEqual(first, second);
	}
	return isEqual(first.light, second.light) && isEqual(first.dark, second.dark);
}

/** Source-validated installation provenance; repository paths name the resource directory, not its manifest. */
export type CustomizationMarketplaceInstallation =
	| { readonly kind: 'skill'; readonly repository: string; readonly ref: string; readonly path: string }
	| { readonly kind: 'plugin'; readonly repository: string; readonly ref: string; readonly path: string }
	| { readonly kind: 'configuredPlugin'; readonly name?: string; readonly marketplace?: string; readonly marketplaceId?: string; readonly marketplaceSource?: string }
	| { readonly kind: 'providerPlugin'; readonly name: string; readonly marketplace: string; readonly marketplaceSource?: string; readonly providerManaged?: boolean }
	| { readonly kind: 'providerCatalog'; readonly resourceKind: 'skill' | 'mcp' | 'plugin'; readonly selectionId: string; readonly catalogIdentity?: string; readonly itemUrl?: string; readonly repository?: string; readonly path?: string; readonly installable?: boolean }
	| { readonly kind: 'mcp'; readonly name: string; readonly version: string }
	| { readonly kind: 'mcpGallery'; readonly name: string; readonly registry: 'custom' | 'default'; readonly registryUrl: string; readonly cardUrl?: string }
	| { readonly kind: 'copilotConnector'; readonly name: string };

export interface ICustomizationMarketplaceEntry {
	readonly identifier: string;
	readonly displayName: string;
	readonly description: string;
	readonly mediaType: string;
	readonly tags: readonly string[];
	readonly compatibilityTags?: readonly string[];
	readonly capabilities: readonly string[];
	readonly representativeQueries: readonly string[];
	readonly connectorIds?: readonly string[];
	readonly url?: URI;
	/** Validated original URL for external opening, preserving escaped path separators. */
	readonly externalUrl?: string;
	/** Validated original homepage URL, distinct from the source page and publisher URL. */
	readonly homepage?: string;
	readonly repository?: URI;
	readonly readmeUri?: URI;
	readonly icon?: CustomizationMarketplaceIcon;
	readonly publisher?: string;
	readonly publisherUrl?: URI;
	/** Source-supplied origin within a feed, distinct from the feed's display name. */
	readonly originLabel?: string;
	readonly version?: string;
	readonly installCount?: number;
	readonly stars?: number;
	/** Source-assigned relevance from 0 to 100, not a quality or trust rating. Unscored search results rank as 0. */
	readonly score?: number;
	readonly installation?: CustomizationMarketplaceInstallation;
}

export interface ICustomizationMarketplaceResource extends ICustomizationMarketplaceEntry {
	readonly sourceId: string;
}

/** Identifiers and versions are opaque and only unique within their source. */
export function getCustomizationMarketplaceResourceKey(resource: Pick<ICustomizationMarketplaceResource, 'sourceId' | 'identifier' | 'version'>): string {
	return JSON.stringify([resource.sourceId, resource.identifier, resource.version ?? null]);
}

/** Opaque, short-lived continuation owned by the marketplace that issued it. */
export interface ICustomizationMarketplaceCursor {
	readonly token: string;
}

export interface ICustomizationMarketplaceQuery {
	readonly query?: string;
	readonly mediaType?: CustomizationMarketplaceMediaType;
	/** Limit the query to the listed registered sources. An absent value queries every source. */
	readonly sourceIds?: readonly string[];
	/** Maximum number of entries in the combined page. */
	readonly pageSize?: number;
	/** Continue with the same query, media type, page size, and selected sources. */
	readonly cursor?: ICustomizationMarketplaceCursor;
}

export interface ICustomizationMarketplaceRequest extends ICustomizationMarketplaceQuery {
	readonly sourceIds: readonly string[];
}

export interface ICustomizationMarketplacePage {
	readonly items: readonly ICustomizationMarketplaceResource[];
	readonly total?: number;
	readonly nextCursor?: ICustomizationMarketplaceCursor;
	/** Failed sources remain suspended throughout this continuation. Retry starts a new combined query. */
	readonly sourceErrors?: readonly ICustomizationMarketplaceSourceError[];
}

export interface ICustomizationMarketplaceQueryProgress {
	readonly page: ICustomizationMarketplacePage;
	readonly completedSourceIds: readonly string[];
	readonly cachedSourceIds: readonly string[];
	readonly totalSourceCount: number;
}

export type CustomizationMarketplaceQueryProgressCallback = (progress: ICustomizationMarketplaceQueryProgress) => void;

export interface ICustomizationMarketplaceBrowseSection {
	readonly id: string;
	readonly title: string;
	readonly items: readonly ICustomizationMarketplaceResource[];
}

export interface ICustomizationMarketplaceBrowseSections {
	readonly sourceId: string;
	readonly sections: readonly ICustomizationMarketplaceBrowseSection[];
	readonly error?: string;
}

export interface ICustomizationMarketplaceBrowseSectionsProgress {
	readonly result: ICustomizationMarketplaceBrowseSections;
	readonly completedSectionCount: number;
	readonly cachedSectionCount: number;
	readonly totalSectionCount: number;
}

export interface ICustomizationMarketplaceSourceError {
	readonly sourceId: string;
	readonly message: string;
}

export interface ICustomizationMarketplaceSourceQuery extends Omit<ICustomizationMarketplaceQuery, 'cursor' | 'sourceIds'> {
	/** Maximum number of entries in a native source page; unchanged throughout pagination. */
	readonly pageSize?: number;
	readonly cursor?: string;
}

/** Adapter-assigned ordering hint. It is not a trust, quality, or displayed rating. */
export interface ICustomizationMarketplaceSourceEntry extends ICustomizationMarketplaceEntry {
	readonly priority?: number;
}

export interface ICustomizationMarketplaceSourcePage {
	/** Search results must be in descending score order across all pages, treating absent scores as zero. */
	readonly items: readonly ICustomizationMarketplaceSourceEntry[];
	readonly total?: number;
	readonly nextCursor?: string;
	/** A failure after fetching these items. Preserve them, but do not continue this source until a new query. */
	readonly error?: string;
	/** Optional validity token shared across native pages, independent of request cancellation. Invalidates buffered entries and continuations; never sent over IPC. */
	readonly cacheToken?: CancellationToken;
	/** A partial failure that leaves this source's remaining pages available. */
	readonly warning?: string;
}

/** A feed with a stable ID that owns transport, response validation, and installation provenance. */
export interface ICustomizationMarketplaceProvider {
	readonly id: string;
	/** User-visible source that owns this provider. Defaults to `id`. */
	readonly sourceId?: string;
	query(options: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
}

export interface ICustomizationMarketplaceSourceInfo {
	readonly id: string;
	readonly displayName?: string;
	readonly enablementSetting: string;
	/** Set when the user's GitHub Team provides this source and the organization doesn't manage it. */
	readonly teamProvided?: boolean;
	/** Sources without a legacy management surface are unavailable while Marketplace is hidden. */
	readonly requiresMarketplaceVisibility?: boolean;
	/** Configuration settings that change the source's availability or query identity. */
	readonly configurationDependencies?: readonly string[];
}

export interface ICustomizationMarketplaceSourceRecoveryAction {
	readonly label: string;
	readonly kind?: 'signIn';
	/** Equivalent recoveries with the same group are presented as one action. */
	readonly groupId?: string;
	run(token: CancellationToken): Promise<void>;
}

export const enum CustomizationMarketplaceRecoveryGroup {
	GitHubDefaultAccount = 'githubDefaultAccount',
}

export function createLazyCustomizationMarketplaceProvider(id: string, createProvider: () => ICustomizationMarketplaceProvider, sourceId = id): ICustomizationMarketplaceProvider {
	const provider = new Lazy(createProvider);
	return {
		id,
		sourceId,
		query: async (options, token) => {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const instance = provider.value;
			if (instance.id !== id) {
				throw new Error(`Marketplace provider '${id}' has an unexpected identifier '${instance.id}'.`);
			}
			return instance.query(options, token);
		},
	};
}

export const ICustomizationMarketplaceService = createDecorator<ICustomizationMarketplaceService>('customizationMarketplaceService');

/** Describes which marketplace sources a {@link ICustomizationMarketplaceService.onDidChangeSources} change may affect. */
export interface ICustomizationMarketplaceSourcesChangeEvent {
	/**
	 * Identifiers of sources whose availability or contents may have changed, or `undefined` when
	 * any source may be affected. Listeners may skip work for sources outside this list.
	 */
	readonly sourceIds?: readonly string[];
}

export interface ICustomizationMarketplaceService {
	readonly _serviceBrand: undefined;
	readonly sources: readonly ICustomizationMarketplaceSourceInfo[];
	/** Complete source metadata, including sources that are not currently available. */
	readonly allSources?: readonly ICustomizationMarketplaceSourceInfo[];
	/** Fires when non-configuration inputs change source availability, contents, or query identity. */
	readonly onDidChangeSources?: Event<ICustomizationMarketplaceSourcesChangeEvent>;
	query(options: ICustomizationMarketplaceQuery, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage>;
	/** Optional ordered editorial sections for queryless Browse. */
	getBrowseSections?(options: Pick<ICustomizationMarketplaceQuery, 'sourceIds'>, token: CancellationToken, onProgress?: (progress: ICustomizationMarketplaceBrowseSectionsProgress) => void): Promise<ICustomizationMarketplaceBrowseSections | undefined>;
	/** Optional renderer-owned recovery; not part of the catalog transport. */
	getSourceRecoveryAction?(sourceId: string): ICustomizationMarketplaceSourceRecoveryAction | undefined;
	/**
	 * The source that lists the plugins of a plugin marketplace that the harness of `sessionResource` configured,
	 * identified by its ID in that harness and its source. `undefined` when no source lists the marketplace on its
	 * own, for example because another source includes its plugins. Renderer-owned.
	 */
	getPluginMarketplaceSourceId?(sessionResource: URI, marketplace: { readonly id: string; readonly source: string }): string | undefined;
}

export interface ICustomizationMarketplaceQueryService {
	query(options: ICustomizationMarketplaceRequest, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage>;
}

interface IMarketplaceSourceState {
	cursor?: string;
	total?: number;
	items: ICustomizationMarketplaceSourceEntry[];
	cacheToken?: CancellationToken;
	error?: string;
	exhausted: boolean;
	lastScore: number;
	lastPriority: number;
}

interface IMarketplaceContinuation {
	readonly query: string;
	readonly mediaType?: CustomizationMarketplaceMediaType;
	readonly pageSize: number;
	readonly sourceIds: readonly string[];
	readonly states: readonly IMarketplaceSourceState[];
	readonly nextSourceIndex: number;
	readonly expiresAt: number;
}

interface IMarketplaceBrowseCacheEntry {
	readonly page: ICustomizationMarketplaceSourcePage;
	readonly expiresAt: number;
}

function selectMarketplaceItem(
	states: readonly IMarketplaceSourceState[],
	sources: readonly ICustomizationMarketplaceProvider[],
	query: string,
	initialSourceIndex: number,
): { readonly item: ICustomizationMarketplaceResource; readonly nextSourceIndex: number } | undefined {
	let selected = -1;
	for (let offset = 0; offset < states.length; offset++) {
		const index = (initialSourceIndex + offset) % states.length;
		const candidate = states[index].items[0];
		const current = selected < 0 ? undefined : states[selected].items[0];
		const score = query ? candidate?.score ?? 0 : 0;
		const currentScore = query ? current?.score ?? 0 : 0;
		if (candidate && (!current || score > currentScore ||
			(score === currentScore && (candidate.priority ?? 0) > (current.priority ?? 0)))) {
			selected = index;
		}
	}
	if (selected < 0) {
		return undefined;
	}
	const { priority: _priority, ...item } = states[selected].items.shift()!;
	return {
		item: { ...item, sourceId: sources[selected].sourceId ?? sources[selected].id },
		nextSourceIndex: (selected + 1) % states.length,
	};
}

function createMarketplacePage(
	states: readonly IMarketplaceSourceState[],
	sources: readonly ICustomizationMarketplaceProvider[],
	query: string,
	pageSize: number,
	initialSourceIndex: number,
): { readonly page: ICustomizationMarketplacePage; readonly nextSourceIndex: number } {
	const items: ICustomizationMarketplaceResource[] = [];
	let nextSourceIndex = initialSourceIndex;
	while (items.length < pageSize) {
		const selected = selectMarketplaceItem(states, sources, query, nextSourceIndex);
		if (!selected) {
			break;
		}
		items.push(selected.item);
		nextSourceIndex = selected.nextSourceIndex;
	}
	const sourceErrorMessages = new Map<string, string[]>();
	for (let index = 0; index < states.length; index++) {
		const error = states[index].error;
		if (error !== undefined) {
			const sourceId = sources[index].sourceId ?? sources[index].id;
			const messages = sourceErrorMessages.get(sourceId) ?? [];
			if (!messages.includes(error)) {
				messages.push(error);
			}
			sourceErrorMessages.set(sourceId, messages);
		}
	}
	const sourceErrors = [...sourceErrorMessages].map(([sourceId, messages]) => ({ sourceId, message: messages.join('; ') }));
	return {
		page: {
			items,
			total: !sourceErrors.length && states.every(state => state.total !== undefined) ? states.reduce((total, state) => total + state.total!, 0) : undefined,
			...(sourceErrors.length ? { sourceErrors } : {}),
		},
		nextSourceIndex,
	};
}

export class CustomizationMarketplaceService implements ICustomizationMarketplaceQueryService {

	private readonly continuations = new LRUCache<string, IMarketplaceContinuation>(maxContinuations);
	private readonly browseCache = new LRUCache<string, IMarketplaceBrowseCacheEntry>(maxBrowseCacheEntries);
	private readonly prioritizedProviderIndexes: ReadonlyMap<string, number>;

	constructor(
		private readonly sources: readonly ICustomizationMarketplaceProvider[],
		prioritizedProviderIds: readonly string[] = [],
	) {
		if (sources.some(source => !source.id || source.sourceId === '') || new Set(sources.map(source => source.id)).size !== sources.length) {
			throw new Error('Marketplace sources must have unique, nonempty identifiers.');
		}
		if (new Set(prioritizedProviderIds).size !== prioritizedProviderIds.length || prioritizedProviderIds.some(id => !sources.some(source => source.id === id))) {
			throw new Error('Prioritized marketplace providers must have unique registered identifiers.');
		}
		this.prioritizedProviderIndexes = new Map(prioritizedProviderIds.map((id, index) => [id, index]));
	}

	/** Clears cached Browse pages for the given sources, or for every source when `sourceIds` is undefined. */
	clearBrowseCache(sourceIds?: readonly string[]): void {
		if (!sourceIds) {
			this.browseCache.clear();
			return;
		}
		const providerIds = new Set(this.sources.filter(source => sourceIds.includes(source.sourceId ?? source.id)).map(source => source.id));
		for (const [key] of [...this.browseCache]) {
			const [providerId] = JSON.parse(key) as [string];
			if (providerIds.has(providerId)) {
				this.browseCache.delete(key);
			}
		}
	}

	async query(options: ICustomizationMarketplaceRequest, token: CancellationToken, onProgress?: CustomizationMarketplaceQueryProgressCallback): Promise<ICustomizationMarketplacePage> {
		if (token.isCancellationRequested || options.sourceIds.length === 0) {
			throw new CancellationError();
		}
		const requestedSourceIds = new Set(options.sourceIds);
		const sources = this.sources.filter(source => requestedSourceIds.has(source.sourceId ?? source.id));
		const providerQueryIndexes = sources
			.map((_, index) => index)
			.sort((first, second) =>
				(this.prioritizedProviderIndexes.get(sources[first].id) ?? Number.MAX_SAFE_INTEGER) -
				(this.prioritizedProviderIndexes.get(sources[second].id) ?? Number.MAX_SAFE_INTEGER) ||
				first - second);
		const selectedSourceIds = new Set(sources.map(source => source.sourceId ?? source.id));
		const query = options.query?.trim() ?? '';
		const requestedPageSize = options.pageSize ?? defaultPageSize;
		if (requestedSourceIds.size !== options.sourceIds.length || selectedSourceIds.size !== requestedSourceIds.size ||
			[...requestedSourceIds].some(sourceId => !selectedSourceIds.has(sourceId)) ||
			query.length > maxQueryLength || !Number.isSafeInteger(requestedPageSize) || requestedPageSize <= 0 ||
			(options.mediaType !== undefined && !Object.values(CustomizationMarketplaceMediaType).includes(options.mediaType))) {
			throw new Error(localize('customizationMarketplace.invalidQuery', "The marketplace query is invalid."));
		}
		const pageSize = Math.min(requestedPageSize, maxPageSize);
		for (const [key, value] of [...this.continuations]) {
			if (value.expiresAt <= Date.now()) {
				this.continuations.delete(key);
			}
		}
		const continuation = options.cursor && this.continuations.get(options.cursor.token);
		if (options.cursor && (!continuation || continuation.query !== query || continuation.mediaType !== options.mediaType || continuation.pageSize !== pageSize ||
			continuation.sourceIds.length !== sources.length || continuation.sourceIds.some((id, index) => id !== sources[index].id) ||
			continuation.states.some(state => state.cacheToken?.isCancellationRequested))) {
			throw new Error(localize('customizationMarketplace.invalidCursor', "The marketplace page is invalid. Start a new search."));
		}
		const states: IMarketplaceSourceState[] = continuation
			? continuation.states.map(state => ({ ...state, items: [...state.items] }))
			: sources.map(() => ({ items: [], exhausted: false, lastScore: maxRelevanceScore, lastPriority: maxFeedPriority }));
		let nextSourceIndex = continuation?.nextSourceIndex ?? 0;
		const browseCacheKeys = !continuation && !query
			? sources.map(source => JSON.stringify([source.id, options.mediaType ?? null, pageSize]))
			: undefined;
		const cachedPages = browseCacheKeys?.map(key => {
			const cached = this.browseCache.get(key);
			if (!cached || cached.expiresAt <= Date.now() || cached.page.cacheToken?.isCancellationRequested) {
				if (cached) {
					this.browseCache.delete(key);
				}
				return undefined;
			}
			return cached.page;
		});
		const completedProviderIndexes = new Set<number>();
		const sourceIds = [...new Set(sources.map(source => source.sourceId ?? source.id))];
		const cachedSourceIds = sourceIds.filter(sourceId => sources.every((source, index) =>
			(source.sourceId ?? source.id) !== sourceId || cachedPages?.[index] !== undefined));
		const emitProgress = () => {
			if (!onProgress || token.isCancellationRequested) {
				return;
			}
			const previewStates = states.map((state, index): IMarketplaceSourceState => {
				const page = completedProviderIndexes.has(index) ? undefined : cachedPages?.[index];
				return page ? {
					cursor: page.nextCursor,
					total: page.total,
					items: [...page.items],
					cacheToken: page.cacheToken,
					error: page.error ?? page.warning,
					exhausted: true,
					lastScore: maxRelevanceScore,
					lastPriority: maxFeedPriority,
				} : { ...state, items: [...state.items] };
			});
			const completedSourceIds = sourceIds.filter(sourceId => sources.every((source, index) =>
				(source.sourceId ?? source.id) !== sourceId || completedProviderIndexes.has(index)));
			onProgress({
				page: createMarketplacePage(previewStates, sources, query, pageSize, nextSourceIndex).page,
				completedSourceIds,
				cachedSourceIds,
				totalSourceCount: sourceIds.length,
			});
		};
		if (cachedSourceIds.length) {
			emitProgress();
		}
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource(token));
		try {
			const items: ICustomizationMarketplaceResource[] = [];
			while (items.length < pageSize) {
				await raceCancellationError(Promise.all(providerQueryIndexes.map(async index => {
					const state = states[index];
					if (state.items.length || state.exhausted) {
						return;
					}
					const isInitialPage = state.cursor === undefined;
					let page: ICustomizationMarketplaceSourcePage;
					try {
						page = await sources[index].query({ query, mediaType: options.mediaType, pageSize, cursor: state.cursor }, cancellation.token);
					} catch (error) {
						if (isCancellationError(error) || cancellation.token.isCancellationRequested) {
							throw new CancellationError();
						}
						state.error = getErrorMessage(error);
						state.exhausted = true;
						completedProviderIndexes.add(index);
						emitProgress();
						return;
					}
					if (state.cacheToken?.isCancellationRequested || page.cacheToken?.isCancellationRequested ||
						(state.cursor !== undefined && state.cacheToken !== page.cacheToken)) {
						throw new Error(localize('customizationMarketplace.invalidCursor', "The marketplace page is invalid. Start a new search."));
					}
					if (page.items.length > pageSize ||
						(page.total !== undefined && (!Number.isSafeInteger(page.total) || page.total < page.items.length)) ||
						(page.nextCursor !== undefined && (!page.nextCursor || page.nextCursor === state.cursor || !page.items.length))) {
						throw new Error(localize('customizationMarketplace.invalidSourcePage', "The marketplace source '{0}' returned an invalid page.", sources[index].id));
					}
					let lastScore = state.lastScore;
					let lastPriority = state.lastPriority;
					for (const item of page.items) {
						const score = item.score ?? 0;
						const priority = item.priority ?? 0;
						if ((item.score !== undefined && !Number.isFinite(item.score)) || score < 0 || score > maxRelevanceScore || (query && score > lastScore)) {
							throw new Error(localize('customizationMarketplace.invalidSourceScore', "The marketplace source '{0}' returned invalid relevance ordering.", sources[index].id));
						}
						if (!Number.isSafeInteger(priority) || priority < 0 || priority > maxFeedPriority ||
							(query ? score === lastScore && priority > lastPriority : priority > lastPriority)) {
							throw new Error(localize('customizationMarketplace.invalidSourcePriority', "The marketplace source '{0}' returned invalid priority ordering.", sources[index].id));
						}
						lastScore = score;
						lastPriority = priority;
					}
					state.items = [...page.items];
					state.cacheToken = page.cacheToken;
					state.cursor = page.nextCursor;
					state.total = page.total;
					state.error = page.error ?? state.error ?? page.warning;
					state.exhausted = page.error !== undefined || page.nextCursor === undefined;
					state.lastScore = lastScore;
					state.lastPriority = lastPriority;
					if (browseCacheKeys && isInitialPage && page.error === undefined && !page.cacheToken?.isCancellationRequested) {
						this.browseCache.set(browseCacheKeys[index], { page, expiresAt: Date.now() + browseCacheLifetimeMs });
					}
					completedProviderIndexes.add(index);
					emitProgress();
				})), cancellation.token);

				if (states.some(state => state.cacheToken?.isCancellationRequested)) {
					throw new Error(localize('customizationMarketplace.invalidCursor', "The marketplace page is invalid. Start a new search."));
				}
				const selected = selectMarketplaceItem(states, sources, query, nextSourceIndex);
				if (!selected) {
					break;
				}
				items.push(selected.item);
				nextSourceIndex = selected.nextSourceIndex;
			}
			let nextCursor: ICustomizationMarketplaceCursor | undefined;
			if (states.some(state => state.items.length || !state.exhausted)) {
				nextCursor = { token: generateUuid() };
				this.continuations.set(nextCursor.token, {
					query, mediaType: options.mediaType, pageSize, sourceIds: sources.map(source => source.id),
					states, nextSourceIndex, expiresAt: Date.now() + continuationLifetimeMs,
				});
			}
			const finalPage = createMarketplacePage(states.map(state => ({ ...state, items: [] })), sources, query, 0, nextSourceIndex).page;
			return {
				items,
				total: finalPage.total,
				nextCursor,
				...(finalPage.sourceErrors ? { sourceErrors: finalPage.sourceErrors } : {}),
			};
		} finally {
			cancellation.cancel();
			store.dispose();
		}
	}
}
