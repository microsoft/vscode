/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SessionsGrouping, SessionsSorting, ISessionSection, ISessionSectionWorkspace, ISessionRepository, ISessionShowMore, SessionListItem } from './sessionsListCommon.js';
import { IDelayedHoverOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable, IReader } from '../../../../../base/common/observable.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename, IExtUri, isEqual } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { isSideChat } from '../sideChatPlacement.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ChatSessionArchiveActionWording, getChatSessionArchivedSectionLabel } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ChatInteractivity, ChatOriginKind, getGitHubRepositoryOfUrl, getSessionFolderGitHubRepository, getSessionPresentationWorkspace, getUntitledSessionTitle, GITHUB_REMOTE_FILE_SCHEME, IChat, ISession, ISessionEnvironment, ISessionWorkspace, SessionStatus } from '../../../../services/sessions/common/session.js';
import { AgentSessionApprovalModel, IAgentSessionApprovalInfo } from '../../../chat/browser/agentSessions/agentSessionApprovalModel.js';
import { inheritableSessionTarget, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { getSessionComparisonChat, getSessionComparisonHarnessDisplayLabel, getSessionComparisonParticipantsInDisplayOrder, ISessionComparison, SessionComparisonParticipantRole } from '../../common/sessionComparison.js';
import { compareSessionEnvironments, getSessionEnvironments } from './sessionsListFilters.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { InboxNotificationPriority } from '../../common/sessionAttentionService.js';
import { InboxPriorityOrder } from '../../common/sessionConfig.js';
import { getSessionWorkspaceFileName, IRecentSessionWorkspace } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionLabel } from '../sessionLabelsService.js';
import { getSessionInboxPriority, getSessionInboxSection, SessionInboxSection, sessionInboxSections } from '../../common/sessionInbox.js';

export const NEW_SESSION_SECTION_ID = 'newSession';
export const AUTOMATIONS_SECTION_ID = 'automations';
export const CUSTOMIZATIONS_SECTION_ID = 'customizations';
/** Prefixes the rows of canvases pinned to the sidebar, which the Canvases section lists. */
export const PINNED_CANVAS_SECTION_PREFIX = 'pinnedCanvas:';
export const EXTERNAL_SESSIONS_SECTION_ID = 'external';
/** Ungrouped sessions sectioned by date share one sort order across these sections, in display order. */
export const DATE_SECTION_IDS: readonly string[] = ['recent', 'older'];
/** The header whose rows are the custom groups, while Group by Workspace separates groups and workspaces. */
export const GROUPS_SECTION_ID = 'groups';
/** The header whose rows are the workspaces, while Group by Workspace separates groups and workspaces. */
export const WORKSPACES_SECTION_ID = 'workspaces';
export const SessionsListNestedStatusEnabledContext = new RawContextKey<boolean>('sessionsListNestedStatusEnabled', false);

export function getChatTitle(chat: IChat, reader?: IReader): string {
	if (chat.status.read(reader) === SessionStatus.Untitled) {
		return getUntitledSessionTitle(false);
	}
	return chat.title.read(reader).trim() || localize('untitledChat', "Untitled Chat");
}

/**
 * The chats a session lists below its row: its peer chats, not its main chat, subagents or hidden chats, archived chats
 * only with `showArchived`, and its side chats only without `hideSideChats`, as while side chats show in the side pane
 * ({@link ISideChatPlacementService.inSidePane}).
 */
export function getSessionListChats(session: ISession, reader?: IReader, showArchived = false, hideSideChats = false): readonly IChat[] {
	const mainChat = session.mainChat.read(reader);
	return session.chats.read(reader).filter(chat =>
		!isEqual(chat.resource, mainChat.resource) &&
		chat.origin?.kind !== ChatOriginKind.Tool &&
		!(hideSideChats && isSideChat(chat)) &&
		(!chat.isArchived.read(reader) || showArchived) &&
		chat.interactivity.read(reader) !== ChatInteractivity.Hidden
	);
}

/** Status categories in descending order of attention. */
export const enum NestedStatusCategory {
	NeedsInput = 0,
	Failed = 1,
	PullRequestAttention = 2,
	Unread = 3,
	Working = 4,
	Idle = 5,
}

export interface INestedStatusSummary {
	readonly total: number;
	readonly counts: ReadonlyMap<NestedStatusCategory, number>;
	readonly ranked: readonly { readonly chat: IChat; readonly category: NestedStatusCategory }[];
	readonly unacknowledged: readonly { readonly category: NestedStatusCategory; readonly count: number }[];
	readonly top: { readonly category: NestedStatusCategory; readonly count: number } | undefined;
}

/** List-owned capabilities shared by the session and header renderers. */
export interface ISessionNestedStatusConfig {
	readonly enabled: IObservable<boolean>;
	readonly eligibleChats: (session: ISession, reader: IReader | undefined) => readonly IChat[];
	readonly isAcknowledged: (chat: IChat, category: NestedStatusCategory) => boolean;
	readonly ackVersion: IObservable<number>;
	readonly isCollapsed: (session: ISession, reader: IReader | undefined) => boolean;
	readonly expandSession: (session: ISession) => void;
	readonly openChat: (session: ISession, chat: IChat) => void;
	readonly openSession: (session: ISession) => void;
	readonly revealNested: (session: ISession, chatResource: URI) => void;
	/** `groupId` is the header's `getSessionListItemId` identity. */
	readonly revealGroupMember: (groupId: string, sessionResource: URI) => void;
	readonly failingCI: IObservable<ReadonlySet<string>>;
	readonly mainChatFailingCI: IObservable<ReadonlySet<string> | undefined>;
	readonly failingCIChatResources: IObservable<ReadonlySet<string>>;
	readonly registerRowHover: (element: SessionListItem, row: HTMLElement, factory: () => IDelayedHoverOptions) => IDisposable;
}

export function getChatStatusCategory(chat: IChat, reader: IReader | undefined, failingCIChatResources?: ReadonlySet<string>): NestedStatusCategory {
	let category: NestedStatusCategory;
	switch (chat.status.read(reader)) {
		case SessionStatus.NeedsInput: category = NestedStatusCategory.NeedsInput; break;
		case SessionStatus.Error: category = NestedStatusCategory.Failed; break;
		case SessionStatus.InProgress: category = NestedStatusCategory.Working; break;
		case SessionStatus.Untitled: category = NestedStatusCategory.Idle; break;
		default: category = chat.isRead.read(reader) ? NestedStatusCategory.Idle : NestedStatusCategory.Unread; break;
	}
	return category > NestedStatusCategory.PullRequestAttention && failingCIChatResources?.has(chat.resource.toString())
		? NestedStatusCategory.PullRequestAttention
		: category;
}

export function getSessionOwnStatusCategory(session: ISession, reader: IReader | undefined, failingCI: ReadonlySet<string> | undefined): NestedStatusCategory {
	const category = getChatStatusCategory(session.mainChat.read(reader), reader);
	return category !== NestedStatusCategory.NeedsInput && category !== NestedStatusCategory.Failed && category !== NestedStatusCategory.Working && failingCI?.has(session.sessionId)
		? NestedStatusCategory.PullRequestAttention
		: category;
}

export function getEligibleNestedChats(session: ISession, reader: IReader | undefined, hideSideChats: boolean, isPendingMove?: (chat: IChat) => boolean): readonly IChat[] {
	const chats = getSessionListChats(session, reader, false, hideSideChats);
	return isPendingMove ? chats.filter(chat => !isPendingMove(chat)) : chats;
}

export function isSummarizedNestedStatus(category: NestedStatusCategory): boolean {
	return category === NestedStatusCategory.NeedsInput || category === NestedStatusCategory.Failed || category === NestedStatusCategory.PullRequestAttention || category === NestedStatusCategory.Unread;
}

