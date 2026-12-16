/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/tunnelView.css';
import * as nls from '../../../../nls.js';
import * as dom from '../../../../base/browser/dom.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IconLabel } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { ITableRenderer } from '../../../../base/browser/ui/table/table.js';
import { ActionRunner, IAction } from '../../../../base/common/actions.js';
import { IMarkdownString, MarkdownString } from '../../../../base/common/htmlContent.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { createActionViewItem, getFlatActionBarActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

/** The height of a row, and of the header row, of a Ports table. */
export const PORTS_TABLE_ROW_HEIGHT = 22;

/** The template ID of {@link PortsTableCellRenderer}, for the columns it renders. */
export const PORTS_TABLE_CELL_TEMPLATE_ID = 'actionbar';

/** A cell of a Ports table, as a column projects it from its row. */
export interface IPortsTableCell<T> {
	readonly row: T;
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly tooltip: string;
	readonly markdownTooltip?: (configurationService: IConfigurationService) => IMarkdownString;
	/** The menu whose actions show in the cell while its row is hovered, focused or selected. */
	readonly menuId?: MenuId;
	/** Styles the label as a link, such as a forwarded address that opens with a modifier click. */
	readonly link?: boolean;
}

/** How {@link PortsTableCellRenderer} creates the actions of a row. */
export interface IPortsTableCellRendererOptions<T> {
	/** The context keys that the `when` clauses of a cell's menu see for its row. */
	getContextKeys(row: T): [string, unknown][];
	/** The argument that a cell's actions run with. */
	getActionContext(row: T): unknown;
	/** Narrows the actions of a cell's menu before they show. */
	filterActions?(actions: IAction[]): IAction[];
}

export interface IPortsTableCellTemplateData {
	readonly elementDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
	readonly container: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: IconLabel;
	readonly actionBar: ActionBar;
}

/**
 * Renders the cells of a Ports table: an optional icon and a label, followed by the actions of the cell's menu.
 * The core Ports view and other port lists share it, so their ports look and behave the same.
 */
export class PortsTableCellRenderer<T, TCell extends IPortsTableCell<T> = IPortsTableCell<T>> implements ITableRenderer<TCell, IPortsTableCellTemplateData> {
	readonly templateId = PORTS_TABLE_CELL_TEMPLATE_ID;
	private _actionRunner: ActionRunner | undefined;
	private readonly _hoverDelegate: IHoverDelegate;

	constructor(
		private readonly _options: IPortsTableCellRendererOptions<T>,
		@IInstantiationService protected readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IMenuService private readonly _menuService: IMenuService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		this._hoverDelegate = getDefaultHoverDelegate('mouse');
	}

	set actionRunner(actionRunner: ActionRunner) {
		this._actionRunner = actionRunner;
	}

	renderTemplate(container: HTMLElement): IPortsTableCellTemplateData {
		const cell = dom.append(container, dom.$('.ports-view-actionbar-cell'));
		const icon = dom.append(cell, dom.$('.ports-view-actionbar-cell-icon'));
		const templateDisposables = new DisposableStore();
		const elementDisposables = new DisposableStore();
		templateDisposables.add(elementDisposables);
		const label = templateDisposables.add(new IconLabel(cell,
			{
				supportHighlights: true,
				hoverDelegate: this._hoverDelegate
			}));
		const actionsContainer = dom.append(cell, dom.$('.actions'));
		const actionBar = templateDisposables.add(new ActionBar(actionsContainer, {
			actionViewItemProvider: (action, options) => createActionViewItem(this.instantiationService, action, options),
			hoverDelegate: this._hoverDelegate
		}));
		return { label, icon, actionBar, container: cell, templateDisposables, elementDisposables };
	}

	renderElement(element: TCell, _index: number, templateData: IPortsTableCellTemplateData): void {
		this.clearTemplate(templateData);
		this.renderLabelAndActions(element, templateData);
	}

	protected clearTemplate(templateData: IPortsTableCellTemplateData): void {
		templateData.actionBar.clear();
		templateData.icon.className = 'ports-view-actionbar-cell-icon';
		templateData.icon.style.display = 'none';
		templateData.label.setLabel('');
		templateData.label.element.style.display = 'none';
		templateData.container.style.height = `${PORTS_TABLE_ROW_HEIGHT}px`;
		templateData.container.style.paddingLeft = '0px';
		templateData.elementDisposables.clear();
	}

