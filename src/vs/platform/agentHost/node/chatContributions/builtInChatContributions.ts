/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { IAgentHostChatContributions } from '../../common/agentHostChatContributionsService.js';
import { AdditionalWorktreeLifecycleContribution } from './additionalWorktreeLifecycle/additionalWorktreeLifecycleContribution.js';
import { FolderIsolationContribution } from './folderIsolation/folderIsolation.js';
import { ArtifactToolsContribution } from './artifactTools/artifactToolsContribution.js';
import { ArtifactRunsContribution } from './artifactRuns/artifactRunsContribution.js';
import { ChatArchiveContribution } from './chatArchive/chatArchiveContribution.js';
import { ChatConfigContribution } from './chatConfig/chatConfigContribution.js';
import { ChatDraftContribution } from './chatDraft/chatDraftContribution.js';
import { ChatInputContribution } from './chatInput/chatInputContribution.js';
import { ChatReadContribution } from './chatRead/chatReadContribution.js';
import { ChatSurfaceContribution } from './chatSurface/chatSurfaceContribution.js';
import { ChatUsageContribution } from './chatUsage/chatUsageContribution.js';
import { CheckpointAndChangesetContribution } from './checkpointAndChangeset/checkpointAndChangesetContribution.js';
import { ExternalSessionAdoptionContribution } from './externalSessionAdoption/externalSessionAdoptionContribution.js';
import { GitHubReferencesContribution } from './githubReferences/githubReferencesContribution.js';
import { GitRepositoryRootsContribution } from './gitRepositoryRoots/gitRepositoryRootsContribution.js';
import { LocalCommandContribution } from './localCommand/localCommandContribution.js';
import { MarkdownPlanRichLinksContribution } from './markdownPlanRichLinks/markdownPlanRichLinksContribution.js';
import { MarkUnreadContribution } from './markUnread/markUnreadContribution.js';
import { ModelRouterDecisionsContribution } from './modelRouterDecisions/modelRouterDecisionsContribution.js';
import { NextActionPredictionContribution } from './nextActionPrediction/nextActionPredictionContribution.js';
import { PersistedTurnUsageContribution } from './persistedTurnUsage/persistedTurnUsageContribution.js';
import { PersistedFailedTurnsContribution } from './persistedFailedTurns/persistedFailedTurnsContribution.js';
import { ProcessPerformanceContribution } from './processPerformance/processPerformanceContribution.js';
import { PickedPullRequestContribution } from './pickedPullRequest/pickedPullRequestContribution.js';
import { PullRequestChatContribution } from './pullRequest/pullRequestChatContribution.js';
import { PullRequestCheckoutHintContribution } from './pullRequestCheckoutHint/pullRequestCheckoutHintContribution.js';
import { SessionWorkspaceConversionContribution } from './sessionWorkspaceConversion/sessionWorkspaceConversionContribution.js';
import { QueueDrainContribution } from './queueDrain/queueDrainContribution.js';
import { RequestDiffSurvivalContribution } from './requestDiffSurvival/requestDiffSurvivalContribution.js';
import { RemoteSessionOriginContribution } from './remoteSessionOrigin/remoteSessionOriginContribution.js';
import { ResumeAfterRestartContribution } from './resumeAfterRestart/resumeAfterRestartContribution.js';
import { ScheduledChatMovesContribution } from './scheduledChatMoves/scheduledChatMovesContribution.js';
import { SessionFlagsContribution } from './sessionFlags/sessionFlagsContribution.js';
import { SessionInputNeededContribution } from './sessionInputNeeded/sessionInputNeededContribution.js';
import { SessionSummaryTelemetryContribution } from './sessionSummaryTelemetry/sessionSummaryTelemetryContribution.js';
import { SessionTitleContribution } from './sessionTitle/sessionTitleContribution.js';
import { SideChatContribution } from './sideChat/sideChatContribution.js';
import { TurnAdmissionContribution } from './turnAdmission/turnAdmissionContribution.js';
import { TurnDelegationContribution } from './turnDelegation/turnDelegationContribution.js';
import { WorktreeAnnouncementContribution } from './worktreeAnnouncement/worktreeAnnouncementContribution.js';
import { WorkspaceContextContribution } from './workspaceContext/workspaceContextContribution.js';
import { WorkingDirectoriesContextContribution } from './workingDirectoriesContext/workingDirectoriesContextContribution.js';
import { WorktreeFailureContribution } from './worktreeFailure/worktreeFailureContribution.js';
import { WorktreeGitLfsContribution } from './worktreeGitLfs/worktreeGitLfsContribution.js';

