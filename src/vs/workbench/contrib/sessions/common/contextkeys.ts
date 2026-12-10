/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AuxiliaryBarFocusContext, EditorAreaFocusContext } from '../../../common/contextkeys.js';

export function sessionActivityBarChatActionContext(commandId: string): RawContextKey<boolean> {
	return new RawContextKey<boolean>(`sessionActivityBar.chatAction.${commandId}`, false);
}

//#region < --- Active Session --- >

/** The size of the Session Activity Bar in the main window's column: `default` or `compact`, a `MenuActivityBarSize`. */
export const SessionActivityBarSizeContext = new RawContextKey<string>('sessionActivityBarSize', 'compact');
export const SessionActivityBarFloatingContext = new RawContextKey<boolean>('sessionActivityBarFloating', true);

export const IsNewChatSessionContext = new RawContextKey<boolean>('isNewChatSession', true);
export const NewSessionComposerFocusContext = new RawContextKey<boolean>('newSessionComposerFocus', false, localize('newSessionComposerFocus', "Whether focus is within the new-session composer or its pickers"));
export const ChatInputSupportsBackgroundContext = new RawContextKey<boolean>('sessionsChatInputSupportsBackground', false, localize('sessionsChatInputSupportsBackground', "Whether the chat input supports sending in the background"));
export const ChatInputCanScheduleContext = new RawContextKey<boolean>('sessionsChatInputCanSchedule', false, localize('sessionsChatInputCanSchedule', "Whether the chat input supports sending later"));
export const SessionIdContext = new RawContextKey<string>('sessionId', '', localize('sessionId', "The identifier of the session in scope (the active session globally, or a specific session within an isolated component such as the session view or a context menu overlay)"));
export const SessionProviderIdContext = new RawContextKey<string>('sessionProviderId', '', localize('sessionProviderId', "The provider ID of the session in scope (the active session globally, or a specific session within an isolated component such as the session view or a context menu overlay)"));
export const SessionTypeContext = new RawContextKey<string>('sessionType', '', localize('sessionType', "The session type of the session in scope (the active session globally, or a specific session within an isolated component such as the session view or a context menu overlay)"));
export const SessionWorkspaceIsVirtualContext = new RawContextKey<boolean>('sessionWorkspaceIsVirtual', true, localize('sessionWorkspaceIsVirtual', "Whether the session's workspace is virtual"));
export const SessionHasGitRepositoryContext = new RawContextKey<boolean>('sessionHasGitRepository', false, localize('sessionHasGitRepository', "Whether the session has a usable git repository"));
export const SessionUsesCombinedConfigPickerContext = new RawContextKey<boolean>('sessionUsesCombinedConfigPicker', false, localize('sessionUsesCombinedConfigPicker', "Whether the session's provider offers a combined mode and model configuration picker (used on phone layouts in place of the standalone pickers)"));
export const SessionUsesExperimentalComposerLayoutContext = new RawContextKey<boolean>('sessionUsesExperimentalComposerLayout', false, localize('sessionUsesExperimentalComposerLayout', "Whether the session chat input uses the experimental composer layout"));
export const SessionSupportsRenameContext = new RawContextKey<boolean>('sessionSupportsRename', false, localize('sessionSupportsRename', "Whether the session can be renamed"));
export const SessionSupportsDeleteContext = new RawContextKey<boolean>('sessionSupportsDelete', false, localize('sessionSupportsDelete', "Whether the session can be deleted"));
export const SessionHasWebUrlContext = new RawContextKey<boolean>('sessionHasWebUrl', false, localize('sessionHasWebUrl', "Whether the session has a web page where it can be followed and steered, such as its GitHub task page"));
export const SessionItemIsMultiSelectionContext = new RawContextKey<boolean>('sessionItem.isMultiSelection', false, localize('sessionItem.isMultiSelection', "Whether multiple sessions are selected in the sessions list"));
export const SessionItemIsHighPriorityContext = new RawContextKey<boolean>('sessionItem.isHighPriority', false, localize('sessionItem.isHighPriority', "Whether all selected sessions are marked as high priority"));

