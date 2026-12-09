/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPendingSessionItem, isPendingSessionItem } from './pendingSessions.js';
import '../media/sessionsList.css';
import '../media/disclosure.css';
import { IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IChat, ISession, ISessionEnvironment, SessionStatus } from '../../../../services/sessions/common/session.js';
import { ISessionGroup } from '../sessionGroupsService.js';
import { ISessionLabel } from '../sessionLabelsService.js';
import { IPinnedCanvas } from '../pinnedCanvases.js';

/** The section that lists pinned canvases and starts sessions with a new canvas. Its type keys its header actions. */
export const CANVASES_SECTION_ID = 'canvases';

export const SessionItemContextMenuId = MenuId.SessionItemContextMenu;
/** The session context menu group that changes where a session is listed: Pin, the group membership actions, then Move to Session.... */
export const SessionItemOrganizeMenuGroup = '2_organize';
export const SessionSectionToolbarMenuId = new MenuId('SessionSectionToolbar');
export const SessionGroupToolbarMenuId = new MenuId('SessionGroupToolbar');
export const NEW_SESSION_FOR_WORKSPACE_ACTION_ID = 'sessionsView.sectionNewSession';
export const NEW_SESSION_IN_GROUP_ACTION_ID = 'sessionsView.newSessionInGroup';
export const RENAME_SESSION_GROUP_ACTION_ID = 'sessions.renameGroupAction';
/**
 * The focused group's shortcuts for {@link NEW_SESSION_IN_GROUP_ACTION_ID} and {@link RENAME_SESSION_GROUP_ACTION_ID}.
 * They are separate commands so that, while the appearance setting is off, the group actions have no keybinding to show.
 */
export const NEW_SESSION_IN_FOCUSED_GROUP_COMMAND_ID = 'sessionsView.newSessionInFocusedGroup';
export const RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID = 'sessions.renameFocusedGroup';
/** Starts a new session like a repository section's most recent session in one environment. Arguments: the section and the environment id. */
export const NEW_SESSION_IN_ENVIRONMENT_ACTION_ID = 'sessionsView.sectionNewSessionInEnvironment';

/** Controls whether the empty default Chats group is shown in the sessions list. */
export const SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING = 'sessions.list.showEmptyDefaultGroups';
export const SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING = 'sessions.list.showUnreadInCollapsedSections';
export const SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING = 'sessions.list.showArchivedByDefault';
/** Controls whether the rows within a section are indented to show their hierarchy below the section header. */
export const SESSIONS_LIST_INDENT_ITEMS_SETTING = 'sessions.list.indentItems';
/** Whether pinned canvases are listed in a Canvases section, which can also start a session with a new canvas. */
export const SESSIONS_LIST_CANVASES_SECTION_SETTING = 'sessions.list.canvasesSection';
/** Starts a session with a new canvas, which the Canvases section offers. */
export const NEW_CANVAS_SESSION_COMMAND_ID = 'workbench.action.agentSessions.newCanvasSession';

