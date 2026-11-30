/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { matchesSomeScheme, Schemas } from '../../../../../base/common/network.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry, IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CloudSandboxPortForwardingEnabledSettingId } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../../../workbench/browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ActivePanelContext, FocusedViewContext, IsAuxiliaryWindowContext, PanelVisibleContext } from '../../../../../workbench/common/contextkeys.js';
import { IViewContainersRegistry, IViewsRegistry, ViewContainerLocation, Extensions as ViewContainerExtensions, WindowEnablement } from '../../../../../workbench/common/views.js';
import { AccessibilityVerbositySettingId } from '../../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { Menus, SessionActivityBarGroup } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsCategories } from '../../../../../workbench/contrib/sessions/common/categories.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { CustomViewVisibleContext } from '../../../../common/agentsWindowContextKeys.js';
import { CloudSandboxPortsService, CloudSandboxPortsState, CloudSandboxPortsStateContext, CloudSandboxPortsViewState, ICloudSandboxPortItem, ICloudSandboxPortsService, parseCloudSandboxPort, SessionHasCloudSandboxEnvironmentContext } from './cloudSandboxPorts.js';
import { CLOUD_SANDBOX_PORTS_CONTAINER_ID, CLOUD_SANDBOX_PORTS_VIEW_ID, CloudSandboxPortsCommandId, CloudSandboxPortsView } from './cloudSandboxPortsView.js';

registerSingleton(ICloudSandboxPortsService, CloudSandboxPortsService, InstantiationType.Delayed);

function toViewState(state: CloudSandboxPortsState): string {
	switch (state.kind) {
		case 'none': return '';
		case 'loading': return CloudSandboxPortsViewState.Loading;
		case 'loaded': return state.ports.length ? CloudSandboxPortsViewState.Loaded : CloudSandboxPortsViewState.Empty;
		case 'unavailable': return CloudSandboxPortsViewState.Unavailable;
		case 'error': return CloudSandboxPortsViewState.Error;
	}
}

/**
 * Tells the Ports panel whether the main window's session has a cloud sandbox, and the state of its ports.
 * This also creates the ports service at startup, so it reads the ports when a session opens even if the panel is never shown.
 */
class CloudSandboxPortsContextKeysContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.cloudSandboxPortsContextKeys';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICloudSandboxPortsService portsService: ICloudSandboxPortsService,
	) {
		super();
		const hasEnvironment = SessionHasCloudSandboxEnvironmentContext.bindTo(contextKeyService);
		const portsState = CloudSandboxPortsStateContext.bindTo(contextKeyService);
		const enabled = observableConfigValue(CloudSandboxPortForwardingEnabledSettingId, false, configurationService);
		this._register(autorun(reader => {
			if (!enabled.read(reader)) {
				hasEnvironment.reset();
				portsState.reset();
				return;
			}
			hasEnvironment.set(!!portsService.environmentId.read(reader));
			portsState.set(toViewState(portsService.state.read(reader)));
		}));
	}
}

registerWorkbenchContribution2(CloudSandboxPortsContextKeysContribution.ID, CloudSandboxPortsContextKeysContribution, WorkbenchPhase.AfterRestored);

const portsAvailable = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	ContextKeyExpr.has(`config.${CloudSandboxPortForwardingEnabledSettingId}`),
	SessionHasCloudSandboxEnvironmentContext,
);

const portsViewIcon = registerIcon('sessions-cloud-sandbox-ports-view-icon', Codicon.plug, localize('cloudSandboxPortsViewIcon', "View icon of the Ports panel of a cloud sandbox in the Agents window."));

const portsViewContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer({
	id: CLOUD_SANDBOX_PORTS_CONTAINER_ID,
	title: localize2('cloudSandboxPorts.containerTitle', "Ports"),
	icon: portsViewIcon,
	order: 4,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [CLOUD_SANDBOX_PORTS_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: CLOUD_SANDBOX_PORTS_CONTAINER_ID,
	hideIfEmpty: true,
	windowEnablement: WindowEnablement.Sessions,
}, ViewContainerLocation.Panel, { doNotRegisterOpenCommand: true });

const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

viewsRegistry.registerViews([{
	id: CLOUD_SANDBOX_PORTS_VIEW_ID,
	name: localize2('cloudSandboxPorts.viewName', "Ports"),
	containerIcon: portsViewIcon,
	ctorDescriptor: new SyncDescriptor(CloudSandboxPortsView),
	canToggleVisibility: false,
	canMoveView: false,
	when: portsAvailable,
	windowEnablement: WindowEnablement.Sessions,
}], portsViewContainer);

const portsStateIs = (state: CloudSandboxPortsViewState) => CloudSandboxPortsStateContext.isEqualTo(state);

viewsRegistry.registerViewWelcomeContent(CLOUD_SANDBOX_PORTS_VIEW_ID, {
	content: localize('cloudSandboxPorts.loading', "Loading forwarded ports..."),
	when: portsStateIs(CloudSandboxPortsViewState.Loading),
});
viewsRegistry.registerViewWelcomeContent(CLOUD_SANDBOX_PORTS_VIEW_ID, {
	content: localize({ key: 'cloudSandboxPorts.empty', comment: ['Do not translate the "command:" link target.'] }, "No forwarded ports. Forward a port to open a server that runs in this cloud sandbox.\n[Forward a Port](command:{0})", CloudSandboxPortsCommandId.Forward),
	when: portsStateIs(CloudSandboxPortsViewState.Empty),
});
viewsRegistry.registerViewWelcomeContent(CLOUD_SANDBOX_PORTS_VIEW_ID, {
	content: localize('cloudSandboxPorts.unavailable', "Port forwarding isn't available for this cloud sandbox."),
	when: portsStateIs(CloudSandboxPortsViewState.Unavailable),
});
viewsRegistry.registerViewWelcomeContent(CLOUD_SANDBOX_PORTS_VIEW_ID, {
	content: localize({ key: 'cloudSandboxPorts.error', comment: ['Do not translate the "command:" link target.'] }, "Couldn't load the forwarded ports.\n[Try Again](command:{0})", CloudSandboxPortsCommandId.Refresh),
	when: portsStateIs(CloudSandboxPortsViewState.Error),
});

/** Resolves a row command's argument to a port that is listed, so other callers can't pass an arbitrary address. */
function resolvePortItem(portsService: ICloudSandboxPortsService, arg: unknown): ICloudSandboxPortItem | undefined {
	if (typeof arg !== 'object' || arg === null) {
		return undefined;
	}
	const { environmentId, port } = arg as Partial<ICloudSandboxPortItem>;
	if (typeof environmentId !== 'string' || typeof port !== 'number') {
		return undefined;
	}
	const state = portsService.state.get();
	return state.kind === 'loaded' ? state.ports.find(item => item.environmentId === environmentId && item.port === port) : undefined;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CloudSandboxPortsCommandId.Forward,
			title: localize2('cloudSandboxPorts.forward', "Forward a Port..."),
			category: SessionsCategories.Sessions,
			icon: Codicon.plus,
			f1: true,
			precondition: portsAvailable,
			menu: {
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.equals('view', CLOUD_SANDBOX_PORTS_VIEW_ID),
				group: 'navigation',
				order: 1,
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const portsService = accessor.get(ICloudSandboxPortsService);
		const quickInputService = accessor.get(IQuickInputService);
		const viewsService = accessor.get(IViewsService);
		const notificationService = accessor.get(INotificationService);
		// The port is forwarded in the sandbox of the session the command started in.
		const environmentId = portsService.environmentId.get();
		if (!environmentId) {
			return;
		}
		const value = await quickInputService.input({
			title: localize('cloudSandboxPorts.forward.inputTitle', "Forward a Port"),
			placeHolder: localize('cloudSandboxPorts.forward.placeholder', "Port number, such as 3000"),
			prompt: localize('cloudSandboxPorts.forward.prompt', "Enter the port of a server that runs in the cloud sandbox."),
			validateInput: async input => !input.trim() || parseCloudSandboxPort(input) !== undefined ? undefined : localize('cloudSandboxPorts.forward.invalid', "Enter a port number between 1 and 65535."),
		});
		const port = value === undefined ? undefined : parseCloudSandboxPort(value);
		if (port === undefined) {
			return;
		}
		const result = await portsService.forwardPort(environmentId, port);
		switch (result.kind) {
			case 'done': {
				const view = await viewsService.openView<CloudSandboxPortsView>(CLOUD_SANDBOX_PORTS_VIEW_ID, true);
				view?.focusPort(result.value.environmentId, result.value.port);
				status(localize('cloudSandboxPorts.forwarded', "Forwarded port {0}.", result.value.port));
				break;
			}
			case 'uncertain':
				// The service reads the ports again after an uncertain forward; the panel shows whether it applied.
				await viewsService.openView(CLOUD_SANDBOX_PORTS_VIEW_ID, true);
				notificationService.warn(localize('cloudSandboxPorts.forwardUncertain', "Couldn't confirm that port {0} was forwarded.", port));
				break;
			case 'unavailable':
				notificationService.info(localize('cloudSandboxPorts.forwardUnavailable', "Port forwarding isn't available for this cloud sandbox."));
				break;
			case 'failed':
				notificationService.error(localize('cloudSandboxPorts.forwardFailed', "Couldn't forward port {0}.", port));
				break;
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CloudSandboxPortsCommandId.Refresh,
			title: localize2('cloudSandboxPorts.refresh', "Refresh"),
			icon: Codicon.refresh,
			f1: false,
			menu: {
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.equals('view', CLOUD_SANDBOX_PORTS_VIEW_ID),
				group: 'navigation',
				order: 2,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(ICloudSandboxPortsService).refresh();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CloudSandboxPortsCommandId.OpenInBrowser,
			title: localize2('cloudSandboxPorts.openInBrowser', "Open in Browser"),
			icon: Codicon.globe,
			f1: false,
			menu: {
				id: Menus.CloudSandboxPortItem,
				group: 'navigation',
				order: 1,
			},
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const openerService = accessor.get(IOpenerService);
		const item = resolvePortItem(accessor.get(ICloudSandboxPortsService), arg);
		if (!item || !matchesSomeScheme(item.url, Schemas.http, Schemas.https)) {
			return;
		}
		// Like the Ports view of a remote window, open the address in the browser rather than an editor.
		await openerService.open(URI.parse(item.url), { openExternal: true, allowContributedOpeners: false });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CloudSandboxPortsCommandId.CopyAddress,
			title: localize2('cloudSandboxPorts.copyAddress', "Copy Forwarded Address"),
			icon: Codicon.copy,
			f1: false,
			menu: {
				id: Menus.CloudSandboxPortItem,
				group: '3_copy',
				order: 1,
			},
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const clipboardService = accessor.get(IClipboardService);
		const item = resolvePortItem(accessor.get(ICloudSandboxPortsService), arg);
		if (item) {
			await clipboardService.writeText(item.url);
			status(localize('cloudSandboxPorts.copied', "Copied the forwarded address of port {0}.", item.port));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CloudSandboxPortsCommandId.StopForwarding,
			title: localize2('cloudSandboxPorts.stopForwarding', "Stop Forwarding Port"),
			icon: Codicon.close,
			f1: false,
			menu: {
				id: Menus.CloudSandboxPortItem,
				group: '4_manage',
				order: 1,
			},
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const portsService = accessor.get(ICloudSandboxPortsService);
		const notificationService = accessor.get(INotificationService);
		const item = resolvePortItem(portsService, arg);
		if (!item) {
			return;
		}
		const result = await portsService.stopForwardingPort(item.environmentId, item.port);
		switch (result.kind) {
			case 'done':
				status(localize('cloudSandboxPorts.stopped', "Stopped forwarding port {0}.", item.port));
				break;
			case 'uncertain':
				notificationService.warn(localize('cloudSandboxPorts.stopUncertain', "Couldn't confirm that port {0} stopped forwarding.", item.port));
				break;
			case 'failed':
				notificationService.error(localize('cloudSandboxPorts.stopFailed', "Couldn't stop forwarding port {0}.", item.port));
				break;
			// The ports are read again after 'unavailable', and the panel then says why.
		}
	}
});

// Reveals the Ports panel between the terminal and the panel toggle. Checked while the panel shows it,
// when activating the entry hides the panel, like the terminal entry.
MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
	command: {
		id: `${CLOUD_SANDBOX_PORTS_VIEW_ID}.focus`,
		title: localize('sessionActivityBar.cloudSandboxPorts', "Ports"),
		icon: portsViewIcon,
		precondition: CustomViewVisibleContext.negate(),
		toggled: ContextKeyExpr.and(PanelVisibleContext, ActivePanelContext.isEqualTo(CLOUD_SANDBOX_PORTS_CONTAINER_ID)),
	},
	group: SessionActivityBarGroup.Panel,
	order: 0.5,
	when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), portsAvailable),
});