//#endregion

//#region < --- Session View --- >

export const SessionIsCreatedContext = new RawContextKey<boolean>('sessionIsCreated', false, localize('sessionIsCreated', "Whether the session view's session has been created (chat view shown, not new-session view)"));
export const SessionIsStickyContext = new RawContextKey<boolean>('sessionIsSticky', false, localize('sessionIsSticky', "Whether the session view's session is sticky in the grid"));
export const SessionIsMaximizedContext = new RawContextKey<boolean>('sessionIsMaximized', false, localize('sessionIsMaximized', "Whether the session view is currently maximized in the sessions part's grid"));
export const SessionHasSplitChatsContext = new RawContextKey<boolean>('sessionHasSplitChats', false, localize('sessionHasSplitChats', "Whether the session view shows its chats split into more than one group"));
export const SessionSupportsMultipleChatsContext = new RawContextKey<boolean>('sessionSupportsMultipleChats', false, localize('sessionSupportsMultipleChats', "Whether the session view's session supports multiple chats"));
export const SessionSupportsForkContext = new RawContextKey<boolean>('sessionSupportsFork', false, localize('sessionSupportsFork', "Whether the session view's session supports forking a chat from a turn into a new peer chat"));
export const SessionSupportsSideChatContext = new RawContextKey<boolean>('sessionSupportsSideChat', false, localize('sessionSupportsSideChat', "Whether the session view's session supports creating a side chat from a turn (via /btw)"));
export const SessionHasMultipleCommittedChatsContext = new RawContextKey<boolean>('sessionHasMultipleCommittedChats', false, localize('sessionHasMultipleCommittedChats', "Whether the session view's session has more than one committed (non-draft) chat, which drives the Chats dropdown visibility"));
export const SessionActiveChatResourceContext = new RawContextKey<string>('sessionActiveChatResource', '', localize('sessionActiveChatResource', "The resource of the chat represented by the session or chat header"));
export const SessionActiveChatCanvasReferenceKeysContext = new RawContextKey<string[]>('sessionActiveChatCanvasReferenceKeys', [], localize('sessionActiveChatCanvasReferenceKeys', "The live Canvas references owned by the chat represented by the session view"));
export const SessionActiveChatHasSideChatsContext = new RawContextKey<boolean>('sessionActiveChatHasSideChats', false, localize('sessionActiveChatHasSideChats', "Whether the chat represented by the session or chat header has side chats"));
export const SessionShouldShowChatTabsContext = new RawContextKey<boolean>('sessionShouldShowChatTabs', false, localize('sessionShouldShowChatTabs', "Whether the session view's chat tab strip is shown, i.e. the session has more than one chat actually showing as a tab. A single visible tab always hides the strip"));
export const SessionHasMultipleOpenChatsContext = new RawContextKey<boolean>('sessionHasMultipleOpenChats', false, localize('sessionHasMultipleOpenChats', "Whether the session view's session has more than one open chat (the tabs shown in the strip, including in-composer drafts). Used to scope chat-to-chat navigation (next/previous chat, the Ctrl+Tab chat switcher)"));
export const SessionActiveChatIsClosableContext = new RawContextKey<boolean>('sessionActiveChatIsClosable', false, localize('sessionActiveChatIsClosable', "Whether the active chat surface can be closed, either by hiding a non-main chat or by removing a side-by-side chat group"));
export const SessionActiveChatCanArchiveContext = new RawContextKey<boolean>('sessionActiveChatCanArchive', false, localize('sessionActiveChatCanArchive', "Whether the active chat can be archived or marked as done"));
export const SessionActiveChatIsUntitledContext = new RawContextKey<boolean>('sessionActiveChatIsUntitled', false, localize('sessionActiveChatIsUntitled', "Whether the active chat is an untitled nested session draft"));
export const SessionToolbarShowsSessionContext = new RawContextKey<boolean>('sessionToolbarShowsSession', false, localize('sessionToolbarShowsSession', "Whether the session toolbar represents the whole session rather than a side-by-side chat group"));
export const SessionHeaderShowsChatContext = new RawContextKey<boolean>('sessionHeaderShowsChat', false, localize('sessionHeaderShowsChat', "Whether the session-style header represents one chat in a side-by-side chat group rather than the whole session"));
export const SessionHeaderTargetsChatContext = new RawContextKey<boolean>('sessionHeaderTargetsChat', false, localize('sessionHeaderTargetsChat', "Whether nested-session lifecycle actions in the session-style header target the represented chat rather than the whole session"));
export const SessionInChatEditorContext = new RawContextKey<boolean>('sessionInChatEditor', false, localize('sessionInChatEditor', "Whether the session shows in a chat editor, scoped to its chat, rather than in the main window's grid"));
export const SessionHeaderActiveChatIsPinnedContext = new RawContextKey<boolean>('sessionHeaderActiveChatIsPinned', false, localize('sessionHeaderActiveChatIsPinned', "Whether the chat represented by a side-by-side chat group header is pinned"));
export const SessionFocusedChatIsRenameTargetContext = new RawContextKey<boolean>('sessionFocusedChatIsRenameTarget', false, localize('sessionFocusedChatIsRenameTarget', "Whether the focused chat group's visible chat is a non-main chat that should receive the chat-specific rename command instead of the session rename command"));
export const SessionActiveChatIsDeletableContext = new RawContextKey<boolean>('sessionActiveChatIsDeletable', false, localize('sessionActiveChatIsDeletable', "Whether the session's active chat can be permanently deleted from the tab strip, i.e. it is a real, user-created non-main chat (not the main chat and not a tool-spawned subagent chat, which are transient children). Used to scope the delete-chat keybinding"));
export const SessionIsReadContext = new RawContextKey<boolean>('sessionIsRead', true, localize('sessionIsRead', "Whether the session's main chat has been marked as read"));
export const SessionIsArchivedContext = new RawContextKey<boolean>('sessionIsArchived', false, localize('sessionIsArchived', "Whether the session in scope is archived/marked as done (the active session globally, or a specific session within an isolated component such as the session view or a context menu overlay)"));
export const SessionIsActiveContext = new RawContextKey<boolean>('sessionIsActive', false, localize('sessionIsActive', "Whether the session in scope is in progress or needs attention"));
export const SessionHasChangesContext = new RawContextKey<boolean>('sessionHasChanges', false, localize('sessionHasChanges', "Whether the session view's session has pending changes (insertions or deletions)"));
export const SessionHasCachedChangesContext = new RawContextKey<boolean>('sessionHasCachedChanges', false, localize('sessionHasCachedChanges', "Whether the session view's session has remembered changes from the last time its changes pill was shown, while it has not reported its own changes yet. Used to render the changes pill optimistically when a session opens"));
export const SessionHasPullRequestContext = new RawContextKey<boolean>('sessionHasPullRequest', false, localize('sessionHasPullRequest', "Whether the session view's session is associated with a GitHub pull request"));
export const SessionHasIssuesContext = new RawContextKey<boolean>('sessionHasIssues', false, localize('sessionHasIssues', "Whether the session view's session references at least one GitHub issue"));
export const SessionHasWorkspaceContext = new RawContextKey<boolean>('sessionHasWorkspace', false, localize('sessionHasWorkspace', "Whether the session view's session has an associated workspace folder"));
export const SessionsChatBackgroundAvailableContext = new RawContextKey<boolean>('sessionsChatBackgroundAvailable', false, localize('sessionsChatBackgroundAvailable', "Whether chat background customization is available for the current color theme"));
export const SessionWorkspaceEditorIsGroupContext = new RawContextKey<boolean>('sessionWorkspaceEditorIsGroup', false, localize('sessionWorkspaceEditorIsGroup', "Whether the Workspace editor edits a custom group of sessions rather than a workspace"));
export const SessionWorkspaceEditorFocusedContext = new RawContextKey<boolean>('sessionWorkspaceEditorFocused', false, localize('sessionWorkspaceEditorFocused', "Whether the Workspace editor is focused"));
export const SessionWorkspaceEditorColorsVisibleContext = new RawContextKey<boolean>('sessionWorkspaceEditorColorsVisible', false, localize('sessionWorkspaceEditorColorsVisible', "Whether the Workspace editor shows its colors, which Escape closes"));
export const SessionWorktreeCleanupEditorFocusedContext = new RawContextKey<boolean>('sessionWorktreeCleanupEditorFocused', false, localize('sessionWorktreeCleanupEditorFocused', "Whether the Open worktree cleanup editor is focused"));
export const SessionsChatBackgroundConfiguredContext = new RawContextKey<boolean>('sessionsChatBackgroundConfigured', false, localize('sessionsChatBackgroundConfigured', "Whether a chat background is configured for the current color theme"));
export const SessionsChatBackgroundImageConfiguredContext = new RawContextKey<boolean>('sessionsChatBackgroundImageConfigured', false, localize('sessionsChatBackgroundImageConfigured', "Whether a chat background image is configured for the current color theme"));
export const IsQuickChatSessionContext = new RawContextKey<boolean>('isQuickChatSession', false, localize('isQuickChatSession', "Whether the session in scope is a workspace-less quick chat, or, where a chat of the session is shown, whether that chat is one; a chat of a quick chat that works in a folder of its own is not"));
export const SessionWorkspacesEnabledContext = new RawContextKey<boolean>('sessionsWorkspacesEnabled', false, localize('sessionsWorkspacesEnabled', "Whether the Agents window offers workspaces: named sets of folders saved as workspace files"));

