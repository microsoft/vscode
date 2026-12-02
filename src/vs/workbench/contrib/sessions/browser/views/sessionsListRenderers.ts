/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getPendingSessionAriaLabel, isPendingSessionItem, PendingSessionRenderer } from './pendingSessions.js';
import '../media/sessionsList.css';
import '../media/disclosure.css';
import { ISessionSearchHint } from './sessionsListSearch.js';
import { CANVASES_SECTION_ID, SessionSectionToolbarMenuId, SessionGroupToolbarMenuId, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, IsSessionPinnedContext, SessionItemStatusContext, SessionChatItemCanArchiveContext, SessionChatItemCanDeleteContext, SessionChatItemIsArchivedContext, SessionChatItemIsUntitledContext, SessionChatItemIsStandaloneContext, SessionItemInExternalSectionContext, SessionItemIsCloudContext, SessionItemCanImportContext, SessionSectionTypeContext, SessionSectionHasGitHubRepositoryContext, SessionSectionHasNonCloudRepositoryContext, SessionSectionHasSessionsContext, SessionGroupHasVisibleSessionsContext, SessionGroupIsEmptyContext, SessionGroupIsComparisonContext, SessionsGrouping, ISessionSection, ISessionGroupItem, ISessionShowMore, ISessionPlaceholder, ISessionChatItem, SessionGroupConnectorPosition, SessionListItem, isSessionChatItem, isSessionGroupItem, isSessionSection, isSessionShowMore, isSessionPlaceholder, isSessionItem } from './sessionsListCommon.js';
import { NEW_SESSION_SECTION_ID, AUTOMATIONS_SECTION_ID, CUSTOMIZATIONS_SECTION_ID, EXTERNAL_SESSIONS_SECTION_ID, getChatTitle, getSessionListChats, isShortcutSection, REPOSITORY_SECTION_PREFIX, ENVIRONMENT_SECTION_PREFIX, isSessionGroupingSection, getSessionSectionType, getSessionRowApproval, QUICK_CHATS_SECTION_ID, isQuickChatSession, ISessionNestedStatusConfig, NestedStatusCategory, getNestedStatusSummary, getNestedStatusLabel, getNestedStatusCategoryName, getChatStatusCategory, getSessionOwnStatusCategory, getSessionsAggregateStatus, couldShowSessionHeaderStatus as couldShowNestedHeaderStatus } from './sessionsListHelpers.js';
import { getSessionListItemId } from './sessionsListModel.js';
import * as DOM from '../../../../../base/browser/dom.js';
import { $ } from '../../../../../base/browser/dom.js';
import { renderAsPlaintext } from '../../../../../base/browser/markdownRenderer.js';
import { Gesture } from '../../../../../base/browser/touch.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IntervalTimer } from '../../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { HighlightedLabel } from '../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { createMatches, FuzzyScore, IMatch } from '../../../../../base/common/filters.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { escapeControlAndFormatCharacters } from '../../../../../base/common/strings.js';
import { constObservable, IObservable, IReader, ISettableObservable, autorun, derived, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { Color } from '../../../../../base/common/color.js';
import { getSessionWorkspaceCssColor, getSessionWorkspaceIcon, isCustomSessionWorkspaceColor } from '../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { getAppearanceIconKind } from '../../../../common/appearanceCustomization/appearanceValue.js';
import { ThemeIcon, themeColorFromId } from '../../../../../base/common/themables.js';
import { fromNow } from '../../../../../base/common/date.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import Severity from '../../../../../base/common/severity.js';
import { OS } from '../../../../../base/common/platform.js';
import { getComparisonKey, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MenuId, IMenuService, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { createActionViewItem, getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ContextKeyValue, IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SessionSupportsDeleteContext, SessionSupportsMultipleChatsContext, IsQuickChatSessionContext, SessionIsArchivedContext, SessionIsReadContext } from '../../common/contextkeys.js';
import { ARCHIVE_SESSION_COMMAND_ID } from '../../common/sessionCommands.js';
import { ExternalSessionApplicationBadgeMode } from '../../common/sessionConfig.js';
import { UNKNOWN_SESSION_APPLICATION_ID } from '../../../../services/sessions/common/sessionApplication.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultKeybindingLabelStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { chartsOrange } from '../../../../../platform/theme/common/colors/chartsColors.js';
import { asCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { listActiveSelectionBackground, listFocusBackground, listHoverBackground, listInactiveFocusBackground, listInactiveSelectionBackground } from '../../../../../platform/theme/common/colors/listColors.js';
import { isHighContrast } from '../../../../../platform/theme/common/theme.js';
import { IThemeService, Themable } from '../../../../../platform/theme/common/themeService.js';
import { agentsBackground } from '../../common/theme.js';
import { IConfigurationService, isConfigured } from '../../../../../platform/configuration/common/configuration.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { BRANCH_CHANGES_CHANGESET_ID, getChatCapabilities, getGitHubRepositoryOfRemoteFile, getSessionPresentationWorkspace, getSessionStatusMessage, getSessionWorkspaceKind, GITHUB_REMOTE_FILE_SCHEME, IChat, ISession, ISessionWorkspace, SessionStatus, SessionWorkspaceKind, hasMixedChatHarnesses } from '../../../../services/sessions/common/session.js';
import { ISessionChangesStats, readChatChangesStats } from '../../../../services/sessions/common/sessionChangesStatsCache.js';
import { AgentSessionApprovalModel, agentSessionApprovalId, IAgentSessionApprovalInfo } from '../../../chat/browser/agentSessions/agentSessionApprovalModel.js';
import { getTerminalExecutionTargetDescription, getTerminalExecutionTargetMessage } from '../../../chat/common/chat.js';
import { IVoicePlaybackService } from '../../../chat/common/voicePlaybackService.js';
import { IChatSessionAttentionService } from '../../../chat/common/sessionObserver/chatSessionObserver.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { Action, ActionRunner, IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { createSessionActionViewItemProvider, getSessionArchiveActionViewItemOptions, SessionArchiveActionViewItem } from '../sessionActionViewItem.js';
import { HoverStyle, IDelayedHoverOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { createInstantHoverDelegate, getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionGroup, ISessionGroupAppearance } from '../sessionGroupsService.js';
import { IInputOptions, InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IOnboardingFocusTarget, markOnboardingTarget } from '../../../onboarding/browser/spotlight/onboardingTarget.js';
// =============================================================================
// TEMPORARY (tracked by https://github.com/microsoft/vscode/issues/320480)
// -----------------------------------------------------------------------------
// `IAgentSessionsService` is a Copilot-provider internal and must normally only
// be consumed by the Copilot chat sessions provider — the rest of the Agents
// window stays provider-agnostic (see SESSIONS.md). This single, deliberate
// exception lets the sessions list trigger lazy resolution of expensive session
// properties (e.g. changes) for rows that scroll into view, until Don
// re-implements it the right way (driven from inside the Copilot provider, or
// via a provider-agnostic visibility signal on the shared services).
// DO NOT add further usages of this import in the sessions workbench, and DO NOT
// copy this suppression elsewhere.
// =============================================================================
// eslint-disable-next-line no-restricted-imports
import { IAgentSessionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { appendNestedStatusHoverSection, createSessionSummaryHover, getSessionDiffStats, getSessionSummaryHoverData, NestedStatusHoverSection } from '../sessionHoverContent.js';
import { ScheduledRequestsIndicatorRenderer } from './sessionScheduledRequestsCard.js';
import { IChatScheduledRequest } from '../../../chat/common/model/chatViewModel.js';
import { SessionStatusIcon } from '../sessionStatusIcon.js';
import { IAutomationService } from '../../../chat/common/automations/automationService.js';
import { ICustomViewService } from '../customView.js';
import { AUTOMATIONS_CUSTOM_VIEW_ID } from '../automationsConstants.js';
import { ChatCustomizationsHover } from '../../../chat/browser/aiCustomization/chatCustomizationsHover.js';
import { NEW_SESSION_ACTION_ID } from '../../common/chatConstants.js';
import { Menus } from '../menus.js';
import { getSessionConversationStatusAriaLabel } from '../sessionConversationGroups.js';
import { getChatCompletedStateIcon, getSessionCompletedStateIcon, ISessionAgentMergeConfiguration, ISessionAgentMergeService } from '../sessionAgentMerge.js';
import { getSessionPullRequests } from '../../common/github/sessionGitHubReferences.js';
import { KeybindingLabel } from '../../../../../base/browser/ui/keybindingLabel/keybindingLabel.js';
import { IPinnedCanvas, PinnedCanvasState } from '../pinnedCanvases.js';
import { SessionInboxSection, sessionInboxSections } from '../../common/sessionInbox.js';
import { ISessionGridPane } from '../../../../services/sessions/browser/sessionGridPane.js';
import { IShownChat } from '../../../../services/sessions/common/sessionPane.js';
import { ViewNotification, ViewNotificationActionKind } from '../../../../browser/parts/views/viewNotification.js';
import { getSessionTagColor, ISessionTagsEntry, SESSION_PRIORITY_COLORS } from '../sessionTagsService.js';
import { getSessionNeedsYouLabel, SessionNeedsYouReason } from '../../common/sessionNeedsYou.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';

export const SESSION_SHORTCUT_SECTION_TEMPLATE_ID = 'session-shortcut-section';
export const SESSION_SHORTCUT_ROW_HEIGHT = 28;
const SESSION_HEADER_DROP_TARGET_CLASS = 'session-header-drop-target';
/** Shared empty set used when no session hierarchy is selected or focused. */
export const EMPTY_GUIDE_SESSION_IDS: ReadonlySet<string> = new Set();
const SESSION_GROUP_DEPTH_PROPERTY = '--session-group-depth';

/** Steps a row in by one nesting step per level that its custom group is nested in (see `sessionsList.css`). */
function setSessionGroupDepth(container: HTMLElement, depth: number): void {
	if (depth > 0) {
		container.style.setProperty(SESSION_GROUP_DEPTH_PROPERTY, String(depth));
	} else {
		container.style.removeProperty(SESSION_GROUP_DEPTH_PROPERTY);
	}
}

export type SessionContextKeyProvider = (session: ISession, reader: IReader | undefined) => Iterable<[string, ContextKeyValue]>;

export function formatSessionListTime(date: Date): string {
	const seconds = Math.round((Date.now() - date.getTime()) / 1000);
	return seconds < 60 ? localize('secondsDuration', "now") : fromNow(date, true);
}

/** Whether the chat is the open chat of the active session. */
export function isOpenChat(session: ISession, chat: IChat, mainWindowShown: IObservable<IShownChat | undefined> | undefined, reader: IReader | undefined): boolean {
	const shown = mainWindowShown?.read(reader);
	return shown?.session.sessionId === session.sessionId && isEqual(shown.chat.resource, chat.resource);
}

/** The open chat's live Branch Changes, else the session aggregate. Keep in sync with the session hover's main chat counts. */
function getSessionListChatDiffStats(session: ISession, chat: IChat, mainWindowShown: IObservable<IShownChat | undefined> | undefined, reader: IReader): { files: number; insertions: number; deletions: number } | undefined {
	if (isOpenChat(session, chat, mainWindowShown, reader)) {
		const chatStats = readChatChangesStats(chat, reader, BRANCH_CHANGES_CHANGESET_ID);
		if (chatStats !== undefined) {
			return chatStats.insertions > 0 || chatStats.deletions > 0 ? chatStats : undefined;
		}
	}
	return getSessionDiffStats(session, reader);
}

/** A chat row's own change counts, read from its catalog summary so the row does not load chat details. */
function getChatListDiffStats(chat: IChat, reader: IReader): ISessionChangesStats | undefined {
	const summary = chat.changesSummary?.read(reader);
	return summary && (summary.additions > 0 || summary.deletions > 0)
		? { files: summary.files, insertions: summary.additions, deletions: summary.deletions }
		: undefined;
}

/** Uses the session aggregate when collapsed and the main chat's status when expanded. */
export function getSessionRowStatus(session: ISession, reader: IReader | undefined, deriveFromMainChat: boolean, collapsed = true): SessionStatus {
	const sessionStatus = session.status.read(reader);
	if (!deriveFromMainChat || collapsed) {
		return sessionStatus;
	}
	return session.mainChat.read(reader).status.read(reader);
}

function getSessionRowIsRead(session: ISession, reader: IReader | undefined, deriveFromMainChat: boolean): boolean {
	return deriveFromMainChat
		? session.mainChat.read(reader).isRead.read(reader)
		: session.isRead.read(reader);
}

function getConfiguredSessionRowStatus(session: ISession, reader: IReader | undefined, config: ISessionRowConfig, collapsed: boolean): SessionStatus {
	return config.nestedStatus?.enabled.read(reader)
		? session.mainChat.read(reader).status.read(reader)
		: getSessionRowStatus(session, reader, config.deriveStatusFromMainChat, collapsed);
}

function isTitleOnlySession(session: ISession, reader: IReader | undefined, config: ISessionRowConfig): boolean {
	if (config.getComparisonAttemptLabel?.(session) !== undefined) {
		// With nested status, outside Compact View, attempts show their status in a details row like other sessions.
		return config.compact() || !config.nestedStatus?.enabled.read(reader);
	}
	return config.useCompactQuickChatRows && (session.isQuickChat?.read(reader) ?? false);
}

function isTitleOnlyComparisonAttempt(session: ISession, reader: IReader | undefined, config: ISessionRowConfig): boolean {
	return config.getComparisonAttemptLabel?.(session) !== undefined && isTitleOnlySession(session, reader, config);
}

function getSessionRowRankedStatus(session: ISession, reader: IReader, config: ISessionRowConfig) {
	const nested = config.nestedStatus;
	if (!nested?.enabled.read(reader) || session.isArchived.read(reader) || session.mainChat.read(reader).status.read(reader) === SessionStatus.Untitled) {
		return undefined;
	}
	const ownCategory = getSessionOwnStatusCategory(session, reader, nested.mainChatFailingCI.read(reader));
	const includeNested = nested.isCollapsed(session, reader)
		&& (!isTitleOnlySession(session, reader, config) || (config.compact() && config.getComparisonAttemptLabel?.(session) === undefined));
	const summary = includeNested
		? getNestedStatusSummary(nested.eligibleChats(session, reader), reader, nested.isAcknowledged, nested.failingCIChatResources.read(reader))
		: undefined;
	const top = summary?.ranked[0];
	if (top && top.category !== NestedStatusCategory.Idle && top.category <= ownCategory) {
		return { category: top.category, count: (summary?.counts.get(top.category) ?? 0) + (ownCategory === top.category ? 1 : 0), includesNested: true };
	}
	return {
		category: ownCategory,
		count: 1,
		includesNested: false,
	};
}

function getSessionRowUpdatedAt(session: ISession, mainChat: IChat, reader: IReader, grouping: SessionsGrouping | undefined, showMetadataWhileActive = false): Date | undefined {
	if (showMetadataWhileActive) {
		return session.updatedAt.read(reader);
	}
	if (mainChat.status.read(reader) === SessionStatus.InProgress) {
		return undefined;
	}
	// Inbox orders whole sessions, including activity outside the main chat.
	return (grouping === SessionsGrouping.Inbox ? session.updatedAt : mainChat.updatedAt).read(reader);
}

/** The icon of a section's header. */
export function getSessionSectionIcon(sectionId: string): ThemeIcon | undefined {
	switch (sectionId) {
		case NEW_SESSION_SECTION_ID:
			return Codicon.plus;
		case QUICK_CHATS_SECTION_ID:
			return Codicon.commentDiscussion;
		case 'pinned':
			return Codicon.pinned;
		case CANVASES_SECTION_ID:
			return Codicon.preview;
		case 'drafts':
			return Codicon.edit;
		case 'scheduled':
			return Codicon.clock;
		case EXTERNAL_SESSIONS_SECTION_ID:
			return Codicon.chatImport;
		case AUTOMATIONS_SECTION_ID:
			return Codicon.calendar;
		case SessionInboxSection.ReadyForYou:
			return Codicon.inbox;
		case SessionInboxSection.Working:
			return Codicon.sessionInProgress;
		case SessionInboxSection.OnHold:
			return Codicon.history;
		case SessionInboxSection.Acknowledged:
		case SessionInboxSection.Done:
			return Codicon.mailRead;
		case CUSTOMIZATIONS_SECTION_ID:
			return Codicon.extensions;
		case 'archived':
			return Codicon.archive;
		case 'recent':
			return Codicon.history;
		case 'older':
			return Codicon.calendar;
		default:
			if (sectionId.startsWith(ENVIRONMENT_SECTION_PREFIX)) {
				return sectionId === `${ENVIRONMENT_SECTION_PREFIX}local` ? Codicon.deviceDesktop
					: sectionId === `${ENVIRONMENT_SECTION_PREFIX}cloud` ? Codicon.cloud
						: Codicon.remote;
			}
			return sectionId.startsWith('workspace:')
				? Codicon.folder
				: sectionId.startsWith(REPOSITORY_SECTION_PREFIX)
					? Codicon.repo
					: undefined;
	}
}

/** Describes a pinned canvas row: its title, owning chat, and status. */
function getPinnedCanvasDescription(entry: IPinnedCanvas, reader: IReader | undefined): string {
	const title = entry.title.read(reader);
	const status = getPinnedCanvasStatusLabel(entry.state.read(reader));
	const chatTitle = entry.chatTitle.read(reader);
	return chatTitle
		? localize('pinnedCanvasDescription', "{0}, canvas from {1}, {2}", title, chatTitle, status)
		: localize('pinnedCanvasDescriptionWithoutChat', "{0}, canvas, {1}", title, status);
}

function getPinnedCanvasStatusLabel(state: PinnedCanvasState): string {
	switch (state) {
		case PinnedCanvasState.Live: return localize('pinnedCanvasLive', "Live");
		case PinnedCanvasState.Pending: return localize('pinnedCanvasPending', "Not connected");
		case PinnedCanvasState.Unavailable: return localize('pinnedCanvasUnavailable', "Unavailable");
	}
}

function getSearchHintIcon(hint: ISessionSearchHint): ThemeIcon {
	switch (hint.kind) {
		case 'folder':
			return Codicon.folderCompact;
		case 'repository':
			return Codicon.repoCompact;
		case 'branch':
			return Codicon.gitBranchCompact;
		case 'pullRequest':
			return Codicon.gitPullRequest;
		case 'host':
			return Codicon.remoteCompact;
		case 'message':
			return Codicon.comment;
	}
}

function getSearchHintAriaLabel(hint: ISessionSearchHint): string {
	switch (hint.kind) {
		case 'folder':
			return localize('sessionSearchHintFolderAria', "folder {0}", hint.text);
		case 'repository':
			return localize('sessionSearchHintRepositoryAria', "repository {0}", hint.text);
		case 'branch':
			return localize('sessionSearchHintBranchAria', "branch {0}", hint.text);
		case 'pullRequest':
			return localize('sessionSearchHintPullRequestAria', "pull request {0}", hint.text);
		case 'host':
			return localize('sessionSearchHintHostAria', "host {0}", hint.text);
		case 'message':
			return localize('sessionSearchHintMessageAria', "message {0}", hint.text);
	}
}

/** Renders the icon of the field a search hint names, and the field's text with the searched words highlighted. */
function renderSearchHint(container: HTMLElement, hint: ISessionSearchHint, store: DisposableStore): void {
	appendSessionMetaIcon(container, getSearchHintIcon(hint));
	store.add(new HighlightedLabel(DOM.append(container, $('span.session-search-hint-label')))).set(hint.text, [...hint.matches]);
}

/** Appends a 12px metadata glyph, which leads the label of its own metadata unit. */
function appendSessionMetaIcon(container: HTMLElement, icon: ThemeIcon): void {
	DOM.append(DOM.append(container, $('span.session-details-icon')), $(`span${ThemeIcon.asCSSSelector(icon)}`));
}

/**
 * Appends one metadata unit to a nested-status details row. A unit keeps its glyph beside its own label, and a dot
 * separates it from the previous unit, so other metadata never lands between a status glyph and its label.
 */
function appendSessionMetaItem<T extends HTMLElement>(row: HTMLElement, item: T): T {
	if (row.lastElementChild?.classList.contains('session-meta-item')) {
		DOM.append(row, $('span.session-meta-separator', { 'aria-hidden': 'true' }, '\u00B7'));
	}
	item.classList.add('session-meta-item');
	return DOM.append(row, item);
}

export const INSET_ROW_GAP = 2;

/**
 * Default number of terminal-command lines shown in a session row's approval
 * prompt. The blocked-sessions dropdown overrides this to show more lines.
 */
export const DEFAULT_APPROVAL_ROW_MAX_LINES = 3;

/**
 * Shared per-list row configuration consumed by {@link SessionItemRenderer},
 * {@link SessionChatItemRenderer}, {@link SessionsTreeDelegate}, and
 * {@link SessionsAccessibilityProvider}. Keeping layout, approval, status, and
 * badge settings in one object guarantees virtual row heights, rendered DOM,
 * and ARIA labels cannot drift out of sync.
 */
export interface ISessionRowConfig {
	readonly grouping: () => SessionsGrouping;
	readonly isPinned: (session: ISession) => boolean;
	readonly highPrioritySessionIds?: IObservable<ReadonlySet<string> | undefined>;
	readonly compact: () => boolean;
	readonly useCompactQuickChatRows: boolean;
	/** Whether status presentation derives from the main chat instead of the aggregate session. */
	readonly deriveStatusFromMainChat: boolean;
	readonly approvalModel: AgentSessionApprovalModel | undefined;
	readonly approvalRowMaxLines: number;
	/**
	 * Whether the session row surfaces an approval from any of its chats (`true` for
	 * flat lists with no chat rows; `false` for trees where chats render their own rows).
	 */
	readonly aggregateChatApprovals: boolean;
	readonly ciFixModel?: ISessionCIFixModel;
	readonly nestedStatus?: ISessionNestedStatusConfig;
	/** Sessions whose collapsed child rows contribute active status to the parent row. */
	readonly collapsedSessionIds?: IObservable<ReadonlySet<string>>;
	readonly isWorkspaceScoped?: () => boolean;
	readonly isRenderedInCustomGroup?: (session: ISession) => boolean;
	/** Whether the session's row is in the External section, which also depends on whether the session is external or archived. */
	readonly isRenderedInExternalSection?: (session: ISession, reader?: IReader) => boolean;
	/** The environment badge of a session in a repository section, or `undefined` when it runs on this computer. */
	readonly getEnvironmentBadgeLabel?: (session: ISession) => string | undefined;
	readonly getComparisonAttemptLabel?: (session: ISession, chat?: IChat) => string | undefined;
	readonly externalApplicationBadgeMode?: IObservable<ExternalSessionApplicationBadgeMode>;
	readonly externalApplicationBadgeShowFrom?: IObservable<boolean>;
	readonly reportExternalApplicationBadgeModeExperimentTrigger?: () => void;
	readonly reportExternalApplicationBadgeShowFromExperimentTrigger?: () => void;
	readonly showMetadataWhileActive?: (session: ISession) => boolean;
	readonly getCompletedStatusMessage?: (session: ISession, reader: IReader | undefined) => string | undefined;
	readonly getTriageDescription?: (session: ISession, reader: IReader | undefined) => string | undefined;
	/** Why a decision model marked the session, such as why Inbox Mode lists it earlier, read in its hover and accessible label only. */
	readonly getInboxReason?: (session: ISession, reader: IReader | undefined) => string | undefined;
	/** Whether a decision model found that the finished session's last message needs the user, so its icon asks for input. */
	readonly isDecidedNeedsYou?: (session: ISession, reader: IReader | undefined) => boolean;
	/** The tags and priority of the tags prototype that the row shows. */
	readonly getTagsAndPriority?: (session: ISession, reader: IReader | undefined) => ISessionTagsEntry | undefined;
	/** Prototypes: why Auto Done considers the session done, and whether it already moved it to Done. */
	readonly getDoneMark?: (session: ISession, reader: IReader | undefined) => { readonly label: string; readonly moved: boolean } | undefined;
	/** Prototypes: lines that end the row's hover, such as who suggested its tags or when it is done. */
	readonly getHoverNotes?: (session: ISession) => readonly { readonly icon: ThemeIcon; readonly text: string }[];
	/** Why the session is in the Needs You section of the quiet list prototype. */
	readonly getNeedsYouReason?: (session: ISession, reader: IReader | undefined) => SessionNeedsYouReason | undefined;
	/** Whether the session came back from the quiet fold with new activity. */
	readonly isBack?: (session: ISession, reader: IReader | undefined) => boolean;
	/** While searching, the field a session or standalone chat matched in that neither its row nor its section headers show. */
	readonly getSearchHint?: (element: ISession | ISessionChatItem, shownTexts: readonly string[]) => ISessionSearchHint | undefined;
	readonly scheduledSessionResources?: IObservable<ReadonlySet<string>>;
	/** Scheduled messages keyed by their exact chat resource. */
	readonly scheduledRequests?: IObservable<ReadonlyMap<string, readonly IChatScheduledRequest[]>>;
}

function sessionAttentionResources(session: ISession, rowConfig: ISessionRowConfig, reader?: IReader): URI[] {
	const collapsed = rowConfig.collapsedSessionIds?.read(reader).has(session.sessionId) ?? true;
	return [session.resource, session.mainChat.read(reader).resource, ...(collapsed ? session.chats.read(reader).map(chat => chat.resource) : [])];
}

function attentionChanged(owner: object, attentionService: IChatSessionAttentionService, resources: () => readonly URI[]): IObservable<void> {
	return observableSignalFromEvent(owner, Event.filter(attentionService.onDidChangeAttention, resource => resources().some(candidate => isEqual(candidate, resource))));
}

export interface ISessionsTreeDelegateLayoutOptions {
	readonly isPhone?: () => boolean;
	readonly useInsetRowSpacing?: boolean;
	readonly sectionRowHeight?: number;
	readonly titleOnlyQuickChatRowHeight?: number;
	/** The gap above a header, which its row's height includes; see {@link SESSION_SPACED_HEADER_CLASS}. */
	readonly getHeaderGap?: (section: ISessionSection) => number;
}

/** Renders the priority of the tags prototype as a small colored label, with a sparkle when an agent suggested it. */
function renderSessionPriority(container: HTMLElement, priority: number, suggested: boolean): void {
	const element = DOM.append(container, $(`span.session-priority.session-priority-${priority}`, { 'aria-hidden': 'true' }));
	if (suggested) {
		element.classList.add('suggested');
		DOM.append(element, renderIcon(Codicon.sparkle));
	}
	DOM.append(element, $('span', undefined, `P${priority}`));
	element.style.setProperty('--session-tag-color', asCssVariable(SESSION_PRIORITY_COLORS[priority]));
}

/** Renders the first tag of the tags prototype and how many more there are, with a sparkle when an agent suggested it. */
function renderSessionTags(container: HTMLElement, tags: readonly string[], suggested: readonly string[]): void {
	const element = DOM.append(container, $('span.session-tags', { 'aria-hidden': 'true' }));
	const maxTags = 1;
	for (const tag of tags.slice(0, maxTags)) {
		const tagElement = DOM.append(element, $('span.session-tag'));
		if (suggested.includes(tag)) {
			tagElement.classList.add('suggested');
			DOM.append(tagElement, renderIcon(Codicon.sparkle));
		}
		DOM.append(tagElement, $('span', undefined, `#${tag}`));
		tagElement.style.setProperty('--session-tag-color', asCssVariable(getSessionTagColor(tag)));
	}
	if (tags.length > maxTags) {
		DOM.append(element, $('span.session-tag-more', undefined, `+${tags.length - maxTags}`));
	}
}

//#region Tree Delegate

/** The gap in pixels above a header row of {@link SESSION_SPACED_HEADER_CLASS}, which its height includes. */
export const SESSION_HEADER_GAP = 12;
/** The class of a header's list row with a gap above it, as {@link SESSION_HEADER_GAP}. */
const SESSION_SPACED_HEADER_CLASS = 'session-spaced-header';

export class SessionsTreeDelegate implements IListVirtualDelegate<SessionListItem> {
	private static readonly ITEM_HEIGHT = 54;
	private static readonly ITEM_HEIGHT_COMPACT = 28;
	private static readonly ITEM_HEIGHT_COMPARISON_ATTEMPT = 28;
	private static readonly INPUT_NEEDED_ROW_HEIGHT = 32;
	/** Quick-chat rows are single-line — see the `.session-item.quick-chat` rules in `sessionsList.css`. */
	private static readonly ITEM_HEIGHT_QUICK_CHAT = 28;
	private static readonly CHAT_ITEM_HEIGHT_PHONE = 44;
	private static readonly CHAT_FOLDER_ROW_HEIGHT = 16;
	/** Phone chat rows have no bottom padding, so approvals reserve matching rounding slack. */
	private static readonly CHAT_APPROVAL_PHONE_BOTTOM_SLACK = 6;
	/**
	 * Phone layout uses a taller row so the inline action toolbar can
	 * meet the 44px minimum touch target without overflowing. Sized to
	 * fit a 44px toolbar centered between the title and details rows.
	 * Keep in sync with the `.phone-layout .session-item` rules in
	 * `sessionsList.css`.
	 */
	private static readonly ITEM_HEIGHT_PHONE = 76;
	private static readonly SECTION_HEIGHT = 26;
	private static readonly COMPARISON_SECTION_HEIGHT = 44;
	static readonly SHOW_MORE_HEIGHT = 26;
	private static readonly PLACEHOLDER_HEIGHT = SessionsTreeDelegate.ITEM_HEIGHT_QUICK_CHAT;

	constructor(
		private readonly _rowConfig: ISessionRowConfig,
		private readonly _layoutOptions: ISessionsTreeDelegateLayoutOptions = {},
	) { }

	private isPhone(): boolean {
		return this._layoutOptions.isPhone?.() ?? false;
	}

	private withInsetRowSpacing(height: number): number {
		return height + (this._layoutOptions.useInsetRowSpacing ? INSET_ROW_GAP : 0);
	}

	getHeight(element: SessionListItem, reader?: IReader): number {
		const isPhone = this.isPhone();
		const isCompact = this._rowConfig.compact();
		const isInbox = this._rowConfig.grouping() === SessionsGrouping.Inbox;
		if (isPendingSessionItem(element)) {
			return this.withInsetRowSpacing(isPhone ? SessionsTreeDelegate.ITEM_HEIGHT_PHONE
				: isCompact ? SessionsTreeDelegate.ITEM_HEIGHT_COMPACT
					: isInbox ? 44 : SessionsTreeDelegate.ITEM_HEIGHT);
		}
		if (isSessionChatItem(element)) {
			return this.getHeightWithoutChatWorkspace(element);
		}
		if (isSessionGroupItem(element) && element.comparison) {
			return SessionsTreeDelegate.COMPARISON_SECTION_HEIGHT;
		}

		if (isSessionSection(element)) {
			if (isShortcutSection(element.id)) {
				return this.withInsetRowSpacing(this._layoutOptions.sectionRowHeight ?? SessionsTreeDelegate.SECTION_HEIGHT);
			}
			// Workspace and group headers expand and collapse on tap.
			return (this._layoutOptions.sectionRowHeight ?? SessionsTreeDelegate.SECTION_HEIGHT) + (this._layoutOptions.getHeaderGap?.(element) ?? 0);
		}
		if (isSessionGroupItem(element)) {
			return this._layoutOptions.sectionRowHeight ?? SessionsTreeDelegate.SECTION_HEIGHT;
		}
		if (isSessionShowMore(element)) {
			return this.withInsetRowSpacing(this._layoutOptions.sectionRowHeight ?? SessionsTreeDelegate.SHOW_MORE_HEIGHT);
		}
		if (isSessionPlaceholder(element)) {
			return element.notification ? 80 : SessionsTreeDelegate.PLACEHOLDER_HEIGHT;
		}

		const session = element;
		let extraHeight = 0;
		let approval: IAgentSessionApprovalInfo | undefined;
		if (this._rowConfig.approvalModel) {
			// In the main tree only the main chat's approval renders on the session
			// row (nested/side chats surface theirs on their own rows); flat lists
			// with no chat rows aggregate an approval from any of the session's chats.
			approval = getSessionRowApproval(this._rowConfig.approvalModel, session, reader, this._rowConfig.aggregateChatApprovals);
			if (approval) {
				extraHeight += SessionItemRenderer.getApprovalRowHeight(approval, this._rowConfig.approvalRowMaxLines);
			}
		}
		if (!approval && isCompact) {
			const collapsed = this._rowConfig.collapsedSessionIds?.get().has(session.sessionId) ?? true;
			if (getConfiguredSessionRowStatus(session, reader, this._rowConfig, collapsed) === SessionStatus.NeedsInput) {
				extraHeight += SessionsTreeDelegate.INPUT_NEEDED_ROW_HEIGHT;
			}
		}
		if (this._rowConfig.ciFixModel?.getCIFix(session).read(reader)) {
			extraHeight += SessionItemRenderer.CI_ROW_HEIGHT;
		}

		const isComparisonAttempt = this._rowConfig.getComparisonAttemptLabel?.(session) !== undefined;
		let height: number;
		if (isPhone) {
			if (this._layoutOptions.titleOnlyQuickChatRowHeight !== undefined && extraHeight === 0
				&& this._rowConfig.useCompactQuickChatRows && isQuickChatSession(session) && !isComparisonAttempt) {
				return this._layoutOptions.titleOnlyQuickChatRowHeight;
			}
			height = SessionsTreeDelegate.ITEM_HEIGHT_PHONE;
		} else if (isComparisonAttempt && isTitleOnlySession(session, reader, this._rowConfig)) {
			height = SessionsTreeDelegate.ITEM_HEIGHT_COMPARISON_ATTEMPT;
		} else if (this._rowConfig.useCompactQuickChatRows && isQuickChatSession(session) && !isComparisonAttempt) {
			height = SessionsTreeDelegate.ITEM_HEIGHT_QUICK_CHAT;
		} else if (isCompact) {
			height = SessionsTreeDelegate.ITEM_HEIGHT_COMPACT;
		} else {
			height = isInbox ? 44 : SessionsTreeDelegate.ITEM_HEIGHT;
		}
		return this.withInsetRowSpacing(height + extraHeight);
	}

	getHeightWithoutChatWorkspace(element: ISessionChatItem): number {
		return this.withInsetRowSpacing(this.withChatApprovalHeight(element, this.getChatBaseHeight()));
	}

	private getChatBaseHeight(): number {
		if (this.isPhone()) {
			return SessionsTreeDelegate.CHAT_ITEM_HEIGHT_PHONE + (this._rowConfig.compact() ? 0 : SessionsTreeDelegate.CHAT_FOLDER_ROW_HEIGHT);
		}
		return this._rowConfig.compact() ? SessionsTreeDelegate.ITEM_HEIGHT_COMPACT : SessionsTreeDelegate.ITEM_HEIGHT;
	}

	private withChatApprovalHeight(element: ISessionChatItem, height: number): number {
		if (!this._rowConfig.approvalModel) {
			return height;
		}
		const approval = this._rowConfig.approvalModel.getApproval(element.chat.resource).get();
		if (!approval) {
			return height;
		}
		return height
			+ SessionItemRenderer.getApprovalRowHeight(approval, this._rowConfig.approvalRowMaxLines)
			+ (this.isPhone() ? SessionsTreeDelegate.CHAT_APPROVAL_PHONE_BOTTOM_SLACK : 0);
	}

	hasDynamicHeight(element: SessionListItem): boolean {
		if (isSessionChatItem(element)) {
			return !!this._rowConfig.approvalModel;
		}
		return (!!this._rowConfig.approvalModel || !!this._rowConfig.ciFixModel || !!this._rowConfig.nestedStatus) && isSessionItem(element);
	}

	getTemplateId(element: SessionListItem): string {
		if (isPendingSessionItem(element)) {
			return PendingSessionRenderer.TEMPLATE_ID;
		}
		if (isSessionChatItem(element)) {
			return SessionChatItemRenderer.TEMPLATE_ID;
		}
		if (isSessionGroupItem(element)) {
			return SessionGroupRenderer.TEMPLATE_ID;
		}
		if (isSessionSection(element)) {
			return isShortcutSection(element.id)
				? SESSION_SHORTCUT_SECTION_TEMPLATE_ID
				: SessionSectionRenderer.TEMPLATE_ID;
		}
		if (isSessionShowMore(element)) {
			return SessionShowMoreRenderer.TEMPLATE_ID;
		}
		if (isSessionPlaceholder(element)) {
			return element.notification ? SessionNotificationRenderer.TEMPLATE_ID : SessionPlaceholderRenderer.TEMPLATE_ID;
		}
		return SessionItemRenderer.TEMPLATE_ID;
	}
}

//#endregion

//#region Chat Item Renderer

interface ISessionChatItemTemplate {
	readonly container: HTMLElement;
	readonly attentionIndicator: HTMLElement;
	scheduledIndicator?: HTMLElement;
	readonly statusIcon: SessionStatusIcon;
	readonly inlineStatusIcon: SessionStatusIcon;
	readonly inlineStatusContainer: HTMLElement;
	readonly title: HighlightedLabel;
	readonly titleContainer: HTMLElement;
	/** While searching, the search hint of a standalone chat's row without a details row. */
	readonly titleSearchHint: HTMLElement;
	readonly titleInputContainer: HTMLElement;
	readonly compactHoverDescription: HTMLElement;
	readonly folderRow: HTMLElement;
	readonly titleToolbar: MenuWorkbenchToolBar;
	readonly approvalRow: HTMLElement;
	readonly approvalLabel: HTMLElement;
	readonly approvalButtonContainer: HTMLElement;
	readonly canArchiveContext: IContextKey<boolean>;
	readonly canDeleteContext: IContextKey<boolean>;
	readonly isUntitledContext: IContextKey<boolean>;
	readonly isArchivedContext: IContextKey<boolean>;
	readonly isStandaloneContext: IContextKey<boolean>;
	readonly disposables: DisposableStore;
	readonly elementDisposables: DisposableStore;
}

interface IInlineRenameValueState {
	readonly initialValue: string;
	value: string;
	selection?: {
		readonly start: number;
		readonly end: number;
		readonly direction: 'forward' | 'backward' | 'none';
	};
	wasFocused?: boolean;
}

export function withSessionsListHoverPresentation(hover: Pick<IDelayedHoverOptions, 'content' | 'onDidShow' | 'onDidHide'>): IDelayedHoverOptions {
	return {
		...hover,
		additionalClasses: ['sessions-list-hover'],
		appearance: { showPointer: true },
		position: { hoverPosition: HoverPosition.RIGHT, forcePosition: true },
		persistence: { hideOnHover: false },
	};
}

export function getCreatorHoverData(
	session: ISession,
	sessionsManagementService: ISessionsManagementService,
	agentHostConnectionsService: IAgentHostConnectionsService,
	openerService: IOpenerService,
): { readonly title: string; readonly onOpen: () => void } | undefined {
	const creationReference = session.createdBySession?.get();
	if (!creationReference) {
		return undefined;
	}
	const creator = sessionsManagementService.getSession(creationReference.session);
	const resolved = agentHostConnectionsService.resolveSessionResource(creationReference.session);
	if (!creator || !resolved) {
		return undefined;
	}
	const target = buildOpenSessionLinkUri(resolved.backendSession, creationReference.chat?.fragment, creationReference.turnId);
	return { title: creator.title.get(), onOpen: () => openerService.open(target).catch(onUnexpectedError) };
}

export interface ISessionChatItemRendererOptions {
	readonly onDidDoubleClickRename: (item: ISessionChatItem) => void;
	readonly onDidFinishRename: () => void;
	readonly getSummaryHoverOptions: (item: ISessionChatItem) => IDelayedHoverOptions;
	readonly onDidChangeUpdatedAt: () => void;
	readonly activeGuideSessionIds?: IObservable<ReadonlySet<string>>;
	readonly getGroupDepth?: (item: ISessionChatItem) => number;
	readonly getComparisonConnectorPosition?: (session: ISession) => SessionGroupConnectorPosition | undefined;
	readonly getAgentMergeConfiguration?: (item: ISessionChatItem) => IObservable<ISessionAgentMergeConfiguration | undefined>;
	readonly scheduledIndicatorRenderer?: ScheduledRequestsIndicatorRenderer;
	readonly focusChat?: (item: ISessionChatItem) => void;
}

export class SessionChatItemRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionChatItemTemplate> {
	static readonly TEMPLATE_ID = 'session-chat-item';
	readonly templateId = SessionChatItemRenderer.TEMPLATE_ID;
	readonly rowClassName = 'session-list-inset-row';

	private readonly _onDidChangeItemHeight = new Emitter<ISessionChatItem>();
	readonly onDidChangeItemHeight: Event<ISessionChatItem> = this._onDidChangeItemHeight.event;

	private readonly _onDidApproveSession = new Emitter<IApprovedSession>();
	/** Fires when the user approves a chat's pending action via its "Allow" button. */
	readonly onDidApproveSession: Event<IApprovedSession> = this._onDidApproveSession.event;
	private readonly editingChat = observableValue<ISessionChatItem | undefined>(this, undefined);
	private activeRenameInput: { readonly item: ISessionChatItem; readonly input: InputBox } | undefined;
	private renameState: (IInlineRenameValueState & { readonly item: ISessionChatItem }) | undefined;

	constructor(
		private readonly rowConfig: ISessionRowConfig,
		private readonly options: ISessionChatItemRendererOptions,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IChatSessionAttentionService private readonly attentionService: IChatSessionAttentionService,
	) { }

	renderTemplate(container: HTMLElement): ISessionChatItemTemplate {
		const disposables = new DisposableStore();
		const elementDisposables = disposables.add(new DisposableStore());
		container.classList.add('session-chat-item');

		DOM.append(container, $('span.session-attention-indicator', { 'aria-hidden': 'true' }));
		const titleRow = DOM.append(container, $('.session-chat-title-row'));
		const iconContainer = DOM.append(titleRow, $('.session-chat-icon'));
		iconContainer.setAttribute('aria-hidden', 'true');
		const statusIcon = disposables.add(this.instantiationService.createInstance(SessionStatusIcon, iconContainer));
		const inlineStatusContainer = $('span.session-inline-status', { 'aria-hidden': 'true' });
		const inlineStatusIcon = disposables.add(this.instantiationService.createInstance(SessionStatusIcon, inlineStatusContainer));
		const titleContainer = DOM.append(titleRow, $('.session-chat-title'));
		const title = disposables.add(new HighlightedLabel(titleContainer));
		const attentionIndicator = DOM.append(titleRow, $('.session-nap-attention', { 'aria-hidden': 'true' }));
		// The row's ARIA label names the search hint.
		const titleSearchHint = DOM.append(titleRow, $('span.session-search-hint.session-search-hint-title', { 'aria-hidden': 'true' }));
		const titleInputContainer = DOM.append(titleRow, $('.session-chat-title-input.session-inline-rename-input'));
		const compactHoverDescription = DOM.append(titleRow, $('.session-compact-hover-description'));
		const folderRow = DOM.append(container, $('.session-chat-folder-row'));
		folderRow.setAttribute('aria-hidden', 'true');
		const titleToolbarContainer = DOM.append(titleRow, $('.session-title-toolbar'));
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(DOM.addDisposableListener(titleInputContainer, eventType, e => e.stopPropagation()));
			disposables.add(DOM.addDisposableListener(titleToolbarContainer, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(titleInputContainer));
		disposables.add(Gesture.ignoreTarget(titleToolbarContainer));

		const contextKeyService = disposables.add(this.contextKeyService.createScoped(container));
		const canArchiveContext = SessionChatItemCanArchiveContext.bindTo(contextKeyService);
		const canDeleteContext = SessionChatItemCanDeleteContext.bindTo(contextKeyService);
		const isUntitledContext = SessionChatItemIsUntitledContext.bindTo(contextKeyService);
		const isArchivedContext = SessionChatItemIsArchivedContext.bindTo(contextKeyService);
		const isStandaloneContext = SessionChatItemIsStandaloneContext.bindTo(contextKeyService);
		const scopedInstantiationService = disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const titleToolbar = disposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, titleToolbarContainer, Menus.SessionChatItemToolbar, {
			menuOptions: { shouldForwardArgs: true },
			telemetrySource: 'sessionsList.chatRow',
		}));

		// Approval row — mirrors the session row's approval prompt but scoped to
		// this specific chat (see the "Approval Row Content" region above).
		const approvalRow = DOM.append(container, $('.session-approval-row'));
		const approvalLabel = DOM.append(approvalRow, $('span.session-approval-label'));
		const approvalButtonContainer = DOM.append(approvalRow, $('.session-approval-button'));
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(DOM.addDisposableListener(approvalRow, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(approvalRow));

		return { container, attentionIndicator, statusIcon, inlineStatusIcon, inlineStatusContainer, title, titleContainer, titleSearchHint, titleInputContainer, compactHoverDescription, folderRow, titleToolbar, approvalRow, approvalLabel, approvalButtonContainer, canArchiveContext, canDeleteContext, isUntitledContext, isArchivedContext, isStandaloneContext, disposables, elementDisposables };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionChatItemTemplate): void {
		const element = node.element;
		if (!isSessionChatItem(element)) {
			return;
		}

		template.elementDisposables.clear();
		const attentionSignal = attentionChanged(this, this.attentionService, () => [element.chat.resource]);
		template.elementDisposables.add(autorun(reader => {
			attentionSignal.read(reader);
			const attention = this.attentionService.getAttention(element.chat.resource);
			template.attentionIndicator.className = 'session-nap-attention' + (attention ? ` visible ${ThemeIcon.asClassName(attention.icon)}` : '');
		}));
		template.elementDisposables.add(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('element'), template.attentionIndicator,
			() => this.attentionService.getAttention(element.chat.resource)?.tooltip ?? '',
		));
		this.options.scheduledIndicatorRenderer?.render(() => element.chat.resource, template, () => this.options.focusChat?.(element));
		template.titleToolbar.context = element;
		const groupDepth = this.options.getGroupDepth?.(element) ?? 0;
		setSessionGroupDepth(template.container, groupDepth);
		template.elementDisposables.add(toDisposable(() => template.container.classList.remove('renaming')));
		template.container.classList.toggle('last-chat', element.isLast);
		template.container.classList.toggle('standalone', !!element.standalone);
		const comparisonConnectorPosition = element.standalone ? undefined : this.options.getComparisonConnectorPosition?.(element.session);
		template.container.classList.toggle('session-comparison-chat', comparisonConnectorPosition !== undefined);
		if (comparisonConnectorPosition === 'middle') {
			const connector = DOM.append(template.container, $('span.session-comparison-chat-connector', { 'aria-hidden': 'true' }));
			template.elementDisposables.add(toDisposable(() => connector.remove()));
		}
		template.isStandaloneContext.set(!!element.standalone);
		let agentMergeConfiguration: IObservable<ISessionAgentMergeConfiguration | undefined> | undefined;
		const getCompletedStateIcon = (reader: IReader) => getChatCompletedStateIcon(element.session, element.chat, reader, () => agentMergeConfiguration ??= this.options.getAgentMergeConfiguration?.(element) ?? constObservable(undefined));
		const nestedStatus = this.rowConfig.nestedStatus;
		const inlineStatusVisible = derived(reader => {
			const status = element.chat.status.read(reader);
			return status === SessionStatus.InProgress || status === SessionStatus.NeedsInput || status === SessionStatus.Error
				|| !element.chat.isRead.read(reader)
				|| element.chat.isArchived.read(reader)
				|| (status === SessionStatus.Completed && !!getCompletedStateIcon(reader))
				|| (nestedStatus !== undefined
					&& nestedStatus.enabled.read(reader)
					&& getChatStatusCategory(element.chat, reader, nestedStatus.failingCIChatResources.read(reader)) === NestedStatusCategory.PullRequestAttention);
		});
		template.elementDisposables.add(autorun(reader => {
			template.title.set(this.rowConfig.getComparisonAttemptLabel?.(element.session, element.chat) ?? getChatTitle(element.chat, reader), createMatches(node.filterData));
			const status = element.chat.status.read(reader);
			const isArchived = element.chat.isArchived.read(reader);
			const isRead = element.chat.isRead.read(reader);
			const completedStateIcon = getCompletedStateIcon(reader);
			const capabilities = getChatCapabilities(element.chat, element.session, reader);
			template.canArchiveContext.set(capabilities.canArchive && !element.movingFrom);
			template.canDeleteContext.set(capabilities.canDelete && !element.movingFrom);
			template.isUntitledContext.set(status === SessionStatus.Untitled);
			template.isArchivedContext.set(isArchived);
			template.statusIcon.setStatus(
				status,
				isRead,
				isArchived,
				completedStateIcon,
				element.chat.resource,
			);
			const inline = !!this.rowConfig.nestedStatus?.enabled.read(reader);
			template.container.classList.toggle('nested-status-inline', inline);
			template.inlineStatusContainer.classList.toggle('visible', inline && inlineStatusVisible.read(reader));
			if (inline) {
				// The details row uses the 12px compact glyph; Compact's trailing edge keeps the 16px glyph.
				template.inlineStatusIcon.setCompact(!this.rowConfig.compact());
				const category = getChatStatusCategory(element.chat, reader, nestedStatus?.failingCIChatResources.read(reader));
				if (category === NestedStatusCategory.PullRequestAttention) {
					renderNestedCategoryIcon(template.inlineStatusIcon, category, element.chat.resource);
				} else {
					template.inlineStatusIcon.setStatus(status, isRead, isArchived, completedStateIcon, element.chat.resource);
				}
				// `toggle` and the check leave the row as it is when nothing changed, as this can run again when nothing it shows changed
				const compact = this.rowConfig.compact();
				template.inlineStatusContainer.classList.toggle('session-status-edge', compact);
				const titleRow = template.titleContainer.parentElement;
				if (compact && titleRow && titleRow.lastChild !== template.inlineStatusContainer) {
					titleRow.appendChild(template.inlineStatusContainer);
				}
			} else {
				template.inlineStatusContainer.remove();
			}
			template.container.classList.toggle('archived', isArchived);
			template.container.classList.toggle('unread', !isRead && !isArchived);
			template.container.classList.toggle('needs-input', status === SessionStatus.NeedsInput);
		}));
		const descriptionDisposable = template.elementDisposables.add(new MutableDisposable());
		let previousUpdatedAtTimestamp = element.chat.updatedAt.get()?.getTime();
		template.elementDisposables.add(autorun(reader => {
			const sessionWorkspace = element.session.workspace.read(reader);
			const chatWorkspace = element.chat.workspace.read(reader);
			const folderLabel = getChatWorkspaceBadgeLabel(sessionWorkspace, chatWorkspace);
			const status = element.chat.status.read(reader);
			const statusMessage = getSessionStatusMessage(status, element.chat.description.read(reader));
			const sortUpdatedAt = element.chat.updatedAt.read(reader);
			const updatedAt = status === SessionStatus.InProgress ? undefined : sortUpdatedAt;
			const updatedAtTimestamp = sortUpdatedAt?.getTime();
			if (previousUpdatedAtTimestamp !== updatedAtTimestamp) {
				previousUpdatedAtTimestamp = updatedAtTimestamp;
				this.options.onDidChangeUpdatedAt();
			}
			template.container.classList.toggle('has-folder-label', !!folderLabel);
			DOM.clearNode(template.compactHoverDescription);
			if (folderLabel) {
				const badge = DOM.append(template.compactHoverDescription, $('span.session-badge', undefined, folderLabel));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(badge, { content: folderLabel }));
			}

			const showDetailsRow = !this.rowConfig.compact();
			const nestedEnabled = !!this.rowConfig.nestedStatus?.enabled.read(reader);
			const isActive = status === SessionStatus.InProgress || status === SessionStatus.NeedsInput;
			// The nested-status layout shows the folder beside the chat's status once the chat stops running.
			const showsFolder = showDetailsRow && (nestedEnabled ? !isActive : statusMessage === undefined) && !!folderLabel && !!chatWorkspace;
			// While searching, a done chat on its own row names the field it matched in that its row doesn't show: in its
			// details row, or next to its title when it has none.
			const searchHint = element.standalone ? this.rowConfig.getSearchHint?.(element, showsFolder && folderLabel ? [folderLabel] : []) : undefined;
			DOM.clearNode(template.titleSearchHint);
			template.titleSearchHint.classList.toggle('visible', !!searchHint && !showDetailsRow);
			if (searchHint && !showDetailsRow) {
				renderSearchHint(template.titleSearchHint, searchHint, reader.store);
			}
			// Like session rows, hide change counts while the chat is running or needs input.
			const diffStats = isActive ? undefined : getChatListDiffStats(element.chat, reader);
			template.folderRow.hidden = !showDetailsRow;
			descriptionDisposable.clear();
			DOM.clearNode(template.folderRow);
			const renderStatusMessage = (statusElement: HTMLElement, message: string | IMarkdownString) => {
				const statusDescription = typeof message === 'string'
					? message
					: renderAsPlaintext(message, { omitMarkdownSyntax: true });
				if (typeof message === 'string' || !this.markdownRendererService) {
					statusElement.textContent = statusDescription;
				} else {
					descriptionDisposable.value = this.markdownRendererService.render(message, { sanitizerConfig: { replaceWithPlaintext: true } }, statusElement);
				}
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(statusElement, { content: statusDescription }));
			};
			const getFolderIcon = (workspace: ISessionWorkspace) => getSessionWorkspaceKind(workspace, false) === SessionWorkspaceKind.Worktree ? Codicon.worktreeCompact : Codicon.folderCompact;
			const renderTime = (time: HTMLElement, date: Date) => {
				time.textContent = formatSessionListTime(date);
				const targetWindow = DOM.getWindow(time);
				const interval = targetWindow.setInterval(() => time.textContent = formatSessionListTime(date), 60_000);
				reader.store.add(toDisposable(() => targetWindow.clearInterval(interval)));
			};
			const renderDiffStats = (diffEl: HTMLElement, stats: NonNullable<typeof diffStats>) => {
				DOM.append(diffEl, $('span.session-chat-diff-added')).textContent = `+${stats.insertions}`;
				DOM.append(diffEl, $('span.session-chat-diff-removed')).textContent = `-${stats.deletions}`;
			};

			if (nestedEnabled && showDetailsRow) {
				// Like session rows, the chat's own status and its time lead; the folder and remaining details follow.
				const row = template.folderRow;
				const category = getChatStatusCategory(element.chat, reader, this.rowConfig.nestedStatus?.failingCIChatResources.read(reader));
				const ownLabel = statusMessage ?? (category !== NestedStatusCategory.Idle ? getNestedStatusCategoryName(category) : undefined);
				if (inlineStatusVisible.read(reader) || ownLabel !== undefined) {
					const ownStatus = appendSessionMetaItem(row, $('span.session-own-status'));
					ownStatus.appendChild(template.inlineStatusContainer);
					if (ownLabel !== undefined) {
						renderStatusMessage(DOM.append(ownStatus, $('span.session-own-status-label')), ownLabel);
					}
				}
				if (updatedAt) {
					renderTime(appendSessionMetaItem(row, $('span.session-chat-time')), updatedAt);
				}
				if (showsFolder && folderLabel && chatWorkspace) {
					const folder = appendSessionMetaItem(row, $('span.session-chat-folder'));
					appendSessionMetaIcon(folder, getFolderIcon(chatWorkspace));
					const label = DOM.append(folder, $('span.session-chat-folder-label', undefined, folderLabel));
					reader.store.add(this.hoverService.setupDelayedHoverAtMouse(label, { content: folderLabel }));
				}
				if (diffStats) {
					renderDiffStats(appendSessionMetaItem(row, $('span.session-chat-diff')), diffStats);
				}
				if (searchHint) {
					renderSearchHint(appendSessionMetaItem(row, $('span.session-search-hint')), searchHint, reader.store);
				}
				return;
			}

			if (showDetailsRow && statusMessage !== undefined) {
				renderStatusMessage(DOM.append(template.folderRow, $('span.session-description')), statusMessage);
			} else if (showDetailsRow && folderLabel && chatWorkspace) {
				const iconContainer = DOM.append(template.folderRow, $('span.session-chat-folder-icon'));
				DOM.append(iconContainer, $(`span${ThemeIcon.asCSSSelector(getFolderIcon(chatWorkspace))}`));
				const label = DOM.append(template.folderRow, $('span.session-chat-folder-label', undefined, folderLabel));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(label, { content: folderLabel }));
			}
			let hasLeadingDetail = statusMessage !== undefined || !!folderLabel;
			if (showDetailsRow && searchHint) {
				if (hasLeadingDetail) {
					DOM.append(template.folderRow, $('span.session-chat-separator', undefined, '\u00B7'));
				}
				renderSearchHint(DOM.append(template.folderRow, $('span.session-search-hint')), searchHint, reader.store);
				hasLeadingDetail = true;
			}
			if (showDetailsRow && diffStats) {
				if (hasLeadingDetail) {
					DOM.append(template.folderRow, $('span.session-chat-separator', undefined, '\u00B7'));
				}
				renderDiffStats(DOM.append(template.folderRow, $('span.session-chat-diff')), diffStats);
			}
			if (showDetailsRow && updatedAt) {
				if (hasLeadingDetail || diffStats) {
					DOM.append(template.folderRow, $('span.session-chat-separator', undefined, '\u00B7'));
				}
				renderTime(DOM.append(template.folderRow, $('span.session-chat-time')), updatedAt);
			}
		}));
		template.elementDisposables.add(autorun(reader => {
			const showGuides = !element.standalone && (this.options.activeGuideSessionIds?.read(reader) ?? EMPTY_GUIDE_SESSION_IDS).has(element.session.sessionId);
			template.container.classList.toggle('session-hierarchy-guides-visible', showGuides);
		}));
		const chatHover = () => this.options.getSummaryHoverOptions(element);
		template.elementDisposables.add(this.rowConfig.nestedStatus
			? this.rowConfig.nestedStatus.registerRowHover(element, template.container, chatHover)
			: this.hoverService.setupDelayedHover(template.container, chatHover, { groupId: 'sessions-list' }));
		template.elementDisposables.add(DOM.addDisposableListener(template.titleContainer, DOM.EventType.DBLCLICK, (event: MouseEvent) => {
			if (
				event.button !== 0 ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				event.shiftKey ||
				!this.canRename(element)
			) {
				return;
			}

			event.preventDefault();
			event.stopPropagation();
			if (this.beginRename(element)) {
				this.options.onDidDoubleClickRename(element);
			}
		}));
		template.elementDisposables.add(autorun(reader => {
			const editing = this.editingChat.read(reader);
			const isEditing = !!editing && this.isSameChat(editing, element);
			template.container.classList.toggle('renaming', isEditing);
			if (isEditing) {
				this.renderRenameInput(element, template, reader.store);
			}
		}));

		if (this.rowConfig.approvalModel) {
			this.renderApprovalRow(element, template);
		}
	}

	beginRename(item: ISessionChatItem): boolean {
		const target = this.resolveRenameTarget(item);
		if (!target) {
			return false;
		}
		if (this.activeRenameInput && this.isSameChat(this.activeRenameInput.item, target)) {
			this.activeRenameInput.input.focus();
			this.activeRenameInput.input.select();
			return true;
		}
		if (!this.renameState || !this.isSameChat(this.renameState.item, target)) {
			const initialValue = getChatTitle(target.chat);
			this.renameState = { item: target, initialValue, value: initialValue };
		}
		this.editingChat.set(target, undefined);
		return true;
	}

	private canRename(item: ISessionChatItem): boolean {
		return !!this.resolveRenameTarget(item);
	}

	private isSameChat(first: ISessionChatItem, second: ISessionChatItem): boolean {
		return isEqual(first.session.resource, second.session.resource) && isEqual(first.chat.resource, second.chat.resource);
	}

	private resolveRenameTarget(item: ISessionChatItem): ISessionChatItem | undefined {
		const session = this.sessionsManagementService.getSessions().find(session => isEqual(session.resource, item.session.resource));
		const chat = session?.chats.get().find(chat => isEqual(chat.resource, item.chat.resource));
		if (!session
			|| !chat
			|| isEqual(chat.resource, session.mainChat.get().resource)
			|| chat.status.get() === SessionStatus.Untitled
			|| !getChatCapabilities(chat, session, undefined).canRename
		) {
			return undefined;
		}
		return { session, chat };
	}

	private renderRenameInput(item: ISessionChatItem, template: ISessionChatItemTemplate, disposables: DisposableStore): void {
		const renameState = this.renameState;
		if (!renameState || !this.isSameChat(renameState.item, item)) {
			return;
		}
		const input = renderInlineRenameInput(
			template.titleInputContainer,
			this.contextViewService,
			renameState,
			localize('renameChat.inputAriaLabel', "Rename chat. Press Enter to confirm or Escape to cancel."),
			disposables,
			(title, restoreListFocus) => {
				this.editingChat.set(undefined, undefined);
				this.renameState = undefined;
				if (restoreListFocus) {
					this.options.onDidFinishRename();
				}
				const target = this.resolveRenameTarget(item);
				if (title && target) {
					this.sessionsManagementService.renameChat(target.session, target.chat.resource, title).catch(onUnexpectedError);
				}
			},
		);
		this.activeRenameInput = { item, input };
		disposables.add(toDisposable(() => {
			if (this.activeRenameInput?.input === input) {
				this.activeRenameInput = undefined;
			}
		}));
	}

	private renderApprovalRow(element: ISessionChatItem, template: ISessionChatItemTemplate): void {
		const approvalModel = this.rowConfig.approvalModel;
		if (!approvalModel) {
			return;
		}

		const chatResource = element.chat.resource;
		bindApprovalRow(template, reader => approvalModel.getApproval(chatResource).read(reader), this.markdownRendererService, this.hoverService, true, this.rowConfig.approvalRowMaxLines,
			approvalId => this._onDidApproveSession.fire({ session: element.session, approvalId }),
			() => this._onDidChangeItemHeight.fire(element));
	}

	disposeElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionChatItemTemplate): void {
		if (isSessionChatItem(node.element) && this.renameState && this.isSameChat(this.renameState.item, node.element) && !this.resolveRenameTarget(node.element)) {
			this.editingChat.set(undefined, undefined);
			this.renameState = undefined;
		}
		template.elementDisposables.clear();
	}

	disposeTemplate(template: ISessionChatItemTemplate): void {
		template.disposables.dispose();
	}
}

