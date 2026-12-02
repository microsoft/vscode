/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable, derived, IObservable } from '../../../../base/common/observable.js';
import type { ResolveSessionConfigResult } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IProductService } from '../../../../platform/product/common/productService.js';

export const USE_WORKTREE_SETTING = 'sessions.useWorktree';

export const SESSIONS_DRAFTS_ENABLED_SETTING = 'sessions.drafts.enabled';
export const SESSIONS_SEND_LATER_ENABLED_SETTING = 'sessions.sendLater.enabled';
export const SESSIONS_WORKSPACES_ENABLED_SETTING = 'sessions.workspaces.enabled';

/**
 * Whether the Agents window offers workspaces. Workspaces are Insiders only: Stable never offers them, also when
 * {@link SESSIONS_WORKSPACES_ENABLED_SETTING}, which Stable does not register, is written into settings.json by hand.
 * Elsewhere they follow that setting. Read workspaces' enablement only through this.
 */
export function observableSessionWorkspacesEnabled(configurationService: IConfigurationService, productService: IProductService): IObservable<boolean> {
	return productService.quality === 'stable'
		? constObservable(false)
		: observableConfigValue(SESSIONS_WORKSPACES_ENABLED_SETTING, false, configurationService);
}

/** How the Agents window shows its workspaces. Read whether it shows the rail through {@link observableSessionWorkspaceRailEnabled}. */
export const SESSIONS_WORKSPACES_LAYOUT_SETTING = 'sessions.workspaces.layout';

/** The values of {@link SESSIONS_WORKSPACES_LAYOUT_SETTING}. Both show the same sessions: changing it moves none. */
export const enum SessionWorkspacesLayout {
	/** Workspaces are sections of the Sessions list. */
	Sections = 'sections',
	/** Workspaces are tabs of a rail at the left of the Sessions list, which lists the sessions of one tab at a time. */
	Rail = 'rail',
}

/**
 * Whether the Agents window shows its workspaces in a rail: where it offers workspaces (see
 * {@link observableSessionWorkspacesEnabled}), while {@link SESSIONS_WORKSPACES_LAYOUT_SETTING} is
 * {@link SessionWorkspacesLayout.Rail}.
 */
export function observableSessionWorkspaceRailEnabled(configurationService: IConfigurationService, productService: IProductService): IObservable<boolean> {
	const workspacesEnabled = observableSessionWorkspacesEnabled(configurationService, productService);
	const layout = observableConfigValue<string>(SESSIONS_WORKSPACES_LAYOUT_SETTING, SessionWorkspacesLayout.Sections, configurationService);
	return derived(reader => workspacesEnabled.read(reader) && layout.read(reader) === SessionWorkspacesLayout.Rail);
}

export const SESSIONS_CHAT_TABS_SETTING = 'sessions.showChatTabs';

/** How the session panes of the Agents window are sized when a pane opens, moves or closes. */
export const SESSIONS_SPLIT_SIZING_SETTING = 'sessions.splitSizing';

export const SESSIONS_DETAILS_POSITION_SETTING = 'sessions.experimental.detailsPosition';
export const SESSIONS_FLOATING_DETAILS_SETTING = 'sessions.experimental.floatingDetails';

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

/** Whether Inbox Mode shows the workspace and environment filters above the Sessions list, whose pick then narrows Inbox. */
export const SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING = 'sessions.list.inboxWorkspacesFilter.enabled';

export const SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING = 'sessions.list.inboxAutoAdvance';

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

export const SESSIONS_SIDEBAR_SEPARATE_NAVIGATION_SETTING = 'sessions.sidebar.separateNavigation';

/**
 * Whether Customizations keeps its own section below the Sessions list rather than joining the separate navigation
 * list. Only applies when {@link SESSIONS_SIDEBAR_SEPARATE_NAVIGATION_SETTING} is enabled. Not nested under it: a
 * setting cannot also be the parent of another setting.
 */
export const SESSIONS_SIDEBAR_CUSTOMIZATIONS_AT_BOTTOM_SETTING = 'sessions.sidebar.customizationsAtBottom';

/**
 * Which customization categories the Customizations section below the Sessions list shows.
 */
export const SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING = 'sessions.sidebar.customizationsCategories';

export const enum SessionsSidebarCustomizationsCategories {
	All = 'all',
	/** Only the categories that are shown when reduced, and a More menu with the others. */
	Reduced = 'reduced',
}

export const SESSIONS_LIST_REARRANGE_TREATMENT = 'sessions.list.rearrage';

export const enum SessionsChatTabsMode {
	Multiple = 'multiple',
	Single = 'single',
}

export const SESSIONS_CHAT_TABS_DEFAULT = SessionsChatTabsMode.Single;

export function isSessionConfigComplete(config: ResolveSessionConfigResult): boolean {
	return (config.schema.required ?? []).every(property => config.values[property] !== undefined);
}
