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
import { IListVirtualDelegate, NotSelectableGroupId } from '../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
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
import { mcpServerIcon } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationIcons.js';
import { renderCustomizationMarketplaceIcon } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationPresentation.js';
import { CustomizationToggle } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationToggle.js';
import { CUSTOMIZATION_GROUP_HEADER_HEIGHT, CUSTOMIZATION_GROUP_HEADER_HEIGHT_WITH_SEPARATOR, CustomizationGroupHeaderRenderer, getCustomizationGroupAriaLabel, ICustomizationGroupHeaderEntry } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationGroupHeaderRenderer.js';
import { asTreeRenderer, customizationTreeStyles } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationTree.js';
import { CustomizationsPanelAttention, CustomizationsPanelMenuAction, getCustomizationsPanelMenu, getCustomizationsPanelRows, ICustomizationsPanelInput, ICustomizationsPanelRow } from '../common/customizationsPanelModel.js';
import { ICustomizationsPanelDataSource } from './customizationsPanelDataSource.js';

const $ = DOM.$;

const ROW_HEIGHT = 42;
const NOTE_HEIGHT = 26;

const ROW_TEMPLATE_ID = 'customizationsPanelRow';
const NOTE_TEMPLATE_ID = 'customizationsPanelNote';
const HEADER_TEMPLATE_ID = 'customizationsPanelHeader';

interface ICustomizationsPanelTreeElementBase {
	readonly id: string;
}

/** An element's position in the list, for screen readers. */
interface IPositionInSet {
	readonly posInSet: number;
	readonly setSize: number;
}

interface IRowElement extends ICustomizationsPanelTreeElementBase {
	readonly type: 'row';
	readonly row: ICustomizationsPanelRow;
}

interface INoteElement extends ICustomizationsPanelTreeElementBase {
	readonly type: 'note';
	readonly text: string;
}

/** A group header heads the servers that need attention, which are listed after the others. */
type CustomizationsPanelTreeElement = IRowElement | INoteElement | ICustomizationGroupHeaderEntry;

function getAttentionIcon(attention: CustomizationsPanelAttention): ThemeIcon {
	return attention === 'failed' ? Codicon.error : Codicon.warning;
}

/** Identifies changed content without redrawing unchanged rows or their artwork. */
function getRenderIdentity(element: CustomizationsPanelTreeElement): string {
	switch (element.type) {
		case 'note': return JSON.stringify([element.id, element.text]);
		case 'group-header': return JSON.stringify([element.id, element.label, element.count, element.description, element.isFirst]);
		case 'row': {
			const { icon, ...row } = element.row;
			const iconIdentity = URI.isUri(icon) ? icon.toString() : icon && [icon.light.toString(), icon.dark.toString()];
			return JSON.stringify([element.id, iconIdentity, row]);
		}
	}
}

function getAriaLabel(element: CustomizationsPanelTreeElement): string {
	if (element.type === 'note') {
		return element.text;
	}
	if (element.type === 'group-header') {
		return getCustomizationGroupAriaLabel(element.label, element.count, element.description);
	}
	const { row } = element;
	const parts: (string | undefined)[] = [row.name, row.description];
	if (row.attention && row.status) {
		parts.push(row.status);
	} else if (!row.status) {
		// Rows don't show On or Off, as their switches do.
		parts.push(row.enabled ? localize('customizationsPanel.on', "On") : localize('customizationsPanel.off', "Off"));
	}
	return parts.filter(part => !!part).join(', ');
}

function getKeyboardNavigationLabel(element: CustomizationsPanelTreeElement): string {
	switch (element.type) {
		case 'note': return element.text;
		case 'group-header': return '';
		case 'row': return element.row.name;
	}
}

class CustomizationsPanelDelegate implements IListVirtualDelegate<CustomizationsPanelTreeElement> {
	getHeight(element: CustomizationsPanelTreeElement): number {
		switch (element.type) {
			case 'row': return ROW_HEIGHT;
			case 'note': return NOTE_HEIGHT;
			case 'group-header': return element.isFirst ? CUSTOMIZATION_GROUP_HEADER_HEIGHT : CUSTOMIZATION_GROUP_HEADER_HEIGHT_WITH_SEPARATOR;
		}
	}

	getTemplateId(element: CustomizationsPanelTreeElement): string {
		switch (element.type) {
			case 'row': return ROW_TEMPLATE_ID;
			case 'note': return NOTE_TEMPLATE_ID;
			case 'group-header': return HEADER_TEMPLATE_ID;
		}
	}
}

interface INoteTemplateData {
	readonly text: HTMLElement;
	readonly elementDisposables: DisposableStore;
}

