/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { Button, ButtonWithDropdown } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { jsonStringifyEquals } from '../../../../../base/common/equals.js';
import { Emitter } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { asTextOrError, IRequestService } from '../../../../../platform/request/common/request.js';
import { localize } from '../../../../../nls.js';
import { parseProviderMarketplaceReference } from '../../common/plugins/marketplaceReference.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { defaultButtonStyles, getButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { UninstallPluginAction } from '../agentPluginActions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename, dirname, isEqual, joinPath } from '../../../../../base/common/resources.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { AICustomizationManagementSection } from '../../common/aiCustomizationWorkspaceService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { IMarkdownRendererService, openLinkFromMarkdown } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { Action } from '../../../../../base/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import type { IContextMenuProvider } from '../../../../../base/browser/contextmenu.js';
import { AnchorAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { getTeamProvidedPluginTooltip, isTeamProvidedVisible, TeamProvidedTag } from './customizationTeamProvenance.js';
import { OrganizationManagedTag } from './customizationOrganizationPolicy.js';
import { autorun, derived, IObservable } from '../../../../../base/common/observable.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ICustomizationHarnessOperations } from '../../common/customizationHarness/customizationHarness.js';
import { ICustomizationInventory } from '../../common/customizationHarness/customizationHarnessTypes.js';
import { getMarketplacePluginName, ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginEntry, ICustomizationMarketplacePluginRecommendation } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations } from '../../common/customizationHarness/customizationPluginOperations.js';
import { ICustomizationHarnessService, ICustomizationItemAction } from '../../common/customizationHarnessService.js';
import { getHarnessPluginDisplayName } from './aiCustomizationItemsModel.js';
import { getHarnessPluginContentGroups, getHarnessPluginEnablementActions, getHarnessPluginOrganizationControl, getMarketplacePluginOrganizationControl, getMarketplacePluginRecommendationTooltip, getPluginInstallBlockedByOrganizationMessage, IHarnessMarketplacePluginItem, IHarnessPluginDetailInput, installHarnessMarketplacePlugin, isHarnessMarketplacePluginItem, isHarnessPluginDetailInput, isInstalledFromMarketplacePlugin, PluginDetailInput, waitForInstalledPlugin } from './customizationHarnessPlugins.js';

const $ = DOM.$;
const INSTALL_REGISTRATION_TIMEOUT = 10_000;
const emptyPluginContents: ICustomizationPluginContents = { agents: [], skills: [], commands: [], instructions: [], hooks: [], mcpServers: [], automations: [] };

/** Finds what a marketplace's query lists for the plugin named `pluginName`, or `undefined` when it doesn't list it. */
async function findMarketplacePluginEntry(operations: ICustomizationMarketplaceOperations, marketplaceId: string, pluginName: string, token: CancellationToken): Promise<ICustomizationMarketplacePluginEntry | undefined> {
	let cursor: string | undefined;
	do {
		const page = await operations.query(marketplaceId, { query: pluginName, cursor }, token);
		const entry = page.items.find(candidate => getMarketplacePluginName(candidate) === pluginName);
		if (entry) {
			return entry;
		}
		cursor = page.nextCursor !== cursor ? page.nextCursor : undefined;
	} while (cursor !== undefined && !token.isCancellationRequested);
	return undefined;
}

export interface IPluginReadme {
	readonly content: string;
	readonly baseUri: URI;
}

export class PluginReadmeRenderGuard {

	private generation = 0;

	begin(): number {
		return ++this.generation;
	}

	isCurrent(generation: number): boolean {
		return this.generation === generation;
	}
}

/**
 * Loads the README of the plugin `input` shows. An installed plugin's README is read from its content folder,
 * in whichever URI space its harness reports it. Resolves `undefined` when the plugin has no README.
 */
export async function loadPluginReadme(
	input: PluginDetailInput,
	fileService: Pick<IFileService, 'readFile'>,
	requestService: Pick<IRequestService, 'request'>,
): Promise<IPluginReadme | undefined> {
	if (isHarnessPluginDetailInput(input)) {
		const contentUri = input.plugin.contentUri;
		return contentUri ? readPluginReadmeFile(joinPath(contentUri, 'README.md'), fileService) : undefined;
	}
	const readmeUri = input.entry.readmeUri;
	if (!readmeUri) {
		return undefined;
	}
	if (readmeUri.scheme === Schemas.file || readmeUri.scheme === Schemas.vscodeRemote) {
		return readPluginReadmeFile(readmeUri, fileService);
	}
	if (readmeUri.scheme === Schemas.https) {
		let fetchedUri = readmeUri;
		const githubBlobMatch = readmeUri.toString().match(/^https:\/\/github\.com\/(?<owner>[^/]+)\/(?<repo>[^/]+)\/blob\/(?<rest>.+)$/);
		if (githubBlobMatch?.groups) {
			fetchedUri = URI.parse(`https://raw.githubusercontent.com/${githubBlobMatch.groups['owner']}/${githubBlobMatch.groups['repo']}/${githubBlobMatch.groups['rest']}`);
		}
		const context = await requestService.request({ type: 'GET', url: fetchedUri.toString(), callSite: 'aiCustomizationPluginDetail.fetchReadme' }, CancellationToken.None);
		return { content: await asTextOrError(context) ?? '', baseUri: readmeUri };
	}
	throw new Error(`Unsupported plugin README URI scheme: ${readmeUri.scheme}`);
}

async function readPluginReadmeFile(readmeUri: URI, fileService: Pick<IFileService, 'readFile'>): Promise<IPluginReadme | undefined> {
	try {
		const content = await fileService.readFile(readmeUri);
		return { content: content.value.toString(), baseUri: readmeUri };
	} catch (error) {
		if (error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
			return undefined;
		}
		throw error;
	}
}

export function resolvePluginSkillUri(reference: URI, skills: readonly { readonly uri: URI }[]): URI | undefined {
	const referenceRoot = basename(reference).toLowerCase() === 'skill.md' ? dirname(reference) : reference;
	let result: URI | undefined;
	for (const skill of skills) {
		const skillRoot = basename(skill.uri).toLowerCase() === 'skill.md' ? dirname(skill.uri) : skill.uri;
		if (!isEqual(reference, skill.uri) && !isEqual(referenceRoot, skillRoot)) {
			continue;
		}
		if (result && !isEqual(
			basename(result).toLowerCase() === 'skill.md' ? dirname(result) : result,
			skillRoot,
		)) {
			return undefined;
		}
		result = skill.uri;
	}
	return result;
}

/**
 * The skill of an installed plugin that a README link points to. Only an active plugin's skills can be opened.
 */
