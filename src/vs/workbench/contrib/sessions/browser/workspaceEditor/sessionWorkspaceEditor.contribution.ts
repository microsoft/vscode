/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import Severity from '../../../../../base/common/severity.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IDialogService, IPromptButton } from '../../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorExtensions, EditorsOrder } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { CHAT_CATEGORY } from '../../../chat/browser/actions/chatActions.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { IExtUri } from '../../../../../base/common/resources.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../common/contextkeys.js';
import { Menus } from '../menus.js';
import { ISessionGroup, ISessionGroupsService } from '../sessionGroupsService.js';
import { ISessionSection, ISessionSectionWorkspace, SessionSectionToolbarMenuId, SessionSectionTypeContext, SessionSectionWorkspaceIsLocalContext, SessionSectionWorkspaceKindContext, SessionsGrouping } from '../views/sessionsListCommon.js';
import { EditorWindowSessionsContext, SessionsViewGroupingContext } from '../views/sessionsView.js';
import { GROUPS_SECTION_ID, WORKSPACES_SECTION_ID } from '../views/sessionsListHelpers.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { SessionWorkspaceEditorColorsVisibleContext } from '../../common/contextkeys.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, SessionWorkspaceError } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { getSessionWorkspaceIcon } from '../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { SessionWorkspaceEditor } from './sessionWorkspaceEditor.js';
import { SessionGroupEditorAccessibilityHelp, SessionWorkspaceEditorAccessibilityHelp } from './sessionWorkspaceEditorAccessibilityHelp.js';
import { EDIT_SESSION_GROUP_COMMAND_ID, EDIT_SESSION_WORKSPACE_COMMAND_ID, INewSessionGroupOptions, NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, REMOVE_SESSION_WORKSPACE_COMMAND_ID, SESSION_WORKSPACE_EDITOR_WHEN, SessionWorkspaceEditorAvailableContext } from './sessionWorkspaceEditorCommands.js';
import { SessionWorkspaceEditorInput } from './sessionWorkspaceEditorInput.js';
import { SessionWorkspaceRenamePlacementContribution } from './sessionWorkspaceRenamePlacement.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ISessionsPartService } from '../../../../services/sessions/browser/sessionsPartService.js';
import { WorkspaceSelectionOrigin } from '../../../../services/sessions/common/workspaceSelection.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { isSessionWorkspaceActionSource, logSessionWorkspaceAction, SessionWorkspaceActionError, SessionWorkspaceActionOutcome, SessionWorkspaceActionSource } from '../../common/sessionsTelemetry.js';

/** Tells the window's UI that it has the Workspace editor, which only the windows that load this contribution have. */
class SessionWorkspaceEditorAvailableContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionWorkspaceEditorAvailable';

	constructor(@IContextKeyService contextKeyService: IContextKeyService) {
		SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(true);
	}
}
registerWorkbenchContribution2(SessionWorkspaceEditorAvailableContribution.ID, SessionWorkspaceEditorAvailableContribution, WorkbenchPhase.BlockStartup);
// The Workspace editor renames workspaces, so the windows that have it keep a renamed workspace's place in its group
registerWorkbenchContribution2(SessionWorkspaceRenamePlacementContribution.ID, SessionWorkspaceRenamePlacementContribution, WorkbenchPhase.AfterRestored);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(SessionWorkspaceEditor, SessionWorkspaceEditor.ID, localize('workspaceEditor.label', "Workspace Editor")),
	[new SyncDescriptor(SessionWorkspaceEditorInput)],
);

// Escape in the Workspace editor's colors closes them, not the editor's modal, which takes Escape before the colors see it
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: 'sessions.workspaceEditor.hideColors',
	weight: KeybindingWeight.WorkbenchContrib + 20,
	when: SessionWorkspaceEditorColorsVisibleContext,
	primary: KeyCode.Escape,
	// The colors are the context view shown
	handler: accessor => accessor.get(IContextViewService).hideContextView(),
});

AccessibleViewRegistry.register(new SessionWorkspaceEditorAccessibilityHelp());
AccessibleViewRegistry.register(new SessionGroupEditorAccessibilityHelp());