class CloudSandboxPortsAccessibilityHelp implements IAccessibleViewImplementation {
	readonly type = AccessibleViewType.Help;
	// Takes precedence over the general Agents chat help, which also applies while the panel has focus.
	readonly priority = 125;
	readonly name = 'cloudSandboxPorts';
	readonly when = FocusedViewContext.isEqualTo(CLOUD_SANDBOX_PORTS_VIEW_ID);

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider {
		const viewsService = accessor.get(IViewsService);
		const focused = dom.getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.CloudSandboxPorts,
			{ type: AccessibleViewType.Help },
			() => [
				localize('cloudSandboxPorts.help.overview', "You are in the Ports panel. It lists the ports of this session's cloud sandbox that are forwarded to an address you can open in a browser, such as the port of a web server that the agent started."),
				localize('cloudSandboxPorts.help.navigation', "Use the Up and Down Arrow keys to move between ports, and press Enter to open the focused port in the browser. Press Shift+F10 to copy its address or to stop forwarding it."),
				localize('cloudSandboxPorts.help.forward', "To forward another port, run the Forward a Port command{0}.", '<keybinding:sessions.cloudSandboxPorts.forward>'),
				localize('cloudSandboxPorts.help.refresh', "The ports are read when the session opens. To see ports forwarded since then, such as by the agent, use the Refresh action in the panel title."),
			].join('\n\n'),
			() => {
				if (dom.isHTMLElement(focused) && focused.isConnected) {
					focused.focus();
				} else {
					void viewsService.openView(CLOUD_SANDBOX_PORTS_VIEW_ID, true);
				}
			},
			AccessibilityVerbositySettingId.CloudSandboxPorts,
		);
	}
}

AccessibleViewRegistry.register(new CloudSandboxPortsAccessibilityHelp());