/** Whether the chat in scope has a workspace, as the Changes and Files tabs of a chat window need. */
export const SessionWithWorkspaceContext = ContextKeyExpr.and(SessionHasWorkspaceContext, IsQuickChatSessionContext.negate())!;

//#endregion

//#region < --- Sessions Part --- >

export const ActiveSessionsContext = new RawContextKey<string>('activeSessions', '', localize('activeSessions', "The identifier of the active sessions panel"));
export const SessionsFocusContext = new RawContextKey<boolean>('sessionsFocus', false, localize('sessionsFocus', "Whether the sessions part has keyboard focus"));
export const SessionsVisibleContext = new RawContextKey<boolean>('sessionsVisible', false, localize('sessionsVisible', "Whether the sessions part is visible"));
export const MultipleSessionsVisibleContext = new RawContextKey<boolean>('multipleSessionsVisible', false, localize('multipleSessionsVisible', "Whether more than one session is visible in the sessions part's grid"));
export const SessionsHasClosedItemContext = new RawContextKey<boolean>('sessionsHasClosedItem', false, localize('sessionsHasClosedItem', "Whether a chat or session was closed recently and can be reopened with the Reopen Closed Chat or Session command"));

/**
 * Focus is inside the Agents window's editor surface: an editor part, or the
 * auxiliary bar, which the desktop layout docks into the side pane as the
 * detail panel (Files/Changes). Shortcuts shared with VS Code's editor
 * commands defer to those commands while this holds.
 */