export function resolveInstalledPluginSkillLink(plugin: ICustomizationPlugin | undefined, link: string): URI | undefined {
	return plugin?.enablement.effective && plugin.contents
		? resolvePluginSkillUri(URI.parse(link), plugin.contents.skills.flatMap(skill => skill.uri ? [{ uri: skill.uri }] : []))
		: undefined;
}

/**
 * The status shown beside an installed plugin's name, or `undefined` while the plugin is active in the session.
 */
export function getInstalledPluginStatusLabel(plugin: ICustomizationPlugin): string | undefined {
	const { enablement } = plugin;
	if (enablement.effective) {
		return undefined;
	}
	if (enablement.organizationRequiredEnabled === false) {
		return localize('pluginBlockedByOrganization', "Blocked by Organization");
	}
	return enablement.workspace === false
		? localize('pluginDisabledWorkspace', "Disabled (Workspace)")
		: localize('pluginDisabled', "Disabled");
}

/**
 * Compact detail view for an agent plugin inside the AI Customizations management editor's
 * split-pane host. Renders identity, provenance, contribution summary, and description while
 * keeping management actions in the list/context-menu surfaces.
 */
export class EmbeddedAgentPluginDetail extends Disposable {

	private readonly _onDidRequestOpenSkill = this._register(new Emitter<URI>());
	readonly onDidRequestOpenSkill = this._onDidRequestOpenSkill.event;
	private readonly _onDidRequestOpenAgent = this._register(new Emitter<URI>());
	readonly onDidRequestOpenAgent = this._onDidRequestOpenAgent.event;
	private readonly _onDidRequestOpenSection = this._register(new Emitter<AICustomizationManagementSection>());
	readonly onDidRequestOpenSection = this._onDidRequestOpenSection.event;
	private readonly _onDidUninstall = this._register(new Emitter<void>());
	readonly onDidUninstall = this._onDidUninstall.event;
	private readonly _onDidBecomeUnavailable = this._register(new Emitter<void>());
	/** Fires when the shown installed plugin no longer belongs to the active session's harness, for example after the session changed. */
	readonly onDidBecomeUnavailable = this._onDidBecomeUnavailable.event;
	private readonly _onDidChangeContent = this._register(new Emitter<void>());
	readonly onDidChangeContent = this._onDidChangeContent.event;

	private readonly root: HTMLElement;
	private readonly headerEl: HTMLElement;
	private readonly leadingSlotEl: HTMLElement;
	private readonly nameRowEl: HTMLElement;
	private readonly nameEl: HTMLElement;
	private readonly statusBadgeEl: HTMLElement;
	private readonly recommendedBadgeEl: HTMLElement;
	private readonly managedTag: OrganizationManagedTag;
	private readonly teamTag: TeamProvidedTag;
	private readonly titleActionsEl: HTMLElement;
	private readonly descriptionEl: HTMLElement;
	private readonly sourceFactsEl: HTMLElement;
	private readonly factsEl: HTMLElement;
	private readonly contributionsEl: HTMLElement;
	private readonly contributionsListEl: HTMLElement;
	private readonly readmeEl: HTMLElement;
	private readonly readmeContentEl: HTMLElement;
	private readonly emptyEl: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	private readonly titleActionDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly contributionDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly copyStateReset = this._register(new MutableDisposable());
	private readonly narrowLayoutUpdate = this._register(new MutableDisposable());
	private readonly inputStateAutorun = this._register(new MutableDisposable());
	private readonly installWaitDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly contributionLoadDisposables = this._register(new MutableDisposable<DisposableStore>());

	private current: PluginDetailInput | undefined;
	/** The latest state the harness reports for {@link current} while it shows an installed plugin. */
	private installedPlugin: ICustomizationPlugin | undefined;
	/** The marketplace the installed plugin came from, as its harness lists it. */
	private installedPluginMarketplace: ICustomizationMarketplace | undefined;
	/** What the harness read on demand of the installed plugin's contents, which replaces what its inventory reports. */
	private installedPluginContentDetails: Pick<ICustomizationPluginContents, 'hooks' | 'automations'> | undefined;
	/** The input whose plugin this page is uninstalling, which its harness stops listing before the uninstall completes. */
	private uninstalling: IHarnessPluginDetailInput | undefined;
	/** The marketplace plugin this page is installing, which keeps what it shows until the install completes. */
	private installingMarketplacePlugin: IHarnessMarketplacePluginItem | undefined;
	private primaryActionButton: Button | undefined;
	private narrowLayout = false;
	private readonly readmeRenderGuard = new PluginReadmeRenderGuard();
	private pluginVersionRowEl: HTMLElement | undefined;
	private pluginVersionValueEl: HTMLElement | undefined;
	private pluginMarketplaceRowEl: HTMLElement | undefined;
	private pluginMarketplaceValueEl: HTMLElement | undefined;
	private pluginRepositoryRowEl: HTMLElement | undefined;
	private pluginRepositoryValueEl: HTMLElement | undefined;
	private readonly pluginProvenanceDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly factHoverGroupId = generateUuid();
	/** The customization operations of the active harness. */
	private readonly activeHarnessOperations: IObservable<ICustomizationHarnessOperations | undefined>;
	/** The plugin operations of the active harness. */
	private readonly activePluginOperations: IObservable<ICustomizationPluginOperations | undefined>;

