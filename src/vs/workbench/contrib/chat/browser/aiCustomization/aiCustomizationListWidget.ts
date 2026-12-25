/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/aiCustomizationManagement.css';
import * as DOM from '../../../../../base/browser/dom.js';
import * as aria from '../../../../../base/browser/ui/aria/aria.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { equals } from '../../../../../base/common/arrays.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IListContextMenuEvent, IListVirtualDelegate, IListRenderer } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeContextMenuEvent } from '../../../../../base/browser/ui/tree/tree.js';
import { IPromptsService, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { PromptsType } from '../../common/promptSyntax/promptTypes.js';
import { agentIcon, instructionsIcon, promptIcon, skillIcon, hookIcon, userIcon, workspaceIcon, builtinIcon } from './aiCustomizationIcons.js';
import { AI_CUSTOMIZATION_ITEM_STORAGE_KEY, AI_CUSTOMIZATION_ITEM_TYPE_KEY, AI_CUSTOMIZATION_ITEM_URI_KEY, AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY, AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY, AICustomizationManagementCreateMenuId, AICustomizationManagementSection, AI_CUSTOMIZATION_ITEM_DISABLED_KEY, getAICustomizationManagementItemMenuId, sectionToPromptType } from './aiCustomizationManagement.js';
import { IAgentPlugin, IAgentPluginService } from '../../common/plugins/agentPluginService.js';
import { isPluginUriRequiredByPolicy } from '../agentPluginActions.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { defaultButtonStyles, defaultInputBoxStyles, getButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { Delayer } from '../../../../../base/common/async.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { HighlightedLabel } from '../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { matchesCustomizationSearchQuery } from '../../common/aiCustomizationSearch.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { Button, ButtonWithDropdown } from '../../../../../base/browser/ui/button/button.js';
import { IMenuService, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { createActionViewItem, getContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { AICustomizationScopes, AICustomizationSources, IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { Action, Separator } from '../../../../../base/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { focusFirstCustomizationTreeItem } from './customizationCardList.js';
import { getCustomizationGroupAriaLabel } from './customizationGroupHeaderRenderer.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { hasReadableCustomizationContent } from '../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { generateCustomizationDebugReport } from './aiCustomizationDebugPanel.js';
import { getCustomizationSecondaryText, MiddleEllipsisPathLabel } from './aiCustomizationListWidgetUtils.js';
import { renderCustomizationMarketplaceIcon } from './aiCustomizationPresentation.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { getCustomizationDisabledLabel, ICustomizationHarnessService, ICustomizationSectionNotice } from '../../common/customizationHarnessService.js';
import { CustomizationOrganizationPolicyNotice, getOrganizationManagedTooltip, OrganizationManagedTag } from './customizationOrganizationPolicy.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { getCustomizationListItemScope, IAICustomizationListItem, IAICustomizationListItemOrigin } from './aiCustomizationItemSource.js';
import { IAICustomizationItemsModel, ItemsModelSection } from './aiCustomizationItemsModel.js';
import { asTreeRenderer, customizationTreeStyles, getCustomizationTreeContentHeight, ICustomizationTreeGroup } from './customizationTree.js';
import { getCustomizationContributionSourceLabel, type CustomizationContributionSourceKind } from './customizationContributionSource.js';
import { affectsCustomizationDiscoveryAvailability, isCustomizationDiscoveryAvailable } from './customizationMarketplaceConfiguration.js';
import { findAICustomizationWorkspaceGroupContaining, getAICustomizationWorkspaceGroupForResource, getAICustomizationWorkspaceGroups, isAICustomizationWorkspaceGroupKey } from './aiCustomizationWorkspaceGroups.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';

export { truncateToFirstLine } from './aiCustomizationListWidgetUtils.js';

const $ = DOM.$;

//#region Telemetry

type CustomizationEditorSearchEvent = {
	section: string;
	resultCount: number;
};

type CustomizationEditorSearchClassification = {
	section: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The active section when the search was performed.' };
	resultCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of items matching the search query.' };
	owner: 'joshspicer';
	comment: 'Tracks search usage in the Agent Customizations editor.';
};

//#endregion

const ITEM_HEIGHT = 44;
const GROUP_HEADER_HEIGHT = 36;
const GROUP_HEADER_HEIGHT_WITH_SEPARATOR = 40;
const MORE_ACTION_ID = 'aiCustomization.moreActions';

/**
 * Represents a collapsible group header in the list.
 */
interface IGroupHeaderEntry {
	readonly type: 'group-header';
	readonly id: string;
	readonly groupKey: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly count: number;
	readonly isFirst: boolean;
	readonly description: string;
	collapsed: boolean;
}

/**
 * Represents a customization file or skill bundle in the list.
 */
interface IFileItemEntry {
	readonly type: 'file-item' | 'skill-bundle';
	readonly item: IAICustomizationListItem;
}

type IListEntry = IGroupHeaderEntry | IFileItemEntry;

/**
 * Delegate for the AI Customization list.
 */
class AICustomizationListDelegate implements IListVirtualDelegate<IListEntry> {
	getHeight(element: IListEntry): number {
		if (element.type === 'group-header') {
			return element.isFirst ? GROUP_HEADER_HEIGHT : GROUP_HEADER_HEIGHT_WITH_SEPARATOR;
		}
		return ITEM_HEIGHT;
	}

	getTemplateId(element: IListEntry): string {
		switch (element.type) {
			case 'group-header': return 'groupHeader';
			default: return 'aiCustomizationItem';
		}
	}
}

function getPromptTypeLabel(type: PromptsType): string {
	switch (type) {
		case PromptsType.agent: return localize('agent', "Agent");
		case PromptsType.skill: return localize('skill', "Skill");
		case PromptsType.instructions: return localize('instruction', "Instruction");
		case PromptsType.hook: return localize('hook', "Hook");
		case PromptsType.prompt: return localize('prompt', "Prompt");
	}
}

interface IAICustomizationItemTemplateData {
	readonly container: HTMLElement;
	readonly actionsContainer: HTMLElement;
	readonly actionBar: ActionBar;
	readonly typeIcon: HTMLElement;
	readonly nameLabel: HighlightedLabel;
	readonly disabledLabel: HTMLElement;
	readonly badge: HTMLElement;
	readonly managedTag: OrganizationManagedTag;
	readonly statusIcon: HTMLElement;
	readonly descriptionContainer: HTMLElement;
	readonly description: HighlightedLabel;
	readonly path: MiddleEllipsisPathLabel;
	readonly source: HTMLAnchorElement;
	readonly disposables: DisposableStore;
	readonly elementDisposables: DisposableStore;
	readonly iconDisposables: DisposableStore;
	currentItemId: string | undefined;
	menuActionViewItem: AICustomizationMenuActionViewItem | undefined;
}

interface IItemContextMenuLifecycle {
	readonly onShow: () => void;
	readonly onHide: () => void;
}

interface IContributionSourcePresentation {
	readonly kind: CustomizationContributionSourceKind;
	readonly name: string;
	readonly open?: () => void;
	readonly openLabel?: string;
}

interface IGroupHeaderTemplateData {
	readonly container: HTMLElement;
	readonly chevron: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
	readonly infoIcon: HTMLElement;
	readonly actions: HTMLElement;
	readonly disposables: DisposableStore;
	readonly elementDisposables: DisposableStore;
}

class AICustomizationMenuActionViewItem extends ActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.label?.setAttribute('aria-haspopup', 'menu');
		this.setExpanded(false);
	}

	setExpanded(expanded: boolean): void {
		this.label?.setAttribute('aria-expanded', String(expanded));
	}
}

/**
 * Renderer for collapsible group headers (Workspace, User, Extensions).
 * Note: Click handling is done via the list's onDidOpen event, not here.
 */
class GroupHeaderRenderer implements IListRenderer<IGroupHeaderEntry, IGroupHeaderTemplateData> {
	readonly templateId = 'groupHeader';

	constructor(
		private readonly hoverService: IHoverService,
		private readonly renderActions?: (entry: IGroupHeaderEntry, container: HTMLElement, disposables: DisposableStore) => void,
	) { }

	renderTemplate(container: HTMLElement): IGroupHeaderTemplateData {
		const disposables = new DisposableStore();
		const elementDisposables = new DisposableStore();
		container.classList.add('ai-customization-group-header');

		const chevron = DOM.append(container, $('.group-chevron'));
		const icon = DOM.append(container, $('.group-icon'));
		const labelGroup = DOM.append(container, $('.group-label-group'));
		const label = DOM.append(labelGroup, $('.group-label'));
		const count = DOM.append(container, $('.group-count'));
		const infoIcon = DOM.append(container, $('.group-info'));
		infoIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.info));
		const actions = DOM.append(container, $('.group-actions'));

		return { container, chevron, icon, label, count, infoIcon, actions, disposables, elementDisposables };
	}

	renderElement(element: IGroupHeaderEntry, _index: number, templateData: IGroupHeaderTemplateData): void {
		templateData.elementDisposables.clear();

		// Chevron
		templateData.chevron.className = 'group-chevron';
		templateData.chevron.classList.add(...ThemeIcon.asClassNameArray(element.collapsed ? Codicon.chevronRightCompact : Codicon.chevronDownCompact));

		// Icon
		templateData.icon.className = 'group-icon';
		templateData.icon.classList.add(...ThemeIcon.asClassNameArray(element.icon));

		// Label + count
		templateData.label.textContent = element.label;
		templateData.count.textContent = `${element.count}`;
		DOM.clearNode(templateData.actions);
		this.renderActions?.(element, templateData.actions, templateData.elementDisposables);

		templateData.infoIcon.style.display = 'none';
		templateData.elementDisposables.add(this.hoverService.setupDelayedHover(templateData.label, () => ({
			content: element.description,
			appearance: {
				compact: true,
				skipFadeInAnimation: true,
			}
		})));

		// Collapsed state and separator for non-first groups
		templateData.container.classList.toggle('collapsed', element.collapsed);
		templateData.container.classList.toggle('has-previous-group', !element.isFirst);
	}

	disposeTemplate(templateData: IGroupHeaderTemplateData): void {
		templateData.elementDisposables.dispose();
		templateData.disposables.dispose();
	}
}

/**
 * Returns the icon for a given prompt type.
 */
function promptTypeToIcon(type: PromptsType): ThemeIcon {
	switch (type) {
		case PromptsType.agent: return agentIcon;
		case PromptsType.skill: return skillIcon;
		case PromptsType.instructions: return instructionsIcon;
		case PromptsType.prompt: return promptIcon;
		case PromptsType.hook: return hookIcon;
		default: return promptIcon;
	}
}

/**
 * Formats a name for display by stripping a trailing .md extension.
 * Names from frontmatter headers are shown as-is to stay consistent
 * with how they appear in agent dropdowns and error messages.
 */
export function formatDisplayName(name: string): string {
	return name.replace(/\.md$/i, '');
}

/**
 * Renderer for AI customization list items.
 */
class AICustomizationItemRenderer implements IListRenderer<IFileItemEntry, IAICustomizationItemTemplateData> {
	readonly templateId = 'aiCustomizationItem';

	/**
	 * Live (non-disposed) templates. Used to keep only the focused row's
	 * inline action bar in the document tab order so that Tab from a focused
	 * row enters that row's actions exactly once instead of cycling through
	 * every row's actions.
	 */
	private readonly templates = new Set<IAICustomizationItemTemplateData>();
	private focusedItemId: string | undefined;
	private menuOpenItemId: string | undefined;

	constructor(
		private readonly showItemActions: (item: IAICustomizationListItem, anchor: HTMLElement, lifecycle: IItemContextMenuLifecycle) => void,
		private readonly presentation: IAICustomizationItemPresentation,
		@IHoverService private readonly hoverService: IHoverService,
		@ILabelService private readonly labelService: ILabelService,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IThemeService private readonly themeService: IThemeService,
		@IAgentPluginService private readonly agentPluginService: IAgentPluginService,
	) { }