//#endregion

//#region Approval Row Content

/** DOM slots shared by the session-row and chat-row approval prompts. */
interface IApprovalRowElements {
	readonly label: HTMLElement;
	readonly buttonContainer: HTMLElement;
}

/**
 * The vertical space a pending approval contributes to its row, or `0` when
 * there is none. Tracked by the approval renderers so a row's virtualized
 * height is refreshed whenever it changes — including when one approval is
 * replaced directly by another with a different line count (not just when an
 * approval appears or clears).
 */
function approvalRowHeightFor(info: IAgentSessionApprovalInfo | undefined, maxLines: number): number {
	return info ? SessionItemRenderer.getApprovalRowHeight(info, maxLines) : 0;
}

function getCompactInputNeededMessage(
	session: ISession,
	reader: IReader | undefined,
	rowConfig: ISessionRowConfig,
): ReturnType<typeof getSessionStatusMessage> {
	if (!rowConfig.compact()) {
		return undefined;
	}
	const sessionStatus = getConfiguredSessionRowStatus(session, reader, rowConfig, rowConfig.collapsedSessionIds?.read(reader).has(session.sessionId) ?? true);
	const approval = rowConfig.approvalModel
		? getSessionRowApproval(rowConfig.approvalModel, session, reader, rowConfig.aggregateChatApprovals)
		: undefined;
	return sessionStatus === SessionStatus.NeedsInput && !approval
		? getSessionStatusMessage(sessionStatus, session.description.read(reader))
		: undefined;
}

