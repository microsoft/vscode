/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './sessionPortsView.css';
import * as dom from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { isActionItem } from '../../../../../base/browser/ui/list/listWidget.js';
import { ITableColumn, ITableContextMenuEvent, ITableVirtualDelegate } from '../../../../../base/browser/ui/table/table.js';
import { ActionRunner } from '../../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../accessibility/common/accessibilityCommands.js';
import { appendPortsTableContainer, getPortsTableAddressHover, hasPortsTableOpenLinkModifier, IPortsTableCell, PORTS_TABLE_CELL_TEMPLATE_ID, PORTS_TABLE_ROW_HEIGHT, PortsTableCellRenderer } from '../../../remote/browser/portsTable.js';
import { ISessionPortItem, ISessionPortsService, SessionPortsCommandId, SessionPortsDesktopViewContext } from '../../common/sessionPorts.js';
import { Menus } from '../menus.js';
import { SessionDesktopViewer, SessionDesktopViewerState } from './sessionPortsDesktop.js';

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
	private tableContainer: HTMLElement | undefined;
	private ports: readonly ISessionPortItem[] = [];
	private pendingFocus: { readonly portsId: string; readonly port: number } | undefined;
	private readonly desktopViewStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly desktopViewActive: IContextKey<boolean>;
	private desktopContainer: HTMLElement | undefined;
	private desktopBackButton: Button | undefined;
	private desktopItem: ISessionPortItem | undefined;
	private desktopSessionResource: URI | undefined;
	private desktopStatusElement: HTMLElement | undefined;
	private desktopStatus = '';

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
		this.desktopViewActive = SessionPortsDesktopViewContext.bindTo(contextKeyService);
		this._register(toDisposable(() => this.desktopViewActive.reset()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const tableContainer = this.tableContainer = appendPortsTableContainer(dom.append(container, $('.tree-explorer-viewlet-tree-view')));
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
			const sessionResource = this.portsService.currentSessionResource.read(reader);
			const ports = this.portsService.current.read(reader);
			const state = ports?.state.read(reader);
			const busy = ports?.busy.read(reader) ?? false;
			const listedPorts = state?.kind === 'loaded' ? state.ports : [];
			if (this.desktopItem && (!sessionResource || !isEqual(sessionResource, this.desktopSessionResource) || !listedPorts.some(item => item.port === this.desktopItem?.port && item.url === this.desktopItem.url))) {
				this.closeDesktop();
			}
			this.setPorts(listedPorts);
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
		if (this.desktopBackButton) {
			this.desktopBackButton.focus();
			return;
		}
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

	showDesktop(item: ISessionPortItem): void {
		const sessionResource = this.portsService.currentSessionResource.get();
		const ports = this.portsService.current.get();
		const state = ports?.state.get();
		if (!sessionResource || item.port !== 6080 || ports?.id !== item.portsId || state?.kind !== 'loaded' || !state.ports.some(port => port.port === item.port && port.url === item.url) || !this.tableContainer?.parentElement) {
			return;
		}

		this.closeDesktop(false);
		const store = new DisposableStore();
		this.desktopViewStore.value = store;
		this.desktopSessionResource = sessionResource;
		this.desktopItem = item;
		this.tableContainer.hidden = true;

		const desktopContainer = this.desktopContainer = dom.append(this.tableContainer.parentElement, $('.session-ports-desktop-view'));
		store.add(toDisposable(() => desktopContainer.remove()));
		const toolbar = dom.append(desktopContainer, $('.session-ports-desktop-toolbar'));
		const backButton = this.desktopBackButton = store.add(new Button(toolbar, { ...defaultButtonStyles, secondary: true, small: true }));
		backButton.label = localize('sessionPorts.desktop.back', "Back to Ports");
		store.add(backButton.onDidClick(() => this.closeDesktop()));

		const statusElement = this.desktopStatusElement = dom.append(toolbar, $('span.session-ports-desktop-status'));
		statusElement.setAttribute('role', 'status');
		statusElement.setAttribute('aria-live', 'polite');
		const screen = dom.append(desktopContainer, $('.session-ports-desktop-screen'));
		screen.setAttribute('role', 'img');
		screen.setAttribute('aria-label', localize('sessionPorts.desktop.screen', "Read-only desktop from the current session, forwarded port 6080."));

		this.desktopViewActive.set(true);
		this.updateDesktopStatus({ kind: 'connecting' });
		const viewer = store.add(new SessionDesktopViewer(screen, item, state => this.updateDesktopStatus(state)));
		void viewer.connect().catch(() => {
			if (this.desktopViewStore.value === store) {
				this.updateDesktopStatus({ kind: 'error', reason: 'connectionFailed' });
			}
		});
		backButton.focus();
	}

	getDesktopAccessibleContent(): string | undefined {
		if (!this.desktopItem) {
			return undefined;
		}
		return localize('sessionPorts.desktop.accessibleView', "Read-only desktop viewer for port {0}.\n{1}\nThe live desktop is visual content and is not available as text.", this.desktopItem.port, this.desktopStatus);
	}

	private updateDesktopStatus(state: SessionDesktopViewerState): void {
		switch (state.kind) {
			case 'connecting':
				this.desktopStatus = localize('sessionPorts.desktop.connecting', "Connecting to the read-only desktop...");
				break;
			case 'connected':
				this.desktopStatus = localize('sessionPorts.desktop.connected', "Connected to the read-only desktop.");
				break;
			case 'disconnected':
				this.desktopStatus = localize('sessionPorts.desktop.disconnected', "Disconnected from the desktop.");
				break;
			case 'error':
				switch (state.reason) {
					case 'credentialsRequired':
						this.desktopStatus = localize('sessionPorts.desktop.credentialsRequired', "The desktop requested additional credentials, which this preview does not support.");
						break;
					case 'serverVerification':
						this.desktopStatus = localize('sessionPorts.desktop.serverVerification', "The desktop requested server verification, which this preview does not support.");
						break;
					case 'securityFailure':
					case 'connectionFailed':
						this.desktopStatus = localize('sessionPorts.desktop.connectionFailed', "Couldn't connect to the desktop. Confirm that forwarded port 6080 is a read-only VNC WebSocket endpoint.");
						break;
				}
				break;
		}
		if (this.desktopStatusElement) {
			this.desktopStatusElement.textContent = this.desktopStatus;
		}
	}

	private closeDesktop(restoreFocus = true): void {
		const desktopContainer = this.desktopContainer;
		if (!desktopContainer) {
			return;
		}
		const hadFocus = dom.isAncestorOfActiveElement(desktopContainer);
		this.desktopViewStore.clear();
		this.desktopContainer = undefined;
		this.desktopBackButton = undefined;
		this.desktopItem = undefined;
		this.desktopSessionResource = undefined;
		this.desktopStatusElement = undefined;
		this.desktopStatus = '';
		this.desktopViewActive.set(false);
		if (this.tableContainer) {
			this.tableContainer.hidden = false;
		}
		if (restoreFocus && hadFocus) {
			this.focus();
		}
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