/** Registers all built-in chat contribution constructors. */
export function registerBuiltInChatContributions(
	contributions: IAgentHostChatContributions,
): IDisposable {
	const registrations = new DisposableStore();
	registrations.add(contributions.registerContribution(ProcessPerformanceContribution));
	registrations.add(contributions.registerContribution(WorktreeFailureContribution));
	registrations.add(contributions.registerContribution(LocalCommandContribution));
	registrations.add(contributions.registerContribution(ExternalSessionAdoptionContribution));
	registrations.add(contributions.registerContribution(TurnAdmissionContribution));
	registrations.add(contributions.registerContribution(GitRepositoryRootsContribution));
	registrations.add(contributions.registerContribution(ChatInputContribution));
	registrations.add(contributions.registerContribution(PullRequestChatContribution));
	registrations.add(contributions.registerContribution(PickedPullRequestContribution));
	registrations.add(contributions.registerContribution(PullRequestCheckoutHintContribution));
	registrations.add(contributions.registerContribution(TurnDelegationContribution));
	registrations.add(contributions.registerContribution(ChatUsageContribution));
	registrations.add(contributions.registerContribution(PersistedTurnUsageContribution));
	registrations.add(contributions.registerContribution(PersistedFailedTurnsContribution));
	registrations.add(contributions.registerContribution(WorktreeAnnouncementContribution));
	registrations.add(contributions.registerContribution(WorktreeGitLfsContribution));
	registrations.add(contributions.registerContribution(CheckpointAndChangesetContribution));
	registrations.add(contributions.registerContribution(RequestDiffSurvivalContribution));
	registrations.add(contributions.registerContribution(SessionWorkspaceConversionContribution));
	registrations.add(contributions.registerContribution(FolderIsolationContribution));
	registrations.add(contributions.registerContribution(ScheduledChatMovesContribution));
	registrations.add(contributions.registerContribution(QueueDrainContribution));
	registrations.add(contributions.registerContribution(SessionInputNeededContribution));
	registrations.add(contributions.registerContribution(GitHubReferencesContribution));
	registrations.add(contributions.registerContribution(SessionTitleContribution));
	registrations.add(contributions.registerContribution(MarkUnreadContribution));
	registrations.add(contributions.registerContribution(ChatDraftContribution));
	registrations.add(contributions.registerContribution(NextActionPredictionContribution));
	registrations.add(contributions.registerContribution(ChatConfigContribution));
	registrations.add(contributions.registerContribution(MarkdownPlanRichLinksContribution));
	registrations.add(contributions.registerContribution(WorkingDirectoriesContextContribution));
	registrations.add(contributions.registerContribution(WorkspaceContextContribution));
	registrations.add(contributions.registerContribution(ArtifactToolsContribution));
	registrations.add(contributions.registerContribution(ArtifactRunsContribution));
	registrations.add(contributions.registerContribution(ChatSurfaceContribution));
	registrations.add(contributions.registerContribution(RemoteSessionOriginContribution));
	registrations.add(contributions.registerContribution(SideChatContribution));
	registrations.add(contributions.registerContribution(ModelRouterDecisionsContribution));
	registrations.add(contributions.registerContribution(SessionFlagsContribution));
	registrations.add(contributions.registerContribution(AdditionalWorktreeLifecycleContribution));
	registrations.add(contributions.registerContribution(ChatArchiveContribution));
	registrations.add(contributions.registerContribution(ChatReadContribution));
	registrations.add(contributions.registerContribution(SessionSummaryTelemetryContribution));
	registrations.add(contributions.registerContribution(ResumeAfterRestartContribution));
	return registrations;
}