	constructor(
		parent: HTMLElement,
		@ILabelService private readonly labelService: ILabelService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IOpenerService private readonly openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService private readonly hoverService: IHoverService,
		@IFileService private readonly fileService: IFileService,
		@IRequestService private readonly requestService: IRequestService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@ILogService private readonly logService: ILogService,
		@ICustomizationHarnessService harnessService: ICustomizationHarnessService,
	) {
		super();
		this.activeHarnessOperations = harnessService.activeOperations;
		this.activePluginOperations = derived(this, reader => this.activeHarnessOperations.read(reader)?.plugins.read(reader));

		this.root = DOM.append(parent, $('.ai-customization-embedded-detail.embedded-plugin-detail'));
		const targetWindow = DOM.getWindow(this.root);
		const resizeObserver = this._register(new DOM.DisposableResizeObserver(
			'EmbeddedAgentPluginDetail',
			() => {
				const narrow = this.root.offsetWidth < 520;
				if (this.narrowLayout !== narrow) {
					this.narrowLayoutUpdate.value = DOM.scheduleAtNextAnimationFrame(targetWindow, () => this.updateNarrowLayout(narrow));
				}
			},
			targetWindow,
		));
		this._register(resizeObserver.observe(this.root));

		this.headerEl = DOM.append(this.root, $('.embedded-detail-header'));
		// Slot at the start of the header for callers to append leading chrome
		// (e.g. a back button) without reaching into private DOM structure.
		this.leadingSlotEl = DOM.append(this.headerEl, $('.embedded-detail-leading-slot'));
		const headerText = DOM.append(this.headerEl, $('.embedded-detail-header-text'));
		this.nameRowEl = DOM.append(headerText, $('.embedded-detail-name-row'));
		this.nameEl = DOM.append(this.nameRowEl, $('h2.embedded-detail-name'));
		this.nameEl.setAttribute('role', 'heading');
		this.statusBadgeEl = DOM.append(this.nameRowEl, $('.inline-badge.embedded-detail-status-badge'));
		this.recommendedBadgeEl = DOM.append(this.nameRowEl, $('.inline-badge.plugin-recommended-badge'));
		this.recommendedBadgeEl.textContent = localize('pluginDetailRecommendedBadge', "Recommended");
		this.recommendedBadgeEl.style.display = 'none';
		// Focusable, so keyboard users can show who recommends the plugin.
		this.recommendedBadgeEl.tabIndex = 0;
		this.recommendedBadgeEl.setAttribute('role', 'button');
		this.managedTag = this._register(new OrganizationManagedTag(this.nameRowEl, this.hoverService));
		this.teamTag = this._register(new TeamProvidedTag(this.nameRowEl, this.hoverService));
		this.titleActionsEl = DOM.append(this.headerEl, $('.embedded-detail-title-actions'));

		this.descriptionEl = DOM.append(this.root, $('.embedded-detail-description'));

		this.sourceFactsEl = DOM.append(this.root, $('.embedded-detail-section.plugin-detail-source-facts'));
		const sourceFactsTitle = DOM.append(this.sourceFactsEl, $('h3.embedded-detail-section-title'));
		sourceFactsTitle.textContent = localize('pluginSourceFactsTitle', "Details");
		this.factsEl = DOM.append(this.sourceFactsEl, $('.embedded-detail-facts.plugin-detail-flat-list'));

		this.contributionsEl = DOM.append(this.root, $('.embedded-detail-section.plugin-detail-contributions'));
		const contributionsTitle = DOM.append(this.contributionsEl, $('h3.embedded-detail-section-title'));
		contributionsTitle.textContent = localize('pluginContributionsTitle', "Contains");
		this.contributionsListEl = DOM.append(this.contributionsEl, $('.embedded-detail-chip-list.plugin-detail-flat-list'));
		this.readmeEl = DOM.append(this.root, $('.embedded-detail-section.plugin-detail-readme'));
		const readmeTitle = DOM.append(this.readmeEl, $('h3.plugin-detail-contribution-group-title'));
		const readmeLabel = DOM.append(readmeTitle, $('span.plugin-detail-contribution-title-label'));
		readmeLabel.textContent = localize('pluginReadmeTitle', "Plugin README");
		this.readmeContentEl = DOM.append(this.readmeEl, $('.plugin-detail-readme-content'));

		this.emptyEl = DOM.append(this.root, $('.embedded-detail-empty'));
		this.emptyEl.textContent = localize('pluginDetailEmpty', "No plugin selected.");

	}

	private updateNarrowLayout(narrow: boolean): void {
		if (this.narrowLayout === narrow) {
			return;
		}
		this.narrowLayout = narrow;
		this.root.classList.toggle('narrow-layout', narrow);
		this._onDidChangeContent.fire();
	}

	get element(): HTMLElement {
		return this.root;
	}

	get headerElement(): HTMLElement {
		return this.headerEl;
	}

	/**
	 * Header slot reserved for leading chrome (e.g. a back button).
	 * Prefer this over reaching into the header element directly.
	 */
	get leadingSlot(): HTMLElement {
		return this.leadingSlotEl;
	}

	/** The header's primary (non-secondary) action, if one is shown. */
	get primaryAction(): Button | undefined {
		return this.primaryActionButton;
	}

	/**
	 * Shows `input`. An installed plugin follows what its harness reports about it, such as its enablement and
	 * contents, for as long as the harness lists it and remains the active session's harness. A marketplace plugin
	 * is shown for as long as the harness whose marketplace listed it remains the active session's harness and lists
	 * the marketplace, and follows what the harness lists for it whenever the harness reports a new marketplace
	 * inventory.
	 */
	setInput(input: PluginDetailInput): void {
		this.installWaitDisposables.clear();
		this.contributionLoadDisposables.clear();
		this.current = input;
		this.installedPlugin = undefined;
		this.installedPluginMarketplace = undefined;
		this.installedPluginContentDetails = undefined;
		if (isHarnessMarketplacePluginItem(input)) {
			const store = new DisposableStore();
			const refresh = store.add(new MutableDisposable());
			let inventory: ICustomizationInventory<ICustomizationMarketplace> | undefined;
			store.add(autorun(reader => {
				if (this.activeHarnessOperations.read(reader) !== input.harnessOperations) {
					this._onDidBecomeUnavailable.fire();
					return;
				}
				// The page shows a query result, which stays valid until the harness reports a new marketplace inventory.
				const operations = input.harnessOperations.marketplaces.read(reader);
				const next = operations?.marketplaces.read(reader);
				if (!operations || !next?.resolved || next === inventory) {
					return;
				}
				const previous = inventory;
				inventory = next;
				if (previous) {
					const cts = new CancellationTokenSource();
					refresh.value = toDisposable(() => cts.dispose(true));
					void this.refreshMarketplacePlugin(input, operations, next, cts.token);
				}
			}));
			this.inputStateAutorun.value = store;
			if (this.current === input) {
				this.renderItem();
			}
			return;
		}
		this.inputStateAutorun.value = autorun(reader => {
			if (this.activePluginOperations.read(reader) !== input.operations) {
				// The harness released the operations, which no longer change the plugin.
				this._onDidBecomeUnavailable.fire();
				return;
			}
			const inventory = input.operations.plugins.read(reader);
			const plugin = inventory.items.find(candidate => candidate.id === input.plugin.id);
			const marketplaceId = (plugin ?? input.plugin).marketplaceId;
			const marketplace = marketplaceId !== undefined
				? this.activeHarnessOperations.read(reader)?.marketplaces.read(reader)?.marketplaces.read(reader).items.find(candidate => candidate.id === marketplaceId)
				: undefined;
			if (this._store.isDisposed || this.current !== input) {
				return;
			}
			if (!plugin && inventory.resolved && this.uninstalling !== input) {
				// The plugin was uninstalled elsewhere.
				this._onDidBecomeUnavailable.fire();
				return;
			}
			const previous = this.installedPlugin;
			const previousMarketplace = this.installedPluginMarketplace;
			this.installedPluginMarketplace = marketplace;
			if (previous && (!plugin || plugin === previous) && marketplace === previousMarketplace) {
				return;
			}
			this.installedPlugin = plugin ?? previous ?? input.plugin;
			if (!previous || !isEqual(previous.contentUri, this.installedPlugin.contentUri)) {
				this.renderItem();
			} else {
				// What the page read of the plugin is out of date when the plugin's content changed, but not when only its
				// enablement did, or when the harness reports its contents for the first time.
				if (previous.version !== this.installedPlugin.version || previous.contents && !jsonStringifyEquals(previous.contents, this.installedPlugin.contents)) {
					this.loadInstalledPluginContentDetails(input, this.installedPlugin);
				}
				this.updateInstalledPlugin(input, this.installedPlugin);
			}
		});
	}