export function getNestedStatusSummary(chats: readonly IChat[], reader: IReader | undefined, isAcknowledged: (chat: IChat, category: NestedStatusCategory) => boolean, failingCIChatResources?: ReadonlySet<string>): INestedStatusSummary {
	const counts = new Map<NestedStatusCategory, number>();
	const unacknowledgedCounts = new Map<NestedStatusCategory, number>();
	const ranked = chats.map(chat => {
		const category = getChatStatusCategory(chat, reader, failingCIChatResources);
		if (category !== NestedStatusCategory.Idle) {
			counts.set(category, (counts.get(category) ?? 0) + 1);
		}
		if (isSummarizedNestedStatus(category) && !isAcknowledged(chat, category)) {
			unacknowledgedCounts.set(category, (unacknowledgedCounts.get(category) ?? 0) + 1);
		}
		return { chat, category };
	}).sort((a, b) => a.category - b.category);
	const unacknowledged = [...unacknowledgedCounts]
		.sort(([a], [b]) => a - b)
		.map(([category, count]) => ({ category, count }));
	return { total: chats.length, counts, ranked, unacknowledged, top: unacknowledged[0] };
}

export function getNestedStatusLabel(category: NestedStatusCategory, count: number): string {
	switch (category) {
		case NestedStatusCategory.NeedsInput: return localize('nestedStatusNeedsInput', "{0} input needed", count);
		case NestedStatusCategory.Failed: return localize('nestedStatusFailed', "{0} failed", count);
		case NestedStatusCategory.PullRequestAttention: return localize('nestedStatusPullRequestAttention', "{0} PR needs attention", count);
		case NestedStatusCategory.Unread: return localize('nestedStatusUnread', "{0} ready to review", count);
		case NestedStatusCategory.Working: return localize('nestedStatusWorking', "{0} working", count);
		case NestedStatusCategory.Idle: return localize('nestedStatusIdle', "{0} idle", count);
	}
}

/** Names the nested sessions in a category, so a collapsed parent's summary can't be mistaken for the parent's own status. */
export function getNestedStatusSummaryLabel(category: NestedStatusCategory, count: number): string {
	switch (category) {
		case NestedStatusCategory.NeedsInput: return localize('nestedStatusSummaryNeedsInput', "{0} nested sessions need input", count);
		case NestedStatusCategory.Failed: return localize('nestedStatusSummaryFailed', "{0} nested sessions failed", count);
		case NestedStatusCategory.PullRequestAttention: return localize('nestedStatusSummaryPullRequestAttention', "{0} nested sessions have PRs that need attention", count);
		case NestedStatusCategory.Unread: return localize('nestedStatusSummaryUnread', "{0} nested sessions ready to review", count);
		case NestedStatusCategory.Working: return localize('nestedStatusSummaryWorking', "{0} nested sessions working", count);
		case NestedStatusCategory.Idle: return localize('nestedStatusSummaryIdle', "{0} nested sessions idle", count);
	}
}

export function getNestedStatusCategoryName(category: NestedStatusCategory): string {
	switch (category) {
		case NestedStatusCategory.NeedsInput: return localize('nestedStatusCategoryNeedsInput', "Needs input");
		case NestedStatusCategory.Failed: return localize('nestedStatusCategoryFailed', "Failed");
		case NestedStatusCategory.PullRequestAttention: return localize('nestedStatusCategoryPullRequestAttention', "PR needs attention");
		case NestedStatusCategory.Unread: return localize('nestedStatusCategoryUnread', "Unread");
		case NestedStatusCategory.Working: return localize('nestedStatusCategoryWorking', "Working");
		case NestedStatusCategory.Idle: return localize('nestedStatusCategoryIdle', "Idle");
	}
}

export function getSessionsAggregateStatus(sessions: readonly ISession[], reader: IReader | undefined, failingCI: ReadonlySet<string> | undefined, hideSideChats: boolean, eligibleChats?: (session: ISession, reader: IReader | undefined) => readonly IChat[]): NestedStatusCategory | undefined {
	let highest: NestedStatusCategory | undefined;
	for (const session of sessions) {
		if (session.isArchived.read(reader)) {
			continue;
		}
		let category = getChatStatusCategory(session.mainChat.read(reader), reader);
		if (failingCI?.has(session.sessionId) && category > NestedStatusCategory.PullRequestAttention) {
			category = NestedStatusCategory.PullRequestAttention;
		}
		highest = highest === undefined ? category : Math.min(highest, category);
		if (highest === NestedStatusCategory.NeedsInput) {
			return highest;
		}
		for (const chat of eligibleChats?.(session, reader) ?? getEligibleNestedChats(session, reader, hideSideChats)) {
			highest = Math.min(highest, getChatStatusCategory(chat, reader));
			if (highest === NestedStatusCategory.NeedsInput) {
				return highest;
			}
		}
	}
	return highest;
}

/** `potentialPullRequests` comes from existing PR discovery, which remains independent of the experiment arm. */
export function couldShowSessionHeaderStatus(sessions: readonly ISession[], reader: IReader | undefined, hideSideChats: boolean, potentialPullRequests?: ReadonlySet<string>, eligibleChats?: (session: ISession, reader: IReader | undefined) => readonly IChat[]): boolean {
	const category = getSessionsAggregateStatus(sessions, reader, potentialPullRequests, hideSideChats, eligibleChats);
	return category !== undefined && category !== NestedStatusCategory.Idle;
}

export function isShortcutSection(sectionId: string): boolean {
	return sectionId === NEW_SESSION_SECTION_ID || sectionId === AUTOMATIONS_SECTION_ID || sectionId === CUSTOMIZATIONS_SECTION_ID || isPinnedCanvasSection(sectionId);
}

function isPinnedCanvasSection(sectionId: string): boolean {
	return sectionId.startsWith(PINNED_CANVAS_SECTION_PREFIX);
}

export const REPOSITORY_SECTION_PREFIX = 'repository:';
export const ENVIRONMENT_SECTION_PREFIX = 'environment:';
const LABEL_SECTION_PREFIX = 'label:';
const LABEL_WORKSPACE_SECTION_PREFIX = 'labelworkspace:';
/** The section of Group by Label that lists the sessions without a label. */
export const NO_LABEL_SECTION_ID = 'nolabel';

/** The section of Group by Label that lists the sessions whose primary label is `label`, or that have none. */
export function getLabelSectionId(label: ISessionLabel | undefined): string {
	return label ? `${LABEL_SECTION_PREFIX}${label.id}` : NO_LABEL_SECTION_ID;
}

/** Whether a section is one of Group by Label: of a label, or of the sessions without one. */
export function isLabelSection(sectionId: string): boolean {
	return sectionId.startsWith(LABEL_SECTION_PREFIX) || sectionId === NO_LABEL_SECTION_ID;
}

/** The node of a workspace in the section of `label` under Group by Label, or in No Label without one. */
export function getLabelWorkspaceSectionId(label: ISessionLabel | undefined, workspaceKey: string): string {
	return `${LABEL_WORKSPACE_SECTION_PREFIX}${label?.id ?? NO_LABEL_SECTION_ID}:${workspaceKey}`;
}

/** Whether a section is the node of a workspace in a section of Group by Label. */
export function isLabelWorkspaceSection(sectionId: string): boolean {
	return sectionId.startsWith(LABEL_WORKSPACE_SECTION_PREFIX);
}

/** The workspace of a session under Group by Label: the session lists under the workspace's node in the section of its label. */
export interface ISessionLabelWorkspace extends ISessionSectionWorkspace {
	/** The key the workspace keeps its labels under. */
	readonly key: string;
	readonly name: string;
}

/** Whether a section lists one workspace, repository, or environment and can be reordered among custom groups. */
export function isSessionGroupingSection(sectionId: string): boolean {
	return sectionId.startsWith('workspace:') || sectionId.startsWith(REPOSITORY_SECTION_PREFIX) || sectionId.startsWith(ENVIRONMENT_SECTION_PREFIX);
}

