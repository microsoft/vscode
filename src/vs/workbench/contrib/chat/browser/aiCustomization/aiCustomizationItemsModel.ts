/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { autorun, constObservable, derived, IObservable, ISettableObservable, observableValue, transaction, waitForState } from '../../../../../base/common/observable.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IAICustomizationWorkspaceService, AICustomizationManagementSection } from '../../common/aiCustomizationWorkspaceService.js';
import { CustomizationHarnessServiceBase, ICustomizationHarnessService, ICustomizationItem, ICustomizationSectionNotice, IHarnessDescriptor, isPluginCustomizationItem, isSyncedFromClientCustomizationItem } from '../../common/customizationHarnessService.js';
import { ICustomizationPlugin } from '../../common/customizationHarness/customizationPluginOperations.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { IAgentPluginService } from '../../common/plugins/agentPluginService.js';
import { PromptsType } from '../../common/promptSyntax/promptTypes.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { isContributionEnabled } from '../../common/enablement.js';
import { AICustomizationItemNormalizer, EmptyItemProviderItemSource, IAICustomizationItemSource, IAICustomizationListItem, ItemProviderItemSource, PureItemProviderItemSource } from './aiCustomizationItemSource.js';
import { PromptsServiceCustomizationItemProvider } from './promptsServiceCustomizationItemProvider.js';
import { markLocalFormatHookItems } from './localFormatHooks.js';
import { URI } from '../../../../../base/common/uri.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { isAgentHostTarget } from '../agentSessions/agentSessions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';


/**
 * The set of sections whose items are sourced from the customization
 * harness pipeline (extension-contributed providers, sync providers,
 * and the prompts-service fallback). McpServers / Models have their
 * own dedicated services and are not modeled here. Plugins keep a
 * dedicated count observable because remote harnesses can contribute
 * plugin rows through the same provider pipeline.
 */
export const ITEMS_MODEL_SECTIONS = [
	AICustomizationManagementSection.Agents,
	AICustomizationManagementSection.Skills,
	AICustomizationManagementSection.Instructions,
	AICustomizationManagementSection.Prompts,
	AICustomizationManagementSection.Hooks,
] as const;

export type ItemsModelSection = typeof ITEMS_MODEL_SECTIONS[number];

export const IAICustomizationItemsModel = createDecorator<IAICustomizationItemsModel>('aiCustomizationItemsModel');

/** The name the Plugins section shows for a harness's plugin. An empty label falls back to the plugin's folder name. */
export function getHarnessPluginDisplayName(plugin: ICustomizationPlugin): string {
	return plugin.label || (plugin.contentUri ? basename(plugin.contentUri) : plugin.id);
}

/**
 * Splits the plugins a harness reports for the session into those VS Code provides to the session (`client`) and
 * those the harness reports itself (`host`). Leaves out the harness's installed plugins, which the Plugins section
 * lists with their own rows.
 */
export function partitionSessionPlugins(installed: readonly ICustomizationPlugin[], sessionPlugins: readonly ICustomizationItem[]): { readonly host: ICustomizationItem[]; readonly client: ICustomizationItem[] } {
	const installedUris = installed.flatMap(plugin => plugin.contentUri ? [plugin.contentUri] : []);
	const installedNames = new Set(installed.map(plugin => getHarnessPluginDisplayName(plugin).toLowerCase()));
	const client = sessionPlugins.filter(item => isSyncedFromClientCustomizationItem(item));
	const host = sessionPlugins.filter(item => !isSyncedFromClientCustomizationItem(item)
		&& !installedUris.some(uri => isEqual(uri, item.uri))
		&& (!item.name || !installedNames.has(item.name.toLowerCase())));
	return { host, client };
}

/**
 * Single source of truth for the items rendered by the AI Customizations
 * editor and observed by sidebar surfaces (counts/badges).
 *
 * The model owns the per-active-harness item source
 * cache and exposes the unfiltered, normalized list of items per section.
 * Both the editor and any sidebar surface read from these observables so
 * there is exactly one discovery path for customizations.
 */
