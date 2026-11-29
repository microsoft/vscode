/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AgentSessionSection, IAgentSession, IAgentSessionSection, IMarshalledAgentSessionContext, isAgentHostAgentSessionItem, isAgentSessionChild, isAgentSessionSection, isLocalAgentSessionItem, isMarshalledAgentSessionContext, toAgentSessionContext } from './agentSessionsModel.js';
import { Action2, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { AGENT_SESSION_DELETE_ACTION_ID, AGENT_SESSION_RENAME_ACTION_ID, AgentSessionChatContextMenu, AgentSessionChatToolbar, AgentSessionProviders, AgentSessionsViewerOrientation, IAgentSessionsControl } from './agentSessions.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { IChatSessionsService } from '../../common/chatSessionsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getChatSessionType, LocalChatSessionUri } from '../../common/model/chatUri.js';
import { IChatEditorOptions } from '../widgetHosts/editor/chatEditor.js';
import { ChatViewId, IChatWidgetService } from '../chat.js';
import { ACTIVE_GROUP, AUX_WINDOW_GROUP, PreferredGroup, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchLayoutService, Position } from '../../../../services/layout/browser/layoutService.js';
import { IAgentSessionsService } from './agentSessionsService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { showClearEditingSessionConfirmation } from '../widgetHosts/editor/chatEditorInput.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ACTION_ID_NEW_CHAT } from '../actions/chatActions.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatViewPane } from '../widgetHosts/viewPane/chatViewPane.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { coalesce } from '../../../../../base/common/arrays.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { ChatSessionArchiveActionWording, getChatSessionArchiveActionPresentation } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { WorkbenchListFocusContextKey } from '../../../../../platform/list/browser/listService.js';
import { AGENT_SESSION_MARK_READ_ACTION_ID, AGENT_SESSION_MARK_UNREAD_ACTION_ID } from '../../../../common/chatSessionCommands.js';
import { AICustomizationManagementCommands } from '../../common/aiCustomizationWorkspaceService.js';
import { AgentsModeActive } from './agentsModeActions.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ISession, isSessionCreated } from '../../../../services/sessions/common/session.js';
import { IFileService, FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { isWorkspaceIdentifier, isSingleFolderWorkspaceIdentifier } from '../../../../../platform/workspace/common/workspace.js';

const AGENT_SESSIONS_CATEGORY = localize2('chatSessions', "Chat Agent Sessions");

/**
 * Whether the Chat view lays out its sessions itself: not while the Agents view replaces it, nor in Agents mode, which
 * always shows the sessions beside the chat part and would otherwise silently write an orientation it ignores.
 */
const ChatViewSessionsLayoutConfigurable = ContextKeyExpr.and(ChatContextKeys.agentsViewActive.negate(), AgentsModeActive.negate());

//#region Chat View

export class ToggleShowAgentSessionsAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.chat.toggleShowAgentSessions',
			title: localize2('chat.showSessions', "Show Sessions"),
			// The sessions of the Chat view, which does not show while the Agents view replaces it
			precondition: ChatContextKeys.agentsViewActive.negate(),
			toggled: ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsEnabled}`, true),
			menu: {
				id: MenuId.ChatWelcomeContext,
				group: '0_sessions',
				order: 2,
				when: ChatContextKeys.inChatEditor.negate()
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const currentValue = configurationService.getValue<boolean>(ChatConfiguration.ChatViewSessionsEnabled);
		await configurationService.updateValue(ChatConfiguration.ChatViewSessionsEnabled, !currentValue);
	}
}

export const agentSessionsOrientationSubmenu = new MenuId('chatAgentSessionsOrientationSubmenu');
MenuRegistry.appendMenuItem(MenuId.ChatWelcomeContext, {
	submenu: agentSessionsOrientationSubmenu,
	title: localize2('chat.sessionsOrientation', "Sessions Orientation"),
	group: '0_sessions',
	order: 1,
	when: ContextKeyExpr.and(ChatContextKeys.inChatEditor.negate(), AgentsModeActive.negate())
});

export class SetAgentSessionsOrientationStackedAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.chat.setAgentSessionsOrientationStacked',
			title: localize2('chat.sessionsOrientation.stacked', "Stacked"),
			toggled: ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsOrientation}`, 'stacked'),
			precondition: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsEnabled}`, true), ChatViewSessionsLayoutConfigurable),
			menu: {
				id: agentSessionsOrientationSubmenu,
				group: 'navigation',
				order: 2
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);

		await commandService.executeCommand(HideAgentSessionsSidebar.ID);
	}
}

export class SetAgentSessionsOrientationSideBySideAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.chat.setAgentSessionsOrientationSideBySide',
			title: localize2('chat.sessionsOrientation.sideBySide', "Side by Side"),
			toggled: ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsOrientation}`, 'sideBySide'),
			precondition: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsEnabled}`, true), ChatViewSessionsLayoutConfigurable),
			menu: {
				id: agentSessionsOrientationSubmenu,
				group: 'navigation',
				order: 1
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);

		await commandService.executeCommand(ShowAgentSessionsSidebar.ID);
	}
}

abstract class BaseArchiveAllAgentSessionsAction extends Action2 {

	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archiveAll;
		super({
			id: 'workbench.action.chat.archiveAllAgentSessions',
			title: action.title,
			icon: action.icon,
			precondition: ChatContextKeys.enabled,
			category: AGENT_SESSIONS_CATEGORY,
			f1: true,
		});
	}
	async run(accessor: ServicesAccessor) {
		const agentSessionsService = accessor.get(IAgentSessionsService);
		const dialogService = accessor.get(IDialogService);

		const sessionsToArchive = agentSessionsService.model.sessions.filter(session => !session.isArchived());
		if (sessionsToArchive.length === 0) {
			return;
		}

		const confirmed = await dialogService.confirm({
			message: this.wording === ChatSessionArchiveActionWording.MarkAsDone
				? sessionsToArchive.length === 1
					? localize('markAllSessionsDone.confirmSingle', "Are you sure you want to mark 1 agent session as done?")
					: localize('markAllSessionsDone.confirm', "Are you sure you want to mark {0} agent sessions as done?", sessionsToArchive.length)
				: sessionsToArchive.length === 1
					? localize('archiveAllSessions.confirmSingle', "Are you sure you want to archive 1 agent session?")
					: localize('archiveAllSessions.confirm', "Are you sure you want to archive {0} agent sessions?", sessionsToArchive.length),
			detail: this.wording === ChatSessionArchiveActionWording.MarkAsDone
				? localize('markAllSessionsDone.detail', "You can restore sessions later if needed from the sessions view.")
				: localize('archiveAllSessions.detail', "You can unarchive sessions later if needed from the sessions view."),
			primaryButton: getChatSessionArchiveActionPresentation(this.wording).archiveAll.title.value
		});

		if (!confirmed.confirmed) {
			return;
		}

		for (const session of sessionsToArchive) {
			session.setArchived(true);
		}
	}
}

export class ArchiveAllAgentSessionsAction extends BaseArchiveAllAgentSessionsAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

export class MarkAllAgentSessionsDoneAction extends BaseArchiveAllAgentSessionsAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

export class MarkAllAgentSessionsReadAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.chat.markAllAgentSessionsRead',
			title: localize2('markAllRead.label', "Mark All as Read"),
			precondition: ChatContextKeys.enabled,
			category: AGENT_SESSIONS_CATEGORY,
			f1: true,
			menu: [{
				id: MenuId.AgentSessionsContext,
				group: '0_read',
				order: 2,
				when: ChatContextKeys.isArchivedAgentSession.negate() // no read state for archived sessions
			}, {
				// The Agents window registers its own entry on this menu.
				id: MenuId.SessionItemContextMenu,
				group: '1_state',
				order: 5,
				when: IsSessionsWindowContext.negate()
			}]
		});
	}
	async run(accessor: ServicesAccessor, context?: IMarshalledAgentSessionContext) {
		const agentSessionsService = accessor.get(IAgentSessionsService);

		const sessions = isMarshalledAgentSessionContext(context) && context.showAutomationRuns
			? agentSessionsService.model.sessionsIncludingAutomationRuns ?? agentSessionsService.model.sessions
			: agentSessionsService.model.sessions;
		const sessionsToMarkRead = sessions.filter(session => !session.isArchived() && !session.isRead());
		if (sessionsToMarkRead.length === 0) {
			return;
		}

		for (const session of sessionsToMarkRead) {
			session.setRead(true);
		}
	}
}

const ConfirmArchiveStorageKey = 'chat.sessions.confirmArchive';

abstract class BaseArchiveAgentSessionSectionAction extends Action2 {

	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archiveAll;
		super({
			id: 'agentSessionSection.archive',
			title: action.title,
			icon: action.icon,
			menu: [{
				id: MenuId.AgentSessionSectionToolbar,
				group: 'navigation',
				order: 1,
				when: ChatContextKeys.agentSessionSection.notEqualsTo(AgentSessionSection.Archived),
			}, {
				id: MenuId.AgentSessionSectionContext,
				group: '1_edit',
				order: 2,
				when: ChatContextKeys.agentSessionSection.notEqualsTo(AgentSessionSection.Archived),
			}]
		});
	}

	async run(accessor: ServicesAccessor, context?: IAgentSessionSection): Promise<void> {
		if (!context || !isAgentSessionSection(context)) {
			return;
		}

		const dialogService = accessor.get(IDialogService);
		const storageService = accessor.get(IStorageService);

		const skipConfirmation = storageService.getBoolean(ConfirmArchiveStorageKey, StorageScope.PROFILE, false);
		if (!skipConfirmation) {
			const confirmed = await dialogService.confirm({
				message: this.wording === ChatSessionArchiveActionWording.MarkAsDone
					? context.sessions.length === 1
						? localize('markSectionSessionsDone.confirmSingle', "Are you sure you want to mark 1 agent session from '{0}' as done?", context.label)
						: localize('markSectionSessionsDone.confirm', "Are you sure you want to mark {0} agent sessions from '{1}' as done?", context.sessions.length, context.label)
					: context.sessions.length === 1
						? localize('archiveSectionSessions.confirmSingle', "Are you sure you want to archive 1 agent session from '{0}'?", context.label)
						: localize('archiveSectionSessions.confirm', "Are you sure you want to archive {0} agent sessions from '{1}'?", context.sessions.length, context.label),
				detail: this.wording === ChatSessionArchiveActionWording.MarkAsDone
					? localize('markSectionSessionsDone.detail', "You can restore sessions later if needed from the sessions view.")
					: localize('archiveSectionSessions.detail', "You can unarchive sessions later if needed from the sessions view."),
				primaryButton: getChatSessionArchiveActionPresentation(this.wording).archiveAll.title.value,
				checkbox: {
					label: localize('doNotAskAgain', "Do not ask me again")
				}
			});

			if (!confirmed.confirmed) {
				return;
			}

			if (confirmed.checkboxChecked) {
				storageService.store(ConfirmArchiveStorageKey, true, StorageScope.PROFILE, StorageTarget.USER);
			}
		}

		for (const session of context.sessions) {
			session.setArchived(true);
		}
	}
}

export class ArchiveAgentSessionSectionAction extends BaseArchiveAgentSessionSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

export class MarkAgentSessionSectionDoneAction extends BaseArchiveAgentSessionSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

abstract class BaseUnarchiveAgentSessionSectionAction extends Action2 {

	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).unarchiveAll;
		super({
			id: 'agentSessionSection.unarchive',
			title: action.title,
			icon: action.icon,
			menu: [{
				id: MenuId.AgentSessionSectionToolbar,
				group: 'navigation',
				order: 1,
				when: ChatContextKeys.agentSessionSection.isEqualTo(AgentSessionSection.Archived),
			}, {
				id: MenuId.AgentSessionSectionContext,
				group: '1_edit',
				order: 2,
				when: ChatContextKeys.agentSessionSection.isEqualTo(AgentSessionSection.Archived),
			}]
		});
	}

	async run(accessor: ServicesAccessor, context?: IAgentSessionSection): Promise<void> {
		if (!context || !isAgentSessionSection(context)) {
			return;
		}

		const dialogService = accessor.get(IDialogService);
		const storageService = accessor.get(IStorageService);

		if (context.sessions.length > 1) {
			const skipConfirmation = storageService.getBoolean(ConfirmArchiveStorageKey, StorageScope.PROFILE, false);
			if (!skipConfirmation) {
				const confirmed = await dialogService.confirm({
					message: this.wording === ChatSessionArchiveActionWording.MarkAsDone
						? localize('restoreSectionSessions.confirm', "Are you sure you want to restore {0} agent sessions?", context.sessions.length)
						: localize('unarchiveSectionSessions.confirm', "Are you sure you want to unarchive {0} agent sessions?", context.sessions.length),
					primaryButton: getChatSessionArchiveActionPresentation(this.wording).unarchiveAll.title.value,
					checkbox: {
						label: localize('doNotAskAgain', "Do not ask me again")
					}
				});

				if (!confirmed.confirmed) {
					return;
				}

				if (confirmed.checkboxChecked) {
					storageService.store(ConfirmArchiveStorageKey, true, StorageScope.PROFILE, StorageTarget.USER);
				}
			}
		}

		for (const session of context.sessions) {
			session.setArchived(false);
		}
	}
}

export class UnarchiveAgentSessionSectionAction extends BaseUnarchiveAgentSessionSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

export class RestoreAgentSessionSectionAction extends BaseUnarchiveAgentSessionSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

export class MarkAgentSessionSectionReadAction extends Action2 {

	constructor() {
		super({
			id: 'agentSessionSection.markRead',
			title: localize2('markSectionRead', "Mark All as Read"),
			menu: [{
				id: MenuId.AgentSessionSectionContext,
				group: '1_edit',
				order: 1,
				when: ChatContextKeys.agentSessionSection.notEqualsTo(AgentSessionSection.Archived),
			}]
		});
	}

	async run(accessor: ServicesAccessor, context?: IAgentSessionSection): Promise<void> {
		if (!context || !isAgentSessionSection(context)) {
			return;
		}

		for (const session of context.sessions) {
			session.setRead(true);
		}
	}
}

export class CollapseAllAgentSessionSectionsAction extends Action2 {

	constructor() {
		super({
			id: 'agentSessionSection.collapseAll',
			title: localize2('collapseAll', "Collapse All"),
			menu: [{
				id: MenuId.AgentSessionSectionContext,
				group: '2_collapse',
				order: 1,
			}]
		});
	}

	async run(accessor: ServicesAccessor, _section: unknown, control?: IAgentSessionsControl): Promise<void> {
		control?.collapseAllSections();
	}
}

//#endregion

//#region Session Actions

export class OpenAgentSessionCustomizationsAction extends Action2 {
	constructor() {
		super({
			id: 'agentSession.openCustomizations',
			title: localize2('openSessionCustomizations', "Open Customizations"),
			icon: Codicon.extensions,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.hasMultipleAgentSessionsSelected.negate()),
			menu: [{
				id: MenuId.AgentSessionsContext,
				group: 'navigation',
				order: 6,
				when: ChatContextKeys.enabled,
			}],
		});
	}

	run(accessor: ServicesAccessor, context?: IAgentSession | IMarshalledAgentSessionContext | readonly { readonly resource: URI }[]): Promise<void> {
		return openAgentSessionCustomizations(accessor.get(ICommandService), context);
	}
}

/**
 * Open Customizations for the shared sessions list. It is a separate command
 * because its enablement must follow the shared list's own selection key, not
 * the legacy Chat view key that the shared list can inherit from its parent.
 */
export class OpenSessionsListItemCustomizationsAction extends Action2 {
	constructor() {
		super({
			id: 'agentSession.openCustomizations.sessionsList',
			title: localize2('openSessionCustomizations', "Open Customizations"),
			icon: Codicon.extensions,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.not('sessionItem.isMultiSelection')),
			menu: [{
				// The Agents window registers its own entry on this menu.
				id: MenuId.SessionItemContextMenu,
				group: 'navigation',
				order: 6,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.enabled),
			}],
		});
	}

	run(accessor: ServicesAccessor, context?: readonly { readonly resource: URI }[]): Promise<void> {
		return openAgentSessionCustomizations(accessor.get(ICommandService), context);
	}
}

async function openAgentSessionCustomizations(commandService: ICommandService, context?: IAgentSession | IMarshalledAgentSessionContext | readonly { readonly resource: URI }[]): Promise<void> {
	const sessions = Array.isArray(context) ? context as readonly { readonly resource: URI }[] : isMarshalledAgentSessionContext(context) ? context.sessions ?? [context.session] : context ? [context as IAgentSession] : [];
	if (sessions.length !== 1) {
		throw new Error(localize('openSessionCustomizations.selectSingleSession', "Select a single session to open its customizations."));
	}
	await commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, { sessionResource: sessions[0].resource });
}

abstract class BaseAgentSessionAction extends Action2 {

	protected readonly supportsChildSessions: boolean = false;
	protected readonly supportsMultiSelection: boolean = false;

	async run(accessor: ServicesAccessor, sessionContext?: IAgentSession | IMarshalledAgentSessionContext | readonly { readonly resource: URI }[]): Promise<void> {
		const agentSessionsService = accessor.get(IAgentSessionsService);
		const viewsService = accessor.get(IViewsService);

		// The shared sessions list menu passes the selected sessions as an array.
		const context = toAgentSessionContext(sessionContext, resource => agentSessionsService.getSession(resource));
		if (Array.isArray(sessionContext) && !context) {
			return;
		}

		let sessions: IAgentSession[] = [];
		if (isMarshalledAgentSessionContext(context)) {
			sessions = coalesce((context.sessions ?? [context.session]).map(session => agentSessionsService.getSession(session.resource)));
		} else if (context) {
			sessions = [context];
		}

		if (sessions.length === 0) {
			const chatView = viewsService.getActiveViewWithId<ChatViewPane>(ChatViewId);
			const focused = chatView?.getFocusedSessions().at(0);
			if (focused) {
				const selected = this.supportsMultiSelection ? chatView?.agentSessionsControl?.getSelectedSessions() : undefined;
				sessions = selected?.includes(focused)
					? selected.filter(session => isAgentSessionChild(session) === isAgentSessionChild(focused))
					: [focused];
			}
		}

		if (!this.supportsChildSessions) {
			sessions = sessions.filter(session => !isAgentSessionChild(session));
		}

		if (sessions.length > 0) {
			await this.runWithSessions(sessions, accessor);
		}
	}

	abstract runWithSessions(sessions: IAgentSession[], accessor: ServicesAccessor): Promise<void> | void;
}

export class MarkAgentSessionUnreadAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions = true;
	protected override readonly supportsMultiSelection = true;

	constructor() {
		super({
			id: AGENT_SESSION_MARK_UNREAD_ACTION_ID,
			title: localize2('markUnread', "Mark as Unread"),
			keybinding: {
				primary: KeyMod.Shift | KeyCode.KeyU,
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.agentSessionsViewerFocused, WorkbenchListFocusContextKey),
			},
			menu: {
				id: MenuId.AgentSessionsContext,
				group: '0_read',
				order: 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.isReadAgentSession,
					ChatContextKeys.isArchivedAgentSession.negate() // no read state for archived sessions
				),
			}
		});
	}

	runWithSessions(sessions: IAgentSession[]): void {
		for (const session of sessions) {
			session.setRead(false);
		}
	}
}

export class MarkAgentSessionReadAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions = true;
	protected override readonly supportsMultiSelection = true;

	constructor() {
		super({
			id: AGENT_SESSION_MARK_READ_ACTION_ID,
			title: localize2('markRead', "Mark as Read"),
			keybinding: {
				primary: KeyMod.Shift | KeyCode.KeyI,
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.agentSessionsViewerFocused, WorkbenchListFocusContextKey),
			},
			menu: {
				id: MenuId.AgentSessionsContext,
				group: '0_read',
				order: 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.isReadAgentSession.negate(),
					ChatContextKeys.isArchivedAgentSession.negate() // no read state for archived sessions
				),
			}
		});
	}

	runWithSessions(sessions: IAgentSession[]): void {
		for (const session of sessions) {
			session.setRead(true);
		}
	}
}

abstract class BaseArchiveAgentSessionAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions = true;
	protected override readonly supportsMultiSelection = true;

	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archive;
		super({
			id: 'agentSession.archive',
			title: action.title,
			icon: action.icon,
			keybinding: {
				primary: KeyCode.Delete,
				mac: { primary: KeyMod.CtrlCmd | KeyCode.Backspace },
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.agentSessionsViewerFocused,
					ContextKeyExpr.or(ChatContextKeys.isAgentSessionChild.negate(), ChatContextKeys.agentSessionChildCanArchive),
					ChatContextKeys.isArchivedAgentSession.negate()
				)
			},
			menu: [{
				id: MenuId.AgentSessionItemToolbar,
				group: 'navigation',
				order: 1,
				when: ChatContextKeys.isArchivedAgentSession.negate(),
			}, {
				id: MenuId.AgentSessionsContext,
				group: '1_edit',
				order: 2,
				when: ChatContextKeys.isArchivedAgentSession.negate()
			}, ...[AgentSessionChatContextMenu, AgentSessionChatToolbar].map(id => ({
				id,
				group: id === AgentSessionChatToolbar ? 'navigation' : '1_state',
				order: 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.agentSessionChildCanArchive, ChatContextKeys.isArchivedAgentSession.negate()),
			}))]
		});
	}

	async runWithSessions(sessions: IAgentSession[], accessor: ServicesAccessor): Promise<void> {
		// Archive all sessions
		for (const session of sessions) {
			if (isAgentSessionChild(session) && session.canArchive !== true) {
				continue;
			}
			const chatService = accessor.get(IChatService);
			const dialogService = accessor.get(IDialogService);
			const chatModel = chatService.getSession(session.resource);
			if (chatModel && !await showClearEditingSessionConfirmation(chatModel, dialogService, {
				isArchiveAction: true,
				titleOverride: this.wording === ChatSessionArchiveActionWording.MarkAsDone
					? localize('markSessionDone', "Mark chat as done with pending edits?")
					: localize('archiveSession', "Archive chat with pending edits?"),
				messageOverride: localize('archiveSessionDescription', "You have pending changes in this chat session.")
			})) {
				return;
			}

			session.setArchived(true);
		}
	}
}

export class ArchiveAgentSessionAction extends BaseArchiveAgentSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

export class MarkAgentSessionDoneAction extends BaseArchiveAgentSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

abstract class BaseUnarchiveAgentSessionAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions = true;
	protected override readonly supportsMultiSelection = true;

	constructor(wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).unarchive;
		super({
			id: 'agentSession.unarchive',
			title: action.title,
			icon: action.icon,
			keybinding: {
				primary: KeyMod.Shift | KeyCode.Delete,
				mac: {
					primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Backspace,
				},
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.agentSessionsViewerFocused,
					ContextKeyExpr.or(ChatContextKeys.isAgentSessionChild.negate(), ChatContextKeys.agentSessionChildCanArchive),
					ChatContextKeys.isArchivedAgentSession
				)
			},
			menu: [{
				id: MenuId.AgentSessionItemToolbar,
				group: 'navigation',
				order: 1,
				when: ChatContextKeys.isArchivedAgentSession,
			}, {
				id: MenuId.AgentSessionsContext,
				group: '1_edit',
				order: 2,
				when: ChatContextKeys.isArchivedAgentSession,
			}, ...[AgentSessionChatContextMenu, AgentSessionChatToolbar].map(id => ({
				id,
				group: id === AgentSessionChatToolbar ? 'navigation' : '1_state',
				order: 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.agentSessionChildCanArchive, ChatContextKeys.isArchivedAgentSession),
			}))]
		});
	}

	runWithSessions(sessions: IAgentSession[]): void {
		for (const session of sessions) {
			if (!isAgentSessionChild(session) || session.canArchive === true) {
				session.setArchived(false);
			}
		}
	}
}

export class UnarchiveAgentSessionAction extends BaseUnarchiveAgentSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

export class RestoreAgentSessionAction extends BaseUnarchiveAgentSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

export function getAgentSessionArchiveActionConstructors(wording: ChatSessionArchiveActionWording): readonly { new(): Action2 }[] {
	return wording === ChatSessionArchiveActionWording.MarkAsDone
		? [
			MarkAllAgentSessionsDoneAction,
			MarkAgentSessionSectionDoneAction,
			RestoreAgentSessionSectionAction,
			MarkAgentSessionDoneAction,
			RestoreAgentSessionAction,
		]
		: [
			ArchiveAllAgentSessionsAction,
			ArchiveAgentSessionSectionAction,
			UnarchiveAgentSessionSectionAction,
			ArchiveAgentSessionAction,
			UnarchiveAgentSessionAction,
		];
}

export class PinAgentSessionAction extends BaseAgentSessionAction {

	constructor() {
		super({
			id: 'agentSession.pin',
			title: localize2('pin', "Pin"),
			icon: Codicon.pin,
			menu: [{
				id: MenuId.AgentSessionItemToolbar,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(
					ChatContextKeys.isPinnedAgentSession.negate(),
					ChatContextKeys.isArchivedAgentSession.negate()
				),
			}, {
				id: MenuId.AgentSessionsContext,
				group: '0_pin',
				order: 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.isPinnedAgentSession.negate(),
					ChatContextKeys.isArchivedAgentSession.negate()
				),
			}]
		});
	}

	runWithSessions(sessions: IAgentSession[]): void {
		for (const session of sessions) {
			session.setPinned(true);
		}
	}
}

export class UnpinAgentSessionAction extends BaseAgentSessionAction {

	constructor() {
		super({
			id: 'agentSession.unpin',
			title: localize2('unpin', "Unpin"),
			icon: Codicon.pinned,
			menu: [{
				id: MenuId.AgentSessionItemToolbar,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(
					ChatContextKeys.isPinnedAgentSession,
					ChatContextKeys.isArchivedAgentSession.negate()
				),
			}, {
				id: MenuId.AgentSessionsContext,
				group: '0_pin',
				order: 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.isPinnedAgentSession,
					ChatContextKeys.isArchivedAgentSession.negate()
				),
			}]
		});
	}

	runWithSessions(sessions: IAgentSession[]): void {
		for (const session of sessions) {
			session.setPinned(false);
		}
	}
}

/**
 * Matches every session type that supports renaming: local sessions and all
 * agent-host session types (`agent-host-*` and `remote-*`).
 */
const renameSupportedSessionTypes = ContextKeyExpr.or(
	ChatContextKeys.agentSessionType.isEqualTo(AgentSessionProviders.Local),
	ChatContextKeyExprs.isAgentHostSessionItem,
);

const renameFocusedChatSessionKeybindingWhen = ContextKeyExpr.and(
	ChatContextKeys.inChatSession,
	ChatContextKeys.inQuickChat.negate(),
	IsSessionsWindowContext.negate(),
	ChatContextKeys.chatSessionSupportsRename,
);

export class RenameAgentSessionAction extends BaseAgentSessionAction {

	constructor() {
		super({
			id: AGENT_SESSION_RENAME_ACTION_ID,
			title: localize2('rename', "Rename..."),
			keybinding: [{
				primary: KeyCode.F2,
				mac: {
					primary: KeyCode.Enter
				},
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(
					ChatContextKeys.agentSessionsViewerFocused,
					ChatContextKeys.isAgentSessionChild.negate(),
					renameSupportedSessionTypes,
					ChatContextKeys.hasMultipleAgentSessionsSelected.negate(),
				),
			}, {
				primary: KeyCode.F2,
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: renameFocusedChatSessionKeybindingWhen,
			}],
			menu: {
				id: MenuId.AgentSessionsContext,
				group: '1_edit',
				order: 3,
				when: ContextKeyExpr.and(
					renameSupportedSessionTypes,
					ChatContextKeys.hasMultipleAgentSessionsSelected.negate(),
				),
			}
		});
	}

	override async run(accessor: ServicesAccessor, context?: IAgentSession | IMarshalledAgentSessionContext): Promise<void> {
		const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
		const viewModel = widget?.viewModel;
		if (!context && widget && viewModel && isAncestorOfActiveElement(widget.domNode)) {
			const sessionType = getChatSessionType(viewModel.sessionResource);
			const isLocalSession = sessionType === AgentSessionProviders.Local;
			if (!isLocalSession && !accessor.get(IChatSessionsService).sessionSupportsRename(viewModel.sessionResource)) {
				return;
			}
			await this.renameSession(viewModel.sessionResource, viewModel.model.title, !isLocalSession, accessor);
			return;
		}

		await super.run(accessor, context);
	}

	async runWithSessions(sessions: IAgentSession[], accessor: ServicesAccessor): Promise<void> {
		const session = sessions.at(0);
		if (!session) {
			return;
		}

		await this.renameSession(session.resource, session.label, isAgentHostAgentSessionItem(session), accessor);
	}

	private async renameSession(sessionResource: URI, currentTitle: string, isContributedSession: boolean, accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const renameTarget = isContributedSession
			? { type: 'contributed' as const, service: accessor.get(IChatSessionsService) }
			: { type: 'local' as const, service: accessor.get(IChatService) };

		const title = await quickInputService.input({ prompt: localize('newChatTitle', "New agent session title"), value: currentTitle });
		if (title) {
			if (renameTarget.type === 'contributed') {
				await renameTarget.service.renameChatSession(sessionResource, title, CancellationToken.None);
			} else {
				renameTarget.service.setChatSessionTitle(sessionResource, title);
			}
		}
	}
}

export class DeleteAgentSessionAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions: boolean = true;

	constructor() {
		super({
			id: AGENT_SESSION_DELETE_ACTION_ID,
			title: localize2('delete', "Delete..."),
			menu: [{
				id: MenuId.AgentSessionsContext,
				group: '1_edit',
				order: 4,
				when: ContextKeyExpr.or(
					ChatContextKeys.agentSessionType.isEqualTo(AgentSessionProviders.Local),
					ChatContextKeyExprs.isAgentHostSessionItem,
				)
			}, {
				id: AgentSessionChatContextMenu,
				group: '1_edit',
				order: 1,
				when: ChatContextKeyExprs.isAgentHostSessionItem,
			}]
		});
	}

	async runWithSessions(sessions: IAgentSession[], accessor: ServicesAccessor): Promise<void> {
		if (sessions.length === 0) {
			return;
		}

		const chatService = accessor.get(IChatService);
		const chatSessionsService = accessor.get(IChatSessionsService);
		const dialogService = accessor.get(IDialogService);
		const widgetService = accessor.get(IChatWidgetService);
		const commandService = accessor.get(ICommandService);

		const confirmed = await dialogService.confirm({
			message: sessions.length === 1
				? localize('deleteSession.confirm', "Are you sure you want to delete this chat session?")
				: localize('deleteSessions.confirm', "Are you sure you want to delete {0} chat sessions?", sessions.length),
			detail: localize('deleteSession.detail', "This action cannot be undone."),
			primaryButton: localize('deleteSession.delete', "Delete")
		});

		if (!confirmed.confirmed) {
			return;
		}

		const deletedSessionIds: string[] = [];

		for (const session of sessions) {
			if (isLocalAgentSessionItem(session)) {
				// Clear chat widget before deletion: local sessions are stored in-process and removal cannot fail.
				await widgetService.getWidgetBySessionResource(session.resource)?.clear();

				// Remove from storage
				await chatService.removeHistoryEntry(session.resource);

				// Track session ID for cloud cleanup
				const sessionId = LocalChatSessionUri.parseLocalSessionId(session.resource);
				if (sessionId) {
					deletedSessionIds.push(sessionId);
				}
			} else if (isAgentHostAgentSessionItem(session)) {
				// Delegate to the agent host session controller, which disposes the backend session and removes
				// the item from the sidebar. Only clear the chat widget after a successful delete so that a
				// failure (and the resulting error dialog) leaves the user on the still-existing session.
				try {
					await chatSessionsService.deleteChatSessionItem(session.resource, CancellationToken.None);
					await widgetService.getWidgetBySessionResource(session.resource)?.clear();
				} catch (err) {
					dialogService.error(localize('deleteSession.error', "Failed to delete chat session: {0}", toErrorMessage(err)));
				}
			}
		}

		// Notify extensions to clean up cloud data (best effort)
		if (deletedSessionIds.length > 0) {
			commandService.executeCommand('github.copilot.sessionSync.deleteSessionFromCloud', deletedSessionIds).catch(() => { /* best effort */ });
		}
	}
}

export class DeleteAllLocalSessionsAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.chat.clearHistory',
			title: localize2('agentSessions.deleteAll', "Delete All Local Workspace Chat Sessions"),
			precondition: ChatContextKeys.enabled,
			category: AGENT_SESSIONS_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const chatService = accessor.get(IChatService);
		const widgetService = accessor.get(IChatWidgetService);
		const dialogService = accessor.get(IDialogService);
		const agentSessionsService = accessor.get(IAgentSessionsService);

		const localSessionsCount = agentSessionsService.model.sessions.filter(session => isLocalAgentSessionItem(session)).length;
		if (localSessionsCount === 0) {
			return;
		}

		const confirmed = await dialogService.confirm({
			message: localSessionsCount === 1
				? localize('deleteAllChats.confirmSingle', "Are you sure you want to delete 1 local workspace chat session?")
				: localize('deleteAllChats.confirm', "Are you sure you want to delete {0} local workspace chat sessions?", localSessionsCount),
			detail: localize('deleteAllChats.detail', "This action cannot be undone."),
			primaryButton: localize('deleteAllChats.button', "Delete All")
		});

		if (!confirmed.confirmed) {
			return;
		}

		// Clear all chat widgets
		await Promise.all(widgetService.getAllWidgets().map(widget => widget.clear()));

		// Remove from storage
		await chatService.clearAllHistoryEntries();
	}
}

abstract class BaseOpenAgentSessionAction extends BaseAgentSessionAction {

	protected override readonly supportsChildSessions: boolean = true;

	async runWithSessions(sessions: IAgentSession[], accessor: ServicesAccessor): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);

		for (const session of sessions) {
			await this.openChatInTargetGroup(chatWidgetService, session.resource);
		}
	}

	/** Opens the chat using this action's editor target and options. */
	protected async openChatInTargetGroup(chatWidgetService: IChatWidgetService, resource: URI): Promise<void> {
		await chatWidgetService.openSession(resource, this.getTargetGroup(), {
			...this.getOptions(),
			pinned: true
		});
	}

	protected abstract getTargetGroup(): PreferredGroup;

	protected abstract getOptions(): IChatEditorOptions;
}

export class OpenAgentSessionInEditorGroupAction extends BaseOpenAgentSessionAction {

	static readonly id = 'workbench.action.chat.openSessionInEditorGroup';

	constructor() {
		super({
			id: OpenAgentSessionInEditorGroupAction.id,
			title: localize2('chat.openSessionInEditorGroup.label', "Open as Editor"),
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Enter,
				mac: {
					primary: KeyMod.WinCtrl | KeyCode.Enter
				},
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(ChatContextKeys.agentSessionsViewerFocused, IsSessionsWindowContext.negate()),
			},
			menu: [{
				id: MenuId.AgentSessionsContext,
				when: IsSessionsWindowContext.negate(),
				order: 1,
				group: 'navigation'
			}, {
				id: AgentSessionChatContextMenu,
				when: IsSessionsWindowContext.negate(),
				order: 1,
				group: 'navigation'
			}, {
				id: MenuId.SessionItemContextMenu,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.enabled),
				order: 2.1,
				group: 'navigation'
			}]
		});
	}

	protected getTargetGroup(): PreferredGroup {
		return ACTIVE_GROUP;
	}

	protected getOptions(): IChatEditorOptions {
		return {};
	}
}

export class OpenAgentSessionInNewEditorGroupAction extends BaseOpenAgentSessionAction {

	static readonly id = 'workbench.action.chat.openSessionInNewEditorGroup';

	constructor() {
		super({
			id: OpenAgentSessionInNewEditorGroupAction.id,
			title: localize2('chat.openSessionInNewEditorGroup.label', "Open to the Side"),
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Enter,
				mac: {
					primary: KeyMod.WinCtrl | KeyMod.Alt | KeyCode.Enter
				},
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: ContextKeyExpr.and(ChatContextKeys.agentSessionsViewerFocused, IsSessionsWindowContext.negate()),
			},
			menu: [{
				id: MenuId.AgentSessionsContext,
				when: IsSessionsWindowContext.negate(),
				order: 2,
				group: 'navigation'
			}, {
				id: AgentSessionChatContextMenu,
				when: IsSessionsWindowContext.negate(),
				order: 2,
				group: 'navigation'
			}, {
				id: MenuId.SessionItemContextMenu,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.enabled),
				order: 2.2,
				group: 'navigation'
			}]
		});
	}

	protected getTargetGroup(): PreferredGroup {
		return SIDE_GROUP;
	}

	protected getOptions(): IChatEditorOptions {
		return {};
	}
}

export class OpenAgentSessionInNewWindowAction extends BaseOpenAgentSessionAction {

	protected override readonly supportsChildSessions: boolean = false;

	static readonly id = 'workbench.action.chat.openSessionInNewWindow';

	constructor() {
		super({
			id: OpenAgentSessionInNewWindowAction.id,
			title: localize2('chat.openSessionInNewWindow.label', "Open in New Window"),
			menu: [{
				id: MenuId.AgentSessionsContext,
				order: 3,
				group: 'navigation'
			}, {
				// The Agents window opens a chat in a new window from the chat item menu.
				id: MenuId.SessionItemContextMenu,
				when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.enabled),
				order: 2.3,
				group: 'navigation'
			}]
		});
	}

	override async run(accessor: ServicesAccessor, sessionContext?: IAgentSession | IMarshalledAgentSessionContext | readonly { readonly resource: URI }[]): Promise<void> {
		if (!Array.isArray(sessionContext) || !accessor.get(IAgentsModeService).isActive) {
			return super.run(accessor, sessionContext);
		}

		const candidates: readonly { readonly resource: URI }[] = sessionContext;
		if (!this.isSessionsListContext(candidates)) {
			return super.run(accessor, sessionContext);
		}

		const hostService = accessor.get(IHostService);
		const chatWidgetService = accessor.get(IChatWidgetService);
		const agentSessionsService = accessor.get(IAgentSessionsService);
		const fileService = accessor.get(IFileService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const sessions = candidates.filter(session => {
			const legacy = agentSessionsService.getSession(session.resource);
			return legacy && (this.supportsChildSessions || !isAgentSessionChild(legacy));
		});
		const openedTargets: URI[][] = [];
		for (const session of sessions) {
			const workspace = session.workspace.get();
			const workspaceUri = workspace?.workspaceConfig?.uri;
			// Open one window: Agents mode mounts the session's other folders once the session is focused there.
			const firstFolder = workspace?.folders[0]?.workingDirectory;
			const target = workspaceUri?.scheme === Schemas.file ? workspaceUri : firstFolder;
			const resources = target ? [target] : [];
			const toOpen: IWindowOpenable[] = workspaceUri?.scheme === Schemas.file ? [{ workspaceUri }] : resources.map(folderUri => ({ folderUri }));
			const chatResource = session.mainChat.get().resource;
			if (!isSessionCreated(session) || !resources.length || resources.some(resource => resource.scheme !== Schemas.file)) {
				await this.openChatInTargetGroup(chatWidgetService, chatResource);
				continue;
			}
			if (openedTargets.some(target => target.length === resources.length && target.every((resource, index) => extUri.isEqual(resource, resources[index])))) {
				continue;
			}
			let missing = false;
			try {
				await Promise.all(resources.map(resource => fileService.resolve(resource)));
			} catch (error) {
				if (!(error instanceof FileOperationError) || error.fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) {
					throw error;
				}
				missing = true;
			}
			// A folder or workspace opens in at most one window: when one already has it, the main process reveals
			// that window instead of creating a new one, so keep the session in the auxiliary chat window instead.
			const windows = await hostService.getWindows({ includeAuxiliaryWindows: false });
			const alreadyOpen = resources.length === 1 && windows.some(window => {
				const uri = isWorkspaceIdentifier(window.workspace) ? window.workspace.configPath : isSingleFolderWorkspaceIdentifier(window.workspace) ? window.workspace.uri : undefined;
				return extUri.isEqual(uri, resources[0]);
			});
			if (missing || alreadyOpen) {
				await this.openChatInTargetGroup(chatWidgetService, chatResource);
				continue;
			}
			await hostService.openWindow(toOpen, { forceNewWindow: true, startInAgentsMode: true, chatSessionToOpen: session.resource });
			openedTargets.push(resources);
		}
	}

	private isSessionsListContext(context: readonly { readonly resource: URI }[]): context is readonly ISession[] {
		return context.every(candidate => 'sessionId' in candidate && typeof candidate.sessionId === 'string');
	}

	protected getTargetGroup(): PreferredGroup {
		return AUX_WINDOW_GROUP;
	}

	protected getOptions(): IChatEditorOptions {
		return {
			auxiliary: { compact: true, bounds: { width: 800, height: 640 } }
		};
	}
}

//#endregion

//#region Agent Sessions Sidebar

export class RefreshAgentSessionsViewerAction extends Action2 {

	constructor() {
		super({
			id: 'agentSessionsViewer.refresh',
			title: localize2('refresh', "Refresh Agent Sessions"),
			icon: Codicon.refresh,
			menu: {
				id: MenuId.AgentSessionsToolbar,
				group: 'navigation',
				order: 1,
			},
		});
	}

	override run(accessor: ServicesAccessor, agentSessionsControl?: IAgentSessionsControl) {
		const control = agentSessionsControl ?? accessor.get(IViewsService).getActiveViewWithId<ChatViewPane>(ChatViewId)?.agentSessionsControl;
		if (control) {
			control.refresh();
		} else {
			accessor.get(ICommandService).executeCommand('sessionsViewPane.refresh');
		}
	}
}

export class FindAgentSessionInViewerAction extends Action2 {

	constructor() {
		super({
			id: 'agentSessionsViewer.find',
			title: localize2('find', "Find Agent Session"),
			icon: Codicon.search,
			menu: {
				id: MenuId.AgentSessionsToolbar,
				group: 'navigation',
				order: 2,
			}
		});
	}

	override run(accessor: ServicesAccessor, agentSessionsControl?: IAgentSessionsControl) {
		const control = agentSessionsControl ?? accessor.get(IViewsService).getActiveViewWithId<ChatViewPane>(ChatViewId)?.agentSessionsControl;
		if (control) {
			return control.openFind();
		} else {
			return accessor.get(ICommandService).executeCommand('sessionsViewPane.find');
		}
	}
}

abstract class UpdateChatViewWidthAction extends Action2 {

	async run(accessor: ServicesAccessor): Promise<void> {
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const viewDescriptorService = accessor.get(IViewDescriptorService);
		const configurationService = accessor.get(IConfigurationService);
		const viewsService = accessor.get(IViewsService);
		const paneCompositeService = accessor.get(IPaneCompositePartService);

		const chatLocation = viewDescriptorService.getViewLocationById(ChatViewId);
		if (typeof chatLocation !== 'number') {
			return; // we need a view location
		}

		// Determine if we can resize the view: this is not possible
		// for when the chat view is in the panel at the top or bottom
		const panelPosition = layoutService.getPanelPosition();
		const canResizeView = chatLocation !== ViewContainerLocation.Panel || (panelPosition === Position.LEFT || panelPosition === Position.RIGHT);

		// Update configuration if needed
		const chatViewSessionsEnabled = configurationService.getValue<boolean>(ChatConfiguration.ChatViewSessionsEnabled);
		if (!chatViewSessionsEnabled) {
			await configurationService.updateValue(ChatConfiguration.ChatViewSessionsEnabled, true);
		}

		let chatView = viewsService.getActiveViewWithId<ChatViewPane>(ChatViewId);
		if (!chatView) {
			chatView = await viewsService.openView<ChatViewPane>(ChatViewId, false);
		}
		if (!chatView) {
			return; // we need the chat view
		}

		const configuredOrientation = configurationService.getValue<'stacked' | 'sideBySide' | unknown>(ChatConfiguration.ChatViewSessionsOrientation);
		let validatedConfiguredOrientation: 'stacked' | 'sideBySide';
		if (configuredOrientation === 'stacked' || configuredOrientation === 'sideBySide') {
			validatedConfiguredOrientation = configuredOrientation;
		} else {
			validatedConfiguredOrientation = 'sideBySide'; // default
		}

		const newOrientation = this.getOrientation();
		const lastWidthForOrientation = chatView?.getLastDimensions(newOrientation)?.width;
		const currentBodyWidth = chatView.getLastDimensions(chatView.getSessionsViewerOrientation())?.width; // the latest layout, before the orientation changes

		if ((!canResizeView || validatedConfiguredOrientation === 'sideBySide') && newOrientation === AgentSessionsViewerOrientation.Stacked) {
			chatView.updateConfiguredSessionsViewerOrientation('stacked');
		} else if ((!canResizeView || validatedConfiguredOrientation === 'stacked') && newOrientation === AgentSessionsViewerOrientation.SideBySide) {
			chatView.updateConfiguredSessionsViewerOrientation('sideBySide');
		}

		if (!canResizeView) {
			return; // location does not allow for resize (panel top or bottom)
		}

		const part = paneCompositeService.getPartId(chatLocation);
		let currentSize = layoutService.getSize(part);

		// The part is wider than the Chat view's body by its chrome, such as its margins and border: the Chat view shows
		// side by side only once its body is wide enough
		const chrome = currentBodyWidth !== undefined ? Math.max(0, currentSize.width - currentBodyWidth) : 1; // without a measure, a possible theme border

		const chatViewDefaultWidth = 300;
		const sessionsViewDefaultWidth = chatViewDefaultWidth;
		const sideBySideMinWidth = chatViewDefaultWidth + sessionsViewDefaultWidth + chrome;

		if (
			(newOrientation === AgentSessionsViewerOrientation.SideBySide && currentSize.width >= sideBySideMinWidth) ||													// already wide enough to show side by side
			(newOrientation === AgentSessionsViewerOrientation.Stacked && chatLocation === ViewContainerLocation.AuxiliaryBar && layoutService.isAuxiliaryBarMaximized()) 	// try to not leave maximized state if maximized
		) {
			return;
		}

		// Leave maximized state if applicable
		if (chatLocation === ViewContainerLocation.AuxiliaryBar) {
			layoutService.setAuxiliaryBarMaximized(false);
			currentSize = layoutService.getSize(part);
		}

		// Figure out the right new width
		let newWidth: number;
		if (newOrientation === AgentSessionsViewerOrientation.SideBySide) {
			newWidth = Math.max(sideBySideMinWidth, lastWidthForOrientation || Math.round(layoutService.mainContainerDimension.width / 2));
		} else {
			newWidth = lastWidthForOrientation || Math.max(chatViewDefaultWidth, currentSize.width - sessionsViewDefaultWidth);
		}

		// Apply the new width
		layoutService.setSize(part, { width: newWidth, height: currentSize.height });

		// If we figure out that the width was not applied due to constraints (such as window dimensions),
		// we maximize the auxiliary bar to ensure the side by side experience is optimal
		const actualSize = layoutService.getSize(part);
		if (
			chatLocation === ViewContainerLocation.AuxiliaryBar &&			// only applicable for auxiliary bar
			newOrientation === AgentSessionsViewerOrientation.SideBySide &&	// only applicable when going to side by side
			actualSize.width < sideBySideMinWidth							// width is still not enough for side by side
		) {
			layoutService.setAuxiliaryBarMaximized(true);
		}
	}

	abstract getOrientation(): AgentSessionsViewerOrientation;
}

export class ShowAgentSessionsSidebar extends UpdateChatViewWidthAction {

	static readonly ID = 'agentSessions.showAgentSessionsSidebar';
	static readonly TITLE = localize2('showAgentSessionsSidebar', "Show Agent Sessions Sidebar");

	constructor() {
		super({
			id: ShowAgentSessionsSidebar.ID,
			title: ShowAgentSessionsSidebar.TITLE,
			precondition: ContextKeyExpr.and(
				ChatContextKeys.enabled,
				ChatContextKeys.agentSessionsViewerOrientation.isEqualTo(AgentSessionsViewerOrientation.Stacked),
				ChatViewSessionsLayoutConfigurable,
			),
			f1: true,
			category: AGENT_SESSIONS_CATEGORY,
		});
	}

	override getOrientation(): AgentSessionsViewerOrientation {
		return AgentSessionsViewerOrientation.SideBySide;
	}
}

export class HideAgentSessionsSidebar extends UpdateChatViewWidthAction {

	static readonly ID = 'agentSessions.hideAgentSessionsSidebar';
	static readonly TITLE = localize2('hideAgentSessionsSidebar', "Hide Agent Sessions Sidebar");

	constructor() {
		super({
			id: HideAgentSessionsSidebar.ID,
			title: HideAgentSessionsSidebar.TITLE,
			precondition: ContextKeyExpr.and(
				ChatContextKeys.enabled,
				ChatContextKeys.agentSessionsViewerOrientation.isEqualTo(AgentSessionsViewerOrientation.SideBySide),
				ChatViewSessionsLayoutConfigurable,
			),
			f1: true,
			category: AGENT_SESSIONS_CATEGORY,
		});
	}

	override getOrientation(): AgentSessionsViewerOrientation {
		return AgentSessionsViewerOrientation.Stacked;
	}
}

export class ToggleAgentSessionsSidebar extends Action2 {

	static readonly ID = 'agentSessions.toggleAgentSessionsSidebar';
	static readonly TITLE = localize2('toggleAgentSessionsSidebar', "Toggle Agent Sessions Sidebar");

	constructor() {
		super({
			id: ToggleAgentSessionsSidebar.ID,
			title: ToggleAgentSessionsSidebar.TITLE,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatViewSessionsLayoutConfigurable),
			f1: true,
			category: AGENT_SESSIONS_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const viewsService = accessor.get(IViewsService);

		const chatView = viewsService.getActiveViewWithId<ChatViewPane>(ChatViewId);
		const currentOrientation = chatView?.getSessionsViewerOrientation();

		if (currentOrientation === AgentSessionsViewerOrientation.SideBySide) {
			await commandService.executeCommand(HideAgentSessionsSidebar.ID);
		} else {
			await commandService.executeCommand(ShowAgentSessionsSidebar.ID);
		}
	}
}

export class FocusAgentSessionsAction extends Action2 {

	static readonly id = 'workbench.action.chat.focusAgentSessionsViewer';

	constructor() {
		super({
			id: FocusAgentSessionsAction.id,
			title: localize2('chat.focusAgentSessionsViewer.label', "Focus Agent Sessions"),
			precondition: ContextKeyExpr.and(
				ChatContextKeys.enabled,
				ContextKeyExpr.equals(`config.${ChatConfiguration.ChatViewSessionsEnabled}`, true),
				ChatContextKeys.agentsViewActive.negate(),
			),
			category: AGENT_SESSIONS_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const configurationService = accessor.get(IConfigurationService);
		const commandService = accessor.get(ICommandService);

		const chatView = await viewsService.openView<ChatViewPane>(ChatViewId, true);
		const focused = chatView?.focusSessions();
		if (focused) {
			return;
		}

		const configuredSessionsViewerOrientation = configurationService.getValue<'stacked' | 'sideBySide' | unknown>(ChatConfiguration.ChatViewSessionsOrientation);
		if (configuredSessionsViewerOrientation === 'stacked') {
			await commandService.executeCommand(ACTION_ID_NEW_CHAT);
		} else {
			await commandService.executeCommand(ShowAgentSessionsSidebar.ID);
		}

		chatView?.focusSessions();
	}
}

//#endregion
