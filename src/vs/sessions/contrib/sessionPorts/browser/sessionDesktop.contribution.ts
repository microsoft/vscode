/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, MainEditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { EditorExtensions, EditorsOrder, IEditorFactoryRegistry } from '../../../../workbench/common/editor.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionPortItem, ISessionPortsService, SessionPortsAvailable } from '../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { SESSION_DESKTOP_ENABLED_SETTING, SessionDesktopEditor, SessionDesktopEditorInput, SessionDesktopEditorSerializer } from './sessionDesktopEditor.js';
import { SessionDesktopEditorAccessibilityHelp, SessionDesktopEditorAccessibleView } from './sessionDesktopEditorAccessibility.js';
import { SESSION_DESKTOP_CONTROL_PORT, SESSION_DESKTOP_PORT } from './sessionDesktopViewer.js';

export const OPEN_SESSION_DESKTOP_COMMAND_ID = 'workbench.action.agentSessions.openDesktop';
export const VIEW_SESSION_DESKTOP_COMMAND_ID = 'sessions.ports.viewDesktop';

const sessionDesktopWhen = ContextKeyExpr.and(
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext.toNegated(),
	ContextKeyExpr.equals(`config.${SESSION_DESKTOP_ENABLED_SETTING}`, true),
	SessionPortsAvailable);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	properties: {
		[SESSION_DESKTOP_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			markdownDescription: localize('sessions.sessionDesktop.enabled', "Show the desktop of the current session in a Desktop tab of the Agents window, and let you take control of it. Requires a session that can forward ports, such as a cloud sandbox with {0}, and that serves its desktop over VNC on ports {1} and {2}.", '`#chat.agentHost.cloudSandbox.portForwarding.enabled#`', SESSION_DESKTOP_PORT, SESSION_DESKTOP_CONTROL_PORT),
		},
	},
});

/** Activates the Desktop tab of the active group of the main part, or opens one, while {@link SESSION_DESKTOP_ENABLED_SETTING} is on. */
async function openSessionDesktop(accessor: ServicesAccessor): Promise<void> {
	if (accessor.get(IConfigurationService).getValue<boolean>(SESSION_DESKTOP_ENABLED_SETTING) !== true) {
		return;
	}
	const editorService = accessor.get(IEditorService);
	const group = accessor.get(IEditorGroupsService).mainPart.activeGroup;
	const existing = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor instanceof SessionDesktopEditorInput);
	await editorService.openEditor(existing ?? new SessionDesktopEditorInput(), { pinned: true }, group);
}

/** Session Activity Bar entry for the desktop of the current session, after the browser. */
export class OpenSessionDesktopAction extends Action2 {

	constructor() {
		super({
			id: OPEN_SESSION_DESKTOP_COMMAND_ID,
			title: localize2('openSessionDesktop', "Desktop"),
			icon: SessionDesktopEditorInput.ICON,
			precondition: sessionDesktopWhen,
			// Checked while the side pane shows the Desktop tab; clicking it then hides the side pane.
			toggled: ContextKeyExpr.and(ContextKeyExpr.or(MainEditorAreaVisibleContext, AuxiliaryBarVisibleContext), ActiveEditorContext.isEqualTo(SessionDesktopEditorInput.EDITOR_ID)),
			menu: {
				id: Menus.SessionActivityBar,
				group: SessionActivityBarGroup.SidePanel,
				order: 3.5,
				when: sessionDesktopWhen,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return openSessionDesktop(accessor);
	}
}

/** Opens the Desktop tab from the context menu of forwarded port 6080 in the Ports view. */
export class ViewSessionDesktopAction extends Action2 {

	constructor() {
		super({
			id: VIEW_SESSION_DESKTOP_COMMAND_ID,
			title: localize2('viewSessionDesktop', "View Desktop"),
			f1: false,
			precondition: sessionDesktopWhen,
			menu: {
				id: Menus.SessionPortContext,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(sessionDesktopWhen, ContextKeyExpr.equals('sessionPort', SESSION_DESKTOP_PORT)),
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		if (!isCurrentDesktopPort(accessor.get(ISessionPortsService), arg)) {
			return;
		}
		await openSessionDesktop(accessor);
	}
}

/** Whether the argument is the forwarded port 6080 of the current session. */
function isCurrentDesktopPort(portsService: ISessionPortsService, arg: unknown): boolean {
	if (typeof arg !== 'object' || arg === null) {
		return false;
	}
	const { portsId, port } = arg as Partial<ISessionPortItem>;
	const ports = portsService.current.get();
	if (port !== SESSION_DESKTOP_PORT || typeof portsId !== 'string' || ports?.id !== portsId) {
		return false;
	}
	const state = ports.state.get();
	return state.kind === 'loaded' && state.ports.some(item => item.port === port);
}

/**
 * Registers the Desktop editor and its actions in the desktop layout, where the Session Activity Bar opens side-pane tabs.
 * Registered at startup, before editors are restored, so a restored Desktop tab can be deserialized.
 */
class SessionDesktopContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.desktop';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
	) {
		super();

		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		this._register(Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
			EditorPaneDescriptor.create(SessionDesktopEditor, SessionDesktopEditor.ID, localize('sessionDesktopEditor.label', "Desktop")),
			[new SyncDescriptor(SessionDesktopEditorInput)]
		));
		this._register(Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(SessionDesktopEditorInput.ID, SessionDesktopEditorSerializer));
		this._register(registerAction2(OpenSessionDesktopAction));
		this._register(registerAction2(ViewSessionDesktopAction));
	}
}

registerWorkbenchContribution2(SessionDesktopContribution.ID, SessionDesktopContribution, WorkbenchPhase.BlockStartup);
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibilityHelp());
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibleView());