/**
 * Renders a pending approval's label (and, when requested, a hover with the
 * full content) plus an "Allow" button into the given row elements. Shared by
 * the session row (main-chat approvals) and chat rows (nested/side-chat
 * approvals) so both render identically.
 */
function renderApprovalRowContent(
	info: IAgentSessionApprovalInfo,
	elements: IApprovalRowElements,
	store: DisposableStore,
	markdownRendererService: IMarkdownRendererService,
	hoverService: IHoverService,
	showHover: boolean,
	maxLines: number,
	onApprove: (approvalId: string) => void,
): void {
	// Render up to `maxLines` lines as separate code blocks
	const lines = info.label.split('\n');
	const visibleLines = lines.slice(0, maxLines);
	if (lines.length > maxLines) {
		visibleLines[maxLines - 1] = `${visibleLines[maxLines - 1]} \u2026`;
	}
	const langId = info.languageId ?? 'json';
	const labelContent = new MarkdownString();
	for (const line of visibleLines) {
		labelContent.appendCodeblock(langId, line);
	}

	elements.label.textContent = '';
	store.add(markdownRendererService.render(labelContent, {}, elements.label));
	if (info.executionTarget?.workingDirectory) {
		appendApprovalWorkingDirectory(elements.label, info.executionTarget.workingDirectory);
	}

	if (showHover) {
		const fullContent = new MarkdownString().appendCodeblock(info.languageId ?? 'json', info.label);
		const executionTargetMessage = getTerminalExecutionTargetMessage(info);
		if (executionTargetMessage) {
			fullContent.appendMarkdown(`\n${executionTargetMessage.value}`);
		}
		store.add(hoverService.setupDelayedHover(elements.label, {
			content: fullContent,
			style: HoverStyle.Pointer,
			position: { hoverPosition: HoverPosition.BELOW },
			additionalClasses: ['session-approval-hover'],
		}));
	}

	elements.buttonContainer.textContent = '';
	const executionTargetDescription = getTerminalExecutionTargetDescription(info);
	const button = store.add(new Button(elements.buttonContainer, {
		title: localize('allowActionOnce', "Allow once"),
		// All simultaneously visible "Allow" buttons share the same visible label
		// and tooltip, so give each an explicit accessible name that names the
		// command/action it approves — otherwise screen-reader users can't tell
		// which chat's action a button belongs to. Keep the "once" scope so the
		// one-time nature of the permission is still conveyed.
		ariaLabel: executionTargetDescription
			? localize('allowActionAriaWithExecutionTarget', "Allow once: {0} ({1})", info.label, executionTargetDescription)
			: localize('allowActionAria', "Allow once: {0}", info.label),
		secondary: true,
		...defaultButtonStyles
	}));
	button.label = localize('allowAction', "Allow");
	store.add(button.onDidClick(() => {
		// Capture the approval's identity BEFORE confirming: `confirm()` may
		// synchronously clear the pending approval, so we can't read it after.
		const approvalId = agentSessionApprovalId(info);
		info.confirm();
		onApprove(approvalId);
	}));
}

/**
 * Appends the line naming where a pending command runs. A long path is cut at
 * its start, keeping the folders nearest the command, which tell same-named
 * relative commands apart.
 */
function appendApprovalWorkingDirectory(container: HTMLElement, workingDirectory: string): void {
	const line = DOM.append(container, $('.session-approval-working-directory'));
	DOM.append(line, $(`span${ThemeIcon.asCSSSelector(Codicon.folderCompact)}`));
	const path = DOM.append(line, $('span.session-approval-working-directory-path'));
	// Isolated left-to-right so the right-to-left box that moves the ellipsis to the start cannot reorder the path.
	DOM.append(path, $('span', { dir: 'ltr' }, escapeControlAndFormatCharacters(workingDirectory)));
}

/**
 * Shows the pending approval that `readApproval` reads in a row's approval slot
 * for as long as the row renders. Calls `onDidChangeHeight` on any change of the
 * height the row reserves for it: also when one approval replaces another whose
 * label spans a different number of lines, not only when an approval appears or
 * clears.
 */
function bindApprovalRow(
	template: Pick<ISessionItemTemplate, 'approvalRow' | 'approvalLabel' | 'approvalButtonContainer' | 'elementDisposables'>,
	readApproval: (reader: IReader | undefined) => IAgentSessionApprovalInfo | undefined,
	markdownRendererService: IMarkdownRendererService,
	hoverService: IHoverService,
	showHover: boolean,
	maxLines: number,
	onApprove: (approvalId: string) => void,
	onDidChangeHeight: () => void,
): void {
	let lastApprovalHeight = approvalRowHeightFor(readApproval(undefined), maxLines);
	template.approvalRow.classList.toggle('visible', lastApprovalHeight > 0);

	const buttonStore = template.elementDisposables.add(new DisposableStore());

	template.elementDisposables.add(autorun(reader => {
		buttonStore.clear();

		const info = readApproval(reader);
		template.approvalRow.classList.toggle('visible', !!info);

		if (info) {
			renderApprovalRowContent(info, {
				label: template.approvalLabel,
				buttonContainer: template.approvalButtonContainer,
			}, buttonStore, markdownRendererService, hoverService, showHover, maxLines, onApprove);
		}

		const height = approvalRowHeightFor(info, maxLines);
		if (height !== lastApprovalHeight) {
			lastApprovalHeight = height;
			onDidChangeHeight();
		}
	}));
}

//#endregion

//#region Session Item Renderer

/**
 * Resolves inline toolbar actions against either a focused-list handler or the
 * current multi-selection.
 */
export class SessionItemActionRunner extends ActionRunner {

	constructor(
		private readonly getMultiSelectedSessions: (session: ISession) => ISession[],
		private readonly handleAction?: (action: IAction, session: ISession) => boolean | Promise<boolean>,
	) {
		super();
	}

	protected override async runAction(action: IAction, context?: unknown): Promise<void> {
		if (context && !Array.isArray(context)) {
			if (this.handleAction && await this.handleAction(action, context as ISession)) {
				return;
			}
			await super.runAction(action, this.getMultiSelectedSessions(context as ISession));
			return;
		}
		await super.runAction(action, context);
	}
}

/**
 * Creates the input box of an inline rename editor from its draft state. Rows
 * are rerendered whenever the list updates, so the draft, selection, and focus
 * are kept in `state` and restored instead of resetting to the original name.
 */
function createInlineRenameInputBox(
	container: HTMLElement,
	contextViewService: IContextViewService | undefined,
	state: IInlineRenameValueState,
	options: IInputOptions,
	disposables: DisposableStore,
): InputBox {
	DOM.clearNode(container);
	const input = new InputBox(container, contextViewService, options);
	disposables.add(toDisposable(() => {
		state.selection = {
			start: input.inputElement.selectionStart ?? input.value.length,
			end: input.inputElement.selectionEnd ?? input.value.length,
			direction: input.inputElement.selectionDirection ?? 'none',
		};
		state.wasFocused = DOM.isActiveElement(input.inputElement);
		input.hideMessage();
		input.dispose();
	}));
	input.value = state.value;
	if (state.selection) {
		if (state.wasFocused) {
			input.focus();
		}
		input.inputElement.setSelectionRange(state.selection.start, state.selection.end, state.selection.direction);
	} else {
		input.focus();
		input.select();
	}
	disposables.add(DOM.addDisposableListener(input.inputElement, DOM.EventType.INPUT, () => state.value = input.value));
	return input;
}

function renderInlineRenameInput(
	container: HTMLElement,
	contextViewService: IContextViewService,
	state: IInlineRenameValueState,
	ariaLabel: string,
	disposables: DisposableStore,
	onFinish: (title: string | undefined, restoreListFocus: boolean) => void,
): InputBox {
	const input = createInlineRenameInputBox(container, contextViewService, state, {
		inputBoxStyles: defaultInputBoxStyles,
		ariaLabel,
		validationOptions: {
			validation: value => value.trim()
				? null
				: { content: localize('inlineRename.empty', "Title cannot be empty"), type: MessageType.ERROR },
		},
	}, disposables);

	let done = false;
	const finish = (commit: boolean, restoreListFocus: boolean) => {
		if (done) {
			return;
		}
		const title = input.value.trim();
		if (commit && !title) {
			if (restoreListFocus) {
				input.validate();
				input.focus();
				return;
			}
			commit = false;
		}

		done = true;
		input.hideMessage();
		onFinish(commit && title !== state.initialValue.trim() ? title : undefined, restoreListFocus);
	};

	disposables.add(DOM.addStandardDisposableListener(input.inputElement, DOM.EventType.KEY_DOWN, event => {
		if (event.equals(KeyCode.Enter)) {
			event.preventDefault();
			event.stopPropagation();
			finish(true, true);
		} else if (event.equals(KeyCode.Escape)) {
			event.preventDefault();
			event.stopPropagation();
			finish(false, true);
		}
	}));
	disposables.add(DOM.addDisposableListener(input.inputElement, DOM.EventType.BLUR, () => finish(true, false)));
	disposables.add(toDisposable(() => DOM.clearNode(container)));
	return input;
}

export interface ISessionOnboardingTarget {
	readonly session: ISession;
	readonly archiveAction: boolean;
}

const SESSION_EXTERNAL_APPLICATION_BADGE_HOVERED_CLASS = 'external-application-badge-hovered';

export interface ISessionItemTemplate {
	readonly container: HTMLElement;
	scheduledIndicator?: HTMLElement;
	readonly statusIcon: SessionStatusIcon;
	readonly inlineStatusIcon: SessionStatusIcon;
	readonly inlineStatusContainer: HTMLElement;
	readonly title: HighlightedLabel;
	readonly titleRow: HTMLElement;
	readonly hoverDelegate: IHoverDelegate;
	readonly externalApplicationBadge: HTMLElement;
	readonly externalApplicationBadgeLabel: HTMLElement;
	/** While searching, the search hint of a row without a details row. */
	readonly titleSearchHint: HTMLElement;
	readonly titleInputContainer: HTMLElement;
	readonly compactHoverDescription: HTMLElement;
	readonly titleToolbar: MenuWorkbenchToolBar | undefined;
	readonly renderedSession: ISettableObservable<ISession | undefined>;
	readonly pendingVoiceIndicator: HTMLElement;
	readonly attentionIndicator: HTMLElement;
	readonly comparisonAttemptStatus: HTMLElement;
	readonly comparisonAttemptStatusLabel: HTMLElement;
	readonly detailsRow: HTMLElement;
	readonly approvalRow: HTMLElement;
	readonly approvalLabel: HTMLElement;
	readonly approvalButtonContainer: HTMLElement;
	readonly inputNeededRow: HTMLElement;
	readonly inputNeededLabel: HTMLElement;
	readonly ciRow: HTMLElement;
	readonly ciLabel: HTMLElement;
	readonly ciButtonContainer: HTMLElement;
	readonly contextKeyService: IContextKeyService;
	readonly statusContext: IContextKey<SessionStatus>;
	readonly isReadContext: IContextKey<boolean>;
	readonly isArchivedContext: IContextKey<boolean>;
	readonly isQuickChatContext: IContextKey<boolean>;
	readonly supportsMultipleChatsContext: IContextKey<boolean>;
	readonly supportsDeleteContext: IContextKey<boolean>;
	readonly disposables: DisposableStore;
	readonly elementDisposables: DisposableStore;
}

/** Payload emitted when the user approves a session's pending action. */
export interface IApprovedSession {
	readonly session: ISession;
	/**
	 * Identity of the approval that was allowed, so consumers can tell this exact
	 * approval apart from a later, distinct one on the same session.
	 */
	readonly approvalId: string;
}

/** Summary of a session's failing CI checks, backing its "Fix CI" row. */
export interface ISessionCIFixState {
	/** Number of checks that have completed with a failing conclusion. */
	readonly failed: number;
	/** Number of checks still running or queued. */
	readonly pending: number;
}

/**
 * Supplies the per-session "Fix CI" row shown for blocked sessions whose pull
 * request has failing CI checks. Only the blocked-sessions dropdown provides one
 * (via {@link ISessionsFlatListOptions.ciFixModel}), so the row never appears in
 * any other session list.
 */
export interface ISessionCIFixModel {
	/**
	 * Observable CI-failure summary for a session, or `undefined` when it has no
	 * failing checks (or the user already requested a fix for the current commit).
	 */
	getCIFix(session: ISession): IObservable<ISessionCIFixState | undefined>;
	/** Kick off the fix-CI flow for the session in the background (no session is opened). */
	fixCI(session: ISession): void;
}

export interface ISessionItemRendererOptions {
	readonly slotPanes: IObservable<readonly ISessionGridPane[]>;
	readonly getMultiSelectedSessions: (session: ISession) => ISession[];
	readonly showHover: boolean;
	readonly onDidChangeHoverVisibility?: (visible: boolean) => void;
	readonly toolbarMenuId: MenuId | undefined;
	readonly toolbarTelemetrySource: string;
	readonly inlineRename: boolean;
	readonly contextViewService?: IContextViewService;
	readonly handleToolbarAction?: (action: IAction, session: ISession) => boolean | Promise<boolean>;
	readonly removeHighPriority?: (session: ISession) => void;
	readonly onDidDoubleClickRename?: (session: ISession) => void;
	readonly onDidFinishRename?: () => void;
	readonly onDidRequestRename?: (session: ISession) => void;
	readonly activeGuideSessionIds?: IObservable<ReadonlySet<string>>;
	/** The chat the main window shows, whose row is the open one. */
	readonly mainWindowShown?: IObservable<IShownChat | undefined>;
	readonly getAdditionalContextKeys?: SessionContextKeyProvider;
	readonly showMetadataSeparators?: boolean;
	readonly onboardingTarget?: IObservable<ISessionOnboardingTarget | undefined>;
	readonly getGroupConnectorPosition?: (session: ISession) => SessionGroupConnectorPosition | undefined;
	readonly shouldShowComparisonAttemptStatus?: (session: ISession, reader: IReader) => boolean;
	/** How many groups deep the custom group whose rows include the session's row is nested; the row steps in by that many levels. */
	readonly getGroupDepth?: (session: ISession) => number;
	readonly focusSession?: (session: ISession) => void;
	/** Invoked after a session row renders so callers can track its live DOM container. */
	readonly onDidRenderElement?: (session: ISession, container: HTMLElement, disposables: DisposableStore) => void;
}

export class SessionItemRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionItemTemplate> {
	static readonly TEMPLATE_ID = 'session-item';
	readonly templateId = SessionItemRenderer.TEMPLATE_ID;
	readonly rowClassName = 'session-list-inset-row';

	readonly scheduledIndicatorRenderer: ScheduledRequestsIndicatorRenderer;

	private static readonly _APPROVAL_ROW_LINE_HEIGHT = 18;
	private static readonly _APPROVAL_ROW_OVERHEAD = 14;

	/** Height of the single-line "Fix CI" row (label + orange button), including its top margin. */
	static readonly CI_ROW_HEIGHT = 32;

	static getApprovalRowHeight(approval: IAgentSessionApprovalInfo, maxLines: number = DEFAULT_APPROVAL_ROW_MAX_LINES): number {
		const lineCount = Math.min(approval.label.split(/\r?\n/).length, maxLines) + (approval.executionTarget?.workingDirectory ? 1 : 0);
		return lineCount * SessionItemRenderer._APPROVAL_ROW_LINE_HEIGHT + SessionItemRenderer._APPROVAL_ROW_OVERHEAD;
	}

	private readonly _onDidChangeItemHeight = new Emitter<ISession>();
	readonly onDidChangeItemHeight: Event<ISession> = this._onDidChangeItemHeight.event;

	private readonly _onDidApproveSession = new Emitter<IApprovedSession>();
	/** Fires when the user approves a session's pending action via its "Allow" button. */
	readonly onDidApproveSession: Event<IApprovedSession> = this._onDidApproveSession.event;
	private readonly editingSession = observableValue<ISession | undefined>(this, undefined);
	private activeRenameInput: { readonly session: ISession; readonly input: InputBox } | undefined;
	private renameState: (IInlineRenameValueState & { readonly session: ISession }) | undefined;

