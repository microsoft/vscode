/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { createInstantHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Switch } from '../../../../../base/browser/ui/toggle/switch.js';
import { Action, IAction, Separator } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun, derived, IObservable, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../common/aiCustomizationWorkspaceService.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { AddPluginMarketplaceAction, getPluginMarketplacesUnavailableMessage } from '../actions/chatPluginActions.js';
import { CUSTOMIZATION_GROUP_HEADER_HEIGHT, CustomizationGroupHeaderRenderer, ICustomizationGroupHeaderEntry } from './customizationGroupHeaderRenderer.js';
import { asTreeRenderer, customizationTreeStyles, getCustomizationTreeAriaLabel, getCustomizationTreeContentHeight } from './customizationTree.js';
import { getTeamProvidedMarketplaceDescription, isTeamProvidedVisible } from './customizationTeamProvenance.js';

interface IMarketplaceEntry {
	readonly type: 'marketplace';
	readonly id: string;
	readonly marketplace: ICustomizationMarketplace;
	readonly description: string;
	readonly removable: boolean;
	/** The Discover source that lists the marketplace's plugins. */
	readonly sourceId: string;
	/** The marketplace operations that listed the marketplace, which act on it while they belong to the active session. */
	readonly operations: ICustomizationMarketplaceOperations;
}

type MarketplaceTreeEntry = IMarketplaceEntry | ICustomizationGroupHeaderEntry;

interface IMarketplaceTemplate {
	readonly name: HTMLElement;
	readonly source: HTMLElement;
	readonly description: HTMLElement;
	readonly autoUpdate: HTMLElement;
	readonly toolbar: WorkbenchToolBar;
	readonly store: DisposableStore;
	readonly elementStore: DisposableStore;
}

export class PluginMarketplacesWidget extends Disposable {
	readonly element = DOM.$('.mcp-list-widget.plugin-marketplaces-widget');
	private readonly header: HTMLElement;
	private readonly search: InputBox;
	private readonly treeContainer: HTMLElement;
	private readonly tree: WorkbenchObjectTree<MarketplaceTreeEntry>;
	private readonly message: HTMLElement;
	private readonly retry: Button;
	private readonly hoverDelegate = this._register(createInstantHoverDelegate());
	private readonly visible = observableValue(this, false);
	/** The marketplace management of the active session's harness while the page is shown. */
	private readonly operations: IObservable<ICustomizationMarketplaceOperations | undefined>;
	private entries: readonly IMarketplaceEntry[] = [];
	private unavailable = false;
	private loading = false;
	private loadError: string | undefined;
	private height = 0;
	private width = 0;
	private readonly pending = new Set<string>();
	private readonly autoUpdateSwitches = new Map<string, Switch>();