/** The {@link SessionSectionTypeContext} value of a section: its grouping kind, or its id for the fixed sections. */
export function getSessionSectionType(sectionId: string): string {
	return sectionId.startsWith('workspace:') ? 'workspace' : sectionId.startsWith(REPOSITORY_SECTION_PREFIX) ? 'repository' : sectionId.startsWith(ENVIRONMENT_SECTION_PREFIX) ? 'environment' : sectionId.startsWith(LABEL_SECTION_PREFIX) ? 'label' : isLabelWorkspaceSection(sectionId) ? 'labelWorkspace' : sectionId;
}

/**
 * The {@link ISessionSection.rootFolder} of a workspace or repository section with these sessions: the root folder of the
 * first session that has one. A session in a worktree of a repository has that repository as its root. None when that root is
 * a cloud folder, which an editor window can't open.
 */
export function getSessionsRootFolder(sessions: readonly ISession[]): URI | undefined {
	return getSessionsRoot(sessions)?.rootFolder;
}

/**
 * The {@link ISessionSection.rootFolder} and {@link ISessionSection.workspaceFile} of a workspace section with these
 * sessions, both of the same session: the first that has a root folder.
 */
export function getSessionsWorkspaceRoot(sessions: readonly ISession[]): Pick<ISessionSection, 'rootFolder' | 'workspaceFile'> {
	const root = getSessionsRoot(sessions);
	return { ...(root?.rootFolder ? { rootFolder: root.rootFolder } : {}), ...(root?.workspaceFile ? { workspaceFile: root.workspaceFile } : {}) };
}

/** The root folder of the first of `sessions` that has one, unless a cloud folder, and the local workspace file that session records. */
function getSessionsRoot(sessions: readonly ISession[]): { readonly rootFolder: URI | undefined; readonly workspaceFile: URI | undefined } | undefined {
	for (const session of sessions) {
		const workspace = getSessionPresentationWorkspace(session, undefined);
		const root = workspace?.folders[0]?.root;
		if (root) {
			const workspaceFile = (workspace.workspaceConfig ?? session.workspace.get()?.workspaceConfig)?.uri;
			return {
				rootFolder: root.scheme === GITHUB_REMOTE_FILE_SCHEME ? undefined : root,
				workspaceFile: workspaceFile?.scheme === Schemas.file ? workspaceFile : undefined,
			};
		}
	}
	return undefined;
}

//#region Approval Helpers

/**
 * The oldest pending approval across every chat in the session, regardless of
 * which chat it belongs to. Used where chats aren't rendered as separate rows
 * (e.g. the flat blocked-sessions dropdown), so the session row is the only
 * place an approval from any of its chats can surface.
 */
export function getFirstApprovalAcrossChats(approvalModel: AgentSessionApprovalModel, session: ISession, reader: IReader | undefined,): IAgentSessionApprovalInfo | undefined {
	let oldest: IAgentSessionApprovalInfo | undefined;
	for (const chat of session.chats.read(reader)) {
		const approval = approvalModel.getApproval(chat.resource).read(reader);
		if (approval && (!oldest || approval.since.getTime() < oldest.since.getTime())) {
			oldest = approval;
		}
	}
	return oldest;
}

/**
 * The pending approval on a session's main chat only. Used by the main
 * sessions tree, where nested/side chats are rendered as their own rows and
 * surface their own approval there instead of being aggregated onto the
 * parent session row.
 */
function getMainChatApproval(approvalModel: AgentSessionApprovalModel, session: ISession, reader: IReader | undefined): IAgentSessionApprovalInfo | undefined {
	const mainChat = session.mainChat.read(reader);
	if (!mainChat?.resource) {
		return undefined;
	}
	return approvalModel.getApproval(mainChat.resource).read(reader);
}

/**
 * The approval to show on a session row. When `aggregate` is true (flat lists
 * with no chat rows) it is the oldest approval across all chats; otherwise (the
 * main tree, which renders chats as their own rows) it is only the main chat's.
 */
export function getSessionRowApproval(approvalModel: AgentSessionApprovalModel, session: ISession, reader: IReader | undefined, aggregate: boolean): IAgentSessionApprovalInfo | undefined {
	return aggregate ? getFirstApprovalAcrossChats(approvalModel, session, reader) : getMainChatApproval(approvalModel, session, reader);
}

//#endregion

//#region Folder Matching

export function sessionMatchesFolder(session: ISession, folder: URI): boolean {
	const workspace = session.workspace.get();
	if (!workspace) {
		return false;
	}
	const folderStr = folder.toString();
	for (const folder of workspace.folders) {
		if (folder.workingDirectory?.toString() === folderStr || folder.root.toString() === folderStr) {
			return true;
		}
	}
	return false;
}

//#endregion

//#region Sorting & Grouping Helpers

export function sortSessions(sessions: ISession[], sorting: SessionsSorting, getSortKey?: (session: ISession, sorting: SessionsSorting) => number): ISession[] {
	const key = getSortKey ?? defaultSortKey;
	return [...sessions].sort((a, b) => key(b, sorting) - key(a, sorting));
}

export function sortSessionListChats(chats: readonly IChat[], sorting: SessionsSorting): readonly IChat[] {
	if (sorting === SessionsSorting.Created) {
		return chats;
	}
	return [...chats].sort((a, b) =>
		(b.updatedAt.get()?.getTime() ?? b.createdAt.getTime()) -
		(a.updatedAt.get()?.getTime() ?? a.createdAt.getTime())
	);
}

export function sortComparisonGroupMembers(comparison: ISessionComparison, sessions: ISession[], sorting: SessionsSorting, getSortKey: (session: ISession, sorting: SessionsSorting) => number): ISession[] {
	const participants = getSessionComparisonParticipantsInDisplayOrder(comparison.participants);
	const participantOrder = (session: ISession) => participants.findIndex(participant => participant.sessionResource && isEqual(participant.sessionResource, session.resource));
	return sortSessions(sessions, sorting, getSortKey).sort((a, b) => {
		const aIndex = participantOrder(a);
		const bIndex = participantOrder(b);
		if (aIndex < 0) {
			return bIndex < 0 ? 0 : 1;
		}
		if (bIndex < 0) {
			return -1;
		}
		return aIndex - bIndex;
	});
}

export function isComparisonLaunchPending(comparison: ISessionComparison): boolean {
	return comparison.launching === true;
}

export function getComparisonGroupConfiguration(comparison: ISessionComparison, labelService: ILabelService): string {
	const lines = [localize('comparisonGroup.originalConfiguration', "Original comparison settings")];
	if (comparison.workspace) {
		lines.push(localize('comparisonGroup.repository', "Repository: {0}", labelService.getUriLabel(comparison.workspace)));
		lines.push(localize('comparisonGroup.isolation', "Isolation: Separate worktrees"));
		if (comparison.branch) {
			lines.push(localize('comparisonGroup.branch', "Base branch: {0}", comparison.branch));
		}
	} else {
		lines.push(localize('comparisonGroup.noWorkspace', "Workspace: None"));
	}
	const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
	for (const [index, attempt] of attempts.entries()) {
		lines.push(localize('comparisonGroup.attemptConfiguration', "Attempt {0}: {1}", index + 1, getSessionComparisonHarnessDisplayLabel(attempt.harness)));
	}
	const judge = comparison.judgeHarness ?? comparison.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge)?.harness;
	const synthesizer = comparison.synthesisHarness ?? comparison.participants.find(participant => participant.role === SessionComparisonParticipantRole.Synthesis)?.harness;
	lines.push(judge
		? localize('comparisonGroup.judgeConfiguration', "Judge: {0}", getSessionComparisonHarnessDisplayLabel(judge))
		: localize('comparisonGroup.noJudge', "Judge: None"));
	lines.push(synthesizer
		? localize('comparisonGroup.synthesizerConfiguration', "Synthesizer: {0}", getSessionComparisonHarnessDisplayLabel(synthesizer))
		: localize('comparisonGroup.noSynthesizer', "Synthesizer: None"));
	return lines.join('\n');
}