export interface IAICustomizationItemsModel {
	readonly _serviceBrand: undefined;
	/** Creates a disposable model for a chat without changing the window's active harness. */
	createSessionModel(sessionResource: URI): IDisposable & { readonly model: IAICustomizationItemsModel };

	/**
	 * Returns an observable of the unfiltered, normalized list items for the
	 * given prompts-based section under the currently active harness.
	 */
	getItems(section: ItemsModelSection): IObservable<readonly IAICustomizationListItem[]>;

	/**
	 * Returns an observable of the messages the active harness reports about the given
	 * section as a whole, such as files that failed to load. Fetched with the section's items.
	 */
	getSectionNotices(section: ItemsModelSection): IObservable<readonly ICustomizationSectionNotice[]>;

	/**
	 * Returns the live item source for the active harness.
	 * Editor consumers may need this to access provider-level affordances
	 * (e.g. debug reporting). The returned source is reused across the
	 * lifetime of the active descriptor.
	 */
	getActiveItemSource(): IAICustomizationItemSource;

	/**
	 * Returns an observable of the effectively enabled item count for the given section.
	 */
	getCount(section: ItemsModelSection): IObservable<number>;

	/**
	 * Returns an observable of the effectively enabled Plugins section count: the active harness's installed
	 * plugins plus the other plugins it reports for the session, counted the way the Plugins section lists them.
	 */
	getPluginCount(): IObservable<number>;

	/**
	 * Resolves once the most recent fetch for `section` has settled. Useful for
	 * consumers that need a baseline, including when a newer fetch supersedes one in progress.
	 * Calling this also marks the section as observed (i.e. starts a fetch if
	 * none has been kicked off yet).
	 */
	whenSectionLoaded(section: ItemsModelSection | typeof AICustomizationManagementSection.Plugins): Promise<void>;
}

export class AICustomizationItemsModel extends Disposable implements IAICustomizationItemsModel {
	declare readonly _serviceBrand: undefined;

	private readonly itemNormalizer: AICustomizationItemNormalizer;

	/**
	 * Cached source per active descriptor. Keyed by descriptor reference (not id) so that
	 * an external harness re-registering under the same id (e.g. extension reload) gets a
	 * fresh source bound to the new provider. Pruned when its descriptor is no longer
	 * present in `availableHarnesses`.
	 */
	private readonly sourceCache = this._register(new MutableDisposable<IAICustomizationItemSource>());
	/** The descriptor bound to `sourceCache`'s current source, used to detect a late-registering harness. */
	private sourceDescriptor: IHarnessDescriptor | undefined;
	private pendingRefetchSource: IAICustomizationItemSource | undefined;
	private readonly refetchObservedScheduler = this._register(new RunOnceScheduler(() => {
		const source = this.pendingRefetchSource;
		this.pendingRefetchSource = undefined;
		if (!source || this._store.isDisposed) {
			return;
		}
		this.refetchObserved(source);
	}, 0));

	private readonly perSectionSource = new Map<ItemsModelSection, ISettableObservable<readonly IAICustomizationListItem[]>>();
	private readonly perSection = new Map<ItemsModelSection, IObservable<readonly IAICustomizationListItem[]>>();
	private readonly perSectionNotices = new Map<ItemsModelSection, ISettableObservable<readonly ICustomizationSectionNotice[]>>();
	private readonly perSectionCount = new Map<ItemsModelSection, IObservable<number>>();
	private readonly fetchSeq = new Map<ItemsModelSection, number>();
	/** Promise of the most recent fetch per section (resolves regardless of stale-discard). */
	private readonly perSectionPending = new Map<ItemsModelSection, Promise<void>>();
	/** The plugins the active harness has installed, or `undefined` when it doesn't manage plugins. */
	private readonly harnessPlugins = derived(this, reader => this.harnessService.activeOperations.read(reader)?.plugins.read(reader)?.plugins.read(reader));
	private readonly sessionPlugins = observableValue<readonly ICustomizationItem[]>('aiCustomizationSessionPlugins', []);
	private readonly pluginCount = derived(this, reader => {
		const installed = this.harnessPlugins.read(reader)?.items ?? [];
		const { host, client } = partitionSessionPlugins(installed, this.sessionPlugins.read(reader));
		return installed.filter(plugin => plugin.enablement.effective).length
			+ [...host, ...client].filter(item => item.enabled !== false).length;
	});
	private pluginCountObserved = false;
	private pluginFetchSeq = 0;
	private pluginPending: Promise<void> = Promise.resolve();
	/** Cancelled when the model is disposed. */
	private readonly lifetime = new CancellationTokenSource();
	/**
	 * Sections that have been observed at least once. The model only fetches on
	 * demand: first `getItems`/`getCount` for a section triggers an initial fetch,
	 * and subsequent harness/source/workspace change events refetch only sections
	 * that have already been read. This avoids 5x provider enumeration on startup.
	 */
	private readonly observedSections = new Set<ItemsModelSection>();