/** Whether a command's argument is the sessions list's section of the id, which the section header's toolbar forwards. */
function isSessionsListSection(arg: unknown, sectionId: string): boolean {
	const section = typeof arg === 'object' && arg !== null ? arg as Partial<ISessionSection> : undefined;
	return section?.id === sectionId && Array.isArray(section.sessions);
}

/** Where a command on a workspace was run from: the source its caller passes, else the Command Palette, which passes no workspace. */
function getWorkspaceCommandSource(uri: unknown, source: unknown): SessionWorkspaceActionSource {
	return isSessionWorkspaceActionSource(source) ? source : URI.isUri(uri) ? 'unknown' : 'commandPalette';
}

/** How a command on a workspace ends without one: the workspace of the given URI was removed meanwhile, or the user picked none. */
function getUnresolvedOutcome(uri: unknown): { readonly outcome: SessionWorkspaceActionOutcome; readonly errorCode?: SessionWorkspaceActionError } {
	return URI.isUri(uri) ? { outcome: 'failed', errorCode: 'removed' } : { outcome: 'cancelled' };
}

/** A command on a workspace, which the user picks when the command is not given one. */
abstract class SessionWorkspacePickAction extends Action2 {
	/**
	 * The workspace of `uri`, else one that the user picks among the workspaces.
	 * @param pickable Which workspaces the user can pick from; all by default.
	 */
	protected async resolveWorkspace(uri: URI | undefined, placeholder: string, workspacesService: ISessionWorkspacesService, labelService: ILabelService, quickInputService: IQuickInputService, pickable: (workspace: IRecentSessionWorkspace) => boolean = () => true): Promise<IRecentSessionWorkspace | undefined> {
		if (URI.isUri(uri)) {
			return workspacesService.getWorkspace(uri);
		}
		const items = workspacesService.workspaces.get().filter(pickable).map((workspace): IQuickPickItem & { workspace: IRecentSessionWorkspace } => ({
			workspace,
			label: workspace.name,
			description: workspace.folders.map(folder => labelService.getUriLabel(folder, { relative: false })).join(', '),
			iconClasses: ThemeIcon.asClassNameArray(getSessionWorkspaceIcon(workspace.icon)),
		}));
		const picked = await quickInputService.pick(items, { placeHolder: placeholder, matchOnDescription: true });
		return picked?.workspace;
	}
}

registerAction2(class NewSessionWorkspaceAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('newWorkspace', "New Workspace..."),
			category: CHAT_CATEGORY,
			icon: Codicon.add,
			f1: true,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
			menu: [
				// The separate Workspaces header of Group by Workspace, inline only
				{ id: SessionSectionToolbarMenuId, group: 'navigation', order: 0, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionSectionTypeContext.isEqualTo(WORKSPACES_SECTION_ID)) },
				// The sessions header's New menu, apart from the ways to start a session
				{ id: Menus.SidebarSessionsNew, group: '2_workspace', order: 0, when: SESSION_WORKSPACE_EDITOR_WHEN },
				// The Chat view's New menu of an editor window with the sessions list, after the ways to start a chat
				{ id: MenuId.ChatNewMenu, group: '3_workspace', order: 0, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, EditorWindowSessionsContext) },
			],
		});
	}

	/** @param arg The Workspaces section, when its header's toolbar runs the command. */
	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<IRecentSessionWorkspace | undefined> {
		// Only the Agents window has session views. The one New Workspace... is run from, with the new chat it shows, selects the
		// workspace once created.
		const sessionsPartService = accessor.get(IContextKeyService).getContextKeyValue<boolean>(IsSessionsWindowContext.key) ? accessor.get(ISessionsPartService) : undefined;
		const view = sessionsPartService?.getActiveSessionView();
		// Without a new chat, there is no selection to make. The ID is no other new chat's, and stays as the new chat makes its
		// drafts, such as its first once its agent host is ready.
		const selectionId = view?.getWorkspaceSelectionId();
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const source = isSessionsListSection(arg, WORKSPACES_SECTION_ID) ? 'sessionsList' : 'newMenuOrCommandPalette';
		const input = new SessionWorkspaceEditorInput({ kind: 'new', source }, accessor.get(IUriIdentityService).extUri);
		await accessor.get(IEditorService).openEditor(input, { pinned: true });
		const workspace = await input.whenClosed();
		const folderUri = workspace?.folders[0];
		// Not when the user went to another view meanwhile. The view showing another session or new chat, or a workspace the
		// new chat selected meanwhile, keeps its selection: see expectedSelectionId.
		if (workspace && folderUri && view && selectionId !== undefined && sessionsPartService?.getActiveSessionView() === view) {
			// As picking it in the new chat's workspace picker does; a view that is not a new chat leaves it unselected
			view.selectWorkspace(folderUri, {
				providerId: sessionsManagementService.resolveWorkspace(folderUri)?.providerId,
				selectionOrigin: WorkspaceSelectionOrigin.User,
				workspaceConfig: { uri: workspace.uri, name: workspace.name, folders: workspace.folders },
				expectedSelectionId: selectionId,
			});
		}
		return workspace;
	}
});