export function getComparisonGroupSummary(comparison: ISessionComparison, sessions: readonly ISession[], reader?: IReader): string {
	if (comparison.launching) {
		const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		const readyAttemptCount = attempts.filter(participant =>
			participant.sessionResource
			&& sessions.some(session => isEqual(session.resource, participant.sessionResource))).length;
		return readyAttemptCount === 0
			? localize('comparisonGroup.startingAttempts', "Comparison · Starting {0} attempts", attempts.length)
			: localize('comparisonGroup.startingAttemptsProgress', "Comparison · Starting attempts · {0} of {1} ready", readyAttemptCount, attempts.length);
	}
	if (comparison.verdict) {
		return localize('comparisonGroup.reviewReady', "Comparison · Review ready");
	}
	const judge = comparison.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge);
	const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
	const statuses = attempts.map(participant => {
		if (participant.launchError) {
			return SessionStatus.Error;
		}
		const session = sessions.find(session => isEqual(session.resource, participant.sessionResource));
		return participant.chatResource ? getSessionComparisonChat(participant, session, reader)?.status.read(reader) : session?.status.read(reader);
	});
	const needsInput = statuses.filter(status => status === SessionStatus.NeedsInput).length;
	const working = statuses.filter(status => status === SessionStatus.InProgress).length;
	const finished = statuses.filter(status => status === SessionStatus.Completed || status === SessionStatus.Error).length;
	if (needsInput > 0) {
		return needsInput === 1
			? localize('comparisonGroup.oneAttemptNeedsInput', "Comparison · 1 attempt needs attention")
			: localize('comparisonGroup.attemptsNeedInput', "Comparison · {0} attempts need attention", needsInput);
	}
	if (working > 0) {
		return working === 1
			? localize('comparisonGroup.oneAttemptWorking', "Comparison · 1 attempt working")
			: localize('comparisonGroup.attemptsWorking', "Comparison · {0} attempts working", working);
	}
	if (judge?.launchError) {
		return localize('comparisonGroup.reviewFailed', "Comparison · Review failed");
	}
	if (judge?.sessionResource) {
		const session = sessions.find(session => isEqual(session.resource, judge.sessionResource));
		const judgeStatus = judge.chatResource ? getSessionComparisonChat(judge, session, reader)?.status.read(reader) : session?.status.read(reader);
		if (judgeStatus === SessionStatus.NeedsInput) {
			return localize('comparisonGroup.judgeNeedsInput', "Comparison · Judge needs attention");
		}
		if (judgeStatus === SessionStatus.Untitled || judgeStatus === SessionStatus.InProgress) {
			return localize('comparisonGroup.reviewing', "Comparison · Reviewing attempts");
		}
		if (judgeStatus === SessionStatus.Error) {
			return localize('comparisonGroup.reviewFailed', "Comparison · Review failed");
		}
		if (judgeStatus === SessionStatus.Completed) {
			return localize('comparisonGroup.reviewIncomplete', "Comparison · Review incomplete");
		}
	}
	if (finished === attempts.length) {
		return localize('comparisonGroup.attemptsFinished', "Comparison · {0} attempts finished", attempts.length);
	}
	return localize('comparisonGroup.attempts', "Comparison · {0} attempts", attempts.length);
}

export interface ISessionLimitResult {
	readonly sessions: readonly ISession[];
	readonly showMore: ISessionShowMore | undefined;
}

export function limitSessionsForList(
	sessions: readonly ISession[],
	limit: number,
	options: {
		readonly enabled: boolean;
		readonly expanded: boolean;
		readonly sectionId: string;
		/** Identity of the section's show more/show less state; defaults to {@link sectionId}. */
		readonly stateId?: string;
		readonly sectionLabel: string;
		/** Sessions listed even when the cap hides them, after the sessions the cap keeps. */
		readonly revealSessionIds?: readonly string[];
	},
): ISessionLimitResult {
	if (!options.enabled || sessions.length <= limit) {
		return { sessions, showMore: undefined };
	}

	const stateId = options.stateId ?? options.sectionId;
	if (options.expanded) {
		return {
			sessions,
			showMore: {
				showMore: true,
				kind: 'sessions',
				mode: 'less',
				sectionId: options.sectionId,
				stateId,
				sectionLabel: options.sectionLabel,
				remainingCount: 0,
			},
		};
	}

	const visibleSessions = sessions.slice(0, limit);
	if (options.revealSessionIds?.length) {
		const revealSessionIds = new Set(options.revealSessionIds);
		visibleSessions.push(...sessions.slice(limit).filter(session => revealSessionIds.has(session.sessionId)));
	}
	const remainingCount = sessions.length - visibleSessions.length;

	return {
		sessions: visibleSessions,
		showMore: remainingCount > 0 ? {
			showMore: true,
			kind: 'sessions',
			mode: 'more',
			sectionId: options.sectionId,
			stateId,
			sectionLabel: options.sectionLabel,
			remainingCount,
		} : undefined,
	};
}

function defaultSortKey(session: ISession, sorting: SessionsSorting): number {
	if (sorting === SessionsSorting.Updated) {
		return session.updatedAt.get().getTime();
	}
	return session.createdAt.getTime();
}

export interface IReorderSortInput {
	/** Dragged session ids in display (descending-key) order. */
	readonly draggedIds: readonly string[];
	/** Natural sort key per dragged session (same order as {@link draggedIds}). */
	readonly naturalKeys: readonly number[];
	/** Effective key of the neighbour above the drop point (higher), if any. */
	readonly aboveKey: number | undefined;
	/** Effective key of the neighbour below the drop point (lower), if any. */
	readonly belowKey: number | undefined;
	/** Current time, used when dropping above the first session. */
	readonly now: number;
	/** Spacing used when stepping past an open boundary. */
	readonly fallbackStep: number;
}

/**
 * Compute the manual sort-override changes for a reorder drop. Assigns the
 * dragged block strictly-descending synthetic keys spread between the
 * surrounding neighbours, except when the sessions' natural keys already sort
 * them into the dropped slot — in which case any existing override is dropped.
 */
export function computeReorderSortChanges(input: IReorderSortInput): { set: Map<string, number>; clear: string[] } {
	const { draggedIds, naturalKeys, aboveKey, belowKey, now, fallbackStep } = input;
	const count = draggedIds.length;

	// "Drop the fake value": when every dragged session's natural key already
	// lands strictly inside the surrounding gap (and in descending display
	// order), clear overrides instead of storing synthetic keys.
	const upperFit = aboveKey ?? Number.POSITIVE_INFINITY;
	const lowerFit = belowKey ?? Number.NEGATIVE_INFINITY;
	let naturalFits = true;
	for (let i = 0; i < count; i++) {
		if (!(naturalKeys[i] < upperFit && naturalKeys[i] > lowerFit)) {
			naturalFits = false;
			break;
		}
		if (i > 0 && !(naturalKeys[i] < naturalKeys[i - 1])) {
			naturalFits = false;
			break;
		}
	}

	const set = new Map<string, number>();
	const clear: string[] = [];
	if (naturalFits) {
		for (const id of draggedIds) {
			clear.push(id);
		}
	} else {
		// Spread `count` strictly-descending synthetic keys across the gap. An
		// open top boundary uses the current time so the block sorts to the very
		// top; an open bottom boundary steps below the last key.
		const upper = aboveKey ?? now;
		const lower = belowKey ?? (upper - (count + 1) * fallbackStep);
		const step = (upper - lower) / (count + 1);
		for (let i = 0; i < count; i++) {
			set.set(draggedIds[i], upper - (i + 1) * step);
		}
	}
	return { set, clear };
}

/** Fixed section id for workspace-less "quick chat" sessions. */
export const QUICK_CHATS_SECTION_ID = 'quickchats';

/**
 * Whether a session is a workspace-less "quick chat", per the session's own
 * {@link ISession.isQuickChat} flag (absent means `false`).
 */
export function isQuickChatSession(session: ISession): boolean {
	return session.isQuickChat?.get() ?? false;
}