	clearInput(): void {
		this.installWaitDisposables.clear();
		this.contributionLoadDisposables.clear();
		this.current = undefined;
		this.installedPlugin = undefined;
		this.installedPluginMarketplace = undefined;
		this.installedPluginContentDetails = undefined;
		this.inputStateAutorun.clear();
		this.renderItem();
	}

	/**
	 * Shows what the harness now lists for the marketplace plugin of `input`, whose query result `inventory` made
	 * invalid. The page keeps what it shows while the plugin is being installed, or when the harness can't list it.
	 */
	private async refreshMarketplacePlugin(input: IHarnessMarketplacePluginItem, operations: ICustomizationMarketplaceOperations, inventory: ICustomizationInventory<ICustomizationMarketplace>, token: CancellationToken): Promise<void> {
		const marketplace = inventory.items.find(candidate => candidate.id === input.marketplace.id);
		if (!marketplace) {
			this._onDidBecomeUnavailable.fire();
			return;
		}
		let entry: ICustomizationMarketplacePluginEntry | undefined;
		try {
			entry = marketplace.available ? await findMarketplacePluginEntry(operations, marketplace.id, input.pluginName, token) : undefined;
		} catch (error) {
			if (!isCancellationError(error)) {
				this.logService.warn(`[EmbeddedAgentPluginDetail] Could not list the marketplace plugin '${input.pluginName}' again: ${getErrorMessage(error)}`);
			}
			return;
		}
		const shown = this.current;
		if (token.isCancellationRequested || !entry || !shown || !isHarnessMarketplacePluginItem(shown) || shown === this.installingMarketplacePlugin
			|| jsonStringifyEquals({ marketplace: shown.marketplace, entry: shown.entry }, { marketplace, entry })) {
			return;
		}
		const hadFocus = DOM.isAncestorOfActiveElement(this.root);
		this.current = { ...shown, marketplace, entry };
		this.renderItem();
		if (hadFocus && !DOM.isAncestorOfActiveElement(this.root)) {
			this.primaryActionButton?.focus();
		}
	}

	private renderItem(): void {
		const readmeRenderGeneration = this.readmeRenderGuard.begin();
		this.renderDisposables.clear();
		this.titleActionDisposables.clear();
		this.contributionDisposables.clear();
		this.pluginProvenanceDisposables.clear();
		this.pluginVersionRowEl = undefined;
		this.pluginVersionValueEl = undefined;
		this.pluginMarketplaceRowEl = undefined;
		this.pluginMarketplaceValueEl = undefined;
		this.pluginRepositoryRowEl = undefined;
		this.pluginRepositoryValueEl = undefined;
		const item = this.current;
		const hasItem = !!item;
		this.emptyEl.style.display = hasItem ? 'none' : '';
		this.root.classList.toggle('is-empty', !hasItem);
		DOM.clearNode(this.titleActionsEl);
		this.primaryActionButton = undefined;
		DOM.clearNode(this.factsEl);
		DOM.clearNode(this.contributionsListEl);
		DOM.clearNode(this.readmeContentEl);
		if (!item) {
			this.nameEl.textContent = '';
			this.updateStatusBadge(undefined);
			this.updateRecommendedBadge(undefined);
			this.managedTag.update(undefined);
			this.teamTag.update(undefined);
			this.descriptionEl.textContent = '';
			this.sourceFactsEl.style.display = 'none';
			this.contributionsEl.style.display = 'none';
			this.readmeEl.style.display = 'none';
			this._onDidChangeContent.fire();
			return;
		}

		this.sourceFactsEl.style.display = '';
		if (isHarnessPluginDetailInput(item)) {
			const plugin = this.installedPlugin ?? item.plugin;
			this.renderInstalledPluginHeader(item, plugin);
			this.appendPluginVersionFact(plugin.version);
			this.appendPluginProvenanceFacts(plugin);
			if (plugin.contentUri) {
				this.appendFact(this.factsEl, localize('pluginDetailLocation', "Location"), this.createLocationValue(plugin.contentUri));
			}
			this.loadInstalledPluginContentDetails(item, plugin);
			this.renderInstalledPluginContributions(plugin);
		} else {
			this.nameEl.textContent = item.entry.displayName;
			this.updateStatusBadge(undefined);
			this.updateRecommendedBadge(item.entry.recommendation);
			this.managedTag.update(getMarketplacePluginOrganizationControl(item.entry));
			this.teamTag.update(undefined);
			this.renderMarketplaceInstallAction(item);
			this.renderMarketplaceFacts(item);
			this.renderMarketplaceContributions(item);
			const description = item.entry.description.trim();
			this.descriptionEl.textContent = description || localize('pluginNoDescription', "No description provided.");
			this.descriptionEl.style.display = '';
		}
		this.renderReadme(item, readmeRenderGeneration);
		this._onDidChangeContent.fire();
	}

	/** Re-renders what can change while an installed plugin is shown, keeping its location and README. */
	private updateInstalledPlugin(input: IHarnessPluginDetailInput, plugin: ICustomizationPlugin): void {
		this.renderInstalledPluginHeader(input, plugin);
		this.updatePluginVersionFact(plugin.version);
		this.updatePluginProvenanceFacts(plugin);
		DOM.clearNode(this.contributionsListEl);
		this.renderInstalledPluginContributions(plugin);
		this._onDidChangeContent.fire();
	}

	private renderInstalledPluginHeader(input: IHarnessPluginDetailInput, plugin: ICustomizationPlugin): void {
		this.nameEl.textContent = getHarnessPluginDisplayName(plugin);
		this.updateStatusBadge(getInstalledPluginStatusLabel(plugin));
		this.updateRecommendedBadge(undefined);
		const organizationControl = getHarnessPluginOrganizationControl(plugin);
		this.managedTag.update(organizationControl);
		this.teamTag.update(isTeamProvidedVisible(plugin.teamProvided, organizationControl !== undefined) ? getTeamProvidedPluginTooltip() : undefined);
		const description = plugin.description?.trim() ?? '';
		this.descriptionEl.textContent = description;
		this.descriptionEl.style.display = description ? '' : 'none';
		this.renderInstalledPluginTitleActions(input, plugin);
	}

	private updateStatusBadge(label: string | undefined): void {
		this.statusBadgeEl.textContent = label ?? '';
		this.statusBadgeEl.style.display = label ? '' : 'none';
	}

