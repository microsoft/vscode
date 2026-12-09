/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MenuId } from '../../../../platform/actions/common/actions.js';

const NEW_SESSION_REPOSITORY_CONFIG_GROUP_PREFIX = 'navigation/';

/**
 * Returns a stable, ordered group for one action in the new-session repository toolbar.
 */
export function getNewSessionRepositoryConfigGroup(order: number, actionId: string): string {
	return `${NEW_SESSION_REPOSITORY_CONFIG_GROUP_PREFIX}${order.toString().padStart(16, '0')}/${actionId}`;
}

/**
 * Menu IDs for the Agent Sessions workbench layout.
 */
export const Menus = {
	MobileSessionsDrawerHeader: new MenuId('SessionsMobileSessionsDrawerHeader'),
	MobileSessionsListActions: new MenuId('SessionsMobileSessionsListActions'),
	NewSessionPlace: new MenuId('SessionsNewSessionPlace'),
	CommandCenterSessionsHeader: new MenuId('SessionsCommandCenterSessionsHeader'),
	CommandCenterSessionsItem: new MenuId('SessionsCommandCenterSessionsItem'),
	BlockedSessionsHeader: new MenuId('SessionsBlockedSessionsHeader'),
	BlockedSessionsItem: new MenuId('SessionsBlockedSessionsItem'),
	SidebarSessionsHeader: new MenuId('SessionsSidebarSessionsHeader'),
	/** The New menu of the sessions header of the Agents window, which the dropdown of the New split button opens. */
	SidebarSessionsNew: new MenuId('SessionsSidebarSessionsNew'),
	SessionSectionNewSession: new MenuId('SessionsSessionSectionNewSession'),
	SessionsViewFilter: new MenuId('SessionsViewPaneFilterSubMenu'),
	SessionsViewOrdering: new MenuId('SessionsViewOrdering'),
	SessionsViewGrouping: new MenuId('SessionsViewGrouping'),
	SessionsViewShow: new MenuId('SessionsViewShow'),
	SessionsViewEnvironment: new MenuId('SessionsViewEnvironment'),
	SessionsViewSource: new MenuId('SessionsViewSource'),
	SessionsViewHarness: new MenuId('SessionsViewHarness'),
	SessionsViewWorktree: new MenuId('SessionsViewWorktree'),
	/** The Labels filter of the Sessions view, a submenu of {@link SessionsViewFilter}. */
	SessionsViewLabel: new MenuId('SessionsViewLabel'),
	SessionsViewExternalFilter: new MenuId('SessionsViewExternalFilter'),
	/** When automation sessions also appear in the Sessions list, a submenu of {@link SessionsViewShow}. */
	SessionsViewAutomations: new MenuId('SessionsViewAutomations'),
	SidebarCustomizations: new MenuId('SessionsSidebarCustomizations'),
	SidebarCustomizationsEntryPoint: new MenuId('SessionsSidebarCustomizationsEntryPoint'),
	SidebarAgentHost: new MenuId('SessionsSidebarAgentHost'),
	AgentFeedbackEditorContent: new MenuId('AgentFeedbackEditorContent'),
	/** Context menu of a pinned canvas row in the sidebar. */
	SidebarCanvasContext: new MenuId('SessionsSidebarCanvasContext'),
	/** Hover toolbar of a pinned canvas row in the sidebar. */
	SidebarCanvasToolbar: new MenuId('SessionsSidebarCanvasToolbar'),
	/** Context menu for the Automations sidebar shortcut. */
	AutomationsContext: new MenuId('SessionsAutomationsContext'),
	/** Unified toolbar for all session-backed Automation history rows. Actions are conditionally shown via sessionItem.status context key. */
	AutomationsHistoryItem: new MenuId('SessionsAutomationsHistoryItem'),
	/** Context menu for session-backed Automation history rows. */
	AutomationsHistoryItemContext: new MenuId('SessionsAutomationsHistoryItemContext'),
	/** Input toolbar actions in the Automation dialog prompt editor. */
	AutomationsDialogInputToolbar: new MenuId('AutomationsDialogInputToolbar'),

	/** Input toolbar of the new-session and new-chat composers. */
	NewSessionChatInputToolbar: new MenuId('NewSessions.ChatInputToolbar'),
	NewSessionControl: new MenuId('NewSessions.SessionControlMenu'),
	NewSessionRepositoryConfig: new MenuId('NewSessions.RepositoryConfigMenu'),
	NewSessionWelcome: new MenuId('NewSessions.WelcomeMenu'),
	NewSessionGlobalToolbar: new MenuId('NewSessions.GlobalToolbar'),
	NewSessionWelcomeContext: new MenuId('NewSessions.WelcomeContextMenu'),
	SessionWorkspaceManage: new MenuId('Sessions.SessionWorkspaceManage'),
	SessionBarToolbar: new MenuId('SessionsSessionBarToolbar'),
	SessionGridLayout: new MenuId('SessionsGridLayout'),
	SessionChatTabs: new MenuId('SessionsSessionChatTabs'),
	SessionConversations: new MenuId('SessionsSessionConversations'),
	SessionChatTab: new MenuId('SessionsSessionChatTab'),
	SessionChatItemContext: new MenuId('SessionsSessionChatItemContext'),
	SessionItemOpenIn: new MenuId('SessionsSessionItemOpenIn'),
	/** Where else a session can be continued, such as on the web or in GitHub Mobile: a submenu of the session's menus, the Agent Sessions list's item menu, and a chat editor's title menu. */
	SessionOpenOn: new MenuId('SessionsSessionOpenOn'),
	SessionChatItemOpenIn: new MenuId('SessionsSessionChatItemOpenIn'),
	SessionChatItemToolbar: new MenuId('SessionsSessionChatItemToolbar'),
	SessionChatBackgroundContext: new MenuId('SessionsSessionChatBackgroundContext'),
	SessionItemToolbar: new MenuId('SessionItemToolbar'),
	SessionItemSettings: new MenuId('SessionsSessionItemSettings'),
	/** Context menu of a section header in the Sessions list. The list merges its own section actions into these groups. */
	SessionSectionContext: new MenuId('SessionsSessionSectionContext'),
	/** Context menu of a custom or comparison group header in the Sessions list. The list merges its own group actions into these groups. */
	SessionGroupContext: new MenuId('SessionsSessionGroupContext'),
	SessionsEditorHeaderPrimary: new MenuId('SessionsEditorHeaderPrimary'),
	/** Right-aligned actions of the editor header row; groups starting with `secondary/` go to its More Actions menu. */
	SessionsEditorHeaderSecondary: new MenuId('SessionsEditorHeaderSecondary'),
	/** Actions of the editor header row after {@link SessionsEditorHeaderSecondary}, behind a separator. */
	SessionsEditorHeaderLayout: new MenuId('SessionsEditorHeaderLayout'),
	DetailsPosition: new MenuId('SessionsDetailsPosition'),
	/**
	 * The Toggle Details split button of the editor title layout actions for Changes, Files, and other tabs with docked
	 * details. Toggle Details is its primary action, and its dropdown lists the entries of {@link DetailsPosition}.
	 */
	DetailsToggle: new MenuId('SessionsDetailsToggle'),
	/**
	 * The Toggle Details split button of the editor title layout actions for a multi diff editor with a changed files
	 * list while the details are docked. Toggle Details, which shows or hides that list, is its primary action, and its
	 * dropdown puts the list on the left or right of the diffs.
	 */
	MultiDiffFileListToggle: new MenuId('SessionsMultiDiffFileListToggle'),
	/**
	 * The Toggle Files split button of the header row that a Changes editor draws itself, such as in an editor window:
	 * Toggle Files is its primary action, and its dropdown switches the list between a list and a tree, and puts it on
	 * either side of the diffs.
	 */
	ChangesEditorFileListToggle: new MenuId('SessionsChangesEditorFileListToggle'),
	SessionsEditorTitle: new MenuId('SessionsEditorTitle'),
	SessionsDiffEditorView: new MenuId('SessionsDiffEditorView'),
	EmptyChangesActions: new MenuId('SessionsEmptyChangesActions'),
	/**
	 * The Session Activity Bar, docked at the right edge of the active chat view, grouped by
	 * {@link SessionActivityBarGroup}. Each tab entry opens or activates its side pane tab, revealing
	 * the side pane when it is closed; these entries are gated on availability only. The terminal
	 * entry reveals the terminal in the panel, and the Ports entry the forwarded ports of the session's
	 * environment. The side panel toggle before the tab entries and the panel toggle after the panel's
	 * entries leave the title bar while the activity bar shows its layout actions.
	 */
	SessionActivityBar: new MenuId('SessionActivityBar'),
	/** The Session Activity Bar's context menu, shown after the activity bar's own entry actions. */
	SessionActivityBarContext: new MenuId('SessionActivityBarContext'),
	/** The sizes of the Session Activity Bar, a submenu of {@link SessionActivityBarContext}. */
	SessionActivityBarSize: new MenuId('SessionActivityBarSize'),
	/** The positions of the Session Activity Bar, docked to the window edge or floating beside the chat, a submenu of {@link SessionActivityBarContext}. */
	SessionActivityBarPosition: new MenuId('SessionActivityBarPosition'),
	ChangesFilesView: new MenuId('SessionsChangesFilesView'),
	/**
	 * Entries merged into the dropdown of the changes button bar's primary
	 * button. A submenu contributed to its `primary` group names a group of
	 * related actions, takes over the button when it applies, and uses its first
	 * entry as the primary invocation.
	 */
	ChangesOperationsDropdown: new MenuId('SessionsChangesOperationsDropdown'),
	/** Agent Merge entries whose first visible action is invoked by its primary button. */
	ChangesAgentMerge: new MenuId('SessionsChangesAgentMerge'),
	/** Per-session Agent Merge configuration. */
	ChangesAgentMergeConfigure: new MenuId('SessionsChangesAgentMergeConfigure'),
	/** Choices for when Agent Merge may merge the pull request. */
	ChangesAgentMergeMergePullRequest: new MenuId('SessionsChangesAgentMergeMergePullRequest'),
	/** The context menu of a forwarded port of a session, which also lists the actions of its cells. */
	SessionPortContext: new MenuId('SessionsSessionPortContext'),
	/** The actions of the Port cell of a forwarded port of a session, shown while its row is hovered, focused or selected. */
	SessionPortPortInline: new MenuId('SessionsSessionPortPortInline'),
	/** The actions of the Forwarded Address cell of a forwarded port of a session, shown while its row is hovered, focused or selected. */
	SessionPortAddressInline: new MenuId('SessionsSessionPortAddressInline'),

	SessionHeaderContext: MenuId.SessionHeaderContext,
	SessionItemContextMenu: MenuId.SessionItemContextMenu,
} as const;

export const SessionHeaderMenus = [Menus.SessionHeaderContext, Menus.SessionBarToolbar] as const;

/** The groups of {@link Menus.SessionsViewShow}, top to bottom, each set apart by a separator. */
export const SessionsViewShowGroup = {
	/** Recent and All, for the groupings that cap their sections. */
	Capping: '1_show',
	/** Which sessions the list includes, in every grouping: automation sessions, done or archived sessions, and only sessions with scheduled messages. */
	Visibility: '2_visibility',
} as const;

/** The groups of {@link Menus.SessionActivityBar}, top to bottom, each set apart by a separator. */
export const SessionActivityBarGroup = {
	/** The layout actions of a window with layout modes, such as a chat window, at the top of its Session Activity Bar while it shows the layout actions. */
	WindowLayout: '0_windowLayout',
	/** The side panel toggle, followed by the entries that open its tabs. */
	SidePanel: '1_sidePanel',
	/** The terminal and the forwarded ports of the session, followed by the panel toggle. */
	Panel: '2_panel',
	/** Links to the active chat's pull requests and issues. */
	GitHub: '3_github',
	/** Opens the window's notification center. */
	Notifications: '4_notifications',
} as const;
