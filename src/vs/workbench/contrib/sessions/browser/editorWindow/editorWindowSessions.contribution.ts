/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ISessionAgentMergeService, SessionAgentMergeService } from '../sessionAgentMerge.js';
import { EditorWindowWorktreeCleanup } from './editorWindowWorktreeCleanup.js';
import { registerEditorWindowSessionsSingleton } from './editorWindowSessionsServices.js';
import { ChatHostOpenerService, IChatHostOpenerService } from '../../../../services/sessions/browser/chatHostOpener.js';
import { ISessionsHostLayoutService } from '../../../../services/sessions/browser/sessionsHostLayoutService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { ISessionChangesStatsCache, SessionChangesStatsCache } from '../../../../services/sessions/common/sessionChangesStatsCache.js';
import { IAgentsViewProvidersService } from '../agentsView/agentsViewProviders.js';
import '../automations/automations.contribution.js';
import { AutomationTools } from '../automations/automationTools.js';
import { AgentHostFilterService } from '../agentHostFilterService.js';
import { AgentsWindowExtensionSuggestionsService, IAgentsWindowExtensionSuggestionsService } from '../agentsWindowExtensionSuggestions.js';
import { AICustomizationMcpServerCountService, IAICustomizationMcpServerCountService } from '../customizationMcpServerCount.js';
import { ICustomViewService } from '../customView.js';
import { DefaultSessionRepositoryPicker } from '../defaultSessionRepositoryPicker.js';
import { DefaultSessionsListPresentation } from '../defaultSessionsListPresentation.js';
import { IPullRequestIconCache, PullRequestIconCache } from '../github/pullRequestIconCache.js';
import { IPinnedCanvasService } from '../pinnedCanvases.js';
import { SessionComparisonService } from '../sessionComparisonService.js';
import { ISessionGroupsService, SessionGroupsService } from '../sessionGroupsService.js';
import { ISessionLabelsService, SessionLabelsService } from '../sessionLabelsService.js';
import { ISessionsListViewsService, SessionsListViewsService } from '../sessionsListViewsService.js';
import { ISessionsWindowScopeService, SessionsWindowScopeService } from '../sessionsWindowScope.js';
import { ISessionOpenTelemetryService, SessionOpenTelemetryService } from '../sessionOpenTelemetryService.js';
import { ISessionRepositoryPicker } from '../sessionRepositoryPicker.js';
import { ISessionsListPresentation } from '../sessionsListPresentation.js';
import { SessionsManagementService } from '../sessionsManagementService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { EditorWindowSessionsProvidersService } from './editorWindowSessionsProvidersService.js';
import { IWorkspaceFolderRepositories, WorkspaceFolderRepositories, WorkspaceFolderRepositoriesPreviousWorkspaceFiles } from '../workspaceFolderRepositories.js';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';
import { SessionWorkspacesContextKeys } from '../sessionWorkspacesContextKeys.js';
import { SessionWorkspacesService } from '../sessionWorkspacesService.js';
import { ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { IAgentHostFilterService } from '../../common/agentHostFilter.js';
import { ISessionComparisonService } from '../../common/sessionComparison.js';
import { SessionsWindowChatsContribution } from '../views/sessionsWindowChats.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { EditorWindowAgentFeedbackService, EditorWindowAquariumService, EditorWindowCodeReviewService, EditorWindowCustomViewService, EditorWindowPinnedCanvasService, EditorWindowSideChatPlacementService } from './editorWindowNullServices.js';
import { ISideChatPlacementService } from '../sideChatPlacement.js';
import { ISessionsChatViewStateService, SessionsChatViewStateService } from '../chat/chatViewStateService.js';
import { ISessionsChatBackgroundService, SessionsChatBackgroundService } from '../chatBackgroundService.js';
import { INewSessionComposerService, NewSessionComposerService } from '../newSessionComposerService.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { IAquariumService } from '../aquarium.js';
import { ICodeReviewService } from '../codeReviewService.js';
import { ISessionActivityBarActivityService, SessionActivityBarActivityService } from '../../common/sessionActivityBarActivityService.js';
import { IDiffEditorOptionsService } from '../../../../services/editor/common/diffEditorOptionsService.js';
import { DiffEditorOptionsService } from '../../../../services/editor/browser/diffEditorOptionsService.js';
import { EditorWindowSessionsHostLayout } from './editorWindowSessionsHostLayout.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { GitHubService, IGitHubService } from '../github/githubService.js';
import '../sessionAttentionService.js';
import '../sessionInboxPrioritiesActions.js';
import '../workspaceEditor/sessionWorkspaceEditor.contribution.js';
import '../sessionsWindowScope.contribution.js';
import { FocusedSessionHostService, SessionHostService } from '../sessionHostService.js';
import { ISessionWorktreeCleanupService, SessionWorktreeCleanupService } from '../sessionInputBanners/sessionWorktreeCleanupService.js';
import { SessionWorktreeCleanupEditor } from '../sessionInputBanners/sessionWorktreeCleanupEditor.js';
import { ISessionsListModelService, SessionsListModelService } from '../sessionsListModelService.js';
import { ISessionInboxDecisionsService } from '../../common/sessionInboxDecisions.js';
import { SessionInboxDecisionsService } from '../sessionInboxDecisionsService.js';
import { ISessionsListUndoService, SessionsListUndoService } from '../sessionsListUndoService.js';
import { ISessionDraftsService, SessionDraftsService } from '../sessionDraftsService.js';
import { IScheduledChatsService, ScheduledChatsService } from '../scheduledChatsService.js';
import { IChatWindowService } from '../../../chatWindow/browser/chatWindow.js';
import { NullChatWindowService } from '../../../chatWindow/browser/nullChatWindowService.js';
import { EditorWindowMainSessionHost, EditorWindowShownChatService, IEditorWindowShownChatService } from '../agentsView/editorWindowMainSessionHost.js';
import { IChatViewFactory } from '../chatViewFactory.js';
import { DefaultChatViewFactory } from '../chat/defaultChatViewFactory.js';
// The chat background's commands, for the chat part's chats, which show over it
import '../chatBackgroundActions.js';
// The commands that the pull request and issue pills of its chats open them with
import '../github/gitHubReferenceActions.js';
import { INewChatVoiceTargetService, NewChatVoiceTargetService } from '../chat/newChatVoice.js';
import { ISessionChatPillsDebugService, SessionChatPillsDebugService } from '../chat/sessionChatInputToolbarDebug.js';
import { ISessionArchiveNudgeService, SessionArchiveNudgeService } from '../chat/sessionArchiveNudge.js';
import { IWorktreeSuggestionService, WorktreeSuggestionService } from '../worktreeSuggestion/worktreeSuggestionService.js';
import { ISessionChangesService, SessionChangesService } from '../../../sessionChanges/browser/sessionChangesService.js';
import { ChangesViewService } from '../../../sessionChanges/browser/changesViewService.js';
import { IChangesViewService } from '../../common/changesViewService.js';
import { ISessionsService } from '../sessionsService.js';
import { ISessionsNavigationService } from '../sessionsNavigationService.js';
import { EditorWindowSessionsService } from '../agentsView/editorWindowSessionsService.js';
import { EditorWindowSessionsNavigationHost } from '../agentsView/editorWindowSessionsNavigationHost.js';
import { EditorWindowSessionsPresenterService, IEditorWindowSessionsPresenterService } from './editorWindowSessionsPresenter.js';
import { EditorWindowSessionsRuntime, IEditorWindowSessionsRuntime } from './editorWindowSessionsRuntime.js';
import { AgentsChatPartFrame, IAgentsChatPartFrame } from '../agentsView/agentsChatPartFrame.js';
import { AgentsChatPartService, IAgentsChatPartService } from '../agentsView/agentsChatPart.js';
import { EditorWindowChatPartService, IEditorWindowChatPartService } from '../agentsView/agentsChatPartContribution.js';
import { EditorWindowComposerFoldersService, IEditorWindowComposerFoldersService } from './editorWindowComposerFolders.js';
import { WorkspaceFolderManagementContribution } from '../workspaceFolderManagement.js';
import { AgentsModeEditorHistoryContribution } from './agentsModeEditorHistory.js';
import { SessionsWorkspaceFolderLabelService } from '../sessionsWorkspaceFolderLabelService.js';
import { IWorkspaceFolderLabelService } from '../../../../services/workspaces/common/workspaceFolderLabelService.js';

export class EditorWindowAutomationToolsContribution extends Disposable {
	static readonly ID = 'workbench.contrib.editorWindowAutomationTools';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentsViewProvidersService providersService: IAgentsViewProvidersService,
	) {
		super();
		this._register(instantiationService.createInstance(AutomationTools, () => providersService.acquire()));
	}
}