/**
 * Whether the grouping lists quick chats in the dedicated "Chats" section. Only
 * workspace and repository grouping do; other groupings list quick chats with
 * the other sessions. A list without a Chats section (`quickChatsSection`
 * false), such as a scoped list, has it under no grouping.
 */
export function groupingHasQuickChatsSection(grouping: SessionsGrouping, quickChatsInTimeGrouping = false, quickChatsSection = true): boolean {
	return quickChatsSection && (grouping === SessionsGrouping.Workspace || grouping === SessionsGrouping.Repository
		|| (quickChatsInTimeGrouping && grouping === SessionsGrouping.Date));
}

/** Whether a session is associated with an automation run. */
export function isAutomationSession(session: ISession): boolean {
	return session.isAutomation?.get() ?? false;
}

/** Places sessions in the sections of the given grouping. Callers pass only the sessions the list includes. */
export function groupSessionsForList(
	sessions: ISession[],
	grouping: SessionsGrouping,
	sorting: SessionsSorting,
	isSessionPinned: (session: ISession) => boolean,
	getSortKey?: (session: ISession, sorting: SessionsSorting) => number,
	archivedSectionLabel: string = getChatSessionArchivedSectionLabel(ChatSessionArchiveActionWording.MarkAsDone),
	groupExternalSessions = false,
	normalizedEnvironments: readonly ISessionEnvironment[] = getSessionEnvironments([]),
	getInboxSection: (session: ISession) => SessionInboxSection = getSessionInboxSection,
	getInboxPriority: (session: ISession) => InboxNotificationPriority = getSessionInboxPriority,
	quickChatsInTimeGrouping = false,
	quickChatsSection = true,
	workspaces?: ISessionListWorkspaces,
	inboxPriorityOrder = InboxPriorityOrder.HeadStart,
	listedWorkspaces: readonly IListedSessionWorkspace[] = [],
	nowMs?: number,
	labelWorkspaces?: Pick<ISessionListWorkspaces, 'getWorkspace'>,
	matchesInboxPriority: (session: ISession) => boolean = () => false,
	isInferredNeedsYou: (session: ISession) => boolean = () => false,
	getPrimaryLabel: (session: ISession) => ISessionLabel | undefined = () => undefined,
	getLabelWorkspace: (session: ISession) => ISessionLabelWorkspace | undefined = () => undefined,
): ISessionSection[] {
	const sorted = sortSessions(sessions, sorting, getSortKey);

	// Archived and explicit pins take precedence over the automatic buckets.
	const pinned: ISession[] = [];
	const archived: ISession[] = [];
	const external: ISession[] = [];
	const quickChats: ISession[] = [];
	const regular: ISession[] = [];
	const hasQuickChatsSection = groupingHasQuickChatsSection(grouping, quickChatsInTimeGrouping, quickChatsSection);
	for (const session of sorted) {
		if (session.isArchived.get()) {
			archived.push(session);
		} else if (isSessionPinned(session)) {
			pinned.push(session);
		} else if (grouping !== SessionsGrouping.Inbox && groupExternalSessions && session.isExternal?.get()) {
			external.push(session);
		} else if (hasQuickChatsSection && isQuickChatSession(session)) {
			quickChats.push(session);
		} else {
			regular.push(session);
		}
	}

	const sections: ISessionSection[] = [];
	if (pinned.length > 0) {
		sections.push({ id: 'pinned', label: localize('pinned', "Pinned"), sessions: pinned });
	}

	// Quick chats render as a single "Chats" entry directly below Pinned (above
	// the workspace/repository groups).
	if (quickChats.length > 0) {
		sections.push({ id: QUICK_CHATS_SECTION_ID, label: localize('chatsSection', "Chats"), sessions: quickChats });
	}

	const groupRegular = (): ISessionSection[] => {
		if (grouping === SessionsGrouping.Workspace && workspaces) {
			return groupByWorkspaces(regular, workspaces);
		} else if (grouping === SessionsGrouping.Inbox) {
			return groupByInboxSection(regular, sorting, getInboxSection, getInboxPriority, inboxPriorityOrder, matchesInboxPriority, isInferredNeedsYou);
		} else if (grouping === SessionsGrouping.Workspace) {
			return groupByWorkspace(regular, listedWorkspaces, labelWorkspaces);
		} else if (grouping === SessionsGrouping.Repository) {
			return groupByRepository(regular);
		} else if (grouping === SessionsGrouping.Environment) {
			return groupByEnvironment(regular, normalizedEnvironments);
		} else if (grouping === SessionsGrouping.Label) {
			return groupByLabel(regular, getPrimaryLabel, getLabelWorkspace);
		}
		return groupByDate(regular, sorting, getSortKey, nowMs);
	};
	sections.push(...groupRegular());

	if (external.length > 0) {
		sections.push({ id: EXTERNAL_SESSIONS_SECTION_ID, label: localize('externalSessionsSection', "External"), sessions: external });
	}

	if (archived.length > 0) {
		// Done cannot be reordered and lists the most recently updated first whatever the sorting, ignoring manual sort keys from
		// before archiving. Providers that count archiving as an update thereby list the most recently archived first.
		sections.push({ id: 'archived', label: archivedSectionLabel, sessions: sortSessions(archived, SessionsSorting.Updated) });
	}

	return sections;
}

/** How much later than its update time a session of each attention priority sorts with {@link InboxPriorityOrder.HeadStart}. */
const INBOX_PRIORITY_HEAD_START_MS: Record<InboxNotificationPriority, number> = {
	[InboxNotificationPriority.Now]: 24 * 60 * 60 * 1000,
	[InboxNotificationPriority.Next]: 2 * 60 * 60 * 1000,
	[InboxNotificationPriority.Later]: 0,
};
/** Less than a notification's, so a session a decision model inferred needs the user stays below a real notification of a similar age. */
const INBOX_INFERRED_NEEDS_YOU_HEAD_START_MS = 60 * 60 * 1000;

/** The inputs that order an Inbox row: whether it waits for input, its attention priority and its created or updated time, per the sorting. */
export interface IInboxRowOrder {
	/** Matches one of the user's `inbox.md` priorities, which outranks every other attention. */
	readonly matchesPriority: boolean;
	readonly needsInput: boolean;
	readonly priority: InboxNotificationPriority;
	/** A decision model inferred that a session that would otherwise wait for later needs the user: a tier of its own, below notifications. */
	readonly inferredNeedsYou: boolean;
	readonly time: number;
}

/**
 * Orders Inbox rows, newest first. Rows waiting for input always sort first. Sorted by update time with
 * {@link InboxPriorityOrder.HeadStart}, any other higher priority counts as extra recency; otherwise it always sorts first.
 * Shared by session rows and comparison groups so they cannot disagree.
 */
export function compareInboxRows(a: IInboxRowOrder, b: IInboxRowOrder, sorting: SessionsSorting, priorityOrder: InboxPriorityOrder): number {
	const matched = Number(b.matchesPriority) - Number(a.matchesPriority);
	if (matched) {
		return matched;
	}
	if (sorting === SessionsSorting.Updated && priorityOrder === InboxPriorityOrder.HeadStart) {
		return Number(b.needsInput) - Number(a.needsInput)
			|| (b.time + inboxHeadStart(b)) - (a.time + inboxHeadStart(a));
	}
	return a.priority - b.priority || Number(isInferredLater(b)) - Number(isInferredLater(a)) || b.time - a.time;
}

function isInferredLater(row: IInboxRowOrder): boolean {
	return row.inferredNeedsYou && row.priority === InboxNotificationPriority.Later;
}

function inboxHeadStart(row: IInboxRowOrder): number {
	return isInferredLater(row) ? INBOX_INFERRED_NEEDS_YOU_HEAD_START_MS : INBOX_PRIORITY_HEAD_START_MS[row.priority];
}