	/** Shows who recommends a marketplace plugin. The hover lives until the next render. */
	private updateRecommendedBadge(recommendation: ICustomizationMarketplacePluginRecommendation | undefined): void {
		this.recommendedBadgeEl.style.display = recommendation ? '' : 'none';
		if (!recommendation) {
			this.recommendedBadgeEl.removeAttribute('aria-label');
			return;
		}
		const tooltip = getMarketplacePluginRecommendationTooltip(recommendation);
		this.recommendedBadgeEl.setAttribute('aria-label', tooltip);
		this.renderDisposables.add(this.hoverService.setupDelayedHover(this.recommendedBadgeEl, { content: tooltip, style: HoverStyle.Pointer }, { setupKeyboardEvents: true }));
	}

	private renderMarketplaceInstallAction(item: IHarnessMarketplacePluginItem): void {
		const installButton = this.renderDisposables.add(new Button(this.titleActionsEl, { ...defaultButtonStyles, ariaLabel: localize('installPluginAria', "Install {0}", item.entry.displayName) }));
		this.primaryActionButton = installButton;
		installButton.label = localize('install', "Install");
		if (item.entry.organizationRequiredEnabled === false) {
			installButton.enabled = false;
			installButton.setTitle(getPluginInstallBlockedByOrganizationMessage());
			installButton.setAriaLabel(localize('installPluginBlockedAria', "Install {0}. {1}", item.entry.displayName, getPluginInstallBlockedByOrganizationMessage()));
			return;
		}
		this.renderDisposables.add(installButton.onDidClick(async () => {
			installButton.label = localize('installing', "Installing...");
			installButton.enabled = false;
			this.installingMarketplacePlugin = item;
			try {
				const pluginId = await installHarnessMarketplacePlugin(item);
				if (this._store.isDisposed || this.current !== item) {
					return;
				}
				const waitDisposables = new DisposableStore();
				this.installWaitDisposables.value = waitDisposables;
				const waitCts = new CancellationTokenSource();
				waitDisposables.add({ dispose: () => waitCts.dispose(true) });
				waitDisposables.add(disposableTimeout(() => waitCts.cancel(), INSTALL_REGISTRATION_TIMEOUT));
				const installed = await waitForInstalledPlugin(
					item.harnessOperations.plugins,
					plugin => plugin.id === pluginId || isInstalledFromMarketplacePlugin(plugin, item),
					waitCts.token,
				);
				if (this.installWaitDisposables.value === waitDisposables) {
					this.installWaitDisposables.clear();
				}
				if (this._store.isDisposed || this.current !== item) {
					return;
				}
				if (installed) {
					installButton.label = localize('installed', "Installed");
					this.setInput(installed);
				} else {
					installButton.label = localize('install', "Install");
					installButton.enabled = true;
				}
			} catch (error) {
				this.installWaitDisposables.clear();
				if (this._store.isDisposed || this.current !== item) {
					return;
				}
				installButton.label = localize('install', "Install");
				installButton.enabled = true;
				if (!isCancellationError(error)) {
					this.notificationService.error(localize('pluginInstallFailed', "Unable to install plugin: {0}", getErrorMessage(error)));
				}
			} finally {
				if (this.installingMarketplacePlugin === item) {
					this.installingMarketplacePlugin = undefined;
				}
			}
		}));
	}

	/**
	 * Renders the enablement and Uninstall actions of an installed plugin. Re-rendering keeps keyboard focus in the
	 * actions, which change after one of them runs.
	 */
	private renderInstalledPluginTitleActions(input: IHarnessPluginDetailInput, plugin: ICustomizationPlugin): void {
		const hadFocus = DOM.isAncestorOfActiveElement(this.titleActionsEl);
		const disposables = new DisposableStore();
		this.titleActionDisposables.value = disposables;
		DOM.clearNode(this.titleActionsEl);
		const name = getHarnessPluginDisplayName(plugin);
		const buttons: (Button | ButtonWithDropdown)[] = [];

		// The organization tag explains why enablement can't be changed.
		if (plugin.enablement.organizationRequiredEnabled === undefined) {
			const [toggle, ...scopeActions] = getHarnessPluginEnablementActions(plugin, input.operations);
			let button: Button | ButtonWithDropdown;
			const run = async (action: ICustomizationItemAction) => {
				button.enabled = false;
				try {
					await action.run();
					status(action.checked === undefined
						? localize('pluginEnablementScopeChanged', "Scope changed for {0}.", name)
						: action.checked ? localize('pluginDisabledStatus', "{0} disabled.", name) : localize('pluginEnabledStatus', "{0} enabled.", name));
				} catch (error) {
					if (!this._store.isDisposed && this.current === input) {
						this.notificationService.error(localize('pluginEnablementFailed', "Unable to change plugin enablement: {0}", getErrorMessage(error)));
					}
				} finally {
					button.enabled = toggle.enabled !== false;
				}
			};
			if (scopeActions.length > 0) {
				const contextMenuProvider: IContextMenuProvider = {
					showContextMenu: delegate => this.contextMenuService.showContextMenu({
						...delegate,
						anchorAlignment: AnchorAlignment.RIGHT,
					}),
				};
				const dropdownActions = scopeActions.map(scopeAction => {
					const action = disposables.add(new Action(scopeAction.id, scopeAction.label, undefined, scopeAction.enabled !== false, () => run(scopeAction)));
					action.tooltip = scopeAction.tooltip ?? '';
					return action;
				});
				button = disposables.add(new ButtonWithDropdown(this.titleActionsEl, {
					...defaultButtonStyles,
					secondary: true,
					supportIcons: true,
					contextMenuProvider,
					addPrimaryActionToDropdown: false,
					actions: { getActions: () => dropdownActions },
					ariaLabel: toggle.label,
				}));
			} else {
				button = disposables.add(new Button(this.titleActionsEl, { ...defaultButtonStyles, secondary: true, ariaLabel: toggle.label }));
			}
			button.label = toggle.label;
			button.enabled = toggle.enabled !== false;
			if (toggle.tooltip) {
				disposables.add(this.hoverService.setupDelayedHover(button.element, { content: toggle.tooltip }, { setupKeyboardEvents: true }));
			}
			disposables.add(button.onDidClick(() => run(toggle)));
			buttons.push(button);
		}

		const requiredByOrganization = plugin.enablement.organizationRequiredEnabled === true;
		if (plugin.removable || requiredByOrganization) {
			const uninstallAction = disposables.add(new UninstallPluginAction(async () => {
				await input.operations.uninstall(plugin.id);
				return true;
			}, !plugin.removable && requiredByOrganization));
			const uninstallButton = disposables.add(new Button(this.titleActionsEl, {
				...defaultButtonStyles,
				secondary: true,
				supportIcons: true,
				ariaLabel: uninstallAction.ariaLabel,
			}));
			uninstallButton.label = uninstallAction.label;
			uninstallButton.enabled = uninstallAction.enabled;
			buttons.push(uninstallButton);
			if (uninstallAction.requiredByOrganization) {
				disposables.add(this.hoverService.setupDelayedHover(uninstallButton.element, { content: uninstallAction.tooltip }, { setupKeyboardEvents: true }));
			}
			disposables.add(uninstallButton.onDidClick(async () => {
				this.uninstalling = input;
				try {
					const removed = await uninstallAction.runAndGetResult();
					if (removed && !this._store.isDisposed && this.current === input) {
						this._onDidUninstall.fire();
					}
				} catch (error) {
					if (!this._store.isDisposed && this.current === input) {
						this.notificationService.error(localize('pluginUninstallFailed', "Unable to uninstall plugin: {0}", getErrorMessage(error)));
					}
				} finally {
					if (this.uninstalling === input) {
						this.uninstalling = undefined;
					}
				}
			}));
		}

		if (hadFocus) {
			buttons.find(candidate => candidate.enabled)?.focus();
		}
	}

