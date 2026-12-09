/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { coalesce } from '../../../../../base/common/arrays.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { hasKey } from '../../../../../base/common/types.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { WorkbenchListFocusContextKey } from '../../../../../platform/list/browser/listService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatEntitlementContextKeys } from '../../../../services/chat/common/chatEntitlementService.js';
import { IsSessionsWindowContext, WorkbenchModeContext, WorkbenchScopeContext } from '../../../../common/contextkeys.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { SessionsCategories } from '../../common/categories.js';
import { AutomationSessionsListMode, SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING } from '../../common/sessionConfig.js';
import { ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID, ARCHIVE_CHAT_COMMAND_ID, ARCHIVE_SESSION_COMMAND_ID, ARCHIVE_SESSION_GROUP_COMMAND_ID, ARCHIVE_SESSIONS_WITH_UNDO_COMMAND_ID, DELETE_SESSION_GROUP_WITH_UNDO_COMMAND_ID, HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID, HOLD_INBOX_SESSION_COMMAND_ID, MARK_SESSION_READ_COMMAND_ID, OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID, MARK_SESSION_UNREAD_COMMAND_ID, RENAME_SESSION_COMMAND_ID, RESUME_INBOX_SESSION_COMMAND_ID, SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID, SHOW_SESSION_APPLICATION_FILTERS_COMMAND_ID, UNARCHIVE_CHAT_COMMAND_ID, UNARCHIVE_SESSION_COMMAND_ID } from '../../common/sessionCommands.js';
import { IsPhoneLayoutContext, SessionSupportsDeleteContext, SessionSupportsRenameContext, SessionActiveChatCanArchiveContext, SessionActiveChatIsUntitledContext, SessionHeaderTargetsChatContext, SessionIsArchivedContext, SessionIsCreatedContext, SessionIsReadContext, SessionItemIsHighPriorityContext, SessionItemIsMultiSelectionContext, SessionsListPromoteNewChatActionContext, SessionWorkspacesEnabledContext } from '../../common/contextkeys.js';
import { canStartNewSessionLike, getNewSessionSources, getSessionListChats, getSessionSectionType, GROUPS_SECTION_ID, isAutomationSession, SessionsListNestedStatusEnabledContext, WORKSPACES_SECTION_ID } from './sessionsListHelpers.js';
import { SessionItemInboxStateContext, SessionItemCanAcknowledgeContext, SessionItemCanMergePullRequestContext, SessionItemCanImportContext, SessionItemContextMenuId, SessionItemHasPinnedCanvasContext, SessionItemIsAutomationContext, SessionItemIsInSessionsListContext, SessionItemOrganizeMenuGroup, SessionItemHasUnreadNestedSessionsContext, SessionSectionToolbarMenuId, SessionGroupToolbarMenuId, SessionSectionTypeContext, SessionSectionHasRootFolderContext, SessionSectionOpensLocallyContext, SessionSectionHasNonCloudRepositoryContext, SessionSectionHasSessionsContext, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, SessionGroupHasVisibleSessionsContext, SessionGroupIsEmptyContext, SessionGroupIsComparisonContext, IsSessionPinnedContext, SessionsGrouping, SessionsSorting, ISessionSection, ISessionGroupItem, ISessionChatItem, SessionChatItemCanArchiveContext, SessionChatItemCanMoveDownContext, SessionChatItemCanMoveUpContext, SessionChatItemCanSetReadStateContext, SessionChatItemIsArchivedContext, SessionChatItemIsReadContext, SessionChatItemIsStandaloneContext, SessionChatItemIsUntitledContext, SessionsListFocusedChatItemContext, SessionsListSearchOpenContext, RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID, SessionsListFocusedGroupContext } from './sessionsListCommon.js';
import { getChatCapabilities, IChat, ISession, ISessionWorkspaceConfig, SessionStatus } from '../../../../services/sessions/common/session.js';
import { AppearanceCustomizationEnabledContext } from '../../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { ISessionGroupsService } from '../sessionGroupsService.js';
import { ISessionsListModelService } from '../sessionsListModelService.js';
import { ISessionsListUndoService } from '../sessionsListUndoService.js';
import { registerSessionLabelActions } from './sessionLabelActions.js';
import { pickSessionsListView, SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID } from './sessionsListViewPicker.js';
import { ISessionsListViewsService } from '../sessionsListViewsService.js';
import { IPinnedCanvasService, isPinnedCanvasOwnedBy } from '../pinnedCanvases.js';
import { ISessionComparisonService } from '../../common/sessionComparison.js';
import { ChatViewSessionsListTitleContext, IsWorkspaceGroupCappedContext, SessionsViewCompactContext, SessionsViewGroupingContext, SessionsViewSeparateGroupsAndWorkspacesContext, SEPARATE_GROUPS_AND_WORKSPACES_LABEL, SessionsViewSortingContext, sessionsViewOffersGrouping, EditorWindowSessionsContext, EditorWindowSessionsViewOffersInboxContext, SessionsViewFocusedContext, getActiveSessionsView, ISessionsViewLocator, openSessionsView, SessionsView, SessionsViewId } from '../views/sessionsView.js';
import { Menus, SessionHeaderMenus, SessionsViewShowGroup } from '../menus.js';
import { SESSIONS_LIST_MARK_READ_COMMAND_ID, SESSIONS_LIST_MARK_UNREAD_COMMAND_ID } from '../../../../common/chatSessionCommands.js';
import { ISessionsNavigationService } from '../sessionsNavigationService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISideChatPlacementService } from '../sideChatPlacement.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId, getChatSessionArchiveActionPresentation, getChatSessionArchiveActionWording, SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { resolveSessionCommandTarget } from '../sessionCommandTarget.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { registerExternalSessionsFilterMenu } from '../../../chat/browser/agentSessions/externalSessionsFilterMenu.js';
import { ChatAutomationsEnabledContext } from '../../../chat/common/automations/automationsEnabled.js';
import { AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { SessionsListNotificationFocused } from './sessionsListNotification.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { pickDateTime } from '../scheduledChatTimePicker.js';
import { getInboxPullRequestMergeOperation, getSessionInboxSection, SessionInboxAction, SessionInboxSection } from '../../common/sessionInbox.js';
import { ISessionAttentionService, InboxTab } from '../../common/sessionAttentionService.js';
import { ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { NewQuickChatAction } from '../chat/newQuickChatAction.js';
import { NewSessionPickFolderQuickPickAction } from '../chat/newSessionFolderQuickPickAction.js';

/**
 * Throws the failures of a batch archive: a single failure as itself, so a cancellation stays
 * identifiable, and several failures as an `AggregateError` with a concise summary.
 */
function throwArchiveErrors(results: readonly PromiseSettledResult<unknown>[]): void {
	const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
	if (errors.length === 1) {
		throw errors[0];
	}
	if (errors.length > 1) {
		throw new AggregateError(errors, toErrorMessage(errors));
	}
}

async function archiveSessionsWithUndo(
	sessions: readonly ISession[],
	wording: ChatSessionArchiveActionWording,
	sessionsManagementService: ISessionsManagementService,
	groupsService: ISessionGroupsService,
	undoService: ISessionsListUndoService,
	comparisonService: ISessionComparisonService,
): Promise<void> {
	const archived: { session: ISession; groupId: string | undefined }[] = [];
	const candidates = sessions.filter(session => !session.isArchived.get()).map(session => ({
		session,
		groupId: groupsService.getGroupOfSession(session.sessionId),
	}));
	const comparisonGroups = new Map(comparisonService.comparisons.get()
		.filter(comparison => comparison.archivedAt === undefined && candidates.some(entry => entry.groupId === comparison.groupId))
		.map(comparison => [comparison.groupId, comparison.id]));
	try {
		const results = await sessionsManagementService.archiveSessions(candidates.map(entry => entry.session));
		for (const [index, result] of results.entries()) {
			if (result.status === 'fulfilled') {
				archived.push(candidates[index]);
			}
		}
		throwArchiveErrors(results);
	} finally {
		// A partially completed batch must remain undoable even when another archive fails.
		if (archived.length > 0) {
			const removedComparisonGroups = new Map([...comparisonGroups].filter(([groupId]) => !groupsService.getGroup(groupId)));
			const restoredGroupIds = new Map<string, string>();
			undoService.offerUndo({
				kind: 'archiveSessions',
				count: archived.length,
				message: count => wording === ChatSessionArchiveActionWording.MarkAsDone
					? localize('sessionsMarkedDone', "{0} marked done", count)
					: localize('sessionsArchived', "{0} archived", count),
				help: localize('archiveNoticeHelp', "This notice appears after marking sessions done or archiving them. Undo restores the sessions and their previous custom groups, if those groups still exist. It does not restart stopped requests."),
				undo: async () => {
					for (const [groupId, comparisonId] of removedComparisonGroups) {
						const restoredGroupId = restoredGroupIds.get(groupId);
						if (!restoredGroupId || !groupsService.getGroup(restoredGroupId)) {
							restoredGroupIds.set(groupId, comparisonService.restoreComparison(comparisonId));
						}
					}
					while (archived.length > 0) {
						const { session, groupId } = archived[0];
						const current = sessionsManagementService.getSession(session.resource);
						if (current?.isArchived.get()) {
							await sessionsManagementService.unarchiveSession(current);
							// A comparison's group may have come back under another id, such as by undoing a later archive.
							const comparisonId = groupId ? comparisonGroups.get(groupId) : undefined;
							const comparisonGroupId = comparisonId ? comparisonService.getComparison(comparisonId)?.groupId : undefined;
							const restoredGroupId = groupId ? restoredGroupIds.get(groupId) ?? comparisonGroupId ?? groupId : undefined;
							if (restoredGroupId && groupsService.getGroup(restoredGroupId) && !groupsService.getGroupOfSession(current.sessionId)) {
								groupsService.addToGroup(current.sessionId, restoredGroupId);
							}
						}
						archived.shift();
					}
					status(localize('sessionsRestored', "Sessions restored."));
				},
			});
		}
	}
}

/**
 * Deletes a custom group and its subgroups, offering Undo. Undo also restores the comparisons whose groups it deleted.
 */
function deleteSessionGroupWithUndo(groupId: string, groupsService: ISessionGroupsService, comparisonService: ISessionComparisonService, undoService: ISessionsListUndoService): void {
	const subtreeIds = new Set(groupsService.getTree().getSubtree(groupId).map(group => group.id));
	const comparisonIds = comparisonService.comparisons.get()
		.filter(comparison => comparison.archivedAt === undefined && subtreeIds.has(comparison.groupId))
		.map(comparison => comparison.id);
	const deleted = groupsService.deleteGroup(groupId);
	if (!deleted) {
		return;
	}
	undoService.offerUndo({
		kind: 'deleteSessionGroups',
		count: deleted.groups.length,
		message: count => count === 1
			? localize('sessionGroupDeleted', "Group deleted")
			: localize('sessionGroupsDeleted', "{0} groups deleted", count),
		help: localize('deleteGroupsNoticeHelp', "This notice appears after deleting groups. Undo restores the groups, their order, and their sessions and sections, except sessions that were marked done or items moved to another group since."),
		undo: async () => {
			groupsService.restoreGroups(deleted);
			// Deleting a comparison's group archived the comparison.
			for (const comparisonId of comparisonIds) {
				if (comparisonService.getComparison(comparisonId)?.archivedAt !== undefined) {
					comparisonService.restoreComparison(comparisonId);
				}
			}
			status(localize('sessionGroupsRestored', "Groups restored."));
		},
	});
}

//  View Title Menu

/** Non-date grouping caps its sections, which Show switches between Recent and All. */
const GroupedBySectionContext = ContextKeyExpr.or(
	SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Workspace),
	SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Repository),
	SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Environment),
	SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Label),
);