/** Buckets sessions into the Inbox sections the list renders, classifying each session once. */
function groupByInboxSection(sessions: ISession[], sorting: SessionsSorting, getInboxSection: (session: ISession) => SessionInboxSection, getInboxPriority: (session: ISession) => InboxNotificationPriority, priorityOrder: InboxPriorityOrder, matchesInboxPriority: (session: ISession) => boolean, isInferredNeedsYou: (session: ISession) => boolean): ISessionSection[] {
	const buckets = new Map<SessionInboxSection, ISession[]>(sessionInboxSections.map(id => [id, []]));
	const rows = new Map<ISession, IInboxRowOrder>();
	for (const session of sessions) {
		const bucket = buckets.get(getInboxSection(session));
		if (bucket) {
			bucket.push(session);
			rows.set(session, { matchesPriority: matchesInboxPriority(session), needsInput: session.status.get() === SessionStatus.NeedsInput, priority: getInboxPriority(session), inferredNeedsYou: isInferredNeedsYou(session), time: defaultSortKey(session, sorting) });
		}
	}
	return sessionInboxSections.map(id => ({
		id,
		label: getSessionInboxSectionLabel(id),
		sessions: buckets.get(id)!.sort((a, b) => compareInboxRows(rows.get(a)!, rows.get(b)!, sorting, priorityOrder)),
	}));
}

/** Where a session renders in Inbox mode, plus the inputs that decide its order there. */
export interface IInboxPlacement {
	readonly section: SessionInboxSection;
	readonly priority: InboxNotificationPriority;
	readonly matchesPriority: boolean;
	readonly inferredNeedsYou: boolean;
	readonly updatedAt: number;
}

export function inboxPlacementsEqual(a: ReadonlyMap<string, IInboxPlacement>, b: ReadonlyMap<string, IInboxPlacement>): boolean {
	if (a.size !== b.size) {
		return false;
	}
	for (const [id, placement] of a) {
		const other = b.get(id);
		if (!other || other.section !== placement.section || other.priority !== placement.priority || other.matchesPriority !== placement.matchesPriority || other.inferredNeedsYou !== placement.inferredNeedsYou || other.updatedAt !== placement.updatedAt) {
			return false;
		}
	}
	return true;
}

export function getSessionInboxSectionLabel(section: typeof sessionInboxSections[number]): string {
	switch (section) {
		case SessionInboxSection.ReadyForYou: return localize('inboxSection', "Inbox");
		case SessionInboxSection.Working: return localize('inboxWorking', "Working");
		case SessionInboxSection.OnHold: return localize('inboxOnHold', "On hold");
		case SessionInboxSection.Acknowledged: return localize('inboxAcknowledged', "Acknowledged");
	}
}

/**
 * The workspace group label a session belongs to (matches {@link groupByWorkspace}): with `workspaces`, the name that the
 * `.code-workspace` file it was created in has now, also after a rename; else the name it recorded of that file, else its
 * workspace's label, which a provider can keep as its default folder's.
 */
export function sessionWorkspaceLabel(session: ISession, workspaces?: Pick<ISessionListWorkspaces, 'getWorkspace'>): string {
	return sessionWorkspaceGroupLabel(session.workspace.get(), workspaces);
}

/**
 * The label a workspace lists under by label, as its sessions do (see {@link sessionWorkspaceLabel}): a workspace file's
 * name, and a standalone folder's own name, which its sessions list under as their folder's.
 */
export function getListedSessionWorkspaceLabel(workspace: IRecentSessionWorkspace, extUri: IExtUri): string {
	return workspace.folders.some(folder => extUri.isEqual(folder, workspace.uri)) ? basename(workspace.uri) : workspace.name;
}

/**
 * The workspace group label of a session's workspace (see {@link sessionWorkspaceLabel}).
 */
export function sessionWorkspaceGroupLabel(workspace: ISessionWorkspace | undefined, workspaces?: Pick<ISessionListWorkspaces, 'getWorkspace'>): string {
	return getSessionWorkspaceFileName(workspace, workspaces) || workspace?.label || localize('unknown', "Unknown");
}

/** A workspace that lists under its label even without sessions, as the user's own workspaces do. */
export interface IListedSessionWorkspace {
	readonly label: string;
	/** The workspace's `.code-workspace` file, or the folder a standalone workspace is. */
	readonly uri: URI;
}

/**
 * @param listed The workspaces that list even without sessions, as the user's own workspaces do.
 * @param workspaces The workspaces whose sessions list under the name they have now (see {@link sessionWorkspaceLabel}).
 */
export function groupByWorkspace(sessions: ISession[], listed: readonly IListedSessionWorkspace[] = [], workspaces?: Pick<ISessionListWorkspaces, 'getWorkspace'>): ISessionSection[] {
	const groups = new Map<string, ISession[]>(listed.map(workspace => [workspace.label, []]));
	for (const session of sessions) {
		const label = sessionWorkspaceLabel(session, workspaces);
		let group = groups.get(label);
		if (!group) {
			group = [];
			groups.set(label, group);
		}
		group.push(session);
	}

	const unknownWorkspaceLabel = localize('unknown', "Unknown");
	const order = [...groups.keys()]
		.filter(k => k !== unknownWorkspaceLabel)
		.sort((a, b) => a.localeCompare(b));

	const listedUris = new Map<string, URI[]>();
	for (const workspace of listed) {
		listedUris.set(workspace.label, [...listedUris.get(workspace.label) ?? [], workspace.uri]);
	}
	const listedWorkspacesOf = (label: string, sessions: readonly ISession[]) => {
		const listedWorkspaces = sessions.length === 0 ? listedUris.get(label) : undefined;
		return listedWorkspaces ? { listedWorkspaces } : {};
	};
	const result: ISessionSection[] = order.map(label => {
		const sessions = groups.get(label)!;
		return {
			id: `workspace:${label}`,
			collapseStateId: workspaceCollapseStateId(sessions),
			label,
			sessions,
			...getSessionsWorkspaceRoot(sessions),
			...listedWorkspacesOf(label, sessions),
		};
	});

	// "Unknown Workspace" always at the bottom
	const unknownWorkspace = groups.get(unknownWorkspaceLabel);
	if (unknownWorkspace) {
		result.push({ id: `workspace:${unknownWorkspaceLabel}`, label: unknownWorkspaceLabel, sessions: unknownWorkspace, ...listedWorkspacesOf(unknownWorkspaceLabel, unknownWorkspace) });
	}

	return result;
}

/** The workspaces that the separate Workspaces header lists sessions under, as the workspaces service knows them. */
export interface ISessionListWorkspaces {
	/** The workspace of a `.code-workspace` file or of a folder, also under a file it had before a rename. */
	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined;
	/** The key that identifies a workspace's file or folder, as the URI identity service compares them. */
	getKey(uri: URI): string;
	/** The workspaces listed even without sessions. */
	readonly listed: readonly IRecentSessionWorkspace[];
}

/** The workspaces that Group by Workspace lists sessions under by label, while it does not separate groups and workspaces. */
export interface ISessionLabelWorkspaces extends Pick<ISessionListWorkspaces, 'getWorkspace' | 'getKey'> {
	/**
	 * The one workspace that every session listing under the section's label is in, whether the list shows it or not, and
	 * that every workspace listing under it is; `undefined` when they are in several workspaces or in a folder only.
	 */
	getSectionWorkspace(sectionId: string): IRecentSessionWorkspace | undefined;
}

/**
 * The workspace of a section that lists by label: the one its label's sessions and workspaces are, as long as the workspaces
 * of the comparisons it holds are that one too, also those whose sessions are not available.
 */
export function getLabelSectionWorkspace(sectionId: string, comparisonWorkspaceUris: readonly URI[], workspaces: ISessionLabelWorkspaces): ISessionSectionWorkspace | undefined {
	const workspace = workspaces.getSectionWorkspace(sectionId);
	if (!workspace || comparisonWorkspaceUris.some(uri => {
		const comparisonWorkspace = workspaces.getWorkspace(uri);
		return !comparisonWorkspace || workspaces.getKey(comparisonWorkspace.uri) !== workspaces.getKey(workspace.uri);
	})) {
		return undefined;
	}
	return { uri: workspace.uri, icon: workspace.icon, color: workspace.color, known: true };
}