	constructor(
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@IPromptsService private readonly promptsService: IPromptsService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@ILabelService labelService: ILabelService,
		@IAgentPluginService private readonly agentPluginService: IAgentPluginService,
		@IProductService productService: IProductService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@ILogService private readonly logService: ILogService,
		@ICustomizationMarketplaceInstallService private readonly marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super();

		this._register(toDisposable(() => this.lifetime.dispose(true)));
		this.itemNormalizer = new AICustomizationItemNormalizer(labelService, productService);

		for (const section of ITEMS_MODEL_SECTIONS) {
			const sourceItems = observableValue<readonly IAICustomizationListItem[]>(`aiCustomizationItems:${section}`, []);
			const items = section === AICustomizationManagementSection.Skills ? derived(reader => {
				const marketplaceInstallations = this.marketplaceInstallService.installations.read(reader);
				return sourceItems.read(reader).map(item => {
					const marketplace = marketplaceInstallations.findByTarget({ kind: 'skill', uri: item.uri });
					return marketplace ? { ...item, marketplace } : item;
				});
			}) : sourceItems;
			this.perSectionSource.set(section, sourceItems);
			this.perSectionNotices.set(section, observableValue<readonly ICustomizationSectionNotice[]>(`aiCustomizationSectionNotices:${section}`, []));
			this.perSection.set(section, items);
			this.perSectionCount.set(section, derived(reader => {
				const pluginEnablement = new ResourceMap<boolean>();
				for (const plugin of this.agentPluginService.plugins.read(reader)) {
					pluginEnablement.set(plugin.uri, isContributionEnabled(plugin.enablement.read(reader)));
				}
				return items.read(reader).filter(item => !item.disabled && (!item.pluginUri || pluginEnablement.get(item.pluginUri) !== false)).length;
			}));
			this.fetchSeq.set(section, 0);
		}

		// Re-bind to the active source whenever the active harness or the set of available
		// harnesses changes (a new external provider may have registered for the already-
		// active id), prune the source cache, and refetch any observed sections.
		const sourceChangeListener = this._register(new MutableDisposable());
		let currentSource: IAICustomizationItemSource | undefined;
		this._register(autorun(reader => {
			const activeSessionResource = this.harnessService.activeSessionResource.read(reader);
			const availableHarnesses = this.harnessService.availableHarnesses.read(reader);
			const descriptor = availableHarnesses.find(harness => harness.id === getChatSessionType(activeSessionResource));
			const source = this.getOrCreateSource(activeSessionResource, descriptor);
			if (source === currentSource) {
				return;
			}
			currentSource = source;
			sourceChangeListener.value = source.onDidAICustomizationItemsChange(() => {
				this.scheduleRefetchObserved(source);
			});
			this.scheduleRefetchObserved(source);
		}));

		// Workspace folder changes / active project root changes affect the items the
		// prompts service surfaces (e.g. workspace vs. user classification).
		this._register(workspaceContextService.onDidChangeWorkspaceFolders(() => this.scheduleRefetchObserved(this.getActiveItemSource())));
		this._register(autorun(reader => {
			this.workspaceService.activeProjectRoot.read(reader);
			this.scheduleRefetchObserved(this.getActiveItemSource());
		}));
	}

