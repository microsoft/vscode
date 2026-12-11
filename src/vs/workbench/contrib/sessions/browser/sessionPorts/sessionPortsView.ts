/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { isActionItem } from '../../../../../base/browser/ui/list/listWidget.js';
import { ITableColumn, ITableContextMenuEvent, ITableVirtualDelegate } from '../../../../../base/browser/ui/table/table.js';
import { ActionRunner } from '../../../../../base/common/actions.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../accessibility/common/accessibilityCommands.js';
import { appendPortsTableContainer, getPortsTableAddressHover, hasPortsTableOpenLinkModifier, IPortsTableCell, PORTS_TABLE_CELL_TEMPLATE_ID, PORTS_TABLE_ROW_HEIGHT, PortsTableCellRenderer } from '../../../remote/browser/portsTable.js';
import { ISessionPortItem, ISessionPortsService } from '../../../../services/sessions/common/sessionPorts.js';
import { SessionPortsCommandId } from '../../common/sessionPorts.js';
import { Menus } from '../menus.js';

const $ = dom.$;

type SessionPortCell = IPortsTableCell<ISessionPortItem>;

class SessionPortsDelegate implements ITableVirtualDelegate<ISessionPortItem> {
	readonly headerRowHeight = PORTS_TABLE_ROW_HEIGHT;

	getHeight(): number {
		return PORTS_TABLE_ROW_HEIGHT;
	}
}

class PortColumn implements ITableColumn<ISessionPortItem, SessionPortCell> {
	readonly label = localize('sessionPorts.portColumn.label', "Port");
	readonly tooltip = localize('sessionPorts.portColumn.tooltip', "The port of a server that runs in the session.");
	readonly weight = 1;
	readonly templateId = PORTS_TABLE_CELL_TEMPLATE_ID;

	project(row: ISessionPortItem): SessionPortCell {
		return { row, label: String(row.port), tooltip: String(row.port), menuId: Menus.SessionPortPortInline };
	}
}

class AddressColumn implements ITableColumn<ISessionPortItem, SessionPortCell> {
	readonly label = localize('sessionPorts.addressColumn.label', "Forwarded Address");
	readonly tooltip = localize('sessionPorts.addressColumn.tooltip', "The address that the forwarded port is available at.");
	readonly weight = 1;
	readonly templateId = PORTS_TABLE_CELL_TEMPLATE_ID;

	project(row: ISessionPortItem): SessionPortCell {
		return { row, label: row.url, tooltip: row.url, markdownTooltip: getPortsTableAddressHover(row.url), link: true, menuId: Menus.SessionPortAddressInline };
	}
}

/** Whether an event comes from a button of a row, which runs its own action instead of opening the port. */
function isFromRowAction(event: UIEvent | undefined): boolean {
	return dom.isHTMLElement(event?.target) && isActionItem(event.target);
}

/**
 * The forwarded ports of the current session, as read when the session opened or last refreshed, in the
 * table of the core Ports view. Its welcome content describes the state while there are none.
 */
export class SessionPortsView extends ViewPane {

	private table: WorkbenchTable<ISessionPortItem> | undefined;
	private ports: readonly ISessionPortItem[] = [];
	private pendingFocus: { readonly portsId: string; readonly port: number } | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ISessionPortsService private readonly portsService: ISessionPortsService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const tableContainer = appendPortsTableContainer(dom.append(container, $('.tree-explorer-viewlet-tree-view')));
		const renderer = this.instantiationService.createInstance(PortsTableCellRenderer<ISessionPortItem>, {
			getContextKeys: row => [['sessionPort', row.port]],
			getActionContext: row => row,
		});
		const table = this.table = this._register(this.instantiationService.createInstance(WorkbenchTable, 'SessionPorts', tableContainer, new SessionPortsDelegate(), [new PortColumn(), new AddressColumn()], [renderer], {
			identityProvider: { getId: (item: ISessionPortItem) => `${item.portsId}:${item.port}` },
			accessibilityProvider: {
				getAriaLabel: (item: ISessionPortItem) => localize('sessionPorts.portAriaLabel', "Port {0}, forwarded to {1}", item.port, item.url),
				getWidgetAriaLabel: () => this.withHelpHint(localize('sessionPorts.tableAriaLabel', "Forwarded Ports")),
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (item: ISessionPortItem) => String(item.port) },
			multipleSelectionSupport: false,
			openOnSingleClick: false,
			overrideStyles: this.getLocationBasedColors().listOverrideStyles,
		}) as WorkbenchTable<ISessionPortItem>);
		const actionRunner = this._register(new ActionRunner());
		renderer.actionRunner = actionRunner;