/**
 * The workspace rows of the separate Workspaces header: a session lists under its workspace file, else
 * under its default folder, by name; sessions without a folder list under Unknown, last. The name, icon and color come
 * from the workspaces service, never from the session; a folder that the service does not know shows its name.
 */
export function groupByWorkspaces(sessions: readonly ISession[], workspaces: ISessionListWorkspaces): ISessionSection[] {
	const rows = new Map<string, ISessionSection & { readonly sessions: ISession[] }>();
	const add = (uri: URI, folder?: boolean): ISession[] => {
		const row = createWorkspaceRow(uri, workspaces, folder);
		const existing = rows.get(row.id);
		if (existing) {
			return existing.sessions;
		}
		rows.set(row.id, row);
		return row.sessions;
	};
	for (const workspace of workspaces.listed) {
		add(workspace.uri);
	}
	const unknown: ISession[] = [];
	for (const session of sessions) {
		const uri = getSessionWorkspaceUri(session);
		if (uri) {
			add(uri, isSessionWorkspaceFolder(session)).push(session);
		} else {
			unknown.push(session);
		}
	}
	const result: ISessionSection[] = [...rows.values()];
	if (unknown.length > 0) {
		const label = localize('unknown', "Unknown");
		result.push({ id: `workspace:${label}`, label, sessions: unknown });
	}
	return result.sort(compareWorkspaceRows);
}

/**
 * A workspace row of {@link groupByWorkspaces}, without sessions: the workspace of a `.code-workspace` file or folder, as
 * the workspaces service knows it, else the folder by its name.
 * @param folder Whether `uri` is a session's default folder rather than a `.code-workspace` file.
 */
export function createWorkspaceRow(uri: URI, workspaces: ISessionListWorkspaces, folder?: boolean): ISessionSection & { readonly sessions: ISession[] } {
	const workspace = workspaces.getWorkspace(uri);
	const id = getWorkspaceRowId(uri, workspaces);
	return {
		id,
		collapseStateId: id,
		label: workspace?.name ?? basename(uri),
		sessions: [],
		workspace: { uri: workspace?.uri ?? uri, icon: workspace?.icon, color: workspace?.color, known: !!workspace, ...(folder ? { folder: true } : {}) },
	};
}

/** The order of the workspace rows of {@link groupByWorkspaces}: by name, Unknown last. */
export function compareWorkspaceRows(a: ISessionSection, b: ISessionSection): number {
	return Number(!a.workspace) - Number(!b.workspace) || a.label.localeCompare(b.label);
}

/** The workspace file a session was created in, else its default folder. */
export function getSessionWorkspaceUri(session: ISession): URI | undefined {
	const workspace = session.workspace.get();
	return workspace?.workspaceConfig?.uri ?? workspace?.folders[0]?.root;
}

/** Whether the {@link getSessionWorkspaceUri workspace} of a session is its default folder, as it was not created in a workspace file. */
export function isSessionWorkspaceFolder(session: ISession): boolean {
	const workspace = session.workspace.get();
	return !workspace?.workspaceConfig && !!workspace?.folders[0]?.root;
}

/** The id of the workspace row of {@link groupByWorkspaces} for a workspace file or folder, also under a former file. */
function getWorkspaceRowId(uri: URI, workspaces: ISessionListWorkspaces): string {
	return `workspace:${workspaces.getKey(workspaces.getWorkspace(uri)?.uri ?? uri)}`;
}

/** The id of the workspace row of {@link groupByWorkspaces} that a session lists under. */
function getSessionWorkspaceRowId(session: ISession, workspaces: ISessionListWorkspaces): string {
	const uri = getSessionWorkspaceUri(session);
	return uri ? getWorkspaceRowId(uri, workspaces) : `workspace:${localize('unknown', "Unknown")}`;
}

/** Whether a persisted collapse state id belongs to a grouping-specific section. */
export function isGroupingSpecificCollapseStateId(id: string): boolean {
	return id.startsWith('workspace:') || id.startsWith(ENVIRONMENT_SECTION_PREFIX) || id === 'recent' || id === 'older';
}

function workspaceCollapseStateId(sessions: readonly ISession[]): string | undefined {
	// Sessions created in a workspace file list under the name they recorded, and keep their state under their section's id: their
	// workspace's resource can be their default folder's, and one file can have sections of several names
	if (sessions.some(session => session.workspace.get()?.workspaceConfig)) {
		return undefined;
	}
	const resource = sessions[0]?.workspace.get()?.uri.toString();
	return resource && sessions.every(session => session.workspace.get()?.uri.toString() === resource)
		? `workspace:${resource}`
		: undefined;
}

/** The GitHub repository of a session's primary folder, as {@link getSessionFolderGitHubRepository} describes. */
export function getSessionRepository(session: ISession): ISessionRepository | undefined {
	const repository = getSessionFolderGitHubRepository(session.workspace.get()?.folders[0]);
	return repository && { owner: repository.owner, name: repository.repo };
}

export function getRepositorySectionId(repository: ISessionRepository): string {
	// GitHub matches owner and repository names case-insensitively.
	return `${REPOSITORY_SECTION_PREFIX}${repository.owner.toLowerCase()}/${repository.name.toLowerCase()}`;
}

/**
 * The grouping section a session renders in when nothing with higher precedence places it.
 * @param labelWorkspaces While Group by Workspace lists by label, the workspaces whose sessions list under their name now.
 */
export function getSessionGroupingSectionId(session: ISession, grouping: SessionsGrouping, workspaces?: ISessionListWorkspaces, labelWorkspaces?: Pick<ISessionListWorkspaces, 'getWorkspace'>, getPrimaryLabel?: (session: ISession) => ISessionLabel | undefined, getLabelWorkspace?: (session: ISession) => ISessionLabelWorkspace | undefined): string {
	if (grouping === SessionsGrouping.Workspace && workspaces) {
		return getSessionWorkspaceRowId(session, workspaces);
	}
	if (grouping === SessionsGrouping.Environment) {
		return `${ENVIRONMENT_SECTION_PREFIX}${session.environment}`;
	}
	if (grouping === SessionsGrouping.Label) {
		const label = getPrimaryLabel?.(session);
		const workspace = getLabelWorkspace?.(session);
		return workspace ? getLabelWorkspaceSectionId(label, workspace.key) : getLabelSectionId(label);
	}
	const repository = grouping === SessionsGrouping.Repository ? getSessionRepository(session) : undefined;
	return repository ? getRepositorySectionId(repository) : `workspace:${sessionWorkspaceLabel(session, grouping === SessionsGrouping.Workspace ? labelWorkspaces : undefined)}`;
}

export function groupByEnvironment(sessions: ISession[], normalizedEnvironments: readonly ISessionEnvironment[] = getSessionEnvironments([])): ISessionSection[] {
	const byId = new Map(normalizedEnvironments.map(environment => [environment.id, environment]));
	const sections = new Map<string, ISessionSection & { readonly environment: ISessionEnvironment }>();
	for (const session of sessions) {
		let section = sections.get(session.environment);
		if (!section) {
			const environment = byId.get(session.environment) ?? { id: session.environment, label: session.environment };
			section = { id: `${ENVIRONMENT_SECTION_PREFIX}${environment.id}`, label: environment.label, environment, sessions: [] };
			sections.set(environment.id, section);
		}
		section.sessions.push(session);
	}
	return [...sections.values()].sort((a, b) => compareSessionEnvironments(a.environment, b.environment));
}

/**
 * Groups sessions by their primary label: a section per label, by name, then the sessions without a label in
 * {@link NO_LABEL_SECTION_ID}. In each, a session lists under the node of its workspace, and one without a workspace, such as
 * a chat, directly in the section, after the nodes, which come by name. Sessions keep their order within a section and node.
 */