//  Sort / Group Actions

const InboxModeContext = SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Inbox);

//  Workspace Group Capping

//  Collapse All Groups

//  View Toolbar Actions

// Escape in the list closes its find widget, as `list.closeFind` closes a tree's.

//  Section Actions

/** Grouping sections whose New Session starts in a workspace that their sessions work in. */
const ConfirmArchiveStorageKey = 'sessions.confirmArchive';

function getArchiveSectionConfirmationMessage(context: ISessionSection, sessions: readonly ISession[], wording: ChatSessionArchiveActionWording): string {
	if (context.id === 'pinned') {
		if (sessions.length === 1) {
			return wording === ChatSessionArchiveActionWording.MarkAsDone
				? localize('markPinnedSectionSessionDone.confirmSingle', "Are you sure you want to mark 1 pinned session as done?")
				: localize('archivePinnedSectionSession.confirmSingle', "Are you sure you want to archive 1 pinned session?");
		}

		return wording === ChatSessionArchiveActionWording.MarkAsDone
			? localize('markPinnedSectionSessionsDone.confirm', "Are you sure you want to mark {0} pinned sessions as done?", sessions.length)
			: localize('archivePinnedSectionSessions.confirm', "Are you sure you want to archive {0} pinned sessions?", sessions.length);
	}

	if (sessions.length === 1) {
		return wording === ChatSessionArchiveActionWording.MarkAsDone
			? localize('markSectionSessionDone.confirmSingle', "Are you sure you want to mark 1 session from '{0}' as done?", context.label)
			: localize('archiveSectionSession.confirmSingle', "Are you sure you want to archive 1 session from '{0}'?", context.label);
	}

	return wording === ChatSessionArchiveActionWording.MarkAsDone
		? localize('markSectionSessionsDone.confirm', "Are you sure you want to mark {0} sessions from '{1}' as done?", sessions.length, context.label)
		: localize('archiveSectionSessions.confirm', "Are you sure you want to archive {0} sessions from '{1}'?", sessions.length, context.label);
}

abstract class BaseArchiveSectionAction extends Action2 {
	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archiveAll;
		super({
			id: 'sessionsView.sectionArchive',
			title: action.title,
			icon: action.icon,
			menu: [SessionSectionToolbarMenuId, Menus.SessionSectionContext].map(id => ({
				id,
				group: id === SessionSectionToolbarMenuId ? 'navigation' : '1_state',
				order: id === SessionSectionToolbarMenuId ? 1 : 2,
				// Not on Done itself, and not on the "Chats" (quick chats) section.
				// Also not on Automations or Canvases.
				when: ContextKeyExpr.and(
					InboxModeContext.negate(),
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, 'archived'),
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, 'quickchats'),
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, 'automations'),
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, 'canvases'),
					// Nor on Groups or Workspaces, which hold every custom group's or workspace's sessions
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, GROUPS_SECTION_ID),
					ContextKeyExpr.notEquals(SessionSectionTypeContext.key, WORKSPACES_SECTION_ID),
				),
			}))
		});
	}
	async run(accessor: ServicesAccessor, context?: ISessionSection): Promise<void> {
		// Pinned also covers the sessions of the groups and folders pinned in it, as its header counts them.
		const sessions = context?.summarySessions ?? context?.sessions;
		if (!context || !sessions || sessions.length === 0) {
			return;
		}

		const dialogService = accessor.get(IDialogService);
		const storageService = accessor.get(IStorageService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const groupsService = accessor.get(ISessionGroupsService);
		const undoService = accessor.get(ISessionsListUndoService);
		const comparisonService = accessor.get(ISessionComparisonService);

		const skipConfirmation = storageService.getBoolean(ConfirmArchiveStorageKey, StorageScope.PROFILE, false);
		if (!skipConfirmation) {
			const confirmed = await dialogService.confirm({
				message: getArchiveSectionConfirmationMessage(context, sessions, this.wording),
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

		await archiveSessionsWithUndo(sessions, this.wording, sessionsManagementService, groupsService, undoService, comparisonService);
	}
}

class ArchiveSectionAction extends BaseArchiveSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class MarkSectionSessionsDoneAction extends BaseArchiveSectionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

//  Group Header Actions

function getArchiveGroupConfirmationMessage(groupName: string, sessionCount: number, wording: ChatSessionArchiveActionWording): string {
	if (sessionCount === 1) {
		return wording === ChatSessionArchiveActionWording.MarkAsDone
			? localize('markGroupSessionDone.confirmSingle', "Are you sure you want to mark 1 session from '{0}' as done?", groupName)
			: localize('archiveGroupSession.confirmSingle', "Are you sure you want to archive 1 session from '{0}'?", groupName);
	}

	return wording === ChatSessionArchiveActionWording.MarkAsDone
		? localize('markGroupSessionsDone.confirm', "Are you sure you want to mark {0} sessions from '{1}' as done?", sessionCount, groupName)
		: localize('archiveGroupSessions.confirm', "Are you sure you want to archive {0} sessions from '{1}'?", sessionCount, groupName);
}

abstract class BaseArchiveSessionsInGroupAction extends Action2 {
	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archiveAll;
		super({
			id: ARCHIVE_SESSION_GROUP_COMMAND_ID,
			title: action.title,
			icon: action.icon,
			menu: [SessionGroupToolbarMenuId, Menus.SessionGroupContext].map(id => ({
				id,
				group: id === SessionGroupToolbarMenuId ? 'navigation' : '1_state',
				order: 2,
				when: ContextKeyExpr.and(SessionGroupHasVisibleSessionsContext, InboxModeContext.negate()),
			}))
		});
	}
	async run(accessor: ServicesAccessor, context?: ISessionGroupItem): Promise<void> {
		if (!context || context.comparison?.launching) {
			return;
		}

		const dialogService = accessor.get(IDialogService);
		const storageService = accessor.get(IStorageService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const groupsService = accessor.get(ISessionGroupsService);
		const undoService = accessor.get(ISessionsListUndoService);
		const comparisonService = accessor.get(ISessionComparisonService);
		const comparison = context.comparison ? comparisonService.getComparison(context.comparison.id) : undefined;
		// A group's sessions include those of its subgroups.
		const sessions = comparison
			? comparison.participants.flatMap(participant => {
				const session = participant.sessionResource ? sessionsManagementService.getSession(participant.sessionResource) : undefined;
				return session && !session.isArchived.get() ? [session] : [];
			})
			: context.subtreeSessions;
		if (sessions.length === 0) {
			return;
		}

		const skipConfirmation = storageService.getBoolean(ConfirmArchiveStorageKey, StorageScope.PROFILE, false);
		if (!skipConfirmation) {
			const confirmed = await dialogService.confirm({
				message: getArchiveGroupConfirmationMessage(context.group.name, sessions.length, this.wording),
				detail: this.wording === ChatSessionArchiveActionWording.MarkAsDone
					? localize('markGroupSessionsDone.detail', "You can restore sessions later if needed from the sessions view.")
					: localize('archiveGroupSessions.detail', "You can unarchive sessions later if needed from the sessions view."),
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

		await archiveSessionsWithUndo(sessions, this.wording, sessionsManagementService, groupsService, undoService, comparisonService);
	}
}

class ArchiveSessionsInGroupAction extends BaseArchiveSessionsInGroupAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class MarkAllSessionsInGroupAsDoneAction extends BaseArchiveSessionsInGroupAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

function getSessionActionTargets(accessor: ServicesAccessor, context?: ISession | ISession[]): readonly ISession[] {
	if (context) {
		return Array.isArray(context) ? context : [context];
	}

	const focusedSessions = getFocusedSessionListTargets(accessor);
	if (focusedSessions) {
		return focusedSessions;
	}

	const activeSession = resolveSessionCommandTarget(accessor, [])?.session;
	return activeSession ? [activeSession] : [];
}

function getFocusedSessionListTargets(accessor: ServicesAccessor): readonly ISession[] | undefined {
	return getActiveSessionsView(accessor)?.sessionsControl?.getFocusedSessions();
}

function triageSessions(modelService: ISessionsListModelService, undoService: ISessionsListUndoService, sessions: readonly ISession[], action: SessionInboxAction): void {
	const targets = sessions.filter(session => !session.isArchived.get());
	if (!targets.length) {
		return;
	}
	const undo = modelService.setInboxState(targets, action);
	const getMessage = (count: number) => action === undefined ? localize('inboxResumed', "{0} returned to inbox", count)
		: action === 'done' ? localize('inboxAcknowledged', "{0} acknowledged", count)
			: action === 'hold' ? localize('inboxHeld', "{0} put on hold", count)
				: localize('inboxSnoozed', "{0} snoozed", count);
	if (targets.length === 1 || action === 'done') {
		status(getMessage(targets.length));
		return;
	}
	undoService.offerUndo({
		kind: action === undefined ? 'inboxResume' : action === 'hold' ? 'inboxHold' : 'inboxSnooze',
		count: targets.length,
		message: getMessage,
		help: localize('inboxTriageHelp', "This changes only Inbox mode. It does not stop or archive sessions. Undo restores the previous triage state unless it has changed since."),
		showCountdown: true,
		undo: async () => { undo(); status(localize('inboxTriageUndone', "Inbox change undone.")); },
	});
}

abstract class BaseArchiveSessionAction extends Action2 {
	constructor(private readonly wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archive;
		super({
			id: ARCHIVE_SESSION_COMMAND_ID,
			title: action.title,
			icon: action.icon,
			menu: [{
				id: Menus.SessionItemToolbar,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionIsArchivedContext.negate()),
			}, {
				id: SessionItemContextMenuId,
				group: '1_state',
				order: 3,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionIsArchivedContext.negate()),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/1_state',
				order: 20,
				when: ContextKeyExpr.and(SessionIsCreatedContext, ContextKeyExpr.equals(SessionIsArchivedContext.key, false), SessionHeaderTargetsChatContext.negate()),
			}))]
		});
	}
	async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
		const targets = context
			? (Array.isArray(context) ? context : [context])
			: getFocusedSessionListTargets(accessor) ?? [];
		const sessions = targets.filter(session => !session.isArchived.get());
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const configurationService = accessor.get(IConfigurationService);
		const accessibilityService = accessor.get(IAccessibilityService);
		const accessibilitySignalService = accessor.get(IAccessibilitySignalService);
		const groupsService = accessor.get(ISessionGroupsService);
		const comparisonService = accessor.get(ISessionComparisonService);
		const undoService = accessor.get(ISessionsListUndoService);
		if (
			sessions.length > 0
			&& configurationService.getValue<boolean>(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING)
			&& !accessibilityService.isMotionReduced()
		) {
			void accessibilitySignalService.playSignal(AccessibilitySignal.confetti);
		}
		await archiveSessionsWithUndo(sessions, this.wording, sessionsManagementService, groupsService, undoService, comparisonService);
	}
}

export class ArchiveSessionAction extends BaseArchiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class MarkSessionAsDoneAction extends BaseArchiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

abstract class BaseUnarchiveSessionAction extends Action2 {
	constructor(wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).unarchive;
		super({
			id: UNARCHIVE_SESSION_COMMAND_ID,
			title: action.title,
			icon: action.icon,
			menu: [{
				id: Menus.SessionItemToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.equals(SessionIsArchivedContext.key, true),
			}, {
				id: SessionItemContextMenuId,
				group: '1_state',
				order: 3,
				when: ContextKeyExpr.equals(SessionIsArchivedContext.key, true),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/1_state',
				order: 20,
				when: ContextKeyExpr.equals(SessionIsArchivedContext.key, true),
			}))]
		});
	}
	async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		if (!context) {
			const activeSession = resolveSessionCommandTarget(accessor, [])?.session;
			if (activeSession) {
				await sessionsManagementService.unarchiveSession(activeSession);
			}
			return;
		}
		const sessions = Array.isArray(context) ? context : [context];
		for (const session of sessions) {
			await sessionsManagementService.unarchiveSession(session);
		}
	}
}