export const SessionsEditorScopeContext = ContextKeyExpr.or(EditorAreaFocusContext, AuxiliaryBarFocusContext)!;

//#endregion

//#region < --- Changes --- >

/**
 * Id of the first pull request operation the agent host currently advertises
 * for the active session (for example `pr-merge`), or the empty string when
 * none is advertised. Lets client-side contributions to the changes button bar
 * react to the pull request's live state without duplicating it.
 */
export const SessionPrimaryPullRequestOperationContext = new RawContextKey<string>('sessionPrimaryPullRequestOperation', '', localize('sessionPrimaryPullRequestOperation', "The id of the first pull request operation advertised for the active session, or empty when there is none"));

/** Whether Agent Merge is currently enabled on the active session. */
export const SessionAgentMergeEnabledContext = new RawContextKey<boolean>('sessionAgentMergeEnabled', false, localize('sessionAgentMergeEnabled', "True when Agent Merge is enabled for the active agent session"));

/**
 * Whether the active session has an open pull request, independent of whether
 * the agent host has any operation to offer for it. A pull request that is
 * open but blocked — and whose repository does not allow auto-merge — offers
 * no operation, yet is exactly when Agent Merge has work to do.
 */
export const SessionHasOpenPullRequestContext = new RawContextKey<boolean>('sessionHasOpenPullRequest', false, localize('sessionHasOpenPullRequest', "Whether the active session's branch has an open pull request"));

