/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/**
 * Command identifiers for session-view actions that are invoked from more than
 * one layer. Kept in `vs/sessions/common` so both the action registration under
 * `vs/sessions/contrib` and callers under `vs/sessions/browser` can share them
 * without crossing the sessions layering rules.
 */

/** Toggles the side pane (editor area and auxiliary bar). Registered in `baseSessionLayoutController.ts`. */
export const TOGGLE_SIDE_PANEL_COMMAND_ID = 'workbench.action.agentToggleSidePanel';

/** Maximizes the editor area of the desktop side pane over the Sessions list and the chat. Registered in `editor.contribution.ts`. */
export const MAXIMIZE_EDITOR_AREA_COMMAND_ID = 'workbench.action.agentSessions.maximizeMainEditorPart';

/** Restores the maximized editor area of the desktop side pane. Registered in `editor.contribution.ts`. */
export const RESTORE_EDITOR_AREA_COMMAND_ID = 'workbench.action.agentSessions.restoreMainEditorPart';

/** Opens the session's Desktop tab. Registered in `sessionDesktop.contribution.ts`. */
export const OPEN_SESSION_DESKTOP_COMMAND_ID = 'workbench.action.agentSessions.openDesktop';

/** Unarchives a session. Registered in `sessionsViewActions.ts`. */
export const UNARCHIVE_SESSION_COMMAND_ID = 'sessionsViewPane.unarchiveSession';

/** Renames a session. Registered in `sessionsViewActions.ts`. */
export const RENAME_SESSION_COMMAND_ID = 'sessionsViewPane.renameSession';

/** Opens the root folder (project or repository, not a worktree) of a sessions list section, in a new editor window. Registered in `sessionsListActions.ts`. */
export const OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID = 'sessionsViewPane.openSectionFolderInNewWindow';

/** Renames a chat. Registered in `sessionsActions.ts`. */
export const RENAME_CHAT_COMMAND_ID = 'sessions.chatCompositeBar.renameChat';

/** Archives one or more sessions. Registered in `sessionsViewActions.ts`. */
export const ARCHIVE_SESSION_COMMAND_ID = 'sessionsViewPane.archiveSession';

/** Archives all sessions in a custom group. Registered in `sessionsViewActions.ts`. */
export const ARCHIVE_SESSION_GROUP_COMMAND_ID = 'sessionsView.markAllInGroupAsDone';

/** Archives the given sessions and offers to undo it from the Sessions view. Registered in `sessionsViewActions.ts`. */
export const ARCHIVE_SESSIONS_WITH_UNDO_COMMAND_ID = 'sessionsViewPane.archiveSessionsWithUndo';

export const ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID = 'sessionsViewPane.inboxAcknowledge';
export const RESUME_INBOX_SESSION_COMMAND_ID = 'sessionsViewPane.inboxResume';
export const HOLD_INBOX_SESSION_COMMAND_ID = 'sessionsViewPane.inboxHold';

/**
 * Deletes a custom group and its subgroups, offering to undo it from the Sessions
 * view when it deletes more than one group. Registered in `sessionsViewActions.ts`.
 */
export const DELETE_SESSION_GROUP_WITH_UNDO_COMMAND_ID = 'sessionsViewPane.deleteSessionGroupWithUndo';

/** Archives a chat independently of its session. Registered in `sessionsViewActions.ts`. */
export const ARCHIVE_CHAT_COMMAND_ID = 'sessionsViewPane.archiveChat';

/** Unarchives a chat independently of its session. Registered in `sessionsViewActions.ts`. */
export const UNARCHIVE_CHAT_COMMAND_ID = 'sessionsViewPane.unarchiveChat';

/** Shows automation sessions in the Sessions list in addition to Automations. Registered in `sessionsViewActions.ts`. */
export const SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID = 'sessionsViewPane.showAutomationSessionInList';

/** Lists automation sessions only in Automations again. Registered in `sessionsViewActions.ts`. */
export const HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID = 'sessionsViewPane.hideAutomationSessionFromList';

/**
 * Leaves sessions out of the Sessions list while their canvas is in the sidebar, offering to undo it. Registered in
 * `sessionsListActions.ts`; the sidebar's pinned canvases run it for their session.
 */