	getItems(section: ItemsModelSection): IObservable<readonly IAICustomizationListItem[]> {
		this.markObserved(section);
		return this.perSection.get(section)!;
	}

	getSectionNotices(section: ItemsModelSection): IObservable<readonly ICustomizationSectionNotice[]> {
		this.markObserved(section);
		return this.perSectionNotices.get(section)!;
	}

	createSessionModel(sessionResource: URI): IDisposable & { readonly model: IAICustomizationItemsModel } {
		const store = new DisposableStore();
		try {
			const harness = store.add(new CustomizationHarnessServiceBase(this.harnessService.availableHarnesses.get(), getChatSessionType(sessionResource), this.promptsService, constObservable({ sessionResource })));
			const instantiationService = store.add(this.instantiationService.createChild(new ServiceCollection([ICustomizationHarnessService, harness])));
			const model = store.add(instantiationService.createInstance(AICustomizationItemsModel));
			return { model, dispose: () => store.dispose() };
		} catch (error) {
			store.dispose();
			throw error;
		}
	}

	getCount(section: ItemsModelSection): IObservable<number> {
		this.markObserved(section);
		return this.perSectionCount.get(section)!;
	}

	getPluginCount(): IObservable<number> {
		this.markPluginCountObserved();
		return this.pluginCount;
	}

	getActiveItemSource(): IAICustomizationItemSource {
		const activeSessionResource = this.harnessService.activeSessionResource.get();
		const descriptor = this.harnessService.findHarnessById(getChatSessionType(activeSessionResource));
		return this.getOrCreateSource(activeSessionResource, descriptor);
	}

	async whenSectionLoaded(section: ItemsModelSection | typeof AICustomizationManagementSection.Plugins): Promise<void> {
		this.flushPendingRefetch();
		const plugins = section === AICustomizationManagementSection.Plugins;
		if (plugins) {
			this.markPluginCountObserved();
		} else {
			this.markObserved(section);
		}
		const readPending = () => plugins ? this.pluginPending : this.perSectionPending.get(section);
		let pending: Promise<void> | undefined;
		do {
			pending = readPending();
			await Promise.all([pending, plugins ? this.whenHarnessPluginsResolved() : undefined]);
			this.flushPendingRefetch();
		} while (!this._store.isDisposed && pending !== readPending());
	}

	private flushPendingRefetch(): void {
		if (this.pendingRefetchSource) {
			const source = this.pendingRefetchSource;
			this.pendingRefetchSource = undefined;
			this.refetchObservedScheduler.cancel();
			if (!this._store.isDisposed) {
				this.refetchObserved(source);
			}
		}
	}

	private markObserved(section: ItemsModelSection): void {
		if (this.observedSections.has(section) || this._store.isDisposed) {
			return;
		}
		this.observedSections.add(section);
		this.refetchSection(section, this.getActiveItemSource());
	}

	private markPluginCountObserved(): void {
		if (this.pluginCountObserved || this._store.isDisposed) {
			return;
		}
		this.pluginCountObserved = true;
		// Keep the harness's operations acquired, so that reading the count with `get()` doesn't acquire and
		// immediately release them.
		this._register(autorun(reader => {
			this.harnessPlugins.read(reader);
		}));
		this.refetchPluginCount(this.getActiveItemSource());
	}

	private async whenHarnessPluginsResolved(): Promise<void> {
		try {
			await waitForState(this.harnessPlugins, inventory => !inventory || inventory.resolved || inventory.error !== undefined, undefined, this.lifetime.token);
		} catch {
			// The model was disposed before the harness reported its plugins.
		}
	}