	constructor(
		private readonly rowConfig: ISessionRowConfig,
		private readonly options: ISessionItemRendererOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IHoverService private readonly hoverService: IHoverService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IAgentHostConnectionsService private readonly agentHostConnectionsService: IAgentHostConnectionsService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ILabelService private readonly labelService: ILabelService,
		// TEMPORARY — see the note on the `IAgentSessionsService` import above (#320480).
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IVoicePlaybackService private readonly _voicePlaybackService: IVoicePlaybackService,
		@ISessionAgentMergeService private readonly sessionAgentMergeService: ISessionAgentMergeService,
		@INotificationService notificationService: INotificationService,
		@IChatSessionAttentionService private readonly attentionService: IChatSessionAttentionService,
	) {
		this.scheduledIndicatorRenderer = new ScheduledRequestsIndicatorRenderer(hoverService, notificationService, rowConfig.scheduledRequests);
	}

	renderTemplate(container: HTMLElement): ISessionItemTemplate {
		const disposables = new DisposableStore();
		const elementDisposables = disposables.add(new DisposableStore());
		const renderedSession = observableValue<ISession | undefined>('renderedSession', undefined);

		container.classList.add('session-item');

		DOM.append(container, $('span.session-group-connector', { 'aria-hidden': 'true' }));
		DOM.append(container, $('span.session-attention-indicator', { 'aria-hidden': 'true' }));
		const iconContainer = DOM.append(container, $('.session-icon'));
		const statusIcon = disposables.add(this.instantiationService.createInstance(SessionStatusIcon, iconContainer));
		const inlineStatusContainer = $('span.session-inline-status', { 'aria-hidden': 'true' });
		const inlineStatusIcon = disposables.add(this.instantiationService.createInstance(SessionStatusIcon, inlineStatusContainer));
		const mainCol = DOM.append(container, $('.session-main'));
		const titleRow = DOM.append(mainCol, $('.session-title-row'));
		const titleContainer = DOM.append(titleRow, $('.session-title'));
		const title = disposables.add(new HighlightedLabel(titleContainer));
		const externalApplicationBadge = DOM.append(titleRow, $('span.session-external-application-badge.session-external-application-badge-title'));
		externalApplicationBadge.setAttribute('aria-hidden', 'true');
		const externalApplicationBadgeLabel = DOM.append(externalApplicationBadge, $('span.session-external-application-badge-label'));
		disposables.add(DOM.addDisposableListener(externalApplicationBadge, DOM.EventType.MOUSE_ENTER, () => {
			externalApplicationBadge.closest('.monaco-list-row')?.classList.add(SESSION_EXTERNAL_APPLICATION_BADGE_HOVERED_CLASS);
		}));
		disposables.add(DOM.addDisposableListener(externalApplicationBadge, DOM.EventType.MOUSE_LEAVE, () => {
			externalApplicationBadge.closest('.monaco-list-row')?.classList.remove(SESSION_EXTERNAL_APPLICATION_BADGE_HOVERED_CLASS);
		}));
		// The row's ARIA label names the search hint.
		const titleSearchHint = DOM.append(titleRow, $('span.session-search-hint.session-search-hint-title', { 'aria-hidden': 'true' }));
		const titleInputContainer = DOM.append(titleRow, $('.session-title-input.session-inline-rename-input'));
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(DOM.addDisposableListener(titleInputContainer, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(titleInputContainer));
		const compactHoverDescription = DOM.append(titleRow, $('.session-compact-hover-description'));
		const titleToolbarContainer = DOM.append(titleRow, $('.session-title-toolbar'));
		// Shown when a voice response arrived while this session was unfocused and
		// is held until it is (mirrors the main window's sessions viewer).
		const pendingVoiceIndicator = DOM.append(titleRow, $('.session-pending-voice-indicator'));
		const attentionIndicator = DOM.append(titleRow, $('.session-nap-attention', { 'aria-hidden': 'true' }));
		const comparisonAttemptStatus = DOM.append(titleRow, $('span.session-comparison-attempt-status'));
		const comparisonAttemptStatusLabel = DOM.append(comparisonAttemptStatus, $('span.session-comparison-attempt-status-label'));
		// The list opens a session on click and on Gesture `tap` (touch).
		// DOM event propagation stops only cover mouse/pointer events; the
		// list's tap handler reads from `Gesture` directly, bypassing
		// bubbling. Combine both: stop pointer/click for mouse, and
		// register the toolbar with `Gesture.ignoreTarget` so synthesized
		// tap events on touch never reach the list either.
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(DOM.addDisposableListener(titleToolbarContainer, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(titleToolbarContainer));
		const detailsRow = DOM.append(mainCol, $('.session-details-row'));

		// Approval row
		const approvalRow = DOM.append(mainCol, $('.session-approval-row'));
		const approvalLabel = DOM.append(approvalRow, $('span.session-approval-label'));
		const approvalButtonContainer = DOM.append(approvalRow, $('.session-approval-button'));

		const inputNeededRow = DOM.append(mainCol, $('.session-input-needed-row.session-approval-row'));
		inputNeededRow.setAttribute('aria-hidden', 'true');
		const inputNeededLabel = DOM.append(inputNeededRow, $('span.session-input-needed-label'));

		// Fix-CI row — shown only in the blocked-sessions list for sessions whose
		// pull request has failing CI checks. Styled like the chat input's CI banner.
		const ciRow = DOM.append(mainCol, $('.session-ci-row'));
		const ciLabel = DOM.append(ciRow, $('span.session-ci-label'));
		const ciButtonContainer = DOM.append(ciRow, $('.session-ci-button'));
		// The list opens a session on click/tap. The "Fix CI" button opens the
		// session itself as part of its flow, so swallow row clicks here to stop
		// them bubbling to the tree and triggering a second, racing open.
		for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			disposables.add(DOM.addDisposableListener(ciRow, eventType, e => e.stopPropagation()));
		}
		disposables.add(Gesture.ignoreTarget(ciRow));

		const contextKeyService = disposables.add(this.contextKeyService.createScoped(container));
		const statusContext = SessionItemStatusContext.bindTo(contextKeyService);
		const isReadContext = SessionIsReadContext.bindTo(contextKeyService);
		const isArchivedContext = SessionIsArchivedContext.bindTo(contextKeyService);
		const isQuickChatContext = IsQuickChatSessionContext.bindTo(contextKeyService);
		const supportsMultipleChatsContext = SessionSupportsMultipleChatsContext.bindTo(contextKeyService);
		const supportsDeleteContext = SessionSupportsDeleteContext.bindTo(contextKeyService);
		const scopedInstantiationService = disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const hoverDelegate = disposables.add(createInstantHoverDelegate());
		let titleToolbar: MenuWorkbenchToolBar | undefined;
		if (this.options.toolbarMenuId) {
			const actionRunner = disposables.add(new SessionItemActionRunner(this.options.getMultiSelectedSessions, this.options.handleToolbarAction));
			const actionViewItemProvider = createSessionActionViewItemProvider(scopedInstantiationService, this.configurationService);
			const grouping = this.rowConfig.grouping;
			const onboardingTarget = this.options.onboardingTarget;
			titleToolbar = disposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, titleToolbarContainer, this.options.toolbarMenuId, {
				menuOptions: { shouldForwardArgs: true },
				actionRunner,
				telemetrySource: this.options.toolbarTelemetrySource,
				hoverDelegate,
				actionViewItemProvider: (action, options) => {
					if (action.id !== ARCHIVE_SESSION_COMMAND_ID || !(action instanceof MenuItemAction)) {
						return actionViewItemProvider(action, options);
					}
					return scopedInstantiationService.createInstance(class extends SessionArchiveActionViewItem {
						protected override getTooltip(): string {
							return grouping() === SessionsGrouping.Inbox
								? this._keybindingService.appendKeybinding(action.tooltip || action.label, action.id, contextKeyService, true)
								: super.getTooltip();
						}

						override render(container: HTMLElement): void {
							super.render(container);
							if (!onboardingTarget) {
								return;
							}
							this._register(autorun(reader => {
								const session = renderedSession.read(reader);
								if (session && this.label) {
									reader.store.add(markOnboardingTarget(this.label, getSessionArchiveOnboardingTargetId(session)));
								}
							}));
						}
					}, action, getSessionArchiveActionViewItemOptions(options, this.configurationService));
				},
			}));
		}