	constructor(
		private readonly goBack: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@ICustomizationMarketplaceService private readonly customizationMarketplaceService: ICustomizationMarketplaceService,
		@IFileService private readonly fileService: IFileService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextViewService contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
		@IOpenerService openerService: IOpenerService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super();
		this.operations = derived(this, reader => this.visible.read(reader) ? this.harnessService.activeOperations.read(reader)?.marketplaces.read(reader) : undefined);
		this.header = DOM.append(this.element, DOM.$('.section-title-header'));
		const titleRow = DOM.append(this.header, DOM.$('.section-title-row'));
		const backSlot = DOM.append(titleRow, DOM.$('.section-title-back-slot'));
		const backLabel = localize('marketplaces.back', "Back to Plugins");
		const back = DOM.append(backSlot, DOM.$<HTMLButtonElement>('button.editor-back-button', { type: 'button', 'aria-label': backLabel }));
		DOM.append(back, DOM.$(`.codicon.codicon-${Codicon.arrowLeft.id}`, { 'aria-hidden': 'true' }));
		this._register(this.hoverService.setupManagedHover(this.hoverDelegate, back, backLabel));
		this._register(DOM.addDisposableListener(back, DOM.EventType.CLICK, () => this.goBack()));
		DOM.append(titleRow, DOM.$('h2.section-title', {}, localize('marketplaces.title', "Marketplaces")));
		const actions = DOM.append(titleRow, DOM.$('.section-title-actions'));
		const browse = this._register(new Button(actions, { ...defaultButtonStyles, secondary: true, small: true, hoverDelegate: this.hoverDelegate }));
		browse.label = localize('marketplaces.browseAll', "Browse All");
		this._register(browse.onDidClick(() => {
			void this.run(async () => {
				await this.commandService.executeCommand(AICustomizationManagementCommands.OpenMarketplace, { section: AICustomizationManagementSection.Plugins, searchQuery: '' });
			});
		}));
		const add = this._register(new Button(actions, { ...defaultButtonStyles, secondary: true, small: true, hoverDelegate: this.hoverDelegate }));
		add.label = localize('marketplaces.add', "Add Marketplace");
		this._register(add.onDidClick(() => {
			void this.run(async () => { await this.commandService.executeCommand(AddPluginMarketplaceAction.ID); });
		}));
		const description = DOM.append(this.header, DOM.$('p.section-title-description', {}, localize('marketplaces.description', "Manage plugin marketplaces. Only add marketplaces you trust.")));
		description.appendChild(DOM.$('span', {}, ' '));
		const learnMoreUri = URI.parse('https://code.visualstudio.com/docs/agent-customization/agent-plugins');
		const learnMore = DOM.append(description, DOM.$('a.section-title-link', { href: learnMoreUri.toString() }, localize('marketplaces.learnMore', "Learn more")));
		this._register(DOM.addDisposableListener(learnMore, 'click', event => {
			event.preventDefault();
			void openerService.open(learnMoreUri);
		}));
		const searchRow = DOM.append(this.element, DOM.$('.list-search-and-button-container'));
		const searchContainer = DOM.append(searchRow, DOM.$('.list-search-container'));
		this.search = this._register(new InputBox(searchContainer, contextViewService, { inputBoxStyles: defaultInputBoxStyles, placeholder: localize('marketplaces.search', "Search marketplaces..."), ariaLabel: localize('marketplaces.searchLabel', "Search marketplaces") }));
		this.updateSearchAriaLabel();
		this._register(keybindingService.onDidUpdateKeybindings(() => this.updateSearchAriaLabel()));
		this._register(this.search.onDidChange(() => this.render()));
		this.message = DOM.append(this.element, DOM.$('.marketplaces-message'));
		this.message.setAttribute('role', 'status');
		this.retry = this._register(new Button(this.element, { ...defaultButtonStyles, secondary: true, small: true, hoverDelegate: this.hoverDelegate }));
		this.retry.label = localize('marketplaces.retry', "Retry");
		this.retry.element.style.display = 'none';
		this._register(this.retry.onDidClick(() => { void this.retryLoad(); }));
		this.treeContainer = DOM.append(this.element, DOM.$('.mcp-list-container.customization-tree-container'));
		const renderer: IListRenderer<IMarketplaceEntry, IMarketplaceTemplate> = {
			templateId: 'marketplace',
			renderTemplate: container => {
				container.classList.add('marketplace-list-item');
				const text = DOM.append(container, DOM.$('.marketplace-list-item-text'));
				const name = DOM.append(text, DOM.$('.marketplace-list-item-name'));
				const source = DOM.append(text, DOM.$('.marketplace-list-item-description'));
				const description = DOM.append(text, DOM.$('.marketplace-list-item-description'));
				const autoUpdate = DOM.append(container, DOM.$('.marketplace-list-item-auto-update'));
				const store = new DisposableStore();
				const elementStore = store.add(new DisposableStore());
				const toolbar = store.add(instantiationService.createInstance(WorkbenchToolBar, DOM.append(container, DOM.$('.marketplace-list-item-actions')), { hoverDelegate: this.hoverDelegate }));
				return { name, source, description, autoUpdate, toolbar, store, elementStore };
			},
			renderElement: (entry, _index, template) => {
				template.elementStore.clear();
				template.name.textContent = entry.marketplace.label;
				template.source.textContent = entry.marketplace.source;
				template.description.textContent = entry.description;
				this.renderAutoUpdate(entry, template.autoUpdate, template.elementStore);
				template.toolbar.setActions([], this.getActions(entry, template.elementStore));
				template.elementStore.add(this.hoverService.setupDelayedHoverAtMouse(template.name, { content: this.getEntryLabel(entry) }));
				template.elementStore.add(this.hoverService.setupDelayedHoverAtMouse(template.source, { content: entry.marketplace.source }));
				template.elementStore.add(this.hoverService.setupDelayedHoverAtMouse(template.description, { content: entry.description }));
			},
			disposeElement: (_entry, _index, template) => template.elementStore.clear(),
			disposeTemplate: template => {
				template.store.dispose();
			},
		};
		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<MarketplaceTreeEntry>, 'PluginMarketplaces', this.treeContainer,
			{ getHeight: entry => entry.type === 'group-header' ? CUSTOMIZATION_GROUP_HEADER_HEIGHT : 64, getTemplateId: entry => entry.type === 'group-header' ? 'marketplaceGroup' : 'marketplace' },
			[asTreeRenderer(new CustomizationGroupHeaderRenderer('marketplaceGroup', hoverService)), asTreeRenderer(renderer)],
			{
				identityProvider: { getId: entry => `${entry.type}:${entry.id}` },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('marketplaces.listLabel', "Plugin marketplaces"),
					getAriaLabel: entry => entry.type === 'group-header' ? getCustomizationTreeAriaLabel(entry.label, entry.count, entry.collapsed) : this.getEntryLabel(entry),
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: entry => entry.type === 'group-header' ? entry.label : entry.marketplace.label },
				overrideStyles: customizationTreeStyles,
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				indent: 8,
				renderIndentGuides: RenderIndentGuides.None,
				hideTwistiesOfChildlessElements: false,
			},
		));
		this._register(this.tree.onDidChangeCollapseState(event => {
			if (event.node.element?.type === 'group-header') {
				event.node.element.collapsed = event.node.collapsed;
				this.tree.rerender(event.node.element);
			}
		}));
		this._register(this.tree.onDidOpen(event => {
			const entry = event.element;
			if (entry?.type === 'marketplace' && entry.marketplace.available && !this.pending.has(entry.id)) {
				void this.run(() => this.browse(entry));
			}
		}));
		this._register(this.tree.onContextMenu(event => {
			if (event.element?.type === 'marketplace') {
				const store = new DisposableStore();
				const actions = this.getActions(event.element, store);
				this.contextMenuService.showContextMenu({ getAnchor: () => event.anchor, getActions: () => actions, onHide: () => store.dispose() });
			}
		}));
		this._register(DOM.addDisposableListener(this.element, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				event.preventDefault();
				event.stopPropagation();
				this.goBack();
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.CustomizationDiscovery)) {
				this.updateSearchAriaLabel();
			}
		}));
		// Which marketplaces Discover lists on their own depends on its settings and sources.
		const discoverSourcesChanged = observableSignalFromEvent(this, Event.any<unknown>(
			Event.filter(this.configurationService.onDidChangeConfiguration, event =>
				event.affectsConfiguration(CustomizationMarketplaceConfiguration.MarketplaceEnabled) ||
				event.affectsConfiguration(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled)),
			this.customizationMarketplaceService.onDidChangeSources ?? Event.None,
		));
		this._register(autorun(reader => {
			discoverSourcesChanged.read(reader);
			const operations = this.operations.read(reader);
			const inventory = operations?.marketplaces.read(reader);
			const sessionResource = this.harnessService.activeSessionResource.read(reader);
			this.unavailable = this.visible.read(reader) && !operations;
			this.loading = !!inventory && !inventory.resolved && !inventory.error;
			this.loadError = inventory?.error !== undefined ? localize('marketplaces.loadFailed', "Failed to load marketplaces: {0}", inventory.error) : undefined;
			this.entries = operations && inventory && !inventory.error ? this.toEntries(operations, inventory.items, sessionResource) : [];
			this.render();
		}));
		const observer = this._register(new DOM.DisposableResizeObserver('PluginMarketplacesWidget', () => this.layout(this.height, this.width), DOM.getWindow(this.element)));
		this._register(observer.observe(this.header));
	}

	private toEntries(operations: ICustomizationMarketplaceOperations, marketplaces: readonly ICustomizationMarketplace[], sessionResource: URI): IMarketplaceEntry[] {
		return marketplaces.flatMap((marketplace): IMarketplaceEntry[] => {
			// Marketplaces that another Discover source includes, such as the GitHub Feed, are managed there.
			const sourceId = this.customizationMarketplaceService.getPluginMarketplaceSourceId?.(sessionResource, marketplace);
			return sourceId === undefined ? [] : [{
				type: 'marketplace',
				id: marketplace.id,
				marketplace,
				description: describeMarketplace(marketplace),
				removable: !marketplace.managed && !marketplace.isDefault && !marketplace.workspaceProvided,
				sourceId,
				operations,
			}];
		});
	}

	private getEntryLabel(entry: IMarketplaceEntry): string {
		const marketplace = entry.marketplace;
		return [marketplace.label, marketplace.source, entry.description, marketplace.autoUpdateManaged ? this.getManagedAutoUpdateLabel(marketplace) : ''].filter(Boolean).join('. ');
	}

	private getManagedAutoUpdateLabel(marketplace: ICustomizationMarketplace): string {
		return marketplace.autoUpdate
			? localize('marketplaces.autoUpdateManagedOn', "Auto update on, managed by your admin")
			: localize('marketplaces.autoUpdateManagedOff', "Auto update off, managed by your admin");
	}

	private renderAutoUpdate(entry: IMarketplaceEntry, container: HTMLElement, store: DisposableStore): void {
		DOM.clearNode(container);
		const { marketplace, operations } = entry;
		if (marketplace.autoUpdateManaged) {
			DOM.append(container, renderIcon(Codicon.briefcase)).setAttribute('aria-hidden', 'true');
			DOM.append(container, DOM.$('span.marketplace-list-item-auto-update-label', { 'aria-hidden': 'true' }, marketplace.autoUpdate
				? localize('marketplaces.autoUpdateOn.label', "Auto Update On")
				: localize('marketplaces.autoUpdateOff.label', "Auto Update Off")));
			store.add(this.hoverService.setupDelayedHoverAtMouse(container, { content: this.getManagedAutoUpdateLabel(marketplace) }));
			return;
		}
		// Only marketplaces the user added, which are the removable ones, get a switch.
		if (!entry.removable || marketplace.autoUpdate === undefined || !operations.setAutoUpdate) {
			return;
		}
		DOM.append(container, DOM.$('span.marketplace-list-item-auto-update-label', { 'aria-hidden': 'true' }, localize('marketplaces.autoUpdate', "Auto Update")));
		const toggle = store.add(new Switch({
			checked: marketplace.autoUpdate,
			ariaLabel: localize('marketplaces.autoUpdateAria', "Auto update plugins from {0}", marketplace.label),
			title: localize('marketplaces.autoUpdateTitle', "Update installed plugins from this marketplace when a chat session starts"),
			disabled: this.pending.has(entry.id),
		}));
		this.autoUpdateSwitches.set(entry.id, toggle);
		store.add(toDisposable(() => this.autoUpdateSwitches.delete(entry.id)));
		container.appendChild(toggle.domNode);
		// Keep Enter and Space on the switch from also opening the row.
		store.add(DOM.addDisposableListener(toggle.domNode, DOM.EventType.KEY_DOWN, event => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.stopPropagation();
			}
		}));
		store.add(toggle.onChange(enabled => {
			void this.runEntry(entry, async () => {
				await operations.setAutoUpdate?.(marketplace.id, enabled);
				status(enabled
					? localize('marketplaces.autoUpdateOn', "Auto update turned on for {0}.", marketplace.label)
					: localize('marketplaces.autoUpdateOff', "Auto update turned off for {0}.", marketplace.label));
			});
		}));
	}

	private updateSearchAriaLabel(): void {
		const keybinding = this.keybindingService.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel();
		this.search.setAriaLabel(this.configurationService.getValue<boolean>(AccessibilityVerbositySettingId.CustomizationDiscovery) && keybinding
			? localize('marketplaces.searchWithHelp', "Search marketplaces. Use {0} for accessibility help.", keybinding)
			: localize('marketplaces.searchLabel', "Search marketplaces"));
	}

	getAccessibilityContent(): string {
		return [localize('marketplaces.title', "Marketplaces"), ...this.filteredEntries().map(entry => this.getEntryLabel(entry)), this.message.textContent].filter(Boolean).join('\n\n');
	}

	setVisible(visible: boolean): void {
		if (this.visible.get() === visible) {
			return;
		}
		this.element.style.display = visible ? '' : 'none';
		this.visible.set(visible, undefined);
	}

	focus(): void {
		this.search.focus();
	}

	layout(height: number, width: number): void {
		this.height = height;
		this.width = width;
		if (this.visible.get()) {
			this.element.style.height = `${height}px`;
			this.tree.layout(getCustomizationTreeContentHeight(this.element, this.treeContainer, height), width);
		}
	}

	/** Loads the marketplaces again after the harness failed to list them. */
	private async retryLoad(): Promise<void> {
		const operations = this.operations.get();
		if (operations) {
			await this.run(async () => { await operations.refresh(); });
		}
	}

	private filteredEntries(): readonly IMarketplaceEntry[] {
		return this.entries.filter(entry => customizationSearchMatchesAny(this.search.value, [entry.marketplace.label, entry.marketplace.source, entry.description]));
	}

	private render(): void {
		const entries = this.filteredEntries();
		const previousGroup = this.tree.getNode(null).children[0]?.element;
		const collapsed = previousGroup ? this.tree.isCollapsed(previousGroup) : false;
		const group: ICustomizationGroupHeaderEntry = { type: 'group-header', id: 'user', label: localize('marketplaces.user', "User"), icon: Codicon.account, count: entries.length, isFirst: true, description: localize('marketplaces.userDescription', "Plugin marketplaces available to your user."), collapsed };
		this.tree.setChildren(null, entries.length ? [{ element: group, collapsible: true, collapsed, children: entries.map(element => ({ element })) }] : []);
		this.retry.element.style.display = this.loadError ? '' : 'none';
		this.message.textContent = this.loadError
			?? (this.unavailable ? getPluginMarketplacesUnavailableMessage() : entries.length ? '' : this.loading
				? localize('marketplaces.loading', "Loading marketplaces...")
				: this.search.value ? localize('marketplaces.noMatches', "No matching marketplaces.") : localize('marketplaces.empty', "No plugin marketplaces configured."));
		this.message.style.display = this.loadError || this.loading || !entries.length ? '' : 'none';
		this.layout(this.height, this.width);
	}

	private getActions(entry: IMarketplaceEntry, store: DisposableStore): IAction[] {
		const enabled = !this.pending.has(entry.id);
		const { marketplace } = entry;
		const actions: IAction[] = [
			store.add(new Action('browse', localize('marketplaces.browse', "Browse"), undefined, enabled && marketplace.available, () => this.runForEntry(entry, () => this.browse(entry)))),
			store.add(new Action('refresh', localize('marketplaces.refresh', "Refresh Marketplace"), undefined, enabled && marketplace.available, () => this.runEntry(entry, async () => {
				const errors = (await entry.operations.refresh(entry.id)).flatMap(result => result.error !== undefined ? [result.error] : []);
				if (errors.length) {
					throw new Error(errors.join('; '));
				}
				status(localize('marketplaces.refreshed', "Refreshed marketplace {0}.", marketplace.label));
			}))),
		];
		const contentUri = marketplace.contentUri;
		// Only a marketplace downloaded to this machine has a folder to reveal.
		if (contentUri?.scheme === Schemas.file) {
			actions.push(store.add(new Action('openFolder', localize('marketplaces.openFolder', "Open Folder"), undefined, enabled, () => this.runForEntry(entry, async () => {
				if (await this.fileService.exists(contentUri)) {
					await this.commandService.executeCommand('revealFileInOS', contentUri);
				} else {
					this.notificationService.info(localize('marketplaces.noFolder', "This marketplace has not been downloaded yet."));
				}
			}))));
		}
		if (entry.removable) {
			actions.push(new Separator(), store.add(new Action('remove', localize('marketplaces.remove', "Remove Marketplace"), undefined, enabled, () => this.runEntry(entry, () => this.remove(entry)))));
		}
		return actions;
	}

	private async browse(entry: IMarketplaceEntry): Promise<void> {
		if (!this.isCurrentEntry(entry)) {
			return;
		}
		await this.commandService.executeCommand(AICustomizationManagementCommands.OpenMarketplace, {
			section: AICustomizationManagementSection.Plugins, searchQuery: '', sourceId: entry.sourceId,
		});
	}

	private async remove(entry: IMarketplaceEntry): Promise<void> {
		const label = entry.marketplace.label;
		const result = await entry.operations.remove(entry.id);
		if (!result.removed) {
			const confirmation = await this.dialogService.confirm({
				type: 'warning',
				message: localize('marketplaces.forceRemove', "Remove marketplace '{0}' and uninstall its plugins?", label),
				detail: result.dependentPlugins?.length ? localize('marketplaces.dependencies', "The following plugins depend on this marketplace and will be uninstalled:\n\n{0}", result.dependentPlugins.join('\n')) : localize('marketplaces.forceDetail', "The marketplace could not be removed normally. Forced removal may uninstall plugins from it."),
				primaryButton: localize('marketplaces.forceButton', "Remove Marketplace and Plugins"),
			});
			if (!confirmation.confirmed) {
				return;
			}
			if (!(await entry.operations.remove(entry.id, { force: true })).removed) {
				throw new Error(localize('marketplaces.removeFailed', "Marketplace '{0}' could not be removed.", label));
			}
		}
		status(localize('marketplaces.removed', "Removed marketplace {0}.", label));
	}

	private async runEntry(entry: IMarketplaceEntry, action: () => Promise<void>): Promise<void> {
		if (!this.isCurrentEntry(entry) || this.pending.has(entry.id)) {
			return;
		}
		const switchFocused = this.autoUpdateSwitches.get(entry.id)?.domNode === DOM.getActiveElement();
		this.pending.add(entry.id);
		this.render();
		if (switchFocused) {
			// The pending switch is disabled, so keep keyboard focus on its row until it can be used again.
			this.tree.setFocus([entry]);
			this.tree.domFocus();
		}
		try {
			await this.run(action);
		} finally {
			this.pending.delete(entry.id);
			if (!this._store.isDisposed) {
				const restoreSwitchFocus = switchFocused && this.isCurrentEntry(entry) && DOM.isActiveElement(this.tree.getHTMLElement()) && this.tree.getFocus()[0]?.id === entry.id;
				this.render();
				if (restoreSwitchFocus) {
					this.autoUpdateSwitches.get(entry.id)?.domNode.focus();
				}
			}
		}
	}

	private async runForEntry(entry: IMarketplaceEntry, action: () => Promise<void>): Promise<void> {
		if (this.isCurrentEntry(entry)) {
			await this.run(action);
		}
	}

	/** Whether `entry` still belongs to the marketplaces of the active session's harness. */
	private isCurrentEntry(entry: IMarketplaceEntry): boolean {
		return entry.operations === this.operations.get();
	}

	private async run(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (error) {
			this.notificationService.error(getErrorMessage(error));
		}
	}
}

function describeMarketplace(marketplace: ICustomizationMarketplace): string {
	return [
		marketplace.isDefault ? localize('marketplaces.default', "Default") : '',
		marketplace.managed ? localize('marketplaces.managed', "Managed by Organization") : '',
		isTeamProvidedVisible(marketplace.teamProvided, marketplace.managed) ? getTeamProvidedMarketplaceDescription() : '',
		marketplace.workspaceProvided ? localize('marketplaces.workspace', "Workspace") : '',
		!marketplace.available ? localize('marketplaces.unavailable', "Unavailable") : '',
	].filter(Boolean).join(', ');
}
