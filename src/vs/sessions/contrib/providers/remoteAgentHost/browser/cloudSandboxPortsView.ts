/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/cloudSandboxPortsView.css';
import * as dom from '../../../../../base/browser/dom.js';
import { Gesture } from '../../../../../base/browser/touch.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { IListContextMenuEvent, IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IViewPaneLocationColors, IViewPaneOptions, ViewPane } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../../../workbench/common/views.js';
import { AccessibilityVerbositySettingId } from '../../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../../../workbench/contrib/accessibility/common/accessibilityCommands.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { agentsPanelBackground } from '../../../../../workbench/contrib/sessions/common/theme.js';
import { ICloudSandboxPortItem, ICloudSandboxPortsService } from './cloudSandboxPorts.js';

const $ = dom.$;

export const CLOUD_SANDBOX_PORTS_CONTAINER_ID = 'workbench.sessions.panel.cloudSandboxPortsContainer';
export const CLOUD_SANDBOX_PORTS_VIEW_ID = 'workbench.sessions.panel.cloudSandboxPorts';

/** The commands of the Ports panel. Row commands take the {@link ICloudSandboxPortItem} of their row. */
export const enum CloudSandboxPortsCommandId {
	Forward = 'sessions.cloudSandboxPorts.forward',
	Refresh = 'sessions.cloudSandboxPorts.refresh',
	OpenInBrowser = 'sessions.cloudSandboxPorts.openInBrowser',
	CopyAddress = 'sessions.cloudSandboxPorts.copyAddress',
	StopForwarding = 'sessions.cloudSandboxPorts.stopForwarding',
}

interface IPortTemplate {
	readonly label: IconLabel;
	readonly toolbar: MenuWorkbenchToolBar;
	readonly disposables: DisposableStore;
}

class PortDelegate implements IListVirtualDelegate<ICloudSandboxPortItem> {
	getHeight(): number {
		return 22;
	}

	getTemplateId(): string {
		return PortRenderer.TEMPLATE_ID;
	}
}

class PortRenderer implements IListRenderer<ICloudSandboxPortItem, IPortTemplate> {
	static readonly TEMPLATE_ID = 'cloudSandboxPort';
	readonly templateId = PortRenderer.TEMPLATE_ID;

	constructor(@IInstantiationService private readonly instantiationService: IInstantiationService) { }

	renderTemplate(container: HTMLElement): IPortTemplate {
		const disposables = new DisposableStore();
		const row = dom.append(container, $('.cloud-sandbox-port'));
		const label = disposables.add(new IconLabel(row));
		const toolbarContainer = dom.append(row, $('.cloud-sandbox-port-actions'));
		// The row opens its port on double-click; its buttons only run their own action.
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(dom.addDisposableListener(toolbarContainer, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(toolbarContainer));
		const toolbar = disposables.add(this.instantiationService.createInstance(MenuWorkbenchToolBar, toolbarContainer, Menus.CloudSandboxPortItem, {
			menuOptions: { shouldForwardArgs: true },
			telemetrySource: 'cloudSandboxPorts.row',
			toolbarOptions: { primaryGroup: () => true },
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
		}));
		return { label, toolbar, disposables };
	}

	renderElement(item: ICloudSandboxPortItem, _index: number, template: IPortTemplate): void {
		template.label.setLabel(String(item.port), item.url, { title: item.url });
		template.toolbar.context = item;
	}

	disposeTemplate(template: IPortTemplate): void {
		template.disposables.dispose();
	}
}

/**
 * The forwarded ports of the cloud sandbox that runs the main window's session. The ports are kept current
 * while the view is visible; its welcome content describes the state while there are none.
 */
export class CloudSandboxPortsView extends ViewPane {

	private list: WorkbenchList<ICloudSandboxPortItem> | undefined;
	private ports: readonly ICloudSandboxPortItem[] = [];
	private pendingFocus: { readonly environmentId: string; readonly port: number } | undefined;
	private readonly watching = this._register(new MutableDisposable());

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
		@ICloudSandboxPortsService private readonly portsService: ICloudSandboxPortsService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		container.classList.add('cloud-sandbox-ports-view');

		const list = this.list = this._register(this.instantiationService.createInstance(WorkbenchList<ICloudSandboxPortItem>, 'CloudSandboxPorts', dom.append(container, $('.cloud-sandbox-ports-list')), new PortDelegate(), [this.instantiationService.createInstance(PortRenderer)], {
			identityProvider: { getId: item => `${item.environmentId}:${item.port}` },
			accessibilityProvider: {
				getAriaLabel: item => localize('cloudSandboxPorts.portAriaLabel', "Port {0}, forwarded to {1}", item.port, item.url),
				getWidgetAriaLabel: () => this.withHelpHint(localize('cloudSandboxPorts.listAriaLabel', "Forwarded Ports")),
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => String(item.port) },
			multipleSelectionSupport: false,
			openOnSingleClick: false,
			overrideStyles: this.getLocationBasedColors().listOverrideStyles,
		}));
		this._register(list.onDidOpen(e => {
			if (e.element) {
				void this.commandService.executeCommand(CloudSandboxPortsCommandId.OpenInBrowser, e.element);
			}
		}));
		this._register(list.onContextMenu(e => this.showContextMenu(e)));