/**
 * Whether artifact integrations apply to the active session: they are enabled
 * and its provider supports them. Pull request actions that a recorded pull
 * request artifact offers, such as Fix Checks or Merge, are then left to it.
 */
export const SessionArtifactIntegrationsEnabledContext = new RawContextKey<boolean>('sessionArtifactIntegrationsEnabled', false, localize('sessionArtifactIntegrationsEnabled', "Whether artifact integrations are enabled and supported for the active session"));

//#endregion

//#region < --- Welcome --- >

export const SessionsWelcomeVisibleContext = new RawContextKey<boolean>('sessionsWelcomeVisible', false, localize('sessionsWelcomeVisible', "Whether the sessions welcome overlay is visible"));

//#endregion

//#region < --- Experiments --- >

export const SESSIONS_LIST_PROMOTE_NEW_CHAT_ACTION_DEFAULT = true;
export const SessionsListPromoteNewChatActionContext = new RawContextKey<boolean>('sessionsListPromoteNewChatAction', SESSIONS_LIST_PROMOTE_NEW_CHAT_ACTION_DEFAULT, localize('sessionsListPromoteNewChatAction', "Whether New Nested Session replaces Pin or Unpin as the primary action on session rows (A/B experiment)"));
export const SessionsListRearrangeContext = new RawContextKey<boolean>('sessionsListRearrange', false, localize('sessionsListRearrange', "Whether the sessions list uses the experimental navigation arrangement"));

//#endregion

//#region < --- Workspace Picker --- >

export const SessionWorkspacePickerGroupContext = new RawContextKey<string>('sessionWorkspacePickerGroup', '', localize('sessionWorkspacePickerGroup', "The currently active group tab in the session workspace picker"));

//#endregion

//#region < --- New Session Pickers --- >

export const NewSessionFolderPickerOffersNewWorktreeContext = new RawContextKey<boolean>('newSessionFolderPickerOffersNewWorktree', false, localize('newSessionFolderPickerOffersNewWorktree', "Whether the new-session composer offers New Worktree itself, with the folders it is restricted to, such as in the chat area of an editor window, so its agent's isolation picker does not show"));
/**
 * Binds {@link NewSessionFolderPickerOffersNewWorktreeContext} for a composer restricted to `allowedFolders`: it offers
 * New Worktree only while it has folders, so without any its agent's isolation picker still shows.
 */