class UnarchiveSessionAction extends BaseUnarchiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class RestoreArchivedSessionAction extends BaseUnarchiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

abstract class BaseArchiveChatAction extends Action2 {
	constructor(wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).archive;
		const when = ContextKeyExpr.and(ChatContextKeys.enabled, SessionChatItemCanArchiveContext, SessionChatItemIsArchivedContext.negate());
		super({
			id: ARCHIVE_CHAT_COMMAND_ID,
			title: action.title,
			icon: action.icon,
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '1_state',
				order: 2,
				when,
			}, {
				id: Menus.SessionChatItemToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(when, SessionChatItemIsUntitledContext.negate()),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/1_state',
				order: 20,
				when: ContextKeyExpr.and(SessionHeaderTargetsChatContext, SessionActiveChatCanArchiveContext, SessionActiveChatIsUntitledContext.negate()),
			}))],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem | ISession, chat?: IChat): Promise<void> {
		let target: ISessionChatItem | undefined;
		if (context && chat && hasKey(context, { sessionId: true })) {
			target = { session: context, chat };
		} else if (context && hasKey(context, { session: true, chat: true })) {
			target = context;
		}
		if (!target || target.chat.isArchived.get() || !getChatCapabilities(target.chat, target.session, undefined).canArchive) {
			return;
		}
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const navigationService = accessor.get(ISessionsNavigationService);
		await sessionsManagementService.archiveChat(target.session, target.chat);
		await navigationService.closeArchivedChat(target.session, target.chat);
	}
}

export class ArchiveChatAction extends BaseArchiveChatAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class MarkChatAsDoneAction extends BaseArchiveChatAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

abstract class BaseUnarchiveChatAction extends Action2 {
	constructor(wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).unarchive;
		const when = ContextKeyExpr.and(ChatContextKeys.enabled, SessionChatItemCanArchiveContext, SessionChatItemIsArchivedContext);
		super({
			id: UNARCHIVE_CHAT_COMMAND_ID,
			title: action.title,
			icon: action.icon,
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '1_state',
				order: 2,
				when,
			}, {
				id: Menus.SessionChatItemToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(when, SessionChatItemIsUntitledContext.negate()),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem): Promise<void> {
		if (!context || !context.chat.isArchived.get() || !getChatCapabilities(context.chat, context.session, undefined).canArchive) {
			return;
		}
		await accessor.get(ISessionsManagementService).unarchiveChat(context.session, context.chat);
	}
}

class UnarchiveChatAction extends BaseUnarchiveChatAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class RestoreArchivedChatAction extends BaseUnarchiveChatAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

/** Opens the session of a chat that the Sessions list shows on its own row, such as a done chat in the Done section. */

/** Moves a nested chat up or down among its session's chats in the Sessions list, through its provider, which owns their order. Only offered when sorting by creation, as the list shows that order. */
abstract class BaseMoveSessionListChatAction extends Action2 {
	constructor(private readonly direction: 'up' | 'down') {
		super({
			id: direction === 'up' ? 'sessionsViewPane.moveChatUp' : 'sessionsViewPane.moveChatDown',
			title: direction === 'up' ? localize2('moveChatUp', "Move Up") : localize2('moveChatDown', "Move Down"),
			precondition: ChatContextKeys.enabled,
			keybinding: {
				primary: KeyMod.Shift | KeyMod.Alt | (direction === 'up' ? KeyCode.UpArrow : KeyCode.DownArrow),
				weight: KeybindingWeight.SessionsContrib,
				when: ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey, SessionsListFocusedChatItemContext, ContextKeyExpr.equals(SessionsViewSortingContext.key, SessionsSorting.Created), direction === 'up' ? SessionChatItemCanMoveUpContext : SessionChatItemCanMoveDownContext),
			},
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '2_organize',
				order: direction === 'up' ? 1 : 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.equals(SessionsViewSortingContext.key, SessionsSorting.Created), direction === 'up' ? SessionChatItemCanMoveUpContext : SessionChatItemCanMoveDownContext),
			}],
		});
	}

	override run(accessor: ServicesAccessor, context?: ISessionChatItem): void {
		const sessionsList = getActiveSessionsView(accessor)?.sessionsControl;
		const target = context ?? sessionsList?.getFocusedChatItem();
		if (target) {
			sessionsList?.moveChat(target, this.direction);
		}
	}
}

function setSessionListChatReadState(sessionsManagementService: ISessionsManagementService, { session, chat }: ISessionChatItem, isRead: boolean): Promise<boolean | void> {
	if (isEqual(chat.resource, session.mainChat.get().resource)) {
		return isRead ? sessionsManagementService.markRead(session) : sessionsManagementService.markUnread(session);
	}
	return isRead ? sessionsManagementService.markChatRead(session, chat) : sessionsManagementService.markChatUnread(session, chat);
}

async function markSessionListTargetsRead(accessor: ServicesAccessor, context: ISession | ISession[] | ISessionChatItem | undefined, isRead: boolean): Promise<void> {
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	if (context && !Array.isArray(context) && hasKey(context, { session: true, chat: true })) {
		await setSessionListChatReadState(sessionsManagementService, context, isRead);
		return;
	}
	if (!context) {
		const chats = getActiveSessionsView(accessor)?.sessionsControl?.getFocusedChatItems() ?? [];
		if (chats.length > 0) {
			for (const chat of chats) {
				await setSessionListChatReadState(sessionsManagementService, chat, isRead);
			}
			return;
		}
	}
	const sessions = context ? (Array.isArray(context) ? context : [context]) : getFocusedSessionListTargets(accessor) ?? [];
	for (const session of sessions) {
		await (isRead ? sessionsManagementService.markRead(session) : sessionsManagementService.markUnread(session));
	}
}

abstract class BaseUnarchiveActiveSessionAction extends Action2 {

	constructor(wording: ChatSessionArchiveActionWording) {
		const action = getChatSessionArchiveActionPresentation(wording).unarchive;
		super({
			id: 'agentSession.restore',
			title: action.title,
			icon: action.icon,
			menu: [{
				id: MenuId.AgentsChangesToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(
					IsSessionsWindowContext,
					SessionIsArchivedContext
				)
			}]
		});
	}

	async run(accessor: ServicesAccessor, sessionArg?: unknown): Promise<void> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const session = resolveSessionCommandTarget(accessor, [sessionArg])?.session;
		if (!session || session.status.get() === SessionStatus.Untitled) {
			return;
		}

		await sessionsManagementService.unarchiveSession(session);
	}
}

class UnarchiveActiveSessionAction extends BaseUnarchiveActiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.Archive);
	}
}

class RestoreActiveSessionAction extends BaseUnarchiveActiveSessionAction {
	constructor() {
		super(ChatSessionArchiveActionWording.MarkAsDone);
	}
}

/**
 * The archive actions for a wording. Both wordings share command ids, so only
 * one set can be registered at a time.
 */
export function getSessionsArchiveActionConstructors(wording: ChatSessionArchiveActionWording): readonly { new(): Action2 }[] {
	return wording === ChatSessionArchiveActionWording.MarkAsDone
		? [
			MarkSectionSessionsDoneAction,
			MarkAllSessionsInGroupAsDoneAction,
			MarkSessionAsDoneAction,
			MarkChatAsDoneAction,
			RestoreArchivedSessionAction,
			RestoreArchivedChatAction,
			RestoreActiveSessionAction,
		]
		: [
			ArchiveSectionAction,
			ArchiveSessionsInGroupAction,
			ArchiveSessionAction,
			ArchiveChatAction,
			UnarchiveSessionAction,
			UnarchiveChatAction,
			UnarchiveActiveSessionAction,
		];
}

export class SessionsArchiveActionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsArchiveActions';

	private readonly actionRegistrations = this._register(new DisposableStore());

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this.registerActions();
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatSessionArchiveActionWordingSettingId)) {
				this.registerActions();
			}
		}));
	}

	private registerActions(): void {
		this.actionRegistrations.clear();
		const wording = getChatSessionArchiveActionWording(this.configurationService);
		for (const action of getSessionsArchiveActionConstructors(wording)) {
			this.actionRegistrations.add(registerAction2(action));
		}
	}
}

/** The menu items of Mark as Read (`isRead`) or Mark as Unread of the sessions list: of a session, a chat and a session's header. */
function getSessionsListReadStateMenus(isRead: boolean) {
	const read = (key: ContextKeyExpression) => isRead ? key.negate() : key;
	return [{
		id: SessionItemContextMenuId,
		group: '1_state',
		order: 1,
		when: ContextKeyExpr.and(read(SessionIsReadContext), SessionIsArchivedContext.negate()),
	}, {
		id: Menus.SessionChatItemContext,
		group: '1_state',
		order: 1,
		when: ContextKeyExpr.and(SessionChatItemCanSetReadStateContext, read(SessionChatItemIsReadContext), SessionChatItemIsArchivedContext.negate()),
	}, ...SessionHeaderMenus.map(id => ({
		id,
		group: 'secondary/1_state',
		order: 10,
		when: ContextKeyExpr.and(SessionIsCreatedContext, read(SessionIsReadContext), SessionIsArchivedContext.negate()),
	}))];
}

const SESSIONS_LIST_READ_STATE = [
	{ id: MARK_SESSION_READ_COMMAND_ID, title: localize2('markRead', "Mark as Read"), primary: KeyMod.Shift | KeyCode.KeyI, isRead: true },
	{ id: MARK_SESSION_UNREAD_COMMAND_ID, title: localize2('markUnread', "Mark as Unread"), primary: KeyMod.Shift | KeyCode.KeyU, isRead: false },
] as const;

/**
 * Registers Mark as Read and Mark as Unread of the sessions list, until the returned disposable is disposed. Only the
 * Agents window registers them: they share their command ids with those of the agent sessions of an editor window, so
 * that keybindings apply to both. An editor window adds their menu items and keybindings with
 * {@link registerSessionsListReadStateMenus} instead.
 */
export function registerSessionsListReadStateActions(): IDisposable {
	const store = new DisposableStore();

	store.add(CommandsRegistry.registerCommandAlias('sessionsViewPane.markRead', MARK_SESSION_READ_COMMAND_ID));
	store.add(CommandsRegistry.registerCommandAlias('sessionsViewPane.markUnread', MARK_SESSION_UNREAD_COMMAND_ID));

	for (const { id, title, primary, isRead } of SESSIONS_LIST_READ_STATE) {
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({
					id,
					title,
					keybinding: {
						weight: KeybindingWeight.SessionsContrib,
						when: ContextKeyExpr.and(IsSessionsWindowContext, SessionsViewFocusedContext, WorkbenchListFocusContextKey),
						primary,
					},
					menu: getSessionsListReadStateMenus(isRead),
				});
			}
			run(accessor: ServicesAccessor, context?: ISession | ISession[] | ISessionChatItem): Promise<void> {
				return markSessionListTargetsRead(accessor, context, isRead);
			}
		}));
	}

	return store;
}

