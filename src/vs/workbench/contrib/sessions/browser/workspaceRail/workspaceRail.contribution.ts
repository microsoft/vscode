/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { bindContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import product from '../../../../../platform/product/common/product.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IsPhoneLayoutContext } from '../../../../common/contextkeys.js';
import { isSessionCreated } from '../../../../services/sessions/common/session.js';
import { CHAT_CATEGORY } from '../../../chat/browser/actions/chatActions.js';
import { IActiveSessionWorkspaceService, isSessionInWorkspace, isSessionWorkspaceDraft } from '../../common/activeSessionWorkspace.js';
import { observableSessionWorkspaceRailEnabled, SESSIONS_WORKSPACES_ENABLED_SETTING, SESSIONS_WORKSPACES_LAYOUT_SETTING, SessionWorkspacesLayout } from '../../common/sessionConfig.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace } from '../../common/sessionWorkspaces.js';
import { getInheritedNewSessionTarget } from '../chat/newSessionAction.js';
import { Menus } from '../menus.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionsService } from '../sessionsService.js';
import { getSessionWorkspaceIcon } from '../workspaceEditor/sessionWorkspaceAppearance.js';
import { EDIT_SESSION_WORKSPACE_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, REMOVE_SESSION_WORKSPACE_COMMAND_ID, SESSION_WORKSPACE_EDITOR_WHEN } from '../workspaceEditor/sessionWorkspaceEditorCommands.js';
import { ActiveWorkspaceNewSessionContribution } from './activeWorkspaceNewSession.js';
import { openSessionWorkspaceFile } from './addSessionWorkspace.js';
import { SessionWorkspacesLayoutExperimentTrigger } from './workspacesLayoutExperimentTrigger.js';
import { ADD_SESSION_WORKSPACE_COMMAND_ID, NEXT_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_FILE_COMMAND_ID, PREVIOUS_SESSION_WORKSPACE_COMMAND_ID, SESSION_WORKSPACE_RAIL_WHEN, SessionWorkspaceRailEnabledContext, SWITCH_SESSION_WORKSPACE_COMMAND_ID, SWITCH_TO_HOME_WORKSPACE, TOGGLE_SESSION_WORKSPACE_RAIL_COMMAND_ID } from './workspaceRailCommands.js';

// Registered here rather than with the settings of the sessions list, which editor windows register too: only the window
// that loads this contribution shows its workspaces in a layout of its own.
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'sessions',
	title: localize('sessionsConfigurationTitle', "Sessions"),
	properties: {
		[SESSIONS_WORKSPACES_LAYOUT_SETTING]: {
			type: 'string',
			enum: [SessionWorkspacesLayout.Sections, SessionWorkspacesLayout.Rail],
			enumItemLabels: [
				localize('sessions.workspaces.layout.sections.label', "Sessions List"),
				localize('sessions.workspaces.layout.rail.label', "Rail"),
			],
			enumDescriptions: [
				localize('sessions.workspaces.layout.sections', "Workspaces are sections of the Sessions list."),
				localize('sessions.workspaces.layout.rail', "Workspaces are tabs in a rail at the left of the Sessions list, which lists the sessions of one tab at a time. Home lists the sessions that are in no workspace."),
			],
			default: SessionWorkspacesLayout.Sections,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			// Workspaces are Insiders only: see `observableSessionWorkspacesEnabled`
			included: product.quality !== 'stable',
			markdownDescription: localize('sessions.workspaces.layout', "Controls how the Agents window shows its workspaces: as sections of the Sessions list, or as tabs in a rail beside it. Both layouts show the same sessions: changing it moves none. Requires workspaces ({0}).", `\`#${SESSIONS_WORKSPACES_ENABLED_SETTING}#\``),
			experiment: { mode: 'auto' },
		},
	},
});

/** Binds {@link SessionWorkspaceRailEnabledContext} to whether the window shows the workspace rail, without creating the workspaces service. */
class SessionWorkspaceRailContextKeys extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionWorkspaceRailContextKeys';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService configurationService: IConfigurationService,
		@IProductService productService: IProductService,
	) {
		super();
		const enabled = observableSessionWorkspaceRailEnabled(configurationService, productService);
		this._register(bindContextKey(SessionWorkspaceRailEnabledContext, contextKeyService, reader => enabled.read(reader)));
	}
}
registerWorkbenchContribution2(SessionWorkspaceRailContextKeys.ID, SessionWorkspaceRailContextKeys, WorkbenchPhase.BlockRestore);

registerWorkbenchContribution2(SessionWorkspacesLayoutExperimentTrigger.ID, SessionWorkspacesLayoutExperimentTrigger, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ActiveWorkspaceNewSessionContribution.ID, ActiveWorkspaceNewSessionContribution, WorkbenchPhase.AfterRestored);

/**
 * Switches the window to `workspace`, or to Home without one. The window then shows a new chat unless what it shows is
 * listed where it is switched to: a session of that workspace, or at Home a session of no workspace of the rail. The new
 * chat of a workspace takes the workspace (see {@link ActiveWorkspaceNewSessionContribution}). The one at Home starts
 * in the folder of the session the window showed, alone, as a new session started from that session does elsewhere. A
 * new chat that is not sent yet stays as the window is switched to Home, where it leaves its workspace.
 */