export const HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID = 'sessionsViewPane.hideCanvasSessionFromList';

export const SHOW_SESSION_APPLICATION_FILTERS_COMMAND_ID = 'sessionsViewPane.showApplicationFilters';

export {
	AGENT_SESSION_MARK_READ_ACTION_ID as MARK_SESSION_READ_COMMAND_ID,
	AGENT_SESSION_MARK_UNREAD_ACTION_ID as MARK_SESSION_UNREAD_COMMAND_ID,
} from '../../../common/chatSessionCommands.js';

/** Adds a chat to a session ("New Nested Session"). Registered in `sessionsActions.ts`. */
export const ADD_CHAT_TO_SESSION_COMMAND_ID = 'sessions.chatCompositeBar.addChat';
/** Closes a chat tab. Registered in `sessionsActions.ts`. */
export const CLOSE_CHAT_COMMAND_ID = 'sessions.chatCompositeBar.closeChat';
/** Closes the other chat tabs of a tab's strip. Registered in `sessionsActions.ts`. */
export const CLOSE_OTHER_CHATS_COMMAND_ID = 'sessions.chatCompositeBar.closeOtherChats';
export const CLOSE_SESSION_COMMAND_ID = 'sessions.chatCompositeBar.close';
/** Closes a chat of the chat part of an editor window. Registered in `agentsChatPartActions.ts`. */
export const AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID = 'workbench.action.agentsView.closeChat';
export const TOGGLE_PIN_SESSION_COMMAND_ID = 'sessions.chatCompositeBar.togglePin';
export const TOGGLE_PIN_CHAT_COMMAND_ID = 'sessions.chatCompositeBar.togglePinChat';

/** Copies a browser link to an Agent Host session. Registered in `agentHostSessionBranchActions.ts`. */
export const COPY_AGENT_HOST_SESSION_LINK_COMMAND_ID = 'sessions.copyAgentHostSessionLink';

/** Copies a browser link to an Agent Host chat. Registered in `agentHostSessionBranchActions.ts`. */
export const COPY_AGENT_HOST_CHAT_LINK_COMMAND_ID = 'sessions.copyAgentHostChatLink';

/** Focuses the active session. Registered in `sessionsActions.ts`. */
export const FOCUS_ACTIVE_SESSION_COMMAND_ID = 'sessions.focusActiveSession';

export const ARRANGE_SESSIONS_COMMAND_ID = 'sessions.arrangeSessions';
/** Gives the session panes, and the chat groups of each, equal sizes without changing their arrangement. */
export const EVEN_SESSION_SIZES_COMMAND_ID = 'sessions.evenSessionSizes';
/** Maximizes the focused session pane in the grid, or restores its size. */
export const TOGGLE_MAXIMIZE_SESSION_COMMAND_ID = 'sessions.chatCompositeBar.toggleMaximize';
export const SESSION_GRID_FOCUS_COMMANDS = {
	left: 'sessions.focusSessionLeft',
	right: 'sessions.focusSessionRight',
	up: 'sessions.focusSessionAbove',
	down: 'sessions.focusSessionBelow',
} as const;
/** Swap the focused session pane with the pane next to it, keeping the grid's shape. */
export const SESSION_GRID_MOVE_COMMANDS = {
	left: 'sessions.moveSessionLeft',
	right: 'sessions.moveSessionRight',
	up: 'sessions.moveSessionUp',
	down: 'sessions.moveSessionDown',
} as const;
/** Dock the focused session pane beside the pane next to it, changing the grid's shape. */
export const SESSION_GRID_DOCK_COMMANDS = {
	left: 'sessions.dockSessionLeft',
	right: 'sessions.dockSessionRight',
	up: 'sessions.dockSessionUp',
	down: 'sessions.dockSessionDown',
} as const;

