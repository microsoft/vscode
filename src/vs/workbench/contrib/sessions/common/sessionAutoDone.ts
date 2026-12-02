/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { getGitHubPullRequestRefs, ISession, sessionHasChanges, SessionStatus } from '../../../services/sessions/common/session.js';

/** When a session is done, as its agent declares it from a closed vocabulary. Without a declaration, the default rules apply. */
export const enum SessionDoneWhen {
	/** When its pull request merges. */
	PullRequestMerged = 'prMerged',
	/** When the user has read its answer, as for a one-off question. */
	AnswerRead = 'answerRead',
	/** Only when the user marks it done. */
	Manual = 'manual',
}

export const SESSION_DONE_WHEN_VALUES: readonly SessionDoneWhen[] = [SessionDoneWhen.PullRequestMerged, SessionDoneWhen.AnswerRead, SessionDoneWhen.Manual];

/** Why Auto Done moves a session to Done. */
export const enum SessionDoneReason {
	PullRequestMerged = 'prMerged',
	PullRequestClosed = 'prClosed',
	AnswerRead = 'answerRead',
	QuickChatRead = 'quickChatRead',
	Idle = 'idle',
}

export interface ISessionDoneContext {
	readonly now: number;
	/** How many days a finished, read session without changes waits before it is done. */
	readonly idleDays: number;
	/** What the session's agent declared, if anything. */
	readonly declared: SessionDoneWhen | undefined;
	/** Why the user keeps the session in view, if they do: only a pull request or its agent's declaration moves it then. */
	readonly kept: 'pinned' | 'priority' | undefined;
	/** The session's last update when the user restored it from Done: it stays until it changes again. */
	readonly restoredAt: number | undefined;
}

export interface ISessionDoneVerdict {
	/** The condition, as the hover states it: "Done when pull request #12 merges". */
	readonly condition: string;
	/** Why the session is done now, when it is. */
	readonly reason?: SessionDoneReason;
	/** What holds the session back, when it is not done and something specific stops it. */
	readonly blocker?: string;
}

const DAY = 24 * 60 * 60 * 1000;
/** A read quick chat rarely matters a day later. */
const QUICK_CHAT_IDLE_DAYS = 1;

/**
 * Whether Auto Done may move `session` to Done, and why or why not. The rules never move a session that needs the user,
 * works, has an open pull request or changes without one, and inactivity never moves a pinned or P0 to P1 session.
 */
export function evaluateSessionDone(session: ISession, context: ISessionDoneContext, reader: IReader | undefined): ISessionDoneVerdict {
	const gitHubInfo = session.workspace.read(reader)?.folders[0]?.gitRepository?.gitHubInfo?.read(reader);
	const pullRequest = getGitHubPullRequestRefs(gitHubInfo)[0];
	const pullRequestState = pullRequest ? pullRequest.liveState ?? pullRequest.state ?? 'open' : undefined;
	const quickChat = session.isQuickChat?.read(reader) ?? false;
	const condition = getDoneCondition(context.declared, pullRequest?.number, quickChat, context.idleDays);

	if (context.declared === SessionDoneWhen.Manual) {
		return { condition };
	}
	switch (session.status.read(reader)) {
		case SessionStatus.InProgress:
			return { condition, blocker: localize('autoDone.blocker.working', "it is working") };
		case SessionStatus.NeedsInput:
			return { condition, blocker: localize('autoDone.blocker.question', "it waits for you") };
		case SessionStatus.Error:
			return { condition, blocker: localize('autoDone.blocker.failed', "its last turn failed") };
		case SessionStatus.Untitled:
			return { condition };
	}
	if (!session.isRead.read(reader)) {
		return { condition, blocker: localize('autoDone.blocker.unread', "you have not read its result") };
	}
	const updatedAt = session.updatedAt.read(reader).getTime();
	if (context.restoredAt !== undefined && updatedAt <= context.restoredAt) {
		return { condition, blocker: localize('autoDone.blocker.restored', "you restored it, so it stays until it changes") };
	}

	if (pullRequest) {
		if (pullRequestState === 'merged') {
			return { condition, reason: SessionDoneReason.PullRequestMerged };
		}
		if (pullRequestState === 'closed') {
			return context.declared === SessionDoneWhen.PullRequestMerged
				? { condition, blocker: localize('autoDone.blocker.prClosed', "pull request #{0} closed without merging", pullRequest.number) }
				: { condition, reason: SessionDoneReason.PullRequestClosed };
		}
		return { condition, blocker: localize('autoDone.blocker.prOpen', "pull request #{0} is open", pullRequest.number) };
	}
	if (context.declared === SessionDoneWhen.PullRequestMerged) {
		return { condition, blocker: localize('autoDone.blocker.noPr', "it has no pull request yet") };
	}
	if (context.declared === SessionDoneWhen.AnswerRead) {
		return { condition, reason: SessionDoneReason.AnswerRead };
	}

	if (context.kept === 'pinned') {
		return { condition, blocker: localize('autoDone.blocker.pinned', "it is pinned") };
	}
	if (context.kept === 'priority') {
		return { condition, blocker: localize('autoDone.blocker.priority', "its priority is high") };
	}
	if (sessionHasChanges(session, reader)) {
		return { condition, blocker: localize('autoDone.blocker.changes', "it has changes without a pull request") };
	}
	const idleDays = quickChat ? QUICK_CHAT_IDLE_DAYS : context.idleDays;
	if (context.now - updatedAt >= idleDays * DAY) {
		return { condition, reason: quickChat ? SessionDoneReason.QuickChatRead : SessionDoneReason.Idle };
	}
	return { condition };
}