		return { container, statusIcon, inlineStatusIcon, inlineStatusContainer, title, titleRow, hoverDelegate, externalApplicationBadge, externalApplicationBadgeLabel, titleSearchHint, titleInputContainer, compactHoverDescription, titleToolbar, renderedSession, pendingVoiceIndicator, attentionIndicator, comparisonAttemptStatus, comparisonAttemptStatusLabel, detailsRow, approvalRow, approvalLabel, approvalButtonContainer, inputNeededRow, inputNeededLabel, ciRow, ciLabel, ciButtonContainer, contextKeyService, statusContext, isReadContext, isArchivedContext, isQuickChatContext, supportsMultipleChatsContext, supportsDeleteContext, disposables, elementDisposables };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionItemTemplate): void {
		const element = node.element;
		if (!isSessionItem(element)) {
			return;
		}
		template.container.closest('.monaco-list-row')?.classList.toggle('sessions-disclosure-row', node.collapsible);
		this.renderSession(element, template, node.collapsible, node.filterData && createMatches(node.filterData));
		this.options.onDidRenderElement?.(element, template.container, template.elementDisposables);
	}

	renderTwistie(element: SessionListItem, twistieElement: HTMLElement): boolean {
		// The twistie is a sibling of the row contents, so it needs its own depth to step in with them.
		setSessionGroupDepth(twistieElement, isSessionItem(element) ? this.options.getGroupDepth?.(element) ?? 0 : 0);
		return false;
	}

	private renderSession(element: ISession, template: ISessionItemTemplate, collapsible: boolean, matches?: IMatch[]): void {
		template.elementDisposables.clear();
		const scheduledSessionResources = this.rowConfig.scheduledSessionResources;
		this.scheduledIndicatorRenderer.render(reader => element.mainChat.read(reader).resource, template, () => this.options.focusSession?.(element),
			scheduledSessionResources ? reader => scheduledSessionResources.read(reader).has(element.resource.toString()) : undefined);
		const groupDepth = this.options.getGroupDepth?.(element) ?? 0;
		setSessionGroupDepth(template.container, groupDepth);
		template.container.closest('.monaco-list-row')?.classList.remove(SESSION_EXTERNAL_APPLICATION_BADGE_HOVERED_CLASS);
		template.renderedSession.set(element, undefined);
		template.elementDisposables.add(toDisposable(() => {
			template.renderedSession.set(undefined, undefined);
			template.container.classList.remove('archive-onboarding', 'renaming');
		}));
		if (this.options.onboardingTarget) {
			template.elementDisposables.add(autorun(reader => {
				const target = this.options.onboardingTarget?.read(reader);
				const isTarget = target?.session.sessionId === element.sessionId;
				template.container.classList.toggle('archive-onboarding', isTarget && target.archiveAction);
				if (isTarget && !target.archiveAction) {
					reader.store.add(markOnboardingTarget(template.container, getSessionOnboardingTargetId(element)));
				}
			}));
		}
		const groupConnectorPosition = this.options.getGroupConnectorPosition?.(element);
		const comparisonAttemptLabel = this.rowConfig.getComparisonAttemptLabel?.(element);
		template.container.classList.toggle('session-comparison-attempt', comparisonAttemptLabel !== undefined);
		if (groupConnectorPosition) {
			template.container.dataset.sessionGroupConnector = groupConnectorPosition;
		} else {
			delete template.container.dataset.sessionGroupConnector;
		}

		if (this.options.inlineRename) {
			template.elementDisposables.add(DOM.addDisposableListener(template.titleRow, DOM.EventType.DBLCLICK, (event: MouseEvent) => {
				if (
					event.button !== 0 ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey ||
					event.shiftKey ||
					!element.capabilities.get().supportsRename
				) {
					return;
				}

				event.preventDefault();
				event.stopPropagation();
				if (this.beginRename(element)) {
					this.options.onDidDoubleClickRename?.(element);
				}
			}));
		}

		// TEMPORARY (#320480): trigger lazy resolve of expensive session
		// properties (e.g. changes) for rows that scroll into view, so providers
		// that populate them on demand deliver fresh data by the time the row
		// renders. This reaches into a Copilot-provider internal and must be
		// moved into the provider — see the note on the import above.
		this.agentSessionsService.model.observeSession(element.resource);

		// Set by the details row while it shows, and so observes, the open main chat's Branch Changes.
		let rowObservesMainChatBranchChanges = false;
		if (this.options.showHover) {
			// Rich hover on the row: the same widget session pills use in chat output.
			const rowHover = template.elementDisposables.add(trackRowHover(template.container, element, this.hoverService));
			const hoverFactory = () => {
				const hover = createSessionSummaryHover(
					element,
					// Observed Branch Changes are read from memory; reading unobserved ones would load the chat from its backend.
					getSessionSummaryHoverData(element, this.sessionsProvidersService, this.openerService, this.labelService, getCreatorHoverData(element, this.sessionsManagementService, this.agentHostConnectionsService, this.openerService), this.rowConfig.compact(), rowObservesMainChatBranchChanges),
					this.openerService,
				);
				const triage = this.rowConfig.getTriageDescription?.(element, undefined);
				if (triage && DOM.isHTMLElement(hover.content)) {
					DOM.append(hover.content, $('div', undefined, triage));
				}
				const inboxReason = this.rowConfig.getInboxReason?.(element, undefined);
				if (inboxReason && DOM.isHTMLElement(hover.content)) {
					DOM.append(hover.content, $('.session-summary-hover-section', undefined, inboxReason));
				}
				const notes = this.rowConfig.getHoverNotes?.(element) ?? [];
				if (notes.length && DOM.isHTMLElement(hover.content)) {
					const section = DOM.append(hover.content, $('div.session-summary-hover-section'));
					for (const note of notes) {
						const row = DOM.append(section, $('div.session-summary-hover-row'));
						DOM.append(row, renderIcon(note.icon));
						DOM.append(row, $('span', undefined, note.text));
					}
				}
				const presentedHover = withSessionsListHoverPresentation(hover);
				if (!this.rowConfig.nestedStatus) {
					return {
						...presentedHover,
						onDidShow: () => {
							presentedHover.onDidShow?.();
							this.options.onDidChangeHoverVisibility?.(true);
						},
						onDidHide: () => {
							presentedHover.onDidHide?.();
							this.options.onDidChangeHoverVisibility?.(false);
						},
					};
				}
				return {
					...presentedHover,
					onDidShow: () => {
						const store = rowHover.onDidShow();
						if (!store) {
							return;
						}
						presentedHover.onDidShow?.();
						store.add(toDisposable(() => presentedHover.onDidHide?.()));
						const nestedStatus = this.rowConfig.nestedStatus;
						if (nestedStatus && DOM.isHTMLElement(hover.content)) {
							const content = hover.content;
							const renderedSection = store.add(new MutableDisposable<ReturnType<typeof appendNestedStatusHoverSection>>());
							store.add(autorun(reader => {
								const focusedId = renderedSection.value?.getFocusedPreview();
								renderedSection.clear();
								if (!nestedStatus.enabled.read(reader)) {
									if (focusedId !== undefined) {
										content.closest<HTMLElement>('.monaco-hover')?.focus();
									}
									return;
								}
								const failingCIChatResources = nestedStatus.failingCIChatResources.read(reader);
								const summary = getNestedStatusSummary(nestedStatus.eligibleChats(element, reader), reader, nestedStatus.isAcknowledged, failingCIChatResources);
								const heading = summary.total === 1
									? localize('nestedStatusHoverOneChat', "1 nested session")
									: localize('nestedStatusHoverChats', "{0} nested sessions", summary.total);
								let section: NestedStatusHoverSection | undefined;
								if (this.rowConfig.compact() && summary.total > 0) {
									const entries = summary.ranked.slice(0, 5).map(({ chat, category }) => ({
										resource: chat.resource,
										label: getChatTitle(chat, reader),
										status: category === NestedStatusCategory.NeedsInput ? SessionStatus.NeedsInput : category === NestedStatusCategory.Failed ? SessionStatus.Error : category === NestedStatusCategory.Working ? SessionStatus.InProgress : SessionStatus.Completed,
										isRead: category !== NestedStatusCategory.Unread,
										isArchived: chat.isArchived.read(reader),
										completedStateIcon: category === NestedStatusCategory.PullRequestAttention ? { ...Codicon.circleFilled, color: themeColorFromId('list.warningForeground') } : getChatCompletedStateIcon(element, chat, reader, () => this.sessionAgentMergeService.getConfigurationObservable(element, chat)),
										categoryName: getNestedStatusCategoryName(category),
										run: () => nestedStatus.openChat(element, chat),
									}));
									const next = summary.ranked[5]?.chat.resource;
									section = {
										kind: 'previews', heading, entries,
										more: next ? { label: localize('nestedStatusHoverMore', "{0} more", summary.total - 5), run: () => nestedStatus.revealNested(element, next) } : undefined,
									};
								} else if (summary.counts.size) {
									section = {
										kind: 'counts', heading,
										rows: [...summary.counts].sort(([a], [b]) => a - b).map(([category, count]) => ({
											status: category === NestedStatusCategory.NeedsInput ? SessionStatus.NeedsInput : category === NestedStatusCategory.Failed ? SessionStatus.Error : category === NestedStatusCategory.Working ? SessionStatus.InProgress : SessionStatus.Completed,
											isRead: category !== NestedStatusCategory.Unread,
											label: getNestedStatusLabel(category, count),
										})),
									};
								}
								if (section) {
									renderedSection.value = appendNestedStatusHoverSection(content, section, this.instantiationService, () => { });
								}
								if (focusedId !== undefined && !renderedSection.value?.focusPreview(focusedId)) {
									content.closest<HTMLElement>('.monaco-hover')?.focus();
								}
							}));
						}
						this.options.onDidChangeHoverVisibility?.(true);
					},
					onDidHide: () => {
						rowHover.onDidHide();
						this.options.onDidChangeHoverVisibility?.(false);
					},
				};
			};
			template.elementDisposables.add(this.rowConfig.nestedStatus
				? this.rowConfig.nestedStatus.registerRowHover(element, template.container, hoverFactory)
				: this.hoverService.setupDelayedHover(template.container, hoverFactory, { groupId: 'sessions-list' }));
		}

		// Pending voice response indicator: a response arrived while this session
		// was unfocused and is held until it is.
		const pendingVoiceResource = element.resource;
		template.pendingVoiceIndicator.className = 'session-pending-voice-indicator ' + ThemeIcon.asClassName(Codicon.unmute);
		template.elementDisposables.add(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('element'),
			template.pendingVoiceIndicator,
			localize('pendingVoiceResponse', "Voice response ready"),
		));
		template.elementDisposables.add(autorun(reader => {
			this._voicePlaybackService.pendingResponseVersion.read(reader);
			template.pendingVoiceIndicator.classList.toggle('visible', this._voicePlaybackService.hasPendingResponse(pendingVoiceResource));
		}));

		const attentionSignal = attentionChanged(this, this.attentionService, () => sessionAttentionResources(element, this.rowConfig));
		template.elementDisposables.add(autorun(reader => {
			attentionSignal.read(reader);
			const attention = this.attentionService.getAttention(...sessionAttentionResources(element, this.rowConfig, reader));
			template.attentionIndicator.className = 'session-nap-attention' + (attention ? ` visible ${ThemeIcon.asClassName(attention.icon)}` : '');
		}));
		template.elementDisposables.add(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('element'),
			template.attentionIndicator,
			() => this.attentionService.getAttention(...sessionAttentionResources(element, this.rowConfig))?.tooltip ?? '',
		));

		// Toolbar context
		if (template.titleToolbar) {
			template.titleToolbar.context = element;
		}

		// Context keys
		const isPinned = this.rowConfig.isPinned(element);
		IsSessionPinnedContext.bindTo(template.contextKeyService).set(isPinned);
		const getAdditionalContextKeys = this.options.getAdditionalContextKeys;
		if (getAdditionalContextKeys) {
			const contextKeys = new Map<string, IContextKey<ContextKeyValue>>();
			template.elementDisposables.add(autorun(reader => {
				const values = new Map(getAdditionalContextKeys(element, reader));
				template.contextKeyService.bufferChangeEvents(() => {
					for (const [key, contextKey] of contextKeys) {
						if (!values.has(key)) {
							contextKey.reset();
							contextKeys.delete(key);
						}
					}
					for (const [key, value] of values) {
						let contextKey = contextKeys.get(key);
						if (!contextKey) {
							contextKey = template.contextKeyService.createKey<ContextKeyValue>(key, undefined);
							contextKeys.set(key, contextKey);
						}
						contextKey.set(value);
					}
				});
			}));
			template.elementDisposables.add(toDisposable(() => {
				template.contextKeyService.bufferChangeEvents(() => {
					for (const contextKey of contextKeys.values()) {
						contextKey.reset();
					}
				});
			}));
		}
		// Whether the session is external or archived can change while the list keeps the row
		const inExternalSectionContext = SessionItemInExternalSectionContext.bindTo(template.contextKeyService);
		template.elementDisposables.add(autorun(reader => inExternalSectionContext.set(this.rowConfig.isRenderedInExternalSection?.(element, reader) ?? false)));
		SessionItemIsCloudContext.bindTo(template.contextKeyService).set(element.environment === 'cloud');
		const canImportContext = SessionItemCanImportContext.bindTo(template.contextKeyService);

		// Pinned & archived styling — reactive
		template.elementDisposables.add(autorun(reader => {
			const isArchived = element.isArchived.read(reader);
			template.container.classList.toggle('archived', isArchived);
			// Only apply pinned styling when not archived to avoid persistent toolbars on archived sessions
			template.container.classList.toggle('pinned', isPinned && !isArchived);
		}));

		// Hierarchy indent/connector guides — shown for this session while it (or
		// one of its chat children) is selected or focused. While the pointer is
		// over the Sessions pane, CSS shows every hierarchy's guides.
		template.elementDisposables.add(autorun(reader => {
			const showGuides = (this.options.activeGuideSessionIds?.read(reader) ?? EMPTY_GUIDE_SESSION_IDS).has(element.sessionId);
			template.container.classList.toggle('session-hierarchy-guides-visible', showGuides);
		}));

		// Sticky styling — reactive on the sticky observable of the session's slot
		template.elementDisposables.add(autorun(reader => {
			const pane = this.options.slotPanes.read(reader).find(candidate => candidate.session.read(reader)?.sessionId === element.sessionId);
			const isSticky = pane ? pane.sticky.read(reader) : false;
			template.container.classList.toggle('sticky', isSticky);
		}));

		// Icon — reactive based on status, read state, PR, and motion preference.
		// The current icon CSS selector is stored on the template (not a local
		// variable) so it survives across renderSession calls — the tree re-renders
		// all visible rows on every splice, which clears elementDisposables and
		// recreates the autorun. Without template-level tracking, the selector
		// resets to undefined and the DOM is rebuilt every time, restarting the
		// CSS spin animation.
		let agentMergeConfiguration: IObservable<ISessionAgentMergeConfiguration | undefined> | undefined;
		const usesInlineStatus = derived(reader => !!this.rowConfig.nestedStatus?.enabled.read(reader) && (
			!isTitleOnlySession(element, reader, this.rowConfig) || (this.rowConfig.compact() && (collapsible || comparisonAttemptLabel !== undefined))
		));
		const rankedStatus = derived(reader => getSessionRowRankedStatus(element, reader, this.rowConfig));
		// Failing PR checks promote the session's own status above Working and Unread.
		const ownPullRequestAttention = derived(reader => {
			const nested = this.rowConfig.nestedStatus;
			return !!nested?.enabled.read(reader) && getSessionOwnStatusCategory(element, reader, nested.mainChatFailingCI.read(reader)) === NestedStatusCategory.PullRequestAttention;
		});
		// Nested status shows an indicator only when the row needs attention, never the read-indicator dot.
		const statusNeedsAttention = derived(reader => {
			const aggregate = this.rowConfig.compact() ? rankedStatus.read(reader)?.category : undefined;
			if ((aggregate !== undefined && aggregate !== NestedStatusCategory.Idle) || ownPullRequestAttention.read(reader)) {
				return true;
			}
			const collapsed = this.rowConfig.collapsedSessionIds?.read(reader).has(element.sessionId) ?? true;
			const status = getConfiguredSessionRowStatus(element, reader, this.rowConfig, collapsed && comparisonAttemptLabel === undefined);
			return status === SessionStatus.InProgress || status === SessionStatus.NeedsInput || status === SessionStatus.Error
				|| !getSessionRowIsRead(element, reader, this.rowConfig.deriveStatusFromMainChat)
				|| element.isArchived.read(reader)
				|| !!this.rowConfig.isDecidedNeedsYou?.(element, reader)
				|| (status === SessionStatus.Completed && !!getSessionCompletedStateIcon(element, reader, () => agentMergeConfiguration ??= this.sessionAgentMergeService.getConfigurationObservable(element)));
		});
		const inlineStatusVisible = derived(reader => usesInlineStatus.read(reader) && statusNeedsAttention.read(reader));
		template.elementDisposables.add(autorun(reader => {
			const collapsed = this.rowConfig.collapsedSessionIds?.read(reader).has(element.sessionId) ?? true;
			const sessionStatus = getConfiguredSessionRowStatus(element, reader, this.rowConfig, collapsed && comparisonAttemptLabel === undefined);
			template.statusContext.set(sessionStatus);
			const isRead = getSessionRowIsRead(element, reader, this.rowConfig.deriveStatusFromMainChat);
			template.isReadContext.set(element.mainChat.read(reader).isRead.read(reader));
			const isArchived = element.isArchived.read(reader);
			template.isArchivedContext.set(isArchived);
			const isQuickChat = element.isQuickChat?.read(reader) ?? false;
			const capabilities = element.capabilities.read(reader);
			canImportContext.set(element.isExternal?.read(reader) === true && capabilities.supportsImport === true);
			template.isQuickChatContext.set(isQuickChat);
			template.supportsMultipleChatsContext.set(capabilities.supportsMultipleChats);
			template.supportsDeleteContext.set(capabilities.supportsDelete === true);
			const completedStateIcon = getSessionCompletedStateIcon(element, reader, () => agentMergeConfiguration ??= this.sessionAgentMergeService.getConfigurationObservable(element));

			// The status icon widget snaps on row recycling and cross-fades real state changes. A session that likely needs the
			// user shows the input icon, though it waits for no input request.
			const iconStatus = sessionStatus === SessionStatus.Completed && this.rowConfig.isDecidedNeedsYou?.(element, reader) ? SessionStatus.NeedsInput : sessionStatus;
			template.statusIcon.setStatus(iconStatus, isRead, isArchived, completedStateIcon, element.resource);
			const inline = usesInlineStatus.read(reader);
			template.container.classList.toggle('nested-status-inline', inline);
			template.container.classList.toggle('nested-status-quiet', !inline && !!this.rowConfig.nestedStatus?.enabled.read(reader) && !statusNeedsAttention.read(reader));
			template.inlineStatusContainer.classList.toggle('visible', inlineStatusVisible.read(reader));
			if (inline) {
				// The details row uses the 12px compact glyph; Compact's trailing edge keeps the 16px glyph.
				template.inlineStatusIcon.setCompact(!this.rowConfig.compact());
				const aggregate = this.rowConfig.compact() ? rankedStatus.read(reader)?.category : undefined;
				if (aggregate !== undefined && aggregate !== NestedStatusCategory.Idle) {
					renderNestedCategoryIcon(template.inlineStatusIcon, aggregate, element.resource);
				} else if (ownPullRequestAttention.read(reader)) {
					renderNestedCategoryIcon(template.inlineStatusIcon, NestedStatusCategory.PullRequestAttention, element.resource);
				} else {
					template.inlineStatusIcon.setStatus(iconStatus, isRead, isArchived, completedStateIcon, element.resource);
				}
				// `toggle` and the check leave the row as it is when nothing changed, as this can run again when nothing it shows changed
				const compact = this.rowConfig.compact();
				template.inlineStatusContainer.classList.toggle('session-status-edge', compact);
				if (compact && template.titleRow.lastChild !== template.inlineStatusContainer) {
					template.titleRow.appendChild(template.inlineStatusContainer);
				}
			} else {
				template.inlineStatusContainer.remove();
			}
			template.container.classList.toggle('in-progress', sessionStatus === SessionStatus.InProgress);
			template.container.classList.toggle('needs-input', sessionStatus === SessionStatus.NeedsInput);
			template.container.classList.toggle('unread', !isRead && !isArchived);
			template.container.classList.toggle('quick-chat', isQuickChat && this.rowConfig.useCompactQuickChatRows && isTitleOnlySession(element, reader, this.rowConfig));
			const titleOnlyAttempt = isTitleOnlyComparisonAttempt(element, reader, this.rowConfig);
			template.container.classList.toggle('title-only', titleOnlyAttempt);
			let showComparisonAttemptStatus = titleOnlyAttempt && !inline && (this.options.shouldShowComparisonAttemptStatus?.(element, reader) ?? true);
			switch (sessionStatus) {
				case SessionStatus.InProgress:
					template.comparisonAttemptStatusLabel.textContent = '';
					showComparisonAttemptStatus = false;
					break;
				case SessionStatus.NeedsInput:
					template.comparisonAttemptStatusLabel.textContent = localize('comparisonAttemptNeedsInput', "Attention needed");
					break;
				case SessionStatus.Completed:
					template.comparisonAttemptStatusLabel.textContent = '';
					showComparisonAttemptStatus = false;
					break;
				case SessionStatus.Error:
					template.comparisonAttemptStatusLabel.textContent = localize('comparisonAttemptFailed', "Failed");
					break;
				default:
					template.comparisonAttemptStatusLabel.textContent = localize('comparisonAttemptPending', "Pending");
			}
			template.comparisonAttemptStatus.classList.toggle('visible', showComparisonAttemptStatus);
		}));

		// Title — reactive
		template.elementDisposables.add(autorun(reader => {
			const titleText = comparisonAttemptLabel ?? element.title.read(reader);
			template.title.set(titleText, matches);
		}));
		const removeHighPriority = this.options.removeHighPriority;
		const isHighPriority = this.rowConfig.highPrioritySessionIds?.map(ids => !!ids?.has(element.sessionId));
		if (removeHighPriority && isHighPriority) {
			template.elementDisposables.add(autorun(reader => {
				if (!isHighPriority.read(reader)) {
					return;
				}
				const container = DOM.append(template.titleRow, $('.session-high-priority'));
				reader.store.add(toDisposable(() => container.remove()));
				const bar = reader.store.add(new ActionBar(container, { hoverDelegate: template.hoverDelegate }));
				bar.push(toAction({
					id: 'sessionsViewPane.removeHighPriority',
					label: localize('removeInboxHighPriority', "Remove High Priority"),
					class: ThemeIcon.asClassName(Codicon.flag),
					run: () => {
						this.options.focusSession?.(element);
						removeHighPriority(element);
					},
				}), { icon: true, label: false });
				reader.store.add(Gesture.ignoreTarget(container));
				for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
					reader.store.add(DOM.addDisposableListener(container, type, e => e.stopPropagation()));
				}
			}));
		}
		template.elementDisposables.add(autorun(reader => {
			const eligible = isExternalApplicationBadgeEligible(element, reader);
			if (!eligible) {
				template.externalApplicationBadge.classList.remove('visible');
				return;
			}
			this.rowConfig.reportExternalApplicationBadgeModeExperimentTrigger?.();
			const mode = this.rowConfig.externalApplicationBadgeMode?.read(reader) ?? ExternalSessionApplicationBadgeMode.Off;
			if (eligible && mode !== ExternalSessionApplicationBadgeMode.Off) {
				this.rowConfig.reportExternalApplicationBadgeShowFromExperimentTrigger?.();
			}
			// Rows without a details row show the badge next to the title instead.
			const hasDetailsRow = !isTitleOnlySession(element, reader, this.rowConfig) && !this.rowConfig.compact();
			const showInTitle = mode === ExternalSessionApplicationBadgeMode.Title
				|| (mode === ExternalSessionApplicationBadgeMode.Details && !hasDetailsRow);
			template.externalApplicationBadge.classList.toggle('visible', showInTitle);
			const badgeLabel = getExternalApplicationBadgeLabel(
				element.application.read(reader).label,
				this.rowConfig.externalApplicationBadgeShowFrom?.read(reader) ?? false,
			);
			template.externalApplicationBadgeLabel.textContent = badgeLabel;
			if (showInTitle) {
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(template.externalApplicationBadge, { content: badgeLabel }));
			}
		}));
		template.elementDisposables.add(autorun(reader => {
			const editingSession = this.editingSession.read(reader);
			const editing = !!editingSession && isEqual(editingSession.resource, element.resource);
			template.container.classList.toggle('renaming', editing);
			if (editing) {
				this.renderRenameInput(element, template, reader.store);
			}
		}));

		// Details row — reactive: badge · diff stats · time · status description
		const timeDisposable = template.elementDisposables.add(new MutableDisposable());
		const descriptionDisposable = template.elementDisposables.add(new MutableDisposable());
		template.elementDisposables.add(autorun(reader => {
			const sessionStatus = getConfiguredSessionRowStatus(element, reader, this.rowConfig, this.rowConfig.collapsedSessionIds?.read(reader).has(element.sessionId) ?? true);
			const workspace = element.workspace.read(reader);
			const description = element.description.read(reader);
			const isQuickChat = element.isQuickChat?.read(reader) ?? false;
			const eligible = isExternalApplicationBadgeEligible(element, reader);
			rowObservesMainChatBranchChanges = false;

			// Clear and rebuild details row
			DOM.clearNode(template.detailsRow);
			DOM.clearNode(template.compactHoverDescription);
			DOM.clearNode(template.titleSearchHint);

			const hasDetailsRow = !isTitleOnlySession(element, reader, this.rowConfig) && !this.rowConfig.compact();
			const workspaceBadgeLabel = getSessionRowLocationLabel(element, reader, this.rowConfig);
			// When the session is InProgress or NeedsInput, hide workspace/diff details in this row
			const hideDetails = !this.rowConfig.showMetadataWhileActive?.(element) && (sessionStatus === SessionStatus.InProgress || sessionStatus === SessionStatus.NeedsInput);
			const badgeLabel = isQuickChat
				? localize('quickChatBadge', "No workspace")
				: workspaceBadgeLabel;

			// While searching, name the field the session matched in that its row and section headers don't show: in the
			// details row, also while the session is active, or next to the title when the row has no details row.
			const nestedStatus = this.rowConfig.nestedStatus;
			const nestedEnabled = !!nestedStatus?.enabled.read(reader) && !isTitleOnlySession(element, reader, this.rowConfig);
			const searchHint = this.rowConfig.getSearchHint?.(element, hasDetailsRow && !hideDetails && badgeLabel ? [badgeLabel] : []);
			template.titleSearchHint.classList.toggle('visible', !!searchHint && !hasDetailsRow);
			if (searchHint && !hasDetailsRow) {
				renderSearchHint(template.titleSearchHint, searchHint, reader.store);
			}

			// Title-only rows have no details row.
			if (isTitleOnlySession(element, reader, this.rowConfig)) {
				descriptionDisposable.clear();
				timeDisposable.clear();
				return;
			}

			if (this.rowConfig.compact()) {
				descriptionDisposable.clear();
				timeDisposable.clear();

				if (workspaceBadgeLabel) {
					DOM.append(template.compactHoverDescription, $('span.session-badge', undefined, workspaceBadgeLabel));
				}
				return;
			}

			const appendSeparator = () => {
				if (this.options.showMetadataSeparators && template.detailsRow.childElementCount > 0) {
					DOM.append(template.detailsRow, $('span.session-separator.has-separator', { 'aria-hidden': 'true' }));
				}
			};

			const showsMainChatDiffStats = this.rowConfig.deriveStatusFromMainChat && (workspace?.folders.length ?? 0) > 1;
			rowObservesMainChatBranchChanges = !!showsMainChatDiffStats && isOpenChat(element, element.mainChat.read(reader), this.options.mainWindowShown, reader);
			const diffStats = showsMainChatDiffStats
				? getSessionListChatDiffStats(element, element.mainChat.read(reader), this.options.mainWindowShown, reader)
				: getSessionDiffStats(element, reader);
			const mainChat = element.mainChat.read(reader);
			const timeDate = getSessionRowUpdatedAt(element, mainChat, reader, this.rowConfig.grouping(), this.rowConfig.showMetadataWhileActive?.(element));
			const statusMessage = getSessionStatusMessage(sessionStatus, description)
				?? (sessionStatus === SessionStatus.Completed ? this.rowConfig.getCompletedStatusMessage?.(element, reader) : undefined);
			const triage = this.rowConfig.getTriageDescription?.(element, reader);
			const showsExternalApplicationBadge = eligible && this.rowConfig.externalApplicationBadgeMode?.read(reader) === ExternalSessionApplicationBadgeMode.Details;

			const createExternalApplicationBadge = () => {
				const badgeEl = $('span.session-external-application-badge.session-external-application-badge-details');
				const badgeLabel = getExternalApplicationBadgeLabel(
					element.application.read(reader).label,
					this.rowConfig.externalApplicationBadgeShowFrom?.read(reader) ?? false,
				);
				DOM.append(badgeEl, $('span.session-external-application-badge-label', undefined, badgeLabel));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(badgeEl, { content: badgeLabel }));
				return badgeEl;
			};
			const getWorkspaceIcon = (): ThemeIcon => {
				if (isQuickChat) {
					return Codicon.commentDiscussion;
				}
				const presentationWorkspace = getSessionPresentationWorkspace(element, reader);
				const kind = getSessionWorkspaceKind(presentationWorkspace, element.worktreePending?.read(reader));
				return presentationWorkspace?.typeIcon ?? (kind === SessionWorkspaceKind.Virtual ? Codicon.cloudCompact : kind === SessionWorkspaceKind.Folder ? Codicon.folderCompact : Codicon.worktreeCompact);
			};
			const renderStatusMessage = (statusEl: HTMLElement, message: string | IMarkdownString) => {
				if (typeof message === 'string') {
					descriptionDisposable.clear();
					statusEl.textContent = message;
				} else {
					descriptionDisposable.value = this.markdownRendererService.render(message, { sanitizerConfig: { replaceWithPlaintext: true } }, statusEl);
				}
			};
			const renderDiffStats = (diffEl: HTMLElement, stats: NonNullable<typeof diffStats>) => {
				DOM.append(diffEl, $('span.session-diff-added')).textContent = `+${stats.insertions}`;
				DOM.append(diffEl, $('span.session-diff-removed')).textContent = `-${stats.deletions}`;
			};
			const renderTime = (timeEl: HTMLElement, date: Date) => {
				const formatTime = () => formatSessionListTime(date);
				timeEl.textContent = formatTime();
				const targetWindow = DOM.getWindow(timeEl);
				const interval = targetWindow.setInterval(() => {
					timeEl.textContent = formatTime();
				}, 60_000);
				timeDisposable.value = toDisposable(() => targetWindow.clearInterval(interval));
			};

			if (nestedEnabled && nestedStatus) {
				const row = template.detailsRow;
				const ownCategory = getSessionOwnStatusCategory(element, reader, nestedStatus.mainChatFailingCI.read(reader));
				const attention = rankedStatus.read(reader);
				const ownLabel = ownCategory === NestedStatusCategory.PullRequestAttention
					? getNestedStatusCategoryName(ownCategory)
					: statusMessage ?? (ownCategory !== NestedStatusCategory.Idle ? getNestedStatusCategoryName(ownCategory) : undefined);
				descriptionDisposable.clear();
				if (attention?.includesNested) {
					this.renderNestedSummaryButton(row, element, attention.category, attention.count, nestedStatus, reader.store);
				} else if (inlineStatusVisible.read(reader) || ownLabel !== undefined) {
					const ownStatus = appendSessionMetaItem(row, $('span.session-own-status'));
					ownStatus.appendChild(template.inlineStatusContainer);
					if (ownLabel !== undefined) {
						renderStatusMessage(DOM.append(ownStatus, $('span.session-own-status-label')), ownLabel);
					}
				}
				if (timeDate) {
					renderTime(appendSessionMetaItem(row, $('span.session-time')), timeDate);
				} else {
					timeDisposable.clear();
				}
				// An attempt shares its comparison's workspace, which the comparison row already shows.
				if (!hideDetails && badgeLabel && comparisonAttemptLabel === undefined) {
					const workspaceEl = appendSessionMetaItem(row, $('span.session-workspace'));
					appendSessionMetaIcon(workspaceEl, getWorkspaceIcon());
					DOM.append(workspaceEl, $('span.session-badge', undefined, badgeLabel));
				}
				if (!isQuickChat && !hideDetails && diffStats) {
					renderDiffStats(appendSessionMetaItem(row, $('span.session-diff')), diffStats);
				}
				if (triage) {
					const label = appendSessionMetaItem(row, $('span.session-description', undefined, triage));
					reader.store.add(this.hoverService.setupDelayedHoverAtMouse(label, { content: triage }));
				}
				if (showsExternalApplicationBadge) {
					appendSessionMetaItem(row, createExternalApplicationBadge());
				}
				if (searchHint) {
					renderSearchHint(appendSessionMetaItem(row, $('span.session-search-hint')), searchHint, reader.store);
				}
				return;
			}

			if (showsExternalApplicationBadge) {
				template.detailsRow.appendChild(createExternalApplicationBadge());
			}

			if (sessionStatus !== SessionStatus.InProgress || !hideDetails) {
				appendSeparator();
				appendSessionMetaIcon(template.detailsRow, getWorkspaceIcon());
			}

			if (!hideDetails && badgeLabel) {
				const badgeEl = DOM.append(template.detailsRow, $('span.session-badge'));
				badgeEl.textContent = badgeLabel;
			}

			if (triage) {
				appendSeparator();
				const label = DOM.append(template.detailsRow, $('span.session-description', undefined, triage));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(label, { content: triage }));
			}

			const needsYouReason = this.rowConfig.getNeedsYouReason?.(element, reader);
			if (needsYouReason) {
				appendSeparator();
				DOM.append(template.detailsRow, $(`span.session-needs-you-reason.session-needs-you-${needsYouReason}`, undefined, getSessionNeedsYouLabel(needsYouReason)));
			} else if (this.rowConfig.isBack?.(element, reader)) {
				appendSeparator();
				const back = DOM.append(template.detailsRow, $('span.session-back'));
				DOM.append(back, renderIcon(Codicon.reply));
				DOM.append(back, $('span', undefined, localize('sessionBack', "Back")));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(back, { content: localize('sessionBackHover', "Something happened in this quiet session, so it left the fold") }));
			}

			const doneMark = this.rowConfig.getDoneMark?.(element, reader);
			if (doneMark) {
				appendSeparator();
				const done = DOM.append(template.detailsRow, $('span.session-done-mark'));
				done.classList.toggle('moved', doneMark.moved);
				DOM.append(done, renderIcon(Codicon.check));
				DOM.append(done, $('span', undefined, doneMark.label));
				reader.store.add(this.hoverService.setupDelayedHoverAtMouse(done, {
					content: doneMark.moved
						? localize('sessionDoneMarkMoved', "Auto Done moved this session here: {0}. Bring it back and it stays until it changes.", doneMark.label)
						: localize('sessionDoneMarkReady', "Done: {0}. It moves to Done when you come back after a while away, or with Move Finished Sessions to Done.", doneMark.label),
				}));
			}

			const tagsAndPriority = this.rowConfig.getTagsAndPriority?.(element, reader);
			// Only urgent priorities earn a badge; P2 and P3 are the quiet default.
			if (tagsAndPriority?.priority !== undefined && tagsAndPriority.priority <= 1) {
				renderSessionPriority(template.detailsRow, tagsAndPriority.priority, !!tagsAndPriority.suggestedPriority);
			}

			if (searchHint) {
				appendSeparator();
				const hintEl = DOM.append(template.detailsRow, $('span.session-search-hint'));
				renderSearchHint(hintEl, searchHint, reader.store);
			}

			// Diff stats
			if (!isQuickChat && !hideDetails && diffStats) {
				appendSeparator();
				renderDiffStats(DOM.append(template.detailsRow, $('span.session-diff')), diffStats);
			}

			// In Needs You the reason replaces a generic status label; an agent's own description still shows.
			if (statusMessage !== undefined && !(needsYouReason && typeof statusMessage === 'string')) {
				appendSeparator();
				renderStatusMessage(DOM.append(template.detailsRow, $('span.session-description')), statusMessage);
			} else {
				descriptionDisposable.clear();
			}

			if (timeDate) {
				appendSeparator();
				renderTime(DOM.append(template.detailsRow, $('span.session-time')), timeDate);
			} else {
				timeDisposable.clear();
			}

			// Tags come last: those that do not fit drop out whole at the end of the row. Working and waiting rows show their status instead.
			if (tagsAndPriority?.tags.length && !hideDetails) {
				renderSessionTags(template.detailsRow, tagsAndPriority.tags, tagsAndPriority.suggestedTags ?? []);
			}
		}));

		// Approval row — reactive
		if (this.rowConfig.approvalModel) {
			this.renderApprovalRow(element, template);
		}
		this.renderCompactInputNeededRow(element, template);

		// Fix-CI row — reactive (only supplied by the blocked-sessions list)
		if (this.rowConfig.ciFixModel) {
			this.renderCIRow(element, template);
		}
	}

	private renderNestedSummaryButton(container: HTMLElement, session: ISession, category: NestedStatusCategory, count: number, nestedStatus: ISessionNestedStatusConfig, store: DisposableStore): void {
		const button = appendSessionMetaItem(container, $<HTMLButtonElement>('button.session-nested-summary', { type: 'button', tabindex: '-1', 'aria-hidden': 'true' }));
		const iconContainer = DOM.append(button, $('span.session-nested-summary-icon'));
		const icon = store.add(this.instantiationService.createInstance(SessionStatusIcon, iconContainer));
		icon.setCompact(true);
		renderNestedCategoryIcon(icon, category);
		DOM.append(button, $('span.session-nested-summary-label', undefined, getNestedStatusLabel(category, count)));
		for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
			store.add(DOM.addDisposableListener(button, type, event => {
				event.preventDefault();
				event.stopPropagation();
				if (type === 'click') {
					nestedStatus.expandSession(session);
				}
			}));
		}
		store.add(Gesture.ignoreTarget(button));
	}

	private renderCompactInputNeededRow(element: ISession, template: ISessionItemTemplate): void {
		const contentStore = template.elementDisposables.add(new DisposableStore());
		let wasVisible = !!getCompactInputNeededMessage(element, undefined, this.rowConfig);
		template.inputNeededRow.classList.toggle('visible', wasVisible);

		template.elementDisposables.add(autorun(reader => {
			contentStore.clear();
			const message = getCompactInputNeededMessage(element, reader, this.rowConfig);
			const visible = !!message;
			template.inputNeededRow.classList.toggle('visible', visible);
			template.inputNeededLabel.textContent = '';

			if (message) {
				if (typeof message === 'string') {
					template.inputNeededLabel.textContent = message;
				} else {
					contentStore.add(this.markdownRendererService.render(message, { sanitizerConfig: { replaceWithPlaintext: true } }, template.inputNeededLabel));
				}
				if (this.options.showHover) {
					contentStore.add(this.hoverService.setupDelayedHover(template.inputNeededLabel, {
						content: message,
						style: HoverStyle.Pointer,
						position: { hoverPosition: HoverPosition.RIGHT },
					}, { groupId: 'sessions-list' }));
				}
			}

			if (wasVisible !== visible) {
				wasVisible = visible;
				this._onDidChangeItemHeight.fire(element);
			}
		}));
	}

	private renderApprovalRow(element: ISession, template: ISessionItemTemplate): void {
		const approvalModel = this.rowConfig.approvalModel;
		if (!approvalModel) {
			return;
		}

		const aggregate = this.rowConfig.aggregateChatApprovals;
		bindApprovalRow(template, reader => getSessionRowApproval(approvalModel, element, reader, aggregate), this.markdownRendererService, this.hoverService, this.options.showHover, this.rowConfig.approvalRowMaxLines,
			approvalId => this._onDidApproveSession.fire({ session: element, approvalId }),
			() => this._onDidChangeItemHeight.fire(element));
	}

	private renderCIRow(element: ISession, template: ISessionItemTemplate): void {
		const ciFixModel = this.rowConfig.ciFixModel;
		if (!ciFixModel) {
			return;
		}
		const stateObs = ciFixModel.getCIFix(element);
		let wasVisible = !!stateObs.get();
		template.ciRow.classList.toggle('visible', wasVisible);

		const buttonStore = template.elementDisposables.add(new DisposableStore());

		template.elementDisposables.add(autorun(reader => {
			buttonStore.clear();

			const state = stateObs.read(reader);
			const visible = !!state;

			template.ciRow.classList.toggle('visible', visible);

			if (state) {
				template.ciLabel.textContent = localize('ci.blockedRow', "{0} checks failed, {1} pending", state.failed, state.pending);

				template.ciButtonContainer.textContent = '';
				// Match the chat input CI banner's prominent orange action button.
				const button = buttonStore.add(new Button(template.ciButtonContainer, {
					title: localize('ci.fixCITooltip', "Fix failing CI checks"),
					...defaultButtonStyles,
					buttonBackground: asCssVariable(chartsOrange),
					buttonHoverBackground: `color-mix(in srgb, ${asCssVariable(chartsOrange)} 88%, black)`,
					buttonBorder: asCssVariable(chartsOrange),
				}));
				button.label = localize('ci.fixCI', "Fix CI");
				buttonStore.add(button.onDidClick(() => ciFixModel.fixCI(element)));
			}

			if (wasVisible !== visible) {
				wasVisible = visible;
				this._onDidChangeItemHeight.fire(element);
			}
		}));
	}

	beginRename(session: ISession): boolean {
		const target = this.resolveRenameTarget(session);
		if (!target) {
			return false;
		}
		if (this.activeRenameInput && isEqual(this.activeRenameInput.session.resource, target.resource)) {
			this.activeRenameInput.input.focus();
			this.activeRenameInput.input.select();
			return true;
		}
		if (!this.renameState || !isEqual(this.renameState.session.resource, target.resource)) {
			const initialValue = target.title.get();
			this.renameState = { session: target, initialValue, value: initialValue };
		}
		this.editingSession.set(target, undefined);
		return true;
	}

	private renderRenameInput(session: ISession, template: ISessionItemTemplate, disposables: DisposableStore): void {
		const renameState = this.renameState;
		if (!renameState || !isEqual(renameState.session.resource, session.resource)) {
			return;
		}
		if (!this.options.contextViewService) {
			throw new Error('Inline rename requires a context view service');
		}
		const input = renderInlineRenameInput(
			template.titleInputContainer,
			this.options.contextViewService,
			renameState,
			localize('renameSession.inputAriaLabel', "Rename session. Press Enter to confirm or Escape to cancel."),
			disposables,
			(title, restoreListFocus) => {
				this.editingSession.set(undefined, undefined);
				this.renameState = undefined;
				if (restoreListFocus) {
					this.options.onDidFinishRename?.();
				}
				const target = this.resolveRenameTarget(session);
				if (title && target) {
					this.sessionsManagementService.renameSession(target, title).catch(onUnexpectedError);
				}
			},
		);
		this.activeRenameInput = { session, input };
		disposables.add(toDisposable(() => {
			if (this.activeRenameInput?.input === input) {
				this.activeRenameInput = undefined;
			}
		}));
	}

	private resolveRenameTarget(session: ISession): ISession | undefined {
		if (!this.options.inlineRename) {
			return undefined;
		}
		const target = this.sessionsManagementService.getSessions().find(candidate => isEqual(candidate.resource, session.resource));
		return target?.capabilities.get().supportsRename ? target : undefined;
	}

	disposeElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionItemTemplate): void {
		if (isSessionItem(node.element) && this.renameState && isEqual(this.renameState.session.resource, node.element.resource) && !this.resolveRenameTarget(node.element)) {
			this.editingSession.set(undefined, undefined);
			this.renameState = undefined;
		}
		template.elementDisposables.clear();
	}

	disposeTemplate(template: ISessionItemTemplate): void {
		template.disposables.dispose();
	}
}

export function getSessionArchiveOnboardingTargetId(session: ISession): string {
	return `sessions.archiveAction.${session.sessionId}`;
}

export function getSessionOnboardingTargetId(session: ISession): string {
	return `sessions.session.${session.sessionId}`;
}

export function getWorkspaceSectionOnboardingTargetId(sectionId: string): string {
	return `sessions.section.${sectionId}`;
}

/**
 * The folder a chat works in, shown on its row when the session spans more than
 * one project and the chat works in exactly one folder.
 */
/**
 * The folder a chat row shows: in a session with folders of several roots, the chat's own folder; in a session without
 * a workspace (a quick chat), the folder of a chat that has one of its own (a chat moved in with its folder).
 */
