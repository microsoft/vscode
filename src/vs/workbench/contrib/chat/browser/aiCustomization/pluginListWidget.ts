/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/aiCustomizationManagement.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IListVirtualDelegate, IListRenderer, IListContextMenuEvent } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeContextMenuEvent } from '../../../../../base/browser/ui/tree/tree.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Button, ButtonWithDropdown } from '../../../../../base/browser/ui/button/button.js';
import { defaultButtonStyles, defaultInputBoxStyles, getButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { autorun, derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { getManagedSupportUrl, IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { appendContactAdministratorLink } from '../../../../services/policies/browser/organizationSupportLink.js';
import { URI } from '../../../../../base/common/uri.js';
import { InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Delayer } from '../../../../../base/common/async.js';
import { Action, IAction, Separator } from '../../../../../base/common/actions.js';
import { dirname, isEqual, joinPath } from '../../../../../base/common/resources.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ICustomizationPlugin, ICustomizationPluginOperations } from '../../common/customizationHarness/customizationPluginOperations.js';
import { ICustomizationHarnessOperations } from '../../common/customizationHarness/customizationHarness.js';
import { ICustomizationInventory } from '../../common/customizationHarness/customizationHarnessTypes.js';
import { getMarketplacePluginName, ICustomizationMarketplace, ICustomizationMarketplaceOperations } from '../../common/customizationHarness/customizationMarketplaceOperations.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import { OpenPluginFolderAction, OpenPluginReadmeAction, UninstallPluginAction } from '../agentPluginActions.js';
import { getOrganizationManagedTooltip, OrganizationManagedTag, withOrganizationManagedAriaLabel } from './customizationOrganizationPolicy.js';
import { getTeamProvidedPluginTooltip, isTeamProvidedVisible, TeamProvidedTag, withTeamProvidedPluginAriaLabel } from './customizationTeamProvenance.js';
import { getHarnessPluginContentGroups, getHarnessPluginEnablementActions, getHarnessPluginOrganizationControl, getMarketplacePluginOrganizationControl, getMarketplacePluginRecommendationTooltip, getPluginInstallBlockedByOrganizationMessage, HarnessPluginContentGroup, IHarnessMarketplacePluginItem, IHarnessPluginDetailInput, installHarnessMarketplacePlugin, isInstalledFromMarketplacePlugin, PluginDetailInput, whenMarketplacesListed } from './customizationHarnessPlugins.js';
import { formatDisplayName, truncateToFirstLine } from './aiCustomizationListWidget.js';
import { MiddleEllipsisPathLabel } from './aiCustomizationListWidgetUtils.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { CustomizationGroupHeaderRenderer, getCustomizationGroupAriaLabel, ICustomizationGroupHeaderEntry, CUSTOMIZATION_GROUP_HEADER_HEIGHT, CUSTOMIZATION_GROUP_HEADER_HEIGHT_WITH_SEPARATOR } from './customizationGroupHeaderRenderer.js';
import { getCustomizationDisabledLabel, ICustomizationHarnessService, isPluginCustomizationItem, isSyncedFromClientCustomizationItem, type ICustomizationItem, type ICustomizationItemAction, type ICustomizationPluginUpdateResult } from '../../common/customizationHarnessService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ICustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ChatConfiguration } from '../../common/constants.js';
import { getHarnessPluginDisplayName, IAICustomizationItemsModel, partitionSessionPlugins } from './aiCustomizationItemsModel.js';
import { IPluginUpdatesService, isManualPluginUpdateMarketplace } from './pluginUpdatesService.js';
import { UpdateAgentPluginsCommandId } from '../chat.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { AICustomizationScope, AICustomizationScopes, IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { focusFirstCustomizationTreeItem, setVirtualizedRowActionsTabbable, stopListRowActionKeyDownPropagation } from './customizationCardList.js';
import { getCustomizationContributionSourceLabel } from './customizationContributionSource.js';
import { asTreeRenderer, customizationTreeStyles, getCustomizationTreeContentHeight, ICustomizationTreeGroup, isCustomizationTreeEntryVisible } from './customizationTree.js';
import { CustomizationToggle } from './customizationToggle.js';
import { affectsCustomizationDiscoveryAvailability, isCustomizationDiscoveryAvailable } from './customizationMarketplaceConfiguration.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { getAICustomizationWorkspaceGroupForResource, getAICustomizationWorkspaceGroups, isAICustomizationWorkspaceGroupKey } from './aiCustomizationWorkspaceGroups.js';
import { MANAGE_PLUGIN_MARKETPLACES_COMMAND_ID } from '../actions/chatPluginActions.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';

const $ = DOM.$;

const PLUGIN_ITEM_HEIGHT = 58;
const PLUGIN_MARKETPLACE_ITEM_HEIGHT = 58;


type PluginMarketplaceSnapshotState = 'uninitialized' | 'loading' | 'loaded' | 'failed';

export class PluginMarketplaceSnapshotModel {

	private _state: PluginMarketplaceSnapshotState = 'uninitialized';
	private _items: readonly IHarnessMarketplacePluginItem[] = [];

	get state(): PluginMarketplaceSnapshotState {
		return this._state;
	}

	get items(): readonly IHarnessMarketplacePluginItem[] {
		return this._items;
	}

	beginLoading(): boolean {
		if (this._state !== 'uninitialized') {
			return false;
		}
		this._state = 'loading';
		return true;
	}

	complete(items: readonly IHarnessMarketplacePluginItem[]): void {
		this._items = items;
		this._state = 'loaded';
	}

	fail(): void {
		this._items = [];
		this._state = 'failed';
	}

	reset(): void {
		this._items = [];
		this._state = 'uninitialized';
	}
}

export function shouldLoadPluginMarketplaceSnapshot(visible: boolean, state: PluginMarketplaceSnapshotState, marketplaceAvailable: boolean): boolean {
	return visible && state === 'uninitialized' && marketplaceAvailable;
}

export function shouldShowLegacyPluginMarketplace(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.MarketplaceEnabled) !== true;
}

export function shouldShowPluginTree(searchQuery: string, itemCount: number): boolean {
	return itemCount > 0 || searchQuery.trim().length === 0;
}

export function isCurrentPluginMarketplaceRequest(
	requestQuery: string,
	currentQuery: string,
	requestBrowseMode: boolean,
	currentBrowseMode: boolean,
	isActiveRequest: boolean,
	isCancellationRequested: boolean,
): boolean {
	return isActiveRequest
		&& !isCancellationRequested
		&& requestQuery === currentQuery
		&& requestBrowseMode === currentBrowseMode;
}

//#region Entry types

/**
 * Represents a collapsible group header in the plugin list.
 */
interface IPluginGroupHeaderEntry extends ICustomizationGroupHeaderEntry {
	readonly group: string;
}

/**
 * Represents a plugin installed in the active harness.
 */
interface IPluginInstalledItemEntry {
	readonly type: 'plugin-item';
	readonly item: IHarnessPluginItem;
}

/**
 * Represents a plugin of a marketplace of the active harness in the list (browse mode).
 */
interface IPluginMarketplaceItemEntry {
	readonly type: 'marketplace-item';
	readonly item: IHarnessMarketplacePluginItem;
}

interface IPluginRemoteItemEntry {
	readonly type: 'remote-item';
	readonly item: ICustomizationItem;
}

/** What the enablement switch and the menu of a plugin row need. */
type IPluginActionsTarget = Pick<ICustomizationItem, 'name' | 'enabled' | 'actions' | 'organizationControl' | 'itemKey'> & { readonly uri?: URI };

interface IPluginSearchHeaderEntry {
	readonly type: 'search-header';
	readonly id: string;
	readonly label: string;
}

type IPluginListEntry = IPluginGroupHeaderEntry | IPluginSearchHeaderEntry | IPluginInstalledItemEntry | IPluginMarketplaceItemEntry | IPluginRemoteItemEntry;

function getRemotePluginEntryId(entry: IPluginRemoteItemEntry): string {
	return entry.item.itemKey ?? `remote-${entry.item.groupKey ?? 'default'}-${entry.item.uri.toString()}`;
}

function getMarketplacePluginEntryId(entry: IPluginMarketplaceItemEntry): string {
	return `marketplace-${entry.item.marketplace.id}/${entry.item.pluginName}`;
}

//#endregion

//#region Delegate

class PluginItemDelegate implements IListVirtualDelegate<IPluginListEntry> {
	getHeight(element: IPluginListEntry): number {
		if (element.type === 'group-header') {
			return element.isFirst ? CUSTOMIZATION_GROUP_HEADER_HEIGHT : CUSTOMIZATION_GROUP_HEADER_HEIGHT_WITH_SEPARATOR;
		}
		if (element.type === 'search-header') {
			return 32;
		}
		if (element.type === 'marketplace-item') {
			return PLUGIN_MARKETPLACE_ITEM_HEIGHT;
		}
		return PLUGIN_ITEM_HEIGHT;
	}

	getTemplateId(element: IPluginListEntry): string {
		if (element.type === 'group-header') {
			return 'pluginGroupHeader';
		}
		if (element.type === 'search-header') {
			return 'pluginSearchHeader';
		}
		if (element.type === 'marketplace-item') {
			return PLUGIN_MARKETPLACE_ITEM_TEMPLATE_ID;
		}
		if (element.type === 'remote-item') {
			return 'pluginRemoteItem';
		}
		return 'pluginInstalledItem';
	}
}

//#endregion

//#endregion

//#region Search Header Renderer

interface IPluginSearchHeaderTemplateData {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
}

class PluginSearchHeaderRenderer implements IListRenderer<IPluginSearchHeaderEntry, IPluginSearchHeaderTemplateData> {
	readonly templateId = 'pluginSearchHeader';

	renderTemplate(container: HTMLElement): IPluginSearchHeaderTemplateData {
		container.classList.add('plugin-search-header');
		const label = DOM.append(container, $('.plugin-search-header-label'));
		return { container, label };
	}

	renderElement(element: IPluginSearchHeaderEntry, _index: number, templateData: IPluginSearchHeaderTemplateData): void {
		templateData.label.textContent = element.label;
		templateData.container.classList.toggle('available-to-install', element.id === 'plugin-search-available');
	}

	disposeTemplate(): void { }
}

//#endregion

//#region Installed Plugin Renderer (reuses .mcp-server-item CSS)

interface IPluginInstalledItemTemplateData {
	readonly container: HTMLElement;
	readonly syncToggleContainer: HTMLElement;
	readonly name: HTMLElement;
	readonly managedTag: OrganizationManagedTag;
	readonly teamTag: TeamProvidedTag;
	readonly location: MiddleEllipsisPathLabel;
	readonly metadata: HTMLElement;
	readonly actions: HTMLElement;
	readonly templateDisposables: DisposableStore;
	readonly disposables: DisposableStore;
	currentItemId: string | undefined;
}

export class PluginInstalledItemRenderer implements IListRenderer<IPluginInstalledItemEntry, IPluginInstalledItemTemplateData> {
	readonly templateId = 'pluginInstalledItem';
	private readonly _templates = new Set<IPluginInstalledItemTemplateData>();
	private _focusedItemId: string | undefined;

	constructor(
		private readonly _harnessService: ICustomizationHarnessService,
		private readonly _hoverService: IHoverService,
		private readonly _renderActions: (item: IHarnessPluginItem, container: HTMLElement, actions: HTMLElement, disposables: DisposableStore) => void,
		private readonly _showSyncToggle = true,
	) { }

	renderTemplate(container: HTMLElement): IPluginInstalledItemTemplateData {
		container.classList.add('plugin-list-item', 'plugin-installed-item');

		const syncToggleContainer = DOM.append(container, $('.item-sync-toggle'));
		const details = DOM.append(container, $('.plugin-list-item-details'));
		const nameRow = DOM.append(details, $('.plugin-list-item-name-row'));
		const name = DOM.append(nameRow, $('.plugin-list-item-name'));
		const templateDisposables = new DisposableStore();
		const managedTag = templateDisposables.add(new OrganizationManagedTag(nameRow, this._hoverService));
		const teamTag = templateDisposables.add(new TeamProvidedTag(nameRow, this._hoverService));
		const location = templateDisposables.add(new MiddleEllipsisPathLabel(DOM.append(details, $('.plugin-list-item-location'))));
		const metadata = DOM.append(details, $('.plugin-list-item-metadata'));
		const actions = DOM.append(container, $('.plugin-list-item-action'));
		templateDisposables.add(stopListRowActionKeyDownPropagation(syncToggleContainer));
		templateDisposables.add(stopListRowActionKeyDownPropagation(actions));

		const template = { container, syncToggleContainer, name, managedTag, teamTag, location, metadata, actions, templateDisposables, disposables: new DisposableStore(), currentItemId: undefined };
		this._templates.add(template);
		return template;
	}

	renderElement(element: IPluginInstalledItemEntry, _index: number, templateData: IPluginInstalledItemTemplateData): void {
		templateData.disposables.clear();
		const { plugin } = element.item;
		templateData.currentItemId = plugin.id;

		templateData.name.textContent = formatDisplayName(element.item.name);
		const organizationControl = getHarnessPluginOrganizationControl(plugin);
		templateData.managedTag.update(organizationControl);
		templateData.teamTag.update(isTeamProvidedVisible(plugin.teamProvided, organizationControl !== undefined) ? getTeamProvidedPluginTooltip() : undefined);

		templateData.location.set(element.item.location);
		templateData.metadata.textContent = getHarnessPluginMetadata(plugin);
		templateData.metadata.style.display = templateData.metadata.textContent ? '' : 'none';

		// Reflect enabled/disabled state on the container for visual styling. The
		// inline status badge ("Enabled"/"Disabled") is intentionally omitted —
		// items are already grouped under "Enabled Locally" / "Disabled Locally"
		// section headers, and the row's aria-label conveys state to screen readers.
		templateData.container.classList.toggle('disabled', !plugin.enablement.effective);

		const syncProvider = this._showSyncToggle ? this._harnessService.getActiveDescriptor().syncProvider : undefined;
		const pluginUri = plugin.contentUri;
		if (syncProvider && pluginUri) {
			templateData.syncToggleContainer.style.display = '';
			const disabled = syncProvider.isDisabled(pluginUri);
			const title = disabled
				? localize('enablePlugin', "Enable {0} for sync", element.item.name)
				: localize('disablePlugin', "Disable {0} from sync", element.item.name);
			const toggle = templateData.disposables.add(new CustomizationToggle({ ariaLabel: title, checked: !disabled }));
			templateData.syncToggleContainer.replaceChildren(toggle.domNode);
			templateData.disposables.add(toggle.onChange(checked => {
				syncProvider.setDisabled(pluginUri, !checked);
			}));
		} else {
			templateData.syncToggleContainer.style.display = 'none';
			templateData.syncToggleContainer.replaceChildren();
		}
		DOM.clearNode(templateData.actions);
		this._renderActions(element.item, templateData.container, templateData.actions, templateData.disposables);
		setVirtualizedRowActionsTabbable(templateData.actions, templateData.currentItemId === this._focusedItemId);
	}

	setFocusedItemId(itemId: string | undefined): void {
		this._focusedItemId = itemId;
		for (const template of this._templates) {
			setVirtualizedRowActionsTabbable(template.actions, template.currentItemId === itemId);
		}
	}

	disposeTemplate(templateData: IPluginInstalledItemTemplateData): void {
		this._templates.delete(templateData);
		templateData.disposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

//#endregion

//#region Remote Plugin Renderer

interface IPluginRemoteItemTemplateData {
	readonly container: HTMLElement;
	readonly name: HTMLElement;
	readonly badge: HTMLElement;
	readonly managedTag: OrganizationManagedTag;
	readonly teamTag: TeamProvidedTag;
	readonly description: HTMLElement;
	readonly metadata: HTMLElement;
	readonly statusIcon: HTMLElement;
	readonly actions: HTMLElement;
	readonly templateDisposables: DisposableStore;
	readonly disposables: DisposableStore;
	currentItemId: string | undefined;
}

/** Whether to show an Agent Host plugin as provided by the user's GitHub Team. */
function isRemotePluginTeamProvided(item: Pick<ICustomizationItem, 'teamProvided' | 'organizationControl'>): boolean {
	return isTeamProvidedVisible(item.teamProvided, item.organizationControl !== undefined);
}

function getRemotePluginDescription(item: ICustomizationItem): string | undefined {
	if (item.origin?.kind !== 'account') {
		return item.description;
	}
	const sourceLabel = item.origin.label ?? localize('pluginOrganizationSource', "Organization");
	return getCustomizationContributionSourceLabel('organization', sourceLabel);
}

export class PluginRemoteItemRenderer implements IListRenderer<IPluginRemoteItemEntry, IPluginRemoteItemTemplateData> {
	readonly templateId = 'pluginRemoteItem';
	private readonly _templates = new Set<IPluginRemoteItemTemplateData>();
	private _focusedItemId: string | undefined;

	constructor(
		private readonly _renderActions: (item: ICustomizationItem, actions: HTMLElement, disposables: DisposableStore) => void,
		private readonly _hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): IPluginRemoteItemTemplateData {
		container.classList.add('plugin-list-item', 'plugin-remote-item');

		const details = DOM.append(container, $('.plugin-list-item-details'));
		const nameRow = DOM.append(details, $('.plugin-list-item-name-row'));
		const name = DOM.append(nameRow, $('span.plugin-list-item-name'));
		const badge = DOM.append(nameRow, $('.inline-badge.item-badge'));
		const templateDisposables = new DisposableStore();
		const managedTag = templateDisposables.add(new OrganizationManagedTag(nameRow, this._hoverService));
		const teamTag = templateDisposables.add(new TeamProvidedTag(nameRow, this._hoverService));
		const description = DOM.append(details, $('.plugin-list-item-description'));
		const metadata = DOM.append(details, $('.plugin-list-item-metadata'));
		const statusIcon = DOM.append(container, $('.plugin-list-item-status-icon', { 'aria-hidden': 'true' }));
		const actions = DOM.append(container, $('.plugin-list-item-action'));
		templateDisposables.add(stopListRowActionKeyDownPropagation(actions));

		const template = { container, name, badge, managedTag, teamTag, description, metadata, statusIcon, actions, templateDisposables, disposables: new DisposableStore(), currentItemId: undefined };
		this._templates.add(template);
		return template;
	}

	renderElement(element: IPluginRemoteItemEntry, _index: number, templateData: IPluginRemoteItemTemplateData): void {
		templateData.disposables.clear();
		templateData.currentItemId = getRemotePluginEntryId(element);
		templateData.name.textContent = formatDisplayName(element.item.name);

		if (element.item.badge) {
			templateData.badge.textContent = element.item.badge;
			templateData.badge.style.display = '';
			templateData.badge.title = element.item.badgeTooltip ?? '';
		} else {
			templateData.badge.textContent = '';
			templateData.badge.style.display = 'none';
			templateData.badge.title = '';
		}
		templateData.managedTag.update(element.item.organizationControl);
		templateData.teamTag.update(isRemotePluginTeamProvided(element.item) ? getTeamProvidedPluginTooltip() : undefined);

		const description = getRemotePluginDescription(element.item);
		if (description) {
			templateData.description.textContent = truncateToFirstLine(description);
			templateData.description.style.display = '';
		} else {
			templateData.description.textContent = '';
			templateData.description.style.display = 'none';
		}

		templateData.container.classList.toggle('disabled', element.item.enabled === false);
		templateData.metadata.textContent = isSyncedFromClientCustomizationItem(element.item)
			? localize('clientPluginMetadata', "VS Code")
			: localize('sessionPluginMetadata', "Agent host");
		renderRemotePluginStatusIcon(templateData.statusIcon, element.item, this._hoverService, templateData.disposables);
		DOM.clearNode(templateData.actions);
		this._renderActions(element.item, templateData.actions, templateData.disposables);
		setVirtualizedRowActionsTabbable(templateData.actions, templateData.currentItemId === this._focusedItemId);
	}

	setFocusedItemId(itemId: string | undefined): void {
		this._focusedItemId = itemId;
		for (const template of this._templates) {
			setVirtualizedRowActionsTabbable(template.actions, template.currentItemId === itemId);
		}
	}

	disposeTemplate(templateData: IPluginRemoteItemTemplateData): void {
		this._templates.delete(templateData);
		templateData.disposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

export function getRemotePluginDisabledLabel(item: Pick<ICustomizationItem, 'disabledReason'>): string {
	return getCustomizationDisabledLabel(item.disabledReason);
}

//#endregion

//#region Marketplace Plugin Renderer (reuses .mcp-gallery-item CSS)

interface IPluginMarketplaceItemTemplateData {
	readonly container: HTMLElement;
	readonly name: HTMLElement;
	readonly recommendedBadge: HTMLElement;
	readonly managedTag: OrganizationManagedTag;
	readonly publisher: HTMLElement;
	readonly description: HTMLElement;
	readonly metadata: HTMLElement;
	readonly installButton: Button;
	readonly elementDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
	currentItemId: string | undefined;
}

const PLUGIN_MARKETPLACE_ITEM_TEMPLATE_ID = 'pluginMarketplaceItem';

export class PluginMarketplaceItemRenderer implements IListRenderer<IPluginMarketplaceItemEntry, IPluginMarketplaceItemTemplateData> {
	readonly templateId = PLUGIN_MARKETPLACE_ITEM_TEMPLATE_ID;
	private readonly _templates = new Set<IPluginMarketplaceItemTemplateData>();
	private _focusedItemId: string | undefined;

	constructor(
		private readonly isInstalled: (item: IHarnessMarketplacePluginItem) => boolean,
		private readonly install: (item: IHarnessMarketplacePluginItem) => Promise<void>,
		private readonly notificationService: INotificationService,
		private readonly hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): IPluginMarketplaceItemTemplateData {
		container.classList.add('plugin-list-item', 'plugin-marketplace-item');
		const details = DOM.append(container, $('.plugin-list-item-details'));
		const nameRow = DOM.append(details, $('.plugin-list-item-name-row'));
		const name = DOM.append(nameRow, $('.plugin-list-item-name'));
		const recommendedBadge = DOM.append(nameRow, $('.inline-badge.plugin-recommended-badge'));
		recommendedBadge.textContent = localize('recommendedBadge', "Recommended");
		const templateDisposables = new DisposableStore();
		const managedTag = templateDisposables.add(new OrganizationManagedTag(nameRow, this.hoverService));
		const description = DOM.append(details, $('.plugin-list-item-description'));
		const publisher = DOM.append(details, $('.plugin-list-item-source'));
		const metadata = DOM.append(details, $('.plugin-list-item-metadata'));
		const actionContainer = DOM.append(container, $('.plugin-list-item-action'));
		const installButton = new Button(actionContainer, {
			...getButtonStyles({ buttonSecondaryHoverBackground: undefined }),
			secondary: true,
		});
		installButton.element.classList.add('plugin-list-item-install-button');

		templateDisposables.add(installButton);
		templateDisposables.add(DOM.addDisposableGenericMouseDownListener(installButton.element, event => DOM.EventHelper.stop(event, true)));
		templateDisposables.add(stopListRowActionKeyDownPropagation(actionContainer));

		const template = { container, name, recommendedBadge, managedTag, publisher, description, metadata, installButton, elementDisposables: new DisposableStore(), templateDisposables, currentItemId: undefined };
		this._templates.add(template);
		return template;
	}

	renderElement(element: IPluginMarketplaceItemEntry, _index: number, templateData: IPluginMarketplaceItemTemplateData): void {
		templateData.elementDisposables.clear();
		templateData.currentItemId = getMarketplacePluginEntryId(element);

		const { entry } = element.item;
		templateData.name.textContent = entry.displayName;
		templateData.recommendedBadge.style.display = entry.recommendation ? '' : 'none';
		if (entry.recommendation) {
			templateData.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(templateData.recommendedBadge, { content: getMarketplacePluginRecommendationTooltip(entry.recommendation) }));
		}
		templateData.managedTag.update(getMarketplacePluginOrganizationControl(entry));
		templateData.publisher.textContent = '';
		templateData.publisher.style.display = 'none';
		templateData.description.textContent = entry.description || '';
		templateData.metadata.textContent = '';
		templateData.metadata.style.display = 'none';
		templateData.installButton.setTitle('');

		if (this.isInstalled(element.item)) {
			templateData.installButton.label = localize('installed', "Installed");
			templateData.installButton.enabled = false;
			this.updateInstallButtonTabbability(templateData);
			return;
		}

		templateData.installButton.label = localize('install', "Install");
		if (entry.organizationRequiredEnabled === false) {
			templateData.installButton.enabled = false;
			templateData.installButton.setTitle(getPluginInstallBlockedByOrganizationMessage());
			this.updateInstallButtonTabbability(templateData);
			return;
		}
		templateData.installButton.enabled = true;
		this.updateInstallButtonTabbability(templateData);

		templateData.elementDisposables.add(templateData.installButton.onDidClick(async event => {
			DOM.EventHelper.stop(event, true);
			templateData.installButton.label = localize('installing', "Installing...");
			templateData.installButton.enabled = false;
			try {
				await this.install(element.item);
				templateData.installButton.label = localize('installed', "Installed");
				this.updateInstallButtonTabbability(templateData);
			} catch (error) {
				templateData.installButton.label = localize('install', "Install");
				templateData.installButton.enabled = true;
				this.updateInstallButtonTabbability(templateData);
				if (!isCancellationError(error)) {
					this.notificationService.error(localize('pluginInstallFailed', "Unable to install plugin: {0}", getErrorMessage(error)));
				}
			}
		}));
	}

	setFocusedItemId(itemId: string | undefined): void {
		this._focusedItemId = itemId;
		for (const template of this._templates) {
			this.updateInstallButtonTabbability(template);
		}
	}

	private updateInstallButtonTabbability(templateData: IPluginMarketplaceItemTemplateData): void {
		templateData.installButton.element.tabIndex = templateData.installButton.enabled && templateData.currentItemId === this._focusedItemId ? 0 : -1;
	}

	disposeTemplate(templateData: IPluginMarketplaceItemTemplateData): void {
		this._templates.delete(templateData);
		templateData.elementDisposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

//#endregion

//#region Helpers

/** A plugin installed in the active harness, as the Plugins section lists it. */
export interface IHarnessPluginItem {
	readonly plugin: ICustomizationPlugin;
	readonly name: string;
	readonly description: string;
	readonly location: string;
}

export function harnessPluginToItem(plugin: ICustomizationPlugin, labelService: ILabelService): IHarnessPluginItem {
	const contentUri = plugin.contentUri;
	const location = contentUri ? labelService.getUriLabel(dirname(contentUri), { relative: true }) : '';
	return {
		plugin,
		name: getHarnessPluginDisplayName(plugin),
		description: plugin.description ?? location,
		location,
	};
}

export function harnessPluginMatchesQuery(item: IHarnessPluginItem, query: string): boolean {
	return customizationSearchMatchesAny(query, [item.name, item.description, item.location]);
}

/** Summarizes what a plugin contains, such as "4 agents • 4 skills", or returns an empty string while that is unknown. */
export function getHarnessPluginMetadata(plugin: ICustomizationPlugin): string {
	// The summary names the kinds of customizations the agent uses; automations run outside of chat.
	return getHarnessPluginContentGroups(plugin.contents)
		.filter((group): group is Exclude<HarnessPluginContentGroup, { kind: 'automations' }> => group.kind !== 'automations')
		.slice(0, 2)
		.map(getContentGroupCountLabel)
		.join(' • ');
}

function getContentGroupCountLabel({ kind, items: { length } }: Exclude<HarnessPluginContentGroup, { kind: 'automations' }>): string {
	switch (kind) {
		case 'agents':
			return length === 1 ? localize('oneAgentContribution', "1 agent") : localize('manyAgentContributions', "{0} agents", length);
		case 'skills':
			return length === 1 ? localize('oneSkillContribution', "1 skill") : localize('manySkillContributions', "{0} skills", length);
		case 'commands':
			return length === 1 ? localize('oneCommandContribution', "1 command") : localize('manyCommandContributions', "{0} commands", length);
		case 'instructions':
			return length === 1 ? localize('oneInstructionContribution', "1 instruction") : localize('manyInstructionContributions', "{0} instructions", length);
		case 'mcp':
			return length === 1 ? localize('oneMcpContribution', "1 MCP server") : localize('manyMcpContributions', "{0} MCP servers", length);
		case 'hooks':
			return length === 1 ? localize('oneHookContribution', "1 hook") : localize('manyHookContributions', "{0} hooks", length);
	}
}

/**
 * Lists the plugins that match `query` of the available marketplaces of `inventory`, the marketplaces that
 * `operations` of `harnessOperations` listed. Rejects when no marketplace can be read.
 */
async function queryHarnessMarketplacePlugins(
	harnessOperations: ICustomizationHarnessOperations,
	operations: ICustomizationMarketplaceOperations,
	inventory: ICustomizationInventory<ICustomizationMarketplace>,
	query: string,
	token: CancellationToken,
): Promise<IHarnessMarketplacePluginItem[]> {
	const results = await Promise.allSettled(inventory.items.filter(marketplace => marketplace.available).map(async marketplace => {
		const items: IHarnessMarketplacePluginItem[] = [];
		let cursor: string | undefined;
		do {
			const page = await operations.query(marketplace.id, { query, cursor }, token);
			items.push(...page.items.map(entry => ({ marketplace, entry, pluginName: getMarketplacePluginName(entry), harnessOperations })));
			cursor = page.nextCursor !== cursor ? page.nextCursor : undefined;
		} while (cursor !== undefined && !token.isCancellationRequested);
		return items;
	}));
	const rejected = results.find(result => result.status === 'rejected');
	if (rejected && results.every(result => result.status === 'rejected')) {
		throw rejected.reason;
	}
	return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}
function compareHarnessPluginItems(a: IHarnessPluginItem, b: IHarnessPluginItem): number {
	return formatDisplayName(a.name).localeCompare(formatDisplayName(b.name));
}

/** Splits the plugins by the level that decides their activation: a workspace override, the harness itself, or the user. */
export function partitionHarnessPluginItemsByScope(items: readonly IHarnessPluginItem[]): { readonly user: IHarnessPluginItem[]; readonly workspace: IHarnessPluginItem[]; readonly builtin: IHarnessPluginItem[] } {
	const workspace = items.filter(item => typeof item.plugin.enablement.workspace === 'boolean' || item.plugin.scope === AICustomizationScopes.workspace);
	const builtin = items.filter(item => !workspace.includes(item) && item.plugin.scope === AICustomizationScopes.application);
	return {
		user: items.filter(item => !workspace.includes(item) && !builtin.includes(item)),
		workspace,
		builtin,
	};
}

function getRemotePluginStatusLabel(item: ICustomizationItem): string {
	const hasEnablementToggle = item.actions?.some(action => action.checked !== undefined);
	if (item.enabled === false && !hasEnablementToggle) {
		return getRemotePluginDisabledLabel(item);
	}

	switch (item.status) {
		case 'loading':
			return localize('remotePluginLoading', "Loading");
		case 'loaded':
			return hasEnablementToggle ? '' : localize('remotePluginLoaded', "Loaded");
		case 'degraded':
			return localize('remotePluginDegraded', "Warning");
		case 'error':
			return localize('remotePluginError', "Error");
		default:
			return '';
	}
}

function getRemotePluginStatusDescription(item: ICustomizationItem): string {
	if (item.statusMessage && item.actions?.some(action => action.checked !== undefined)) {
		return item.statusMessage;
	}
	const label = getRemotePluginStatusLabel(item);
	return label && item.statusMessage
		? localize('remotePluginStatusWithMessage', "{0}: {1}", label, item.statusMessage)
		: label;
}

function renderRemotePluginStatusIcon(statusIcon: HTMLElement, item: ICustomizationItem, hoverService: IHoverService, disposables: DisposableStore): void {
	statusIcon.className = 'plugin-list-item-status-icon';
	statusIcon.style.display = 'none';
	if (item.enabled === false && !item.actions?.some(action => action.checked !== undefined)) {
		return;
	}

	switch (item.status) {
		case 'loading':
			statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.loading), 'loading', 'codicon-modifier-spin');
			break;
		case 'degraded':
			statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.warning), 'warning');
			break;
		case 'error':
			statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.error), 'error');
			break;
		default:
			return;
	}

	statusIcon.style.display = '';
	disposables.add(hoverService.setupManagedHover(getDefaultHoverDelegate('element'), statusIcon, getRemotePluginStatusDescription(item)));
}

function getRemotePluginAriaLabel(item: ICustomizationItem): string {
	const name = formatDisplayName(item.name);
	const description = getRemotePluginDescription(item);
	const nameAndDescription = description ? localize('pluginItemAriaLabel', "{0}. {1}", name, truncateToFirstLine(description)) : name;
	const statusDescription = getRemotePluginStatusDescription(item);
	const label = isSyncedFromClientCustomizationItem(item)
		? statusDescription
			? localize('pluginClientItemAriaLabelWithStatus', "{0}. VS Code. Status: {1}", nameAndDescription, statusDescription)
			: localize('pluginClientItemAriaLabel', "{0}. VS Code", nameAndDescription)
		: statusDescription
			? localize('pluginSessionItemAriaLabelWithStatus', "{0}. Agent host. Status: {1}", nameAndDescription, statusDescription)
			: localize('pluginSessionItemAriaLabel', "{0}. Agent host", nameAndDescription);
	const reason = item.actions?.find(action => action.checked !== undefined && action.enabled === false)?.tooltip;
	const enablementLabel = reason ? localize('pluginEnablementUnavailableAria', "{0}. {1}", label, reason) : label;
	return withTeamProvidedPluginAriaLabel(withOrganizationManagedAriaLabel(enablementLabel, item.organizationControl), isRemotePluginTeamProvided(item));
}

//#endregion

/**
 * Widget that displays a list of agent plugins with marketplace browsing.
 * Follows the same patterns as {@link McpListWidget}.
 */
export class PluginListWidget extends Disposable {

	readonly element: HTMLElement;

	private readonly _onDidSelectPlugin = this._register(new Emitter<PluginDetailInput>());
	readonly onDidSelectPlugin = this._onDidSelectPlugin.event;

	private readonly _onDidChangeItemCount = this._register(new Emitter<number>());
	readonly onDidChangeItemCount = this._onDidChangeItemCount.event;

	private readonly _onDidRequestBrowse = this._register(new Emitter<void>());
	readonly onDidRequestBrowse = this._onDidRequestBrowse.event;

	private sectionTitleHeader!: HTMLElement;
	private sectionLink!: HTMLAnchorElement;
	private browseCustomizationsButton!: Button;
	private manageMarketplacesButton!: Button;
	private marketplaceBackContainer!: HTMLElement;
	private searchAndButtonContainer!: HTMLElement;
	private searchInput!: InputBox;
	private listContainer!: HTMLElement;
	private list!: WorkbenchObjectTree<IPluginListEntry>;
	private emptyContainer!: HTMLElement;
	private emptyText!: HTMLElement;
	private emptySubtext!: HTMLElement;
	private disabledContainer!: HTMLElement;
	private disabledIcon!: HTMLElement;
	private disabledMessage!: HTMLElement;
	private readonly disabledLinkListener = this._register(new MutableDisposable());
	/** Identifies the message in `disabledMessage`, so unchanged state doesn't rebuild it and drop focus. */
	private renderedDisabledMessage: string | undefined;
	private backButtonContainer!: HTMLElement;
	private backButton!: Button;
	private installedCreateButton: Button | undefined;
	private _pendingPluginScopeChanges: ISettableObservable<ReadonlySet<string>> | undefined;

	/** The customization operations of the active harness. */
	private readonly harnessOperations: IObservable<ICustomizationHarnessOperations | undefined>;
	/** The plugin management of the active harness, while the harness offers it. */
	private readonly pluginOperations: IObservable<ICustomizationPluginOperations | undefined>;
	/** The marketplace management of the active harness while Browse can list marketplace plugins. */
	private readonly marketplaceOperations: IObservable<ICustomizationMarketplaceOperations | undefined>;
	private installedItems: IHarnessPluginItem[] = [];
	/** The session's plugins that the harness reports besides its installed plugins, filtered by the search. */
	private remoteItems: ICustomizationItem[] = [];
	private marketplaceItems: IHarnessMarketplacePluginItem[] = [];
	private readonly marketplaceSnapshot = new PluginMarketplaceSnapshotModel();
	private searchQuery: string = '';
	private currentTreeGroups: readonly ICustomizationTreeGroup<IPluginListEntry>[] = [];
	private browseMode: boolean = false;
	/** Groups the user collapsed, restored whenever the tree is re-rendered without a search or browsing the marketplace. */
	private readonly collapsedGroups = new Set<string>();
	private readonly visible = observableValue(this, false);
	/** The plugins of the harness's marketplaces that matched the last query, until the marketplaces change. */
	private marketplaceQueryResults: { readonly inventory: ICustomizationInventory<ICustomizationMarketplace>; readonly query: string; readonly items: readonly IHarnessMarketplacePluginItem[] } | undefined;
	private narrowLayout = false;
	private wideLayout = false;
	private lastHeight: number = 0;
	private lastWidth: number = 0;
	private lastHeaderHeight = 0;
	private _layoutDeferred = false;
	private marketplaceCts: CancellationTokenSource | undefined;
	private marketplaceSnapshotCts: CancellationTokenSource | undefined;
	private readonly delayedFilter = new Delayer<void>(200);
	private readonly delayedMarketplaceSearch = new Delayer<void>(400);
	private filterGeneration = 0;
	private readonly updateCommandRunning = observableValue(this, false);

	constructor(
		private readonly marketplaceBrowsingAvailable = !isWeb,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILabelService private readonly labelService: ILabelService,
		@ICommandService private readonly commandService: ICommandService,
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@IAICustomizationItemsModel private readonly itemsModel: IAICustomizationItemsModel,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICustomizationMarketplaceService private readonly customizationMarketplaceService: ICustomizationMarketplaceService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
		@IPluginUpdatesService private readonly pluginUpdatesService: IPluginUpdatesService,
	) {
		super();
		this.harnessOperations = this.harnessService.activeOperations;
		this.pluginOperations = derived(this, reader => this.harnessOperations.read(reader)?.plugins.read(reader));
		const legacyMarketplaceEnabled = observableConfigValue<boolean | undefined>(CustomizationMarketplaceConfiguration.MarketplaceEnabled, undefined, this.configurationService);
		// Browse reads the harness's marketplaces only while it can show them.
		this.marketplaceOperations = derived(this, reader => this.visible.read(reader) && this.isBrowseMarketplaceAvailable() && legacyMarketplaceEnabled.read(reader) !== true
			? this.harnessOperations.read(reader)?.marketplaces.read(reader)
			: undefined);
		this.element = $('.mcp-list-widget.plugin-list-widget'); // reuse MCP shell, add plugin-specific row styling
		this.create();
		const resizeObserver = this._register(new DOM.DisposableResizeObserver(
			'PluginListWidget',
			() => this.updateResponsiveLayout(this.element.offsetWidth),
			DOM.getWindow(this.element),
		));
		this._register(resizeObserver.observe(this.element));
		this.updateAccessState();
		this._register(this.managedSettingsService.onDidChangeManagedSettings(() => this.updateAccessState()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.PluginsEnabled)) {
				this.updateAccessState();
			}
			if (affectsCustomizationDiscoveryAvailability(e, this.customizationMarketplaceService)) {
				this.updateHeaderActions();
				this.marketplaceCts?.dispose(true);
				this.marketplaceSnapshotCts?.dispose(true);
				this.marketplaceSnapshot.reset();
				this.marketplaceItems = [];
				if (!shouldShowLegacyPluginMarketplace(this.configurationService) && this.browseMode) {
					this.toggleBrowseMode(false);
				}
				void this.refresh();
			}
		}));
		if (this.customizationMarketplaceService.onDidChangeSources) {
			this._register(this.customizationMarketplaceService.onDidChangeSources(() => {
				this.updateHeaderActions();
				void this.refresh();
			}));
		}
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.renderPluginTree()));
		this._register({
			dispose: () => {
				this.delayedFilter.cancel();
				this.delayedMarketplaceSearch.cancel();
				this.marketplaceCts?.dispose(true);
				this.marketplaceCts = undefined;
				this.marketplaceSnapshotCts?.dispose(true);
				this.marketplaceSnapshotCts = undefined;
			}
		});
	}

	private create(): void {
		// Section title header (title + description with inline learn more) at the top.
		this.sectionTitleHeader = DOM.append(this.element, $('.section-title-header'));
		const titleRow = DOM.append(this.sectionTitleHeader, $('.section-title-row'));
		const sectionTitle = DOM.append(titleRow, $('h2.section-title'));
		sectionTitle.textContent = localize('plugins', "Plugins");
		const titleActions = DOM.append(titleRow, $('.section-title-actions'));
		const browseLabel = localize('browsePlugins', "Browse");
		this.browseCustomizationsButton = this._register(new Button(titleActions, {
			...defaultButtonStyles,
			secondary: true,
			small: true,
			title: browseLabel,
			ariaLabel: browseLabel,
		}));
		this.browseCustomizationsButton.label = browseLabel;
		this._register(this.browseCustomizationsButton.onDidClick(() => this._onDidRequestBrowse.fire()));
		const manageLabel = localize('manageMarketplaces', "Manage Marketplaces");
		this.manageMarketplacesButton = this._register(new Button(titleActions, {
			...defaultButtonStyles,
			secondary: true,
			small: true,
			title: manageLabel,
			ariaLabel: manageLabel,
		}));
		this.manageMarketplacesButton.label = manageLabel;
		this._register(this.manageMarketplacesButton.onDidClick(() => this.commandService.executeCommand(MANAGE_PLUGIN_MARKETPLACES_COMMAND_ID)));
		this.updateHeaderActions();
		const sectionTitleDescription = DOM.append(this.sectionTitleHeader, $('p.section-title-description'));
		const sectionTitleDescriptionText = DOM.append(sectionTitleDescription, $('span.section-title-description-text'));
		sectionTitleDescriptionText.textContent = localize('pluginsDescription', "Extend your AI agent with plugins that add commands, skills, agents, hooks, and MCP servers from reusable packages.");
		// Real whitespace text node between description and link so the gap collapses
		// when the link wraps to a new line (a CSS margin-left would push it inward).
		sectionTitleDescription.appendChild(document.createTextNode(' '));
		this.sectionLink = DOM.append(sectionTitleDescription, $('a.section-title-link')) as HTMLAnchorElement;
		this.sectionLink.textContent = localize('learnMorePlugins', "Learn more about agent plugins");
		this.sectionLink.href = 'https://code.visualstudio.com/docs/agent-customization/agent-plugins?referrer=in-product';
		this._register(DOM.addDisposableListener(this.sectionLink, 'click', (e) => {
			e.preventDefault();
			const href = this.sectionLink.href;
			if (href) {
				this.openerService.open(URI.parse(href));
			}
		}));
		// Re-layout when the header height changes so the list's allotted
		// height stays in sync with the actual on-screen header size. Only
		// relayout when the header height actually changed to avoid redundant
		// work on DPR changes or width-only resizes.
		const targetWindow = DOM.getWindow(this.element);
		const headerObserver = this._register(new DOM.DisposableResizeObserver(
			'PluginListWidget.sectionTitleHeader',
			() => {
				if (this.lastWidth <= 0 || this.lastHeight <= 0) {
					return;
				}
				const headerHeight = this.sectionTitleHeader.offsetHeight;
				if (headerHeight === this.lastHeaderHeight) {
					return;
				}
				this.layout(this.lastHeight, this.lastWidth);
			},
			targetWindow,
		));
		this._register(headerObserver.observe(this.sectionTitleHeader));

		this.marketplaceBackContainer = DOM.append(this.element, $('.plugin-marketplace-back-container'));
		this.marketplaceBackContainer.style.display = 'none';
		const backToInstalledLabel = localize('backToInstalledPlugins', "Back to Installed");
		this.backButtonContainer = DOM.append(this.marketplaceBackContainer, $('.list-add-button-container'));
		this.backButton = this._register(new Button(this.backButtonContainer, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			supportIcons: true,
			title: backToInstalledLabel,
			ariaLabel: backToInstalledLabel,
		}));
		this.backButton.element.classList.add('list-add-button', 'plugin-card-ghost-button');
		this.backButton.label = `$(${Codicon.arrowLeft.id}) ${backToInstalledLabel}`;
		this._register(this.backButton.onDidClick(() => this.toggleBrowseMode(false)));

		// Search and button container
		this.searchAndButtonContainer = DOM.append(this.element, $('.list-search-and-button-container'));

		// Search container
		const searchContainer = DOM.append(this.searchAndButtonContainer, $('.list-search-container'));
		this.searchInput = this._register(new InputBox(searchContainer, this.contextViewService, {
			placeholder: localize('searchPluginsPlaceholder', "Search plugins..."),
			ariaLabel: localize('searchPluginsAriaLabel', "Search plugins..."),
			inputBoxStyles: defaultInputBoxStyles,
		}));

		this._register(this.searchInput.onDidChange(() => {
			this.searchQuery = this.searchInput.value;
			this.marketplaceCts?.dispose(true);
			this.marketplaceCts = undefined;
			if (this.browseMode) {
				this.delayedMarketplaceSearch.trigger(() => this.queryMarketplace());
			} else if (this.searchQuery.trim()) {
				this.delayedMarketplaceSearch.trigger(() => this.queryPluginSearch());
			} else {
				this.delayedMarketplaceSearch.cancel();
				this.marketplaceItems = [];
				this.searchInput.hideMessage();
				this.delayedFilter.trigger(() => this.filterPlugins());
			}
		}));

		// Empty state
		this.emptyContainer = DOM.append(this.element, $('.mcp-empty-state'));
		// Hidden until the list is rendered, so laying the list out first doesn't leave room for it.
		this.emptyContainer.style.display = 'none';
		const emptyHeader = DOM.append(this.emptyContainer, $('.empty-state-header'));
		this.emptyText = DOM.append(emptyHeader, $('.empty-text'));
		this.emptySubtext = DOM.append(this.emptyContainer, $('.empty-subtext'));

		// Disabled (access blocked) state — shown when chat.plugins.enabled is false,
		// either by user setting or by enterprise policy.
		this.disabledContainer = DOM.append(this.element, $('.mcp-disabled-state'));
		const disabledHeader = DOM.append(this.disabledContainer, $('.empty-state-header'));
		this.disabledIcon = DOM.append(disabledHeader, $('.empty-icon'));
		const disabledText = DOM.append(disabledHeader, $('.empty-text'));
		disabledText.textContent = localize('pluginsDisabledTitle', "Plugins are disabled");
		this.disabledMessage = DOM.append(this.disabledContainer, $('.empty-subtext'));

		// List container
		this.listContainer = DOM.append(this.element, $('.mcp-list-container.customization-tree-container'));

		// Section footer (removed — see section-title-header at top)

		// Create list
		const delegate = new PluginItemDelegate();
		const groupHeaderRenderer = new CustomizationGroupHeaderRenderer<IPluginGroupHeaderEntry>(
			'pluginGroupHeader',
			this.hoverService,
			(entry, container, disposables) => this.renderPluginTreeGroupActions(entry, container, disposables),
		);
		const searchHeaderRenderer = new PluginSearchHeaderRenderer();
		const installedRenderer = new PluginInstalledItemRenderer(this.harnessService, this.hoverService, (item, container, actions, disposables) => this.renderInstalledListActions(item, container, actions, disposables), false);
		const remoteRenderer = new PluginRemoteItemRenderer((item, actions, disposables) => this.renderRemoteListActions(item, actions, disposables), this.hoverService);
		const marketplaceRenderer = new PluginMarketplaceItemRenderer(item => this.isInstalledFromMarketplace(item), async item => { await installHarnessMarketplacePlugin(item); }, this.notificationService, this.hoverService);

		this.list = this._register(this.instantiationService.createInstance(
			WorkbenchObjectTree<IPluginListEntry>,
			'PluginManagementList',
			this.listContainer,
			delegate,
			[
				asTreeRenderer(groupHeaderRenderer),
				asTreeRenderer(searchHeaderRenderer),
				asTreeRenderer(installedRenderer),
				asTreeRenderer(remoteRenderer),
				asTreeRenderer(marketplaceRenderer),
			],
			{
				indent: 8,
				renderIndentGuides: RenderIndentGuides.None,
				hideTwistiesOfChildlessElements: false,
				overrideStyles: customizationTreeStyles,
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				accessibilityProvider: {
					getAriaLabel: element => this.getPluginEntryAriaLabel(element),
					getWidgetAriaLabel: () => {
						return localize('pluginsListAriaLabel', "Plugins");
					}
				},
				openOnSingleClick: true,
				identityProvider: { getId: element => this.getPluginEntryId(element) },
			}
		));

		this._register(this.list.onDidOpen(e => {
			if (e.element) {
				this.openPluginEntry(e.element);
			}
		}));
		this._register(this.list.onDidChangeFocus(event => {
			const entry = event.elements[0];
			installedRenderer.setFocusedItemId(entry?.type === 'plugin-item' ? entry.item.plugin.id : undefined);
			remoteRenderer.setFocusedItemId(entry?.type === 'remote-item' ? getRemotePluginEntryId(entry) : undefined);
			marketplaceRenderer.setFocusedItemId(entry?.type === 'marketplace-item' ? getMarketplacePluginEntryId(entry) : undefined);
		}));
		this._register(this.list.onDidChangeCollapseState(event => {
			const entry = event.node.element;
			if (entry?.type === 'group-header' && !this.isFilteringPluginTree()) {
				if (event.node.collapsed) {
					this.collapsedGroups.add(entry.group);
				} else {
					this.collapsedGroups.delete(entry.group);
				}
			}
		}));
		this._register(this.list.onDidFocus(() => {
			focusFirstCustomizationTreeItem<IPluginListEntry>(this.list, this.getVisiblePluginEntries(), entry => entry.type !== 'group-header', entry => isCustomizationTreeEntryVisible(this.list, entry));
		}));

		// Handle context menu
		this._register(this.list.onContextMenu(e => this.onContextMenu(e)));

		// Listen to the harness's plugins
		this._register(autorun(reader => {
			this.pluginOperations.read(reader)?.plugins.read(reader);
			// The marketplace results only change which plugins they leave out, so they don't show as loading again.
			void this.refresh({ quiet: true });
		}));
		this._register(autorun(reader => {
			const operations = this.marketplaceOperations.read(reader);
			// Adding, removing, or refreshing a marketplace changes what Browse lists.
			operations?.marketplaces.read(reader);
			this.marketplaceItems = [];
			this.marketplaceSnapshotCts?.dispose(true);
			this.marketplaceSnapshot.reset();
			if (operations) {
				void this.refresh();
			}
		}));

		// Re-render when the active harness changes (sync checkboxes may appear/disappear)
		this._register(autorun(reader => {
			this.harnessService.activeHarness.read(reader);
			this.updateToolbarActions();
			if (!this.browseMode) {
				void this.refresh();
			}
		}));

		// Re-render when the active harness's remote item provider reports changes
		const itemProviderChangeDisposable = this._register(new MutableDisposable());
		this._register(autorun(reader => {
			this.harnessService.activeHarness.read(reader);
			const itemProvider = this.harnessService.getActiveDescriptor().itemProvider;
			if (itemProvider) {
				itemProviderChangeDisposable.value = itemProvider.onDidChange(() => {
					if (!this.browseMode) {
						void this.refresh();
					}
				});
			} else {
				itemProviderChangeDisposable.clear();
			}
		}));

		this.updateToolbarActions();

		// Initial refresh
		void this.refresh();
	}

	/** Shows the current results. `quiet` keeps the shown marketplace results until the new ones are ready. */
	private async refresh(options?: { readonly quiet?: boolean }): Promise<void> {
		if (this.browseMode) {
			await this.queryMarketplace(options);
		} else if (this.searchQuery.trim()) {
			await this.queryPluginSearch();
		} else {
			this.filterPlugins();
		}
	}

	/** Shows the detail page of an installed or marketplace plugin row. */
	private openPluginEntry(entry: IPluginListEntry): void {
		if (entry.type === 'plugin-item') {
			const operations = this.pluginOperations.get();
			if (operations) {
				this._onDidSelectPlugin.fire({ plugin: entry.item.plugin, operations });
			}
		} else if (entry.type === 'marketplace-item') {
			this._onDidSelectPlugin.fire(entry.item);
		}
		// Headers are labels only, and the session's other plugins are managed through their menu and switch.
	}

	private updateAccessState(): void {
		const inspect = this.configurationService.inspect<boolean>(ChatConfiguration.PluginsEnabled);
		const value = inspect.value ?? inspect.defaultValue;
		const disabled = value === false;
		const policyLocked = inspect.policyValue === false;

		this.element.classList.toggle('access-disabled', disabled);

		if (disabled) {
			this.disabledIcon.className = 'empty-icon';
			this.disabledIcon.classList.add(...ThemeIcon.asClassNameArray(policyLocked ? Codicon.shield : Codicon.plug));

			const supportUrl = policyLocked ? getManagedSupportUrl(this.managedSettingsService) : undefined;
			const messageKey = `${policyLocked}:${supportUrl ?? ''}`;
			if (this.renderedDisabledMessage !== messageKey) {
				this.renderedDisabledMessage = messageKey;
				const hadFocus = DOM.isAncestorOfActiveElement(this.disabledMessage);
				DOM.clearNode(this.disabledMessage);
				this.disabledLinkListener.clear();
				let link: HTMLElement | undefined;
				if (supportUrl) {
					this.disabledMessage.appendChild(document.createTextNode(localize('pluginsDisabledByPolicyPrefix', "Plugin integration in chat is disabled by your organization. ")));
					const supportLink = appendContactAdministratorLink(this.disabledMessage, 'mcp-disabled-settings-link', supportUrl, this.openerService, this.hoverService);
					this.disabledLinkListener.value = supportLink;
					link = supportLink.element;
				} else if (policyLocked) {
					this.disabledMessage.textContent = localize('pluginsDisabledByPolicy', "Plugin integration in chat is disabled by your organization. Contact your administrator for more information.");
				} else {
					this.disabledMessage.appendChild(document.createTextNode(localize('pluginsDisabledBySettingPrefix', "Plugins are disabled in settings. ")));
					const settingsLink = DOM.append(this.disabledMessage, $('a.mcp-disabled-settings-link')) as HTMLAnchorElement;
					settingsLink.textContent = localize('pluginsDisabledSettingLink', "Configure in settings.");
					settingsLink.href = '#';
					settingsLink.setAttribute('role', 'button');
					this.disabledLinkListener.value = DOM.addDisposableListener(settingsLink, 'click', (e) => {
						e.preventDefault();
						this.commandService.executeCommand('workbench.action.openSettings', `@id:${ChatConfiguration.PluginsEnabled}`);
					});
					link = settingsLink;
				}
				if (hadFocus) {
					link?.focus();
				}
			}
		} else {
			this.renderedDisabledMessage = undefined;
		}
	}

	private get pluginActions(): readonly ICustomizationItemAction[] {
		return this.harnessService.getActiveDescriptor().pluginActions ?? [];
	}

	private formatActionLabel(action: ICustomizationItemAction, iconOnly = false): string {
		if (!action.icon) {
			return action.label;
		}

		return iconOnly
			? `$(${action.icon.id})`
			: `$(${action.icon.id}) ${action.label}`;
	}

	private updateToolbarActions(): void {
		const browseMarketplaceAvailable = this.isBrowseMarketplaceAvailable();
		if (!browseMarketplaceAvailable && this.browseMode) {
			this.toggleBrowseMode(false);
		}

		this.marketplaceBackContainer.style.display = this.browseMode ? '' : 'none';
		this.updateInstalledCreateButtonLabel();
	}

	private updateInstalledCreateButtonLabel(): void {
		if (this.installedCreateButton) {
			this.installedCreateButton.label = this.narrowLayout
				? localize('createPluginNarrow', "Create")
				: localize('createPlugin', "Create Plugin");
		}
	}

	private updateResponsiveLayout(width: number): void {
		const narrow = width < 500;
		const wide = width >= 600;
		if (this.narrowLayout === narrow) {
			if (this.wideLayout !== wide) {
				this.wideLayout = wide;
				this.element.classList.toggle('wide-layout', wide);
			}
			return;
		}
		this.narrowLayout = narrow;
		this.wideLayout = wide;
		this.element.classList.toggle('narrow-layout', narrow);
		this.element.classList.toggle('wide-layout', wide);
		this.updateToolbarActions();
	}

	private isBrowseMarketplaceAvailable(): boolean {
		return this.marketplaceBrowsingAvailable;
	}

	getAddActions(): readonly ICustomizationItemAction[] {
		return [
			...this.pluginActions,
			{
				id: 'plugin.installFromSource',
				label: localize('installFromSourceShort', "Install from Source"),
				tooltip: localize('installFromSource', "Install Plugin from Source"),
				run: async () => {
					const installed = await this.commandService.executeCommand<boolean>('workbench.action.chat.installPluginFromSource', { skipReveal: true });
					// Return to the installed list so the newly installed plugin is
					// visible — source-installed plugins may not appear in the marketplace.
					if (installed && this.browseMode) {
						this.exitBrowseMode();
					}
				},
			},
		];
	}

	private hasPluginUpdateProvider(): boolean {
		return !!this.harnessService.getDescriptorForSession(this.harnessService.activeSessionResource.get())?.pluginUpdateProvider;
	}

	private async runUpdatePluginsAction(button: Button): Promise<void> {
		button.enabled = false;
		try {
			if (this.hasPluginUpdateProvider()) {
				// The command updates the plugins of both VS Code and the agent host, sequenced by the runtime.
				this.updateCommandRunning.set(true, undefined);
				await this.commandService.executeCommand(UpdateAgentPluginsCommandId);
				return;
			}
			const operations = this.pluginOperations.get();
			if (!operations?.update) {
				return;
			}
			const updated = await operations.update();
			if (updated.length === 0) {
				this.notificationService.info(localize('pluginsUpToDate', "Plugins are up to date."));
			}
		} catch (error) {
			this.notificationService.error(localize('pluginsUpdateFailed', "Failed to update plugins: {0}", getErrorMessage(error)));
		} finally {
			this.updateCommandRunning.set(false, undefined);
			// The command can return while SDK updates continue in the background, so don't re-enable over the service's busy state.
			button.enabled = !this.pluginUpdatesService.updating.get() && !this.pluginUpdatesService.state.get().loading;
		}
	}

	private async runPluginAction(action: ICustomizationItemAction): Promise<void> {
		if (action.enabled !== false) {
			await action.run();
		}
	}

	private showEmptySurface(): void {
		this.listContainer.style.display = 'none';
		this.emptyContainer.style.display = 'flex';
	}

	private getPluginEntryAriaLabel(element: IPluginListEntry): string | IObservable<string> {
		if (element.type === 'group-header') {
			return getCustomizationGroupAriaLabel(element.label, element.count, element.description);
		}
		if (element.type === 'search-header') {
			return element.label;
		}
		if (element.type === 'plugin-item') {
			const { plugin } = element.item;
			const details = [element.item.location, getHarnessPluginMetadata(plugin)].filter(detail => !!detail);
			const withDetails = details.reduce((label, detail) => localize('pluginInstalledItemAriaLabelWithDetail', "{0}. {1}", label, detail), formatDisplayName(element.item.name));
			const label = plugin.enablement.effective
				? localize('pluginInstalledItemAriaLabelEnabled', "{0}. Enabled", withDetails)
				: localize('pluginInstalledItemAriaLabelDisabled', "{0}. Disabled", withDetails);
			const organizationControl = getHarnessPluginOrganizationControl(plugin);
			return withTeamProvidedPluginAriaLabel(
				withOrganizationManagedAriaLabel(label, organizationControl),
				isTeamProvidedVisible(plugin.teamProvided, organizationControl !== undefined),
			);
		}
		if (element.type === 'remote-item') {
			return getRemotePluginAriaLabel(element.item);
		}
		const name = formatDisplayName(element.item.entry.displayName);
		const description = element.item.entry.description ? truncateToFirstLine(element.item.entry.description) : undefined;
		const nameAndDescription = description ? localize('pluginItemAriaLabel', "{0}. {1}", name, description) : name;
		const marketplaceLabel = localize('pluginMarketplaceItemAriaLabel', "{0}. From {1}", nameAndDescription, element.item.marketplace.label);
		const recommendation = element.item.entry.recommendation;
		const label = recommendation
			? localize('pluginMarketplaceItemAriaLabelRecommended', "{0}. {1}", marketplaceLabel, getMarketplacePluginRecommendationTooltip(recommendation))
			: marketplaceLabel;
		return withOrganizationManagedAriaLabel(label, getMarketplacePluginOrganizationControl(element.item.entry));
	}

	private getPluginEntryId(element: IPluginListEntry): string {
		if (element.type === 'group-header' || element.type === 'search-header') {
			return element.id;
		}
		if (element.type === 'marketplace-item') {
			return getMarketplacePluginEntryId(element);
		}
		if (element.type === 'remote-item') {
			return element.item.itemKey ?? `remote-${element.item.groupKey ?? 'default'}-${element.item.uri.toString()}`;
		}
		return `plugin:${element.item.plugin.id}`;
	}

	private renderInstalledListActions(item: IHarnessPluginItem, _row: HTMLElement, actions: HTMLElement, disposables: DisposableStore): void {
		const operations = this.pluginOperations.get();
		if (operations) {
			this.renderRemotePluginToggle(this.toHarnessPluginActionsTarget(item, operations), actions, disposables);
		}

		const more = disposables.add(new Button(actions, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			ariaLabel: localize('pluginMoreActionsAria', "More actions for {0}", item.name),
		}));
		more.element.classList.add('plugin-card-icon-button');
		more.icon = Codicon.ellipsis;
		disposables.add(DOM.addDisposableGenericMouseDownListener(more.element, event => DOM.EventHelper.stop(event, true)));
		disposables.add(more.onDidClick(event => {
			DOM.EventHelper.stop(event, true);
			this.showInstalledPluginActions(item, more.element);
		}));
	}

	private renderRemoteListActions(item: ICustomizationItem, actions: HTMLElement, disposables: DisposableStore): void {
		if (!item.actions?.length) {
			actions.style.display = 'none';
			return;
		}
		actions.style.display = '';
		this.renderRemotePluginToggle(item, actions, disposables);
		const more = disposables.add(new Button(actions, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			ariaLabel: localize('pluginMoreActionsAria', "More actions for {0}", item.name),
		}));
		more.element.classList.add('plugin-card-icon-button');
		more.icon = Codicon.ellipsis;
		disposables.add(DOM.addDisposableGenericMouseDownListener(more.element, event => DOM.EventHelper.stop(event, true)));
		disposables.add(more.onDidClick(event => {
			DOM.EventHelper.stop(event, true);
			this.showRemotePluginActions(item, more.element);
		}));
	}

	private renderRemotePluginToggle(item: IPluginActionsTarget, actions: HTMLElement, disposables: DisposableStore, scopeBadges?: HTMLElement[]): HTMLElement | undefined {
		const itemActions = this.getRemotePluginItemActions(item);
		const action = itemActions.find(action => action.checked !== undefined);
		if (!action) {
			return undefined;
		}
		const label = action.scope === 'workspace'
			? localize('pluginWorkspaceEnablementAria', "Plugin enablement for {0}. Workspace scope. {1}", item.name, action.tooltip ?? action.label)
			: localize('pluginEnablementAria', "Plugin enablement for {0}. {1}", item.name, action.tooltip ?? action.label);
		let scopeBadge: Button | undefined;
		const scopeAction = itemActions.find(candidate => candidate.checked === undefined && candidate.scope === 'global');
		if (action.scope === 'workspace') {
			const badge = disposables.add(new Button(actions, {
				...getButtonStyles({
					buttonSecondaryBackground: undefined,
					buttonSecondaryForeground: undefined,
					buttonSecondaryHoverBackground: undefined,
					buttonSecondaryBorder: undefined,
				}),
				secondary: true,
				ariaLabel: localize('pluginWorkspaceScopeAria', "Manage enablement scope for {0}. Current scope: this workspace.", item.name),
				title: false,
			}));
			scopeBadge = badge;
			badge.element.classList.add('inline-badge', 'plugin-scope-badge');
			scopeBadges?.push(badge.element);
			badge.element.setAttribute('aria-haspopup', 'menu');
			badge.element.setAttribute('aria-expanded', 'false');
			badge.label = localize('pluginWorkspaceScopeBadge', "This Workspace");
			badge.enabled = scopeAction !== undefined && scopeAction.enabled !== false;
			disposables.add(this.hoverService.setupDelayedHover(badge.element, {
				content: scopeAction?.enabled === false && scopeAction.tooltip ? scopeAction.tooltip
					: localize('pluginWorkspaceScopeDescription', "Enablement is managed separately for this workspace."),
				style: HoverStyle.Pointer,
			}));
			disposables.add(DOM.addDisposableGenericMouseDownListener(badge.element, event => DOM.EventHelper.stop(event, true)));
			disposables.add(badge.onDidClick(event => {
				DOM.EventHelper.stop(event, true);
				if (!scopeAction) {
					return;
				}
				const menuDisposables = new DisposableStore();
				badge.element.setAttribute('aria-expanded', 'true');
				this.contextMenuService.showContextMenu({
					getAnchor: () => badge.element,
					getActions: () => this.getRemotePluginActions({ ...item, actions: [scopeAction] }).map(action => menuDisposables.add(action)),
					onHide: () => {
						menuDisposables.dispose();
						badge.element.setAttribute('aria-expanded', 'false');
						if (badge.element.isConnected) {
							badge.focus();
						}
					},
				});
			}));
		}
		const progress = DOM.append(actions, $('span.plugin-scope-progress', { 'aria-hidden': 'true' }));
		progress.classList.add(...ThemeIcon.asClassNameArray(ThemeIcon.modify(Codicon.loading, 'spin')));
		disposables.add(this.hoverService.setupDelayedHover(progress, {
			content: localize('pluginScopeChanging', "Changing scope..."),
			style: HoverStyle.Pointer,
		}));
		const toggle = disposables.add(new CustomizationToggle({
			ariaLabel: label,
			checked: item.enabled ?? action.checked,
			disabled: action.enabled === false,
			title: false,
		}));
		DOM.append(actions, toggle.domNode);
		const pending = this.getPendingPluginScopeChanges();
		const key = this.getPluginScopeChangeKey(item);
		disposables.add(autorun(reader => {
			const busy = pending.read(reader).has(key);
			progress.style.display = busy ? '' : 'none';
			actions.setAttribute('aria-busy', String(busy));
			toggle.disabled = busy || action.enabled === false;
			if (scopeBadge) {
				scopeBadge.enabled = !busy && scopeAction !== undefined && scopeAction.enabled !== false;
			}
		}));
		disposables.add(this.hoverService.setupDelayedHover(toggle.domNode, {
			content: action.tooltip ?? action.label,
			style: HoverStyle.Pointer,
		}));
		disposables.add(DOM.addDisposableGenericMouseDownListener(toggle.domNode, event => DOM.EventHelper.stop(event, true)));
		disposables.add(toggle.onChange(async () => {
			toggle.disabled = true;
			try {
				await action.run();
			} catch (error) {
				toggle.checked = item.enabled ?? action.checked ?? false;
				toggle.disabled = action.enabled === false;
				this.notificationService.error(localize('pluginEnablementFailed', "Unable to change plugin enablement: {0}", getErrorMessage(error)));
			}
		}));
		return toggle.domNode;
	}

	private renderPluginTree(): void {
		if (!this.list) {
			return;
		}

		const partitionedInstalledItems = partitionHarnessPluginItemsByScope(this.installedItems);
		const workspaceGroups = getAICustomizationWorkspaceGroups(this.workspaceContextService);
		// Plugins the harness reports itself belong to the scope they apply to
		// (a host-level install is the user's), not to a separate "remote" group.
		const { host: hostItems, client: clientItems } = this.getSessionPluginEntries();
		const hostEntriesFor = (scope: AICustomizationScope) => hostItems
			.filter(item => (item.scope ?? AICustomizationScopes.user) === scope)
			.map(item => ({ type: 'remote-item' as const, item }));
		const workspaceHostEntries = hostEntriesFor(AICustomizationScopes.workspace);
		const builtinEntries = [
			...partitionedInstalledItems.builtin.map(item => ({ type: 'plugin-item' as const, item })),
			...hostEntriesFor(AICustomizationScopes.application),
		];
		const folderGroupOf = (item: IHarnessPluginItem) => item.plugin.contentUri && getAICustomizationWorkspaceGroupForResource(item.plugin.contentUri, this.workspaceContextService)?.key;
		const workspaceDefinitions = workspaceGroups.length > 0
			? workspaceGroups.map(group => ({
				id: group.key,
				label: localize('workspaceFolderPluginsGroup', "Workspace · {0}", group.label),
				description: localize('workspacePluginsGroupDescription', "Plugins included or excluded specifically for this workspace."),
				icon: Codicon.folder,
				children: partitionedInstalledItems.workspace
					.filter(item => folderGroupOf(item) === group.key)
					.map(item => ({ type: 'plugin-item' as const, item })),
			}))
			: [{
				id: 'workspace',
				label: localize('workspacePluginsGroup', "Workspace"),
				description: localize('workspacePluginsGroupDescription', "Plugins included or excluded specifically for this workspace."),
				icon: Codicon.folder,
				children: [...partitionedInstalledItems.workspace.map(item => ({ type: 'plugin-item' as const, item })), ...workspaceHostEntries],
			}];
		// A workspace decision for a plugin whose content location the harness doesn't report belongs to no folder.
		const workspaceFallbackEntries = workspaceGroups.length > 0
			? [
				...partitionedInstalledItems.workspace
					.filter(item => !workspaceGroups.some(group => group.key === folderGroupOf(item)))
					.map(item => ({ type: 'plugin-item' as const, item })),
				...workspaceHostEntries,
			]
			: [];
		const userEntries = [...partitionedInstalledItems.user.map(item => ({ type: 'plugin-item' as const, item })), ...hostEntriesFor(AICustomizationScopes.user)];
		const clientEntries = clientItems.map(item => ({ type: 'remote-item' as const, item }));
		const showLegacyMarketplace = shouldShowLegacyPluginMarketplace(this.configurationService);
		const availableItems = !showLegacyMarketplace ? [] : this.browseMode || this.searchQuery.trim()
			? this.marketplaceItems : this.getUninstalledMarketplaceItems(this.marketplaceSnapshot.items);
		const availableEntries = availableItems.map(item => ({ type: 'marketplace-item' as const, item }));
		const definitions = [
			...workspaceDefinitions,
			...(workspaceGroups.length > 0 ? [{
				id: 'workspace',
				label: localize('workspacePluginsGroup', "Workspace"),
				description: localize('workspacePluginsGroupDescription', "Plugins included or excluded specifically for this workspace."),
				icon: Codicon.folder,
				children: workspaceFallbackEntries,
			}] : []),
			{
				id: 'user',
				label: localize('userPluginsGroup', "User"),
				description: localize('userPluginsGroupDescription', "Plugins installed for your profile and available across workspaces."),
				icon: Codicon.account,
				children: userEntries,
			},
			...(clientEntries.length > 0 ? [{
				id: 'client',
				label: localize('clientPluginsGroup', "From VS Code"),
				description: localize('clientPluginsGroupDescription', "Plugins that VS Code provides to this session."),
				icon: Codicon.vscode,
				children: clientEntries,
			}] : []),
			...(builtinEntries.length > 0 ? [{
				id: 'builtin',
				label: localize('builtinPluginsGroup', "Built-in"),
				description: localize('builtinPluginsGroupDescription', "Plugins built into the agent."),
				icon: Codicon.vscode,
				children: builtinEntries,
			}] : []),
			{
				id: 'available',
				label: localize('availablePluginsSection', "Available"),
				description: localize('availablePluginsSectionDescription', "Browse and install plugins from your marketplaces."),
				icon: Codicon.extensions,
				children: availableEntries,
			},
		].filter(group => group.id === 'available'
			? showLegacyMarketplace
			: group.id === 'user' || (group.id === 'workspace' && workspaceGroups.length === 0) || workspaceGroups.some(workspace => workspace.key === group.id) || group.children.length > 0);

		this.currentTreeGroups = definitions.map((group, index): ICustomizationTreeGroup<IPluginListEntry> => {
			const element: IPluginGroupHeaderEntry = {
				type: 'group-header',
				id: `plugin-group-${group.id}`,
				group: group.id,
				label: group.label,
				icon: group.icon,
				count: group.children.length,
				isFirst: index === 0,
				description: group.description,
				collapsed: false,
			};
			return {
				id: group.id,
				label: group.label,
				description: group.description,
				count: group.children.length,
				element,
				children: group.children,
			};
		});

		const isFiltering = this.isFilteringPluginTree();
		const children: IObjectTreeElement<IPluginListEntry>[] = this.currentTreeGroups.map(group => ({
			element: group.element,
			collapsible: true,
			collapsed: !isFiltering && this.collapsedGroups.has(group.id),
			children: group.children.map(element => ({ element })),
		}));
		this.list.setChildren(null, children);
		this.updateToolbarActions();
		this.updatePluginTreeEmptyState(this.currentTreeGroups.reduce((count, group) => count + group.children.length, 0));
	}

	/**
	 * Whether the tree shows search or marketplace results, which are shown
	 * with every group expanded.
	 */
	private isFilteringPluginTree(): boolean {
		return this.browseMode || !!this.searchQuery.trim();
	}

	private renderPluginTreeGroupActions(entry: IPluginGroupHeaderEntry, container: HTMLElement, disposables: DisposableStore): void {
		const actions = DOM.append(container, $('.plugin-card-section-actions'));
		const isMultiRootWorkspaceFallback = entry.group === 'workspace' && getAICustomizationWorkspaceGroups(this.workspaceContextService).length > 0;
		if (entry.group === 'user' || (entry.group === 'workspace' && !isMultiRootWorkspaceFallback) || isAICustomizationWorkspaceGroupKey(entry.group)) {
			if (this.hasPluginUpdateProvider() ? entry.group === 'user' : this.pluginOperations.get()?.update && this.installedItems.some(item => item.plugin.marketplaceId !== undefined)) {
				this.renderPluginUpdateAction(actions, disposables);
			}
			this.renderPluginAddAction(actions, disposables);
		} else if (entry.group === 'available') {
			this.renderPluginAddAction(actions, disposables);
			if (this.isBrowseMarketplaceAvailable()) {
				this.renderBrowseMarketplaceAction(actions, disposables);
			}
		}
	}

	private renderPluginAddAction(container: HTMLElement, disposables: DisposableStore): void {
		const actions = this.getAddActions();
		const [primary, ...secondary] = actions;
		if (!primary) {
			return;
		}
		const actionLabel = primary.tooltip ?? primary.label;
		if (secondary.length > 0) {
			const secondaryActions = secondary.map((action, index) => disposables.add(new Action(
				`plugin_tree_add_${index}`,
				this.formatActionLabel(action),
				undefined,
				action.enabled !== false,
				() => this.runPluginAction(action),
			)));
			const button = disposables.add(new ButtonWithDropdown(container, {
				...getButtonStyles({
					buttonSecondaryBackground: undefined,
					buttonSecondaryForeground: undefined,
					buttonSecondaryHoverBackground: undefined,
					buttonSecondaryBorder: undefined,
				}),
				secondary: true,
				supportIcons: true,
				contextMenuProvider: this.contextMenuService,
				addPrimaryActionToDropdown: false,
				actions: { getActions: () => secondaryActions },
				title: actionLabel,
				ariaLabel: actionLabel,
			}));
			button.element.classList.add('plugin-installed-action', 'plugin-card-split-button');
			button.primaryButton.element.classList.add('plugin-card-ghost-button');
			button.dropdownButton.element.classList.add('plugin-card-ghost-button');
			button.primaryButton.element.classList.add('plugin-card-icon-button');
			button.dropdownButton.element.classList.add('plugin-card-icon-button');
			button.dropdownButton.icon = Codicon.chevronDownCompact;
			button.icon = Codicon.add;
			button.enabled = primary.enabled !== false;
			disposables.add(button.onDidClick(() => this.runPluginAction(primary)));
			return;
		}
		const button = disposables.add(new Button(container, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			supportIcons: true,
			title: actionLabel,
			ariaLabel: actionLabel,
		}));
		button.element.classList.add('plugin-installed-action', 'plugin-card-ghost-button', 'plugin-card-icon-button');
		button.icon = Codicon.add;
		button.enabled = primary.enabled !== false;
		disposables.add(button.onDidClick(() => this.runPluginAction(primary)));
	}

	private renderPluginUpdateAction(container: HTMLElement, disposables: DisposableStore): void {
		const label = localize('updatePluginsFromPluginList', "Update Plugins");
		const button = disposables.add(new Button(container, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			supportIcons: true,
			title: label,
			ariaLabel: label,
			hoverDelegate: getDefaultHoverDelegate('element'),
		}));
		button.element.classList.add('plugin-card-icon-button', 'plugin-card-ghost-button', 'plugin-update-button');
		const setIcon = (icon: ThemeIcon) => {
			if (this.workspaceService.isSessionsWindow) {
				button.icon = icon;
			} else {
				button.label = `$(${icon.id})`;
			}
		};
		setIcon(Codicon.refresh);
		disposables.add(button.onDidClick(() => this.runUpdatePluginsAction(button)));
		disposables.add(autorun(reader => {
			const commandRunning = this.updateCommandRunning.read(reader);
			const updating = this.pluginUpdatesService.updating.read(reader);
			const state = this.pluginUpdatesService.state.read(reader);
			const busy = commandRunning || updating;
			button.enabled = !busy && !state.loading;
			setIcon(busy ? ThemeIcon.modify(Codicon.sync, 'spin') : Codicon.refresh);
		}));
	}

	private renderBrowseMarketplaceAction(container: HTMLElement, disposables: DisposableStore): void {
		const label = localize('browseMarketplace', "Browse Marketplace");
		const button = disposables.add(new Button(container, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			supportIcons: true,
			title: label,
			ariaLabel: label,
		}));
		button.element.classList.add('plugin-installed-action', 'plugin-card-ghost-button');
		button.label = `$(${Codicon.library.id}) ${label}`;
		disposables.add(button.onDidClick(() => this.toggleBrowseMode(true)));
	}

	private updateHeaderActions(): void {
		const visible = isCustomizationDiscoveryAvailable(this.configurationService, this.customizationMarketplaceService);
		this.browseCustomizationsButton.element.style.display = visible ? '' : 'none';
		this.manageMarketplacesButton.element.style.display = visible ? '' : 'none';
	}

	private updatePluginTreeEmptyState(itemCount: number): void {
		const showTree = shouldShowPluginTree(this.searchQuery, itemCount);
		this.listContainer.style.display = showTree ? '' : 'none';
		this.emptyContainer.style.display = showTree ? 'none' : 'flex';
		if (!showTree) {
			this.emptyText.textContent = localize('noMatchingPlugins', "No plugins match '{0}'", this.searchQuery);
			this.emptySubtext.textContent = localize('tryDifferentSearch', "Try a different search term");
		}
	}

	private getVisiblePluginEntries(): readonly IPluginListEntry[] {
		return this.currentTreeGroups.flatMap(group => [group.element, ...group.children]);
	}

	private renderPluginHome(): void {
		if (this.browseMode || this.searchQuery.trim()) {
			return;
		}

		this.renderPluginTree();

		if (shouldLoadPluginMarketplaceSnapshot(this.visible.get(), this.marketplaceSnapshot.state, this.isBrowseMarketplaceAvailable() && shouldShowLegacyPluginMarketplace(this.configurationService))) {
			void this.queryMarketplaceSnapshot();
		}
	}

	private getUninstalledMarketplaceItems(items: readonly IHarnessMarketplacePluginItem[]): IHarnessMarketplacePluginItem[] {
		return items.filter(item => !this.isInstalledFromMarketplace(item));
	}

	/** Whether the active harness lists a plugin installed from the marketplace plugin `item`. */
	private isInstalledFromMarketplace(item: IHarnessMarketplacePluginItem): boolean {
		return this.pluginOperations.get()?.plugins.get().items.some(plugin => isInstalledFromMarketplacePlugin(plugin, item)) ?? false;
	}

	/**
	 * The plugins of the active harness's marketplaces that match `query`. Reuses the last results while the harness
	 * lists the same marketplaces, so that changes of the installed plugins, which only change which results Browse
	 * leaves out, and showing the list again don't query again. Rejects when no marketplace can be read.
	 */
	private async getMarketplacePlugins(query: string, token: CancellationToken): Promise<readonly IHarnessMarketplacePluginItem[]> {
		const harnessOperations = this.harnessOperations.get();
		const operations = harnessOperations?.marketplaces.get();
		if (!harnessOperations || !operations) {
			return [];
		}
		const inventory = await whenMarketplacesListed(operations, token);
		if (!inventory.resolved && inventory.error !== undefined) {
			throw new Error(inventory.error);
		}
		// Another harness, or a change of its marketplaces, lists another inventory.
		const cached = this.marketplaceQueryResults;
		if (cached?.inventory === inventory && cached.query === query) {
			return cached.items;
		}
		const items = await queryHarnessMarketplacePlugins(harnessOperations, operations, inventory, query, token);
		if (!token.isCancellationRequested) {
			this.marketplaceQueryResults = { inventory, query, items };
		}
		return items;
	}

	private async queryMarketplaceSnapshot(): Promise<void> {
		if (!this.marketplaceSnapshot.beginLoading()) {
			return;
		}
		this.marketplaceSnapshotCts?.dispose(true);
		const cts = this.marketplaceSnapshotCts = new CancellationTokenSource();
		try {
			const items = await this.getMarketplacePlugins('', cts.token);
			if (this.marketplaceSnapshotCts !== cts) {
				return;
			}
			if (cts.token.isCancellationRequested) {
				this.marketplaceSnapshot.reset();
				return;
			}
			this.marketplaceSnapshot.complete(items);
			if (!this.browseMode && !this.searchQuery.trim()) {
				this.renderPluginHome();
			}
		} catch {
			if (this.marketplaceSnapshotCts === cts && !cts.token.isCancellationRequested) {
				this.marketplaceSnapshot.fail();
				if (!this.browseMode && !this.searchQuery.trim()) {
					this.renderPluginHome();
				}
			}
		}
	}

	public showBrowseMarketplace(): void {
		if (!this.isBrowseMarketplaceAvailable() || !shouldShowLegacyPluginMarketplace(this.configurationService)) {
			return;
		}
		if (!this.browseMode) {
			this.toggleBrowseMode(true);
		}
	}

	setVisible(visible: boolean): void {
		if (this.visible.get() === visible) {
			return;
		}
		this.visible.set(visible, undefined);
		// Once shown, reading the harness's marketplaces refreshes the list.
		if (visible && !this.marketplaceOperations.get()) {
			void this.refresh();
		}
	}

	private toggleBrowseMode(browse: boolean): void {
		this.delayedMarketplaceSearch.cancel();
		this.marketplaceCts?.dispose(true);
		this.marketplaceCts = undefined;
		this.browseMode = browse;
		this.element.classList.toggle('browse-mode', browse);
		this.searchInput.value = '';
		this.searchQuery = '';

		this.updateToolbarActions();

		const searchLabel = browse
			? localize('searchMarketplacePlaceholder', "Search plugin marketplace...")
			: localize('searchPluginsPlaceholder', "Search plugins...");
		this.searchInput.setPlaceHolder(searchLabel);
		this.searchInput.setAriaLabel(searchLabel);

		if (browse) {
			void this.queryMarketplace();
		} else {
			this.marketplaceItems = [];
			void this.filterPlugins();
		}

		// Re-layout to account for the back link height change
		if (this.lastHeight > 0) {
			this.layout(this.lastHeight, this.lastWidth);
		}
	}

	private async queryMarketplace(options?: { readonly quiet?: boolean }): Promise<void> {
		if (!shouldShowLegacyPluginMarketplace(this.configurationService)) {
			return;
		}
		this.marketplaceCts?.dispose(true);
		const cts = this.marketplaceCts = new CancellationTokenSource();
		const query = this.searchQuery.toLowerCase().trim();
		const browseMode = this.browseMode;

		if (!options?.quiet) {
			this.showEmptySurface();
			this.emptyText.textContent = localize('loadingMarketplace', "Loading marketplace...");
			this.emptySubtext.textContent = '';
		}

		try {
			const items = await this.getMarketplacePlugins(query, cts.token);

			if (!this.isCurrentMarketplaceRequest(cts, query, browseMode)) {
				return;
			}

			if (query) {
				const installedItems = this.getHarnessPluginItems(query);
				const sessionPluginItems = await this.getSessionPluginItems();
				if (!this.isCurrentMarketplaceRequest(cts, query, browseMode)) {
					return;
				}
				this.installedItems = installedItems;
				this.setSessionPluginItems(sessionPluginItems, query);
			}

			this.marketplaceItems = this.getUninstalledMarketplaceItems(items);

			if (query) {
				this.updateSearchResultsList();
			} else {
				this.updateMarketplaceList();
			}
		} catch {
			if (this.isCurrentMarketplaceRequest(cts, query, browseMode)) {
				this.marketplaceItems = [];
				this.showEmptySurface();
				this.emptyText.textContent = localize('marketplaceError', "Unable to load marketplace");
				this.emptySubtext.textContent = localize('tryAgainLater', "Check your connection and try again");
			}
		}
	}

	private async queryPluginSearch(): Promise<void> {
		if (!this.isBrowseMarketplaceAvailable() || !shouldShowLegacyPluginMarketplace(this.configurationService)) {
			this.marketplaceItems = [];
			await this.filterPlugins();
			return;
		}

		const query = this.searchQuery.toLowerCase().trim();
		if (!query || this.browseMode) {
			return;
		}
		this.marketplaceCts?.dispose(true);
		const cts = this.marketplaceCts = new CancellationTokenSource();
		try {
			const items = await this.getMarketplacePlugins(query, cts.token);
			if (!this.isCurrentMarketplaceRequest(cts, query, false)) {
				return;
			}
			const installedItems = this.getHarnessPluginItems(query);
			const sessionPluginItems = await this.getSessionPluginItems();
			if (!this.isCurrentMarketplaceRequest(cts, query, false)) {
				return;
			}
			this.installedItems = installedItems;
			this.setSessionPluginItems(sessionPluginItems, query);
			this.marketplaceItems = this.getUninstalledMarketplaceItems(items);
			this.searchInput.hideMessage();
		} catch {
			if (!this.isCurrentMarketplaceRequest(cts, query, false)) {
				return;
			}
			this.marketplaceItems = [];
			this.searchInput.showMessage({
				content: localize('pluginSearchMarketplaceUnavailable', "Marketplace results are unavailable. Showing installed plugins only."),
				type: MessageType.WARNING,
			});
			await this.filterPlugins();
			return;
		}
		if (this.isCurrentMarketplaceRequest(cts, query, false)) {
			this.updateSearchResultsList();
			this._onDidChangeItemCount.fire(this.itemCount);
		}
	}

	private isCurrentMarketplaceRequest(cts: CancellationTokenSource, query: string, browseMode: boolean): boolean {
		return isCurrentPluginMarketplaceRequest(
			query,
			this.searchQuery.toLowerCase().trim(),
			browseMode,
			this.browseMode,
			this.marketplaceCts === cts,
			cts.token.isCancellationRequested,
		);
	}

	private updateMarketplaceList(): void {
		this.renderPluginTree();
	}

	private updateSearchResultsList(): void {
		this.renderPluginTree();
	}

	/** The plugins the active harness provides for the session, before the search filter. */
	private async getSessionPluginItems(): Promise<readonly ICustomizationItem[]> {
		if (!this.harnessService.getActiveDescriptor().itemProvider) {
			return [];
		}

		try {
			const provided = await this.itemsModel.getActiveItemSource().fetchProviderItems();
			return provided.filter(isPluginCustomizationItem);
		} catch {
			return [];
		}
	}

	/** Shows the session's plugins that match `query`. */
	private setSessionPluginItems(items: readonly ICustomizationItem[], query: string): void {
		this.remoteItems = items.filter(item => customizationSearchMatchesAny(query, [item.name, item.description, item.badge]));
	}

	/** The plugins installed in the active harness that match `query`. */
	private getHarnessPluginItems(query: string): IHarnessPluginItem[] {
		return (this.pluginOperations.get()?.plugins.get().items ?? [])
			.map(plugin => harnessPluginToItem(plugin, this.labelService))
			.filter(item => !query || harnessPluginMatchesQuery(item, query))
			.sort(compareHarnessPluginItems);
	}

	/**
	 * Splits the session's plugins into those that VS Code provides to the session and those the harness reports
	 * itself, leaving out the harness's installed plugins, which are listed with their own rows.
	 */
	private getSessionPluginEntries(): { readonly host: ICustomizationItem[]; readonly client: ICustomizationItem[] } {
		return partitionSessionPlugins(this.pluginOperations.get()?.plugins.get().items ?? [], this.remoteItems);
	}

	private async filterPlugins(): Promise<void> {
		const generation = ++this.filterGeneration;
		const query = this.searchQuery.toLowerCase().trim();
		const browseMode = this.browseMode;
		const sessionPluginItems = await this.getSessionPluginItems();
		if (generation !== this.filterGeneration || this.searchQuery.toLowerCase().trim() !== query || this.browseMode !== browseMode) {
			return;
		}
		this.setSessionPluginItems(sessionPluginItems, query);
		this.installedItems = this.getHarnessPluginItems(query);

		if (!query) {
			this.renderPluginHome();
			this._onDidChangeItemCount.fire(this.itemCount);
			return;
		}

		this.updateSearchResultsList();

		// Compute sidebar badge directly from the data array (same source as group headers)
		this._onDidChangeItemCount.fire(this.itemCount);
	}

	/**
	 * Gets the total item count from the underlying data array
	 * (the same source used to build group headers).
	 */
	get itemCount(): number {
		const { host, client } = this.getSessionPluginEntries();
		return this.installedItems.length + host.length + client.length;
	}

	/**
	 * Re-fires the current item count. Call after subscribing to onDidChangeItemCount
	 * to ensure the subscriber receives the latest count.
	 */
	fireItemCount(): void {
		this._onDidChangeItemCount.fire(this.itemCount);
	}

	/**
	 * Whether the widget is currently in marketplace browse mode.
	 */
	isInBrowseMode(): boolean {
		return this.browseMode;
	}

	/**
	 * Exits marketplace browse mode and returns to the installed plugins list.
	 */
	exitBrowseMode(): void {
		if (this.browseMode) {
			this.toggleBrowseMode(false);
		}
	}

	layout(height: number, width: number): void {
		this.lastHeight = height;
		this.lastWidth = width;
		if (!this.visible.get() || this.element.parentElement?.style.display === 'none') {
			return;
		}

		this.element.style.height = `${height}px`;
		this.updateResponsiveLayout(width);

		// Measure sibling elements to calculate the list height.
		// When offsetHeight returns 0 the container may have just become visible
		// after display:none and the browser hasn't reflowed yet — defer layout
		// once so measurements are accurate. Only retry once to avoid an endless
		// loop when the widget is created while permanently hidden.
		const searchBarHeight = this.searchAndButtonContainer.offsetHeight;
		if (searchBarHeight === 0 && !this._layoutDeferred) {
			this._layoutDeferred = true;
			DOM.getWindow(this.element).requestAnimationFrame(() => {
				try {
					this.layout(this.lastHeight, this.lastWidth);
				} finally {
					this._layoutDeferred = false;
				}
			});
			return;
		}
		const headerHeight = this.sectionTitleHeader.offsetHeight;
		this.lastHeaderHeight = headerHeight;
		const listHeight = getCustomizationTreeContentHeight(this.element, this.listContainer, height);

		this.listContainer.style.height = `${listHeight}px`;
		this.list.layout(listHeight, width);
	}

	focusSearch(): void {
		this.searchInput.focus();
	}

	focusManageMarketplaces(): void {
		this.manageMarketplacesButton.focus();
	}

	setSearchQuery(query: string): void {
		this.searchInput.value = query;
	}

	revealLastItem(): void {
		const entries = this.getVisiblePluginEntries();
		if (entries.length > 0) {
			this.list.reveal(entries[entries.length - 1]);
		}
	}

	async revealAndSelectItemByUri(uri: URI): Promise<boolean> {
		if (this.browseMode) {
			this.toggleBrowseMode(false);
		}
		if (this.searchQuery) {
			this.searchInput.value = '';
			this.searchQuery = '';
			this.delayedFilter.cancel();
		}
		await this.filterPlugins();
		const entry = this.getVisiblePluginEntries().find(entry =>
			entry.type === 'plugin-item' && isEqual(entry.item.plugin.contentUri, uri)
			|| entry.type === 'remote-item' && isEqual(entry.item.uri, uri)
		);
		if (!entry) {
			return false;
		}
		this.list.reveal(entry);
		this.list.setFocus([entry]);
		this.list.setSelection([entry]);
		this.list.domFocus();
		return true;
	}

	focus(): void {
		const entries = this.getVisiblePluginEntries();
		if (entries.length === 0) {
			return;
		}
		this.list.domFocus();
		const firstItem = entries.find(entry => entry.type !== 'group-header' && isCustomizationTreeEntryVisible(this.list, entry)) ?? entries[0];
		if (firstItem) {
			this.list.setFocus([firstItem]);
		}
	}

	/** The detail page input of the plugin the active harness reports installed at `contentUri`. */
	getInstalledPluginDetailInput(contentUri: URI): IHarnessPluginDetailInput | undefined {
		const operations = this.pluginOperations.get();
		const plugin = operations?.plugins.get().items.find(candidate => isEqual(candidate.contentUri, contentUri));
		return operations && plugin ? { plugin, operations } : undefined;
	}

	/** The detail input of `input`'s plugin in the active harness, or `undefined` when that harness doesn't list it. */
	resolveInstalledPluginDetailInput(input: IHarnessPluginDetailInput): IHarnessPluginDetailInput | undefined {
		const operations = this.pluginOperations.get();
		const plugin = operations?.plugins.get().items.find(candidate => candidate.id === input.plugin.id);
		return operations && plugin ? { plugin, operations } : undefined;
	}

	/** `item` while the harness whose marketplace listed it is the active harness, otherwise `undefined`. */
	resolveMarketplacePluginDetailInput(item: IHarnessMarketplacePluginItem): IHarnessMarketplacePluginItem | undefined {
		return item.harnessOperations === this.harnessOperations.get() ? item : undefined;
	}

	/** The enablement switch and actions of a plugin installed in the harness. */
	private toHarnessPluginActionsTarget(item: IHarnessPluginItem, operations: ICustomizationPluginOperations): IPluginActionsTarget {
		return {
			itemKey: `plugin:${item.plugin.id}`,
			name: item.name,
			enabled: item.plugin.enablement.effective,
			organizationControl: getHarnessPluginOrganizationControl(item.plugin),
			actions: getHarnessPluginEnablementActions(item.plugin, operations),
		};
	}

	private getInstalledPluginActions(item: IHarnessPluginItem, disposables: DisposableStore): IAction[] {
		const operations = this.pluginOperations.get();
		const groups: IAction[][] = [];
		if (operations) {
			groups.push(this.getRemotePluginActions(this.toHarnessPluginActionsTarget(item, operations)).map(action => disposables.add(action)));
		}
		const updateAction = this.getCheckAndApplyUpdatesAction(item.plugin);
		if (updateAction) {
			groups.push([disposables.add(updateAction)]);
		}
		// Only a plugin whose content is on this machine has a folder and README to open.
		const contentUri = item.plugin.contentUri;
		if (contentUri?.scheme === Schemas.file) {
			groups.push([
				disposables.add(this.instantiationService.createInstance(OpenPluginFolderAction, contentUri)),
				disposables.add(this.instantiationService.createInstance(OpenPluginReadmeAction, joinPath(contentUri, 'README.md'))),
			]);
		}
		const requiredByOrganization = item.plugin.enablement.organizationRequiredEnabled === true;
		if (operations && (item.plugin.removable || requiredByOrganization)) {
			groups.push([disposables.add(new UninstallPluginAction(async () => {
				await operations.uninstall(item.plugin.id);
				return true;
			}, !item.plugin.removable && requiredByOrganization))]);
		}
		return groups.filter(group => group.length > 0).flatMap((group, index) => index === 0 ? group : [new Separator(), ...group]);
	}

	/**
	 * Checks a plugin of a marketplace whose updates the user applies manually. Plugins that an organization or team
	 * controls, and marketplaces that update automatically or that the user can't manage, have no such action.
	 */
	private getCheckAndApplyUpdatesAction(plugin: ICustomizationPlugin): Action | undefined {
		const session = this.harnessService.activeSessionResource.get();
		if (!plugin.marketplaceId || plugin.enablement.organizationRequiredEnabled !== undefined || plugin.teamProvided || !this.hasPluginUpdateProvider()) {
			return undefined;
		}
		const marketplace = this.pluginUpdatesService.state.get().marketplaces?.find(candidate => candidate.name === plugin.marketplaceId);
		if (!marketplace || !isManualPluginUpdateMarketplace(marketplace)) {
			return undefined;
		}
		const target = { name: plugin.label, marketplace: plugin.marketplaceId };
		return new Action(
			'agentPlugin.checkAndApplyUpdates',
			localize('pluginList.checkAndApplyUpdates', "Check for and Apply Updates"),
			undefined,
			!this.pluginUpdatesService.state.get().loading && !this.pluginUpdatesService.updating.get(),
			() => this.checkAndApplyPluginUpdates(target, session),
		);
	}

	private async checkAndApplyPluginUpdates(plugin: { readonly name: string; readonly marketplace: string }, session: URI): Promise<void> {
		if (!isEqual(this.harnessService.activeSessionResource.get(), session) || !this.pluginUpdatesService.state.get().provider) {
			this.notificationService.warn(localize('pluginList.checkNoLongerAvailable', "Plugin update checking is no longer available for the selected chat."));
			return;
		}
		status(localize('pluginList.checkingAndUpdatingPlugin', "Checking for and applying updates for {0}.", plugin.name));

		try {
			this.reportPluginUpdates(await this.pluginUpdatesService.checkAndApply(plugin));
		} catch (error) {
			this.notificationService.error(localize('pluginList.updateFailed', "Could not update plugins: {0}", getErrorMessage(error)));
		}
	}

	private reportPluginUpdates(results: readonly ICustomizationPluginUpdateResult[]): void {
		const failures = results.filter(result => !result.success);
		const warnings = results.flatMap(result => result.warnings ?? []);
		const updated = results.filter(result => result.success && result.changed === true);
		if (failures.length > 0) {
			this.notificationService.error(localize('pluginList.updatesFailed', "Could not update plugins: {0}", failures.map(result => localize('pluginList.pluginUpdateError', "{0}: {1}", result.name, result.error ?? localize('pluginList.unknownUpdateError', "Unknown error"))).join('; ')));
		}
		if (warnings.length > 0) {
			this.notificationService.warn(warnings);
		}
		if (updated.length > 0) {
			this.notificationService.info(localize('pluginList.updatedPlugins', "Updated plugins: {0}", updated.map(result => result.name).join(', ')));
		} else if (failures.length === 0 && warnings.length === 0) {
			this.notificationService.info(results.some(result => result.changed === undefined)
				? localize('pluginList.updatesComplete', "Plugin update complete.")
				: localize('pluginList.noUpdatesToApply', "No plugin updates to apply."));
		}
	}

	private getRemotePluginItemActions(item: IPluginActionsTarget): readonly ICustomizationItemAction[] {
		const control = item.organizationControl;
		if (control?.requiredEnabled === undefined) {
			return item.actions ?? [];
		}
		return (item.actions ?? []).map(action => action.checked !== undefined || action.scope !== undefined
			? { ...action, enabled: false, tooltip: getOrganizationManagedTooltip(control) }
			: action);
	}

	private getRemotePluginActions(item: IPluginActionsTarget): Action[] {
		const actions: Action[] = [];
		const busy = this.getPendingPluginScopeChanges().get().has(this.getPluginScopeChangeKey(item));
		for (const itemAction of this.getRemotePluginItemActions(item)) {
			const action = new Action(
				itemAction.id,
				itemAction.label,
				itemAction.icon ? ThemeIcon.asClassName(itemAction.icon) : undefined,
				!busy && itemAction.enabled !== false,
				() => {
					if (itemAction.enabled === false) {
						throw new Error(itemAction.tooltip ?? localize('pluginScopeUnavailable', "Plugin scope cannot be changed right now."));
					}
					if (this.getPendingPluginScopeChanges().get().has(this.getPluginScopeChangeKey(item))) {
						throw new Error(localize('pluginScopeUnavailable', "Plugin scope cannot be changed right now."));
					}
					return itemAction.scope !== undefined && itemAction.checked === undefined
						? this.runPluginScopeAction(item, itemAction)
						: itemAction.run();
				},
			);
			action.tooltip = itemAction.tooltip ?? '';
			actions.push(action);
		}
		return actions;
	}

	private getPendingPluginScopeChanges(): ISettableObservable<ReadonlySet<string>> {
		return this._pendingPluginScopeChanges ??= observableValue<ReadonlySet<string>>(this, new Set());
	}

	private getPluginScopeChangeKey(item: IPluginActionsTarget): string {
		return JSON.stringify([this.harnessService.activeSessionResource.get().toString(), item.itemKey ?? item.uri?.toString() ?? item.name]);
	}

	private async runPluginScopeAction(item: IPluginActionsTarget, action: ICustomizationItemAction): Promise<void> {
		const pending = this.getPendingPluginScopeChanges();
		const key = this.getPluginScopeChangeKey(item);
		if (pending.get().has(key) || action.enabled === false) {
			throw new Error(localize('pluginScopeUnavailable', "Plugin scope cannot be changed right now."));
		}
		pending.set(new Set([...pending.get(), key]), undefined);
		status(localize('pluginScopeChangingStatus', "Changing scope for {0}...", item.name));
		try {
			await action.run();
			await this.filterPlugins();
			status(localize('pluginScopeChangedStatus', "Scope changed for {0}.", item.name));
		} catch (error) {
			this.notificationService.error(localize('pluginScopeChangeFailed', "Unable to change plugin scope: {0}", getErrorMessage(error)));
		} finally {
			const remaining = new Set(pending.get());
			remaining.delete(key);
			pending.set(remaining, undefined);
		}
	}

	private showInstalledPluginActions(item: IHarnessPluginItem, anchor: HTMLElement): void {
		const disposables = new DisposableStore();
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => this.getInstalledPluginActions(item, disposables),
			onHide: () => disposables.dispose(),
		});
	}

	private showRemotePluginActions(item: ICustomizationItem, anchor: HTMLElement): void {
		const disposables = new DisposableStore();
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => this.getRemotePluginActions(item).map(action => disposables.add(action)),
			onHide: () => disposables.dispose(),
		});
	}

	private onContextMenu(e: IListContextMenuEvent<IPluginListEntry> | ITreeContextMenuEvent<IPluginListEntry | null>): void {
		if (!e.element || e.element.type === 'search-header' || e.element.type === 'marketplace-item') {
			return;
		}
		if (e.element.type === 'group-header') {
			if (e.element.group === 'user' && this.hasPluginUpdateProvider()) {
				const disposables = new DisposableStore();
				const action = disposables.add(new Action(
					'agentPlugin.updateAll',
					localize('updatePlugins', "Update Plugins"),
					undefined,
					!this.pluginUpdatesService.state.get().loading && !this.pluginUpdatesService.updating.get(),
					() => this.commandService.executeCommand(UpdateAgentPluginsCommandId),
				));
				this.contextMenuService.showContextMenu({
					getAnchor: () => e.anchor,
					getActions: () => [action],
					onHide: () => disposables.dispose(),
				});
			}
			return;
		}

		const entry = e.element;
		const disposables = new DisposableStore();
		const actions = entry.type === 'plugin-item'
			? this.getInstalledPluginActions(entry.item, disposables)
			: this.getRemotePluginActions(entry.item).map(action => disposables.add(action));

		this.contextMenuService.showContextMenu({
			getAnchor: () => e.anchor,
			getActions: () => actions,
			onHide: () => disposables.dispose()
		});
	}
}