export function bindNewSessionFolderPickerOffersNewWorktree(contextKeyService: IContextKeyService, allowedFolders: IObservable<readonly URI[]> | undefined): IDisposable {
	const key = NewSessionFolderPickerOffersNewWorktreeContext.bindTo(contextKeyService);
	const update = allowedFolders && autorun(reader => key.set(allowedFolders.read(reader).length > 0));
	return toDisposable(() => {
		update?.dispose();
		key.reset();
	});
}
export const NewSessionCreationProviderIdContext = new RawContextKey<string>('newSessionCreationProviderId', '', localize('newSessionCreationProviderId', "The provider selected for new session creation before a draft exists"));
export const SessionWorkspacePickerVisibleContext = new RawContextKey<boolean>('sessionWorkspacePickerVisible', false, localize('sessionWorkspacePickerVisible', "Whether the new-session view's workspace picker is rendered (as opposed to being replaced by the no-agent-host empty state)"));
export const SessionEnvironmentPickerVisibleContext = new RawContextKey<boolean>('sessionEnvironmentPickerVisible', false, localize('sessionEnvironmentPickerVisible', "Whether the new-session view's environment picker is visible"));
export const SessionBranchPickerVisibleContext = new RawContextKey<boolean>('sessionBranchPickerVisible', false, localize('sessionBranchPickerVisible', "Whether the new-session view's branch picker is visible"));
export const SessionWorktreePickerVisibleContext = new RawContextKey<boolean>('sessionWorktreePickerVisible', false, localize('sessionWorktreePickerVisible', "Whether the new-session view's worktree picker is visible"));
export const SessionSyncActionVisibleContext = new RawContextKey<boolean>('sessionSyncActionVisible', false, localize('sessionSyncActionVisible', "Whether the new-session view's sync action is visible"));
export const SessionHarnessPickerVisibleContext = new RawContextKey<boolean>('sessionHarnessPickerVisible', false, localize('sessionHarnessPickerVisible', "Whether the new-session view's harness (session type) picker is visible — it is hidden when at most one harness can serve the selected workspace"));
export const SessionIsolationPickerVisibleContext = new RawContextKey<boolean>('sessionIsolationPickerVisible', false, localize('sessionIsolationPickerVisible', "Whether the new-session view's isolation picker is visible — it is shown only when the isolation option is enabled and the workspace has a git repository"));

//#endregion

//#region < --- Sessions Picker --- >

export const SessionsPickerVisibleContext = new RawContextKey<boolean>('sessionsPickerVisible', false, localize('sessionsPickerVisible', "Whether the sessions picker is visible"));
export const SessionChatsPickerVisibleContext = new RawContextKey<boolean>('sessionChatsPickerVisible', false, localize('sessionChatsPickerVisible', "Whether the chats picker (chats within the active session) is visible"));

//#endregion

//#region < --- Command Center Sessions --- >

export const SessionsCommandCenterDropdownVisibleContext = new RawContextKey<boolean>('sessionsCommandCenterDropdownVisible', false, localize('sessionsCommandCenterDropdownVisible', "Whether the sessions dropdown is open from the command center in the sessions titlebar"));

//#endregion

//#region < --- Session Navigation --- >

export const CanGoBackContext = new RawContextKey<boolean>('sessionsCanGoBack', false, localize('sessionsCanGoBack', "Whether there is a previous session in the navigation history"));
export const CanGoForwardContext = new RawContextKey<boolean>('sessionsCanGoForward', false, localize('sessionsCanGoForward', "Whether there is a next session in the navigation history"));

//#endregion

//#region < --- Editor --- >

export const DesktopLayoutContext = new RawContextKey<boolean>('agentSessionsDesktopLayout', false, localize('agentSessionsDesktopLayout', "Whether the Agents window is using the desktop layout"));
export const DesktopChangesEditorTransitionContext = new RawContextKey<boolean>('agentSessionsDesktopChangesEditorTransition', false, localize('agentSessionsDesktopChangesEditorTransition', "Whether the desktop Changes editor is being replaced during a session switch"));
export const SessionChangesEditorDrawsHeaderContext = new RawContextKey<boolean>('sessionChangesEditorDrawsHeader', false, localize('sessionChangesEditorDrawsHeader', "Whether the Changes editor draws its own header, where the editor part around it does not, such as in an editor window"));
export const DesktopDiffEditorInputActiveContext = new RawContextKey<boolean>('agentSessionsDesktopDiffEditorInputActive', false, localize('agentSessionsDesktopDiffEditorInputActive', "Whether the active desktop editor input is a diff, independent of the editor used to render it"));

//#endregion

//#region < --- Mobile Layout --- >

export { IsPhoneLayoutContext } from '../../../common/contextkeys.js';

//#endregion