function getChatWorkspaceBadgeLabel(sessionWorkspace: ISessionWorkspace | undefined, chatWorkspace: ISessionWorkspace | undefined): string | undefined {
	if (chatWorkspace?.folders.length !== 1) {
		return undefined;
	}
	if (!sessionWorkspace) {
		return chatWorkspace.folders[0].name;
	}
	const firstSessionFolder = sessionWorkspace.folders[0];
	if (!firstSessionFolder || !sessionWorkspace.folders.some(folder => !isEqual(folder.root, firstSessionFolder.root))) {
		return undefined;
	}
	return chatWorkspace.folders[0].name;
}

function getWorkspaceBadgeLabel(workspace: ISessionWorkspace): string | undefined {
	const repository = getGitHubRepositoryOfRemoteFile(workspace.folders[0]?.root);
	return repository ? `${repository.owner}/${repository.repo}` : workspace.label;
}

interface ISessionRowLocationOptions {
	readonly grouping: () => SessionsGrouping;
	readonly isWorkspaceScoped?: () => boolean;
	readonly isPinned: (session: ISession) => boolean;
	readonly isRenderedInCustomGroup?: (session: ISession) => boolean;
	readonly isRenderedInExternalSection?: (session: ISession, reader?: IReader) => boolean;
	/** The environment badge of a session in a repository section, or `undefined` when it runs on this computer. */
	readonly getEnvironmentBadgeLabel?: (session: ISession) => string | undefined;
}

/**
 * The badge saying where a session row's session works. A row under a workspace or
 * repository section header omits the workspace that the header already names; in a
 * repository section, it names the environment instead.
 */
function getSessionRowLocationLabel(session: ISession, reader: IReader, options: ISessionRowLocationOptions): string | undefined {
	// A multi-folder session works in its main chat's folder, like its hover and the title bar say.
	const workspace = getSessionPresentationWorkspace(session, reader);
	if (!workspace) {
		return undefined;
	}
	const grouping = options.grouping();
	if (grouping === SessionsGrouping.Inbox && options.isWorkspaceScoped?.()) {
		return undefined;
	}
	const inWorkspaceOrRepositorySection = (grouping === SessionsGrouping.Workspace || grouping === SessionsGrouping.Repository)
		&& !options.isPinned(session)
		&& !session.isArchived.read(reader)
		&& !options.isRenderedInCustomGroup?.(session)
		&& !options.isRenderedInExternalSection?.(session, reader);
	if (!inWorkspaceOrRepositorySection) {
		return getWorkspaceBadgeLabel(workspace);
	}
	return grouping === SessionsGrouping.Repository ? options.getEnvironmentBadgeLabel?.(session) : undefined;
}

function isExternalApplicationBadgeEligible(session: ISession, reader: IReader): boolean {
	const application = session.application?.read(reader);
	return application !== undefined && application.id !== 'vscode' && application.id !== UNKNOWN_SESSION_APPLICATION_ID;
}

function getExternalApplicationBadgeLabel(applicationLabel: string, showFrom: boolean): string {
	return showFrom ? localize('sessionExternalApplicationBadge', "From {0}", applicationLabel) : applicationLabel;
}

export function logDefaultSettingExperimentTrigger(configurationService: IConfigurationService, telemetryService: ITelemetryService, settingId: string): void {
	const inspected = configurationService.inspect(settingId);
	if (!isConfigured(inspected) && inspected.memoryValue === undefined && inspected.policyValue === undefined) {
		logSettingExperimentTrigger(telemetryService, settingId);
	}
}

//#endregion

//#region Section Header Renderer

interface ISessionHeaderTemplate {
	readonly container: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly collapsed: ISettableObservable<boolean>;
	readonly toolbarContainer: HTMLElement;
	readonly toolbar: MenuWorkbenchToolBar;
	readonly elementDisposables: DisposableStore;
}

const sessionHeaderLabelBackgrounds = [
	['--session-group-foreground', agentsBackground],
	['--session-group-hover-foreground', listHoverBackground],
	['--session-group-focus-foreground', listFocusBackground],
	['--session-group-selection-foreground', listActiveSelectionBackground],
	['--session-group-inactive-focus-foreground', listInactiveFocusBackground],
	['--session-group-inactive-selection-foreground', listInactiveSelectionBackground],
] as const;

/**
 * Sets a tinted header's contrast-corrected label color for every list state on the header, from which its label and
 * icon both resolve `--session-group-label-foreground`.
 */
class SessionHeaderLabelColor extends Themable {

	/** The color of the header's icon: a theme color, or a custom color where it is readable, else the foreground. */
	readonly iconColor = observableValue<string | undefined>(this, undefined);

	/**
	 * @param colorId a theme color ID, or a custom `#rrggbb` color of a workspace
	 */
	constructor(
		private readonly template: ISessionHeaderTemplate,
		private readonly colorId: string,
		@IThemeService themeService: IThemeService,
	) {
		super(themeService);
		this.updateStyles();
	}

	override updateStyles(): void {
		const custom = isCustomSessionWorkspaceColor(this.colorId);
		this.iconColor.set(custom ? getSessionWorkspaceCssColor(this.colorId, this.theme) : asCssVariable(this.colorId), undefined);
		const color = custom ? Color.fromHex(this.colorId) : this.theme.getColor(this.colorId);
		const background = this.theme.getColor(agentsBackground);
		// A translucent shell has no single opaque surface against which to correct contrast.
		const preserveForeground = isHighContrast(this.theme.type) || background?.isOpaque() === false;
		for (const [property, backgroundId] of sessionHeaderLabelBackgrounds) {
			const surface = background && (this.theme.getColor(backgroundId)?.flatten(background) ?? background);
			const foreground = preserveForeground ? '' : color && surface ? surface.ensureConstrast(color.flatten(surface), 4.5).toString() : custom ? this.colorId : asCssVariable(this.colorId);
			this.template.container.style.setProperty(property, foreground);
		}
	}

	override dispose(): void {
		super.dispose();
		for (const [property] of sessionHeaderLabelBackgrounds) {
			this.template.container.style.removeProperty(property);
		}
	}
}

const enum SessionHeaderStatus {
	NeedsInput,
	FailingCI,
	Unread,
}

function hasUnreadSessionListChat(session: ISession, reader: IReader): boolean {
	if (!session.mainChat.read(reader).isRead.read(reader)) {
		return true;
	}
	return getSessionListChats(session, reader).some(chat => !chat.isRead.read(reader));
}

function getSessionHeaderStatus(sessions: readonly ISession[], reader: IReader, sessionsWithFailingCI: ReadonlySet<string> | undefined): SessionHeaderStatus | undefined {
	let hasFailingCI = false;
	let hasUnread = false;
	for (const session of sessions) {
		if (session.isArchived.read(reader)) {
			continue;
		}
		const status = session.status.read(reader);
		if (status === SessionStatus.NeedsInput) {
			return SessionHeaderStatus.NeedsInput;
		}
		hasFailingCI ||= status !== SessionStatus.InProgress && sessionsWithFailingCI?.has(session.sessionId) === true;
		hasUnread ||= hasUnreadSessionListChat(session, reader);
	}
	return hasFailingCI ? SessionHeaderStatus.FailingCI : hasUnread ? SessionHeaderStatus.Unread : undefined;
}

/**
 * Reports where a section header would show a status if
 * {@link SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING} were enabled.
 */
export interface ISessionHeaderStatusTrigger {
	/** Cleared once reported, so that headers stop evaluating it. */
	readonly pending: IObservable<boolean>;
	/** Whether expanded headers count too, because a screen reader announces their status. */
	readonly includeExpanded: IObservable<boolean>;
	report(): void;
}

/**
 * Whether a header could show a status. Failing CI is only resolved while the indicators are
 * enabled, so every session with a pull request counts in its place, the same in every arm.
 */
function couldShowSessionHeaderStatus(sessions: readonly ISession[], reader: IReader): boolean {
	return sessions.some(session => {
		if (session.isArchived.read(reader)) {
			return false;
		}
		const status = session.status.read(reader);
		return status === SessionStatus.NeedsInput
			|| hasUnreadSessionListChat(session, reader)
			|| (status !== SessionStatus.InProgress && getSessionPullRequests(session, reader).length > 0);
	});
}

function renderNestedCategoryIcon(icon: SessionStatusIcon, category: NestedStatusCategory, resource?: URI): void {
	icon.setStatus(
		category === NestedStatusCategory.NeedsInput ? SessionStatus.NeedsInput : category === NestedStatusCategory.Failed ? SessionStatus.Error : category === NestedStatusCategory.Working ? SessionStatus.InProgress : SessionStatus.Completed,
		category !== NestedStatusCategory.Unread,
		false,
		category === NestedStatusCategory.PullRequestAttention ? { ...Codicon.circleFilled, color: themeColorFromId('list.warningForeground') } : undefined,
		resource,
	);
}

/** The header icon that an appearance's icon picks: a registered icon or an emoji, otherwise {@link defaultIcon}. */
function getSessionHeaderIcon(icon: string | undefined, defaultIcon: ThemeIcon | undefined): { readonly icon: ThemeIcon | undefined; readonly emoji?: string } {
	const kind = getAppearanceIconKind(icon);
	if (icon !== undefined && kind === 'codicon') {
		return { icon: ThemeIcon.fromId(icon) };
	}
	if (icon !== undefined && kind === 'emoji') {
		return { icon: undefined, emoji: icon };
	}
	return { icon: defaultIcon };
}

/**
 * Renders a header's status, otherwise its icon or emoji, and tints its label with {@link color}, a theme color ID or
 * a custom `#rrggbb` color. An emoji keeps its own colors.
 */
function renderSessionHeaderIcon(template: ISessionHeaderTemplate, sessions: readonly ISession[], icon: ThemeIcon | undefined, showUnreadInCollapsedSections: IObservable<boolean>, sessionsWithFailingCI: IObservable<ReadonlySet<string>>, statusTrigger: ISessionHeaderStatusTrigger, instantiationService: IInstantiationService, iconOverride?: IObservable<ThemeIcon | undefined>, color = icon?.color?.id, rowConfig?: ISessionRowConfig, emoji?: string): void {
	const nestedStatus = rowConfig?.nestedStatus;
	const headerColor = color ? template.elementDisposables.add(instantiationService.createInstance(SessionHeaderLabelColor, template, color)) : undefined;
	template.elementDisposables.add(autorun(reader => {
		if (!statusTrigger.pending.read(reader)) {
			return;
		}
		// With nested status, only Compact shows the setting's collapsed status on the header itself.
		const showsCollapsedStatus = template.collapsed.read(reader) && (!nestedStatus?.enabled.read(reader) || !!rowConfig?.compact());
		if (showsCollapsedStatus || statusTrigger.includeExpanded.read(reader)) {
			const couldShow = nestedStatus?.enabled.read(reader)
				? couldShowNestedHeaderStatus(sessions, reader, false, new Set(sessions.filter(session => getSessionPullRequests(session, reader).length > 0).map(session => session.sessionId)), nestedStatus.eligibleChats)
				: couldShowSessionHeaderStatus(sessions, reader);
			if (couldShow) {
				statusTrigger.report();
			}
		}
	}));
	const headerStatus = derived(reader => template.collapsed.read(reader) && showUnreadInCollapsedSections.read(reader)
		? getSessionHeaderStatus(sessions, reader, sessionsWithFailingCI.read(reader))
		: undefined);
	template.elementDisposables.add(autorun(reader => {
		const nestedEnabled = !!nestedStatus?.enabled.read(reader);
		// With nested status, the group keeps its own icon and color. Compact shows the collapsed
		// aggregate at the trailing edge; elsewhere the hover and the ARIA label convey it.
		const aggregate = nestedEnabled && rowConfig?.compact() && template.collapsed.read(reader)
			? getSessionsAggregateStatus(sessions, reader, nestedStatus?.failingCI.read(reader), false, nestedStatus?.eligibleChats)
			: undefined;
		const nestedCategory = aggregate === NestedStatusCategory.Idle ? undefined : aggregate;
		const status = nestedEnabled ? undefined : headerStatus.read(reader);
		const trailingStatus = nestedCategory !== undefined
			? DOM.append(template.container, $('span.session-inline-status.session-status-edge.visible', { 'aria-hidden': 'true' }))
			: undefined;
		if (trailingStatus) {
			reader.store.add(toDisposable(() => trailingStatus.remove()));
		}
		const leadingStatus = status !== undefined;
		const renderedIcon = iconOverride?.read(reader) ?? icon;
		DOM.clearNode(template.icon);
		template.icon.className = 'session-section-icon';
		const iconColor = headerColor?.iconColor.read(reader) ?? (renderedIcon?.color ? asCssVariable(renderedIcon.color.id) : undefined);
		const tint = status === undefined && renderedIcon ? iconColor : undefined;
		// A tinted icon matches its label wherever the label is tinted; elsewhere, such as in high contrast, it keeps its own color.
		template.icon.style.color = tint && headerColor ? `var(--session-group-label-foreground, ${tint})` : tint ?? '';
		template.icon.style.display = leadingStatus || renderedIcon || emoji ? '' : 'none';
		if (trailingStatus && nestedCategory !== undefined) {
			renderNestedCategoryIcon(reader.store.add(instantiationService.createInstance(SessionStatusIcon, trailingStatus)), nestedCategory);
		}
		if (status !== undefined) {
			const statusIcon = reader.store.add(instantiationService.createInstance(SessionStatusIcon, template.icon));
			statusIcon.setStatus(
				status === SessionHeaderStatus.NeedsInput ? SessionStatus.NeedsInput : SessionStatus.Completed,
				status !== SessionHeaderStatus.Unread,
				false,
				status === SessionHeaderStatus.FailingCI ? { ...Codicon.circleFilled, color: themeColorFromId('list.warningForeground') } : undefined,
			);
		} else if (renderedIcon) {
			template.icon.classList.add(...ThemeIcon.asClassNameArray(renderedIcon));
		} else if (emoji) {
			template.icon.textContent = emoji;
		}
	}));
}

const renderedHoverItems = new WeakMap<HTMLElement, string>();
const openRowHovers = new WeakMap<HTMLElement, { readonly id: string; readonly close: () => void }>();

interface IRowHoverTracker extends IDisposable {
	/**
	 * Called when the hover shows. Returns the store owning the hover's live
	 * content, disposed when the hover hides or closes. A hover requested before
	 * a re-render of the same item still shows; one whose row was removed or
	 * reused for another item is closed instead and `undefined` is returned.
	 */
	onDidShow(): DisposableStore | undefined;
	onDidHide(): void;
}

/**
 * Keeps an open row hover, and the store owning its live content, across a
 * re-render of the same list item, such as when a background status change
 * rebuilds the row. Closes the hover and disposes the store once the row is
 * removed or reused for another item.
 */
function trackRowHover(row: HTMLElement, element: SessionListItem, hoverService: IHoverService): IRowHoverTracker {
	const id = getSessionListItemId(element);
	renderedHoverItems.set(row, id);
	let open: { readonly id: string; readonly close: () => void; readonly store: DisposableStore } | undefined;
	let disposed = false;
	const hide = () => {
		if (open && openRowHovers.get(row) === open) {
			openRowHovers.delete(row);
		}
		open?.store.dispose();
		open = undefined;
	};
	return {
		onDidShow: () => {
			hide();
			if (disposed && (renderedHoverItems.get(row) !== id || !row.isConnected)) {
				hoverService.hideHover(true);
				return undefined;
			}
			const store = new DisposableStore();
			const entry = { id, store, close: () => { hoverService.hideHover(true); store.dispose(); } };
			open = entry;
			openRowHovers.set(row, entry);
			return store;
		},
		onDidHide: hide,
		dispose: () => {
			disposed = true;
			if (renderedHoverItems.get(row) === id) {
				renderedHoverItems.delete(row);
			}
			// A re-render of the same item registers it again synchronously.
			queueMicrotask(() => {
				const entry = openRowHovers.get(row);
				if (entry && (renderedHoverItems.get(row) !== entry.id || !row.isConnected)) {
					openRowHovers.delete(row);
					entry.close();
				}
			});
		},
	};
}

function registerNestedHeaderHover(template: ISessionHeaderTemplate, element: ISessionSection | ISessionGroupItem, sessions: readonly ISession[], rowConfig: ISessionRowConfig | undefined, instantiationService: IInstantiationService, hoverService: IHoverService): void {
	const nestedStatus = rowConfig?.nestedStatus;
	if (!nestedStatus || !rowConfig) {
		return;
	}
	const rankedSessions = derived(reader => {
		const failingCI = nestedStatus.failingCI.read(reader);
		return sessions.flatMap(session => {
			const category = getSessionsAggregateStatus([session], reader, failingCI, false, nestedStatus.eligibleChats);
			return category === undefined || (!rowConfig.compact() && category === NestedStatusCategory.Idle) ? [] : [{ session, category }];
		}).sort((a, b) => a.category - b.category);
	});
	// Only re-register when the header gains or loses hover content, so that
	// background status changes do not close an open hover.
	const hasRankedSessions = derived(reader => rankedSessions.read(reader).length > 0);
	template.elementDisposables.add(autorun(reader => {
		if (!nestedStatus.enabled.read(reader) || !hasRankedSessions.read(reader)) {
			return;
		}
		const headerHover = reader.store.add(trackRowHover(template.container, element, hoverService));
		reader.store.add(nestedStatus.registerRowHover(element, template.container, () => {
			const content = $('.session-summary-hover');
			return withSessionsListHoverPresentation({
				content,
				onDidShow: () => {
					const store = headerHover.onDidShow();
					if (!store) {
						return;
					}
					const renderedSection = store.add(new MutableDisposable<ReturnType<typeof appendNestedStatusHoverSection>>());
					store.add(autorun(reader => {
						const focusedId = renderedSection.value?.getFocusedPreview();
						renderedSection.clear();
						const ranked = rankedSessions.read(reader);
						const heading = sessions.length === 1 ? localize('nestedHeaderOneSession', "1 session") : localize('nestedHeaderSessions', "{0} sessions", sessions.length);
						let section: NestedStatusHoverSection;
						if (rowConfig.compact()) {
							const next = ranked[5]?.session.resource;
							section = {
								kind: 'previews', heading,
								entries: ranked.slice(0, 5).map(({ session, category }) => ({
									resource: session.resource,
									label: session.title.read(reader),
									status: category === NestedStatusCategory.NeedsInput ? SessionStatus.NeedsInput : category === NestedStatusCategory.Failed ? SessionStatus.Error : category === NestedStatusCategory.Working ? SessionStatus.InProgress : SessionStatus.Completed,
									isRead: category !== NestedStatusCategory.Unread,
									isArchived: false,
									completedStateIcon: category === NestedStatusCategory.PullRequestAttention ? { ...Codicon.circleFilled, color: themeColorFromId('list.warningForeground') } : session.completedStateIcon?.read(reader),
									categoryName: getNestedStatusCategoryName(category),
									run: () => nestedStatus.openSession(session),
								})),
								more: next ? { label: localize('nestedHeaderMore', "{0} more", ranked.length - 5), run: () => nestedStatus.revealGroupMember(getSessionListItemId(element), next) } : undefined,
							};
						} else {
							const counts = new Map<NestedStatusCategory, number>();
							for (const { category } of ranked) {
								counts.set(category, (counts.get(category) ?? 0) + 1);
							}
							section = {
								kind: 'counts', heading,
								rows: [...counts].map(([category, count]) => ({
									status: category === NestedStatusCategory.NeedsInput ? SessionStatus.NeedsInput : category === NestedStatusCategory.Failed ? SessionStatus.Error : category === NestedStatusCategory.Working ? SessionStatus.InProgress : SessionStatus.Completed,
									isRead: category !== NestedStatusCategory.Unread,
									label: getNestedStatusLabel(category, count),
								})),
							};
						}
						renderedSection.value = appendNestedStatusHoverSection(content, section, instantiationService, () => { });
						if (focusedId !== undefined && !renderedSection.value.focusPreview(focusedId)) {
							content.closest<HTMLElement>('.monaco-hover')?.focus();
						}
					}));
				},
				onDidHide: () => {
					headerHover.onDidHide();
				},
			});
		}));
	}));
}

function renderSessionHeaderToolbar<T>(template: ISessionHeaderTemplate, element: T, select: (element: T, event: MouseEvent) => void): void {
	template.elementDisposables.add(DOM.addDisposableListener(template.toolbarContainer, DOM.EventType.CONTEXT_MENU, event => select(element, event), true));
	template.toolbar.context = element;
}

interface ISessionSectionTemplate extends ISessionHeaderTemplate {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	/** Secondary text after the label, such as the chat that owns a pinned canvas. */
	readonly description: HTMLElement;
	readonly count: HTMLElement;
	readonly countLabel: HTMLElement;
	readonly keybindingHint: HTMLElement;
	readonly keybindingLabel: KeybindingLabel;
	readonly chevron: HTMLElement;
	readonly contextKeyService: IContextKeyService;
	readonly disposables: DisposableStore;
	/** The hover toolbar of a pinned canvas row, created the first time this template renders one. */
	readonly getPinnedCanvasToolbar: () => MenuWorkbenchToolBar;
}

export class SessionSectionRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionSectionTemplate> {
	static readonly TEMPLATE_ID = 'session-section';

	/** Keyed by template because sticky scroll renders a second copy of a header while its tree row stays rendered. */
	private readonly renderedSections = new Map<ISessionSectionTemplate, ISessionSection>();
	// TODO@BenV: Move automation-specific code into an AutomationSectionRenderer subclass.
	readonly automationStatus = derived(this, reader => {
		const automationSessions = this.automationSessions.read(reader);
		const sessionsByResource = new Map<string, ISession>();
		for (const session of automationSessions) {
			const key = this.uriIdentityService.extUri.getComparisonKey(session.resource);
			if (!sessionsByResource.has(key)) {
				sessionsByResource.set(key, session);
			}
		}
		const personalAutomationIds = new Set(this.automationService.automations.read(reader)
			.filter(automation => automation.ownership !== 'repository')
			.map(automation => automation.id));
		// A run whose session the Sessions list shows reports its status on that row instead,
		// unless the row cannot: a cloud run can still be active while its session reports it finished.
		const runs = this.automationService.runs.read(reader).map(run => {
			const sessionResource = run.sessionResource;
			const session = sessionResource && sessionsByResource.get(this.uriIdentityService.extUri.getComparisonKey(sessionResource));
			return { automationId: run.automationId, status: run.status, session };
		}).filter(({ status, session }) => {
			if (!session || !this.isSessionListed(session, reader)) {
				return true;
			}
			const sessionStatus = session.status.read(reader);
			return (status === 'pending' || status === 'running') && sessionStatus !== SessionStatus.InProgress && sessionStatus !== SessionStatus.NeedsInput;
		});

		// NeedsInput takes priority: any running automation whose session is waiting for input.
		if (runs.some(({ status, session }) => status === 'running' && session?.status.read(reader) === SessionStatus.NeedsInput)) {
			return SessionStatus.NeedsInput;
		}

		if (runs.some(({ automationId, status }) => personalAutomationIds.has(automationId) && (status === 'pending' || status === 'running'))) {
			return SessionStatus.InProgress;
		}
		const hasUnreadRun = runs.some(({ status, session }) => (status === 'completed' || status === 'failed')
			&& !!session && !session.isRead.read(reader) && !session.isArchived.read(reader));
		if (hasUnreadRun) {
			return SessionStatus.Completed;
		}
		return undefined;
	});
	private readonly customizationsIcon = derived(this, reader => this.customizationMigrationsAvailable.read(reader)
		? { ...Codicon.circleFilled, color: themeColorFromId('activityBarBadge.background') }
		: this.customizationsBadge.read(reader) !== undefined
			? { ...Codicon.circleFilled, color: themeColorFromId('activityBarBadge.background') }
			: undefined);

	constructor(
		private readonly hideSectionCount: boolean,
		private readonly select: (element: ISessionSection, event: MouseEvent) => void,
		private readonly showUnreadInCollapsedSections: IObservable<boolean>,
		private readonly sessionsWithFailingCI: IObservable<ReadonlySet<string>>,
		private readonly headerStatusTrigger: ISessionHeaderStatusTrigger,
		private readonly instantiationService: IInstantiationService,
		private readonly hoverService: IHoverService,
		private readonly contextKeyService: IContextKeyService,
		private readonly automationService: IAutomationService,
		private readonly automationSessions: IObservable<readonly ISession[]>,
		private readonly uriIdentityService: IUriIdentityService,
		private readonly customViewService: ICustomViewService,
		private readonly menuService: IMenuService,
		private readonly keybindingService: IKeybindingService,
		private readonly customizationsActive: IObservable<boolean> = constObservable(false),
		private readonly customizationMigrationsAvailable: IObservable<boolean> = constObservable(false),
		readonly templateId = SessionSectionRenderer.TEMPLATE_ID,
		readonly rowClassName?: string,
		private readonly onboardingOptions: {
			readonly onDidActivateNewSession: Event<void>;
			readonly getNewSessionFocusTarget?: () => IOnboardingFocusTarget | undefined;
		} = { onDidActivateNewSession: Event.None },
		/** The New Session dropdown's entries for starting a session in each environment a section spans. */
		private readonly getNewSessionEnvironmentActions?: (section: ISessionSection) => readonly IAction[],
		/** Describes why the Customizations entry shows a badge, if it does. */
		private readonly customizationsBadge: IObservable<string | undefined> = constObservable(undefined),
		private readonly getGroupDepth: (section: ISessionSection) => number = () => 0,
		private readonly getAppearance: (sectionId: string) => ISessionGroupAppearance | undefined = () => undefined,
		/** Whether the Sessions list shows the session; the Automations entry ignores such runs. */
		private readonly isSessionListed: (session: ISession, reader: IReader) => boolean = () => false,
		/** Whether the canvas page shows a pinned canvas, which highlights its row. */
		private readonly isPinnedCanvasActive: (entry: IPinnedCanvas, reader: IReader) => boolean = () => false,
		/** Whether the header has a gap above it; see {@link SESSION_SPACED_HEADER_CLASS}. */
		private readonly isSpacedHeader: (section: ISessionSection) => boolean = () => false,
		/** Whether the header is a muted label with a compact twistie, such as the top-level headers with groups and workspaces separate. */
		private readonly isMutedHeader: (section: ISessionSection) => boolean = () => false,
		private readonly rowConfig?: ISessionRowConfig,
	) { }

