/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { Range, type IRange } from '../../../../editor/common/core/range.js';
import { localize } from '../../../../nls.js';
import { IAgentHostConnectionsService } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { AgentFeedbackReviewCommandId, IChatAgentFeedbackPullRequestThreadLink, IChatAgentFeedbackReviewComment } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IFocusedSessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ICodeReviewService } from '../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { IAgentFeedbackService } from '../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState } from '../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';

/**
 * Feedback kinds that originate from a review the user triages (a pull request
 * review or an in-product code review). Mirrors the server-side reviewable
 * kinds and excludes user-authored feedback.
 */
const REVIEWABLE_KINDS: ReadonlySet<AgentFeedbackKind> = new Set([AgentFeedbackKind.PRReview, AgentFeedbackKind.AgentReview]);

/**
 * Localized origin label for a reviewable feedback item, matching the labels
 * the agent feedback editor widget shows.
 */
function kindLabel(kind: AgentFeedbackKind): string | undefined {
	switch (kind) {
		case AgentFeedbackKind.PRReview:
			return localize('agentFeedbackReview.prReview', "PR Review");
		case AgentFeedbackKind.AgentReview:
			return localize('agentFeedbackReview.agentReview', "Agent Review");
		default:
			return undefined;
	}
}

function getOwningSessionResource(sessionsManagementService: ISessionsManagementService, resource: URI): URI {
	return sessionsManagementService.getSessionForChatResource(resource)?.session.resource ?? resource;
}

function resolvePullRequestThreadSessionResource(
	sessionsManagementService: ISessionsManagementService,
	agentHostConnectionsService: IAgentHostConnectionsService,
	sessionOrChatResource: UriComponents | string,
): URI | undefined {
	const raw = typeof sessionOrChatResource === 'string' ? URI.parse(sessionOrChatResource) : URI.revive(sessionOrChatResource);
	if (sessionsManagementService.getSession(raw) || sessionsManagementService.getSessionForChatResource(raw) || agentHostConnectionsService.resolveSessionResourceIdentity(raw)) {
		return getOwningSessionResource(sessionsManagementService, raw);
	}
	const mapped = agentHostConnectionsService.getSessionResource(raw);
	return mapped ? getOwningSessionResource(sessionsManagementService, mapped) : undefined;
}

/**
 * Registers the commands the chat `viewUnreviewedComments` confirmation
 * renderer (in `vs/workbench/contrib/chat`) uses to fetch unreviewed comments
 * and apply the user's selection. Keeping the logic here means the chat layer
 * never depends on the `vs/sessions` feedback model.
 */
export function registerAgentFeedbackReviewCommands(): IDisposable {
	const registrations = new DisposableStore();

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.GetComments, (accessor, sessionOrChatResource: UriComponents): IChatAgentFeedbackReviewComment[] => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const resource = getOwningSessionResource(accessor.get(ISessionsManagementService), URI.revive(sessionOrChatResource));
		return feedbackService.getFeedback(resource)
			.filter(item => item.state === AgentFeedbackState.Created && REVIEWABLE_KINDS.has(item.kind))
			.map(item => ({
				id: item.id,
				kindLabel: kindLabel(item.kind),
				text: item.text,
				fileUri: item.resourceUri,
			}));
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.GetPullRequestThreadLinks, (accessor, sessionOrChatResource: UriComponents): IChatAgentFeedbackPullRequestThreadLink[] => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const resource = getOwningSessionResource(accessor.get(ISessionsManagementService), URI.revive(sessionOrChatResource));
		// Every state is linkable: a thread the agent already addressed should
		// still reveal its comment, unlike the `created`-only review list.
		return feedbackService.getFeedback(resource)
			.filter(item => item.kind === AgentFeedbackKind.PRReview && !!item.sourcePRReviewCommentId)
			.map(item => ({ pullRequestThreadId: item.sourcePRReviewCommentId!, commentId: item.id }));
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.Reveal, async (accessor, sessionOrChatResource: UriComponents, commentId: string): Promise<void> => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const resource = getOwningSessionResource(accessor.get(ISessionsManagementService), URI.revive(sessionOrChatResource));
		await feedbackService.revealFeedback(resource, commentId);
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.RevealAt, async (accessor, resourceUri: string, range: IRange): Promise<void> => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const resource = URI.parse(resourceUri);
		// A rendered `addComment` tool call links here without knowing the
		// session URI, so resolve the owning session from the file it commented
		// on. Prefer the session the file belongs to (which falls back to the
		// active session for in-scope files, so the "open file at range"
		// affordance works even before the resource has accumulated feedback);
		// fall back to the most recent session that has feedback for it.
		const sessionResource = feedbackService.getFeedbackSessionResource(resource)
			?? feedbackService.getMostRecentSessionForResource(resource);
		if (!sessionResource) {
			return;
		}
		// Prefer revealing via the matching feedback item so its editor widget
		// expands (the navigation anchor is set from the item id); fall back to
		// opening the file at the range when no item matches.
		const match = feedbackService.getFeedback(sessionResource).find(item => isEqual(item.resourceUri, resource) && Range.equalsRange(item.range, range));
		if (match) {
			await feedbackService.revealFeedback(sessionResource, match.id);
		} else {
			await feedbackService.revealSessionComment(sessionResource, '', resource, range);
		}
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.RevealPullRequestThread, async (accessor, pullRequestThreadId: string, sessionOrChatResource?: UriComponents | string): Promise<boolean> => {
		if (typeof pullRequestThreadId !== 'string' || !pullRequestThreadId) {
			return false;
		}
		const feedbackService = accessor.get(IAgentFeedbackService);
		const sessionResource = sessionOrChatResource !== undefined
			? resolvePullRequestThreadSessionResource(accessor.get(ISessionsManagementService), accessor.get(IAgentHostConnectionsService), sessionOrChatResource)
			: accessor.get(IFocusedSessionHostService).getFocusedHost().session.get()?.resource;
		const mirror = sessionResource && feedbackService.getFeedback(sessionResource)
			.find(item => item.kind === AgentFeedbackKind.PRReview && item.sourcePRReviewCommentId === pullRequestThreadId);
		if (!sessionResource || !mirror) {
			return false;
		}
		await feedbackService.revealFeedback(sessionResource, mirror.id);
		return true;
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.Delete, (accessor, sessionOrChatResource: UriComponents, commentId: string): void => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const codeReviewService = accessor.get(ICodeReviewService);
		const resource = getOwningSessionResource(accessor.get(ISessionsManagementService), URI.revive(sessionOrChatResource));
		// Suppress the originating PR comment first (before removing the mirror)
		// so the PR-review seeder does not immediately re-create the mirror the
		// user just deleted.
		const item = feedbackService.getFeedback(resource).find(f => f.id === commentId);
		if (item?.kind === AgentFeedbackKind.PRReview && item.sourcePRReviewCommentId) {
			codeReviewService.dismissPRReviewComment(resource, item.sourcePRReviewCommentId);
		}
		feedbackService.removeFeedback(resource, commentId);
	}));

	registrations.add(CommandsRegistry.registerCommand(AgentFeedbackReviewCommandId.Accept, (accessor, sessionOrChatResource: UriComponents, commentIds: readonly string[]): void => {
		const feedbackService = accessor.get(IAgentFeedbackService);
		const resource = getOwningSessionResource(accessor.get(ISessionsManagementService), URI.revive(sessionOrChatResource));
		for (const id of commentIds) {
			feedbackService.acceptFeedback(resource, id, { revealToAgent: true });
		}
	}));

	return registrations;
}