export const IsSessionPinnedContext = new RawContextKey<boolean>('sessionItem.isPinned', false);
export const SessionItemInboxStateContext = new RawContextKey<string>('sessionItem.inboxState', '');
export const SessionItemCanAcknowledgeContext = new RawContextKey<boolean>('sessionItem.canAcknowledge', false);
export const SessionItemCanMergePullRequestContext = new RawContextKey<boolean>('sessionItem.canMergePullRequest', false);
export const SessionItemStatusContext = new RawContextKey<SessionStatus>('sessionItem.status', SessionStatus.Completed);
export const SessionItemHasUnreadNestedSessionsContext = new RawContextKey<boolean>('sessionItem.hasUnreadNestedSessions', false);
export const SessionChatItemCanRenameContext = new RawContextKey<boolean>('sessionChatItem.canRename', false);
export const SessionChatItemCanArchiveContext = new RawContextKey<boolean>('sessionChatItem.canArchive', false);
export const SessionChatItemCanDeleteContext = new RawContextKey<boolean>('sessionChatItem.canDelete', false);
/** Whether the chat item's chat can move out of its session, e.g. into a new session: its provider moves chats and the chat is movable. */
export const SessionChatItemCanMoveContext = new RawContextKey<boolean>('sessionChatItem.canMove', false);
/** Whether another session can take the chat item's chat as its last chat. */
export const SessionChatItemHasMoveDestinationContext = new RawContextKey<boolean>('sessionChatItem.hasMoveDestination', false);
/** Whether another session can take the session item's session as its last chat. */
export const SessionItemHasMoveDestinationContext = new RawContextKey<boolean>('sessionItem.hasMoveDestination', false);
export const SessionChatItemIsArchivedContext = new RawContextKey<boolean>('sessionChatItem.isArchived', false);
export const SessionChatItemIsReadContext = new RawContextKey<boolean>('sessionChatItem.isRead', true);
/** Whether the chat item's chat can be marked read or unread on its own: it is its session's main chat, or its session tracks read state per chat. */
export const SessionChatItemCanSetReadStateContext = new RawContextKey<boolean>('sessionChatItem.canSetReadState', false);
export const SessionChatItemIsUntitledContext = new RawContextKey<boolean>('sessionChatItem.isUntitled', false);
/** Whether the chat row stands on its own in its section instead of being nested under its session's row. */
export const SessionChatItemIsStandaloneContext = new RawContextKey<boolean>('sessionChatItem.isStandalone', false);
export const SessionChatItemCanMoveUpContext = new RawContextKey<boolean>('sessionChatItem.canMoveUp', false);
export const SessionChatItemCanMoveDownContext = new RawContextKey<boolean>('sessionChatItem.canMoveDown', false);
export const SessionsListFocusedChatItemContext = new RawContextKey<boolean>('sessionsList.focusedChatItem', false);
export const SessionsListFocusedGroupContext = new RawContextKey<boolean>('sessionsList.focusedGroup', false);
/** Whether the focused session item currently belongs to a user group. */
export const SessionItemInGroupContext = new RawContextKey<boolean>('sessionItem.inGroup', false);
export const SessionItemInExternalSectionContext = new RawContextKey<boolean>('sessionItem.inExternalSection', false);
export const SessionItemIsCloudContext = new RawContextKey<boolean>('sessionItem.isCloud', false);
export const SessionItemCanImportContext = new RawContextKey<boolean>('sessionItem.canImport', false);
/** Whether the session item is the session of an automation run. */
export const SessionItemIsAutomationContext = new RawContextKey<boolean>('sessionItem.isAutomation', false);
/** Whether a canvas of the session item is pinned to the sidebar. */
export const SessionItemHasPinnedCanvasContext = new RawContextKey<boolean>('sessionItem.hasPinnedCanvas', false);
/** Whether the session item belongs in the Sessions list. Automation sessions only do once they are shown there. */
export const SessionItemIsInSessionsListContext = new RawContextKey<boolean>('sessionItem.isInSessionsList', false);
export const SessionSectionTypeContext = new RawContextKey<string>('sessionSection.type', '');
export const SessionSectionHasGitHubRepositoryContext = new RawContextKey<boolean>('sessionSection.hasGitHubRepository', false);
export const SessionSectionHasNonCloudRepositoryContext = new RawContextKey<boolean>('sessionSection.hasNonCloudRepository', false);
/** Whether a section lists sessions, unlike the row of a workspace without any. */
export const SessionSectionHasSessionsContext = new RawContextKey<boolean>('sessionSection.hasSessions', false);
/** Whether a section has a {@link ISessionSection.rootFolder}. */
export const SessionSectionHasRootFolderContext = new RawContextKey<boolean>('sessionSection.hasRootFolder', false);
/** What a workspace row under the separate Workspaces header lists: a workspace the workspaces service knows (`known`), or a folder (`folder`). */
export const SessionSectionWorkspaceKindContext = new RawContextKey<'known' | 'folder' | ''>('sessionSection.workspaceKind', '');
/** Whether a workspace row under the separate Workspaces header lists a workspace on this computer, which an editor window can open. */
export const SessionSectionWorkspaceIsLocalContext = new RawContextKey<boolean>('sessionSection.workspaceIsLocal', false);
/** Whether what a section opens in a window is on this computer: its workspace file or folder, else its {@link ISessionSection.rootFolder}. */
export const SessionSectionOpensLocallyContext = new RawContextKey<boolean>('sessionSection.opensLocally', false);
export const SessionGroupHasVisibleSessionsContext = new RawContextKey<boolean>('sessionGroup.hasVisibleSessions', false);
export const SessionGroupIsEmptyContext = new RawContextKey<boolean>('sessionGroup.isEmpty', false);
export const SessionGroupIsComparisonContext = new RawContextKey<boolean>('sessionGroup.isComparison', false);

