/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { bindContextKey, observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, MainEditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { EditorsOrder } from '../../../../workbench/common/editor.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { OPEN_SESSION_DESKTOP_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionPortsAvailable } from '../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { ISessionPortItem, ISessionPortsService, SESSION_DESKTOP_ENABLED_SETTING, supportsSessionDesktopPreview } from '../../../../workbench/services/sessions/common/sessionPorts.js';
import { IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import '../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktop.contribution.js';
import { SessionDesktopEditorInput } from '../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopEditor.js';
import { SESSION_DESKTOP_PORT } from '../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopViewer.js';

export const VIEW_SESSION_DESKTOP_COMMAND_ID = 'sessions.ports.viewDesktop';

const sessionDesktopAvailable = new RawContextKey('sessionDesktopAvailable', false, localize('sessionDesktopAvailable', "Whether the current session supports desktop preview."));
const sessionDesktopWhen = ContextKeyExpr.and(
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext.toNegated(),
	ContextKeyExpr.equals(`config.${SESSION_DESKTOP_ENABLED_SETTING}`, true),
	SessionPortsAvailable,
	sessionDesktopAvailable);

/** Activates the Desktop tab of the active group of the main part, or opens one, while {@link SESSION_DESKTOP_ENABLED_SETTING} is on. */
async function openSessionDesktop(accessor: ServicesAccessor): Promise<void> {
	if (accessor.get(IChatEntitlementService).sentiment.hidden || !accessor.get(IConfigurationService).getValue<boolean>(SESSION_DESKTOP_ENABLED_SETTING) || !supportsSessionDesktopPreview(accessor.get(ISessionPortsService).current.get(), undefined)) {
		return;
	}
	const editorService = accessor.get(IEditorService);
	const group = accessor.get(IEditorGroupsService).mainPart.activeGroup;
	const existing = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor instanceof SessionDesktopEditorInput);
	await editorService.openEditor(existing ?? new SessionDesktopEditorInput(), { pinned: true }, group);
}

/** Session Activity Bar entry for the desktop of the current session. */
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
				group: SessionActivityBarGroup.Panel,
				order: 0.75,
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

/** Registers the Agents window's session activity bar and Ports actions. */
class SessionDesktopContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.desktop';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
	) {
		super();

		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		this._register(registerAction2(OpenSessionDesktopAction));
		this._register(registerAction2(ViewSessionDesktopAction));
	}
}

registerWorkbenchContribution2(SessionDesktopContribution.ID, SessionDesktopContribution, WorkbenchPhase.BlockStartup);

class SessionDesktopAvailability extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessions.desktopAvailability';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
		@ISessionPortsService portsService: ISessionPortsService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		if (layoutService.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop) {
			const enabled = observableConfigValue(SESSION_DESKTOP_ENABLED_SETTING, false, configurationService);
			this._register(bindContextKey(sessionDesktopAvailable, contextKeyService, reader => enabled.read(reader) && supportsSessionDesktopPreview(portsService.current.read(reader), reader)));
		}
	}
}

registerWorkbenchContribution2(SessionDesktopAvailability.ID, SessionDesktopAvailability, WorkbenchPhase.AfterRestored);