	private renderMarketplaceLink(label: string, uri: URI | undefined, disposables: DisposableStore = this.renderDisposables): HTMLElement {
		if (uri) {
			const link = $('a.embedded-detail-fact-link') as HTMLAnchorElement;
			link.href = uri.toString();
			link.textContent = label;
			disposables.add(this.hoverService.setupDelayedHover(link, {
				content: label,
				style: HoverStyle.Pointer,
			}, { groupId: this.factHoverGroupId }));
			disposables.add(DOM.addDisposableListener(link, 'click', e => {
				e.preventDefault();
				this.openerService.open(uri);
			}));
			return link;
		} else {
			const value = $('span');
			value.textContent = label;
			return value;
		}
	}

	private renderMarketplaceFacts(item: IHarnessMarketplacePluginItem): void {
		this.appendPluginVersionFact(item.entry.version);
		this.appendFact(this.factsEl, localize('pluginDetailMarketplace', "Marketplace"), this.renderMarketplaceLink(item.marketplace.label, getMarketplaceUri(item.marketplace)));
		const repository = item.entry.repository;
		if (repository) {
			this.appendFact(this.factsEl, localize('pluginDetailRepository', "Repository"), this.renderMarketplaceLink(getRepositoryLabel(repository), repository));
		}
	}

	/** Appends the Marketplace and Repository rows of an installed plugin, which show only when its harness knows them. */
	private appendPluginProvenanceFacts(plugin: ICustomizationPlugin): void {
		this.pluginMarketplaceRowEl = DOM.append(this.factsEl, $('.embedded-detail-fact-row'));
		DOM.append(this.pluginMarketplaceRowEl, $('.embedded-detail-fact-label')).textContent = localize('pluginDetailMarketplace', "Marketplace");
		this.pluginMarketplaceValueEl = DOM.append(this.pluginMarketplaceRowEl, $('.embedded-detail-fact-value.has-actions'));
		this.pluginRepositoryRowEl = DOM.append(this.factsEl, $('.embedded-detail-fact-row'));
		DOM.append(this.pluginRepositoryRowEl, $('.embedded-detail-fact-label')).textContent = localize('pluginDetailRepository', "Repository");
		this.pluginRepositoryValueEl = DOM.append(this.pluginRepositoryRowEl, $('.embedded-detail-fact-value.has-actions'));
		this.updatePluginProvenanceFacts(plugin);
	}

	private updatePluginProvenanceFacts(plugin: ICustomizationPlugin): void {
		if (!this.pluginMarketplaceRowEl || !this.pluginMarketplaceValueEl || !this.pluginRepositoryRowEl || !this.pluginRepositoryValueEl) {
			return;
		}
		const disposables = new DisposableStore();
		this.pluginProvenanceDisposables.value = disposables;
		DOM.clearNode(this.pluginMarketplaceValueEl);
		DOM.clearNode(this.pluginRepositoryValueEl);
		const marketplace = this.installedPluginMarketplace;
		this.pluginMarketplaceRowEl.style.display = plugin.marketplaceId !== undefined ? '' : 'none';
		if (plugin.marketplaceId !== undefined) {
			this.pluginMarketplaceValueEl.appendChild(this.renderMarketplaceLink(marketplace?.label ?? plugin.marketplaceId, marketplace && getMarketplaceUri(marketplace), disposables));
		}
		const repository = plugin.repositoryUri;
		this.pluginRepositoryRowEl.style.display = repository ? '' : 'none';
		if (repository) {
			this.pluginRepositoryValueEl.appendChild(this.renderMarketplaceLink(getRepositoryLabel(repository), repository, disposables));
		}
	}

	private appendPluginVersionFact(version: string | undefined): void {
		const row = DOM.append(this.factsEl, $('.embedded-detail-fact-row'));
		DOM.append(row, $('.embedded-detail-fact-label')).textContent = localize('pluginDetailVersion', "Version");
		this.pluginVersionValueEl = DOM.append(row, $('.embedded-detail-fact-value'));
		this.pluginVersionRowEl = row;
		this.updatePluginVersionFact(version);
	}

	private updatePluginVersionFact(version: string | undefined): void {
		const trimmed = version?.trim();
		if (this.pluginVersionRowEl && this.pluginVersionValueEl) {
			this.pluginVersionRowEl.style.display = trimmed ? '' : 'none';
			this.pluginVersionValueEl.textContent = trimmed ?? '';
		}
	}

	private appendFact(parent: HTMLElement, label: string, value: string | HTMLElement): void {
		const row = DOM.append(parent, $('.embedded-detail-fact-row'));
		const labelEl = DOM.append(row, $('.embedded-detail-fact-label'));
		labelEl.textContent = label;
		const valueEl = DOM.append(row, $('.embedded-detail-fact-value'));
		if (typeof value === 'string') {
			valueEl.textContent = value;
		} else {
			valueEl.classList.add('has-actions');
			valueEl.appendChild(value);
		}
	}