	renderTemplate(container: HTMLElement): ISessionSectionTemplate {
		const disposables = new DisposableStore();
		const elementDisposables = disposables.add(new DisposableStore());
		const actionViewItemDisposables = disposables.add(new DisposableStore());
		const dropdownAction = disposables.add(new Action(
			'sessionsView.sectionNewSession.moreActions',
			localize('newSessionForWorkspaceMoreActions', "More Actions"),
		));

		container.classList.add('session-section');
		const chevron = DOM.append(container, $('span.session-section-chevron'));
		chevron.setAttribute('aria-hidden', 'true');
		const icon = DOM.append(container, $('span.session-section-icon'));
		icon.setAttribute('aria-hidden', 'true');
		const labelContainer = DOM.append(container, $('span.session-section-label-container'));
		const label = DOM.append(labelContainer, $('span.session-section-label'));
		const description = DOM.append(labelContainer, $('span.session-section-description'));
		const count = DOM.append(container, $('span.session-section-count'));
		const countLabel = DOM.append(count, $('span.session-section-count-label'));
		const keybindingHint = DOM.append(container, $('span.session-section-keybinding'));
		keybindingHint.setAttribute('aria-hidden', 'true');
		const keybindingLabel = disposables.add(new KeybindingLabel(keybindingHint, OS, {
			...defaultKeybindingLabelStyles,
			disableTitle: true,
		}));
		const toolbarContainer = DOM.append(container, $('.session-section-toolbar'));

		const contextKeyService = disposables.add(this.contextKeyService.createScoped(container));
		const scopedInstantiationService = disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const toolbar = disposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, toolbarContainer, SessionSectionToolbarMenuId, {
			menuOptions: { shouldForwardArgs: true },
			telemetrySource: 'sessionsList.section',
			actionViewItemProvider: (action, options) => {
				// Dropdowns share the toolbar's action runner, which already logs
				// `workbenchActionExecuted`; skip the duplicate `contextMenu` event.
				if (action instanceof SubmenuItemAction) {
					return createActionViewItem(scopedInstantiationService, action, { ...options, skipTelemetry: true });
				}
				if (action.id !== NEW_SESSION_FOR_WORKSPACE_ACTION_ID || !(action instanceof MenuItemAction)) {
					return undefined;
				}

				actionViewItemDisposables.clear();

				const dropdownActions = getFlatContextMenuActions(this.menuService.getMenuActions(
					Menus.SessionSectionNewSession,
					contextKeyService,
					{ shouldForwardArgs: true },
				));
				// The environments depend on the section this template renders, so read them whenever the dropdown opens.
				const getEnvironmentActions = (): readonly IAction[] => {
					const section = [...this.renderedSections].find(([template]) => template.container === container)?.[1];
					return section && contextKeyService.contextMatchesRules(ChatContextKeys.enabled)
						? this.getNewSessionEnvironmentActions?.(section) ?? []
						: [];
				};
				if (dropdownActions.length === 0 && getEnvironmentActions().length === 0) {
					return undefined;
				}

				const item = scopedInstantiationService.createInstance(
					DropdownWithPrimaryActionViewItem,
					action,
					dropdownAction,
					{
						getActions: () => {
							const environmentActions = getEnvironmentActions();
							return environmentActions.length > 0 && dropdownActions.length > 0
								? [...environmentActions, new Separator(), ...dropdownActions]
								: [...environmentActions, ...dropdownActions];
						},
					},
					'',
					{
						hoverDelegate: options.hoverDelegate,
						menuAsChild: false,
						skipTelemetry: true,
					},
				);

				actionViewItemDisposables.add(item.onDidChangeDropdownVisibility(visible =>
					container.classList.toggle('dropdown-active', visible)));

				actionViewItemDisposables.add(toDisposable(() =>
					container.classList.remove('dropdown-active')));

				return item;
			},
		}));

		let pinnedCanvasToolbar: MenuWorkbenchToolBar | undefined;
		const getPinnedCanvasToolbar = () => pinnedCanvasToolbar ??= disposables.add(scopedInstantiationService.createInstance(
			MenuWorkbenchToolBar,
			DOM.append(container, $('.session-section-pinned-canvas-toolbar')),
			Menus.SidebarCanvasToolbar,
			{ menuOptions: { shouldForwardArgs: true }, telemetrySource: 'sessionsList.pinnedCanvas' },
		));

		return { container, icon, collapsed: observableValue(this, false), label, description, count, countLabel, keybindingHint, keybindingLabel, toolbarContainer, toolbar, chevron, contextKeyService, elementDisposables, disposables, getPinnedCanvasToolbar };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionSectionTemplate): void {
		const element = node.element;
		if (!isSessionSection(element)) {
			return;
		}
		this.renderSection(element, node.collapsible, node.collapsed, template);
	}

	renderShortcut(element: ISessionSection, template: ISessionSectionTemplate): void {
		const row = template.container.closest('.monaco-list-row');
		row?.classList.add('session-list-shortcut-row');
		this.renderSection(element, element.navigationCollapsed !== undefined, element.navigationCollapsed ?? false, template);
		if (element.navigationCollapsed !== undefined) {
			row?.setAttribute('role', 'button');
			row?.setAttribute('aria-expanded', String(!element.navigationCollapsed));
		} else {
			row?.removeAttribute('aria-expanded');
		}
	}

	private renderSection(element: ISessionSection, collapsible: boolean, collapsed: boolean, template: ISessionSectionTemplate): void {
		template.elementDisposables.clear();
		template.icon.style.color = '';
		this.renderedSections.set(template, element);
		const row = template.container.closest('.monaco-list-row');
		row?.classList.toggle('sessions-disclosure-row', collapsible);
		row?.classList.toggle(SESSION_SPACED_HEADER_CLASS, this.isSpacedHeader(element));
		const groupDepth = this.getGroupDepth(element);
		setSessionGroupDepth(template.container, groupDepth);
		template.container.classList.remove(SESSION_HEADER_DROP_TARGET_CLASS);
		template.container.classList.remove('session-section-shortcut');
		template.container.classList.remove('session-section-new-session');
		template.container.classList.remove('session-section-customizations');
		template.container.classList.remove('session-section-pinned-canvas', 'pending', 'unavailable');
		template.container.classList.remove('active');
		template.container.closest('.monaco-list-row')?.removeAttribute('aria-current');
		template.description.textContent = '';
		template.keybindingHint.classList.remove('visible');
		template.keybindingLabel.set(undefined);
		const shortcut = isShortcutSection(element.id);
		template.toolbarContainer.style.display = shortcut || element.pendingItems ? 'none' : '';
		if (shortcut) {
			template.container.classList.add('session-section-shortcut');
			template.toolbar.context = undefined;
		} else {
			renderSessionHeaderToolbar(template, element, this.select);
		}
		if (element.id.startsWith('workspace:')) {
			template.elementDisposables.add(markOnboardingTarget(template.container, getWorkspaceSectionOnboardingTargetId(element.id)));
		}
		if (element.id === NEW_SESSION_SECTION_ID) {
			template.container.classList.add('session-section-new-session');
			template.elementDisposables.add(markOnboardingTarget(template.container, 'sessions.newSession.button', {
				onDidActivate: this.onboardingOptions.onDidActivateNewSession,
				focusTarget: this.onboardingOptions.getNewSessionFocusTarget?.(),
			}));
			template.keybindingHint.classList.add('visible');
			const updateKeybinding = () => template.keybindingLabel.set(this.keybindingService.lookupKeybinding(NEW_SESSION_ACTION_ID, this.contextKeyService));
			updateKeybinding();
			template.elementDisposables.add(this.keybindingService.onDidUpdateKeybindings(updateKeybinding));
		}
		if (element.id === CUSTOMIZATIONS_SECTION_ID) {
			template.container.classList.add('session-section-customizations');
			const hover = this.instantiationService.createInstance(ChatCustomizationsHover);
			const hoverDelegate = getDefaultHoverDelegate('element');
			template.elementDisposables.add(this.hoverService.setupManagedHover(
				{
					placement: 'element',
					get delay() { return hoverDelegate.delay; },
					showHover: (options, focus) => hoverDelegate.showHover({
						...options,
						additionalClasses: [...options.additionalClasses ?? [], 'sessions-list-hover'],
						position: { ...options.position, hoverPosition: HoverPosition.RIGHT },
						appearance: { ...options.appearance, showPointer: true },
					}, focus),
				},
				template.container,
				() => hover.getManagedContent(this.customizationMigrationsAvailable.get()
					? localize('customizationsMigrationHover', "Some customizations need an update to keep working.")
					: this.customizationsBadge.get()),
				hover.getHoverOptions('sessionsHeader'),
			));
			template.elementDisposables.add(autorun(reader => {
				const active = this.customizationsActive.read(reader);
				template.container.classList.toggle('active', active);
				const row = template.container.closest('.monaco-list-row');
				if (active) {
					row?.setAttribute('aria-current', 'page');
				} else {
					row?.removeAttribute('aria-current');
				}
			}));
		}

		this.updateChevron(template, collapsible, collapsed, this.isMutedHeader(element));

		if (element.id === AUTOMATIONS_SECTION_ID) {
			template.elementDisposables.add(markOnboardingTarget(template.container, 'sessions.automations.entry'));
			DOM.clearNode(template.icon);
			template.icon.style.display = '';
			template.elementDisposables.add(autorun(reader => {
				const activeCustomView = this.customViewService.activeCustomView.read(reader);
				template.container.classList.toggle('active', activeCustomView?.id === AUTOMATIONS_CUSTOM_VIEW_ID && !this.customizationsActive.read(reader));
			}));
			const statusIcon = template.elementDisposables.add(this.instantiationService.createInstance(SessionStatusIcon, template.icon));
			template.elementDisposables.add(autorun(reader => {
				const automationStatus = this.automationStatus.read(reader);
				if (automationStatus === SessionStatus.NeedsInput) {
					template.icon.className = 'session-section-icon';
					statusIcon.setStatus(SessionStatus.NeedsInput, true, false);
				} else if (automationStatus === SessionStatus.InProgress) {
					template.icon.className = 'session-section-icon';
					statusIcon.setStatus(SessionStatus.InProgress, true, false);
				} else if (automationStatus === SessionStatus.Completed) {
					template.icon.className = 'session-section-icon';
					statusIcon.setStatus(SessionStatus.Completed, false, false);
				} else {
					statusIcon.reset();
					template.icon.className = `session-section-icon ${ThemeIcon.asClassName(Codicon.calendar)}`;
				}
			}));
		} else if (element.workspace) {
			// A workspace's section: the icon and color of its workspace file; a folder that is no workspace shows as a folder
			const isFolder = !element.workspace.known && !!element.workspace.folder;
			renderSessionHeaderIcon(
				template,
				element.sessions,
				isFolder ? Codicon.folder : getSessionWorkspaceIcon(element.workspace.icon),
				this.showUnreadInCollapsedSections,
				this.sessionsWithFailingCI,
				this.headerStatusTrigger,
				this.instantiationService,
				undefined,
				element.workspace.color,
				this.rowConfig,
			);
		} else if (!element.pinnedCanvas) {
			const defaultIcon = getSessionSectionIcon(element.id);
			const appearance = isSessionGroupingSection(element.id) ? this.getAppearance(element.id) : undefined;
			const { icon, emoji } = getSessionHeaderIcon(appearance?.icon, appearance ? defaultIcon ?? Codicon.folder : defaultIcon);
			renderSessionHeaderIcon(
				template,
				element.summarySessions ?? element.sessions,
				icon,
				this.showUnreadInCollapsedSections,
				this.sessionsWithFailingCI,
				this.headerStatusTrigger,
				this.instantiationService,
				element.id === CUSTOMIZATIONS_SECTION_ID ? this.customizationsIcon : undefined,
				// A chosen color tints the label even with an emoji; the default icon's color does not
				appearance?.color ?? (emoji ? undefined : defaultIcon?.color?.id),
				!shortcut && element.id !== 'archived' && element.id !== CANVASES_SECTION_ID ? this.rowConfig : undefined,
				emoji,
			);
		}

		if (!shortcut && !element.pinnedCanvas && element.id !== 'archived' && element.id !== CANVASES_SECTION_ID && element.id !== AUTOMATIONS_SECTION_ID) {
			registerNestedHeaderHover(template, element, element.summarySessions ?? element.sessions, this.rowConfig, this.instantiationService, this.hoverService);
		}

		template.label.textContent = element.label;
		template.countLabel.style.display = '';
		if (this.hideSectionCount && !element.pendingItems && !sessionInboxSections.some(id => id === element.id) || shortcut || element.id === CANVASES_SECTION_ID) {
			template.countLabel.textContent = '';
			template.count.style.display = 'none';
		} else {
			template.countLabel.textContent = String(element.pendingItems?.length ?? (element.summarySessions ?? element.sessions).length);
			template.count.style.display = '';
		}
		if (element.pinnedCanvas) {
			this.renderPinnedCanvas(element.pinnedCanvas, template);
		}

		// Set context key for section type so toolbar actions can use when clauses
		const sectionType = getSessionSectionType(element.id);
		SessionSectionTypeContext.bindTo(template.contextKeyService).set(sectionType);
		// The grouping's styles tell the fixed sections apart, such as Chats
		template.container.dataset.sectionType = sectionType;
		SessionSectionHasSessionsContext.bindTo(template.contextKeyService).set(element.sessions.length > 0);
		const hasGitHubRepository = SessionSectionHasGitHubRepositoryContext.bindTo(template.contextKeyService);
		const hasNonCloudRepository = SessionSectionHasNonCloudRepositoryContext.bindTo(template.contextKeyService);
		template.elementDisposables.add(autorun(reader => {
			let hasGitHub = false;
			let hasNonCloudWorkspace = false;
			for (const session of element.sessions) {
				for (const folder of session.workspace.read(reader)?.folders ?? []) {
					// Reading `gitHubInfo` keeps the session's live pull request models alive, so stop once one repository is found.
					if (!hasGitHub && folder.gitRepository?.gitHubInfo.read(reader) !== undefined) {
						hasGitHub = true;
					}
					hasNonCloudWorkspace ||= folder.root.scheme !== GITHUB_REMOTE_FILE_SCHEME;
				}
				if (hasGitHub && hasNonCloudWorkspace) {
					break;
				}
			}
			hasGitHubRepository.set(hasGitHub);
			hasNonCloudRepository.set(hasNonCloudWorkspace);
		}));
	}

	/** Updates the leading icon and chevron when the tree toggles a section without re-rendering it. */
	updateCollapseState(element: ISessionSection, collapsible: boolean, collapsed: boolean): void {
		for (const [template, renderedElement] of this.renderedSections) {
			if (renderedElement === element) {
				this.updateChevron(template, collapsible, collapsed, this.isMutedHeader(element));
			}
		}
	}

	setDropTarget(sectionId: string, active: boolean): void {
		for (const [template, element] of this.renderedSections) {
			if (element.id === sectionId) {
				template.container.classList.toggle(SESSION_HEADER_DROP_TARGET_CLASS, active);
			}
		}
	}

	private renderPinnedCanvas(entry: IPinnedCanvas, template: ISessionSectionTemplate): void {
		template.container.classList.add('session-section-pinned-canvas');
		template.getPinnedCanvasToolbar().context = entry.id;
		DOM.clearNode(template.icon);
		template.icon.style.display = '';
		template.elementDisposables.add(autorun(reader => {
			const state = entry.state.read(reader);
			template.icon.className = `session-section-icon ${ThemeIcon.asClassName(state === PinnedCanvasState.Unavailable ? Codicon.circleSlash : Codicon.preview)}`;
			template.container.classList.toggle('pending', state === PinnedCanvasState.Pending);
			template.container.classList.toggle('unavailable', state === PinnedCanvasState.Unavailable);
			template.label.textContent = entry.title.read(reader);
			template.description.textContent = entry.chatTitle.read(reader) ?? '';
		}));
		template.elementDisposables.add(autorun(reader => {
			const active = this.isPinnedCanvasActive(entry, reader);
			template.container.classList.toggle('active', active);
			const row = template.container.closest('.monaco-list-row');
			if (active) {
				row?.setAttribute('aria-current', 'page');
			} else {
				row?.removeAttribute('aria-current');
			}
		}));
		template.elementDisposables.add(this.hoverService.setupDelayedHover(template.container, () => withSessionsListHoverPresentation({
			content: getPinnedCanvasDescription(entry, undefined),
		})));
	}

	private updateChevron(template: ISessionSectionTemplate, collapsible: boolean, collapsed: boolean, compact: boolean): void {
		template.collapsed.set(collapsible && collapsed, undefined);
		template.chevron.className = 'session-section-chevron';
		if (collapsible) {
			template.chevron.classList.add('collapsible');
			const icon = compact
				? collapsed ? Codicon.chevronRightCompact : Codicon.chevronDownCompact
				: collapsed ? Codicon.chevronRight : Codicon.chevronDown;
			template.chevron.classList.add(...ThemeIcon.asClassNameArray(icon));
		}
	}

	disposeElement(_node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionSectionTemplate): void {
		template.elementDisposables.clear();
		this.renderedSections.delete(template);
	}

	disposeShortcut(_element: ISessionSection, template: ISessionSectionTemplate): void {
		template.elementDisposables.clear();
		this.renderedSections.delete(template);
	}

	disposeTemplate(template: ISessionSectionTemplate): void {
		this.renderedSections.delete(template);
		template.disposables.dispose();
	}
}

export class SessionShortcutListDelegate implements IListVirtualDelegate<ISessionSection> {
	getHeight(): number {
		return SESSION_SHORTCUT_ROW_HEIGHT;
	}

	getTemplateId(): string {
		return SESSION_SHORTCUT_SECTION_TEMPLATE_ID;
	}
}

export class SessionShortcutListRenderer implements IListRenderer<ISessionSection, ISessionSectionTemplate> {
	readonly templateId = SESSION_SHORTCUT_SECTION_TEMPLATE_ID;

	constructor(private readonly renderer: SessionSectionRenderer) { }

	renderTemplate(container: HTMLElement): ISessionSectionTemplate {
		return this.renderer.renderTemplate(container);
	}

	renderElement(element: ISessionSection, _index: number, template: ISessionSectionTemplate): void {
		this.renderer.renderShortcut(element, template);
	}

	disposeElement(element: ISessionSection, _index: number, template: ISessionSectionTemplate): void {
		this.renderer.disposeShortcut(element, template);
	}

	disposeTemplate(template: ISessionSectionTemplate): void {
		this.renderer.disposeTemplate(template);
	}
}

//#endregion

//#region Session Group Renderer

interface ISessionGroupTemplate extends ISessionHeaderTemplate {
	readonly container: HTMLElement;
	readonly labelContainer: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly description: HTMLElement;
	readonly inputContainer: HTMLElement;
	readonly chevron: HTMLElement;
	readonly contextKeyService: IContextKeyService;
	readonly disposables: DisposableStore;
}

/**
 * Callbacks the group renderer uses to commit or cancel inline renaming.
 */
interface ISessionGroupRendererDelegate {
	commitEdit(group: ISessionGroup, name: string, restoreListFocus: boolean): void;
	cancelEdit(group: ISessionGroup): void;
	select(element: ISessionGroupItem, event: MouseEvent): void;
	toggleCollapsed(element: ISessionGroupItem): void;
}

export class SessionGroupRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionGroupTemplate> {
	static readonly TEMPLATE_ID = 'session-group';
	readonly templateId = SessionGroupRenderer.TEMPLATE_ID;
	readonly rowClassName = 'session-list-section-row';

	/** Keyed by template because sticky scroll renders a second copy of a header while its tree row stays rendered. */
	private readonly renderedGroups = new Map<ISessionGroupTemplate, ISessionGroupItem>();
	private renameState: (IInlineRenameValueState & { readonly groupId: string }) | undefined;

	constructor(
		private readonly delegate: ISessionGroupRendererDelegate,
		private readonly showUnreadInCollapsedSections: IObservable<boolean>,
		private readonly sessionsWithFailingCI: IObservable<ReadonlySet<string>>,
		private readonly headerStatusTrigger: ISessionHeaderStatusTrigger,
		private readonly instantiationService: IInstantiationService,
		private readonly contextKeyService: IContextKeyService,
		private readonly configurationService: IConfigurationService,
		private readonly hoverService: IHoverService,
		private readonly rowConfig?: ISessionRowConfig,
	) { }

	renderTemplate(container: HTMLElement): ISessionGroupTemplate {
		const disposables = new DisposableStore();

		container.classList.add('session-section', 'session-group');
		const chevron = DOM.append(container, $('span.session-section-chevron'));
		chevron.setAttribute('aria-hidden', 'true');
		const icon = DOM.append(container, $('span.session-section-icon'));
		icon.setAttribute('aria-hidden', 'true');
		const labelContainer = DOM.append(container, $('.session-section-label-container.session-group-labels'));
		const label = DOM.append(labelContainer, $('span.session-section-label'));
		const description = DOM.append(labelContainer, $('span.session-group-description'));
		const inputContainer = DOM.append(container, $('.session-group-input'));
		const toolbarContainer = DOM.append(container, $('.session-section-toolbar'));
		const contextKeyService = disposables.add(this.contextKeyService.createScoped(container));
		const scopedInstantiationService = disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const toolbar = disposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, toolbarContainer, SessionGroupToolbarMenuId, {
			menuOptions: { shouldForwardArgs: true },
			telemetrySource: 'sessionsList.group',
			actionViewItemProvider: createSessionActionViewItemProvider(scopedInstantiationService, this.configurationService, context => {
				const group = context as ISessionGroupItem | undefined;
				return !!group && !group.comparison?.launching && group.subtreeSessions.length > 0 && group.subtreeSessions.every(session => session.isArchived.get());
			}),
		}));

		return { container, icon, collapsed: observableValue(this, false), labelContainer, label, description, inputContainer, toolbarContainer, toolbar, chevron, contextKeyService, disposables, elementDisposables: disposables.add(new DisposableStore()) };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionGroupTemplate): void {
		const element = node.element;
		if (!isSessionGroupItem(element)) {
			return;
		}
		template.container.closest('.monaco-list-row')?.classList.toggle('sessions-disclosure-row', node.collapsible);
		template.elementDisposables.clear();
		renderSessionHeaderToolbar(template, element, this.delegate.select);
		this.renderedGroups.set(template, element);
		template.container.classList.remove(SESSION_HEADER_DROP_TARGET_CLASS);
		setSessionGroupDepth(template.container, element.depth);

		const isComparison = element.comparison !== undefined;
		template.container.classList.toggle('session-comparison-group', isComparison);
		const { icon: groupIcon, emoji } = isComparison ? { icon: Codicon.layers, emoji: undefined } : getSessionHeaderIcon(element.group.icon, Codicon.folderLibrary);
		template.label.textContent = element.comparison?.title ?? element.group.name;
		const comparison = element.comparison;
		if (comparison) {
			template.elementDisposables.add(autorun(reader => {
				template.description.textContent = comparison.summary(reader);
			}));
			template.elementDisposables.add(this.hoverService.setupDelayedHover(template.container, () => withSessionsListHoverPresentation({
				content: comparison.configuration,
			}), { groupId: 'sessions-list' }));
		} else {
			template.description.textContent = '';
		}
		template.description.classList.toggle('visible', isComparison);
		this.updateChevron(template, node.collapsible, node.collapsed);
		// A group's color is a theme color or, as the Workspace editor picks it, a custom one
		renderSessionHeaderIcon(template, element.subtreeSessions, groupIcon, this.showUnreadInCollapsedSections, this.sessionsWithFailingCI, this.headerStatusTrigger, this.instantiationService, undefined, isComparison ? undefined : element.group.color, isComparison ? undefined : this.rowConfig, emoji);
		if (!isComparison) {
			registerNestedHeaderHover(template, element, element.subtreeSessions, this.rowConfig, this.instantiationService, this.hoverService);
		}
		if (isComparison) {
			for (const eventType of ['pointerdown', 'pointerup', 'click', 'dblclick'] as const) {
				template.elementDisposables.add(DOM.addDisposableListener(template.chevron, eventType, event => {
					event.preventDefault();
					event.stopPropagation();
					if (eventType === 'click') {
						this.delegate.toggleCollapsed(element);
					}
				}));
			}
			template.elementDisposables.add(Gesture.ignoreTarget(template.chevron));
		}
		SessionGroupHasVisibleSessionsContext.bindTo(template.contextKeyService).set(element.subtreeSessions.length > 0 && comparison?.launching !== true);
		SessionGroupIsEmptyContext.bindTo(template.contextKeyService).set(element.isEmpty);
		SessionGroupIsComparisonContext.bindTo(template.contextKeyService).set(isComparison);

		template.container.classList.toggle('session-group-editing', element.editing);
		if (element.editing) {
			this.renderInput(element, template);
		} else {
			if (this.renameState?.groupId === element.group.id) {
				this.renameState = undefined;
			}
			template.inputContainer.style.display = 'none';
			template.labelContainer.style.display = '';
		}
	}

	private renderInput(element: ISessionGroupItem, template: ISessionGroupTemplate): void {
		template.labelContainer.style.display = 'none';
		template.inputContainer.style.display = '';

		if (this.renameState?.groupId !== element.group.id) {
			this.renameState = { groupId: element.group.id, initialValue: element.group.name, value: element.group.name };
		}
		const input = createInlineRenameInputBox(template.inputContainer, undefined, this.renameState, {
			inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize('sessionGroupName', "Group name"),
		}, template.elementDisposables);

		let done = false;
		const commit = (restoreListFocus: boolean) => {
			if (done) {
				return;
			}
			done = true;
			this.renameState = undefined;
			this.delegate.commitEdit(element.group, input.value.trim(), restoreListFocus);
		};
		const cancel = () => {
			if (done) {
				return;
			}
			done = true;
			this.renameState = undefined;
			this.delegate.cancelEdit(element.group);
		};

		template.elementDisposables.add(DOM.addStandardDisposableListener(input.inputElement, DOM.EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.Enter)) {
				e.preventDefault();
				e.stopPropagation();
				commit(true);
			} else if (e.equals(KeyCode.Escape)) {
				e.preventDefault();
				e.stopPropagation();
				cancel();
			}
		}));
		template.elementDisposables.add(DOM.addDisposableListener(input.inputElement, DOM.EventType.BLUR, () => commit(false)));
	}

	/** Forwarded from the owning list when the group's collapse state toggles. */
	updateCollapseState(element: ISessionGroupItem, collapsed: boolean): void {
		for (const [template, renderedElement] of this.renderedGroups) {
			if (renderedElement === element) {
				this.updateChevron(template, true, collapsed);
			}
		}
	}

	setDropTarget(groupId: string, active: boolean): void {
		for (const [template, element] of this.renderedGroups) {
			if (element.group.id === groupId) {
				template.container.classList.toggle(SESSION_HEADER_DROP_TARGET_CLASS, active);
			}
		}
	}

	private updateChevron(template: ISessionGroupTemplate, collapsible: boolean, collapsed: boolean): void {
		template.collapsed.set(collapsible && collapsed, undefined);
		template.chevron.className = 'session-section-chevron';
		if (collapsible) {
			template.chevron.classList.add('collapsible');
			const icon = collapsed ? Codicon.chevronRight : Codicon.chevronDown;
			template.chevron.classList.add(...ThemeIcon.asClassNameArray(icon));
		}
	}

	disposeElement(_node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionGroupTemplate): void {
		this.renderedGroups.delete(template);
		template.elementDisposables.clear();
	}

	disposeTemplate(template: ISessionGroupTemplate): void {
		this.renderedGroups.delete(template);
		template.disposables.dispose();
	}
}

