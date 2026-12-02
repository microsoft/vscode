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
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { FocusedViewContext } from '../../../../common/contextkeys.js';
import { IViewsRegistry, Extensions as ViewExtensions } from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { copyAddressIcon, forwardPortIcon, openBrowserIcon, stopForwardIcon } from '../../../remote/browser/remoteIcons.js';
import { SessionsCategories } from '../../common/categories.js';
import { ISessionPortItem, ISessionPortsService, parseSessionPort, SESSION_PORTS_VIEW_ID, SessionHasPortsContext, SessionPortsAvailable, SessionPortsCommandId, SessionPortsDesktopViewContext, SessionPortsState, SessionPortsStateContext, SessionPortsViewState } from '../../common/sessionPorts.js';
import { Menus } from '../menus.js';
import { SessionPortsView } from './sessionPortsView.js';

// Each window registers the ports service and the Ports view in its own container.

function toViewState(state: SessionPortsState): SessionPortsViewState {
	switch (state.kind) {
		case 'loading': return SessionPortsViewState.Loading;
		case 'loaded': return state.ports.length ? SessionPortsViewState.Loaded : SessionPortsViewState.Empty;
		case 'unavailable': return SessionPortsViewState.Unavailable;
		case 'error': return SessionPortsViewState.Error;
	}
}

/**
 * Tells the Ports view whether the current session has ports, and their state. This also creates the ports
 * service at startup, so it reads the ports when a session opens even if the view is never shown.
 */
class SessionPortsContextKeysContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.sessionPortsContextKeys';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@ISessionPortsService portsService: ISessionPortsService,
	) {
		super();
		const hasPorts = SessionHasPortsContext.bindTo(contextKeyService);
		const portsState = SessionPortsStateContext.bindTo(contextKeyService);
		this._register(autorun(reader => {
			const ports = portsService.current.read(reader);
			hasPorts.set(!!ports);
			if (ports) {
				portsState.set(toViewState(ports.state.read(reader)));
			} else {
				portsState.reset();
			}
		}));
	}
}

registerWorkbenchContribution2(SessionPortsContextKeysContribution.ID, SessionPortsContextKeysContribution, WorkbenchPhase.AfterRestored);

const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
const portsStateIs = (state: SessionPortsViewState) => SessionPortsStateContext.isEqualTo(state);

viewsRegistry.registerViewWelcomeContent(SESSION_PORTS_VIEW_ID, {
	content: localize('sessionPorts.loading', "Loading forwarded ports..."),
	when: portsStateIs(SessionPortsViewState.Loading),
});
viewsRegistry.registerViewWelcomeContent(SESSION_PORTS_VIEW_ID, {
	content: localize({ key: 'sessionPorts.empty', comment: ['Do not translate the "command:" link target.'] }, "No forwarded ports. Forward a port to open a server that runs in this session.\n[Forward a Port](command:{0})", SessionPortsCommandId.Forward),
	when: portsStateIs(SessionPortsViewState.Empty),
});
viewsRegistry.registerViewWelcomeContent(SESSION_PORTS_VIEW_ID, {
	content: localize('sessionPorts.unavailable', "Port forwarding isn't available for this session."),
	when: portsStateIs(SessionPortsViewState.Unavailable),
});
viewsRegistry.registerViewWelcomeContent(SESSION_PORTS_VIEW_ID, {
	content: localize({ key: 'sessionPorts.error', comment: ['Do not translate the "command:" link target.'] }, "Couldn't load the forwarded ports.\n[Try Again](command:{0})", SessionPortsCommandId.Refresh),
	when: portsStateIs(SessionPortsViewState.Error),
});

/** Resolves a row command's argument to a listed port of the current session, so other callers can't pass an arbitrary address. */
function resolvePortItem(portsService: ISessionPortsService, arg: unknown): ISessionPortItem | undefined {
	if (typeof arg !== 'object' || arg === null) {
		return undefined;
	}
	const { portsId, port } = arg as Partial<ISessionPortItem>;
	const ports = portsService.current.get();
	if (typeof portsId !== 'string' || typeof port !== 'number' || ports?.id !== portsId) {
		return undefined;
	}
	const state = ports.state.get();
	return state.kind === 'loaded' ? state.ports.find(item => item.port === port) : undefined;
}