export enum SessionsGrouping {
	Workspace = 'workspace',
	Repository = 'repository',
	Environment = 'environment',
	Date = 'date',
	/** By the primary label of each session, which the session labels service owns. */
	Label = 'label',
	Inbox = 'inbox',
}

export enum SessionsSorting {
	Created = 'created',
	Updated = 'updated',
}

export interface ISessionSection {
	readonly id: string;
	readonly collapseStateId?: string;
	/** The collapse state when this section groups rows in the separate navigation list. */
	readonly navigationCollapsed?: boolean;
	readonly label: string;
	readonly sessions: ISession[];
	/** The sessions the header counts and summarizes when they differ from its own {@link sessions}, such as those of the groups and sections pinned in the Pinned section too. */
	readonly summarySessions?: readonly ISession[];
	readonly pendingItems?: readonly IPendingSessionItem[];
	/** The repository of a repository section. */
	readonly repository?: ISessionRepository;
	readonly environment?: ISessionEnvironment;
	/** The label of a section of Group by Label. */
	readonly sessionLabel?: ISessionLabel;
	/** The nodes of the workspaces whose sessions a section of Group by Label lists, before the sessions without a workspace. */
	readonly subsections?: readonly ISessionSection[];
	/** The pinned canvas a navigation row opens. */
	readonly pinnedCanvas?: IPinnedCanvas;
	/**
	 * The root folder (the project or repository folder, never a session's worktree) of a workspace or repository section:
	 * the root of its first session that has one. Unset when none of its sessions has a folder, or when that root is a cloud
	 * folder.
	 */
	readonly rootFolder?: URI;
	/**
	 * The local `.code-workspace` file that the session of {@link rootFolder} records as created in, of a workspace section:
	 * what opening the section opens, rather than the root folder. Unset for a session created for folders alone.
	 */
	readonly workspaceFile?: URI;
	/** The workspace that a section of Group by Workspace lists: a row under the separate Workspaces header, or a section whose sessions are all in it. */
	readonly workspace?: ISessionSectionWorkspace;
	/**
	 * The user's workspaces that a workspace row without sessions lists under its label while Group by Workspace keeps
	 * groups and workspaces together: several when their names are the same. New sessions of the row start in one of them.
	 */
	readonly listedWorkspaces?: readonly URI[];
}

/** A workspace that a section lists: its `.code-workspace` file, or the folder a standalone workspace is. */
export interface ISessionSectionWorkspace {
	readonly uri: URI;
	/** The workspace's icon and color, from its workspace file: a theme color ID or a custom `#rrggbb`. */
	readonly icon?: string;
	readonly color?: string;
	/** Whether the workspaces service knows the workspace, which it can edit and remove, rather than only its folder. */
	readonly known: boolean;
	/** Whether {@link uri} is a session's default folder rather than a `.code-workspace` file: unknown, it shows as a folder. */
	readonly folder?: true;
}

/** A GitHub repository that sessions work in, whichever environment they run in. */
export interface ISessionRepository {
	readonly owner: string;
	readonly name: string;
}

/**
 * A user-created group rendered as a section-like header. Carries the backing
 * {@link ISessionGroup} plus its currently-visible member sessions and whether
 * the header should render its inline name editor. Its subgroups render above
 * its own sessions.
 */