export const FOCUS_NEW_SESSION_WORKSPACE_PICKER_COMMAND_ID = 'sessions.focusNewSessionWorkspacePicker';
export const OPEN_REMOTES_EDITOR_COMMAND_ID = 'sessions.openRemotes';
/** Describes {@link OPEN_REMOTES_EDITOR_COMMAND_ID} wherever a menu offers it, e.g. the antenna menu and the Environment picker. */
export function getManageRemoteEnvironmentsDescription(): string {
	return localize('manageRemoteEnvironmentsDescription', "Add, connect, and manage remote environments");
}
/** Connects the remote behind an agent host sessions provider, given the provider's id. Resolves to whether it found that remote. */
export const CONNECT_REMOTE_COMMAND_ID = 'sessions.connectRemote';
/** Turns this computer's remote connections on or off from the Agents window. */
export const TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID = 'sessions.tunnelHost.toggleSharingFromAgents';
/** Asks to share this computer as a GitHub environment and resolves to whether it is shared afterwards. */
export const SHARE_THIS_COMPUTER_COMMAND_ID = 'sessions.shareThisComputerAsGitHubEnvironment';

export const FOCUS_NEW_SESSION_ENVIRONMENT_PICKER_COMMAND_ID = 'sessions.focusNewSessionEnvironmentPicker';

export const FOCUS_NEW_SESSION_HARNESS_PICKER_COMMAND_ID = 'sessions.focusNewSessionHarnessPicker';
export const FOCUS_NEW_SESSION_BRANCH_PICKER_COMMAND_ID = 'sessions.focusNewSessionBranchPicker';
export const FOCUS_NEW_SESSION_WORKTREE_PICKER_COMMAND_ID = 'sessions.focusNewSessionWorktreePicker';
export const FOCUS_SESSION_SYNC_ACTION_COMMAND_ID = 'sessions.focusSessionSyncAction';
export const COMPARE_SESSION_MODELS_COMMAND_ID = 'sessions.compareModels';

export { SEND_IN_BACKGROUND_COMMAND_ID } from '../../chat/common/constants.js';

export const FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID = 'sessions.focusPreviousChatGroup';

export const FOCUS_NEXT_CHAT_GROUP_COMMAND_ID = 'sessions.focusNextChatGroup';

export const SPLIT_CHAT_GROUP_RIGHT_COMMAND_ID = 'sessions.splitChatGroupRight';

export const SPLIT_CHAT_GROUP_DOWN_COMMAND_ID = 'sessions.splitChatGroupDown';

export const MOVE_CHAT_TO_PREVIOUS_GROUP_COMMAND_ID = 'sessions.moveChatToPreviousGroup';

export const MOVE_CHAT_TO_NEXT_GROUP_COMMAND_ID = 'sessions.moveChatToNextGroup';

export const DETACH_CHAT_COMMAND_ID = 'sessions.detachChat';

/** Opens or focuses a regular editor window. Registered in `vscodeActions.ts`. */
export const OPEN_VSCODE_WINDOW_COMMAND_ID = 'agents.openVSCodeWindow';

/** Returns from the Agents window to a regular editor window. Registered in `vscodeActions.ts`. */
export const RETURN_TO_VSCODE_EDITOR_COMMAND_ID = 'agents.returnToVSCodeEditor';

/** Checks whether the Agents window is the only open main window. Registered in `vscodeActions.ts`. */
export const SHOULD_SHOW_RETURN_TO_VSCODE_EDITOR_COMMAND_ID = 'agents.shouldShowReturnToVSCodeEditor';

/** Starts GitHub Copilot sign-in. Registered in `account.contribution.ts`. */
export const AGENTIC_SIGN_IN_COMMAND_ID = 'workbench.action.agenticSignIn';

/** Opens the managed Files editor. Registered in `addTabActions.ts`. */
export const NEW_FILE_TAB_COMMAND_ID = 'workbench.action.agentSessions.newFileTab';

/** Opens the Changes tab in the main part of a chat window, for its session. Registered in `chatWindowActions.ts`. */
export const CHAT_WINDOW_OPEN_CHANGES_COMMAND_ID = 'sessions.chatWindow.openChanges';

/** Opens the Files tab in the main part of a chat window, for its session. Registered in `chatWindowActions.ts`. */
export const CHAT_WINDOW_OPEN_FILES_COMMAND_ID = 'sessions.chatWindow.openFiles';

/** Opens a browser tab in the main part of a chat window. Registered in `chatWindowActions.ts`. */
export const CHAT_WINDOW_OPEN_BROWSER_COMMAND_ID = 'sessions.chatWindow.openBrowser';