async function switchToWorkspace(accessor: ServicesAccessor, workspace: IRecentSessionWorkspace | undefined): Promise<void> {
	const sessionsService = accessor.get(ISessionsService);
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	const sessionsProvidersService = accessor.get(ISessionsProvidersService);
	const extUri = accessor.get(IUriIdentityService).extUri;
	const activeSessionWorkspaceService = accessor.get(IActiveSessionWorkspaceService);
	activeSessionWorkspaceService.setActiveWorkspace(workspace?.uri);
	status(workspace
		? localize('switchWorkspace.switched', "Switched to workspace {0}", workspace.name)
		: localize('switchWorkspace.switchedHome', "Switched to Home"));
	const session = sessionsService.gridHost.session.get();
	const sessionWorkspaceFile = session?.workspace.get()?.workspaceConfig?.uri;
	const isListed = workspace
		? isSessionInWorkspace(session, workspace, extUri)
		: !isSessionCreated(session) || !sessionWorkspaceFile || !activeSessionWorkspaceService.getWorkspace(sessionWorkspaceFile);
	if (!isListed) {
		await sessionsService.openNewSession({
			cancelRestore: true,
			...(workspace ? undefined : getInheritedNewSessionTarget(sessionsManagementService, sessionsProvidersService, session)),
		});
	}
}

registerAction2(class SwitchSessionWorkspaceAction extends Action2 {
	constructor() {
		super({
			id: SWITCH_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('switchWorkspace', "Switch Workspace..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_RAIL_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor, target?: URI | typeof SWITCH_TO_HOME_WORKSPACE): Promise<void> {
		const instantiationService = accessor.get(IInstantiationService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const activeSessionWorkspaceService = accessor.get(IActiveSessionWorkspaceService);
		if (target === SWITCH_TO_HOME_WORKSPACE) {
			return instantiationService.invokeFunction(switchToWorkspace, undefined);
		}
		if (URI.isUri(target)) {
			const workspace = activeSessionWorkspaceService.getWorkspace(target);
			return workspace ? instantiationService.invokeFunction(switchToWorkspace, workspace) : undefined;
		}

		const labelService = accessor.get(ILabelService);
		const workspaces = activeSessionWorkspaceService.workspaces.get();
		const active = activeSessionWorkspaceService.activeWorkspace.get();
		type WorkspacePick = IQuickPickItem & { readonly workspace: IRecentSessionWorkspace | undefined };
		const home: WorkspacePick = { workspace: undefined, label: localize('switchWorkspace.home', "Home"), description: localize('switchWorkspace.homeDescription', "Sessions Outside Workspaces"), iconClasses: ThemeIcon.asClassNameArray(Codicon.home) };
		const picks = workspaces.map((workspace): WorkspacePick => ({
			workspace,
			label: workspace.name,
			description: workspace.folders.map(folder => labelService.getUriLabel(folder, { relative: false })).join(', '),
			iconClasses: ThemeIcon.asClassNameArray(getSessionWorkspaceIcon(workspace.icon)),
		}));
		const items: (WorkspacePick | IQuickPickSeparator)[] = [home, { type: 'separator', label: localize('switchWorkspace.workspaces', "Workspaces") }, ...picks];
		const picked = await accessor.get(IQuickInputService).pick(items, {
			placeHolder: localize('switchWorkspace.pick', "Select a workspace to switch to"),
			matchOnDescription: true,
			activeItem: active ? picks.find(pick => pick.workspace && extUri.isEqual(pick.workspace.uri, active.uri)) : home,
		});
		if (picked) {
			await instantiationService.invokeFunction(switchToWorkspace, picked.workspace);
		}
	}
});

/** Switches the window to the tab after or before the one it is switched to, in the order of the rail, around its ends. */
abstract class SwitchToAdjacentSessionWorkspaceAction extends Action2 {

	protected abstract readonly offset: 1 | -1;

	override async run(accessor: ServicesAccessor): Promise<void> {
		const instantiationService = accessor.get(IInstantiationService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const activeSessionWorkspaceService = accessor.get(IActiveSessionWorkspaceService);
		const active = activeSessionWorkspaceService.activeWorkspace.get();
		// Home is the first tab, and a workspace that is being added the last, which the window leaves as it is switched
		const tabs: readonly (IRecentSessionWorkspace | undefined)[] = [undefined, ...activeSessionWorkspaceService.workspaces.get(), ...(isSessionWorkspaceDraft(active) ? [active] : [])];
		const index = Math.max(0, tabs.findIndex(tab => !!tab && !!active && extUri.isEqual(tab.uri, active.uri)));
		await instantiationService.invokeFunction(switchToWorkspace, tabs[(index + this.offset + tabs.length) % tabs.length]);
	}
}

registerAction2(class SwitchToNextSessionWorkspaceAction extends SwitchToAdjacentSessionWorkspaceAction {
	protected readonly offset = 1;
	constructor() {
		super({
			id: NEXT_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('nextWorkspace', "Next Workspace"),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_RAIL_WHEN,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.DownArrow),
				when: SESSION_WORKSPACE_RAIL_WHEN,
			},
		});
	}
});

registerAction2(class SwitchToPreviousSessionWorkspaceAction extends SwitchToAdjacentSessionWorkspaceAction {
	protected readonly offset = -1;
	constructor() {
		super({
			id: PREVIOUS_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('previousWorkspace', "Previous Workspace"),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_RAIL_WHEN,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.UpArrow),
				when: SESSION_WORKSPACE_RAIL_WHEN,
			},
		});
	}
});

registerAction2(class AddSessionWorkspaceAction extends Action2 {
	constructor() {
		super({
			id: ADD_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('addWorkspace', "Add Workspace..."),
			category: CHAT_CATEGORY,
			icon: Codicon.add,
			f1: true,
			precondition: SESSION_WORKSPACE_RAIL_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		// As New Workspace... from anywhere else: the rail shows the workspace that is being added as a tab, and the new
		// chat offers its folders under its input, where the first one the user chooses creates it
		await accessor.get(ICommandService).executeCommand(NEW_SESSION_WORKSPACE_COMMAND_ID);
	}
});

registerAction2(class ToggleSessionWorkspaceRailAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SESSION_WORKSPACE_RAIL_COMMAND_ID,
			title: localize2('toggleWorkspaceRail', "Toggle Workspace Rail"),
			category: CHAT_CATEGORY,
			f1: true,
			// Also while the rail is off, which is how it is turned on
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const rail = configurationService.getValue<string>(SESSIONS_WORKSPACES_LAYOUT_SETTING) === SessionWorkspacesLayout.Rail;
		await configurationService.updateValue(SESSIONS_WORKSPACES_LAYOUT_SETTING, rail ? SessionWorkspacesLayout.Sections : SessionWorkspacesLayout.Rail);
		status(rail
			? localize('toggleWorkspaceRail.sections', "Workspaces are sections of the Sessions list")
			: localize('toggleWorkspaceRail.rail', "Workspaces are tabs in the workspace rail"));
	}
});

// How the window shows its workspaces, with the other choices of how the Sessions view shows its sessions: a toggle, as
// there are two layouts. Not on the phone, which has no rail.
const workspaceRailToggle = { id: TOGGLE_SESSION_WORKSPACE_RAIL_COMMAND_ID, title: localize('workspaceRail.toggle', "Workspace Rail"), toggled: SessionWorkspaceRailEnabledContext };
MenuRegistry.appendMenuItem(Menus.SidebarSessionsHeader, {
	command: workspaceRailToggle,
	group: '1_view',
	order: 2,
	when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, IsPhoneLayoutContext.negate()),
});