		// Enter and double-click open the port, like a modifier click on its address.
		this._register(table.onDidOpen(e => {
			if (e.element && !isFromRowAction(e.browserEvent)) {
				this.openInBrowser(e.element);
			}
		}));
		this._register(table.onMouseClick(e => {
			if (e.element && hasPortsTableOpenLinkModifier(e.browserEvent, this.configurationService) && !isFromRowAction(e.browserEvent)) {
				this.openInBrowser(e.element);
			}
		}));
		this._register(table.onContextMenu(e => this.showContextMenu(e, actionRunner)));

		this._register(autorun(reader => {
			const ports = this.portsService.current.read(reader);
			const state = ports?.state.read(reader);
			const busy = ports?.busy.read(reader) ?? false;
			this.setPorts(state?.kind === 'loaded' ? state.ports : []);
			this.revealPendingPort(state?.kind !== 'loading' && !busy);
		}));
		this._register(autorun(reader => {
			if (this.portsService.current.read(reader)?.busy.read(reader)) {
				const progress = this.getProgressIndicator().show(true, 200);
				reader.store.add(toDisposable(() => progress.done()));
			}
		}));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.table?.layout(height, width);
	}

	override shouldShowWelcome(): boolean {
		return this.ports.length === 0;
	}

	override focus(): void {
		super.focus();
		if (this.table && this.ports.length) {
			this.table.domFocus();
			if (!this.table.getFocus().length) {
				this.table.focusFirst();
			}
		}
	}

	/** Focuses the row of a port once it is listed, such as a port that was just forwarded. */
	focusPort(portsId: string, port: number): void {
		this.pendingFocus = { portsId, port };
		this.revealPendingPort(false);
	}

	private openInBrowser(item: ISessionPortItem): void {
		void this.commandService.executeCommand(SessionPortsCommandId.OpenInBrowser, item);
	}

	/** The table says how to open accessibility help, unless turned off. */
	private withHelpHint(label: string): string {
		if (!this.configurationService.getValue(AccessibilityVerbositySettingId.SessionPorts)) {
			return label;
		}
		const keybinding = this.keybindingService.lookupKeybinding(AccessibilityCommandId.OpenAccessibilityHelp)?.getAriaLabel();
		return keybinding
			? localize('sessionPorts.tableAriaLabelWithHelp', "{0}, use {1} for accessibility help", label, keybinding)
			: localize('sessionPorts.tableAriaLabelWithHelpCommand', "{0}, run the command Open Accessibility Help for accessibility help", label);
	}

	private setPorts(ports: readonly ISessionPortItem[]): void {
		const table = this.table;
		if (!table || ports === this.ports) {
			return;
		}
		const tableHadFocus = dom.isAncestorOfActiveElement(table.getHTMLElement());
		const viewHadFocus = !!this.element && dom.isAncestorOfActiveElement(this.element);
		const focusedIndex = table.getFocus()[0];
		const welcomeChanged = (this.ports.length === 0) !== (ports.length === 0);
		this.ports = ports;
		table.splice(0, table.length, ports);
		if (welcomeChanged) {
			this._onDidChangeViewWelcomeState.fire();
		}
		// A removed port takes the focus with it; keep the keyboard where it was.
		if (tableHadFocus && ports.length && focusedIndex !== undefined && !table.getFocus().length) {
			table.setFocus([Math.min(focusedIndex, ports.length - 1)]);
		}
		// The welcome content and the table replace each other.
		if (viewHadFocus && !dom.isAncestorOfActiveElement(this.element)) {
			this.focus();
		}
	}

	private revealPendingPort(settled: boolean): void {
		const table = this.table;
		const pending = this.pendingFocus;
		if (!pending || !table) {
			return;
		}
		const index = this.ports.findIndex(item => item.portsId === pending.portsId && item.port === pending.port);
		if (index >= 0) {
			this.pendingFocus = undefined;
			table.setFocus([index]);
			table.reveal(index);
			// Don't take the keyboard from where it moved while the ports were read.
			if (dom.isAncestorOfActiveElement(this.element)) {
				table.domFocus();
			}
		} else if (settled) {
			this.pendingFocus = undefined;
		}
	}

	private showContextMenu(e: ITableContextMenuEvent<ISessionPortItem>, actionRunner: ActionRunner): void {
		const table = this.table;
		const item = e.element;
		if (!item || !table) {
			return;
		}
		e.browserEvent.preventDefault();
		e.browserEvent.stopPropagation();
		table.setFocus([table.indexOf(item)]);
		this.contextMenuService.showContextMenu({
			menuId: Menus.SessionPortContext,
			menuActionOptions: { shouldForwardArgs: true },
			contextKeyService: table.contextKeyService.createOverlay([['sessionPort', item.port]]),
			getAnchor: () => e.anchor,
			getActionsContext: () => item,
			actionRunner,
			onHide: () => table.domFocus(),
		});
	}
}
