/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../base/common/observable.js';
import type { ResolveSessionConfigResult } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IProductService } from '../../../../platform/product/common/productService.js';

export const USE_WORKTREE_SETTING = 'sessions.useWorktree';

export const SESSIONS_DRAFTS_ENABLED_SETTING = 'sessions.drafts.enabled';
export const SESSIONS_SEND_LATER_ENABLED_SETTING = 'sessions.sendLater.enabled';
export const SESSIONS_WORKSPACES_ENABLED_SETTING = 'sessions.workspaces.enabled';

/**
 * Whether the Agents window offers workspaces, following {@link SESSIONS_WORKSPACES_ENABLED_SETTING} in every quality.
 * Like the setting's registered default, they are on by default except in Stable, where an experiment can turn them on.
 * Read workspaces' enablement only through this.
 */
export function observableSessionWorkspacesEnabled(configurationService: IConfigurationService, productService: IProductService): IObservable<boolean> {
	return observableConfigValue(SESSIONS_WORKSPACES_ENABLED_SETTING, productService.quality !== 'stable', configurationService);
}

export const SESSIONS_CHAT_TABS_SETTING = 'sessions.showChatTabs';

/** How the session panes of the Agents window are sized when a pane opens, moves or closes. */
export const SESSIONS_SPLIT_SIZING_SETTING = 'sessions.splitSizing';

export const SESSIONS_DETAILS_POSITION_SETTING = 'sessions.experimental.detailsPosition';
export const SESSIONS_FLOATING_DETAILS_SETTING = 'sessions.experimental.floatingDetails';

/**
 * How opening the side pane of the desktop Agents window and showing the Sessions list make room for each other, as
 * {@link SessionsListAutoHide} describes. Earlier a boolean, which {@link toSessionsListAutoHide} still reads.
 */
export const SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING = 'sessions.sidePane.autoHideSessionsList';

/**
 * - `never`: the Sessions list and the side pane leave each other alone.
 * - `adaptive`: opening the side pane hides the Sessions list only where the chat or the side pane's editor content
 *   would otherwise lack the width, and showing the Sessions list narrows the side pane, or closes it where that is not
 *   enough.
 * - `always`: opening the side pane hides the Sessions list, and showing the Sessions list closes the side pane.
 */
export type SessionsListAutoHide = 'never' | 'adaptive' | 'always';

/** Reads a value of {@link SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING}, which earlier was `true` for `always`. */
export function toSessionsListAutoHide(value: unknown): SessionsListAutoHide {
	return value === 'adaptive' || value === 'always' ? value : value === true ? 'always' : 'never';
}

/** Whether the desktop Agents window shows tabs on the boundaries of the chat that show, hide and resize the Sessions list and the side pane. */
export const SESSIONS_LAYOUT_EDGE_TABS_SETTING = 'sessions.layoutEdgeTabs.enabled';

/**
 * Whether the side pane of the desktop Agents window moves between its two stops with Swap Chat and Side Panel Widths
 * and by double-clicking its boundary with the chat: with the layout edge tabs, or while the Sessions list auto-hides
 * for the side pane.
 */
export function isSidePaneStopSwapEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue(SESSIONS_LAYOUT_EDGE_TABS_SETTING) === true
		|| toSessionsListAutoHide(configurationService.getValue(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING)) !== 'never';
}

/** Whether side chats (`/btw`) show as tabs of the desktop Agents window's side pane instead of as chat tabs and sessions list rows. */
export const SESSIONS_SIDE_CHATS_IN_SIDE_PANE_SETTING = 'sessions.experimental.sideChatsInSidePane';

export type DetailsPosition = 'right' | 'left' | 'top' | 'bottom';

/** Whether the Session Activity Bar is shown beside the active chat in the desktop Agents window. */
export const SESSION_ACTIVITY_BAR_SETTING = 'sessions.showSessionActivityBar';

/** Whether the Session Activity Bar hosts the side panel and panel toggles in place of the title bar. */
export const SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING = 'sessions.sessionActivityBar.showLayoutActions';