// The context menu of the rail itself, away from its workspaces: what adds a workspace, and the rail's own layout
MenuRegistry.appendMenuItem(Menus.WorkspaceRailViewContext, {
	command: { id: NEW_SESSION_WORKSPACE_COMMAND_ID, title: localize('workspaceRail.newWorkspace', "New Workspace...") },
	group: 'navigation',
	order: 0,
	when: SESSION_WORKSPACE_RAIL_WHEN,
});
MenuRegistry.appendMenuItem(Menus.WorkspaceRailViewContext, {
	command: workspaceRailToggle,
	group: '4_manage',
	order: 0,
	when: SESSION_WORKSPACE_RAIL_WHEN,
});

registerAction2(class OpenSessionWorkspaceFileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_WORKSPACE_FILE_COMMAND_ID,
			title: localize2('openWorkspaceFile', "Open Workspace File..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_RAIL_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<IRecentSessionWorkspace | undefined> {
		const instantiationService = accessor.get(IInstantiationService);
		const workspace = await instantiationService.invokeFunction(openSessionWorkspaceFile);
		if (workspace) {
			await instantiationService.invokeFunction(switchToWorkspace, workspace);
		}
		return workspace;
	}
});

// The context menu of a workspace in the rail, which passes the workspace's URI: the same actions, in the same order, as
// the menu of the workspace's row in the Sessions list.
MenuRegistry.appendMenuItem(Menus.WorkspaceRailContext, {
	command: { id: OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, title: localize('workspaceRail.openInEditorWindow', "Open in Editor Window") },
	group: 'navigation',
	order: 10,
	when: SESSION_WORKSPACE_RAIL_WHEN,
});
MenuRegistry.appendMenuItem(Menus.WorkspaceRailContext, {
	command: { id: EDIT_SESSION_WORKSPACE_COMMAND_ID, title: localize('workspaceRail.editWorkspace', "Edit Workspace...") },
	group: '4_manage',
	order: 1,
	when: SESSION_WORKSPACE_RAIL_WHEN,
});
MenuRegistry.appendMenuItem(Menus.WorkspaceRailContext, {
	command: { id: REMOVE_SESSION_WORKSPACE_COMMAND_ID, title: localize('workspaceRail.removeWorkspace', "Remove Workspace...") },
	group: '4_manage',
	// Destructive, so last
	order: 100,
	when: SESSION_WORKSPACE_RAIL_WHEN,
});