export function groupByLabel(sessions: ISession[], getPrimaryLabel: (session: ISession) => ISessionLabel | undefined, getLabelWorkspace: (session: ISession) => ISessionLabelWorkspace | undefined = () => undefined): ISessionSection[] {
	type LabelSectionEntry = { readonly label: ISessionLabel | undefined; readonly sessions: ISession[]; readonly workspaces: Map<string, ISessionSection & { readonly sessions: ISession[] }> };
	const sections = new Map<string, LabelSectionEntry>();
	for (const session of sessions) {
		const label = getPrimaryLabel(session);
		const sectionId = getLabelSectionId(label);
		let section = sections.get(sectionId);
		if (!section) {
			section = { label, sessions: [], workspaces: new Map() };
			sections.set(sectionId, section);
		}
		const workspace = getLabelWorkspace(session);
		if (!workspace) {
			section.sessions.push(session);
			continue;
		}
		let node = section.workspaces.get(workspace.key);
		if (!node) {
			const id = getLabelWorkspaceSectionId(label, workspace.key);
			node = { id, label: workspace.name, sessions: [], workspace: { uri: workspace.uri, icon: workspace.icon, color: workspace.color, known: workspace.known } };
			section.workspaces.set(workspace.key, node);
		}
		node.sessions.push(session);
	}
	const toSection = ({ label, sessions, workspaces }: LabelSectionEntry): ISessionSection => {
		const subsections = [...workspaces.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
		return {
			id: getLabelSectionId(label),
			label: label?.name ?? localize('noLabelSection', "No Label"),
			...(label ? { sessionLabel: label } : {}),
			sessions,
			...(subsections.length > 0 ? { subsections, summarySessions: [...subsections.flatMap(subsection => subsection.sessions), ...sessions] } : {}),
		};
	};
	const result = [...sections.values()].filter(section => section.label).map(toSection).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
	const unlabeled = sections.get(NO_LABEL_SECTION_ID);
	if (unlabeled) {
		result.push(toSection(unlabeled));
	}
	return result;
}

/**
 * Groups sessions by GitHub repository, whichever environment they run in. Sessions without
 * a repository keep their workspace section. Sections sort by label, with "Unknown" last.
 */
export function groupByRepository(sessions: ISession[]): ISessionSection[] {
	const repositorySections = new Map<string, ISessionSection>();
	const withoutRepository: ISession[] = [];
	for (const session of sessions) {
		const repository = getSessionRepository(session);
		if (!repository) {
			withoutRepository.push(session);
			continue;
		}
		const id = getRepositorySectionId(repository);
		let section = repositorySections.get(id);
		if (!section) {
			section = { id, label: repository.name, repository, sessions: [] };
			repositorySections.set(id, section);
		}
		section.sessions.push(session);
	}
	const unknownWorkspaceId = `workspace:${localize('unknown', "Unknown")}`;
	const workspaceSections = groupByWorkspace(withoutRepository);
	const sections = [
		...[...repositorySections.values()].map(section => {
			const rootFolder = getSessionsRootFolder(section.sessions);
			return rootFolder ? { ...section, rootFolder } : section;
		}),
		...workspaceSections.filter(section => section.id !== unknownWorkspaceId),
	];
	labelRepositorySections(sections);
	sections.sort((a, b) => a.label.localeCompare(b.label));
	sections.push(...workspaceSections.filter(section => section.id === unknownWorkspaceId));
	return sections;
}

/** Labels repository sections by repository name, adding the owner when several repository sections share a name. */
export function labelRepositorySections(sections: ISessionSection[]): void {
	const nameCounts = new Map<string, number>();
	for (const { repository } of sections) {
		if (repository) {
			const name = repository.name.toLowerCase();
			nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
		}
	}
	for (let index = 0; index < sections.length; index++) {
		const repository = sections[index].repository;
		if (repository) {
			const label = nameCounts.get(repository.name.toLowerCase())! > 1 ? `${repository.owner}/${repository.name}` : repository.name;
			sections[index] = { ...sections[index], label };
		}
	}
}

/** A session that a new session can start like: in the same environment and workspace. */
export interface INewSessionSource {
	readonly environment: ISessionEnvironment;
	readonly session: ISession;
}

/** Whether a session has a reusable workspace or an available provider-supplied creation workspace. */
export function canStartNewSessionLike(session: ISession, sessionsManagementService: ISessionsManagementService): boolean {
	const folderUri = session.workspace.get()?.folders[0]?.root;
	return !getGitHubRepositoryOfUrl(folderUri) || inheritableSessionTarget(sessionsManagementService, session, folderUri).folderUri !== undefined;
}

/**
 * The most recently created session of each available environment among `sessions`, in
 * Environment filter order. New sessions in a repository section start in their workspaces.
 */
export function getNewSessionSources(sessions: readonly ISession[], sessionsProvidersService: ISessionsProvidersService, sessionsManagementService: ISessionsManagementService): INewSessionSource[] {
	const sources = new Map<string, INewSessionSource>();
	for (const session of sessions) {
		if (!canStartNewSessionLike(session, sessionsManagementService)) {
			continue;
		}
		const environment = sessionsProvidersService.getProvider(session.providerId, session.sessionId)?.environment;
		if (!environment || environment.isConnected?.get() === false) {
			continue;
		}
		const source = sources.get(environment.id);
		if (!source || session.createdAt.getTime() > source.session.createdAt.getTime()) {
			sources.set(environment.id, { environment, session });
		}
	}
	return [...sources.values()].sort((a, b) => compareSessionEnvironments(a.environment, b.environment));
}

/** Maximum number of sessions shown in the "Recent" date section. */
const RECENT_SESSIONS_LIMIT = 10;
const RECENT_SESSIONS_LIMIT_WITH_UPDATES = 15;
export const RECENTLY_UPDATED_SESSION_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export function groupByDate(sessions: ISession[], sorting: SessionsSorting, getSortKey?: (session: ISession, sorting: SessionsSorting) => number, nowMs?: number): ISessionSection[] {
	const key = getSortKey ?? defaultSortKey;
	const [recent, older] = partitionByDate(sessions, sorting, session => key(session, sorting), session => session.updatedAt.get().getTime(), nowMs);
	const sections: ISessionSection[] = [];
	if (recent.length > 0) {
		sections.push({ id: 'recent', label: localize('recent', "Recent"), sessions: recent });
	}
	if (older.length > 0) {
		sections.push({ id: 'older', label: localize('older', "Older"), sessions: older });
	}
	return sections;
}

export function partitionByDate<T>(entries: readonly T[], sorting: SessionsSorting, getSortKey: (entry: T) => number, getUpdatedTime: (entry: T) => number, nowMs: number = Date.now()): [T[], T[]] {
	const now = new Date(nowMs);
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfWeek = startOfToday - 7 * 86_400_000;
	const recentlyUpdatedThreshold = now.getTime() - RECENTLY_UPDATED_SESSION_THRESHOLD_MS;

	const recent: T[] = [];
	const older: T[] = [];

	for (const session of entries) {
		const time = getSortKey(session);
		const wasRecentlyUpdated = sorting === SessionsSorting.Created && getUpdatedTime(session) >= recentlyUpdatedThreshold;
		const isWithinRecentLimit = recent.length < RECENT_SESSIONS_LIMIT && time >= startOfWeek;
		const isWithinUpdatedRecentLimit = recent.length < RECENT_SESSIONS_LIMIT_WITH_UPDATES && wasRecentlyUpdated;

		if (isWithinRecentLimit || isWithinUpdatedRecentLimit) {
			recent.push(session);
		} else {
			older.push(session);
		}
	}

	return [recent, older];
}

/**
 * Puts the date sections of a top-level order back in their fixed relative
 * order, within the positions they hold. A reorder in another grouping mode
 * carries them along with the headers they follow, which can swap them.
 */
export function keepDateSectionOrder(order: readonly string[]): string[] {
	const dateSectionIds = DATE_SECTION_IDS.filter(id => order.includes(id));
	let next = 0;
	return order.map(id => DATE_SECTION_IDS.includes(id) ? dateSectionIds[next++] : id);
}

//#endregion