class NoteRenderer implements ITreeRenderer<CustomizationsPanelTreeElement, void, INoteTemplateData> {
	readonly templateId = NOTE_TEMPLATE_ID;

	constructor(private readonly hoverService: IHoverService) { }

	renderTemplate(container: HTMLElement): INoteTemplateData {
		container.classList.add('customizations-panel-note');
		return { text: DOM.append(container, $('span')), elementDisposables: new DisposableStore() };
	}

	renderElement(node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: INoteTemplateData): void {
		templateData.elementDisposables.clear();
		const text = node.element.type === 'note' ? node.element.text : '';
		templateData.text.textContent = text;
		templateData.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(templateData.text, { content: text }));
	}

	disposeElement(_node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: INoteTemplateData): void {
		templateData.elementDisposables.clear();
	}

	disposeTemplate(templateData: INoteTemplateData): void {
		templateData.elementDisposables.dispose();
	}
}

interface IRowTemplateData {
	readonly container: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly description: HTMLElement;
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

		// The tree owns keyboard navigation and activation.
		const preventFocus = (element: HTMLElement) => {
			element.tabIndex = -1;
			templateDisposables.add(DOM.addDisposableGenericMouseDownListener(element, event => DOM.EventHelper.stop(event, true)));
		};
		const iconButtonStyles = getButtonStyles({ buttonSecondaryBackground: undefined, buttonSecondaryForeground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryBorder: undefined });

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