	/** Shows where a plugin's content is. Its path can be copied when it is a path on some machine, and revealed when that is this one. */
	private createLocationValue(uri: URI): HTMLElement {
		const container = $('.embedded-detail-location-value');
		const label = DOM.append(container, $('span.embedded-detail-location-label'));
		label.textContent = this.labelService.getUriLabel(uri, { relative: true });
		const hasPath = uri.scheme === Schemas.file || uri.scheme === Schemas.vscodeRemote;
		label.title = hasPath ? uri.fsPath : uri.toString();
		if (!hasPath) {
			return container;
		}
		const copyPluginPathLabel = localize('copyPluginPath', "Copy Plugin Path");
		let copyPluginPathTooltip = copyPluginPathLabel;
		const inlineButtonStyles = getButtonStyles({
			buttonSecondaryBackground: undefined,
			buttonSecondaryForeground: undefined,
			buttonSecondaryHoverBackground: undefined,
			buttonSecondaryBorder: undefined,
		});
		const copyButton = this.renderDisposables.add(new Button(container, { ...inlineButtonStyles, secondary: true, supportIcons: true, title: copyPluginPathLabel, ariaLabel: copyPluginPathLabel }));
		copyButton.element.classList.add('embedded-detail-copy-button');
		copyButton.label = `$(${Codicon.copy.id})`;
		this.renderDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), copyButton.element, () => copyPluginPathTooltip));
		this.renderDisposables.add(copyButton.onDidClick(async () => {
			await this.clipboardService.writeText(uri.fsPath);
			copyButton.label = `$(${Codicon.check.id})`;
			copyPluginPathTooltip = localize('copiedPluginPath', "Copied");
			copyButton.setTitle(copyPluginPathTooltip);
			status(localize('copiedPluginPathStatus', "Copied plugin path to clipboard"));
			this.copyStateReset.value = disposableTimeout(() => {
				copyButton.label = `$(${Codicon.copy.id})`;
				copyPluginPathTooltip = copyPluginPathLabel;
				copyButton.setTitle(copyPluginPathTooltip);
			}, 1200);
		}));
		if (uri.scheme !== Schemas.file) {
			return container;
		}
		const openPluginFolderLabel = localize('openPluginFolder', "Open Plugin Folder");
		const openButton = this.renderDisposables.add(new Button(container, { ...inlineButtonStyles, secondary: true, supportIcons: true, title: openPluginFolderLabel, ariaLabel: openPluginFolderLabel }));
		openButton.element.classList.add('embedded-detail-copy-button');
		openButton.label = `$(${Codicon.folderOpened.id})`;
		this.renderDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), openButton.element, openPluginFolderLabel));
		this.renderDisposables.add(openButton.onDidClick(async () => {
			try {
				await this.commandService.executeCommand('revealFileInOS', uri);
			} catch {
				await this.openerService.open(dirname(uri));
			}
		}));
		return container;
	}

	private async renderReadme(item: PluginDetailInput, renderGeneration: number): Promise<void> {
		DOM.clearNode(this.readmeContentEl);
		this.readmeEl.style.display = '';
		let readme: IPluginReadme | undefined;
		try {
			// An installed plugin's README is read from where its harness currently reports its content.
			const readmeInput = isHarnessPluginDetailInput(item) && this.installedPlugin ? { ...item, plugin: this.installedPlugin } : item;
			readme = await loadPluginReadme(readmeInput, this.fileService, this.requestService);
		} catch {
			if (!this._store.isDisposed && this.current === item && this.readmeRenderGuard.isCurrent(renderGeneration)) {
				const message = DOM.append(this.readmeContentEl, $('.plugin-detail-readme-message'));
				message.textContent = localize('pluginReadmeLoadError', "The plugin README could not be loaded.");
				this._onDidChangeContent.fire();
			}
			return;
		}
		if (this._store.isDisposed || this.current !== item || !this.readmeRenderGuard.isCurrent(renderGeneration)) {
			return;
		}
		if (readme === undefined) {
			const message = DOM.append(this.readmeContentEl, $('.plugin-detail-readme-message'));
			message.textContent = localize('pluginReadmeMissing', "No README was provided for this plugin.");
			this._onDidChangeContent.fire();
			return;
		}
		if (!readme.content.trim()) {
			const message = DOM.append(this.readmeContentEl, $('.plugin-detail-readme-message'));
			message.textContent = localize('pluginReadmeEmpty', "The plugin README is empty.");
			this._onDidChangeContent.fire();
			return;
		}
		const markdown = new MarkdownString(readme.content, { supportHtml: false });
		markdown.baseUri = readme.baseUri;
		const rendered = this.renderDisposables.add(this.markdownRendererService.render(markdown, {
			actionHandler: (link, markdownString) => {
				const skillUri = resolveInstalledPluginSkillLink(this.installedPlugin, link);
				if (skillUri) {
					this._onDidRequestOpenSkill.fire(skillUri);
					return;
				}
				void openLinkFromMarkdown(this.openerService, link, markdownString.isTrusted);
			},
			asyncRenderCallback: () => {
				if (!this._store.isDisposed && this.current === item && this.readmeRenderGuard.isCurrent(renderGeneration)) {
					this._onDidChangeContent.fire();
				}
			},
		}));
		this.readmeContentEl.appendChild(rendered.element);
		this._onDidChangeContent.fire();
	}

	override dispose(): void {
		this.current = undefined;
		this.readmeRenderGuard.begin();
		super.dispose();
	}

	private renderInstalledPluginContributions(plugin: ICustomizationPlugin): void {
		const disposables = new DisposableStore();
		this.contributionDisposables.value = disposables;
		// What the page read is shown also while the harness hasn't reported the plugin's other contents.
		const contents = this.installedPluginContentDetails ? { ...(plugin.contents ?? emptyPluginContents), ...this.installedPluginContentDetails } : plugin.contents;
		// Only an active plugin's customizations are listed in their sections, so only those can be opened.
		this.renderContributionEntries(getPluginContributionEntries(contents), plugin.enablement.effective, disposables);
	}

	/** Lets the harness read what the plugin's contents leave out, such as hook events, while the plugin is shown. */
	private loadInstalledPluginContentDetails(input: IHarnessPluginDetailInput, plugin: ICustomizationPlugin): void {
		this.installedPluginContentDetails = undefined;
		if (!input.operations.resolveContentDetails) {
			this.contributionLoadDisposables.clear();
			return;
		}
		const loadDisposables = new DisposableStore();
		this.contributionLoadDisposables.value = loadDisposables;
		const cts = new CancellationTokenSource();
		loadDisposables.add({ dispose: () => cts.dispose(true) });
		void this.resolveInstalledPluginContentDetails(input, plugin.id, cts.token);
	}

	private async resolveInstalledPluginContentDetails(input: IHarnessPluginDetailInput, pluginId: string, token: CancellationToken): Promise<void> {
		let details: Pick<ICustomizationPluginContents, 'hooks' | 'automations'> | undefined;
		try {
			details = await input.operations.resolveContentDetails?.(pluginId, token);
		} catch (error) {
			this.logService.trace(`[EmbeddedAgentPluginDetail] Could not read the content details of the plugin '${pluginId}': ${getErrorMessage(error)}`);
			return;
		}
		if (!details || token.isCancellationRequested || this._store.isDisposed || this.current !== input) {
			return;
		}
		this.installedPluginContentDetails = details;
		DOM.clearNode(this.contributionsListEl);
		this.renderInstalledPluginContributions(this.installedPlugin ?? input.plugin);
		this._onDidChangeContent.fire();
	}

	/** Shows what a marketplace plugin contains when the harness whose marketplace listed it can read it before installing. */
	private renderMarketplaceContributions(item: IHarnessMarketplacePluginItem): void {
		const operations = item.harnessOperations.marketplaces.get();
		if (!operations?.resolvePluginContents) {
			this.contributionLoadDisposables.clear();
			this.contributionsEl.style.display = 'none';
			return;
		}
		this.contributionsEl.style.display = '';
		const loading = DOM.append(this.contributionsListEl, $('.plugin-detail-contribution-empty'));
		loading.textContent = localize('pluginMarketplaceContributionsLoading', "Loading contribution details...");
		const loadDisposables = new DisposableStore();
		this.contributionLoadDisposables.value = loadDisposables;
		const cts = new CancellationTokenSource();
		loadDisposables.add({ dispose: () => cts.dispose(true) });
		void this.loadMarketplaceContributions(item, operations, cts.token);
	}

	private async loadMarketplaceContributions(item: IHarnessMarketplacePluginItem, operations: ICustomizationMarketplaceOperations, token: CancellationToken): Promise<void> {
		let entries: IPluginContributionEntry[];
		try {
			entries = getPluginContributionEntries(await operations.resolvePluginContents?.(item.marketplace.id, item.pluginName, token));
		} catch (error) {
			if (isCancellationError(error) || token.isCancellationRequested || this._store.isDisposed || this.current !== item) {
				return;
			}
			DOM.clearNode(this.contributionsListEl);
			const failure = DOM.append(this.contributionsListEl, $('.plugin-detail-contribution-empty'));
			failure.textContent = localize('pluginMarketplaceContributionsFailed', "Could not load contribution details. {0}", getErrorMessage(error));
			this._onDidChangeContent.fire();
			return;
		}
		if (token.isCancellationRequested || this._store.isDisposed || this.current !== item) {
			return;
		}
		DOM.clearNode(this.contributionsListEl);
		this.renderContributionEntries(entries, false, this.renderDisposables);
		this._onDidChangeContent.fire();
	}

	private renderContributionEntries(entries: readonly IPluginContributionEntry[], interactive: boolean, disposables: DisposableStore): void {
		this.contributionsEl.style.display = entries.length > 0 ? '' : 'none';
		for (const entry of entries) {
			const section = DOM.append(this.contributionsListEl, $('.plugin-detail-contribution-section'));
			const header = DOM.append(section, $('.plugin-detail-contribution-group-title'));
			const label = DOM.append(header, $('span.plugin-detail-contribution-title-label'));
			label.textContent = entry.label;
			const count = DOM.append(header, $('span.plugin-detail-contribution-title-count'));
			count.textContent = String(entry.items.length);
			const group = DOM.append(section, $('.plugin-detail-contribution-group'));
			const list = DOM.append(group, $('.plugin-detail-contribution-list'));
			for (const contribution of entry.items) {
				const row = DOM.append(list, $('.plugin-detail-contribution-row'));
				const uri = contribution.uri;
				if (interactive && entry.kind === 'skills' && uri) {
					const button = DOM.append(row, $('button.plugin-detail-contribution-name.plugin-detail-contribution-link')) as HTMLButtonElement;
					button.type = 'button';
					button.textContent = contribution.name;
					button.setAttribute('aria-label', localize('openSkillContribution', "Open skill {0}", contribution.name));
					disposables.add(DOM.addDisposableListener(button, 'click', () => this._onDidRequestOpenSkill.fire(uri)));
				} else if (interactive && entry.kind === 'agents' && uri) {
					const button = DOM.append(row, $('button.plugin-detail-contribution-name.plugin-detail-contribution-link')) as HTMLButtonElement;
					button.type = 'button';
					button.textContent = contribution.name;
					button.setAttribute('aria-label', localize('openAgentContribution', "Open agent {0}", contribution.name));
					disposables.add(DOM.addDisposableListener(button, 'click', () => this._onDidRequestOpenAgent.fire(uri)));
				} else if (interactive && entry.kind === 'mcp') {
					const button = DOM.append(row, $('button.plugin-detail-contribution-name.plugin-detail-contribution-link')) as HTMLButtonElement;
					button.type = 'button';
					button.textContent = contribution.name;
					button.setAttribute('aria-label', localize('openMcpSectionForContribution', "Open MCP Servers"));
					disposables.add(DOM.addDisposableListener(button, 'click', () => this._onDidRequestOpenSection.fire(AICustomizationManagementSection.McpServers)));
				} else {
					const name = DOM.append(row, $('.plugin-detail-contribution-name'));
					name.textContent = contribution.name;
				}
				if (contribution.description && entry.kind !== 'skills') {
					const description = DOM.append(row, $('.plugin-detail-contribution-description'));
					description.textContent = contribution.description;
				}
			}
		}
	}
}