function getDoneCondition(declared: SessionDoneWhen | undefined, pullRequestNumber: number | undefined, quickChat: boolean, idleDays: number): string {
	switch (declared) {
		case SessionDoneWhen.Manual:
			return localize('autoDone.when.manual', "Done when you mark it done");
		case SessionDoneWhen.AnswerRead:
			return localize('autoDone.when.answerRead', "Done when you have read its answer");
		case SessionDoneWhen.PullRequestMerged:
			return pullRequestNumber !== undefined
				? localize('autoDone.when.prMerged', "Done when pull request #{0} merges", pullRequestNumber)
				: localize('autoDone.when.prMergedNone', "Done when its pull request merges");
	}
	if (pullRequestNumber !== undefined) {
		return localize('autoDone.when.pr', "Done when pull request #{0} merges or closes", pullRequestNumber);
	}
	if (quickChat) {
		return localize('autoDone.when.quickChat', "Done a day after you read it");
	}
	return idleDays === 1
		? localize('autoDone.when.idleDay', "Done a day after you read it, unless it has changes")
		: localize('autoDone.when.idle', "Done {0} days after you read it, unless it has changes", idleDays);
}

/** A short label of why a session is done, for its row. */
export function getSessionDoneReasonLabel(reason: SessionDoneReason): string {
	switch (reason) {
		case SessionDoneReason.PullRequestMerged: return localize('autoDone.reason.prMerged', "PR merged");
		case SessionDoneReason.PullRequestClosed: return localize('autoDone.reason.prClosed', "PR closed");
		case SessionDoneReason.AnswerRead: return localize('autoDone.reason.answerRead', "Answer read");
		case SessionDoneReason.QuickChatRead: return localize('autoDone.reason.quickChat', "Read chat");
		case SessionDoneReason.Idle: return localize('autoDone.reason.idle', "Idle");
	}
}

/** How a declaration of {@link SessionDoneWhen} reads in a picker. */
export function getSessionDoneWhenLabel(when: SessionDoneWhen): string {
	switch (when) {
		case SessionDoneWhen.PullRequestMerged: return localize('autoDone.whenLabel.prMerged', "When Its Pull Request Merges");
		case SessionDoneWhen.AnswerRead: return localize('autoDone.whenLabel.answerRead', "When I Have Read Its Answer");
		case SessionDoneWhen.Manual: return localize('autoDone.whenLabel.manual', "When I Mark It Done");
	}
}