	/**
	 * Tell the renderer which row index is currently focused in the list.
	 * The action bar of that row (and only that row) is made tab-focusable.
	 * Pass -1 to clear focus; in that case all action bars are made non-focusable.
	 */
	setFocusedItemId(itemId: string | undefined): void {
		this.focusedItemId = itemId;
		for (const template of this.templates) {
			template.actionBar.setFocusable(itemId !== undefined && template.currentItemId === itemId);
			template.source.tabIndex = template.source.classList.contains('source-link') && itemId !== undefined && template.currentItemId === itemId ? 0 : -1;
		}
	}

	renderTemplate(container: HTMLElement): IAICustomizationItemTemplateData {
		const disposables = new DisposableStore();
		const elementDisposables = new DisposableStore();
		const iconDisposables = disposables.add(new DisposableStore());

		container.classList.add('ai-customization-list-item');

		const leftSection = DOM.append(container, $('.item-left'));
		const typeIcon = DOM.append(leftSection, $('.item-type-icon'));
		const textContainer = DOM.append(leftSection, $('.item-text'));
		const nameRow = DOM.append(textContainer, $('.item-name-row'));
		const nameLabel = disposables.add(new HighlightedLabel(DOM.append(nameRow, $('.item-name'))));
		const disabledLabel = DOM.append(nameRow, $('.inline-badge.item-disabled-label'));
		const badge = DOM.append(nameRow, $('.inline-badge.item-badge'));
		const managedTag = disposables.add(new OrganizationManagedTag(nameRow, this.hoverService));
		const statusIcon = DOM.append(nameRow, $('.item-status-icon'));
		const descriptionContainer = DOM.append(textContainer, $('.item-description'));
		const description = disposables.add(new HighlightedLabel(descriptionContainer));
		const path = disposables.add(new MiddleEllipsisPathLabel(DOM.append(descriptionContainer, $('.item-path'))));
		const source = DOM.append(descriptionContainer, $<HTMLAnchorElement>('a.item-source'));

		// Right section for actions (hover-visible)
		const actionsContainer = DOM.append(container, $('.item-right'));
		const actionBar = disposables.add(new ActionBar(actionsContainer, {
			actionViewItemProvider: (action, options) => action.id === MORE_ACTION_ID
				? new AICustomizationMenuActionViewItem(undefined, action, options)
				: createActionViewItem(this.instantiationService, action, options),
		}));
		// Keep the inline actions out of the document tab order by default. Only the
		// focused row's action bar is made tab-focusable (see `setFocusedItemId`),
		// so Tab from a focused row enters that row's actions exactly once instead
		// of cycling through every row's actions.
		actionBar.setFocusable(false);

		const template: IAICustomizationItemTemplateData = {
			container,
			actionsContainer,
			actionBar,
			typeIcon,
			nameLabel,
			disabledLabel,
			badge,
			managedTag,
			statusIcon,
			descriptionContainer,
			description,
			path,
			source,
			disposables,
			elementDisposables,
			iconDisposables,
			currentItemId: undefined,
			menuActionViewItem: undefined,
		};
		this.templates.add(template);
		return template;
	}

	renderElement(entry: IFileItemEntry, index: number, templateData: IAICustomizationItemTemplateData): void {
		templateData.elementDisposables.clear();
		templateData.currentItemId = entry.item.id;
		templateData.actionBar.setFocusable(this.focusedItemId !== undefined && entry.item.id === this.focusedItemId);
		const element = entry.item;

		// Type icon: use per-item override or fall back to prompt type
		templateData.typeIcon.className = 'item-type-icon';
		const renderIcon = () => {
			templateData.iconDisposables.clear();
			renderCustomizationMarketplaceIcon(
				templateData.typeIcon,
				element.typeIcon ?? promptTypeToIcon(element.promptType),
				element.marketplace?.resource.icon,
				this.themeService.getColorTheme().type,
				templateData.iconDisposables,
			);
		};
		renderIcon();
		templateData.elementDisposables.add(this.themeService.onDidColorThemeChange(renderIcon));

		// Hover tooltip: name + where it comes from + badge context
		templateData.elementDisposables.add(this.hoverService.setupDelayedHover(templateData.container, () => {
			let content: string;
			if (entry.type === 'skill-bundle') {
				content = `${element.name}\n${element.description}`;
			} else {
				const originLabel = element.origin ? this.presentation.getOriginLabel(element.origin) : undefined;
				if (element.origin?.kind === 'plugin' || element.origin?.kind === 'extension' || !hasReadableCustomizationContent(element.uri) || element.isBuiltin) {
					content = `${element.name}\n${originLabel?.detail ? localize('itemOriginWithDetail', "{0} ({1})", originLabel.label, originLabel.detail) : originLabel?.label ?? localize('builtinSource', "Built-in")}`;
				} else {
					const isWorkspaceItem = element.source === AICustomizationSources.local;
					const uriLabel = this.labelService.getUriLabel(element.uri, { relative: isWorkspaceItem });
					content = `${element.name}\n${uriLabel}`;
				}
			}
			if (element.badgeTooltip) {
				content += `\n\n${element.badgeTooltip}`;
			}
			return {
				content,
				appearance: {
					compact: true,
					skipFadeInAnimation: true,
				}
			};
		}));

		// Apply disabled styling
		templateData.container.classList.toggle('disabled', element.disabled);
		const disabledLabel = getHookDisabledLabel(element);
		templateData.disabledLabel.textContent = disabledLabel ?? '';
		templateData.disabledLabel.style.display = disabledLabel ? '' : 'none';

		// Name with highlights — nameMatches are pre-computed against the formatted display name
		const displayName = element.displayName ?? formatDisplayName(element.name);
		templateData.nameLabel.set(displayName, element.nameMatches);

		// Optional inline badge (e.g. "always added", "*.ts")
		if (element.badge && element.promptType !== PromptsType.instructions) {
			templateData.badge.textContent = element.badge;
			templateData.badge.style.display = '';
			if (element.badgeTooltip) {
				templateData.elementDisposables.add(this.hoverService.setupManagedHover(
					getDefaultHoverDelegate('mouse'),
					templateData.badge,
					element.badgeTooltip,
				));
			}
		} else {
			templateData.badge.textContent = '';
			templateData.badge.style.display = 'none';
		}

		templateData.managedTag.update(element.organizationControl);

		// Status icon for external items with sync/loading status
		const hideLoadedStatus = element.status === 'loaded'
			&& (element.promptType === PromptsType.agent || element.promptType === PromptsType.skill || element.promptType === PromptsType.instructions || element.promptType === PromptsType.hook);
		if (element.status && !hideLoadedStatus) {
			templateData.statusIcon.style.display = '';
			templateData.statusIcon.className = 'item-status-icon';
			switch (element.status) {
				case 'loading':
					templateData.statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.loading), 'codicon-modifier-spin');
					break;
				case 'loaded':
					templateData.statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.check));
					break;
				case 'degraded':
					templateData.statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.warning));
					break;
				case 'error':
					templateData.statusIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.error));
					break;
			}
			if (element.statusMessage) {
				templateData.elementDisposables.add(this.hoverService.setupManagedHover(
					getDefaultHoverDelegate('mouse'),
					templateData.statusIcon,
					element.statusMessage,
				));
			}
		} else {
			templateData.statusIcon.style.display = 'none';
			templateData.statusIcon.className = 'item-status-icon';
		}

		const contributionSource = this.presentation.getContributionSource(element);
		if (contributionSource) {
			templateData.description.element.style.display = 'none';
			templateData.path.element.style.display = 'none';
			templateData.source.style.display = '';
			templateData.source.textContent = getCustomizationContributionSourceLabel(contributionSource.kind, contributionSource.name);
			templateData.source.classList.toggle('source-link', contributionSource.open !== undefined);
			templateData.source.tabIndex = contributionSource.open && this.focusedItemId === element.id ? 0 : -1;
			if (contributionSource.open) {
				templateData.source.setAttribute('href', '#');
				templateData.source.setAttribute('aria-label', contributionSource.openLabel ?? templateData.source.textContent);
				templateData.elementDisposables.add(DOM.addDisposableListener(templateData.source, DOM.EventType.MOUSE_DOWN, event => event.stopPropagation()));
				templateData.elementDisposables.add(DOM.addStandardDisposableListener(templateData.source, DOM.EventType.KEY_DOWN, event => {
					if (event.keyCode === KeyCode.Enter) {
						event.stopPropagation();
					}
				}));
				templateData.elementDisposables.add(DOM.addDisposableListener(templateData.source, DOM.EventType.CLICK, event => {
					DOM.EventHelper.stop(event, true);
					contributionSource.open?.();
				}));
			} else {
				templateData.source.removeAttribute('href');
				templateData.source.removeAttribute('aria-label');
			}
			templateData.descriptionContainer.style.display = '';
		} else {
			const secondaryText = getCustomizationSecondaryText(element.description, element.filename, element.promptType);
			templateData.source.textContent = '';
			templateData.source.style.display = 'none';
			templateData.source.classList.remove('source-link');
			templateData.source.removeAttribute('href');
			templateData.source.removeAttribute('aria-label');
			templateData.source.tabIndex = -1;
			if (!secondaryText) {
				templateData.description.set('', undefined);
				templateData.path.set('');
				templateData.descriptionContainer.style.display = 'none';
			} else {
				const isPath = element.promptType !== PromptsType.hook || !element.description;
				templateData.description.element.style.display = isPath ? 'none' : '';
				templateData.path.element.style.display = isPath ? '' : 'none';
				if (isPath) {
					templateData.path.set(secondaryText, element.secondaryTextMatches);
				} else {
					templateData.description.set(secondaryText, element.secondaryTextMatches);
				}
				templateData.descriptionContainer.style.display = '';
			}
		}

		if (entry.type === 'skill-bundle') {
			templateData.actionBar.clear();
			templateData.menuActionViewItem = undefined;
			this.updateMenuOpenState(templateData);
			return;
		}

		// Inline action bar from menu
		const context: Record<string, unknown> = {
			uri: element.uri.toString(),
			name: element.name,
			promptType: element.promptType,
			source: element.source,
			pluginUri: element.pluginUri?.toString(),
			pluginLabel: element.origin?.kind === 'plugin' ? element.origin.label : undefined,
			itemId: element.id,
		};

		// Create scoped context key service with item-specific keys for when-clause filtering
		const overlayPairs: [string, string | boolean][] = [
			[AI_CUSTOMIZATION_ITEM_TYPE_KEY, element.promptType],
			[AI_CUSTOMIZATION_ITEM_URI_KEY, element.uri.toString()],
			[AI_CUSTOMIZATION_ITEM_DISABLED_KEY, element.disabled],
		];
		if (element.source) {
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_STORAGE_KEY, element.source]);
		}
		if (element.pluginUri) {
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY, element.pluginUri.toString()]);
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY, isPluginUriRequiredByPolicy(this.agentPluginService, element.pluginUri)]);
		}
		const overlay = this.contextKeyService.createOverlay(overlayPairs);

		const menu = templateData.elementDisposables.add(
			this.menuService.createMenu(getAICustomizationManagementItemMenuId(element.uri), overlay)
		);

		const updateActions = () => {
			templateData.actionBar.clear();
			templateData.menuActionViewItem = undefined;
			if (element.promptType === PromptsType.agent || element.promptType === PromptsType.skill || element.promptType === PromptsType.instructions || element.promptType === PromptsType.hook) {
				const moreAction = templateData.elementDisposables.add(new Action(
					MORE_ACTION_ID,
					localize('customizationMoreActionsAria', "More actions for {0}", displayName),
					ThemeIcon.asClassName(Codicon.ellipsis),
					true,
					() => this.showItemActions(element, templateData.actionsContainer, {
						onShow: () => this.setMenuOpenItemId(element.id),
						onHide: () => {
							if (this.menuOpenItemId === element.id) {
								this.setMenuOpenItemId(undefined);
							}
						},
					}),
				));
				templateData.actionBar.push(moreAction, { icon: true, label: false });
				const menuActionViewItem = templateData.actionBar.viewItems.find(item => item.action.id === MORE_ACTION_ID);
				templateData.menuActionViewItem = menuActionViewItem instanceof AICustomizationMenuActionViewItem ? menuActionViewItem : undefined;
			} else {
				const actions = menu.getActions({ arg: context, shouldForwardArgs: true });
				const { primary } = getContextMenuActions(actions, 'inline');
				templateData.actionBar.push(primary, { icon: true, label: false });
			}
			this.updateMenuOpenState(templateData);
		};
		updateActions();
		templateData.elementDisposables.add(menu.onDidChange(updateActions));

		templateData.actionBar.context = context;
	}

	disposeElement(_entry: IFileItemEntry, _index: number, templateData: IAICustomizationItemTemplateData): void {
		templateData.currentItemId = undefined;
		this.updateMenuOpenState(templateData);
	}

	disposeTemplate(templateData: IAICustomizationItemTemplateData): void {
		this.templates.delete(templateData);
		templateData.elementDisposables.dispose();
		templateData.disposables.dispose();
	}

	private setMenuOpenItemId(itemId: string | undefined): void {
		this.menuOpenItemId = itemId;
		for (const template of this.templates) {
			this.updateMenuOpenState(template);
		}
	}

	private updateMenuOpenState(templateData: IAICustomizationItemTemplateData): void {
		const menuOpen = templateData.currentItemId !== undefined && templateData.currentItemId === this.menuOpenItemId;
		templateData.container.classList.toggle('menu-open', menuOpen);
		templateData.menuActionViewItem?.setExpanded(menuOpen);
	}
}