interface IPluginContributionEntry {
	readonly kind: string;
	readonly label: string;
	readonly items: readonly { name: string; description?: string; uri?: URI }[];
}

/**
 * The Contains section of a plugin, from what it contains.
 */
function getPluginContributionEntries(contents: ICustomizationPluginContents | undefined): IPluginContributionEntry[] {
	return getHarnessPluginContentGroups(contents).map((group): IPluginContributionEntry => {
		switch (group.kind) {
			case 'agents':
				return { kind: group.kind, label: localize('pluginDetailAgents', "Agents"), items: group.items };
			case 'skills':
				return { kind: group.kind, label: localize('pluginDetailSkills', "Skills"), items: group.items };
			case 'commands':
				return { kind: group.kind, label: localize('pluginDetailCommands', "Commands"), items: group.items };
			case 'instructions':
				return { kind: group.kind, label: localize('pluginDetailInstructions', "Instructions"), items: group.items };
			case 'mcp':
				return { kind: group.kind, label: localize('pluginDetailMcpServers', "MCP Servers"), items: group.items };
			case 'hooks':
				return {
					kind: group.kind,
					label: localize('pluginDetailHooks', "Hooks"),
					items: group.items.map(hook => ({
						name: hook.name,
						...(hook.commandCount !== undefined ? { description: localize('pluginDetailHookCommands', "{0} commands", hook.commandCount) } : {}),
						uri: hook.uri,
					})),
				};
			case 'automations':
				return { kind: group.kind, label: localize('pluginDetailAutomations', "Automations"), items: group.items };
		}
	});
}

/** The repository's path, such as `owner/repo` on GitHub. */
function getRepositoryLabel(repository: URI): string {
	return repository.path.slice(1);
}

/** The web page of a marketplace whose source names a GitHub repository or a Git URL. */
function getMarketplaceUri(marketplace: Pick<ICustomizationMarketplace, 'source'>): URI | undefined {
	const reference = parseProviderMarketplaceReference(marketplace.source);
	if (reference?.githubRepo) {
		return URI.parse(`https://github.com/${reference.githubRepo}`);
	}
	if (reference?.cloneUrl) {
		return URI.parse(reference.cloneUrl.replace(/\.git$/, ''));
	}
	return undefined;
}