/**
 * Adds the menu items and keybindings of Mark as Read and Mark as Unread to the sessions list of an editor window, until
 * the returned disposable is disposed. Both run {@link SESSIONS_LIST_MARK_READ_COMMAND_ID} and
 * {@link SESSIONS_LIST_MARK_UNREAD_COMMAND_ID} directly: the menu items for the session or chat they are shown for, the
 * keybindings for the sessions of the list that have focus.
 */
export function registerSessionsListReadStateMenus(): IDisposable {
	const store = new DisposableStore();
	for (const { title, primary, isRead } of SESSIONS_LIST_READ_STATE) {
		// The list's own commands: the agent sessions' commands expect other arguments and do not know which sessions of the list have focus
		const commandId = isRead ? SESSIONS_LIST_MARK_READ_COMMAND_ID : SESSIONS_LIST_MARK_UNREAD_COMMAND_ID;
		for (const { id: menu, ...item } of getSessionsListReadStateMenus(isRead)) {
			store.add(MenuRegistry.appendMenuItem(menu, { command: { id: commandId, title }, ...item }));
		}
		store.add(KeybindingsRegistry.registerKeybindingRule({
			id: commandId,
			weight: KeybindingWeight.SessionsContrib,
			when: ContextKeyExpr.and(IsSessionsWindowContext.negate(), SessionsViewFocusedContext, WorkbenchListFocusContextKey),
			primary,
		}));
	}
	return store;
}

/**
 * Registers the accessibility help of the sessions list's Undo notice until every returned disposable is disposed. Help
 * registers for good before the window's accessibility help installs what is registered, after which it no longer would:
 * a window whose list registers its actions only once it shows registers this as it starts.
 */
let sessionsListAccessibilityHelpRegistration: { readonly registration: IDisposable; references: number } | undefined;
export function registerSessionsListAccessibilityHelp(): IDisposable {
	if (!sessionsListAccessibilityHelpRegistration) {
		sessionsListAccessibilityHelpRegistration = {
			registration: AccessibleViewRegistry.register({
				name: 'sessions-list-notification',
				type: AccessibleViewType.Help,
				priority: 110,
				when: SessionsListNotificationFocused,
				getProvider: accessor => getActiveSessionsView(accessor)?.listNotification?.getAccessibilityHelp(),
			}),
			references: 0,
		};
	}
	const help = sessionsListAccessibilityHelpRegistration;
	help.references++;
	let disposed = false;
	return toDisposable(() => {
		if (disposed) {
			return;
		}
		disposed = true;
		if (--help.references === 0) {
			help.registration.dispose();
			sessionsListAccessibilityHelpRegistration = undefined;
		}
	});
}

// A section of the grouping with sessions to start a new one like, or the row of a workspace the user listed without any, which starts in that workspace
const SessionGroupingSectionContext = ContextKeyExpr.or(
	ContextKeyExpr.and(
		ContextKeyExpr.or(
			ContextKeyExpr.equals(SessionSectionTypeContext.key, 'workspace'),
			ContextKeyExpr.equals(SessionSectionTypeContext.key, 'repository'),
			ContextKeyExpr.equals(SessionSectionTypeContext.key, 'environment'),
		),
		SessionSectionHasSessionsContext,
	),
	ContextKeyExpr.and(ContextKeyExpr.equals(SessionSectionTypeContext.key, 'workspace'), SessionWorkspacesEnabledContext),
);

// The Agents window, or an editor window in the Agents mode
const AgentsExperienceContext = ContextKeyExpr.or(IsSessionsWindowContext, WorkbenchModeContext.isEqualTo('agents'));

function getLatestCreatedSession(sessions: readonly ISession[]): ISession | undefined {
	return sessions.reduce<ISession | undefined>((latest, session) => !latest || session.createdAt.getTime() > latest.createdAt.getTime() ? session : latest, undefined);
}

/** The workspace at `uri` that the workspaces service has and new sessions can start in, while workspaces are enabled. */
function getAvailableSessionWorkspace(workspacesService: ISessionWorkspacesService, uri: URI): ISessionWorkspaceConfig | undefined {
	const workspace = workspacesService.enabled.get() ? workspacesService.getWorkspace(uri) : undefined;
	// A missing workspace file only opens for editing, as in the workspace picker
	return workspace && !workspace.missing && workspace.folders.length > 0 ? { uri: workspace.uri, name: workspace.name, folders: workspace.folders } : undefined;
}

/**
 * Opens a new session like `like`: in the workspace it was created in, while the workspaces service has it and new sessions
 * can start in it, rather than in that workspace's default folder only; otherwise in its folder.
 */
function openNewSessionLikeInItsWorkspace(like: ISession, navigationService: ISessionsNavigationService, workspacesService: ISessionWorkspacesService): Promise<void> {
	const workspaceUri = like.workspace.get()?.workspaceConfig?.uri;
	const workspace = workspaceUri && getAvailableSessionWorkspace(workspacesService, workspaceUri);
	return workspace ? navigationService.openNewSessionInWorkspace(workspace, like) : navigationService.openNewSessionLike(like, false);
}

/**
 * Opens a new session like the most recently created of `sessions` that new sessions can start like, in the workspace that
 * session was created in (see {@link openNewSessionLikeInItsWorkspace}): sessions of several workspaces or folders, such as
 * those of a group, start like their latest. Opens nothing, returning `undefined`, when none of `sessions` can be started like.
 */
export function openNewSessionLikeLatest(accessor: ServicesAccessor, sessions: readonly ISession[]): Promise<void> | undefined {
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	const like = getLatestCreatedSession(sessions.filter(session => canStartNewSessionLike(session, sessionsManagementService)));
	return like && openNewSessionLikeInItsWorkspace(like, accessor.get(ISessionsNavigationService), accessor.get(ISessionWorkspacesService));
}

/**
 * Registers the actions, menu items, keybindings and accessibility help of the sessions list that do not depend on the
 * window it shows in, until every returned disposable is disposed: the Agents window and the Sessions view of an editor
 * window share one registration, as its registrations are global.
 */
let sessionsListActionsRegistration: { readonly store: DisposableStore; references: number } | undefined;
export function registerSessionsListActions(): IDisposable {
	if (!sessionsListActionsRegistration) {
		sessionsListActionsRegistration = { store: createSessionsListActions(), references: 0 };
	}
	const registration = sessionsListActionsRegistration;
	registration.references++;
	let disposed = false;
	return toDisposable(() => {
		if (disposed) {
			return;
		}
		disposed = true;
		if (--registration.references === 0) {
			registration.store.dispose();
			sessionsListActionsRegistration = undefined;
		}
	});
}