//#endregion

//#region Show More Renderer

function getSessionShowMoreLabel(element: ISessionShowMore): string {
	if (element.quiet) {
		return element.mode === 'less'
			? localize('foldQuietCompact', "Fold {0} quiet", element.remainingCount)
			: localize('quietCompact', "{0} quiet", element.remainingCount);
	}
	if (element.mode === 'less') {
		return element.kind === 'folders'
			? localize('showLessWorkspacesCompact', "Show fewer workspaces")
			: element.kind === 'repositories'
				? localize('showLessRepositoriesCompact', "Show fewer repositories")
				: element.kind === 'environments'
					? localize('showLessEnvironmentsCompact', "Show fewer environments")
					: localize('showLessCompact', "Show less");
	}
	return element.kind === 'folders'
		? element.remainingCount === 1
			? localize('showMoreWorkspaceCompact', "+{0} more workspace", element.remainingCount)
			: localize('showMoreWorkspacesCompact', "+{0} more workspaces", element.remainingCount)
		: element.kind === 'repositories'
			? element.remainingCount === 1
				? localize('showMoreRepositoryCompact', "+{0} more repository", element.remainingCount)
				: localize('showMoreRepositoriesCompact', "+{0} more repositories", element.remainingCount)
			: element.kind === 'environments'
				? element.remainingCount === 1
					? localize('showMoreEnvironmentCompact', "+{0} more environment", element.remainingCount)
					: localize('showMoreEnvironmentsCompact', "+{0} more environments", element.remainingCount)
				: localize('showMoreCompact', "+{0} more", element.remainingCount);
}

export class SessionShowMoreRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, HTMLElement> {
	static readonly TEMPLATE_ID = 'session-show-more';
	readonly templateId = SessionShowMoreRenderer.TEMPLATE_ID;
	readonly rowClassName = 'session-list-inset-row';

	constructor(
		/** How many groups deep the custom group whose rows include a show more row is nested; the row steps in by that many levels. */
		private readonly getGroupDepth: (element: ISessionShowMore) => number = () => 0,
	) { }

	renderTemplate(container: HTMLElement): HTMLElement {
		container.classList.add('session-show-more');
		return DOM.append(container, $('span.session-show-more-label'));
	}

	renderElement(node: ITreeNode<SessionListItem | null, FuzzyScore>, _index: number, template: HTMLElement): void {
		const element = node.element;
		if (!element || !isSessionShowMore(element)) {
			return;
		}
		const container = template.parentElement;
		if (container) {
			setSessionGroupDepth(container, this.getGroupDepth(element));
		}
		container?.classList.toggle('session-show-more-folders', element.kind !== 'sessions');
		template.textContent = getSessionShowMoreLabel(element);
	}

	disposeTemplate(_template: HTMLElement): void { }
}

interface ISessionPlaceholderTemplate {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	readonly hover: MutableDisposable<IDisposable>;
}

export class SessionPlaceholderRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionPlaceholderTemplate> {
	static readonly TEMPLATE_ID = 'session-placeholder';
	readonly templateId = SessionPlaceholderRenderer.TEMPLATE_ID;

	constructor(
		private readonly hoverService: IHoverService,
		/** How many groups deep the custom group whose rows include a placeholder row is nested; the row steps in by that many levels. */
		private readonly getGroupDepth: (element: ISessionPlaceholder) => number = () => 0,
	) { }

	renderTemplate(container: HTMLElement): ISessionPlaceholderTemplate {
		container.classList.add('session-placeholder');
		const label = DOM.append(container, $('span.session-placeholder-label'));
		return { container, label, hover: new MutableDisposable() };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionPlaceholderTemplate): void {
		const element = node.element;
		if (!isSessionPlaceholder(element)) {
			return;
		}
		setSessionGroupDepth(template.container, this.getGroupDepth(element));
		template.label.textContent = element.label;
		template.hover.value = element.hover
			? this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), template.label, element.hover)
			: undefined;
	}

	disposeTemplate(template: ISessionPlaceholderTemplate): void {
		template.hover.dispose();
	}
}

interface ISessionNotificationTemplate {
	readonly container: HTMLElement;
	readonly notification: MutableDisposable<ViewNotification>;
}

interface ISessionNotificationFocus {
	readonly sectionId: string;
	readonly id: string | undefined;
	readonly action: ViewNotificationActionKind;
}

export class SessionNotificationRenderer implements ITreeRenderer<SessionListItem, FuzzyScore, ISessionNotificationTemplate> {
	static readonly TEMPLATE_ID = 'session-notification';
	readonly templateId = SessionNotificationRenderer.TEMPLATE_ID;
	readonly rowClassName = 'session-notification-row';
	private readonly rendered = new Map<ISessionNotificationTemplate, ISessionPlaceholder>();

	constructor(
		private readonly instantiationService: IInstantiationService,
		private readonly runCommand: (id: string) => Promise<void>,
		private readonly restoreFocus: () => void,
	) { }

	renderTemplate(container: HTMLElement): ISessionNotificationTemplate {
		container.classList.add('session-notification');
		return { container: DOM.append(container, $('.session-notification-content')), notification: new MutableDisposable() };
	}

	renderElement(node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionNotificationTemplate): void {
		const element = node.element;
		if (!isSessionPlaceholder(element) || !element.notification || template.notification.value) {
			return;
		}
		this.rendered.set(template, element);
		const { action, dismiss } = element.notification;
		template.notification.value = this.instantiationService.createInstance(ViewNotification, template.container, {
			message: element.label,
			severity: Severity.Info,
			action: { label: action.label, run: () => this.runCommand(action.id) },
			dismiss: { label: dismiss.label, run: () => this.runCommand(dismiss.id) },
		});
	}

	disposeElement(_node: ITreeNode<SessionListItem, FuzzyScore>, _index: number, template: ISessionNotificationTemplate): void {
		const hadFocus = template.container.contains(DOM.getWindow(template.container).document.activeElement);
		this.rendered.delete(template);
		template.notification.clear();
		if (hadFocus) {
			this.restoreFocus();
		}
	}

	disposeTemplate(template: ISessionNotificationTemplate): void {
		this.rendered.delete(template);
		template.notification.dispose();
	}

	getFocusedAction(): ISessionNotificationFocus | undefined {
		for (const [template, element] of this.rendered) {
			const action = template.notification.value?.getFocusedAction();
			if (action) {
				return { sectionId: element.sectionId, id: element.id, action };
			}
		}
		return undefined;
	}

	focusAction(focus: ISessionNotificationFocus): void {
		for (const [template, element] of this.rendered) {
			if (element.sectionId === focus.sectionId && element.id === focus.id) {
				template.notification.value?.focusAction(focus.action);
				return;
			}
		}
	}
}

//#region Accessibility

export interface ISessionsAccessibilityProviderOptions {
	readonly widgetAriaLabel?: string;
	readonly customizationsCount?: IObservable<number>;
	readonly customizationMigrationsAvailable?: IObservable<boolean>;
	/** Describes why the Customizations entry shows a badge, if it does. */
	readonly customizationsBadge?: IObservable<string | undefined>;
	readonly newSessionKeybindingAriaLabel?: IObservable<string | undefined>;
	readonly showUnreadInCollapsedSections?: IObservable<boolean>;
	readonly sessionsWithFailingCI?: IObservable<ReadonlySet<string>>;
	/** The harness label of a nested chat whose harness differs from its session's. */
	readonly getChatHarnessLabel?: (session: ISession, chat: IChat, reader: IReader | undefined) => string | undefined;
}

/** Fires every minute while it has listeners. */
const onDidPassMinute: Event<void> = listener => {
	const timer = new IntervalTimer();
	timer.cancelAndSet(() => listener(), 60_000);
	return timer;
};

export class SessionsAccessibilityProvider {
	/** Signals every minute while a label reads it, so the times that labels read out stay as fresh as the times that rows show. */
	private readonly minute = observableSignalFromEvent(this, onDidPassMinute);

	constructor(
		private readonly rowConfig: ISessionRowConfig,
		private readonly automationStatus: IObservable<SessionStatus | undefined> | undefined,
		private readonly options: ISessionsAccessibilityProviderOptions | undefined,
		@IChatSessionAttentionService private readonly attentionService: IChatSessionAttentionService,
	) { }

	getWidgetAriaLabel(): string {
		return this.options?.widgetAriaLabel ?? localize('sessionsList', "Sessions");
	}

	getAriaLabel(element: SessionListItem): string | IObservable<string> | null {
		if (isPendingSessionItem(element)) {
			return getPendingSessionAriaLabel(element);
		}
		if (isSessionChatItem(element)) {
			const attentionSignal = attentionChanged(this, this.attentionService, () => [element.chat.resource]);
			return derived(this, reader => {
				attentionSignal.read(reader);
				const title = this.rowConfig.getComparisonAttemptLabel?.(element.session, element.chat) ?? getChatTitle(element.chat, reader);
				const chatStatus = element.chat.status.read(reader);
				const updatedAt = chatStatus === SessionStatus.InProgress ? undefined : element.chat.updatedAt.read(reader);
				if (updatedAt) {
					this.minute.read(reader);
				}
				const nestedEnabled = !!this.rowConfig.nestedStatus?.enabled.read(reader);
				const status = nestedEnabled && chatStatus !== SessionStatus.Untitled && !element.chat.isArchived.read(reader)
					? getNestedStatusCategoryName(getChatStatusCategory(element.chat, reader, this.rowConfig.nestedStatus?.failingCIChatResources.read(reader)))
					: getSessionConversationStatusAriaLabel(chatStatus);
				const chatDescription = element.chat.description.read(reader);
				const statusMessage = getSessionStatusMessage(chatStatus, chatDescription);
				const folderLabel = getChatWorkspaceBadgeLabel(element.session.workspace.read(reader), element.chat.workspace.read(reader));
				let label = updatedAt
					? folderLabel
						? localize('sessionChatItemFolderAria', "{0}, chat in folder {1}, updated {2}, {3}", title, folderLabel, fromNow(updatedAt, true), status)
						: localize('sessionChatItemAria', "{0}, chat, updated {1}, {2}", title, fromNow(updatedAt, true), status)
					: folderLabel
						? localize('sessionChatItemFolderWithoutTimeAria', "{0}, chat in folder {1}, {2}", title, folderLabel, status)
						: localize('sessionChatItemWithoutTimeAria', "{0}, chat, {1}", title, status);
				if (statusMessage !== undefined && (chatStatus === SessionStatus.InProgress || chatDescription !== undefined)) {
					const statusMessageText = typeof statusMessage === 'string'
						? statusMessage
						: renderAsPlaintext(statusMessage, { omitMarkdownSyntax: true });
					label = localize('sessionChatItemStatusMessageAria', "{0}, {1}", label, statusMessageText);
				}
				const diffStats = chatStatus === SessionStatus.InProgress || chatStatus === SessionStatus.NeedsInput ? undefined : getChatListDiffStats(element.chat, reader);
				if (diffStats) {
					label = localize('sessionChatItemChangesAria', "{0}, {1} lines added, {2} lines removed", label, diffStats.insertions, diffStats.deletions);
				}
				const harnessLabel = this.options?.getChatHarnessLabel?.(element.session, element.chat, reader);
				if (harnessLabel) {
					label = localize('sessionChatItemHarnessAria', "{0}, uses harness {1}", label, harnessLabel);
				}
				if (this.rowConfig.scheduledRequests?.read(reader).get(getComparisonKey(element.chat.resource))?.length) {
					label = localize('scheduledSessionAria', "{0}, has scheduled messages", label);
				}
				const attention = this.attentionService.getAttention(element.chat.resource);
				if (attention) {
					label = localize('sessionChatAttentionAria', "{0}, suggested action: {1}", label, attention.tooltip);
				}
				const isArchived = element.chat.isArchived.read(reader);
				const readLabel = !nestedEnabled && !isArchived && !element.chat.isRead.read(reader)
					? localize('sessionChatItemUnreadAria', "{0}, unread", label)
					: label;
				const stateLabel = isArchived
					? localize('sessionChatItemArchivedAria', "{0}, archived", label)
					: readLabel;
				if (!element.standalone) {
					return stateLabel;
				}
				const standaloneLabel = localize('sessionChatItemStandaloneAria', "{0}, in session {1}", stateLabel, element.session.title.read(reader));
				const searchHint = this.rowConfig.getSearchHint?.(element, folderLabel ? [folderLabel] : []);
				return searchHint
					? localize('sessionChatItemSearchHintAria', "{0}, matches {1}", standaloneLabel, getSearchHintAriaLabel(searchHint))
					: standaloneLabel;
			});
		}
		if (isSessionGroupItem(element)) {
			return element.comparison
				? derived(this, reader => localize('comparisonGroupAria', "{0}, {1}, {2}", element.comparison!.title, element.comparison!.summary(reader), element.comparison!.configuration))
				: this.getSectionAriaLabel(element.group.name, element.subtreeSessions);
		}
		if (isSessionSection(element)) {
			if (element.pendingItems) {
				return localize('pendingSessionSectionAria', "{0}, {1}", element.label, element.pendingItems.length);
			}
			if (element.id === NEW_SESSION_SECTION_ID) {
				return derived(this, reader => {
					const keybindingAriaLabel = this.options?.newSessionKeybindingAriaLabel?.read(reader);
					return keybindingAriaLabel
						? localize('newSessionAria', "New Session ({0})", keybindingAriaLabel)
						: localize('newSessionAriaWithoutKeybinding', "New Session");
				});
			}
			if (element.id === AUTOMATIONS_SECTION_ID) {
				return derived(this, reader => {
					let label = element.label;
					switch (this.automationStatus?.read(reader)) {
						case SessionStatus.NeedsInput:
							label = localize('automationsNeedsInputAria', "{0}, run needs attention", element.label);
							break;
						case SessionStatus.InProgress:
							label = localize('automationsActiveAria', "{0}, run in progress", element.label);
							break;
						case SessionStatus.Completed:
							label = localize('automationsUnreadRunAria', "{0}, unread run", element.label);
							break;
					}
					return label;
				});
			}
			if (element.id === CUSTOMIZATIONS_SECTION_ID) {
				return derived(this, reader => {
					const count = this.options?.customizationsCount?.read(reader) ?? 0;
					const countLabel = count === 1
						? localize('customizationCountAria', "1 customization")
						: localize('customizationsCountAria', "{0} customizations", count);
					if (this.options?.customizationMigrationsAvailable?.read(reader)) {
						return localize('customizationsMigrationAvailableAria', "{0}, {1}, customization migrations available", element.label, countLabel);
					}
					const badge = this.options?.customizationsBadge?.read(reader);
					return badge !== undefined
						? localize('customizationsBadgeAria', "{0}, {1}, {2}", element.label, countLabel, badge)
						: localize('customizationsAria', "{0}, {1}", element.label, countLabel);
				});
			}
			const pinnedCanvas = element.pinnedCanvas;
			if (pinnedCanvas) {
				return derived(this, reader => getPinnedCanvasDescription(pinnedCanvas, reader));
			}
			if (isShortcutSection(element.id) || element.id === CANVASES_SECTION_ID) {
				return element.label;
			}
			return this.getSectionAriaLabel(element.label, element.summarySessions ?? element.sessions, element.id !== 'archived');
		}
		if (isSessionShowMore(element)) {
			if (element.quiet) {
				return element.mode === 'less'
					? localize('foldQuietAria', "Fold {0} quiet sessions", element.remainingCount)
					: localize('showQuietAria', "Show {0} quiet sessions: finished, read and untouched for a while", element.remainingCount);
			}
			if (element.mode === 'less') {
				return element.kind === 'folders'
					? localize('showLessWorkspacesAria', "Show fewer workspaces")
					: element.kind === 'repositories'
						? localize('showLessRepositoriesAria', "Show fewer repositories")
						: element.kind === 'environments'
							? localize('showLessEnvironmentsAria', "Show fewer environments")
							: localize('showLessAria', "Show fewer sessions");
			}
			return element.kind === 'folders'
				? element.remainingCount === 1
					? localize('showMoreWorkspaceAria', "Show {0} more workspace", element.remainingCount)
					: localize('showMoreWorkspacesAria', "Show {0} more workspaces", element.remainingCount)
				: element.kind === 'repositories'
					? element.remainingCount === 1
						? localize('showMoreRepositoryAria', "Show {0} more repository", element.remainingCount)
						: localize('showMoreRepositoriesAria', "Show {0} more repositories", element.remainingCount)
					: element.kind === 'environments'
						? element.remainingCount === 1
							? localize('showMoreEnvironmentAria', "Show {0} more environment", element.remainingCount)
							: localize('showMoreEnvironmentsAria', "Show {0} more environments", element.remainingCount)
						: localize('showMoreAria', "Show {0} more sessions", element.remainingCount);
		}
		if (isSessionPlaceholder(element)) {
			return element.hover
				? localize('sessionPlaceholderAria', "{0}. {1}", element.label, element.hover)
				: element.label;
		}
		const attentionSignal = attentionChanged(this, this.attentionService, () => sessionAttentionResources(element, this.rowConfig));
		return derived(this, reader => {
			attentionSignal.read(reader);
			const title = this.rowConfig.getComparisonAttemptLabel?.(element) ?? element.title.read(reader);
			const mainChat = element.mainChat.read(reader);
			const showMetadataWhileActive = this.rowConfig.showMetadataWhileActive?.(element);
			const updatedAt = getSessionRowUpdatedAt(element, mainChat, reader, this.rowConfig.grouping(), showMetadataWhileActive);
			if (updatedAt) {
				this.minute.read(reader);
			}
			let label: string;
			if (!this.rowConfig.useCompactQuickChatRows && element.isQuickChat?.read(reader)) {
				label = updatedAt ? localize('sessionItemQuickChatAria', "{0}, chat, updated {1}", title, fromNow(updatedAt, true)) : localize('sessionItemQuickChatWithoutTimeAria', "{0}, chat", title);
			} else if (element.worktreePending?.read(reader)) {
				label = updatedAt ? localize('sessionItemWorktreePendingAria', "{0}, creating worktree, updated {1}", title, fromNow(updatedAt, true)) : localize('sessionItemWorktreePendingWithoutTimeAria', "{0}, creating worktree", title);
			} else {
				label = updatedAt ? localize('sessionItemAria', "{0}, updated {1}", title, fromNow(updatedAt, true)) : title;
			}
			const collapsed = this.rowConfig.collapsedSessionIds?.read(reader).has(element.sessionId) ?? true;
			const attention = this.attentionService.getAttention(...sessionAttentionResources(element, this.rowConfig, reader));
			if (attention) {
				label = localize('sessionAttentionAria', "{0}, suggested action: {1}", label, attention.tooltip);
			}
			if (this.rowConfig.highPrioritySessionIds?.read(reader)?.has(element.sessionId)) {
				label = localize('sessionItemHighPriorityAria', "{0}, high priority", label);
			}
			if (this.rowConfig.scheduledRequests
				? this.rowConfig.scheduledRequests.read(reader).get(getComparisonKey(mainChat.resource))?.length
				: this.rowConfig.scheduledSessionResources?.read(reader).has(element.resource.toString())) {
				label = localize('scheduledSessionAria', "{0}, has scheduled messages", label);
			}
			const nestedStatus = this.rowConfig.nestedStatus;
			const nestedEnabled = !!nestedStatus?.enabled.read(reader);
			const status = getConfiguredSessionRowStatus(element, reader, this.rowConfig, collapsed);
			const rankedStatus = getSessionRowRankedStatus(element, reader, this.rowConfig);
			if (rankedStatus && rankedStatus.category !== NestedStatusCategory.Idle) {
				const statusLabel = rankedStatus.includesNested
					? getNestedStatusLabel(rankedStatus.category, rankedStatus.count)
					: getNestedStatusCategoryName(rankedStatus.category);
				label = localize('sessionItemOwnStatusAria', "{0}, {1}", label, statusLabel);
			} else if (!rankedStatus && this.rowConfig.deriveStatusFromMainChat) {
				label = localize('sessionItemStatusAria', "{0}, {1}", label, getSessionConversationStatusAriaLabel(status));
			}
			if (nestedEnabled && nestedStatus) {
				const total = nestedStatus.eligibleChats(element, reader).length;
				if (total) {
					label = total === 1
						? localize('sessionItemOneNestedAria', "{0}, 1 nested session", label)
						: localize('sessionItemNestedAria', "{0}, {1} nested sessions", label, total);
				}
			}
			// History rows show their status next to the time, so their label reads it too.
			const historyStatusMessage = (showMetadataWhileActive ? getSessionStatusMessage(status, element.description.read(reader)) : undefined)
				?? (status === SessionStatus.Completed ? this.rowConfig.getCompletedStatusMessage?.(element, reader) : undefined);
			if (historyStatusMessage) {
				label = localize('sessionItemHistoryStatusAria', "{0}, {1}", label, typeof historyStatusMessage === 'string' ? historyStatusMessage : renderAsPlaintext(historyStatusMessage, { omitMarkdownSyntax: true }));
			}
			// Prototypes: why the session needs the user, its priority and tags, which the row shows as text marks.
			const needsYou = this.rowConfig.getNeedsYouReason?.(element, reader);
			if (needsYou) {
				label = localize('sessionNeedsYouAria', "{0}, needs you: {1}", label, getSessionNeedsYouLabel(needsYou));
			}
			const tagsAndPriority = this.rowConfig.getTagsAndPriority?.(element, reader);
			if (tagsAndPriority?.priority !== undefined) {
				label = localize('sessionPriorityAria', "{0}, priority P{1}", label, tagsAndPriority.priority);
			}
			if (tagsAndPriority?.tags.length) {
				label = localize('sessionTagsAria', "{0}, tags {1}", label, tagsAndPriority.tags.join(', '));
			}
			if (tagsAndPriority?.suggestedTags?.length || tagsAndPriority?.suggestedPriority) {
				label = localize('sessionTagsSuggestedAria', "{0}, suggested by an agent", label);
			}
			const doneMark = this.rowConfig.getDoneMark?.(element, reader);
			if (doneMark) {
				label = localize('sessionDoneMarkAria', "{0}, done: {1}", label, doneMark.label);
			}
			const triage = this.rowConfig.getTriageDescription?.(element, reader);
			if (triage) {
				label = localize('sessionItemTriageAria', "{0}, {1}", label, triage);
			}
			const inboxReason = this.rowConfig.getInboxReason?.(element, reader);
			if (inboxReason) {
				label = localize('sessionItemInboxReasonAria', "{0}, {1}", label, inboxReason);
			}
			const eligible = isExternalApplicationBadgeEligible(element, reader);
			if (eligible) {
				this.rowConfig.reportExternalApplicationBadgeModeExperimentTrigger?.();
			}
			const badgeMode = this.rowConfig.externalApplicationBadgeMode?.read(reader) ?? ExternalSessionApplicationBadgeMode.Off;
			if (eligible && badgeMode !== ExternalSessionApplicationBadgeMode.Off) {
				this.rowConfig.reportExternalApplicationBadgeShowFromExperimentTrigger?.();
				label = localize('sessionItemExternalAria', "{0}, created in {1}", label, element.application.read(reader).label);
			}
			if (hasMixedChatHarnesses(element, reader)) {
				label = localize('sessionItemMixedHarnessesAria', "{0}, chats use different harnesses", label);
			}
			if (!nestedEnabled && !element.isArchived.read(reader) && !getSessionRowIsRead(element, reader, this.rowConfig.deriveStatusFromMainChat)) {
				label = localize('sessionItemUnreadAria', "{0}, unread", label);
			}
			const inputNeededMessage = getCompactInputNeededMessage(element, reader, this.rowConfig);
			if (inputNeededMessage) {
				label = localize('sessionItemInputNeededMessageAria', "{0}, {1}", label, renderAsPlaintext(inputNeededMessage, { omitMarkdownSyntax: true }));
			}
			const locationLabel = getSessionRowLocationLabel(element, reader, this.rowConfig);
			const labeledLocation = showMetadataWhileActive || (status !== SessionStatus.InProgress && status !== SessionStatus.NeedsInput)
				? locationLabel
				: undefined;
			if (labeledLocation) {
				label = localize('sessionItemWorkspaceAria', "{0}, in {1}", label, labeledLocation);
			}
			const searchHint = this.rowConfig.getSearchHint?.(element, labeledLocation ? [labeledLocation] : []);
			if (searchHint) {
				label = localize('sessionItemSearchHintAria', "{0}, matches {1}", label, getSearchHintAriaLabel(searchHint));
			}
			return label;
		});
	}

	private getSectionAriaLabel(label: string, sessions: readonly ISession[], allowNestedStatus = true): IObservable<string> {
		return derived(this, reader => {
			const nestedStatus = allowNestedStatus ? this.rowConfig.nestedStatus : undefined;
			if (nestedStatus?.enabled.read(reader)) {
				const category = getSessionsAggregateStatus(sessions, reader, nestedStatus.failingCI.read(reader), false, nestedStatus.eligibleChats);
				return category !== undefined && category !== NestedStatusCategory.Idle
					? localize('sessionSectionNestedStatusAria', "{0}, {1}, {2}", label, sessions.length, getNestedStatusCategoryName(category))
					: localize('sessionSectionAria', "{0}, {1}", label, sessions.length);
			}
			const status = this.options?.showUnreadInCollapsedSections?.read(reader) ? getSessionHeaderStatus(sessions, reader, this.options.sessionsWithFailingCI?.read(reader)) : undefined;
			switch (status) {
				case SessionHeaderStatus.NeedsInput:
					return localize('sessionSectionNeedsInputAria', "{0}, {1}, session needs attention", label, sessions.length);
				case SessionHeaderStatus.FailingCI:
					return localize('sessionSectionFailingCIAria', "{0}, {1}, session has failing CI checks", label, sessions.length);
				case SessionHeaderStatus.Unread:
					return localize('sessionSectionUnreadAria', "{0}, {1}, contains unread sessions", label, sessions.length);
				default:
					return localize('sessionSectionAria', "{0}, {1}", label, sessions.length);
			}
		});
	}
}

//#endregion