/**
 * Whether the Session Activity Bar of the active chat shows in a column of its own at the right edge of the main
 * Agents window, rather than beside the chat.
 */
export const SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING = 'sessions.sessionActivityBar.fixedColumn';

/** The setting {@link SESSION_ACTIVITY_BAR_SETTING} was named before the Session Toolbar became the Session Activity Bar. */
export const LEGACY_SESSION_TOOLBAR_SETTING = 'sessions.showSessionToolbar';

export const SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING = 'sessions.list.groupExternalSessions';

export const SESSIONS_LIST_INBOX_ENABLED_SETTING = 'sessions.list.inboxEnabled';

export const SESSIONS_LIST_INBOX_TABS_SETTING = 'sessions.list.inboxTabs.enabled';

/** Whether Inbox Mode shows the workspace and environment filters above the Sessions list, whose pick then narrows Inbox. */
export const SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING = 'sessions.list.inboxWorkspacesFilter.enabled';

export const SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING = 'sessions.list.inboxAutoAdvance';

export const SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING = 'sessions.list.inboxHighPriority.enabled';

/** Whether sessions waiting for the user's permission or review list in their own section directly below Pinned. */
export const SESSIONS_LIST_NEEDS_INPUT_FIRST_SETTING = 'sessions.list.needsInputFirst.enabled';

/** Whether a decision model marks finished sessions whose last response ends in a question for the user, and raises them in Inbox. */
export const SESSIONS_LIST_NEEDS_YOU_SETTING = 'sessions.list.needsYou.enabled';

/** Whether a decision model raises finished Inbox sessions that match a priority in `~/.copilot/inbox.md`. */
export const SESSIONS_LIST_INBOX_PRIORITIES_SETTING = 'sessions.list.inboxPriorities.enabled';

/** Whether Inbox invites the user to write their priorities while `~/.copilot/inbox.md` lists none. */
export const SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING = 'sessions.list.inboxPrioritiesHint.enabled';

/** How attention priority combines with recency when Inbox rows are sorted by update time. */
export const SESSIONS_LIST_INBOX_PRIORITY_ORDER_SETTING = 'sessions.list.inboxPriorityOrder';

export const enum InboxPriorityOrder {
	/** Under Sort by Updated, a higher priority counts as a fixed amount of extra recency, so old notifications cannot outrank recent activity. */
	HeadStart = 'headStart',
	/** A higher priority always sorts first, whatever its age. */
	Strict = 'strict',
}

/** When automation sessions automatically also appear in the Sessions list. */
export const SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING = 'sessions.list.showAutomationSessions';

export const enum AutomationSessionsListMode {
	/** Every automation session is listed. */
	Always = 'always',
	/** An automation session is listed once the user sends a message in it. */
	AfterReply = 'afterReply',
	/** Automation sessions are only listed when the user shows them. */
	Never = 'never',
}

/** Whether agents get tools to read and organize the Agents window Sessions list. */
export const SESSIONS_LIST_AGENT_TOOLS_SETTING = 'sessions.list.agentTools.enabled';

/**
 * Whether the Agents window Sessions list shows each session's own status with a summary of its nested sessions' updates,
 * and, in Compact View, the status of a collapsed session or section at the row's end.
 */
export const SESSIONS_LIST_NESTED_STATUS_SETTING = 'sessions.list.nestedStatus.enabled';

export const SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING = 'sessions.list.externalApplicationBadge';

/**
 * Not nested under {@link SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING}: a setting cannot also be
 * the parent of another setting, so the configuration model would ignore the nested value.
 */
export const SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING = 'sessions.list.externalApplicationBadgeShowFrom';

export const enum ExternalSessionApplicationBadgeMode {
	Off = 'off',
	Title = 'title',
	Details = 'details',
}

export const enum SessionsChatTabsMode {
	Multiple = 'multiple',
	Single = 'single',
}

export const SESSIONS_CHAT_TABS_DEFAULT = SessionsChatTabsMode.Single;

export function isSessionConfigComplete(config: ResolveSessionConfigResult): boolean {
	return (config.schema.required ?? []).every(property => config.values[property] !== undefined);
}