/**
 * Maps a UI section to the items-model section, or `undefined` if the
 * section isn't sourced from the customization harness pipeline (e.g.
 * MCP Servers, Plugins, Models — those have their own services).
 */
function toItemsModelSection(section: AICustomizationManagementSection): ItemsModelSection | undefined {
	switch (section) {
		case AICustomizationManagementSection.Agents:
		case AICustomizationManagementSection.Skills:
		case AICustomizationManagementSection.Instructions:
		case AICustomizationManagementSection.Prompts:
		case AICustomizationManagementSection.Hooks:
			return section;
		default:
			return undefined;
	}
}

export function usesCustomizationTreePresentation(section: AICustomizationManagementSection): boolean {
	return section === AICustomizationManagementSection.Agents
		|| section === AICustomizationManagementSection.Skills
		|| section === AICustomizationManagementSection.Instructions
		|| section === AICustomizationManagementSection.Hooks
		|| section === AICustomizationManagementSection.Prompts;
}

export function getCustomizationSearchAriaLabel(section: AICustomizationManagementSection): string {
	switch (section) {
		case AICustomizationManagementSection.Agents:
			return localize('searchAgentsAriaLabel', "Search agents...");
		case AICustomizationManagementSection.Skills:
			return localize('searchSkillsAriaLabel', "Search skills...");
		case AICustomizationManagementSection.Instructions:
			return localize('searchInstructionsAriaLabel', "Search instructions...");
		case AICustomizationManagementSection.Hooks:
			return localize('searchHooksAriaLabel', "Search hooks...");
		case AICustomizationManagementSection.Prompts:
		default:
			return localize('searchPromptsAriaLabel', "Search prompts...");
	}
}

export function getAlwaysVisibleCustomizationGroupKeys(section: AICustomizationManagementSection, isFiltering: boolean): readonly string[] {
	return usesCustomizationTreePresentation(section) && !isFiltering
		? [PromptsStorage.local, PromptsStorage.user]
		: [];
}

export function getTargetedCreateActionLabel(label: string, compactLabel?: string): string {
	return compactLabel ?? label.replace(/^\$\([^)]+\)\s*/, '');
}

/**
 * Returns the ARIA status announcement string for a given section, item
 * count, and whether a search filter is active. Exported for testing.
 */
export function getCountAnnouncement(section: AICustomizationManagementSection, count: number, isFiltering: boolean): string {
	switch (section) {
		case AICustomizationManagementSection.Agents:
			if (isFiltering) {
				if (count === 0) { return localize('countAgentsNoResults', "No agents found"); }
				if (count === 1) { return localize('countAgentsOneResult', "1 agent found"); }
				return localize('countAgentsResults', "{0} agents found", count);
			}
			if (count === 0) { return localize('countAgentsNone', "No agents"); }
			if (count === 1) { return localize('countAgentsOne', "1 agent"); }
			return localize('countAgents', "{0} agents", count);
		case AICustomizationManagementSection.Skills:
			if (isFiltering) {
				if (count === 0) { return localize('countSkillsNoResults', "No skills found"); }
				if (count === 1) { return localize('countSkillsOneResult', "1 skill found"); }
				return localize('countSkillsResults', "{0} skills found", count);
			}
			if (count === 0) { return localize('countSkillsNone', "No skills"); }
			if (count === 1) { return localize('countSkillsOne', "1 skill"); }
			return localize('countSkills', "{0} skills", count);
		case AICustomizationManagementSection.Instructions:
			if (isFiltering) {
				if (count === 0) { return localize('countInstructionsNoResults', "No instructions found"); }
				if (count === 1) { return localize('countInstructionsOneResult', "1 instruction file found"); }
				return localize('countInstructionsResults', "{0} instruction files found", count);
			}
			if (count === 0) { return localize('countInstructionsNone', "No instructions"); }
			if (count === 1) { return localize('countInstructionsOne', "1 instruction file"); }
			return localize('countInstructions', "{0} instruction files", count);
		case AICustomizationManagementSection.Hooks:
			if (isFiltering) {
				if (count === 0) { return localize('countHooksNoResults', "No hooks found"); }
				if (count === 1) { return localize('countHooksOneResult', "1 hook found"); }
				return localize('countHooksResults', "{0} hooks found", count);
			}
			if (count === 0) { return localize('countHooksNone', "No hooks"); }
			if (count === 1) { return localize('countHooksOne', "1 hook"); }
			return localize('countHooks', "{0} hooks", count);
		case AICustomizationManagementSection.Prompts:
		default:
			if (isFiltering) {
				if (count === 0) { return localize('countPromptsNoResults', "No prompts found"); }
				if (count === 1) { return localize('countPromptsOneResult', "1 prompt found"); }
				return localize('countPromptsResults', "{0} prompts found", count);
			}
			if (count === 0) { return localize('countPromptsNone', "No prompts"); }
			if (count === 1) { return localize('countPromptsOne', "1 prompt"); }
			return localize('countPrompts', "{0} prompts", count);
	}
}

/**
 * An ordered create action for the add button.
 */
interface ICreateAction {
	readonly label: string;
	readonly compactLabel?: string;
	readonly enabled: boolean;
	readonly tooltip?: string;
	readonly kind?: 'generate';
	readonly target?: 'workspace' | 'user';
	run(workspaceFolder?: URI): void;
}

interface ICustomizationItemGroup {
	readonly groupKey: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly description: string;
	readonly items: IAICustomizationListItem[];
	readonly workspaceFolder?: URI;
}

/**
 * Presentation context the item renderer needs from the widget.
 */
interface IAICustomizationItemPresentation {
	getOriginLabel(origin: IAICustomizationListItemOrigin): { readonly label: string; readonly detail: string };
	getContributionSource(item: IAICustomizationListItem): IContributionSourcePresentation | undefined;
}

/** Group key for customizations built into VS Code or the agent. */
const BUILTIN_GROUP_KEY = 'builtin';

/**
 * Widget that displays a searchable list of AI customization items.
 */
export function getCollapsedCustomizationGroupKey(section: AICustomizationManagementSection, groupKey: string): string {
	return `${section}:${groupKey}`;
}

export function getCustomizationItemStatusLabel(item: IAICustomizationListItem): string | undefined {
	switch (item.status) {
		case 'loading': return localize('customizationStatusLoading', "Loading");
		case 'loaded': return localize('customizationStatusLoaded', "Loaded");
		case 'degraded': return localize('customizationStatusDegraded', "Needs attention");
		case 'error': return localize('customizationStatusError', "Error");
		default: return undefined;
	}
}

function getHookDisabledLabel(item: IAICustomizationListItem): string | undefined {
	return item.promptType === PromptsType.hook && item.disabled && item.disabledReason?.source === 'plugin'
		? getCustomizationDisabledLabel(item.disabledReason)
		: undefined;
}

export function getCustomizationItemAriaLabel(item: IAICustomizationListItem, sourceLabel?: string): string {
	const displayName = item.displayName ?? formatDisplayName(item.name);
	const secondaryText = sourceLabel ?? getCustomizationSecondaryText(item.description, item.filename, item.promptType);
	const statusLabel = getCustomizationItemStatusLabel(item);
	const accessibleSecondaryText = [secondaryText, statusLabel, item.statusMessage, item.organizationControl ? getOrganizationManagedTooltip(item.organizationControl) : undefined].filter(Boolean).join('. ');
	const nameAndDescription = accessibleSecondaryText ? localize('itemAriaLabel', "{0}. {1}", displayName, accessibleSecondaryText) : displayName;
	const disabledLabel = getHookDisabledLabel(item);
	return disabledLabel ? localize('itemAriaLabelDisabledReason', "{0}, Disabled because its plugin is disabled", nameAndDescription)
		: item.disabled ? localize('itemAriaLabelDisabled', "{0}, disabled", nameAndDescription) : nameAndDescription;
}

export function getMultiRootWorkspaceRelativeFilename(item: IAICustomizationListItem, workspaceContextService: IWorkspaceContextService, labelService: ILabelService): string {
	if (getAICustomizationWorkspaceGroups(workspaceContextService).length === 0 ||
		!getAICustomizationWorkspaceGroupForResource(item.uri, workspaceContextService)) {
		return item.filename;
	}
	return labelService.getUriLabel(item.uri, { relative: true, noPrefix: true });
}

export class AICustomizationListWidget extends Disposable {
	private readonly expandedSkillBundles = new Set<string>();

	readonly element: HTMLElement;

	private sectionTitleHeader!: HTMLElement;
	private sectionTitle!: HTMLElement;
	private sectionTitleDescription!: HTMLElement;
	private sectionTitleDescriptionText!: HTMLElement;
	private sectionLink!: HTMLAnchorElement;
	private browseCustomizationsButton!: Button;
	private searchAndButtonContainer!: HTMLElement;
	private searchContainer!: HTMLElement;
	private searchInput!: InputBox;
	private addButtonContainer!: HTMLElement;
	private addButton!: ButtonWithDropdown;
	private addButtonSimple!: Button;
	private listContainer!: HTMLElement;
	private list!: WorkbenchObjectTree<IListEntry>;
	private emptyStateContainer!: HTMLElement;
	private emptyStateText!: HTMLElement;
	private emptyStateSubtext!: HTMLElement;

	private currentSection: AICustomizationManagementSection = AICustomizationManagementSection.Agents;
	private organizationPolicyNotice!: CustomizationOrganizationPolicyNotice;
	private sectionNoticesElement!: HTMLElement;
	private sectionNotices: readonly ICustomizationSectionNotice[] = [];
	private readonly sectionNoticeDisposables = this._register(new DisposableStore());
	/** Notices the user collapsed, by severity and title, kept while their messages change. */
	private readonly collapsedSectionNotices = new Set<string>();
	private allItems: readonly IAICustomizationListItem[] = [];
	private displayEntries: IListEntry[] = [];
	private searchQuery: string = '';
	private skillBundleFilter: string | undefined;
	private sectionLoading = false;
	/** Groups the user collapsed, keyed by section and group, restored whenever the items are re-rendered without a search. */
	private readonly collapsedGroups = new Set<string>();
	/** The section whose tree is rendered, so that only a section change starts the tree from scratch. */
	private renderedTreeSection: AICustomizationManagementSection | undefined;
	private _layoutDeferred = false;
	private lastLayoutWidth = 0;
	private lastLayoutHeight = 0;
	private lastHeaderHeight = 0;
	private readonly dropdownActionDisposables = this._register(new DisposableStore());

	/** Monotonically increasing counter; guards the post-load announcement against stale calls. */
	private _sectionLoadId = 0;