function createSessionsListActions(): DisposableStore {
	const store = new DisposableStore();

	// The ways of the sessions header's New menu to start a session, beside New Session, which each window has its own of
	store.add(registerAction2(NewQuickChatAction));
	store.add(registerAction2(NewSessionPickFolderQuickPickAction));

	store.add(registerSessionLabelActions());

	// The New Session action of the sections of the Sessions list and its command for one environment of a section. Both open the new session where the window opens it, see `ISessionsNavigationService.openNewSessionLike` and `openNewSessionInWorkspace`.
	store.add(registerAction2(class NewSessionForWorkspaceAction extends Action2 {
		constructor() {
			super({
				id: NEW_SESSION_FOR_WORKSPACE_ACTION_ID,
				title: localize2('newSessionForWorkspace', "New Session"),
				icon: Codicon.plus,
				menu: [SessionSectionToolbarMenuId, Menus.SessionSectionContext].flatMap(id => [
					{
						id,
						group: 'navigation',
						order: 0,
						when: ContextKeyExpr.and(
							AgentsExperienceContext,
							ChatContextKeys.enabled,
							SessionSectionHasNonCloudRepositoryContext,
							SessionGroupingSectionContext)
					},
					{
						id,
						group: 'navigation',
						order: 0,
						when: ContextKeyExpr.and(
							AgentsExperienceContext,
							SessionGroupingSectionContext,
							// Without AI features only the Agents window starts sessions; an editor window has no chat to start them in
							ContextKeyExpr.or(
								ContextKeyExpr.and(IsSessionsWindowContext, ChatContextKeys.enabled.negate()),
								ContextKeyExpr.and(ChatContextKeys.enabled, SessionSectionHasNonCloudRepositoryContext.negate())),
						),
					},
				])
			});
		}
		async run(accessor: ServicesAccessor, context?: ISessionSection): Promise<void> {
			if (!context?.sessions) {
				return;
			}
			const isWorkspaceSection = !context.repository && !context.environment;
			const navigationService = accessor.get(ISessionsNavigationService);
			if (context.sessions.length === 0) {
				// A workspace the user listed starts its first session in itself
				const workspace = isWorkspaceSection ? await this.pickListedWorkspace(context, accessor.get(ISessionWorkspacesService), accessor.get(IQuickInputService), accessor.get(ILabelService), accessor.get(INotificationService)) : undefined;
				return workspace ? navigationService.openNewSessionInWorkspace(workspace, undefined) : undefined;
			}
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			// Sections spanning workspaces start like their most recently created available session.
			const source = context.repository || context.environment
				? getLatestCreatedSession(getNewSessionSources(context.sessions, accessor.get(ISessionsProvidersService), sessionsManagementService).map(({ session }) => session))
				: undefined;
			const like = source ?? context.sessions.find(session => canStartNewSessionLike(session, sessionsManagementService));
			if (like && isWorkspaceSection) {
				return openNewSessionLikeInItsWorkspace(like, navigationService, accessor.get(ISessionWorkspacesService));
			}
			// A workspace or environment section whose sessions have no workspace to start in, such as those of an extension's
			// host of jobs, still starts in their environment. A repository section spans environments, so it keeps the composer's.
			return like || context.repository ? navigationService.openNewSessionLike(like, false) : navigationService.openNewSessionLike(getLatestCreatedSession(context.sessions), true);
		}

		/**
		 * The workspace that a workspace section without sessions starts its first session in: the row's own while Group by
		 * Workspace separates groups and workspaces, else the one the user picks of those listed under the section's label.
		 * Tells the user when none can start a session, such as when its workspace file was deleted.
		 */
		private async pickListedWorkspace(section: ISessionSection, workspacesService: ISessionWorkspacesService, quickInputService: IQuickInputService, labelService: ILabelService, notificationService: INotificationService): Promise<ISessionWorkspaceConfig | undefined> {
			const listed = section.workspace ? [section.workspace.uri] : section.listedWorkspaces ?? [];
			if (listed.length === 0 || !workspacesService.enabled.get()) {
				return undefined;
			}
			const available = coalesce(listed.map(uri => getAvailableSessionWorkspace(workspacesService, uri)));
			if (available.length === 0) {
				notificationService.warn(localize('newSessionWorkspaceUnavailable', "Cannot start a session in the workspace '{0}' because it no longer exists or has no folders.", section.label));
				return undefined;
			}
			if (available.length === 1) {
				return available[0];
			}
			const picked = await quickInputService.pick<IQuickPickItem & { readonly workspace: ISessionWorkspaceConfig }>(
				available.map(workspace => ({ label: workspace.name, description: labelService.getUriLabel(workspace.uri), workspace })),
				{ placeHolder: localize('newSessionPickWorkspace', "Select the workspace to start the new session in") });
			return picked?.workspace;
		}
	}));

	store.add(CommandsRegistry.registerCommand(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, (accessor, section: ISessionSection, environment: string) => {
		const source = getNewSessionSources(section.sessions, accessor.get(ISessionsProvidersService), accessor.get(ISessionsManagementService)).find(source => source.environment.id === environment);
		return source ? accessor.get(ISessionsNavigationService).openNewSessionLike(source.session, false) : undefined;
	}));

	// What marks the list's targets read or unread, which the commands of either window run
	store.add(CommandsRegistry.registerCommand(SESSIONS_LIST_MARK_READ_COMMAND_ID, (accessor, context?: ISession | ISession[] | ISessionChatItem) => markSessionListTargetsRead(accessor, context, true)));
	store.add(CommandsRegistry.registerCommand(SESSIONS_LIST_MARK_UNREAD_COMMAND_ID, (accessor, context?: ISession | ISession[] | ISessionChatItem) => markSessionListTargetsRead(accessor, context, false)));

	store.add(registerSessionsListAccessibilityHelp());

	store.add(CommandsRegistry.registerCommand(ARCHIVE_SESSIONS_WITH_UNDO_COMMAND_ID, (accessor, sessions: readonly ISession[]) => archiveSessionsWithUndo(
		sessions,
		getChatSessionArchiveActionWording(accessor.get(IConfigurationService)),
		accessor.get(ISessionsManagementService),
		accessor.get(ISessionGroupsService),
		accessor.get(ISessionsListUndoService),
		accessor.get(ISessionComparisonService),
	)));

	store.add(CommandsRegistry.registerCommand(DELETE_SESSION_GROUP_WITH_UNDO_COMMAND_ID, (accessor, groupId: string) => deleteSessionGroupWithUndo(
		groupId,
		accessor.get(ISessionGroupsService),
		accessor.get(ISessionComparisonService),
		accessor.get(ISessionsListUndoService),
	)));

	store.add(registerAction2(class SwitchSessionsListViewAction extends Action2 {
		constructor() {
			super({
				id: SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID,
				title: localize2('switchSessionsListView', "Switch Sessions View..."),
				category: SessionsCategories.Sessions,
				f1: true,
				precondition: ChatContextKeys.enabled,
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const view = getActiveSessionsView(accessor);
			if (view) {
				await pickSessionsListView(view, {
					viewsService: accessor.get(ISessionsListViewsService),
					quickInputService: accessor.get(IQuickInputService),
					undoService: accessor.get(ISessionsListUndoService),
				});
			}
		}
	}));

	store.add(registerAction2(class ShowSessionApplicationFiltersAction extends Action2 {
		constructor() {
			super({
				id: SHOW_SESSION_APPLICATION_FILTERS_COMMAND_ID,
				title: localize2('showApplicationFilters', "Filter Sessions by Application"),
				precondition: ChatContextKeys.enabled,
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const view = await openSessionsView(accessor.get(IViewsService), accessor.get(ISessionsViewLocator));
			view?.showApplicationFilters();
		}
	}));

	const groupingMenuEntries = (grouping: SessionsGrouping, order: number) => [
		{ id: Menus.SessionsViewGrouping, group: '1_group', order, when: sessionsViewOffersGrouping(grouping) },
	];
	for (const menu of [Menus.SidebarSessionsHeader, MenuId.ViewTitle]) {
		const titleContext = menu === MenuId.ViewTitle ? ChatViewSessionsListTitleContext : undefined;
		// The dropdown of saved views before New, which the Sessions view shows as SessionsListViewPickerActionViewItem
		store.add(MenuRegistry.appendMenuItem(menu, {
			command: { id: SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID, title: localize2('switchSessionsView', "Switch View..."), icon: Codicon.eye },
			group: 'navigation',
			// Before New, also the Chat view's New Chat
			order: -2,
			when: ContextKeyExpr.and(ChatContextKeys.enabled, titleContext),
		}));
		store.add(MenuRegistry.appendMenuItem(menu, {
			submenu: Menus.SessionsViewFilter,
			title: localize2('filterSessions', "Filter Sessions"),
			icon: Codicon.filter,
			group: 'navigation',
			order: 10,
			when: titleContext,
		}));
		store.add(MenuRegistry.appendMenuItem(menu, {
			command: { id: 'sessionsViewPane.find', title: localize2('find', "Find Session"), icon: Codicon.search },
			group: 'navigation',
			order: 20,
			when: titleContext,
		}));
	}

	store.add(MenuRegistry.appendMenuItem(Menus.SessionsViewFilter, {
		submenu: Menus.SessionsViewOrdering,
		title: localize2('ordering', "Ordering"),
		group: '1_presentation',
		order: 0,
	}));
	store.add(MenuRegistry.appendMenuItem(Menus.SessionsViewFilter, {
		submenu: Menus.SessionsViewGrouping,
		title: localize2('grouping', "Grouping"),
		group: '1_presentation',
		order: 1,
	}));

	// Recent and All apply only to groupings that cap their sections; the visibility section below them applies to every grouping
	store.add(MenuRegistry.appendMenuItem(Menus.SessionsViewFilter, {
		submenu: Menus.SessionsViewShow,
		title: localize2('showSessions', "Show"),
		group: '1_presentation',
		order: 2,
	}));

	for (const [index, item] of [
		{ submenu: Menus.SessionsViewSource, title: localize2('createdIn', "Created In") },
		{ submenu: Menus.SessionsViewHarness, title: localize2('harness', "Harness") },
	].entries()) {
		store.add(MenuRegistry.appendMenuItem(Menus.SessionsViewFilter, {
			...item,
			group: '2_filters',
			order: index + 1,
		}));
	}

	store.add(registerExternalSessionsFilterMenu(Menus.SessionsViewFilter, Menus.SessionsViewExternalFilter, '3_visibility', false, localize2('createdExternally', "Created Externally")));

	store.add(registerAction2(class ToggleExternalSessionsSectionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.toggleExternalSessionsSection',
				title: localize2('showInExternalSection', "Show in External Section"),
				toggled: ContextKeyExpr.equals(`config.${SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING}`, true),
				menu: {
					id: Menus.SessionsViewExternalFilter,
					group: '2_grouping',
					order: 0,
					when: ChatContextKeys.enabled,
				},
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const configurationService = accessor.get(IConfigurationService);
			await configurationService.updateValue(
				SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING,
				!configurationService.getValue<boolean>(SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING),
				ConfigurationTarget.USER,
			);
		}
	}));

	store.add(MenuRegistry.appendMenuItem(SessionSectionToolbarMenuId, {
		submenu: Menus.SessionsViewExternalFilter,
		title: localize2('configureExternalSessions', "Configure External Sessions"),
		icon: Codicon.filter,
		group: 'navigation',
		order: 0,
		when: ContextKeyExpr.equals(SessionSectionTypeContext.key, 'external'),
	}));

	store.add(MenuRegistry.appendMenuItem(Menus.SessionSectionContext, {
		submenu: Menus.SessionsViewExternalFilter,
		title: localize2('configureExternalSessions', "Configure External Sessions"),
		group: '4_manage',
		order: 1,
		when: ContextKeyExpr.equals(SessionSectionTypeContext.key, 'external'),
	}));

	// Opens the root folder of a workspace or repository section in a new editor window; offered in windows that list all
	// sessions, outside Agents mode. In Agents mode, it opens a new empty window in the mode instead, scoped to the row's
	// workspace file or root folder, which starts a new session there: only for a row on this computer (a folder, a workspace
	// file or a repository with a local folder), as the scope of a window in the mode picks among the local sessions
	const sectionTypes = ContextKeyExpr.or(...['workspace', 'repository'].map(type => ContextKeyExpr.equals(SessionSectionTypeContext.key, type)));
	store.add(registerAction2(class extends Action2 {
		constructor() {
			super({
				id: OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID,
				title: localize2('openSectionFolderInNewWindow', "Open in New Window"),
				precondition: ChatContextKeys.enabled,
				menu: [{
					id: Menus.SessionSectionContext,
					group: 'navigation',
					order: 1,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						WorkbenchScopeContext.isEqualTo('all'),
						WorkbenchModeContext.notEqualsTo('agents'),
						sectionTypes,
						SessionSectionHasRootFolderContext,
					),
				}, {
					id: Menus.SessionSectionContext,
					group: 'navigation',
					order: 1,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						WorkbenchModeContext.isEqualTo('agents'),
						sectionTypes,
						SessionSectionOpensLocallyContext,
					),
				}],
			});
		}
		async run(accessor: ServicesAccessor, section?: ISessionSection): Promise<void> {
			const hostService = accessor.get(IHostService);
			// In Agents mode, a workspace row opens its `.code-workspace` file or folder, which a row under the Workspaces header
			// has in place of a root folder. The new window is an ordinary window, in the mode as the setting puts every window in it
			const isWorkspaceSection = !!section && getSessionSectionType(section.id) === 'workspace';
			const workspace = accessor.get(IAgentsModeService).isActive && isWorkspaceSection ? section.workspace?.uri : undefined;
			// A workspace section of sessions created in a `.code-workspace` file opens that file, in and outside the mode, where it
			// is now, such as after a rename of the workspace
			const recordedWorkspaceFile = isWorkspaceSection ? section.workspaceFile : undefined;
			const workspaceFile = workspace?.scheme === Schemas.file && hasWorkspaceFileExtension(workspace)
				? workspace
				: recordedWorkspaceFile && (accessor.get(ISessionWorkspacesService).getWorkspace(recordedWorkspaceFile)?.uri ?? recordedWorkspaceFile);
			if (workspaceFile) {
				await hostService.openWindow([{ workspaceUri: workspaceFile }], { forceNewWindow: true });
				return;
			}
			const folderUri = workspace?.scheme === Schemas.file ? workspace : section?.rootFolder;
			if (folderUri) {
				await hostService.openWindow([{ folderUri }], { forceNewWindow: true });
			}
		}
	}));

	store.add(MenuRegistry.appendMenuItem(Menus.SessionsViewShow, {
		submenu: Menus.SessionsViewAutomations,
		title: localize2('showAutomations', "Show Automations"),
		group: SessionsViewShowGroup.Visibility,
		order: 0,
		when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatAutomationsEnabledContext),
	}));

	for (const [index, { mode, title }] of [
		{ mode: AutomationSessionsListMode.Always, title: localize2('showAutomations.always', "Always") },
		{ mode: AutomationSessionsListMode.AfterReply, title: localize2('showAutomations.afterReply', "After Reply") },
		{ mode: AutomationSessionsListMode.Never, title: localize2('showAutomations.never', "Never") },
	].entries()) {
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: `sessionsViewPane.showAutomations.${mode}`,
					title,
					toggled: ContextKeyExpr.equals(`config.${SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING}`, mode),
					menu: { id: Menus.SessionsViewAutomations, group: '1_modes', order: index },
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				// Without a target, the value is written where it takes effect, such as over a workspace's value
				await accessor.get(IConfigurationService).updateValue(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, mode);
			}
		}));
	}

	store.add(registerAction2(class InboxModeAction extends Action2 {
		constructor() {
			const available = ContextKeyExpr.and(ChatContextKeys.enabled, ChatEntitlementContextKeys.Setup.hidden.negate(), sessionsViewOffersGrouping(SessionsGrouping.Inbox),
				ContextKeyExpr.equals(`config.${SESSIONS_LIST_INBOX_ENABLED_SETTING}`, true));
			super({
				id: 'sessionsViewPane.inboxMode',
				title: localize2('toggleInbox', "Toggle Inbox"),
				icon: Codicon.inbox,
				category: SessionsCategories.Sessions,
				f1: true,
				// In an editor window, only while a view that offers Inbox is there, such as the Chat view's, not before it first shows
				precondition: ContextKeyExpr.and(ContextKeyExpr.or(IsSessionsWindowContext, ContextKeyExpr.and(EditorWindowSessionsContext, EditorWindowSessionsViewOffersInboxContext)), available),
				toggled: InboxModeContext,
				menu: [
					...[Menus.SidebarSessionsHeader, Menus.MobileSessionsListActions].map(id => ({
						id, group: 'navigation', order: 5, when: available,
					})),
					{ id: MenuId.ViewTitle, group: 'navigation', order: 5, when: ContextKeyExpr.and(available, ChatViewSessionsListTitleContext) },
				],
			});
		}
		/**
		 * The Sessions view that offers Inbox: the view registered with its id, else the one that a host embeds. In an editor window,
		 * only the view the Chat view embeds offers it, not the one of the Agents view.
		 */
		private getView(viewsService: IViewsService, locator: ISessionsViewLocator): SessionsView | undefined {
			const view = viewsService.getViewWithId<SessionsView>(SessionsViewId);
			if (view?.offersGrouping(SessionsGrouping.Inbox)) {
				return view;
			}
			const embedded = locator.getEmbeddedView();
			return embedded?.offersGrouping(SessionsGrouping.Inbox) ? embedded : undefined;
		}

		run(accessor: ServicesAccessor): void {
			const view = this.getView(accessor.get(IViewsService), accessor.get(ISessionsViewLocator));
			if (!view) {
				return;
			}
			// In a host's title, such as the Chat view's, the toggle tells its checked state itself; from the title's overflow or the
			// Command Palette, the change would be silent. The Agents window's own header keeps telling it as it does.
			const fromToggle = view.isInboxToggleFocused();
			if (view.toggleInbox() && view.isHeaderInTitle && !fromToggle) {
				status(view.grouping === SessionsGrouping.Inbox ? localize('inboxModeOn', "Inbox Mode on.") : localize('inboxModeOff', "Inbox Mode off."));
			}
		}
	}));

	store.add(registerAction2(class SortByCreatedAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.sortByCreated',
				title: localize2('created', "Created"),
				category: SessionsCategories.Sessions,
				toggled: ContextKeyExpr.equals(SessionsViewSortingContext.key, SessionsSorting.Created),
				menu: [
					{ id: Menus.SessionsViewOrdering, group: '1_sort', order: 0 },
				]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setSorting(SessionsSorting.Created);
		}
	}));

	store.add(registerAction2(class SortByUpdatedAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.sortByUpdated',
				title: localize2('updated', "Updated"),
				category: SessionsCategories.Sessions,
				toggled: ContextKeyExpr.equals(SessionsViewSortingContext.key, SessionsSorting.Updated),
				menu: [
					{ id: Menus.SessionsViewOrdering, group: '1_sort', order: 1 },
				]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setSorting(SessionsSorting.Updated);
		}
	}));

	store.add(registerAction2(class GroupByWorkspaceAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.groupByWorkspace',
				title: localize2('workspace', "Workspace"),
				category: SessionsCategories.Sessions,
				toggled: ContextKeyExpr.equals(SessionsViewGroupingContext.key, SessionsGrouping.Workspace),
				menu: groupingMenuEntries(SessionsGrouping.Workspace, 1)
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setGrouping(SessionsGrouping.Workspace);
		}
	}));

	store.add(registerAction2(class GroupByRepositoryAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.groupByRepository',
				title: localize2('repository', "Repository"),
				category: SessionsCategories.Sessions,
				toggled: ContextKeyExpr.equals(SessionsViewGroupingContext.key, SessionsGrouping.Repository),
				menu: groupingMenuEntries(SessionsGrouping.Repository, 2)
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setGrouping(SessionsGrouping.Repository);
		}
	}));

	store.add(registerAction2(class GroupByTimeAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.groupByTime',
				title: localize2('time', "Time"),
				category: SessionsCategories.Sessions,
				toggled: ContextKeyExpr.equals(SessionsViewGroupingContext.key, SessionsGrouping.Date),
				menu: groupingMenuEntries(SessionsGrouping.Date, 0)
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setGrouping(SessionsGrouping.Date);
		}
	}));

	store.add(registerAction2(class GroupByEnvironmentAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.groupByEnvironment',
				title: localize2('groupByEnvironment', "Environment"),
				category: SessionsCategories.Sessions,
				toggled: SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Environment),
				menu: groupingMenuEntries(SessionsGrouping.Environment, 3),
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setGrouping(SessionsGrouping.Environment);
		}
	}));

	store.add(registerAction2(class GroupByLabelAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.groupByLabel',
				title: localize2('groupByLabel', "Label"),
				category: SessionsCategories.Sessions,
				toggled: SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Label),
				menu: groupingMenuEntries(SessionsGrouping.Label, 4),
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.setGrouping(SessionsGrouping.Label);
		}
	}));

	store.add(registerAction2(class ToggleCompactSessionsViewAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.toggleCompact',
				title: localize2('toggleCompactSessionsView', "Compact View"),
				category: SessionsCategories.Sessions,
				toggled: SessionsViewCompactContext,
				menu: [{
					id: Menus.SidebarSessionsHeader,
					group: '1_view',
					order: 0,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
				}, {
					id: MenuId.ViewTitle,
					group: '1_view',
					order: 0,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate(), ChatViewSessionsListTitleContext),
				}]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.toggleCompact();
		}
	}));

	store.add(registerAction2(class ToggleSeparateGroupsAndWorkspacesAction extends Action2 {
		constructor() {
			const when = ContextKeyExpr.and(SessionsViewGroupingContext.isEqualTo(SessionsGrouping.Workspace), SessionWorkspacesEnabledContext, ChatContextKeys.enabled);
			super({
				id: 'sessionsViewPane.toggleSeparateGroupsAndWorkspaces',
				title: SEPARATE_GROUPS_AND_WORKSPACES_LABEL,
				category: SessionsCategories.Sessions,
				toggled: SessionsViewSeparateGroupsAndWorkspacesContext,
				precondition: when,
				// The Agents window's Sessions view and the Chat view's sessions list; the phone offers it in its sort and group sheet
				menu: [{
					id: Menus.SidebarSessionsHeader,
					group: '1_view',
					order: 0.5,
					when: ContextKeyExpr.and(when, IsPhoneLayoutContext.negate()),
				}, {
					id: MenuId.ViewTitle,
					group: '1_view',
					order: 0.5,
					when: ContextKeyExpr.and(when, IsPhoneLayoutContext.negate(), ChatViewSessionsListTitleContext),
				}]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.toggleSeparateGroupsAndWorkspaces();
		}
	}));

	store.add(registerAction2(class ShowRecentWorkspaceSessionsAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.showRecentSessions',
				title: localize2('recent', "Recent"),
				category: SessionsCategories.Sessions,
				toggled: IsWorkspaceGroupCappedContext,
				menu: [{
					id: Menus.SessionsViewShow,
					group: SessionsViewShowGroup.Capping,
					order: 0,
					when: GroupedBySectionContext,
				}]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.sessionsControl?.setWorkspaceGroupCapped(true);
			IsWorkspaceGroupCappedContext.bindTo(accessor.get(IContextKeyService)).set(true);
		}
	}));

	store.add(registerAction2(class ShowAllWorkspaceSessionsAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.showAllSessions',
				title: localize2('all', "All"),
				category: SessionsCategories.Sessions,
				toggled: IsWorkspaceGroupCappedContext.negate(),
				menu: [{
					id: Menus.SessionsViewShow,
					group: SessionsViewShowGroup.Capping,
					order: 1,
					when: GroupedBySectionContext,
				}]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.sessionsControl?.setWorkspaceGroupCapped(false);
			IsWorkspaceGroupCappedContext.bindTo(accessor.get(IContextKeyService)).set(false);
		}
	}));

	store.add(registerAction2(class CollapseAllGroupsAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.collapseAllGroups',
				title: localize2('collapseAllGroups', "Collapse All Groups"),
				category: SessionsCategories.Sessions,
				menu: [
					{ id: Menus.SidebarSessionsHeader, group: '1_view', order: 1, when: ChatContextKeys.enabled },
					{ id: MenuId.ViewTitle, group: '1_view', order: 1, when: ChatViewSessionsListTitleContext },
				]
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			view?.sessionsControl?.collapseAllSections();
		}
	}));

	store.add(registerAction2(class RefreshSessionsAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.refresh',
				title: localize2('refresh', "Refresh Sessions"),
				icon: Codicon.refresh,
				f1: true,
				category: SessionsCategories.Sessions,
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			return view?.sessionsControl?.refresh();
		}
	}));

	store.add(registerAction2(class FindSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.find',
				title: localize2('find', "Find Session"),
				icon: Codicon.search,
				category: SessionsCategories.Sessions,
				keybinding: {
					// The list has its own find widget, so it takes over the keybindings of the tree's (`list.find`).
					weight: KeybindingWeight.SessionsContrib,
					when: ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey),
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyF,
					secondary: [KeyCode.F3],
				},
			});
		}
		override run(accessor: ServicesAccessor) {
			const view = getActiveSessionsView(accessor);
			return view?.openFind();
		}
	}));

	store.add(registerAction2(class ShowFocusedItemHoverAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsList.showFocusedItemHover',
				title: localize2('showFocusedItemHover', "Show Session Hover"),
				category: SessionsCategories.Sessions,
				keybinding: {
					weight: KeybindingWeight.WorkbenchContrib,
					when: ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey, SessionsListNestedStatusEnabledContext, ChatContextKeys.enabled),
					primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyI),
				},
			});
		}
		override run(accessor: ServicesAccessor): void {
			getActiveSessionsView(accessor)?.sessionsControl?.showFocusedItemHover();
		}
	}));

	store.add(KeybindingsRegistry.registerCommandAndKeybindingRule({
		id: 'sessionsViewPane.closeFind',
		weight: KeybindingWeight.SessionsContrib,
		when: ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey, SessionsListSearchOpenContext),
		primary: KeyCode.Escape,
		handler: accessor => getActiveSessionsView(accessor)?.sessionsControl?.closeFind(),
	}));

	store.add(registerAction2(class DeleteEmptySessionGroupAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsView.deleteEmptyGroup',
				title: localize2('deleteEmptyGroup', "Delete Group"),
				icon: Codicon.trash,
				menu: [{
					id: SessionGroupToolbarMenuId,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(SessionGroupIsEmptyContext, SessionGroupIsComparisonContext.negate()),
				}]
			});
		}
		run(accessor: ServicesAccessor, context?: ISessionGroupItem): void {
			if (!context || context.comparison) {
				return;
			}
			const sessionGroupsService = accessor.get(ISessionGroupsService);
			const hasSubgroups = sessionGroupsService.getTree().getSubgroups(context.group.id).length > 0;
			if (!hasSubgroups && sessionGroupsService.getSectionIdsInGroup(context.group.id).length === 0 && sessionGroupsService.getSessionIdsInGroup(context.group.id).length === 0) {
				deleteSessionGroupWithUndo(context.group.id, sessionGroupsService, accessor.get(ISessionComparisonService), accessor.get(ISessionsListUndoService));
			}
		}
	}));

	store.add(registerAction2(class PinSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.pinSession',
				title: localize2('pinSession', "Pin"),
				icon: Codicon.pin,
				menu: [{
					id: Menus.SessionItemToolbar,
					group: 'navigation',
					order: 1,
					when: ContextKeyExpr.and(
						SessionsListPromoteNewChatActionContext.negate(),
						ContextKeyExpr.equals(IsSessionPinnedContext.key, false),
						ContextKeyExpr.equals(SessionIsArchivedContext.key, false),
					),
				}, {
					id: SessionItemContextMenuId,
					group: SessionItemOrganizeMenuGroup,
					order: 1,
					when: ContextKeyExpr.and(
						ContextKeyExpr.equals(IsSessionPinnedContext.key, false),
						ContextKeyExpr.equals(SessionIsArchivedContext.key, false),
					),
				}]
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			if (!context) {
				return;
			}
			const sessions = Array.isArray(context) ? context : [context];
			const view = getActiveSessionsView(accessor);
			for (const session of sessions) {
				view?.sessionsControl?.pinSession(session);
			}
		}
	}));

	store.add(registerAction2(class UnpinSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.unpinSession',
				title: localize2('unpinSession', "Unpin"),
				icon: Codicon.pinned,
				menu: [{
					id: Menus.SessionItemToolbar,
					group: 'navigation',
					order: 1,
					when: ContextKeyExpr.and(
						SessionsListPromoteNewChatActionContext.negate(),
						ContextKeyExpr.equals(IsSessionPinnedContext.key, true),
						ContextKeyExpr.equals(SessionIsArchivedContext.key, false),
					),
				}, {
					id: SessionItemContextMenuId,
					group: SessionItemOrganizeMenuGroup,
					order: 1,
					when: ContextKeyExpr.and(
						ContextKeyExpr.equals(IsSessionPinnedContext.key, true),
						ContextKeyExpr.equals(SessionIsArchivedContext.key, false),
					),
				}]
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			if (!context) {
				return;
			}
			const sessions = Array.isArray(context) ? context : [context];
			const view = getActiveSessionsView(accessor);
			for (const session of sessions) {
				view?.sessionsControl?.unpinSession(session);
			}
		}
	}));

	store.add(registerAction2(class ToggleInboxHighPriorityAction extends Action2 {
		constructor() {
			const when = ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, ContextKeyExpr.equals(`config.${SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING}`, true));
			super({
				id: 'sessionsViewPane.toggleInboxHighPriority',
				title: localize2('markInboxHighPriority', "Mark as High Priority"),
				toggled: { condition: SessionItemIsHighPriorityContext, title: localize('removeInboxHighPriority', "Remove High Priority") },
				precondition: when,
				menu: { id: SessionItemContextMenuId, group: SessionItemOrganizeMenuGroup, order: 1.1, when },
			});
		}
		run(accessor: ServicesAccessor, context: ISession | ISession[]): void {
			if (!context || !accessor.get(IConfigurationService).getValue<boolean>(SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING)) {
				return;
			}
			const sessions = Array.isArray(context) ? context : [context];
			const model = accessor.get(ISessionsListModelService);
			const ids = model.highPrioritySessionIds.get();
			model.setHighPriority(sessions, sessions.some(session => !ids.has(session.sessionId)));
		}
	}));

	store.add(registerAction2(class AcknowledgeInboxSessionAction extends Action2 {
		constructor() {
			super({
				id: ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID,
				title: localize2('inboxAcknowledge', "Acknowledge"),
				tooltip: localize('inboxAcknowledgeTooltip', "Acknowledge: Move to Acknowledged until new activity"),
				icon: Codicon.eye,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext),
				menu: [Menus.SessionItemToolbar, SessionItemContextMenuId].map(id => ({
					id,
					group: id === Menus.SessionItemToolbar ? 'navigation' : '1_state',
					order: 0.5,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionIsArchivedContext.negate(),
						id === Menus.SessionItemToolbar ? SessionItemCanAcknowledgeContext : SessionItemInboxStateContext.notEqualsTo('done')),
				})),
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			triageSessions(accessor.get(ISessionsListModelService), accessor.get(ISessionsListUndoService), getSessionActionTargets(accessor, context), 'done');
		}
	}));

	store.add(registerAction2(class ResumeInboxSessionAction extends Action2 {
		constructor() {
			super({
				id: RESUME_INBOX_SESSION_COMMAND_ID,
				title: localize2('inboxResume', "Return to Inbox"),
				icon: Codicon.inbox,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext),
				menu: [Menus.SessionItemToolbar, SessionItemContextMenuId].map(id => ({
					id,
					group: id === Menus.SessionItemToolbar ? 'navigation' : '1_state',
					order: id === Menus.SessionItemToolbar ? 0.5 : 1,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionIsArchivedContext.negate(), IsSessionPinnedContext.negate(), SessionItemInboxStateContext.notEqualsTo('')),
				})),
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			triageSessions(accessor.get(ISessionsListModelService), accessor.get(ISessionsListUndoService), getSessionActionTargets(accessor, context), undefined);
		}
	}));

	store.add(registerAction2(class SnoozeInboxSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.inboxSnooze',
				title: localize2('inboxSnooze', "Snooze..."),
				icon: Codicon.history,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext),
				menu: [{
					id: SessionItemContextMenuId,
					group: '1_state',
					order: 1.5,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionIsArchivedContext.negate()),
				}],
			});
		}
		async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			const sessions = getSessionActionTargets(accessor, context);
			const quickInput = accessor.get(IQuickInputService);
			const modelService = accessor.get(ISessionsListModelService);
			const undoService = accessor.get(ISessionsListUndoService);
			const now = new Date();
			const morning = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).getTime();
			const picked = await quickInput.pick([
				{ label: localize('snoozeTenMinutes', "In 10 Minutes"), value: now.getTime() + 10 * 60 * 1000 },
				{ label: localize('snoozeThirtyMinutes', "In 30 Minutes"), value: now.getTime() + 30 * 60 * 1000 },
				{ label: localize('snoozeHour', "In One Hour"), value: now.getTime() + 60 * 60 * 1000 },
				{ label: localize('snoozeTomorrow', "Tomorrow Morning"), value: morning(1) },
				{ label: localize('snoozeWeek', "In One Week"), value: morning(7) },
				{ label: localize('snoozeActivity', "Until New Activity"), value: 'untilActivity' as const },
				{ label: localize('snoozeDate', "Pick a Date and Time..."), value: 'custom' as const },
			], { placeHolder: localize('snoozeReturnPlaceholder', "When should these sessions leave On hold? They will return to Inbox or Working based on their activity.") });
			if (!picked) {
				return;
			}
			let action: SessionInboxAction;
			if (picked.value === 'custom') {
				const date = await pickDateTime(quickInput, {
					title: localize('snoozeDateTitle', "Snooze Until"),
					confirmLabel: localize('snoozeDateConfirm', "Snooze"),
					hint: localize('snoozeDateHint', "Pick a day and time. Times use this device's time zone."),
					summary: value => localize('snoozeDateSummary', "Snooze until {0}", value.toLocaleString(undefined, { timeZoneName: 'short' })),
				});
				if (!date) {
					return;
				}
				action = date.getTime();
			} else {
				action = picked.value;
			}
			triageSessions(modelService, undoService, sessions, action);
		}
	}));

	store.add(registerAction2(class MergeInboxPullRequestAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.inboxMergePullRequest',
				title: localize2('inboxMergePullRequest', "Merge Pull Request"),
				icon: Codicon.gitMerge,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionItemCanMergePullRequestContext, SessionItemIsMultiSelectionContext.negate()),
				menu: [{
					id: SessionItemContextMenuId,
					group: '1_state',
					order: 0,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionIsArchivedContext.negate(), SessionItemCanMergePullRequestContext),
				}],
			});
		}
		async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			const sessions = getSessionActionTargets(accessor, context);
			const session = sessions.length === 1 ? sessions[0] : undefined;
			const attention = accessor.get(ISessionAttentionService).sessionAttention.get();
			const model = accessor.get(ISessionsListModelService);
			const merge = session && !session.isArchived.get()
				&& attention.get(session.sessionId)?.tab === InboxTab.ReadyToMerge
				&& getSessionInboxSection(session, model.getInboxState(session), undefined, attention.get(session.sessionId)) === SessionInboxSection.ReadyForYou
				? getInboxPullRequestMergeOperation(session) : undefined;
			if (!merge) {
				throw new Error(localize('inboxMergeUnavailable', "This pull request is no longer available to merge."));
			}
			await merge.changeset.invokeOperation(merge.operation.id);
		}
	}));

	store.add(registerAction2(class HoldInboxSessionAction extends Action2 {
		constructor() {
			super({
				id: HOLD_INBOX_SESSION_COMMAND_ID,
				title: localize2('inboxHold', "Put on Hold"),
				icon: Codicon.history,
				precondition: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext),
				menu: [{
					id: SessionItemContextMenuId,
					group: '1_state',
					order: 1.25,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, InboxModeContext, SessionIsArchivedContext.negate(), SessionItemInboxStateContext.notEqualsTo('hold')),
				}],
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			triageSessions(accessor.get(ISessionsListModelService), accessor.get(ISessionsListUndoService), getSessionActionTargets(accessor, context), 'hold');
		}
	}));

	store.add(registerAction2(class ShowAutomationSessionInListAction extends Action2 {
		constructor() {
			super({
				id: SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID,
				title: localize2('showAutomationSessionInList', "Show in Sessions List"),
				menu: [{
					id: Menus.AutomationsHistoryItemContext,
					group: SessionItemOrganizeMenuGroup,
					order: 1,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						ChatAutomationsEnabledContext,
						SessionItemIsAutomationContext,
						SessionItemIsInSessionsListContext.negate(),
						SessionIsArchivedContext.negate(),
					),
				}],
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			const sessions = getSessionActionTargets(accessor, context).filter(session => isAutomationSession(session) && !session.isArchived.get());
			if (sessions.length === 0) {
				return;
			}
			accessor.get(ISessionsListModelService).showAutomationSessions(sessions);
			status(sessions.length === 1
				? localize('automationSessionShownInList', "{0} is now shown in the Sessions list.", sessions[0].title.get())
				: localize('automationSessionsShownInList', "{0} sessions are now shown in the Sessions list.", sessions.length));
		}
	}));

	store.add(registerAction2(class HideAutomationSessionFromListAction extends Action2 {
		constructor() {
			super({
				id: HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID,
				title: localize2('hideAutomationSessionFromList', "Hide from Sessions List"),
				menu: [SessionItemContextMenuId, Menus.AutomationsHistoryItemContext].map(id => ({
					id,
					group: SessionItemOrganizeMenuGroup,
					order: 2,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						ChatAutomationsEnabledContext,
						SessionItemIsAutomationContext,
						SessionItemIsInSessionsListContext,
					),
				})),
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			const sessions = getSessionActionTargets(accessor, context).filter(isAutomationSession);
			if (sessions.length === 0) {
				return;
			}
			const undo = accessor.get(ISessionsListModelService).hideAutomationSessions(sessions);
			const offered = accessor.get(ISessionsListUndoService).offerUndo({
				kind: 'hideAutomationSessions',
				count: sessions.length,
				message: count => localize('automationSessionsHiddenNotice', "{0} hidden from the Sessions list", count),
				help: localize('automationSessionsHiddenNoticeHelp', "This notice appears after hiding automation sessions from the Sessions list. They are still shown in Automations. Undo lists them in the Sessions list again, except sessions you have shown or hidden since."),
				undo: async () => {
					undo();
					status(localize('automationSessionsHiddenUndone', "Sessions listed again."));
				},
			});
			if (!offered) {
				status(sessions.length === 1
					? localize('automationSessionHiddenFromList', "{0} is now shown only in Automations.", sessions[0].title.get())
					: localize('automationSessionsHiddenFromList', "{0} sessions are now shown only in Automations.", sessions.length));
			}
		}
	}));

	store.add(registerAction2(class HideCanvasSessionFromListAction extends Action2 {
		constructor() {
			super({
				id: HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID,
				title: localize2('hideCanvasSessionFromList', "Hide from Sessions List"),
				menu: [{
					id: SessionItemContextMenuId,
					group: SessionItemOrganizeMenuGroup,
					order: 3,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						SessionItemHasPinnedCanvasContext,
						SessionItemIsAutomationContext.negate(),
						SessionItemIsInSessionsListContext,
						SessionIsArchivedContext.negate(),
					),
				}],
			});
		}
		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			// A session is hidden only while a canvas of it is in the sidebar, which still lists it.
			const pinnedCanvases = accessor.get(IPinnedCanvasService).entries.get();
			const sessions = getSessionActionTargets(accessor, context).filter(session => !isAutomationSession(session) && !session.isArchived.get()
				&& pinnedCanvases.some(entry => isPinnedCanvasOwnedBy(entry.identity, session)));
			if (sessions.length === 0) {
				return;
			}
			const undo = accessor.get(ISessionsListModelService).hideCanvasSessions(sessions);
			const offered = accessor.get(ISessionsListUndoService).offerUndo({
				kind: 'hideCanvasSessions',
				count: sessions.length,
				message: count => localize('canvasSessionsHiddenNotice', "{0} hidden from the Sessions list", count),
				help: localize('canvasSessionsHiddenNoticeHelp', "This notice appears after hiding sessions whose canvas is in the sidebar from the Sessions list. Their canvases stay in the sidebar. Undo lists them in the Sessions list again, except sessions you have shown or hidden since."),
				undo: async () => {
					undo();
					status(localize('canvasSessionsHiddenUndone', "Sessions listed again."));
				},
			});
			if (!offered) {
				status(sessions.length === 1
					? localize('canvasSessionHiddenFromList', "{0} is now shown only through its canvas in the sidebar.", sessions[0].title.get())
					: localize('canvasSessionsHiddenFromList', "{0} sessions are now shown only through their canvas in the sidebar.", sessions.length));
			}
		}
	}));

	store.add(KeybindingsRegistry.registerKeybindingRule({
		id: ARCHIVE_SESSION_COMMAND_ID,
		weight: KeybindingWeight.SessionsContrib,
		when: ContextKeyExpr.and(
			IsSessionsWindowContext,
			SessionsViewFocusedContext,
			WorkbenchListFocusContextKey,
		),
		primary: KeyCode.Delete,
		mac: { primary: KeyMod.CtrlCmd | KeyCode.Backspace },
	}));

	store.add(registerAction2(class ImportSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.importSession',
				title: localize2('importSession', "Import"),
				icon: Codicon.chatImport,
				precondition: ChatContextKeys.enabled,
				menu: [Menus.SessionItemToolbar, SessionItemContextMenuId].map(id => ({
					id,
					group: 'navigation',
					order: id === Menus.SessionItemToolbar ? 1.5 : 3,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionItemCanImportContext, SessionIsArchivedContext.negate()),
				})),
			});
		}

		async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			const sessions = getSessionActionTargets(accessor, context).filter(session =>
				session.isExternal?.get() === true && session.capabilities.get().supportsImport && !session.isArchived.get());
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			for (const session of sessions) {
				await sessionsManagementService.importSession(session);
			}
			if (sessions.length > 0) {
				status(sessions.length === 1
					? localize('sessionImported', "Imported {0}.", sessions[0].title.get())
					: localize('sessionsImported', "Imported {0} sessions.", sessions.length));
			}
		}
	}));

	store.add(registerAction2(class OpenParentSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.list.openParentSession',
				title: localize2('openParentSession', "Open Parent Session"),
				icon: Codicon.typeHierarchySuper,
				f1: false,
				menu: [{
					id: Menus.SessionChatItemContext,
					group: 'navigation',
					order: 1,
					when: SessionChatItemIsStandaloneContext,
				}, {
					id: Menus.SessionChatItemToolbar,
					group: 'navigation',
					order: 0,
					when: SessionChatItemIsStandaloneContext,
				}],
			});
		}

		override run(accessor: ServicesAccessor, context?: ISessionChatItem): void {
			if (!context) {
				return;
			}
			getActiveSessionsView(accessor)?.sessionsControl?.openSession(context.session);
		}
	}));

	store.add(registerAction2(class MoveSessionListChatUpAction extends BaseMoveSessionListChatAction {
		constructor() {
			super('up');
		}
	}));

	store.add(registerAction2(class MoveSessionListChatDownAction extends BaseMoveSessionListChatAction {
		constructor() {
			super('down');
		}
	}));

	store.add(registerAction2(class RenameFocusedSessionGroupAction extends Action2 {
		constructor() {
			super({
				id: RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID,
				title: localize2('renameFocusedSessionGroup', "Rename Focused Group"),
				keybinding: {
					primary: KeyCode.F2,
					weight: KeybindingWeight.SessionsContrib,
					when: ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey, SessionsListFocusedGroupContext, AppearanceCustomizationEnabledContext),
				},
			});
		}
		run(accessor: ServicesAccessor): void {
			const list = getActiveSessionsView(accessor)?.sessionsControl;
			const group = list?.getFocusedGroup();
			if (group && !group.comparison) {
				list?.beginRenameGroup(group.group.id);
			}
		}
	}));

	store.add(registerAction2(class RenameSessionAction extends Action2 {
		constructor() {
			super({
				id: RENAME_SESSION_COMMAND_ID,
				title: localize2('renameSession', "Rename..."),
				icon: Codicon.edit,
				precondition: SessionItemIsMultiSelectionContext.negate(),
				keybinding: {
					primary: KeyCode.F2,
					weight: KeybindingWeight.SessionsContrib,
					// In the sessions list of either window; in a chat's input only in the Agents window
					when: ContextKeyExpr.or(
						ContextKeyExpr.and(SessionsViewFocusedContext, WorkbenchListFocusContextKey, ContextKeyExpr.or(SessionsListFocusedGroupContext.negate(), AppearanceCustomizationEnabledContext.negate())),
						ContextKeyExpr.and(IsSessionsWindowContext, ChatContextKeys.inChatSession, SessionSupportsRenameContext),
					),
				},
				menu: [{
					id: SessionItemContextMenuId,
					group: '4_manage',
					order: 2,
					when: SessionSupportsRenameContext,
				}]
			});
		}
		async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			const focusedSessions = context ? undefined : getFocusedSessionListTargets(accessor);
			const session = getSessionActionTargets(accessor, context)[0];
			if (!session || !session.capabilities.get().supportsRename) {
				return;
			}
			if (focusedSessions?.includes(session)) {
				const view = getActiveSessionsView(accessor);
				if (view?.sessionsControl?.beginRenameSession(session)) {
					return;
				}
			}
			const quickInputService = accessor.get(IQuickInputService);
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const newTitle = await quickInputService.input({
				value: session.title.get(),
				prompt: localize('renameSession.prompt', "New agent session title"),
				validateInput: async value => {
					if (!value.trim()) {
						return localize('renameSession.empty', "Title cannot be empty");
					}
					return undefined;
				}
			});
			if (newTitle) {
				const trimmedTitle = newTitle.trim();
				if (trimmedTitle && trimmedTitle !== session.title.get().trim()) {
					await sessionsManagementService.renameSession(session, trimmedTitle);
				}
			}
		}
	}));

	store.add(registerAction2(class DeleteSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.deleteSession',
				title: localize2('deleteSession', "Delete..."),
				menu: [{
					id: SessionItemContextMenuId,
					group: '4_manage',
					order: 3,
					when: SessionSupportsDeleteContext,
				}]
			});
		}
		async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<void> {
			if (!context) {
				return;
			}
			const sessions = (Array.isArray(context) ? context : [context]).filter(session => session.capabilities.get().supportsDelete);
			if (sessions.length === 0) {
				return;
			}

			const dialogService = accessor.get(IDialogService);
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const navigationService = accessor.get(ISessionsNavigationService);
			const listModelService = accessor.get(ISessionsListModelService);
			const undoService = accessor.get(ISessionsListUndoService);

			// Without Undo, such as in the web, the sessions are deleted right away.
			const undoable = undoService.canOfferUndo({ commits: true });
			const confirmed = await dialogService.confirm({
				message: sessions.length === 1
					? localize('deleteSession.confirm', "Are you sure you want to delete this session?")
					: localize('deleteSessions.confirm', "Are you sure you want to delete {0} sessions?", sessions.length),
				detail: undoable ? undefined : localize('deleteSession.detail', "This action cannot be undone."),
				primaryButton: localize('deleteSession.delete', "Delete")
			});
			if (!confirmed.confirmed) {
				return;
			}

			// Providers can't restore deleted sessions, so deleting waits until it can no longer be undone.
			const hidden = listModelService.hideSessionsProvisionally(sessions);
			const offered = undoService.offerUndo({
				kind: 'deleteSessions',
				count: sessions.length,
				message: count => localize('sessionsDeleted', "{0} deleted", count),
				help: localize('deleteSessionsNoticeHelp', "This notice appears after deleting sessions. The sessions are deleted when the notice disappears. Undo keeps them."),
				undo: async () => {
					hidden.dispose();
					status(localize('sessionsDeleteUndone', "Sessions restored."));
				},
				commit: async () => {
					try {
						await sessionsManagementService.deleteSessions(sessions);
					} catch (err) {
						dialogService.error(sessions.length === 1
							? localize('deleteSession.error', "Failed to delete the session: {0}", toErrorMessage(err))
							: localize('deleteSessions.error', "Failed to delete the sessions: {0}", toErrorMessage(err)));
					} finally {
						hidden.dispose();
					}
				},
			});
			if (offered) {
				await Promise.all(sessions.map(session => navigationService.closeSession(session)));
			}
		}
	}));

	store.add(registerAction2(class MarkAllNestedSessionsReadAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.markAllNestedRead',
				title: localize2('markAllNestedRead', "Mark Nested Sessions as Read"),
				menu: [{
					id: SessionItemContextMenuId,
					group: '1_state',
					order: 2,
					when: SessionItemHasUnreadNestedSessionsContext,
				}]
			});
		}

		run(accessor: ServicesAccessor, context?: ISession | ISession[]): void {
			if (!context) {
				return;
			}
			const sessions = Array.isArray(context) ? context : [context];
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const hideSideChats = accessor.get(ISideChatPlacementService).inSidePane.get();
			void Promise.all(sessions.map(session => {
				if (session.isArchived.get() || session.capabilities.get().supportsIndependentChatReadState !== true) {
					return;
				}
				return sessionsManagementService.markChatsRead(session, getSessionListChats(session, undefined, false, hideSideChats).filter(chat => !chat.isRead.get()));
			})).catch(onUnexpectedError);
		}
	}));

	for (const [menu, submenu] of [
		[Menus.SessionItemContextMenu, Menus.SessionItemOpenIn],
		[Menus.SessionChatItemContext, Menus.SessionChatItemOpenIn],
	]) {
		store.add(MenuRegistry.appendMenuItem(menu, {
			title: localize2('openIn', "Open in"),
			submenu,
			group: 'navigation',
			order: 1,
			when: ContextKeyExpr.and(ChatContextKeys.enabled, IsSessionsWindowContext),
		}));
	}

	return store;
}