const inPortsViewTitle = ContextKeyExpr.equals('view', SESSION_PORTS_VIEW_ID);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.Forward,
			title: localize2('sessionPorts.forward', "Forward a Port..."),
			category: SessionsCategories.Sessions,
			icon: forwardPortIcon,
			f1: true,
			precondition: SessionPortsAvailable,
			menu: {
				id: MenuId.ViewTitle,
				when: inPortsViewTitle,
				group: 'navigation',
				order: 1,
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const viewsService = accessor.get(IViewsService);
		const notificationService = accessor.get(INotificationService);
		// The port is forwarded on the machine of the session the command started in.
		const ports = accessor.get(ISessionPortsService).current.get();
		if (!ports) {
			return;
		}
		const value = await quickInputService.input({
			title: localize('sessionPorts.forward.inputTitle', "Forward a Port"),
			placeHolder: localize('sessionPorts.forward.placeholder', "Port number, such as 3000"),
			prompt: localize('sessionPorts.forward.prompt', "Enter the port of a server that runs in this session."),
			validateInput: async input => !input.trim() || parseSessionPort(input) !== undefined ? undefined : localize('sessionPorts.forward.invalid', "Enter a port number between 1 and 65535."),
		});
		const port = value === undefined ? undefined : parseSessionPort(value);
		if (port === undefined) {
			return;
		}
		const result = await ports.forwardPort(port);
		switch (result.kind) {
			case 'done': {
				const view = await viewsService.openView<SessionPortsView>(SESSION_PORTS_VIEW_ID, true);
				view?.focusPort(result.value.portsId, result.value.port);
				status(localize('sessionPorts.forwarded', "Forwarded port {0}.", result.value.port));
				break;
			}
			case 'uncertain':
				// The ports are read again after an uncertain forward; the view shows whether it applied.
				await viewsService.openView(SESSION_PORTS_VIEW_ID, true);
				notificationService.warn(localize('sessionPorts.forwardUncertain', "Couldn't confirm that port {0} was forwarded.", port));
				break;
			case 'unavailable':
				notificationService.info(localize('sessionPorts.forwardUnavailable', "Port forwarding isn't available for this session."));
				break;
			case 'failed':
				notificationService.error(localize('sessionPorts.forwardFailed', "Couldn't forward port {0}.", port));
				break;
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.Refresh,
			title: localize2('sessionPorts.refresh', "Refresh"),
			icon: Codicon.refresh,
			f1: false,
			menu: {
				id: MenuId.ViewTitle,
				when: inPortsViewTitle,
				group: 'navigation',
				order: 2,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(ISessionPortsService).current.get()?.refresh();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.OpenInBrowser,
			title: localize2('sessionPorts.openInBrowser', "Open in Browser"),
			icon: openBrowserIcon,
			f1: false,
			menu: [
				{ id: Menus.SessionPortContext, group: 'navigation', order: 1 },
				{ id: Menus.SessionPortAddressInline, group: 'inline', order: 0 },
			],
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const openerService = accessor.get(IOpenerService);
		const item = resolvePortItem(accessor.get(ISessionPortsService), arg);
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
			id: SessionPortsCommandId.ViewDesktop,
			title: localize2('sessionPorts.viewDesktop', "View Desktop"),
			f1: false,
			menu: {
				id: Menus.SessionPortContext,
				when: ContextKeyExpr.equals('sessionPort', 6080),
				group: 'navigation',
				order: 2,
			},
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const item = resolvePortItem(accessor.get(ISessionPortsService), arg);
		if (!item || item.port !== 6080) {
			return;
		}
		const view = await accessor.get(IViewsService).openView<SessionPortsView>(SESSION_PORTS_VIEW_ID, true);
		view?.showDesktop(item);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.CopyAddress,
			title: localize2('sessionPorts.copyAddress', "Copy Forwarded Address"),
			icon: copyAddressIcon,
			f1: false,
			menu: [
				{ id: Menus.SessionPortContext, group: '3_copy', order: 1 },
				{ id: Menus.SessionPortAddressInline, group: 'inline', order: -1 },
			],
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const clipboardService = accessor.get(IClipboardService);
		const item = resolvePortItem(accessor.get(ISessionPortsService), arg);
		if (item) {
			await clipboardService.writeText(item.url);
			status(localize('sessionPorts.copied', "Copied the forwarded address of port {0}.", item.port));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.StopForwarding,
			title: localize2('sessionPorts.stopForwarding', "Stop Forwarding Port"),
			icon: stopForwardIcon,
			f1: false,
			menu: [
				{ id: Menus.SessionPortContext, group: '4_manage', order: 1 },
				{ id: Menus.SessionPortPortInline, group: 'inline', order: 0 },
			],
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const portsService = accessor.get(ISessionPortsService);
		const notificationService = accessor.get(INotificationService);
		const item = resolvePortItem(portsService, arg);
		const ports = portsService.current.get();
		if (!item || !ports) {
			return;
		}
		const result = await ports.stopForwardingPort(item.port);
		switch (result.kind) {
			case 'done':
				status(localize('sessionPorts.stopped', "Stopped forwarding port {0}.", item.port));
				break;
			case 'uncertain':
				notificationService.warn(localize('sessionPorts.stopUncertain', "Couldn't confirm that port {0} stopped forwarding.", item.port));
				break;
			case 'failed':
				notificationService.error(localize('sessionPorts.stopFailed', "Couldn't stop forwarding port {0}.", item.port));
				break;
			// The ports are read again after 'unavailable', and the view then says why.
		}
	}
});

class SessionPortsAccessibilityHelp implements IAccessibleViewImplementation {
	readonly type = AccessibleViewType.Help;
	// Takes precedence over the general chat help, which also applies while the view has focus.
	readonly priority = 125;
	readonly name = 'sessionPorts';
	readonly when = FocusedViewContext.isEqualTo(SESSION_PORTS_VIEW_ID);

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider {
		const viewsService = accessor.get(IViewsService);
		const focused = dom.getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionPorts,
			{ type: AccessibleViewType.Help },
			() => [
				localize('sessionPorts.help.overview', "You are in the Ports view. It lists the ports of this session that are forwarded to an address you can open in a browser, such as the port of a web server that the agent started."),
				localize('sessionPorts.help.navigation', "Use the Up and Down Arrow keys to move between ports, and press Enter to open the focused port in the browser. Press Shift+F10 to copy its address or to stop forwarding it."),
				localize('sessionPorts.help.desktop', "To preview a desktop, forward port 6080 and choose View Desktop from that port's context menu. The viewer disables input locally but does not enforce server-side read-only access; use only an endpoint configured as read-only. The Accessible View provides connection status, not the live desktop image."),
				localize('sessionPorts.help.forward', "To forward another port, run the Forward a Port command{0}.", `<keybinding:${SessionPortsCommandId.Forward}>`),
				localize('sessionPorts.help.refresh', "The ports are read when the session opens. To see ports forwarded since then, such as by the agent, use the Refresh action in the view title."),
			].join('\n\n'),
			() => {
				if (dom.isHTMLElement(focused) && focused.isConnected) {
					focused.focus();
				} else {
					void viewsService.openView(SESSION_PORTS_VIEW_ID, true);
				}
			},
			AccessibilityVerbositySettingId.SessionPorts,
		);
	}
}

AccessibleViewRegistry.register(new SessionPortsAccessibilityHelp());

class SessionPortsDesktopAccessibleView implements IAccessibleViewImplementation {
	readonly type = AccessibleViewType.View;
	readonly priority = 126;
	readonly name = 'sessionPortsDesktop';
	readonly when = ContextKeyExpr.and(
		FocusedViewContext.isEqualTo(SESSION_PORTS_VIEW_ID),
		SessionPortsDesktopViewContext,
	);

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider | undefined {
		const viewsService = accessor.get(IViewsService);
		const view = viewsService.getViewWithId<SessionPortsView>(SESSION_PORTS_VIEW_ID);
		const content = view?.getDesktopAccessibleContent();
		if (!view || !content) {
			return undefined;
		}
		const focused = dom.getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionPortsDesktop,
			{ type: AccessibleViewType.View },
			() => view.getDesktopAccessibleContent() ?? content,
			() => {
				if (dom.isHTMLElement(focused) && focused.isConnected) {
					focused.focus();
				} else {
					view.focus();
				}
			},
			AccessibilityVerbositySettingId.SessionPorts,
		);
	}
}

AccessibleViewRegistry.register(new SessionPortsDesktopAccessibleView());