registerAction2(class EditSessionWorkspaceAction extends SessionWorkspacePickAction {
	constructor() {
		super({
			id: EDIT_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('editWorkspace', "Edit Workspace..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor, uri?: URI, source?: unknown): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const telemetryService = accessor.get(ITelemetryService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const actionSource = getWorkspaceCommandSource(uri, source);
		const workspace = await this.resolveWorkspace(uri, localize('editWorkspace.pick', "Select a workspace to edit"), accessor.get(ISessionWorkspacesService), accessor.get(ILabelService), accessor.get(IQuickInputService));
		if (!workspace) {
			logSessionWorkspaceAction(telemetryService, { action: 'edit', kind: 'workspace', source: actionSource, ...getUnresolvedOutcome(uri), folderCount: 0 });
			return;
		}
		await editorService.openEditor(new SessionWorkspaceEditorInput({ kind: 'edit', workspace, source: actionSource }, extUri), { pinned: true });
	}
});

registerAction2(class OpenSessionWorkspaceInEditorAction extends SessionWorkspacePickAction {
	constructor() {
		super({
			id: OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID,
			title: localize2('openWorkspaceInEditor', "Open Workspace in Editor Window..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
		});
	}

	/**
	 * Opens a new editor window on the workspace's `.code-workspace` file, or on the folder of a workspace that has no
	 * file; a URI the workspaces service doesn't know, such as a folder's row, opens as itself. A workspace whose file is
	 * missing can't be opened: it is there to repair or remove. An editor window opens only what is on this computer.
	 */
	override async run(accessor: ServicesAccessor, uri?: URI, source?: unknown): Promise<void> {
		const hostService = accessor.get(IHostService);
		const notificationService = accessor.get(INotificationService);
		const telemetryService = accessor.get(ITelemetryService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const actionSource = getWorkspaceCommandSource(uri, source);
		const workspace = await this.resolveWorkspace(uri, localize('openWorkspaceInEditor.pick', "Select a workspace to open in an editor window"), accessor.get(ISessionWorkspacesService), accessor.get(ILabelService), accessor.get(IQuickInputService), candidate => !candidate.missing && !!this._getWindowToOpen(extUri, candidate));
		// A URI the workspaces service doesn't know is a folder's row
		const folderCount = workspace?.folders.length ?? (URI.isUri(uri) ? 1 : 0);
		const log = (outcome: SessionWorkspaceActionOutcome, errorCode?: SessionWorkspaceActionError) => logSessionWorkspaceAction(telemetryService, { action: 'openInEditor', kind: 'workspace', source: actionSource, outcome, errorCode, folderCount });
		if (!workspace && !URI.isUri(uri)) {
			log('cancelled');
			return;
		}
		if (workspace?.missing) {
			log('failed', 'missing');
			notificationService.info(localize('openWorkspaceInEditor.missing', "The workspace file of '{0}' is missing. Edit the workspace to repair it, or remove it.", workspace.name));
			return;
		}
		const toOpen = workspace ? this._getWindowToOpen(extUri, workspace) : URI.isUri(uri) ? this._getWindowToOpenOfUnknownUri(uri) : undefined;
		if (!toOpen) {
			log('failed', 'unavailable');
			return;
		}
		try {
			await hostService.openWindow([toOpen], { forceNewWindow: true });
		} catch (error) {
			log('failed', 'unknown');
			throw error;
		}
		log('done');
	}

	/**
	 * The workspace file of the workspace, else its standalone folder, also one whose name ends in `.code-workspace`;
	 * `undefined` when it is not on this computer.
	 */
	private _getWindowToOpen(extUri: IExtUri, workspace: IRecentSessionWorkspace): IWindowOpenable | undefined {
		if (SessionWorkspaceEditorInput.hasWorkspaceFile(extUri, workspace)) {
			return this._isOnThisComputer(workspace.uri) ? { workspaceUri: workspace.uri } : undefined;
		}
		const folder = workspace.folders[0];
		return folder && this._isOnThisComputer(folder) ? { folderUri: folder } : undefined;
	}

	/**
	 * What a URI that the workspaces service doesn't know is, such as a folder's row: a `.code-workspace` file is a
	 * workspace, anything else a folder; `undefined` when it is not on this computer.
	 */
	private _getWindowToOpenOfUnknownUri(uri: URI): IWindowOpenable | undefined {
		if (!this._isOnThisComputer(uri)) {
			return undefined;
		}
		return hasWorkspaceFileExtension(uri) ? { workspaceUri: uri } : { folderUri: uri };
	}

	private _isOnThisComputer(uri: URI): boolean {
		return uri.scheme === Schemas.file;
	}
});

registerAction2(class RemoveSessionWorkspaceAction extends SessionWorkspacePickAction {
	constructor() {
		super({
			id: REMOVE_SESSION_WORKSPACE_COMMAND_ID,
			title: localize2('removeWorkspace', "Remove Workspace..."),
			category: CHAT_CATEGORY,
			f1: true,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor, uri?: URI, source?: unknown): Promise<void> {
		const dialogService = accessor.get(IDialogService);
		const workspacesService = accessor.get(ISessionWorkspacesService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const editorService = accessor.get(IEditorService);
		const notificationService = accessor.get(INotificationService);
		const logService = accessor.get(ILogService);
		const labelService = accessor.get(ILabelService);
		const telemetryService = accessor.get(ITelemetryService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const actionSource = getWorkspaceCommandSource(uri, source);
		const log = (action: 'remove' | 'delete', outcome: SessionWorkspaceActionOutcome, folderCount: number, errorCode?: SessionWorkspaceActionError) => logSessionWorkspaceAction(telemetryService, { action, kind: 'workspace', source: actionSource, outcome, errorCode, folderCount });
		const workspace = await this.resolveWorkspace(uri, localize('removeWorkspace.pick', "Select a workspace to remove"), workspacesService, labelService, accessor.get(IQuickInputService));
		if (!workspace) {
			const { outcome, errorCode } = getUnresolvedOutcome(uri);
			log('remove', outcome, 0, errorCode);
			return;
		}

		// Only a workspace with a workspace file that still exists offers to delete it, never a folder; a file the user made
		// says that it is theirs
		const hasFile = SessionWorkspaceEditorInput.hasWorkspaceFile(extUri, workspace) && !workspace.missing;
		const buttons: IPromptButton<boolean>[] = [{ label: localize({ key: 'removeWorkspace.remove', comment: ['&& denotes a mnemonic'] }, "&&Remove Workspace"), run: () => false }];
		let detail = localize('removeWorkspace.detail', "Its sessions are kept and listed by their folders.");
		if (hasFile && workspace.owned) {
			buttons.push({ label: localize({ key: 'removeWorkspace.delete', comment: ['&& denotes a mnemonic'] }, "&&Delete Workspace and File"), run: () => true });
			detail = localize('removeWorkspace.detailOwnedFile', "Its sessions are kept and listed by their folders. Delete Workspace and File also moves its workspace file to the trash.");
		} else if (hasFile) {
			buttons.push({ label: localize({ key: 'removeWorkspace.deleteOwnFile', comment: ['&& denotes a mnemonic'] }, "&&Delete Workspace and Its File"), run: () => true });
			detail = localize('removeWorkspace.detailOwnFile', "Its sessions are kept and listed by their folders. Delete Workspace and Its File also moves your workspace file {0} to the trash.", labelService.getUriLabel(workspace.uri, { relative: false }));
		}
		const { result: deleteFile } = await dialogService.prompt<boolean>({
			type: Severity.Warning,
			message: localize('removeWorkspace.message', "Remove the workspace '{0}'?", workspace.name),
			detail,
			buttons,
			cancelButton: true,
		});
		if (deleteFile === undefined) {
			log('remove', 'cancelled', workspace.folders.length);
			return;
		}
		const action = deleteFile && hasFile ? 'delete' : 'remove';

		// Its open editors close first and save what they still have to, so nothing writes the workspace once it is removed.
		// An editor can have renamed the workspace while the user was asked: match it as it is now and as it was.
		const confirmed = workspacesService.getWorkspace(workspace.uri) ?? workspace;
		const editors = editorService.getEditors(EditorsOrder.SEQUENTIAL)
			.filter(({ editor }) => editor instanceof SessionWorkspaceEditorInput && (editor.isFor(workspace) || editor.isFor(confirmed)));
		const inputs = editors.map(({ editor }) => editor as SessionWorkspaceEditorInput);
		if (editors.length) {
			await editorService.closeEditors(editors);
		}
		// An editor kept open, such as when the user cancelled saving its changes, or could not save them, keeps the workspace
		if (inputs.some(input => !input.isDisposed())) {
			log(action, 'cancelled', workspace.folders.length);
			return;
		}
		await Promise.all(inputs.map(input => input.whenClosed()));
		// A pending rename can have moved the workspace to another file
		const current = workspacesService.getWorkspace(workspace.uri) ?? workspace;

		try {
			// Removing can be refused, such as deleting a file where there is no trash, which leaves the workspace as it was
			await workspacesService.removeWorkspace(current.uri, { deleteFile: deleteFile && hasFile });
		} catch (error) {
			log(action, 'failed', current.folders.length, error instanceof SessionWorkspaceError ? error.code : 'unknown');
			logService.error(error);
			// A refusal of the workspaces service explains itself; any other error stays in the log
			notificationService.error(error instanceof SessionWorkspaceError ? error.message : localize('removeWorkspace.failed', "Could not remove the workspace '{0}'. See the log for details.", workspace.name));
			return;
		}
		log(action, 'done', current.folders.length);
		try {
			// Its sessions are listed by their folders from now on
			await sessionsManagementService.detachSessionsFromWorkspace([current.uri, ...current.previousUris ?? []]);
		} catch (error) {
			logService.error(error);
			notificationService.error(localize('removeWorkspace.detachFailed', "Removed the workspace '{0}', but some of its sessions could not be moved to their folders. See the log for details.", workspace.name));
		}
	}
});

/** A command on a workspace's section of Group by Workspace, whose context menu passes the section. */
abstract class SessionWorkspaceRowAction extends Action2 {
	/** The workspace of the row. */
	protected getRowWorkspace(section: ISessionSection | undefined): ISessionSectionWorkspace | undefined {
		return section?.workspace;
	}
}

registerAction2(class OpenWorkspaceRowInEditorWindowAction extends SessionWorkspaceRowAction {
	constructor() {
		super({
			id: 'sessionsView.openWorkspaceInEditorWindow',
			title: localize2('openWorkspaceInEditorWindow', "Open in Editor Window"),
			category: CHAT_CATEGORY,
			// An editor window opens a workspace on this computer
			precondition: ContextKeyExpr.and(SessionSectionWorkspaceKindContext.notEqualsTo(''), SessionSectionWorkspaceIsLocalContext),
			// An editor window in Agents mode offers Open in New Window instead, as it already is an editor window
			menu: [{ id: Menus.SessionSectionContext, group: 'navigation', order: 10, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionSectionWorkspaceKindContext.notEqualsTo(''), SessionSectionWorkspaceIsLocalContext, WorkbenchModeContext.notEqualsTo('agents')) }],
		});
	}

	override run(accessor: ServicesAccessor, section?: ISessionSection): Promise<void> | undefined {
		const workspace = this.getRowWorkspace(section);
		return workspace ? accessor.get(ICommandService).executeCommand(OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, workspace.uri, 'sessionsList' satisfies SessionWorkspaceActionSource) : undefined;
	}
});

registerAction2(class EditWorkspaceRowAction extends SessionWorkspaceRowAction {
	constructor() {
		super({
			id: 'sessionsView.editWorkspace',
			title: localize2('editWorkspaceRow', "Edit Workspace..."),
			category: CHAT_CATEGORY,
			precondition: SessionSectionWorkspaceKindContext.isEqualTo('known'),
			menu: [{ id: Menus.SessionSectionContext, group: '4_manage', order: 1, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionSectionWorkspaceKindContext.isEqualTo('known')) }],
		});
	}

	override run(accessor: ServicesAccessor, section?: ISessionSection): Promise<void> | undefined {
		const workspace = this.getRowWorkspace(section);
		return workspace ? accessor.get(ICommandService).executeCommand(EDIT_SESSION_WORKSPACE_COMMAND_ID, workspace.uri, 'sessionsList' satisfies SessionWorkspaceActionSource) : undefined;
	}
});

registerAction2(class RemoveWorkspaceRowAction extends SessionWorkspaceRowAction {
	constructor() {
		super({
			id: 'sessionsView.removeWorkspace',
			title: localize2('removeWorkspaceRow', "Remove Workspace..."),
			category: CHAT_CATEGORY,
			precondition: SessionSectionWorkspaceKindContext.isEqualTo('known'),
			// Destructive, so last
			menu: [{ id: Menus.SessionSectionContext, group: '4_manage', order: 100, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionSectionWorkspaceKindContext.isEqualTo('known')) }],
		});
	}

	override run(accessor: ServicesAccessor, section?: ISessionSection): Promise<void> | undefined {
		const workspace = this.getRowWorkspace(section);
		return workspace ? accessor.get(ICommandService).executeCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID, workspace.uri, 'sessionsList' satisfies SessionWorkspaceActionSource) : undefined;
	}
});

registerAction2(class NewSessionGroupAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_GROUP_COMMAND_ID,
			title: localize2('newGroup', "New Group..."),
			category: CHAT_CATEGORY,
			icon: Codicon.add,
			f1: true,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
			menu: [
				// The separate Groups header of Group by Workspace, inline only
				{ id: SessionSectionToolbarMenuId, group: 'navigation', order: 0, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionSectionTypeContext.isEqualTo(GROUPS_SECTION_ID)) },
				// The sessions header's New menu, after New Workspace..., where the list holds groups
				{ id: Menus.SidebarSessionsNew, group: '3_group', order: 0, when: ContextKeyExpr.and(SESSION_WORKSPACE_EDITOR_WHEN, SessionsViewGroupingContext.notEqualsTo(SessionsGrouping.Inbox)) },
			],
		});
	}

	/**
	 * @param options The sessions the group holds once created, the group it is nested in, and where the user created it;
	 * or the Groups section, when its header's toolbar runs the command.
	 * @returns The group created once the editor closed, or `undefined` if none was.
	 */
	override async run(accessor: ServicesAccessor, options?: INewSessionGroupOptions): Promise<ISessionGroup | undefined> {
		const sessionIds = Array.isArray(options?.sessionIds) ? options.sessionIds.filter(id => typeof id === 'string') : undefined;
		const parentId = typeof options?.parentId === 'string' ? options.parentId : undefined;
		const source = isSessionsListSection(options, GROUPS_SECTION_ID) ? 'sessionsList' : isSessionWorkspaceActionSource(options?.source) ? options.source : 'newMenuOrCommandPalette';
		const input = new SessionWorkspaceEditorInput({ kind: 'newGroup', sessionIds, parentId, source }, accessor.get(IUriIdentityService).extUri);
		await accessor.get(IEditorService).openEditor(input, { pinned: true });
		await input.whenClosed();
		return input.group;
	}
});

registerAction2(class EditSessionGroupAction extends Action2 {
	constructor() {
		super({
			id: EDIT_SESSION_GROUP_COMMAND_ID,
			title: localize2('editGroup', "Edit Group..."),
			category: CHAT_CATEGORY,
			precondition: SESSION_WORKSPACE_EDITOR_WHEN,
		});
	}

	override async run(accessor: ServicesAccessor, groupId?: string, source?: unknown): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const group = typeof groupId === 'string' ? accessor.get(ISessionGroupsService).getGroup(groupId) : undefined;
		if (group) {
			await editorService.openEditor(new SessionWorkspaceEditorInput({ kind: 'group', group, source: isSessionWorkspaceActionSource(source) ? source : undefined }, extUri), { pinned: true });
		}
	}
});
