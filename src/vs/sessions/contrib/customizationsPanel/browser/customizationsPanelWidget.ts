/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../workbench/contrib/chat/browser/aiCustomization/media/aiCustomizationManagement.css';
import './media/customizationsPanel.css';
import * as DOM from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { IMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { HoverStyle, IHoverLifecycleOptions } from '../../../../base/browser/ui/hover/hover.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer, ObjectTreeElementCollapseState } from '../../../../base/browser/ui/tree/tree.js';
import { Separator, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { autorun, derived } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { getCustomizationMarketplaceIconUri } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { defaultButtonStyles, getButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { mcpServerIcon, pluginIcon, toolsIcon } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationIcons.js';
import { renderCustomizationMarketplaceIcon } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationPresentation.js';
import { CustomizationToggle } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationToggle.js';
import { customizationTreeStyles } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationTree.js';
import { CustomizationsPanelAttention, CustomizationsPanelMenuAction, getCustomizationsPanelMenu, getCustomizationsPanelRows, ICustomizationsPanelInput, ICustomizationsPanelRow } from '../common/customizationsPanelModel.js';
import { ICustomizationsPanelDataSource } from './customizationsPanelDataSource.js';

const $ = DOM.$;

const ROW_HEIGHT = 42;
const CHILD_ROW_HEIGHT = 26;
const NOTE_HEIGHT = 26;

const ROW_TEMPLATE_ID = 'customizationsPanelRow';
const NOTE_TEMPLATE_ID = 'customizationsPanelNote';

interface ICustomizationsPanelTreeElementBase {
	readonly id: string;
}

/** An element's position in its set, for screen readers: the top-level items, or the items a plugin brings. */
interface IPositionInSet {
	readonly posInSet: number;
	readonly setSize: number;
}

interface IRowElement extends ICustomizationsPanelTreeElementBase {
	readonly type: 'row';
	readonly row: ICustomizationsPanelRow;
	/** Whether the row is one of the items a plugin brings, shown under the plugin. */
	readonly child: boolean;
}

interface INoteElement extends ICustomizationsPanelTreeElementBase {
	readonly type: 'note';
	readonly text: string;
}

type CustomizationsPanelTreeElement = IRowElement | INoteElement;

function getFallbackIcon(row: ICustomizationsPanelRow): ThemeIcon {
	switch (row.kind) {
		case 'plugin': return pluginIcon;
		case 'mcpServer': return mcpServerIcon;
		default: return toolsIcon;
	}
}

function getAttentionIcon(attention: CustomizationsPanelAttention): ThemeIcon {
	return attention === 'failed' ? Codicon.error : Codicon.warning;
}

/**
 * Identifies what an element shows, so that a new input redraws only the rows that changed. The tree keeps a node
 * whose identity is unchanged, with its element. A plugin's items are diffed as its children, so its identity has
 * only their count. Positions are left out, so that the rows after an added or removed row keep their DOM row.
 */
function getRenderIdentity(element: CustomizationsPanelTreeElement): string {
	switch (element.type) {
		case 'note': return JSON.stringify([element.id, element.text]);
		case 'row': {
			const { children, icon, ...row } = element.row;
			const iconIdentity = URI.isUri(icon) ? icon.toString() : icon && [icon.light.toString(), icon.dark.toString()];
			return JSON.stringify([element.id, element.child, children.length, iconIdentity, row]);
		}
	}
}

function getAriaLabel(element: CustomizationsPanelTreeElement): string {
	if (element.type === 'note') {
		return element.text;
	}
	const { row } = element;
	const parts: (string | undefined)[] = [row.name, row.description];
	if (row.attention && row.status) {
		parts.push(row.status);
	} else if (row.toggleable && row.checked === true) {
		parts.push(localize('customizationsPanel.on', "On"));
	}
	parts.push(row.childStatus);
	return parts.filter(part => !!part).join(', ');
}

class CustomizationsPanelDelegate implements IListVirtualDelegate<CustomizationsPanelTreeElement> {
	getHeight(element: CustomizationsPanelTreeElement): number {
		switch (element.type) {
			case 'row': return element.child ? CHILD_ROW_HEIGHT : ROW_HEIGHT;
			case 'note': return NOTE_HEIGHT;
		}
	}

	getTemplateId(element: CustomizationsPanelTreeElement): string {
		switch (element.type) {
			case 'row': return ROW_TEMPLATE_ID;
			case 'note': return NOTE_TEMPLATE_ID;
		}
	}
}

interface INoteTemplateData {
	readonly text: HTMLElement;
}

class NoteRenderer implements ITreeRenderer<CustomizationsPanelTreeElement, void, INoteTemplateData> {
	readonly templateId = NOTE_TEMPLATE_ID;

	renderTemplate(container: HTMLElement): INoteTemplateData {
		container.classList.add('customizations-panel-note');
		return { text: DOM.append(container, $('span')) };
	}

	renderElement(node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: INoteTemplateData): void {
		templateData.text.textContent = node.element.type === 'note' ? node.element.text : '';
	}

	disposeTemplate(): void { }
}

interface IRowTemplateData {
	readonly container: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly description: HTMLElement;
	readonly expand: Button;
	readonly moreActions: Button;
	readonly status: HTMLElement;
	readonly attentionAction: Button;
	readonly toggle: CustomizationToggle;
	/** What the icon shows, which is kept while a redrawn row shows the same icon. */
	iconKey: string | undefined;
	readonly iconDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
	readonly elementDisposables: DisposableStore;
}

interface IRowRendererDelegate {
	isCollapsed(element: IRowElement): boolean;
	toggleCollapsed(element: IRowElement): void;
	showMenu(element: IRowElement, anchor: HTMLElement | IMouseEvent): void;
	toggle(row: ICustomizationsPanelRow, enabled: boolean): void;
	runAttentionAction(row: ICustomizationsPanelRow): void;
}

class RowRenderer implements ITreeRenderer<CustomizationsPanelTreeElement, void, IRowTemplateData> {
	readonly templateId = ROW_TEMPLATE_ID;

	// The buttons of neighboring rows show their hovers without delay once one is shown.
	private readonly buttonHoverOptions: IHoverLifecycleOptions = { groupId: generateUuid() };

	constructor(
		private readonly delegate: IRowRendererDelegate,
		private readonly hoverService: IHoverService,
		private readonly themeService: IThemeService,
	) { }

	renderTemplate(container: HTMLElement): IRowTemplateData {
		container.classList.add('customizations-panel-row');
		const templateDisposables = new DisposableStore();

		const icon = DOM.append(container, $('.customizations-panel-row-icon', { 'aria-hidden': 'true' }));
		const text = DOM.append(container, $('.customizations-panel-row-text'));
		const label = DOM.append(text, $('span.customizations-panel-row-label'));
		const description = DOM.append(text, $('span.customizations-panel-row-description'));
		const end = DOM.append(container, $('.customizations-panel-row-end'));

		// Rows act with the keyboard (Enter, Space, Left, Right and Shift+F10), so their buttons and switch stay out of the tab
		// order and must not take the tree's focus.
		const preventFocus = (element: HTMLElement) => {
			element.tabIndex = -1;
			templateDisposables.add(DOM.addDisposableGenericMouseDownListener(element, event => DOM.EventHelper.stop(event, true)));
		};
		const iconButtonStyles = getButtonStyles({ buttonSecondaryBackground: undefined, buttonSecondaryForeground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryBorder: undefined });

		const expand = templateDisposables.add(new Button(end, { ...iconButtonStyles, secondary: true }));
		expand.element.classList.add('customizations-panel-row-action', 'customizations-panel-hover-action');
		preventFocus(expand.element);

		const moreActions = templateDisposables.add(new Button(end, { ...iconButtonStyles, secondary: true }));
		moreActions.icon = Codicon.ellipsis;
		moreActions.element.classList.add('customizations-panel-row-action', 'customizations-panel-hover-action');
		preventFocus(moreActions.element);

		const status = DOM.append(end, $('span.customizations-panel-row-status', { 'aria-hidden': 'true' }));

		const attentionAction = templateDisposables.add(new Button(end, { ...defaultButtonStyles, secondary: true, small: true }));
		attentionAction.element.classList.add('customizations-panel-row-attention-action');
		preventFocus(attentionAction.element);

		const toggle = templateDisposables.add(new CustomizationToggle({ ariaLabel: '' }));
		toggle.setTabIndex(-1);
		end.appendChild(toggle.domNode);
		templateDisposables.add(DOM.addDisposableGenericMouseDownListener(toggle.domNode, event => DOM.EventHelper.stop(event, true)));

		return { container, icon, label, description, expand, moreActions, status, attentionAction, toggle, iconKey: undefined, iconDisposables: new DisposableStore(), templateDisposables, elementDisposables: new DisposableStore() };
	}

	renderElement(node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: IRowTemplateData): void {
		templateData.elementDisposables.clear();
		const element = node.element;
		if (element.type !== 'row') {
			return;
		}
		const { row, child } = element;

		templateData.container.classList.toggle('child', child);
		templateData.container.classList.toggle('off', !row.on);

		// Redrawing an image would show its fallback until the image loads again.
		const themeType = this.themeService.getColorTheme().type;
		const fallbackIcon = getFallbackIcon(row);
		const iconKey = `${fallbackIcon.id}|${getCustomizationMarketplaceIconUri(row.icon, themeType)?.toString() ?? ''}`;
		if (templateData.iconKey !== iconKey) {
			templateData.iconKey = iconKey;
			templateData.iconDisposables.clear();
			renderCustomizationMarketplaceIcon(templateData.icon, fallbackIcon, row.icon, themeType, templateData.iconDisposables, true);
		}
		templateData.label.textContent = row.name;
		templateData.description.textContent = row.description;
		templateData.description.style.display = child ? 'none' : '';

		const expandable = !child && row.children.length > 0;
		const collapsed = expandable && this.delegate.isCollapsed(element);
		// A collapsed plugin shows what its servers need, which they show themselves once it's expanded.
		if (row.attention) {
			this.renderStatus(templateData.status, row.attention, row.status, templateData.elementDisposables);
		} else {
			this.renderStatus(templateData.status, collapsed ? row.childAttention : undefined, row.childStatus, templateData.elementDisposables);
		}

		templateData.expand.element.style.display = expandable ? '' : 'none';
		if (expandable) {
			templateData.expand.icon = collapsed ? Codicon.chevronDown : Codicon.chevronUp;
			const expandLabel = collapsed
				? localize('customizationsPanel.showWhatItBrings', "Show What {0} Brings", row.name)
				: localize('customizationsPanel.hideWhatItBrings', "Hide What {0} Brings", row.name);
			templateData.expand.setAriaLabel(expandLabel);
			templateData.elementDisposables.add(this.hoverService.setupDelayedHover(templateData.expand.element, { content: expandLabel, style: HoverStyle.Pointer }, this.buttonHoverOptions));
			templateData.elementDisposables.add(templateData.expand.onDidClick(() => this.delegate.toggleCollapsed(element)));
		}

		templateData.moreActions.setAriaLabel(localize('customizationsPanel.moreActionsFor', "More Actions for {0}", row.name));
		templateData.elementDisposables.add(this.hoverService.setupDelayedHover(templateData.moreActions.element, { content: localize('customizationsPanel.moreActions', "More Actions..."), style: HoverStyle.Pointer }, this.buttonHoverOptions));
		templateData.elementDisposables.add(templateData.moreActions.onDidClick(() => this.delegate.showMenu(element, templateData.moreActions.element)));

		const attentionLabel = row.attention === 'signIn'
			? localize('customizationsPanel.signIn', "Sign In")
			: row.attention === 'failed' ? localize('customizationsPanel.showOutput', "Show Output") : undefined;
		templateData.attentionAction.element.style.display = attentionLabel ? '' : 'none';
		if (attentionLabel) {
			templateData.attentionAction.label = attentionLabel;
			templateData.elementDisposables.add(templateData.attentionAction.onDidClick(() => this.delegate.runAttentionAction(row)));
		}

		templateData.toggle.domNode.style.display = row.toggleable ? '' : 'none';
		if (row.toggleable) {
			templateData.toggle.checked = row.checked;
			templateData.toggle.setAriaLabel(row.name, row.toggleTitle);
			templateData.elementDisposables.add(templateData.toggle.onChange(checked => this.delegate.toggle(row, checked)));
		}
	}

	private renderStatus(container: HTMLElement, attention: CustomizationsPanelAttention | undefined, status: string | undefined, disposables: DisposableStore): void {
		container.className = 'customizations-panel-row-status';
		container.style.display = attention && status ? '' : 'none';
		if (!attention || !status) {
			return;
		}
		container.classList.add(...ThemeIcon.asClassNameArray(getAttentionIcon(attention)), attention === 'failed' ? 'error' : 'warning');
		// The row's accessible name includes the status, so its icon is hidden from screen readers and only shows a hover.
		disposables.add(this.hoverService.setupDelayedHover(container, { content: status }));
	}

	disposeElement(_node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: IRowTemplateData): void {
		templateData.elementDisposables.clear();
	}

	disposeTemplate(templateData: IRowTemplateData): void {
		templateData.elementDisposables.dispose();
		templateData.iconDisposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

/**
 * The Agents window's Customizations panel: one list of the plugins, MCP servers and tool-contributing
 * extensions that the active session's agent can use, each with a switch. An MCP server that needs
 * sign-in or failed to start shows it in its row, with an action. Switches save for the user or the
 * workspace, never for one session.
 */
export class CustomizationsPanelWidget extends Disposable {

	readonly element: HTMLElement;
	protected readonly tree: WorkbenchObjectTree<CustomizationsPanelTreeElement>;
	/** The position of each element by id. It's kept here, as a kept node holds on to the element it was created with. */
	private positions = new Map<string, IPositionInSet>();

	constructor(
		container: HTMLElement,
		private readonly dataSource: ICustomizationsPanelDataSource,
		@IInstantiationService instantiationService: IInstantiationService,
		@IHoverService hoverService: IHoverService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IThemeService themeService: IThemeService,
		@IConfigurationService configurationService: IConfigurationService,
		@IKeybindingService keybindingService: IKeybindingService,
	) {
		super();

		const helpVerbosity = observableConfigValue(AccessibilityVerbositySettingId.CustomizationsPanel, true, configurationService);
		const widgetAriaLabel = derived(this, reader => {
			const keybinding = helpVerbosity.read(reader) ? keybindingService.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel() : undefined;
			return keybinding
				? localize('customizationsPanel.ariaLabelWithHelp', "Customizations. Use {0} for accessibility help.", keybinding)
				: localize('customizationsPanel.ariaLabel', "Customizations");
		});

		this.element = DOM.append(container, $('.customizations-panel'));
		const treeContainer = DOM.append(this.element, $('.customizations-panel-tree'));

		const rowRenderer = new RowRenderer({
			isCollapsed: element => this.tree.isCollapsed(element),
			toggleCollapsed: element => this.tree.toggleCollapsed(element),
			showMenu: (element, anchor) => this.showMenu(element, anchor),
			toggle: (row, enabled) => this.dataSource.setEnabled(row, row.scope, enabled),
			runAttentionAction: row => this.runAttentionAction(row),
		}, hoverService, themeService);

		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<CustomizationsPanelTreeElement>,
			'CustomizationsPanel',
			treeContainer,
			new CustomizationsPanelDelegate(),
			[rowRenderer, new NoteRenderer()],
			{
				indent: 0,
				renderIndentGuides: RenderIndentGuides.None,
				twistieAdditionalCssClass: () => 'force-no-twistie',
				overrideStyles: customizationTreeStyles,
				multipleSelectionSupport: false,
				horizontalScrolling: false,
				enableStickyScroll: false,
				identityProvider: { getId: element => element.id },
				accessibilityProvider: {
					getWidgetAriaLabel: () => widgetAriaLabel,
					getAriaLabel,
					getSetSize: element => this.positions.get(element.id)?.setSize ?? 1,
					getPosInSet: element => this.positions.get(element.id)?.posInSet ?? 1,
				},
				keyboardNavigationLabelProvider: {
					getKeyboardNavigationLabel: element => element.type === 'note' ? element.text : element.row.name,
				},
				openOnSingleClick: true,
				expandOnlyOnTwistieClick: true,
			},
		));
		this._register(this.tree.onDidOpen(event => {
			if (event.element?.type === 'row') {
				this.dataSource.showDetails(event.element.row);
			}
		}));
		// Plugin rows render their own chevrons, which follow the collapse state.
		this._register(this.tree.onDidChangeCollapseState(event => {
			if (event.node.element) {
				this.tree.rerender(event.node.element);
			}
		}));
		this._register(this.tree.onContextMenu(event => {
			if (event.element?.type === 'row') {
				event.browserEvent.preventDefault();
				this.showMenu(event.element, event.anchor);
			}
		}));
		// Handle Space before the tree can use it to expand a plugin.
		this._register(DOM.addDisposableListener(treeContainer, DOM.EventType.KEY_DOWN, (browserEvent: KeyboardEvent) => {
			if (DOM.isHTMLElement(browserEvent.target) && browserEvent.target.closest('.monaco-button, .monaco-switch')) {
				return;
			}
			const event = new StandardKeyboardEvent(browserEvent);
			const element = this.tree.getFocus()[0];
			if (element?.type === 'row' && event.equals(KeyCode.Space)) {
				event.preventDefault();
				event.stopPropagation();
				this.toggleRow(element);
			}
		}, true));

		this._register(themeService.onDidColorThemeChange(() => this.rerenderWhere(() => true)));
		this._register(autorun(reader => this.render(dataSource.input.read(reader))));
	}

	layout(height: number, width: number): void {
		this.tree.layout(height, width);
	}

	focus(): void {
		this.tree.domFocus();
		if (!this.tree.getFocus().length) {
			this.tree.focusFirst();
		}
	}

	private render(input: ICustomizationsPanelInput): void {
		const rows = getCustomizationsPanelRows(input);
		const positions = new Map<string, IPositionInSet>();
		const elements: IObjectTreeElement<CustomizationsPanelTreeElement>[] = rows.length
			? rows.map((row, index) => this.toTreeElement(row, index, rows.length, positions))
			: [{ element: { type: 'note', id: 'note', text: localize('customizationsPanel.empty', "No plugins, MCP servers or tools installed") } }];

		const previousPositions = this.positions;
		this.positions = positions;
		const created = new Set<CustomizationsPanelTreeElement>();
		const collect = (treeElements: Iterable<IObjectTreeElement<CustomizationsPanelTreeElement>>) => {
			for (const treeElement of treeElements) {
				created.add(treeElement.element);
				collect(treeElement.children ?? []);
			}
		};
		collect(elements);
		this.tree.setChildren(null, elements, { diffIdentityProvider: { getId: getRenderIdentity }, diffDepth: 1 });
		// A kept row shows the position it had until it's redrawn, into the same DOM row.
		this.rerenderWhere(element => !created.has(element) && !equals(previousPositions.get(element.id), positions.get(element.id)));
	}

	private rerenderWhere(predicate: (element: CustomizationsPanelTreeElement) => boolean): void {
		const visit = (nodes: readonly ITreeNode<CustomizationsPanelTreeElement | null, void>[]) => {
			for (const node of nodes) {
				if (node.element && predicate(node.element)) {
					this.tree.rerender(node.element);
				}
				visit(node.children);
			}
		};
		visit(this.tree.getNode().children);
	}

	private toTreeElement(row: ICustomizationsPanelRow, index: number, setSize: number, positions: Map<string, IPositionInSet>): IObjectTreeElement<CustomizationsPanelTreeElement> {
		positions.set(row.id, { posInSet: index + 1, setSize });
		return {
			element: { type: 'row', id: row.id, row, child: false },
			collapsible: row.children.length > 0,
			collapsed: ObjectTreeElementCollapseState.PreserveOrCollapsed,
			children: row.children.map((child, childIndex) => {
				// A plugin's server can also be configured on its own, so its id is kept apart.
				const childId = `${row.id}/${child.id}`;
				positions.set(childId, { posInSet: childIndex + 1, setSize: row.children.length });
				return { element: { type: 'row', id: childId, row: child, child: true } };
			}),
		};
	}

	private toggleRow(element: IRowElement): void {
		const { row } = element;
		if (row.toggleable) {
			// Like the switch, which turns a partly enabled extension fully on.
			this.dataSource.setEnabled(row, row.scope, row.checked !== true);
		}
	}

	private runAttentionAction(row: ICustomizationsPanelRow): void {
		if (row.attention === 'signIn') {
			this.dataSource.signIn(row);
		} else if (row.attention === 'failed') {
			this.dataSource.showOutput(row);
		}
	}

	private showMenu(element: IRowElement, anchor: HTMLElement | IMouseEvent): void {
		const groups = getCustomizationsPanelMenu(element.row, this.dataSource.input.get().workspaceLabel);
		const actions = Separator.join(...groups.map(group => group.map(item => toAction({
			id: `customizationsPanel.${item.action.kind}`,
			label: item.label,
			enabled: item.enabled,
			run: () => this.runMenuAction(element.row, item.action),
		}))));
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	private runMenuAction(row: ICustomizationsPanelRow, action: CustomizationsPanelMenuAction): Promise<void> {
		switch (action.kind) {
			case 'showDetails': return this.dataSource.showDetails(row);
			case 'signIn': return this.dataSource.signIn(row);
			case 'showOutput': return this.dataSource.showOutput(row);
			case 'setEnabled': return this.dataSource.setEnabled(row, action.scope, action.enabled);
			case 'useUserSetting': return this.dataSource.useUserSetting(row);
			case 'manage': return this.dataSource.manage(row);
		}
	}
}