	private getOrCreateSource(sessionResource: URI, descriptor: IHarnessDescriptor | undefined): IAICustomizationItemSource {
		const cached = this.sourceCache.value;
		if (cached && isEqual(sessionResource, cached.sessionResource) && descriptor === this.sourceDescriptor) {
			return cached;
		}
		const sessionType = getChatSessionType(sessionResource);

		const getItemSource = () => {
			if (!descriptor) {
				this.logService.warn(`No harness descriptor found for session type ${sessionType}`);
				return new EmptyItemProviderItemSource(sessionResource);
			}
			if (isAgentHostTarget(sessionType)) {
				if (!descriptor.itemProvider) {
					this.logService.warn(`Agent-host session type ${sessionType} has no item provider`);
					return new EmptyItemProviderItemSource(sessionResource);
				}
				return new PureItemProviderItemSource(sessionResource, descriptor.itemProvider, this.itemNormalizer);
			} else {
				const itemProvider = descriptor.itemProvider ?? this.instantiationService.createInstance(PromptsServiceCustomizationItemProvider);
				return new ItemProviderItemSource(
					sessionResource,
					itemProvider,
					this.promptsService,
					this.workspaceService,
					this.fileService,
					this.pathService,
					this.itemNormalizer,
				);
			}
		};
		const source = getItemSource();
		this.sourceDescriptor = descriptor;
		this.sourceCache.value = source;
		return source;
	}

	private scheduleRefetchObserved(source: IAICustomizationItemSource): void {
		this.pendingRefetchSource = source;
		this.refetchObservedScheduler.schedule();
	}

	private refetchObserved(source: IAICustomizationItemSource): void {
		for (const section of this.observedSections) {
			this.refetchSection(section, source);
		}
		if (this.pluginCountObserved) {
			this.refetchPluginCount(source);
		}
	}

	private refetchSection(section: ItemsModelSection, source: IAICustomizationItemSource): void {
		const seq = (this.fetchSeq.get(section) ?? 0) + 1;
		this.fetchSeq.set(section, seq);
		const promptType = sectionToPromptType(section);
		const observable = this.perSectionSource.get(section)!;
		const notices = this.perSectionNotices.get(section)!;
		const pending = Promise.all([
			source.fetchAICustomizationItems(promptType).then(items => promptType === PromptsType.hook
				? markLocalFormatHookItems(items, this.agentPluginService.plugins.get(), this.fileService)
				: items),
			source.fetchSectionNotices(promptType),
		]).then(([items, sectionNotices]) => {
			if (this._store.isDisposed) {
				return;
			}
			// Discard stale results (a newer fetch superseded this one).
			if (this.fetchSeq.get(section) !== seq) {
				return;
			}
			// Discard if the active source changed mid-fetch.
			if (this.getActiveItemSource() !== source) {
				return;
			}
			transaction(tx => {
				observable.set(items, tx);
				notices.set(sectionNotices, tx);
			});
		}, e => {
			if (this._store.isDisposed) {
				return;
			}
			onUnexpectedError(e);
		});
		this.perSectionPending.set(section, pending);
	}

	private refetchPluginCount(source: IAICustomizationItemSource): void {
		const seq = ++this.pluginFetchSeq;
		const pending = source.fetchProviderItems().then(items => items.filter(isPluginCustomizationItem));

		this.pluginPending = pending.then(plugins => {
			if (this._store.isDisposed) {
				return;
			}
			if (this.pluginFetchSeq !== seq) {
				return;
			}
			if (this.getActiveItemSource() !== source) {
				return;
			}
			this.sessionPlugins.set(plugins, undefined);
		}, e => {
			if (!this._store.isDisposed) {
				onUnexpectedError(e);
			}
		});
	}
}

function sectionToPromptType(section: ItemsModelSection): PromptsType {
	switch (section) {
		case AICustomizationManagementSection.Agents: return PromptsType.agent;
		case AICustomizationManagementSection.Skills: return PromptsType.skill;
		case AICustomizationManagementSection.Instructions: return PromptsType.instructions;
		case AICustomizationManagementSection.Hooks: return PromptsType.hook;
		case AICustomizationManagementSection.Prompts:
		default: return PromptsType.prompt;
	}
}

registerSingleton(IAICustomizationItemsModel, AICustomizationItemsModel, InstantiationType.Delayed);