		this._register(autorun(reader => {
			const state = this.portsService.state.read(reader);
			const busy = this.portsService.busy.read(reader);
			this.setPorts(state.kind === 'loaded' ? state.ports : []);
			this.revealPendingPort(state.kind !== 'loading' && !busy);
		}));
		this._register(autorun(reader => {
			if (this.portsService.busy.read(reader)) {
				const progress = this.getProgressIndicator().show(true, 200);
				reader.store.add(toDisposable(() => progress.done()));
			}
		}));

		// The ports are only read while someone can see them.
		this._register(this.onDidChangeBodyVisibility(visible => this.updateWatching(visible)));
		this.updateWatching(this.isBodyVisible());
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.list?.layout(height, width);
	}

	protected override getLocationBasedColors(): IViewPaneLocationColors {
		const colors = super.getLocationBasedColors();
		return {
			...colors,
			background: agentsPanelBackground,
			listOverrideStyles: {
				...colors.listOverrideStyles,
				listBackground: agentsPanelBackground,
			},
		};
	}

	override shouldShowWelcome(): boolean {
		return this.ports.length === 0;
	}

	override focus(): void {
		super.focus();
		if (this.list && this.ports.length) {
			this.list.domFocus();
			if (!this.list.getFocus().length) {
				this.list.focusFirst();
			}
		}
	}

	/** Focuses the row of a port once it is listed, such as a port that was just forwarded. */
	focusPort(environmentId: string, port: number): void {
		this.pendingFocus = { environmentId, port };
		this.revealPendingPort(false);
	}

	/** The list says how to open accessibility help, unless turned off. */
	private withHelpHint(label: string): string {
		if (!this.configurationService.getValue(AccessibilityVerbositySettingId.CloudSandboxPorts)) {
			return label;
		}
		const keybinding = this.keybindingService.lookupKeybinding(AccessibilityCommandId.OpenAccessibilityHelp)?.getAriaLabel();
		return keybinding
			? localize('cloudSandboxPorts.listAriaLabelWithHelp', "{0}, use {1} for accessibility help", label, keybinding)
			: localize('cloudSandboxPorts.listAriaLabelWithHelpCommand', "{0}, run the command Open Accessibility Help for accessibility help", label);
	}

	private updateWatching(visible: boolean): void {
		if (visible !== !!this.watching.value) {
			this.watching.value = visible ? this.portsService.watch() : undefined;
		}
	}

	private setPorts(ports: readonly ICloudSandboxPortItem[]): void {
		const list = this.list;
		if (!list || ports === this.ports) {
			return;
		}
		const listHadFocus = dom.isAncestorOfActiveElement(list.getHTMLElement());
		const viewHadFocus = !!this.element && dom.isAncestorOfActiveElement(this.element);
		const focusedIndex = list.getFocus()[0];
		const welcomeChanged = (this.ports.length === 0) !== (ports.length === 0);
		this.ports = ports;
		list.splice(0, list.length, ports);
		if (welcomeChanged) {
			this._onDidChangeViewWelcomeState.fire();
		}
		// A removed port takes the focus with it; keep the keyboard where it was.
		if (listHadFocus && ports.length && focusedIndex !== undefined && !list.getFocus().length) {
			list.setFocus([Math.min(focusedIndex, ports.length - 1)]);
		}
		// The welcome content and the list replace each other.
		if (viewHadFocus && !dom.isAncestorOfActiveElement(this.element)) {
			this.focus();
		}
	}

	private revealPendingPort(settled: boolean): void {
		const list = this.list;
		const pending = this.pendingFocus;
		if (!pending || !list) {
			return;
		}
		const index = this.ports.findIndex(item => item.environmentId === pending.environmentId && item.port === pending.port);
		if (index >= 0) {
			this.pendingFocus = undefined;
			list.setFocus([index]);
			list.reveal(index);
			// Don't take the keyboard from where it moved while the ports were read.
			if (dom.isAncestorOfActiveElement(this.element)) {
				list.domFocus();
			}
		} else if (settled) {
			this.pendingFocus = undefined;
		}
	}

	private showContextMenu(e: IListContextMenuEvent<ICloudSandboxPortItem>): void {
		const list = this.list;
		if (!e.element || !list) {
			return;
		}
		e.browserEvent.preventDefault();
		e.browserEvent.stopPropagation();
		this.contextMenuService.showContextMenu({
			menuId: Menus.CloudSandboxPortItem,
			menuActionOptions: { arg: e.element, shouldForwardArgs: true },
			contextKeyService: list.contextKeyService,
			getAnchor: () => e.anchor,
			onHide: () => list.domFocus(),
		});
	}
}