registerWorkbenchContribution2(EditorWindowAutomationToolsContribution.ID, EditorWindowAutomationToolsContribution, WorkbenchPhase.Eventually);

// The sessions services of an editor window, for the sessions features it can host. Every one is created only as it is
// first used, and nothing in the window uses them until such a feature does.
registerWorkbenchContribution2(EditorWindowWorktreeCleanup.ID, EditorWindowWorktreeCleanup, { editorTypeId: SessionWorktreeCleanupEditor.ID });
// Mounts the focused chat's folders while the window is in Agents mode; does nothing in other editor windows
registerWorkbenchContribution2(WorkspaceFolderManagementContribution.ID, WorkspaceFolderManagementContribution, WorkbenchPhase.AfterRestored);
// Remembers the chats the window starts in Agents mode, which its sessions list shows by default
registerWorkbenchContribution2(SessionsWindowChatsContribution.ID, SessionsWindowChatsContribution, WorkbenchPhase.AfterRestored);
// Saves the editor history when the window enters Agents mode and restores it when it leaves; starts with the workbench,
// before anything can switch the mode
registerWorkbenchContribution2(AgentsModeEditorHistoryContribution.ID, AgentsModeEditorHistoryContribution, WorkbenchPhase.BlockStartup);
registerEditorWindowSessionsSingleton(ISessionsHostLayoutService, EditorWindowSessionsHostLayout, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsProvidersService, EditorWindowSessionsProvidersService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IWorkspaceFolderRepositories, WorkspaceFolderRepositories, InstantiationType.Delayed);
registerWorkbenchContribution2(WorkspaceFolderRepositoriesPreviousWorkspaceFiles.ID, WorkspaceFolderRepositoriesPreviousWorkspaceFiles, WorkbenchPhase.AfterRestored);
registerEditorWindowSessionsSingleton(ISessionsManagementService, SessionsManagementService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IChatHostOpenerService, ChatHostOpenerService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionChangesStatsCache, SessionChangesStatsCache, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionOpenTelemetryService, SessionOpenTelemetryService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionSectionOrderService, SessionSectionOrderService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionGroupsService, SessionGroupsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionLabelsService, SessionLabelsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsListViewsService, SessionsListViewsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsWindowScopeService, SessionsWindowScopeService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionAgentMergeService, SessionAgentMergeService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionWorkspacesService, SessionWorkspacesService, InstantiationType.Delayed);
registerWorkbenchContribution2(SessionWorkspacesContextKeys.ID, SessionWorkspacesContextKeys, WorkbenchPhase.AfterRestored);
registerEditorWindowSessionsSingleton(ISessionComparisonService, SessionComparisonService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAgentHostFilterService, AgentHostFilterService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionRepositoryPicker, DefaultSessionRepositoryPicker, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsListPresentation, DefaultSessionsListPresentation, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IPullRequestIconCache, PullRequestIconCache, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAICustomizationMcpServerCountService, AICustomizationMcpServerCountService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAgentsWindowExtensionSuggestionsService, AgentsWindowExtensionSuggestionsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ICustomViewService, EditorWindowCustomViewService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IPinnedCanvasService, EditorWindowPinnedCanvasService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISideChatPlacementService, EditorWindowSideChatPlacementService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAgentFeedbackService, EditorWindowAgentFeedbackService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAquariumService, EditorWindowAquariumService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ICodeReviewService, EditorWindowCodeReviewService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsChatViewStateService, SessionsChatViewStateService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsChatBackgroundService, SessionsChatBackgroundService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(INewSessionComposerService, NewSessionComposerService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionActivityBarActivityService, SessionActivityBarActivityService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IDiffEditorOptionsService, DiffEditorOptionsService, InstantiationType.Delayed);
// Labels the folders that Agents mode mounts as the Agents window does; other editor windows keep the default labels
registerEditorWindowSessionsSingleton(IWorkspaceFolderLabelService, SessionsWorkspaceFolderLabelService, InstantiationType.Delayed);

// The sessions UI that a feature hosts in an editor window, such as a sessions list or the chat part: its hosts, its
// composers' drafts and scheduled requests, and the changes of its sessions, as the Agents window has them
registerEditorWindowSessionsSingleton(ISessionsListModelService, SessionsListModelService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionInboxDecisionsService, SessionInboxDecisionsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsListUndoService, SessionsListUndoService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionHostService, SessionHostService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IFocusedSessionHostService, FocusedSessionHostService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IGitHubService, GitHubService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionWorktreeCleanupService, SessionWorktreeCleanupService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionDraftsService, SessionDraftsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IScheduledChatsService, ScheduledChatsService, InstantiationType.Delayed);
// Editor windows open no separate chat windows: the chats' input toolbars, which inject it, find none
registerEditorWindowSessionsSingleton(IChatWindowService, NullChatWindowService, InstantiationType.Delayed);
// The chat that the window's host shows, which features bind
registerEditorWindowSessionsSingleton(IEditorWindowShownChatService, EditorWindowShownChatService, InstantiationType.Delayed);
// Not delayed: hosts are compared by identity, which a delayed proxy would not keep. It does nothing until a feature binds what it shows
registerEditorWindowSessionsSingleton(ISessionHost, EditorWindowMainSessionHost, InstantiationType.Eager);
// As the Agents window's, so that its chats show over the chat background the user picked
registerEditorWindowSessionsSingleton(IChatViewFactory, DefaultChatViewFactory, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(INewChatVoiceTargetService, NewChatVoiceTargetService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionChatPillsDebugService, SessionChatPillsDebugService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionArchiveNudgeService, SessionArchiveNudgeService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IWorktreeSuggestionService, WorktreeSuggestionService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionChangesService, SessionChangesService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IChangesViewService, ChangesViewService, InstantiationType.Delayed);
// Its sessions and their chats, which its presenter shows: the chat part, while a feature shows them there, or the Chat view
registerEditorWindowSessionsSingleton(ISessionsService, EditorWindowSessionsService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(ISessionsNavigationService, EditorWindowSessionsNavigationHost, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IEditorWindowSessionsPresenterService, EditorWindowSessionsPresenterService, InstantiationType.Delayed);
// Holds the sessions providers for the features that enable it, while what they show shows
registerEditorWindowSessionsSingleton(IEditorWindowSessionsRuntime, EditorWindowSessionsRuntime, InstantiationType.Delayed);

// The chat part, which shows chats of sessions in tabs beside the editor area, once a feature enables it
registerEditorWindowSessionsSingleton(IEditorWindowChatPartService, EditorWindowChatPartService, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAgentsChatPartFrame, AgentsChatPartFrame, InstantiationType.Delayed);
registerEditorWindowSessionsSingleton(IAgentsChatPartService, AgentsChatPartService, InstantiationType.Delayed);
// The folders that the window's new-session composers offer, which reading does not create the chat part for
registerEditorWindowSessionsSingleton(IEditorWindowComposerFoldersService, EditorWindowComposerFoldersService, InstantiationType.Delayed);