	private readonly delayedFilter = new Delayer<void>(200);

	/** Subscription to the items model for the current section; refreshed on setSection. */
	private readonly currentSectionSubscription = this._register(new MutableDisposable());

	private readonly _onDidSelectItem = this._register(new Emitter<IAICustomizationListItem>());
	readonly onDidSelectItem: Event<IAICustomizationListItem> = this._onDidSelectItem.event;

	private readonly _onDidChangeItemCount = this._register(new Emitter<number>());
	readonly onDidChangeItemCount: Event<number> = this._onDidChangeItemCount.event;

	private readonly _onDidRequestCreate = this._register(new Emitter<{ type: PromptsType; workspaceFolder?: URI }>());
	readonly onDidRequestCreate: Event<{ type: PromptsType; workspaceFolder?: URI }> = this._onDidRequestCreate.event;

	private readonly _onDidRequestCreateManual = this._register(new Emitter<{ type: PromptsType; target: 'local' | 'user' | 'workspace-root'; rootFileName?: string; workspaceFolder?: URI }>());
	readonly onDidRequestCreateManual: Event<{ type: PromptsType; target: 'local' | 'user' | 'workspace-root'; rootFileName?: string; workspaceFolder?: URI }> = this._onDidRequestCreateManual.event;

	private readonly _onDidRequestBrowse = this._register(new Emitter<void>());
	readonly onDidRequestBrowse: Event<void> = this._onDidRequestBrowse.event;