	protected renderLabelAndActions(element: TCell, templateData: IPortsTableCellTemplateData): void {
		templateData.label.element.style.display = 'flex';
		templateData.label.setLabel(element.label, undefined,
			{
				title: element.markdownTooltip ?
					{ markdown: element.markdownTooltip(this._configurationService), markdownNotSupportedFallback: element.tooltip }
					: element.tooltip,
				extraClasses: element.link ? ['ports-view-actionbar-cell-localaddress'] : undefined
			});
		templateData.actionBar.context = this._options.getActionContext(element.row);
		templateData.container.style.paddingLeft = '10px';
		if (element.menuId) {
			const contextKeyService = this._contextKeyService.createOverlay(this._options.getContextKeys(element.row));
			const menu = templateData.elementDisposables.add(this._menuService.createMenu(element.menuId, contextKeyService));
			let actions = getFlatActionBarActions(menu.getActions({ shouldForwardArgs: true }));
			if (this._options.filterActions) {
				actions = this._options.filterActions(actions);
			}
			templateData.actionBar.push(actions, { icon: true, label: false });
			if (this._actionRunner) {
				templateData.actionBar.actionRunner = this._actionRunner;
			}
		}
		if (element.icon) {
			templateData.icon.className = `ports-view-actionbar-cell-icon ${ThemeIcon.asClassName(element.icon)}`;
			templateData.icon.title = element.tooltip;
			templateData.icon.style.display = 'inline';
		}
	}

	disposeElement(_element: TCell, _index: number, templateData: IPortsTableCellTemplateData): void {
		templateData.elementDisposables.clear();
	}

	disposeTemplate(templateData: IPortsTableCellTemplateData): void {
		templateData.templateDisposables.dispose();
	}
}

/** Appends the element that hosts a Ports table, which the Ports table styles apply to. */
export function appendPortsTableContainer(parent: HTMLElement): HTMLElement {
	const container = dom.append(parent, dom.$('.customview-tree'));
	container.classList.add('ports-view');
	container.classList.add('file-icon-themable-tree', 'show-file-icons');
	return container;
}

/** Whether a click opens a forwarded address: with the modifier that doesn't add a cursor in the editor. */
export function hasPortsTableOpenLinkModifier(e: MouseEvent, configurationService: IConfigurationService): boolean {
	const editorConf = configurationService.getValue<{ multiCursorModifier: 'ctrlCmd' | 'alt' }>('editor');

	let modifierKey = false;
	if (editorConf.multiCursorModifier === 'ctrlCmd') {
		modifierKey = e.altKey;
	} else {
		if (isMacintosh) {
			modifierKey = e.metaKey;
		} else {
			modifierKey = e.ctrlKey;
		}
	}
	return modifierKey;
}

/** The hover of a forwarded address, which says how to open it with {@link hasPortsTableOpenLinkModifier}. */
export function getPortsTableAddressHover(address: string): (configurationService: IConfigurationService) => IMarkdownString {
	return function (configurationService: IConfigurationService) {
		const editorConf = configurationService.getValue<{ multiCursorModifier: 'ctrlCmd' | 'alt' }>('editor');

		let clickLabel = '';
		if (editorConf.multiCursorModifier === 'ctrlCmd') {
			if (isMacintosh) {
				clickLabel = nls.localize('portsLink.followLinkAlt.mac', "option + click");
			} else {
				clickLabel = nls.localize('portsLink.followLinkAlt', "alt + click");
			}
		} else {
			if (isMacintosh) {
				clickLabel = nls.localize('portsLink.followLinkCmd', "cmd + click");
			} else {
				clickLabel = nls.localize('portsLink.followLinkCtrl', "ctrl + click");
			}
		}

		const markdown = new MarkdownString('', true);
		const uri = address.startsWith('http') ? address : `http://${address}`;
		return markdown.appendLink(uri, 'Follow link').appendMarkdown(` (${clickLabel})`);
	};
}