export interface ISessionGroupItem {
	readonly group: ISessionGroup;
	/** How many groups the group is nested in: 0 for a top-level group. */
	readonly depth: number;
	/** The group's own visible sessions, not those of its subgroups. */
	readonly sessions: ISession[];
	/** The visible sessions of the group and of its subgroups at any depth. */
	readonly subtreeSessions: readonly ISession[];
	/** Whether the group has neither member sessions nor subgroups. */
	readonly isEmpty: boolean;
	readonly editing: boolean;
	readonly comparison?: {
		readonly id: string;
		readonly title: string;
		readonly launching: boolean;
		readonly summary: (reader?: IReader) => string;
		readonly configuration: string;
	};
}

export interface ISessionShowMore {
	readonly showMore: true;
	/** What the row reveals: a section's sessions, or the grouping sections capping hides. */
	readonly kind: 'sessions' | 'folders' | 'repositories' | 'environments';
	readonly mode: 'more' | 'less';
	readonly sectionId: string;
	/** Stable identity of the show more/show less state this row toggles. */
	readonly stateId: string;
	readonly sectionLabel: string;
	readonly remainingCount: number;
}

/** Synthetic row shown when a section is empty, or a notification that invites an action. */
export interface ISessionPlaceholder {
	readonly placeholder: true;
	readonly sectionId: string;
	/** Tells it apart from another placeholder in the same section, such as the section's empty state. */
	readonly id?: string;
	readonly label: string;
	readonly hover?: string;
	readonly notification?: {
		readonly action: { readonly id: string; readonly label: string };
		readonly dismiss: { readonly id: string; readonly label: string };
	};
}

export class SessionChatItem {
	constructor(
		readonly session: ISession,
		readonly chat: IChat,
		readonly isLast?: boolean,
		/**
		 * Whether the chat has its own row in a section rather than being
		 * nested under its session's row: a done chat of a session that is
		 * not done, listed in the Done section.
		 */
		readonly standalone?: boolean,
		/**
		 * The session the chat is still in while a pending move shows it as a
		 * chat of {@link session}, where the move puts it: the main chat of a
		 * session moving under another session. Opening the row opens this
		 * session, and the row offers no other actions until the move ends.
		 */
		readonly movingFrom?: ISession,
	) { }
}

export type ISessionChatItem = SessionChatItem;

/** Where a comparison participant session sits in its group's connector line. */
export type SessionGroupConnectorPosition = 'middle' | 'last';

export type SessionListItem = ISession | SessionChatItem | ISessionSection | ISessionGroupItem | ISessionShowMore | ISessionPlaceholder | IPendingSessionItem;

export function isSessionChatItem(item: SessionListItem): item is ISessionChatItem {
	return item instanceof SessionChatItem;
}

export function isSessionGroupItem(item: SessionListItem): item is ISessionGroupItem {
	return 'group' in item;
}

export function isSessionSection(item: SessionListItem): item is ISessionSection {
	return !isSessionGroupItem(item) && 'sessions' in item && Array.isArray((item as ISessionSection).sessions);
}

export function isSessionShowMore(item: SessionListItem): item is ISessionShowMore {
	return 'showMore' in item && (item as ISessionShowMore).showMore === true;
}

export function isSessionPlaceholder(item: SessionListItem): item is ISessionPlaceholder {
	return 'placeholder' in item && (item as ISessionPlaceholder).placeholder === true;
}

export function isSessionItem(item: SessionListItem): item is ISession {
	return !isPendingSessionItem(item) && !isSessionChatItem(item) && !isSessionGroupItem(item) && !isSessionSection(item) && !isSessionShowMore(item) && !isSessionPlaceholder(item);
}

/** Whether the search of the Sessions list is open, so that Escape in the list closes it. */
export const SessionsListSearchOpenContext = new RawContextKey<boolean>('sessionsListSearchOpen', false, localize('sessionsListSearchOpen', "Whether the search of the Sessions list is open."));