	private readonly _onDidRequestShowPlugin = this._register(new Emitter<{ readonly plugin?: IAgentPlugin; readonly name: string }>());
	/**
	 * Fires when a row's plugin link is activated, with the plugin when it is
	 * installed on this computer. Plugin links are only shown while this has listeners.
	 */
	readonly onDidRequestShowPlugin: Event<{ readonly plugin?: IAgentPlugin; readonly name: string }> = this._onDidRequestShowPlugin.event;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IPromptsService private readonly promptsService: IPromptsService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILabelService private readonly labelService: ILabelService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IHoverService private readonly hoverService: IHoverService,
		@IFileService private readonly fileService: IFileService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICustomizationMarketplaceService private readonly marketplaceService: ICustomizationMarketplaceService,
		@IAICustomizationItemsModel private readonly itemsModel: IAICustomizationItemsModel,
		@IAgentPluginService private readonly agentPluginService: IAgentPluginService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IProductService private readonly productService: IProductService,
	) {
		super();
		this.element = $('.ai-customization-list-widget');
		this.create();

		// Re-render the add button when the active project root or harness changes.
		// Item discovery itself is owned by the items model; we just rebind the
		// per-section subscription so the UI follows whichever harness is active.
		this._register(autorun(reader => {
			this.workspaceService.activeProjectRoot.read(reader);
			this.updateAddButton();
		}));
		this._register(autorun(reader => {
			this.harnessService.activeHarness.read(reader);
			this.harnessService.availableHarnesses.read(reader);
			this.updateAddButton();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (affectsCustomizationDiscoveryAvailability(event, this.marketplaceService) &&
				this.currentSection === AICustomizationManagementSection.Skills) {
				this.updateHeaderActions();
				this.filterItems();
			}
		}));
		if (this.marketplaceService.onDidChangeSources) {
			this._register(this.marketplaceService.onDidChangeSources(() => {
				if (this.currentSection === AICustomizationManagementSection.Skills) {
					this.updateHeaderActions();
					this.filterItems();
				}
			}));
		}
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.filterItems()));
	}

	private create(): void {
		// Section title header (title + description with inline learn more) at the top.
		this.sectionTitleHeader = DOM.append(this.element, $('.section-title-header'));
		const titleRow = DOM.append(this.sectionTitleHeader, $('.section-title-row'));
		this.sectionTitle = DOM.append(titleRow, $('h2.section-title'));
		const titleActions = DOM.append(titleRow, $('.section-title-actions'));
		const browseLabel = localize('browseSkills', "Browse");
		this.browseCustomizationsButton = this._register(new Button(titleActions, {
			...defaultButtonStyles,
			secondary: true,
			small: true,
			title: browseLabel,
			ariaLabel: browseLabel,
		}));
		this.browseCustomizationsButton.label = browseLabel;
		this._register(this.browseCustomizationsButton.onDidClick(() => this._onDidRequestBrowse.fire()));
		this.updateHeaderActions();
		this.sectionTitleDescription = DOM.append(this.sectionTitleHeader, $('p.section-title-description'));
		this.sectionTitleDescriptionText = DOM.append(this.sectionTitleDescription, $('span.section-title-description-text'));
		// Real whitespace text node between description and link so the gap collapses
		// when the link wraps to a new line (a CSS margin-left would push it inward).
		this.sectionTitleDescription.appendChild(document.createTextNode(' '));
		this.sectionLink = DOM.append(this.sectionTitleDescription, $('a.section-title-link')) as HTMLAnchorElement;
		this._register(DOM.addDisposableListener(this.sectionLink, 'click', (e) => {
			e.preventDefault();
			const href = this.sectionLink.href;
			if (href) {
				this.openerService.open(URI.parse(href));
			}
		}));
		this.organizationPolicyNotice = this._register(this.instantiationService.createInstance(CustomizationOrganizationPolicyNotice));
		this.sectionTitleHeader.appendChild(this.organizationPolicyNotice.element);
		this.organizationPolicyNotice.setSection(this.currentSection);

		// Re-layout when the header height changes (e.g. description wraps,
		// or CSS adjustments alter padding) so the list's allotted height stays
		// in sync with the actual on-screen header size. Only relayout when the
		// header height actually changed to avoid redundant work on DPR changes
		// or width-only resizes.
		const targetWindow = DOM.getWindow(this.element);
		const headerObserver = this._register(new DOM.DisposableResizeObserver(
			'AICustomizationListWidget.sectionTitleHeader',
			() => {
				if (this.lastLayoutWidth <= 0 || this.lastLayoutHeight <= 0) {
					return;
				}
				const headerHeight = this.sectionTitleHeader.offsetHeight;
				if (headerHeight === this.lastHeaderHeight) {
					return;
				}
				this.layout(this.lastLayoutHeight, this.lastLayoutWidth);
			},
			targetWindow,
		));
		this._register(headerObserver.observe(this.sectionTitleHeader));

		// Search and button container
		this.searchAndButtonContainer = DOM.append(this.element, $('.list-search-and-button-container'));

		// Search container
		this.searchContainer = DOM.append(this.searchAndButtonContainer, $('.list-search-container'));
		const searchLabel = getCustomizationSearchAriaLabel(this.currentSection);
		this.searchInput = this._register(new InputBox(this.searchContainer, this.contextViewService, {
			placeholder: searchLabel,
			ariaLabel: searchLabel,
			inputBoxStyles: defaultInputBoxStyles,
		}));

		this._register(this.searchInput.onDidChange(() => {
			this.skillBundleFilter = undefined;
			this.searchQuery = this.searchInput.value;
			this.delayedFilter.trigger(() => {
				const matchCount = this.filterItems();
				this.announceItemCount(matchCount);
				if (this.searchQuery.trim()) {
					this.telemetryService.publicLog2<CustomizationEditorSearchEvent, CustomizationEditorSearchClassification>('chatCustomizationEditor.search', {
						section: this.currentSection,
						resultCount: matchCount,
					});
				}
			});
		}));

		// Add button container next to search
		this.addButtonContainer = DOM.append(this.searchAndButtonContainer, $('.list-add-button-container'));

		// Simple button (for single-action case, no dropdown)
		this.addButtonSimple = this._register(new Button(this.addButtonContainer, {
			...defaultButtonStyles,
		}));
		this.addButtonSimple.element.classList.add('list-add-button');
		this._register(this.addButtonSimple.onDidClick(() => this.executePrimaryCreateAction()));

		// Button with dropdown (for multi-action case)
		this.addButton = this._register(new ButtonWithDropdown(this.addButtonContainer, {
			...defaultButtonStyles,
			contextMenuProvider: this.contextMenuService,
			addPrimaryActionToDropdown: false,
			actions: { getActions: () => this.getDropdownActions() },
		}));
		this.addButton.element.classList.add('list-add-button');
		this._register(this.addButton.onDidClick(() => this.executePrimaryCreateAction()));

		// Problems with the section as a whole, such as files that failed to load
		this.sectionNoticesElement = DOM.append(this.element, $('.customization-section-notices'));

		// List container
		this.listContainer = DOM.append(this.element, $('.list-container'));

		// Empty state container
		this.emptyStateContainer = DOM.append(this.element, $('.list-empty-state'));
		const emptyStateHeader = DOM.append(this.emptyStateContainer, $('.empty-state-header'));
		this.emptyStateText = DOM.append(emptyStateHeader, $('.empty-state-text'));
		this.emptyStateSubtext = DOM.append(this.emptyStateContainer, $('.empty-state-subtext'));
		this.emptyStateContainer.style.display = 'none';

		// Create list
		const itemRenderer = this.instantiationService.createInstance(
			AICustomizationItemRenderer,
			(item: IAICustomizationListItem, anchor: HTMLElement, lifecycle: IItemContextMenuLifecycle) => this.showItemContextMenu(item, anchor, lifecycle),
			{
				getOriginLabel: origin => this.getOriginLabel(origin),
				getContributionSource: item => this.getContributionSource(item),
			} satisfies IAICustomizationItemPresentation,
		);
		this.list = this._register(this.instantiationService.createInstance(
			WorkbenchObjectTree<IListEntry>,
			'AICustomizationManagementList',
			this.listContainer,
			new AICustomizationListDelegate(),
			[
				asTreeRenderer(new GroupHeaderRenderer(this.hoverService, (entry, container, disposables) => this.renderTreeGroupActions(entry, container, disposables))),
				asTreeRenderer(itemRenderer),
			],
			{
				indent: 8,
				renderIndentGuides: RenderIndentGuides.None,
				hideTwistiesOfChildlessElements: false,
				overrideStyles: customizationTreeStyles,
				identityProvider: {
					getId: (entry: IListEntry) => entry.type === 'group-header' ? entry.id : entry.item.id,
				},
				accessibilityProvider: {
					getAriaLabel: (entry: IListEntry) => {
						if (entry.type === 'group-header') {
							return getCustomizationGroupAriaLabel(entry.label, entry.count, entry.description);
						}
						const contributionSource = this.getContributionSource(entry.item);
						const sourceLabel = contributionSource && getCustomizationContributionSourceLabel(contributionSource.kind, contributionSource.name);
						const label = getCustomizationItemAriaLabel(entry.item, sourceLabel);
						if (entry.type === 'file-item' && !hasReadableCustomizationContent(entry.item.uri)) {
							return localize('itemAriaLabelNoSourceContent', "{0}, source content unavailable", label);
						}
						return label;
					},
					getWidgetAriaLabel: () => localize('listAriaLabel', "Agent Customizations"),
				},
				keyboardNavigationLabelProvider: {
					getKeyboardNavigationLabel: (entry: IListEntry) => entry.type === 'group-header' ? entry.label : entry.item.displayName ?? entry.item.name,
				},
				multipleSelectionSupport: false,
				openOnSingleClick: true,
			}
		));

		// Handle item selection (single click opens item, group header toggles)
		this._register(this.list.onDidOpen(e => {
			if (e.element?.type === 'file-item' && hasReadableCustomizationContent(e.element.item.uri)) {
				this._onDidSelectItem.fire(e.element.item);
			}
		}));

		this._register(this.list.onDidChangeCollapseState(event => {
			const entry = event.node.element;
			if (entry?.type === 'skill-bundle' && !this.searchQuery.trim()) {
				if (event.node.collapsed) {
					this.expandedSkillBundles.delete(entry.item.id);
				} else {
					this.expandedSkillBundles.add(entry.item.id);
				}
			} else if (entry?.type === 'group-header' && !this.searchQuery.trim()) {
				const key = this.getCollapsedGroupKey(entry.groupKey);
				if (event.node.collapsed) {
					this.collapsedGroups.add(key);
				} else {
					this.collapsedGroups.delete(key);
				}
			}
		}));

		// Keep only the focused row's inline action bar in the document tab order
		// so Tab from a focused row enters that row's actions exactly once instead
		// of cycling through the action bar of every rendered row.
		this._register(this.list.onDidChangeFocus(e => {
			const entry = e.elements[0];
			itemRenderer.setFocusedItemId(entry?.type === 'file-item' ? entry.item.id : undefined);
		}));

		// When the list itself receives DOM focus (e.g. via Tab) and no row is
		// focused yet, focus the first selectable item (skipping group headers)
		// so the focus indicator is visible instead of requiring the user to
		// press an arrow key first.
		this._register(this.list.onDidFocus(() => {
			focusFirstCustomizationTreeItem<IListEntry>(this.list, this.displayEntries, entry => entry.type !== 'group-header' && this.isEntryVisible(entry));
		}));

		this._register(this.list.onContextMenu(e => this.onContextMenu(e)));

		// Refresh on file deletions so the list updates after inline delete actions
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.gotDeleted()) {
				this.refresh();
			}
		}));

		this.updateSectionHeader();
		this.updateAddButton();
	}

	/**
	 * Handles context menu for list items.
	 */
	private onContextMenu(e: ITreeContextMenuEvent<IListEntry | null>): void {
		if (!e.element || e.element.type !== 'file-item') {
			return;
		}

		this.showItemContextMenu(e.element.item, e.anchor);
	}

	private showItemContextMenu(item: IAICustomizationListItem, anchor: IListContextMenuEvent<IListEntry>['anchor'], lifecycle?: IItemContextMenuLifecycle): void {
		// Create context for the menu actions
		const context: Record<string, unknown> = {
			uri: item.uri.toString(),
			name: item.name,
			promptType: item.promptType,
			source: item.source,
			pluginUri: item.pluginUri?.toString(),
			pluginLabel: item.origin?.kind === 'plugin' ? item.origin.label : undefined,
			itemId: item.id,
		};

		// Create scoped context key service with item-specific keys for when-clause filtering
		const overlayPairs: [string, string | boolean][] = [
			[AI_CUSTOMIZATION_ITEM_TYPE_KEY, item.promptType],
			[AI_CUSTOMIZATION_ITEM_URI_KEY, item.uri.toString()],
			[AI_CUSTOMIZATION_ITEM_DISABLED_KEY, item.disabled],
		];
		if (item.source) {
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_STORAGE_KEY, item.source]);
		}
		if (item.pluginUri) {
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY, item.pluginUri.toString()]);
			overlayPairs.push([AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY, isPluginUriRequiredByPolicy(this.agentPluginService, item.pluginUri)]);
		}
		const menuDisposables = new DisposableStore();
		const overlay = this.contextKeyService.createOverlay(overlayPairs);

		// Get menu actions, excluding inline actions to avoid duplicates
		const actions = this.menuService.getMenuActions(getAICustomizationManagementItemMenuId(item.uri), overlay, {
			arg: context,
			shouldForwardArgs: true,
		});

		const { secondary } = getContextMenuActions(actions, 'inline');

		// Add copy path actions (not shown for built-in items where the path is an implementation detail)
		const copyActions = item.isBuiltin || !hasReadableCustomizationContent(item.uri) ? [] : [
			new Separator(),
			menuDisposables.add(new Action('copyFullPath', localize('copyFullPath', "Copy Full Path"), undefined, true, async () => {
				const path = item.uri.scheme === Schemas.file ? item.uri.fsPath : item.uri.toString(true);
				await this.clipboardService.writeText(path);
			})),
			menuDisposables.add(new Action('copyRelativePath', localize('copyRelativePath', "Copy Relative Path"), undefined, true, async () => {
				const basePath = this.workspaceService.getActiveProjectRoot();
				if (basePath && item.uri.fsPath.startsWith(basePath.fsPath)) {
					const relative = item.uri.fsPath.substring(basePath.fsPath.length + 1);
					await this.clipboardService.writeText(relative);
				} else {
					// Fallback to workspace-relative via label service
					const relativePath = this.labelService.getUriLabel(item.uri, { relative: true });
					await this.clipboardService.writeText(relativePath);
				}
			})),
		];

		const menuActions = [...secondary, ...copyActions];
		if (menuActions.length === 0) {
			menuDisposables.dispose();
			return;
		}

		lifecycle?.onShow();
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => menuActions,
			autoSelectItem: lifecycle ? true : undefined,
			onHide: () => {
				menuDisposables.dispose();
				lifecycle?.onHide();
			},
		});
	}

	/**
	 * Sets the current section and binds the list to the model's per-section
	 * observable. Returns once the initial fetch for the section has resolved
	 * so that callers (e.g. tests/fixtures) can rely on rendered output
	 * reflecting at least one fetch.
	 */
	async setSection(section: AICustomizationManagementSection): Promise<void> {
		const loadId = ++this._sectionLoadId;
		if (section !== this.currentSection) {
			this.skillBundleFilter = undefined;
		}
		this.currentSection = section;
		this.updateSectionHeader();
		this.organizationPolicyNotice.setSection(section);

		const modelSection = toItemsModelSection(section);
		if (!modelSection) {
			this.sectionLoading = false;
			this.currentSectionSubscription.clear();
			this.renderSectionNotices([]);
			this.allItems = [];
			this.element.classList.remove('show-item-type-icons');
			const matchCount = this.filterItems();
			this._onDidChangeItemCount.fire(0);
			this.updateAddButton();
			this.announceItemCount(matchCount);
			return;
		}

		const observable = this.itemsModel.getItems(modelSection);
		const notices = this.itemsModel.getSectionNotices(modelSection);
		this.sectionLoading = true;
		this.currentSectionSubscription.value = autorun(reader => {
			this.renderSectionNotices(notices.read(reader));
			const items = observable.read(reader);
			this.allItems = items;
			this.element.classList.toggle('show-item-type-icons', items.some(item => !!item.marketplace?.resource.icon));
			const matchCount = this.filterItems();
			this._onDidChangeItemCount.fire(items.length);
			if (!this.sectionLoading) {
				this.announceItemCount(matchCount);
			}
		});
		this.updateAddButton();
		await this.itemsModel.whenSectionLoaded(modelSection);
		// Only announce if this is still the most recent section change; a newer
		// setSection() call may have already taken over and will make its own
		// announcement once its own load resolves.
		if (loadId === this._sectionLoadId) {
			this.sectionLoading = false;
			this.filterItems();
			this.announceItemCount(this.applySearchFilter(this.getItemsForDisplay(this.allItems)).length);
		}
	}

	/**
	 * Updates the section header based on the current section.
	 */
	private updateSectionHeader(): void {
		let title: string;
		let description: string;
		let docsUrl: string;
		let learnMoreLabel: string;
		switch (this.currentSection) {
			case AICustomizationManagementSection.Agents:
				title = localize('agents', "Agents");
				description = localize('agentsDescription', "Configure the AI to adopt different personas tailored to specific development tasks. Each agent has its own instructions, tools, and behavior.");
				docsUrl = 'https://code.visualstudio.com/docs/agent-customization/custom-agents?referrer=in-product';
				learnMoreLabel = localize('learnMoreAgents', "Learn more about custom agents");
				break;
			case AICustomizationManagementSection.Skills:
				title = localize('skills', "Skills");
				description = localize('skillsDescription', "Folders of instructions, scripts, and resources that Copilot loads when relevant to perform specialized tasks.");
				docsUrl = 'https://code.visualstudio.com/docs/agent-customization/agent-skills?referrer=in-product';
				learnMoreLabel = localize('learnMoreSkills', "Learn more about agent skills");
				break;
			case AICustomizationManagementSection.Instructions:
				title = localize('instructions', "Instructions");
				description = localize('instructionsDescription', "Define common guidelines and rules that automatically influence how AI generates code and handles development tasks.");
				docsUrl = 'https://code.visualstudio.com/docs/agent-customization/custom-instructions?referrer=in-product';
				learnMoreLabel = localize('learnMoreInstructions', "Learn more about custom instructions");
				break;
			case AICustomizationManagementSection.Hooks:
				title = localize('hooks', "Hooks");
				description = localize('hooksDescription', "Commands that run at specific points in an agent session.");
				docsUrl = 'https://code.visualstudio.com/docs/agent-customization/hooks?referrer=in-product';
				learnMoreLabel = localize('learnMoreHooks', "Learn more about hooks");
				break;
			case AICustomizationManagementSection.Prompts:
			default:
				title = localize('prompts', "Prompts");
				description = localize('promptsDescription', "Reusable prompts for common development tasks like generating code, performing reviews, or scaffolding components.");
				docsUrl = 'https://code.visualstudio.com/docs/agent-customization/prompt-files?referrer=in-product';
				learnMoreLabel = localize('learnMorePrompts', "Learn more about prompt files");
				break;
		}
		this.sectionTitle.textContent = title;
		this.sectionTitleDescriptionText.textContent = description;
		this.sectionLink.textContent = learnMoreLabel;
		this.sectionLink.href = docsUrl;
		const searchLabel = getCustomizationSearchAriaLabel(this.currentSection);
		this.searchInput.setPlaceHolder(searchLabel);
		this.searchInput.setAriaLabel(searchLabel);
		this.updateHeaderActions();
	}

	private updateHeaderActions(): void {
		const visible = this.currentSection === AICustomizationManagementSection.Skills &&
			isCustomizationDiscoveryAvailable(this.configurationService, this.marketplaceService);
		this.browseCustomizationsButton.element.style.display = visible ? '' : 'none';
	}

	/**
	 * Updates the add button by building a unified action list.
	 * The first action becomes the primary button; the rest go in the dropdown.
	 */
	private updateAddButton(): void {
		if (this.usesCustomizationTreePresentation()) {
			this.addButton.element.style.display = 'none';
			this.addButtonSimple.element.style.display = 'none';
			return;
		}

		const actions = this.getCreateActions();
		const [primary, ...dropdown] = actions;
		const hasDropdown = dropdown.length > 0;

		// Toggle which button is visible
		this.addButton.element.style.display = hasDropdown ? '' : 'none';
		this.addButtonSimple.element.style.display = hasDropdown ? 'none' : '';

		if (!primary) {
			this.addButtonSimple.element.style.display = 'none';
			this.addButton.element.style.display = 'none';
			return;
		}

		if (hasDropdown) {
			this.addButton.label = primary.label;
			this.addButton.enabled = primary.enabled;
			this.addButton.primaryButton.setTitle(primary.tooltip ?? '');
			this.addButton.dropdownButton.setTitle('');
		} else {
			this.addButtonSimple.label = primary.label;
			this.addButtonSimple.enabled = primary.enabled;
			this.addButtonSimple.setTitle(primary.tooltip ?? '');
		}
	}

	/**
	 * Builds an ordered list of create actions for the current section.
	 * The first entry is the primary button; remaining entries are dropdown items.
	 */
	getCreateActions(): ICreateAction[] {
		const typeLabel = this.getTypeLabel();
		const promptType = sectionToPromptType(this.currentSection);
		const descriptor = this.harnessService.getActiveDescriptor();
		const override = descriptor.sectionOverrides?.get(this.currentSection);
		const hasWorkspace = this.hasActiveWorkspace();
		const showGenerate = !this.workspaceService.isSessionsWindow && (!descriptor.hideGenerateButton || !!descriptor.showGenerateButtonFor?.includes(promptType));

		// Full command override (e.g. Claude hooks) — single action, no dropdown
		if (override?.commandId) {
			return [{
				label: override.label ?? localize('newCustomization', "New {0}", typeLabel),
				enabled: true,
				run: () => { this.commandService.executeCommand(override.commandId!); },
			}];
		}

		// Check for menu-contributed create actions from extensions.
		// Extensions contribute to AICustomizationManagementCreateMenuId with
		// when-clauses targeting chatCustomizationSessionType and
		// chatCustomizationSection context keys.
		// When a harness contributes create actions, they REPLACE the built-in ones
		// for all section types, including hooks.
		const menuActions = this.menuService.getMenuActions(
			AICustomizationManagementCreateMenuId,
			this.contextKeyService,
			{ shouldForwardArgs: true },
		);
		const extensionCreateActions: ICreateAction[] = [];
		for (const [, group] of menuActions) {
			for (const menuItem of group) {
				if (menuItem instanceof MenuItemAction) {
					extensionCreateActions.push({
						label: typeof menuItem.item.title === 'string' ? menuItem.item.title : menuItem.item.title.value,
						enabled: menuItem.enabled,
						run: () => { menuItem.run(); },
					});
				}
			}
		}

		if (extensionCreateActions.length > 0) {
			return extensionCreateActions;
		}

		const createTypeLabel = override?.typeLabel ?? typeLabel;
		const actions: ICreateAction[] = [];
		const addedTargets = new Set<string>();

		// Root-file primary button (e.g. "Add CLAUDE.md") — only when workspace is open.
		// Without a workspace, user creation becomes primary and rootFile goes to dropdown.
		if (override?.rootFile && hasWorkspace) {
			actions.push({
				label: override.label ?? localize('newCustomization', "New {0}", typeLabel),
				enabled: true,
				target: 'workspace',
				run: workspaceFolder => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'workspace-root', workspaceFolder }); },
			});
			addedTargets.add('workspace-root');
		}

		// Hooks have a simplified action set
		if (promptType === PromptsType.hook) {
			if (showGenerate) {
				actions.push({
					label: localize('generateWithAI', "Generate with AI"),
					tooltip: localize('generateCustomizationWithAI', "Generate {0} with AI", typeLabel),
					enabled: true,
					kind: 'generate',
					run: workspaceFolder => { this._onDidRequestCreate.fire({ type: promptType, workspaceFolder }); },
				});
			}
			if (hasWorkspace) {
				actions.push({
					label: localize('newHook', "New Hook"),
					compactLabel: localize('newHook', "New Hook"),
					enabled: true,
					target: 'workspace',
					run: workspaceFolder => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'local', workspaceFolder }); },
				});
			}
			actions.push({
				label: localize('newHook', "New Hook"),
				compactLabel: localize('newHook', "New Hook"),
				enabled: true,
				target: 'user',
				run: () => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'user' }); },
			});
			return actions;
		}

		// Non-hook sections: build the full action list

		if (!override?.rootFile) {
			// Determine the primary action (first in list)
			if (showGenerate) {
				// Local exposes one non-storage-scoped AI generation action.
				actions.push({
					label: localize('generateWithAI', "Generate with AI"),
					tooltip: localize('generateCustomizationWithAI', "Generate {0} with AI", typeLabel),
					enabled: true,
					kind: 'generate',
					run: workspaceFolder => { this._onDidRequestCreate.fire({ type: promptType, workspaceFolder }); },
				});
			} else if (hasWorkspace) {
				// Sessions or non-local harness with workspace: workspace is primary
				actions.push({
					label: localize('newWorkspaceCustomization', "New {0} (Workspace)", createTypeLabel),
					compactLabel: localize('newCustomization', "New {0}", createTypeLabel),
					enabled: true,
					target: 'workspace',
					run: workspaceFolder => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'local', workspaceFolder }); },
				});
				addedTargets.add('workspace');
			} else {
				// No workspace: user is primary
				actions.push({
					label: localize('newUserCustomization', "New {0} (User)", createTypeLabel),
					compactLabel: localize('newCustomization', "New {0}", createTypeLabel),
					enabled: true,
					target: 'user',
					run: () => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'user' }); },
				});
				addedTargets.add('user');
			}
		}

		// Secondary actions (dropdown) — only add if not already present
		if (hasWorkspace && !addedTargets.has('workspace')) {
			actions.push({
				label: localize('newWorkspaceCustomization', "New {0} (Workspace)", createTypeLabel),
				compactLabel: localize('newCustomization', "New {0}", createTypeLabel),
				enabled: true,
				target: 'workspace',
				run: workspaceFolder => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'local', workspaceFolder }); },
			});
		}

		if (!addedTargets.has('user')) {
			actions.push({
				label: localize('newUserCustomization', "New {0} (User)", createTypeLabel),
				compactLabel: localize('newCustomization', "New {0}", createTypeLabel),
				enabled: true,
				target: 'user',
				run: () => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'user' }); },
			});
		}

		// Root-file shortcuts from the descriptor (e.g. "New AGENTS.md")
		if (hasWorkspace && override?.rootFileShortcuts && !addedTargets.has('workspace-root')) {
			for (const fileName of override.rootFileShortcuts) {
				actions.push({
					label: localize('newCustomizationFile', "New {0}", fileName),
					enabled: true,
					target: 'workspace',
					run: workspaceFolder => { this._onDidRequestCreateManual.fire({ type: promptType, target: 'workspace-root', rootFileName: fileName, workspaceFolder }); },
				});
			}
		}

		return actions;
	}

	/**
	 * Gets the dropdown actions for the add button (consumed by ButtonWithDropdown).
	 * Returns all actions except the primary (first) from getCreateActions.
	 */
	private getDropdownActions(): Action[] {
		this.dropdownActionDisposables.clear();
		const allActions = this.getCreateActions();
		// Skip the first (primary) action
		return allActions.slice(1).map((a, i) =>
			this.dropdownActionDisposables.add(new Action(`create_${i}`, a.label, undefined, a.enabled, () => a.run()))
		);
	}

	/**
	 * Checks if there's an active project root (workspace folder or session repository).
	 */
	private hasActiveWorkspace(): boolean {
		return !!this.workspaceService.getActiveProjectRoot();
	}

	/**
	 * Executes the primary create action based on context.
	 */
	private executePrimaryCreateAction(): void {
		const actions = this.getCreateActions();
		if (actions.length > 0 && actions[0].enabled) {
			actions[0].run();
		}
	}

	/**
	 * Gets the type label for the current section.
	 */
	private getTypeLabel(): string {
		return getPromptTypeLabel(sectionToPromptType(this.currentSection) ?? PromptsType.prompt);
	}

	/**
	 * Announces the current number of items (after search filtering) to
	 * screen readers via an aria status message. Called when the section
	 * is loaded, its items change, and after the search filter changes so
	 * assistive technology users hear the count, including "no results".
	 */
	private announceItemCount(count: number): void {
		const isFiltering = this.searchQuery.trim().length > 0;
		const countAnnouncement = getCountAnnouncement(this.currentSection, count, isFiltering);
		// The notices are not focusable, so name them with the count that is announced when the section loads.
		aria.status(this.sectionNotices.length && !isFiltering
			? localize('countWithSectionNotices', "{0}. {1}", countAnnouncement, this.sectionNotices.map(notice => notice.title).join('. '))
			: countAnnouncement);
	}

	/**
	 * Shows the section's notices, such as files that failed to load, between the search box and the list. Each
	 * notice can be collapsed to its title.
	 */
	private renderSectionNotices(notices: readonly ICustomizationSectionNotice[]): void {
		if (equals(this.sectionNotices, notices, (a, b) => a.severity === b.severity && a.title === b.title && a.message === b.message)) {
			return;
		}
		this.sectionNotices = notices;
		this.sectionNoticeDisposables.clear();
		DOM.clearNode(this.sectionNoticesElement);
		for (const notice of notices) {
			const key = `${notice.severity}:${notice.title}`;
			const element = DOM.append(this.sectionNoticesElement, $<HTMLDetailsElement>(`details.customization-section-notice.${notice.severity}`));
			element.open = !this.collapsedSectionNotices.has(key);
			const summary = DOM.append(element, $('summary.customization-section-notice-summary', {
				'aria-label': notice.severity === 'error'
					? localize('sectionNoticeError', "Error: {0}", notice.title)
					: localize('sectionNoticeWarning', "Warning: {0}", notice.title),
			}));
			DOM.append(summary, $(`.customization-section-notice-chevron${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true' }));
			DOM.append(summary, $(`.customization-section-notice-icon${ThemeIcon.asCSSSelector(notice.severity === 'error' ? Codicon.error : Codicon.warning)}`, { 'aria-hidden': 'true' }));
			DOM.append(summary, $('span.customization-section-notice-title')).textContent = notice.title;
			DOM.append(element, $('.customization-section-notice-message')).textContent = notice.message;
			this.sectionNoticeDisposables.add(DOM.addDisposableListener(element, 'toggle', () => {
				if (element.open) {
					this.collapsedSectionNotices.delete(key);
				} else {
					this.collapsedSectionNotices.add(key);
				}
				this.relayout();
			}));
		}
		this.relayout();
	}

	/** Lays the list out again at its last size, after content above it changed height. */
	private relayout(): void {
		if (this.lastLayoutHeight > 0 && this.lastLayoutWidth > 0) {
			this.layout(this.lastLayoutHeight, this.lastLayoutWidth);
		}
	}

	/**
	 * Refreshes the current section's items.
	 *
	 * Item discovery is owned by `IAICustomizationItemsModel`. This method
	 * pulls the current value from the model and re-renders. Callers do not
	 * need to invoke this in response to data change events — the per-section
	 * autorun bound in `setSection` already does that.
	 */
	refresh(): void {
		if (this._store.isDisposed) {
			return;
		}
		this.applyItemsFromModel();
		this.updateAddButton();
	}

	private applyItemsFromModel(): void {
		const section = toItemsModelSection(this.currentSection);
		this.allItems = section ? this.itemsModel.getItems(section).get() : [];
		this.filterItems();
		this._onDidChangeItemCount.fire(this.allItems.length);
	}

	/**
	 * Filters items based on the current search query and builds grouped display entries.
	 */
	/**
	 * Applies the search query to items, returning matched items with highlight info.
	 */
	private applySearchFilter(items: readonly IAICustomizationListItem[]): IAICustomizationListItem[] {
		if (this.skillBundleFilter !== undefined) {
			items = items.filter(item => item.skillBundle?.id === this.skillBundleFilter);
		}
		if (!this.searchQuery.trim()) {
			return items.map(item => ({ ...item, nameMatches: undefined, secondaryTextMatches: undefined }));
		}

		const query = this.searchQuery.toLowerCase();
		const matched: IAICustomizationListItem[] = [];

		for (const item of items) {
			const displayName = item.displayName ?? formatDisplayName(item.name);
			const secondaryText = getCustomizationSecondaryText(item.description, item.filename, item.promptType);
			const nameMatches = matchesCustomizationSearchQuery(query, displayName);
			const secondaryTextMatches = matchesCustomizationSearchQuery(query, secondaryText);
			const descriptionMatches = item.description && item.description !== secondaryText ? matchesCustomizationSearchQuery(query, item.description) : null;
			const badgeMatches = item.badge ? matchesCustomizationSearchQuery(query, item.badge) : null;
			const contributionSource = this.getContributionSource(item);
			const contributionMatches = contributionSource
				? matchesCustomizationSearchQuery(query, getCustomizationContributionSourceLabel(contributionSource.kind, contributionSource.name))
				: null;

			const bundleMatches = item.skillBundle && (matchesCustomizationSearchQuery(query, item.skillBundle.name)
				|| matchesCustomizationSearchQuery(query, item.skillBundle.description));
			if (nameMatches || secondaryTextMatches || descriptionMatches || badgeMatches || contributionMatches || bundleMatches) {
				matched.push({
					...item,
					nameMatches: nameMatches || undefined,
					secondaryTextMatches: secondaryTextMatches || undefined,
				});
			}
		}

		return matched;
	}

	private getItemsForDisplay(items: readonly IAICustomizationListItem[]): IAICustomizationListItem[] {
		const isMultiRoot = getAICustomizationWorkspaceGroups(this.workspaceContextService).length > 0;
		if (!isMultiRoot) {
			return [...items];
		}

		return items.map(item => {
			if (!isAICustomizationWorkspaceGroupKey(this.getItemGroupKey(item, isMultiRoot))) {
				return item;
			}
			const filename = getMultiRootWorkspaceRelativeFilename(item, this.workspaceContextService, this.labelService);
			return filename === item.filename ? item : { ...item, filename };
		});
	}

	/**
	 * Builds the child rows of a group: items authored directly in the scope
	 * first, then supplied items ordered by their source.
	 */
	private buildGroupChildren(group: ICustomizationItemGroup): IListEntry[] {
		const byName = (a: IAICustomizationListItem, b: IAICustomizationListItem) => a.name.localeCompare(b.name);
		if (group.groupKey === BUILTIN_GROUP_KEY) {
			// VS Code's own items come first, then those tagged with the agent.
			const agentRank = (item: IAICustomizationListItem) => item.origin?.kind === 'harness' ? 1 : 0;
			return [...group.items].sort((a, b) => agentRank(a) - agentRank(b) || byName(a, b)).map(item => ({ type: 'file-item', item }));
		}
		// Items authored in the scope come first, followed by contributed items
		// ordered by their plugin, extension, or organization.
		const direct: IFileItemEntry[] = [];
		const sources = new Map<string, IAICustomizationListItem[]>();
		for (const item of [...group.items].sort(byName)) {
			const origin = item.origin;
			if (origin && (origin.kind === 'plugin' || origin.kind === 'extension' || origin.kind === 'account')) {
				const items = sources.get(origin.id) ?? [];
				items.push(item);
				sources.set(origin.id, items);
			} else {
				direct.push({ type: 'file-item', item });
			}
		}
		const contributed = [...sources.values()]
			.map(items => ({ label: this.getOriginLabel(items[0].origin!).label, items }))
			.sort((a, b) => a.label.localeCompare(b.label))
			.flatMap(source => source.items.map(item => ({ type: 'file-item' as const, item })));
		return [...direct, ...contributed];
	}

	/**
	 * Builds grouped display entries from items assigned to groups.
	 * Empty groups are omitted. Collapsed groups show only their header.
	 */
	private buildGroupedEntries(groups: ICustomizationItemGroup[]): void {
		this.displayEntries = [];
		let isFirstGroup = true;
		for (const group of groups) {
			if (group.items.length === 0) {
				continue;
			}

			const collapsed = this.collapsedGroups.has(this.getCollapsedGroupKey(group.groupKey));

			this.displayEntries.push({
				type: 'group-header',
				id: `group-${group.groupKey}`,
				groupKey: group.groupKey,
				label: group.label,
				icon: group.icon,
				count: group.items.length,
				isFirst: isFirstGroup,
				description: group.description,
				collapsed,
			});
			isFirstGroup = false;

			if (!collapsed) {
				this.displayEntries.push(...this.buildGroupChildren(group));
			}
		}
	}

	/**
	 * Commits the current displayEntries to the list and updates empty state.
	 */
	private commitDisplayEntries(): void {
		this.renderedTreeSection = undefined;
		this.list.setChildren(null, this.displayEntries.map(element => ({ element })));
		this.updateEmptyState();
	}

	private renderCustomizationTree(groups: readonly ICustomizationTreeGroup<IListEntry>[]): void {
		this.listContainer.style.display = '';
		this.displayEntries = [];
		const createFileElements = (fileEntries: readonly IFileItemEntry[]): IObjectTreeElement<IListEntry>[] => {
			const entries: IObjectTreeElement<IListEntry>[] = [];
			const bundles = new Map<string, IObjectTreeElement<IListEntry>[]>();
			for (const element of fileEntries) {
				const bundle = element.type === 'file-item' ? element.item.skillBundle : undefined;
				if (!bundle) {
					entries.push({ element });
					this.displayEntries.push(element);
					continue;
				}
				let bundleChildren = bundles.get(bundle.id);
				if (!bundleChildren) {
					bundleChildren = [];
					bundles.set(bundle.id, bundleChildren);
					const id = `skill-bundle:${bundle.id}`;
					const entry: IFileItemEntry = {
						type: 'skill-bundle',
						item: {
							id,
							uri: element.item.uri,
							name: bundle.name,
							displayName: bundle.name,
							description: bundle.description,
							filename: bundle.description,
							source: element.item.source,
							promptType: PromptsType.skill,
							disabled: false,
							typeIcon: Codicon.server,
							skillBundle: bundle,
						},
					};
					this.displayEntries.push(entry);
					entries.push({
						element: entry,
						collapsible: true,
						collapsed: !this.searchQuery.trim() && !this.expandedSkillBundles.has(id),
						children: bundleChildren,
					});
				}
				bundleChildren.push({ element });
				this.displayEntries.push(element);
			}
			return entries;
		};
		const isFiltering = !!this.searchQuery.trim();
		const children: IObjectTreeElement<IListEntry>[] = groups.map(group => {
			this.displayEntries.push(group.element);
			const fileEntries = group.children.filter((element): element is IFileItemEntry => element.type !== 'group-header');
			const entries = createFileElements(fileEntries);
			return {
				element: group.element,
				collapsible: true,
				collapsed: !isFiltering && group.element.type === 'group-header' && this.collapsedGroups.has(this.getCollapsedGroupKey(group.element.groupKey)),
				children: entries,
			};
		});
		// Update the rows of the same section in place, keeping focus and the
		// scroll position; only a new section starts from an empty tree.
		if (this.renderedTreeSection !== this.currentSection) {
			this.renderedTreeSection = this.currentSection;
			this.list.setChildren(null);
		}
		this.list.setChildren(null, children);
		this.moveFocusOutOfCollapsedGroups();
		this.updateAddButton();
		this.updateEmptyState();
	}

	private getDisplayedItemCount(): number {
		return this.displayEntries.filter(entry => entry.type === 'file-item').length;
	}

	/**
	 * Groups normalized list items for display by scope: User, Workspace (one
	 * group per folder in a multi-root workspace), and Built-in.
	 */
	private groupMatchedItems(matchedItems: IAICustomizationListItem[]): void {
		const workspaceGroups = getAICustomizationWorkspaceGroups(this.workspaceContextService);
		const workspaceDescription = localize('workspaceGroupDescription', "Customizations stored as files in your project folder and shared with your team via version control.");
		const groups: ICustomizationItemGroup[] = [
			...workspaceGroups.map(group => ({ groupKey: group.key, label: localize('workspaceFolderGroup', "Workspace · {0}", group.label), icon: workspaceIcon, description: workspaceDescription, items: [], workspaceFolder: group.uri })),
			{ groupKey: PromptsStorage.local, label: localize('workspaceGroup', "Workspace"), icon: workspaceIcon, description: workspaceDescription, items: [] },
			{ groupKey: PromptsStorage.user, label: localize('userGroup', "User"), icon: userIcon, description: localize('userScopeGroupDescription', "Customizations in your home folder or supplied by plugins, extensions, and organizations. Private to you and available across all projects."), items: [] },
			{ groupKey: BUILTIN_GROUP_KEY, label: localize('builtinGroup', "Built-in"), icon: builtinIcon, description: localize('builtinScopeGroupDescription', "Read-only customizations built into Velocity or the agent."), items: [] },
		];

		for (const item of matchedItems) {
			const key = this.getItemGroupKey(item, workspaceGroups.length > 0);
			groups.find(g => g.groupKey === key)!.items.push(item);
		}

		this.buildGroupedEntries(groups);
		if (this.usesCustomizationTreePresentation()) {
			const isFiltering = !!this.searchQuery.trim();
			const alwaysVisibleGroupKeys = new Set(isFiltering
				? []
				: workspaceGroups.length > 0
					? [...workspaceGroups.map(group => group.key), PromptsStorage.user]
					: getAlwaysVisibleCustomizationGroupKeys(this.currentSection, false));
			const visibleGroups = groups.filter(group => group.items.length > 0 || alwaysVisibleGroupKeys.has(group.groupKey));
			const treeGroups = visibleGroups.map((group, index): ICustomizationTreeGroup<IListEntry> => {
				const element: IGroupHeaderEntry = {
					type: 'group-header',
					id: `group-${group.groupKey}`,
					groupKey: group.groupKey,
					label: group.label,
					icon: group.icon,
					count: group.items.length,
					isFirst: index === 0,
					description: group.description,
					collapsed: false,
				};
				return {
					id: group.groupKey,
					label: group.label,
					description: group.description,
					count: group.items.length,
					element,
					children: this.buildGroupChildren(group),
				};
			});
			this.renderCustomizationTree(treeGroups);
		} else {
			this.commitDisplayEntries();
		}
	}

	private getItemGroupKey(item: IAICustomizationListItem, isMultiRoot: boolean): string {
		switch (getCustomizationListItemScope(item)) {
			case AICustomizationScopes.application: return BUILTIN_GROUP_KEY;
			case AICustomizationScopes.workspace: {
				if (!isMultiRoot) {
					return PromptsStorage.local;
				}
				// Items outside every workspace folder stay in a plain Workspace
				// group instead of being attributed to an arbitrary folder.
				return findAICustomizationWorkspaceGroupContaining(item.uri, this.workspaceContextService)?.key ?? PromptsStorage.local;
			}
			default: return PromptsStorage.user;
		}
	}

	private getAgentLabel(): string {
		const descriptor = this.harnessService.getActiveDescriptor();
		return descriptor.agentLabel ?? descriptor.label;
	}

	private getProductName(): string {
		return this.productService.nameShort || 'VS Code';
	}

	private getContributionSource(item: IAICustomizationListItem): IContributionSourcePresentation | undefined {
		const origin = item.origin;
		if (!origin || origin.kind === 'harness' || origin.kind === 'vscode') {
			return undefined;
		}
		const name = this.getOriginLabel(origin).label;
		switch (origin.kind) {
			case 'plugin': {
				const plugin = item.pluginUri ? this.agentPluginService.plugins.get().find(plugin => isEqual(plugin.uri, item.pluginUri)) : undefined;
				if (!this._onDidRequestShowPlugin.hasListeners()) {
					return { kind: 'plugin', name };
				}
				return {
					kind: 'plugin',
					name,
					open: () => this._onDidRequestShowPlugin.fire({ plugin, name }),
					openLabel: plugin ? localize('openSourcePlugin', "Open plugin details for {0}", name) : localize('showSourcePlugin', "Show {0} in Plugins", name),
				};
			}
			case 'extension':
				return {
					kind: 'extension',
					name,
					open: item.extensionId ? () => this.commandService.executeCommand('extension.open', item.extensionId) : undefined,
					openLabel: localize('openSourceExtension', "Open extension details for {0}", name),
				};
			case 'account':
				return { kind: 'organization', name };
		}
	}

	private getOriginLabel(origin: IAICustomizationListItemOrigin): { readonly label: string; readonly detail: string } {
		switch (origin.kind) {
			case 'plugin': {
				const marketplace = this.agentPluginService.plugins.get().find(plugin => `plugin:${plugin.uri.toString()}` === origin.id)?.fromMarketplace?.marketplace;
				return {
					label: origin.label ?? localize('unknownPlugin', "Plugin"),
					detail: marketplace ? localize('pluginOriginFromMarketplace', "Plugin from {0}", marketplace) : localize('pluginOrigin', "Plugin"),
				};
			}
			case 'extension':
				return { label: origin.label ?? origin.id, detail: localize('extensionOrigin', "Extension") };
			case 'account':
				return { label: origin.label ?? localize('githubAccountOrigin', "GitHub"), detail: localize('organizationOrigin', "GitHub organization") };
			case 'harness':
				return { label: origin.label ?? this.getAgentLabel(), detail: localize('harnessOrigin', "Built into the agent") };
			case 'vscode':
			default:
				return { label: origin.label ?? this.getProductName(), detail: localize('vscodeOrigin', "Built-in") };
		}
	}

	private usesCustomizationTreePresentation(): boolean {
		return usesCustomizationTreePresentation(this.currentSection);
	}

	private renderTreeGroupActions(entry: IGroupHeaderEntry, container: HTMLElement, disposables: DisposableStore): void {
		if (entry.groupKey !== PromptsStorage.local && entry.groupKey !== PromptsStorage.user && !isAICustomizationWorkspaceGroupKey(entry.groupKey)) {
			return;
		}
		const actions = DOM.append(container, $('.plugin-card-section-actions'));
		const workspaceFolder = getAICustomizationWorkspaceGroups(this.workspaceContextService).find(group => group.key === entry.groupKey)?.uri;
		this.renderTargetedCreateActions(actions, entry.groupKey, disposables, workspaceFolder);
	}

	private renderTargetedCreateActions(container: HTMLElement, groupKey: string, disposables: DisposableStore, workspaceFolder?: URI): void {
		const workspaceGroup = groupKey === PromptsStorage.local || isAICustomizationWorkspaceGroupKey(groupKey);
		const target = workspaceGroup ? 'workspace' : 'user';
		const hasWorkspace = this.hasActiveWorkspace();
		const actions = this.getCreateActions().filter(action =>
			action.target === target
			|| action.target === undefined && (target === 'workspace' ? hasWorkspace : !hasWorkspace)
		);
		const primary = actions.find(action => action.target === target) ?? actions[0];
		if (!primary) {
			return;
		}

		const label = this.formatTargetedCreateActionLabel(primary);
		const button = disposables.add(new Button(container, {
			...getButtonStyles({
				buttonSecondaryBackground: undefined,
				buttonSecondaryForeground: undefined,
				buttonSecondaryHoverBackground: undefined,
				buttonSecondaryBorder: undefined,
			}),
			secondary: true,
			supportIcons: true,
			title: primary.tooltip ?? label,
			ariaLabel: primary.tooltip ?? label,
		}));
		button.element.classList.add('customization-create-action', 'plugin-card-ghost-button', 'plugin-card-icon-button');
		button.icon = Codicon.add;
		button.enabled = primary.enabled;
		disposables.add(button.onDidClick(() => primary.run(workspaceFolder)));

		const generateAction = actions.find(action => action.kind === 'generate');
		if (generateAction && generateAction !== primary) {
			const generateButton = disposables.add(new Button(container, {
				...getButtonStyles({
					buttonSecondaryBackground: undefined,
					buttonSecondaryForeground: undefined,
					buttonSecondaryHoverBackground: undefined,
					buttonSecondaryBorder: undefined,
				}),
				secondary: true,
				title: generateAction.tooltip ?? generateAction.label,
				ariaLabel: generateAction.tooltip ?? generateAction.label,
			}));
			generateButton.element.classList.add('customization-generate-action', 'plugin-card-ghost-button');
			generateButton.label = generateAction.label;
			generateButton.enabled = generateAction.enabled;
			disposables.add(generateButton.onDidClick(() => generateAction.run(workspaceFolder)));
		}

		const secondaryActions = actions.filter(action => action !== primary && action !== generateAction);
		if (secondaryActions.length > 0) {
			const moreLabel = localize('moreCreateActions', "More creation actions for {0}", workspaceGroup ? localize('workspace', "Workspace") : localize('user', "User"));
			const more = disposables.add(new Button(container, {
				...getButtonStyles({
					buttonSecondaryBackground: undefined,
					buttonSecondaryForeground: undefined,
					buttonSecondaryHoverBackground: undefined,
					buttonSecondaryBorder: undefined,
				}),
				secondary: true,
				title: moreLabel,
				ariaLabel: moreLabel,
			}));
			more.element.classList.add('plugin-card-icon-button', 'plugin-card-ghost-button', 'customization-create-more-action');
			more.icon = Codicon.ellipsis;
			disposables.add(more.onDidClick(() => this.showCreateActionsMenu(secondaryActions, more.element, workspaceFolder)));
		}
	}

	private formatTargetedCreateActionLabel(action: ICreateAction): string {
		return getTargetedCreateActionLabel(action.label, action.compactLabel);
	}

	private showCreateActionsMenu(createActions: readonly ICreateAction[], anchor: HTMLElement, workspaceFolder?: URI): void {
		const disposables = new DisposableStore();
		const actions = createActions.map((action, index) => disposables.add(new Action(
			`customization.create.${index}`,
			action.label.replace(/^\$\([^)]+\)\s*/, ''),
			undefined,
			action.enabled,
			() => action.run(workspaceFolder),
		)));
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
			onHide: () => disposables.dispose(),
		});
	}

	/**
	 * Filters items based on the current search query and builds grouped display entries.
	 */
	private filterItems(): number {
		const matchedItems = this.applySearchFilter(this.getItemsForDisplay(this.allItems));
		this.groupMatchedItems(matchedItems);

		return this.usesCustomizationTreePresentation() ? this.getDisplayedItemCount() : matchedItems.length;
	}

	private getCollapsedGroupKey(groupKey: string): string {
		return getCollapsedCustomizationGroupKey(this.currentSection, groupKey);
	}

	private updateEmptyState(): void {
		const hasItems = this.displayEntries.length > 0;
		if (!hasItems) {
			this.emptyStateContainer.style.display = 'flex';
			this.listContainer.style.display = 'none';

			if (this.searchQuery.trim()) {
				// Search with no results
				this.emptyStateText.textContent = localize('noMatchingItems', "No items match '{0}'", this.searchQuery);
				this.emptyStateSubtext.textContent = localize('tryDifferentSearch', "Try a different search term");
			} else {
				// No items at all - show empty state with create hint
				const emptyInfo = this.getEmptyStateInfo();
				this.emptyStateText.textContent = emptyInfo.title;
				this.emptyStateSubtext.textContent = emptyInfo.description;
			}
		} else {
			this.emptyStateContainer.style.display = 'none';
			this.listContainer.style.display = '';
		}
	}

	private getEmptyStateInfo(): { title: string; description: string } {
		switch (this.currentSection) {
			case AICustomizationManagementSection.Agents:
				return {
					title: localize('noAgents', "No agents yet"),
					description: localize('createFirstAgent', "Create your first custom agent to get started"),
				};
			case AICustomizationManagementSection.Skills:
				return {
					title: localize('noSkills', "No skills yet"),
					description: localize('createFirstSkill', "Create your first skill to extend agent capabilities"),
				};
			case AICustomizationManagementSection.Instructions:
				return {
					title: localize('noInstructions', "No instructions yet"),
					description: localize('createFirstInstructions', "Add instructions to teach Copilot about your codebase"),
				};
			case AICustomizationManagementSection.Hooks:
				return {
					title: localize('noHooks', "No hooks yet"),
					description: localize('createFirstHook', "Create hooks to execute commands at agent lifecycle events"),
				};
			case AICustomizationManagementSection.Prompts:
			default:
				return {
					title: localize('noPrompts', "No prompts yet"),
					description: localize('createFirstPrompt', "Create reusable prompts for common tasks"),
				};
		}
	}

	/**
	 * Sets the search query programmatically.
	 */
	setSearchQuery(query: string): void {
		this.skillBundleFilter = undefined;
		this.searchInput.value = query;
		this.filterItems();
	}

	/** Filters to one MCP server's bundle and focuses it expanded, even when server names collide. */
	showSkillBundle(bundleId: string): void {
		const bundle = this.allItems.find(item => item.skillBundle?.id === bundleId)?.skillBundle;
		if (!bundle || this.currentSection !== AICustomizationManagementSection.Skills) {
			return;
		}
		this.searchInput.value = bundle.name;
		this.skillBundleFilter = bundleId;
		this.delayedFilter.cancel();
		this.announceItemCount(this.filterItems());
		const entry = this.displayEntries.find(entry => entry.type === 'skill-bundle' && entry.item.skillBundle?.id === bundleId);
		if (entry) {
			const group = this.list.getParentElement(entry);
			if (group?.type === 'group-header') {
				this.collapsedGroups.delete(this.getCollapsedGroupKey(group.groupKey));
			}
			this.list.expandTo(entry);
			this.list.expand(entry);
			this.list.reveal(entry);
			this.list.setFocus([entry]);
			this.list.setSelection([entry]);
			this.list.domFocus();
		}
	}

	/**
	 * Clears the search query.
	 */
	clearSearch(): void {
		this.setSearchQuery('');
	}

	/**
	 * Focuses the search input.
	 */
	focusSearch(): void {
		this.searchInput.focus();
	}

	/**
	 * Focuses the list.
	 */
	focusList(): void {
		this.list.domFocus();
		const firstItem = this.displayEntries.find(entry => entry.type !== 'group-header' && this.isEntryVisible(entry)) ?? this.displayEntries[0];
		if (firstItem) {
			this.list.setFocus([firstItem]);
		}
	}

	/**
	 * Moves focus from an entry hidden inside a collapsed group (for example a
	 * search result once the search is cleared) to its nearest visible ancestor,
	 * so a focused row and active descendant remain.
	 */
	private moveFocusOutOfCollapsedGroups(): void {
		const [focused] = this.list.getFocus();
		if (!focused || !this.list.hasElement(focused) || this.isEntryVisible(focused)) {
			return;
		}
		let ancestor = this.list.getParentElement(focused);
		while (ancestor && !this.isEntryVisible(ancestor)) {
			ancestor = this.list.getParentElement(ancestor);
		}
		this.list.setFocus(ancestor ? [ancestor] : []);
	}

	/**
	 * Whether the entry has a row in the list, that is, it is not inside a
	 * collapsed group or skill bundle.
	 */
	private isEntryVisible(entry: IListEntry): boolean {
		if (!this.list.hasElement(entry)) {
			return false;
		}
		for (let parent = this.list.getParentElement(entry); parent; parent = this.list.getParentElement(parent)) {
			if (this.list.isCollapsed(parent)) {
				return false;
			}
		}
		return true;
	}

	/**
	 * Scrolls the list so the last item is visible.
	 */
	revealLastItem(): void {
		if (this.displayEntries.length > 0) {
			const entry = this.displayEntries[this.displayEntries.length - 1];
			this.list.expandTo(entry);
			this.list.reveal(entry);
		}
	}

	/**
	 * Reveals and selects the first list item whose URI matches one of the provided URIs.
	 */
	revealAndSelectFirstItemByUri(uris: readonly URI[]): boolean {
		const entry = this.displayEntries.find(entry => {
			return entry.type === 'file-item' && uris.some(uri => isEqual(entry.item.uri, uri));
		});
		if (!entry) {
			return false;
		}
		for (let parent = this.list.getParentElement(entry); parent; parent = this.list.getParentElement(parent)) {
			this.list.expand(parent);
		}

		this.list.expandTo(entry);
		this.list.reveal(entry);
		this.list.setFocus([entry]);
		this.list.setSelection([entry]);
		this.list.domFocus();
		return true;
	}

	/**
	 * Layouts the widget.
	 */
	layout(height: number, width: number): void {
		this.lastLayoutHeight = height;
		this.lastLayoutWidth = width;
		if (this.element.parentElement?.style.display === 'none') {
			return;
		}
		this.element.classList.toggle('narrow-layout', width < 500);
		this.element.classList.toggle('wide-layout', width >= 600);
		// Use the CSS-computed height within the padded parent.
		this.element.style.height = '';
		this.searchInput.layout();

		// Measure sibling elements to calculate the remaining space for the list.
		// When offsetHeight returns 0 the container may have just become visible
		// after display:none and the browser hasn't reflowed yet — defer layout
		// once so measurements are accurate. Only retry once to avoid an endless
		// loop when the widget is created while permanently hidden.
		const searchBarHeight = this.searchAndButtonContainer.offsetHeight;
		if (searchBarHeight === 0 && !this._layoutDeferred) {
			this._layoutDeferred = true;
			DOM.getWindow(this.element).requestAnimationFrame(() => {
				try {
					this.layout(height, width);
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

	/**
	 * Gets the total item count (before filtering).
	 */
	get itemCount(): number {
		return this.allItems.length;
	}

	/**
	 * Generates a debug report for the current section.
	 */
	async generateDebugReport(): Promise<string> {
		if (this._store.isDisposed) {
			return '';
		}
		return generateCustomizationDebugReport(
			this.currentSection,
			this.promptsService,
			this.workspaceService,
			{ allItems: this.allItems, displayEntries: this.displayEntries },
			this.itemsModel.getActiveItemSource(),
			this.harnessService,
			this.agentPluginService,
		);
	}
}