		return { container, icon, label, description, moreActions, status, attentionAction, toggle, iconKey: undefined, iconDisposables: new DisposableStore(), templateDisposables, elementDisposables: new DisposableStore() };
	}

	renderElement(node: ITreeNode<CustomizationsPanelTreeElement, void>, _index: number, templateData: IRowTemplateData): void {
		templateData.elementDisposables.clear();
		const element = node.element;
		if (element.type !== 'row') {
			return;
		}
		const { row } = element;
		templateData.container.classList.toggle('off', !row.enabled);

		// Redrawing an image would show its fallback until the image loads again.
		const themeType = this.themeService.getColorTheme().type;
		const fallbackIcon = mcpServerIcon;
		const iconKey = `${fallbackIcon.id}|${getCustomizationMarketplaceIconUri(row.icon, themeType)?.toString() ?? ''}`;
		if (templateData.iconKey !== iconKey) {
			templateData.iconKey = iconKey;
			templateData.iconDisposables.clear();
			renderCustomizationMarketplaceIcon(templateData.icon, fallbackIcon, row.icon, themeType, templateData.iconDisposables, true);
		}
		templateData.label.textContent = row.name;
		templateData.description.textContent = row.description;
		templateData.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(templateData.label, { content: row.name }));
		templateData.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(templateData.description, { content: row.description }));
		this.renderStatus(templateData.status, row.attention, row.status, templateData.elementDisposables);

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

		templateData.toggle.checked = row.enabled;
		templateData.toggle.disabled = !row.toggleable;
		templateData.toggle.setAriaLabel(localize('customizationsPanel.serverToggle', "{0}: {1}", row.name, row.toggleTitle), row.toggleTitle);
		if (row.toggleable) {
			templateData.elementDisposables.add(templateData.toggle.onChange(checked => {
				// Keep the switch in sync with the row until the host confirms the change.
				templateData.toggle.checked = row.enabled;
				this.delegate.toggle(row, checked);
			}));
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

/** A flat list of MCP servers with session-scoped switches, followed by the servers that need attention. */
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
				? localize('customizationsPanel.ariaLabelWithHelp', "MCP Servers. Use {0} for accessibility help.", keybinding)
				: localize('customizationsPanel.ariaLabel', "MCP Servers");
		});

		this.element = DOM.append(container, $('.customizations-panel'));
		const treeContainer = DOM.append(this.element, $('.customizations-panel-tree'));

		const rowRenderer = new RowRenderer({
			showMenu: (element, anchor) => this.showMenu(element, anchor),
			toggle: (row, enabled) => this.dataSource.setEnabled(row, enabled),
			runAttentionAction: row => this.runAttentionAction(row),
		}, hoverService, themeService);

		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<CustomizationsPanelTreeElement>,
			'CustomizationsPanel',
			treeContainer,
			new CustomizationsPanelDelegate(),
			[
				rowRenderer,
				new NoteRenderer(hoverService),
				{ ...asTreeRenderer(new CustomizationGroupHeaderRenderer<ICustomizationGroupHeaderEntry>(HEADER_TEMPLATE_ID, hoverService)), rowClassName: 'customizations-panel-heading-row' },
			],
			{
				indent: 0,
				renderIndentGuides: RenderIndentGuides.None,
				twistieAdditionalCssClass: () => 'force-no-twistie',
				overrideStyles: customizationTreeStyles,
				multipleSelectionSupport: false,
				horizontalScrolling: false,
				enableStickyScroll: false,
				identityProvider: {
					getId: element => element.id,
					getGroupId: element => element.type === 'group-header' ? NotSelectableGroupId : 0,
				},
				accessibilityProvider: {
					getWidgetAriaLabel: () => widgetAriaLabel,
					getAriaLabel,
					getSetSize: element => this.positions.get(element.id)?.setSize ?? 1,
					getPosInSet: element => this.positions.get(element.id)?.posInSet ?? 1,
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel },
				openOnSingleClick: true,
			},
		));
		// The Needs attention heading is a label: arrow keys skip it, and clicking or typing its name leaves focus where it was.
		this.tree.setFocusNavigationFilter(node => node.element?.type !== 'group-header');
		let lastFocusedId: string | undefined;
		this._register(this.tree.onDidChangeFocus(({ elements: [element] }) => {
			if (element?.type !== 'group-header') {
				lastFocusedId = element?.id;
				return;
			}
			const previous = this.tree.getNode().children.find(node => node.element?.id === lastFocusedId)?.element;
			this.tree.setFocus(previous ? [previous] : []);
		}));
		this._register(this.tree.onDidOpen(event => {
			if (event.element?.type === 'row') {
				this.dataSource.showDetails(event.element.row);
			}
		}));
		this._register(this.tree.onContextMenu(event => {
			if (event.element?.type === 'row') {
				event.browserEvent.preventDefault();
				this.showMenu(event.element, event.anchor);
			}
		}));
		// Handle Space before the tree's default key handling.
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
		// Servers that need attention are listed after the others, under their own header.
		const otherRows = rows.filter(row => !row.attention);
		const attentionRows = rows.filter(row => !!row.attention);
		const positions = new Map<string, IPositionInSet>();
		const elements: IObjectTreeElement<CustomizationsPanelTreeElement>[] = [];
		if (!rows.length) {
			elements.push({ element: { type: 'note', id: 'note', text: localize('customizationsPanel.empty', "No MCP servers available") } });
		}
		elements.push(...otherRows.map((row, index) => this.toTreeElement(row, index, otherRows.length, positions)));
		if (attentionRows.length) {
			elements.push({
				element: {
					type: 'group-header',
					id: 'attentionHeader',
					label: localize('customizationsPanel.needsAttention', "Needs attention"),
					icon: Codicon.warning,
					count: attentionRows.length,
					isFirst: !elements.length,
					description: localize('customizationsPanel.needsAttentionDescription', "MCP servers that are on, but need you to sign in or couldn't start."),
					collapsed: false,
				},
			});
			elements.push(...attentionRows.map((row, index) => this.toTreeElement(row, index, attentionRows.length, positions)));
		}

		const previousPositions = this.positions;
		this.positions = positions;
		const created = new Set(elements.map(({ element }) => element));
		const focusedId = this.tree.getFocus()[0]?.id;
		const selectedId = this.tree.getSelection()[0]?.id;
		this.tree.setChildren(null, elements, { diffIdentityProvider: { getId: getRenderIdentity }, diffDepth: 1 });
		// A row that moves between groups is replaced, which can drop its focus and selection without an event.
		const find = (id: string | undefined) => id === undefined ? undefined : elements.find(({ element }) => element.id === id)?.element;
		const focused = find(focusedId);
		if (focused && !this.tree.getFocus().length) {
			this.tree.setFocus([focused]);
		}
		const selected = find(selectedId);
		if (selected && !this.tree.getSelection().length) {
			this.tree.setSelection([selected]);
		}
		// A kept row shows the position it had until it's redrawn, into the same DOM row.
		this.rerenderWhere(element => !created.has(element) && !equals(previousPositions.get(element.id), positions.get(element.id)));
	}

	private rerenderWhere(predicate: (element: CustomizationsPanelTreeElement) => boolean): void {
		for (const { element } of this.tree.getNode().children) {
			if (element && predicate(element)) {
				this.tree.rerender(element);
			}
		}
	}

	private toTreeElement(row: ICustomizationsPanelRow, index: number, setSize: number, positions: Map<string, IPositionInSet>): IObjectTreeElement<CustomizationsPanelTreeElement> {
		positions.set(row.id, { posInSet: index + 1, setSize });
		return {
			element: { type: 'row', id: row.id, row },
		};
	}

	private toggleRow(element: IRowElement): void {
		const { row } = element;
		if (row.toggleable) {
			this.dataSource.setEnabled(row, !row.enabled);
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
		const groups = getCustomizationsPanelMenu(element.row);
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
			case 'setEnabled': return this.dataSource.setEnabled(row, action.enabled);
			case 'manage': return this.dataSource.manage(row);
		}
	}
}
