/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Extensions as ConfigurationExtensions, AgentHostConfigurationSyncScope, ConfigurationScope, IConfigurationNode, IConfigurationPropertySchema, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { NeedsYouDecisionsConfigKey, InboxPrioritiesDecisionsConfigKey } from '../../../../platform/agentHost/common/agentDecisions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PolicyCategory } from '../../../../base/common/policy.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { SESSIONS_LIST_CANVASES_SECTION_SETTING, SESSIONS_LIST_INDENT_ITEMS_SETTING, SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING, SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING, SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING } from './views/sessionsListCommon.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../platform/chat/common/sessionArchiveActions.js';
import { AutomationSessionsListMode, ExternalSessionApplicationBadgeMode, InboxPriorityOrder, SESSIONS_LIST_AGENT_TOOLS_SETTING, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING, SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING, SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING, SESSIONS_LIST_INBOX_TABS_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING, SESSIONS_LIST_INBOX_PRIORITY_ORDER_SETTING, SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, SESSIONS_WORKSPACES_ENABLED_SETTING, USE_WORKTREE_SETTING } from '../common/sessionConfig.js';
import { IStringDictionary } from '../../../../base/common/collections.js';
import product from '../../../../platform/product/common/product.js';
import { BRANCH_PICKER_PULL_REQUESTS_SETTING, COLLAPSED_SESSION_OPTIONS_SHOW_ICONS_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING, NEW_SESSION_COMPOSER_OPTIONS_EXPANDED_SETTING, NEW_SESSION_CONNECTOR_RECOMMENDATIONS_SETTING, NEW_SESSION_WELCOME_GRAPHIC_SETTING, NEW_SESSION_WELCOME_GRAPHICS, NEW_SESSION_WELCOME_MESSAGES_SETTING, NEW_SESSION_WELCOME_NAME_SETTING, NEW_SESSION_WELCOME_PHRASES_SETTING, WORKSPACE_OPT_OUT_SETTING } from '../common/chatConstants.js';

/** The settings of the sessions list, of the sessions it opens and of its New Session composer. */
export const sessionsListConfigurationProperties = {
	[SESSIONS_LIST_INBOX_TABS_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		markdownDescription: localize('sessions.list.inboxTabs.enabled', "Shows Inbox, Working, On Hold, and Acknowledged as tabs above the Sessions list instead of collapsible categories in Inbox Mode (`#sessions.list.inboxEnabled#`). Pinned sessions, drafts, and archived sessions keep their own sections."),
		default: false,
	},
	[SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		markdownDescription: localize('sessions.list.inboxWorkspacesFilter.enabled', "Shows the workspace and environment filters above the Sessions list in Inbox Mode, in the Agents window and in editor windows without a folder. While they are hidden, they do not narrow Inbox, and the selection made in them is kept for when they show again."),
		default: false,
	},
	[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: {
		type: 'boolean',
		tags: ['preview'],
		description: localize('sessions.list.groupExternalSessions', "Controls whether external sessions are shown in a separate External section instead of workspace or time groups. Pinned sessions and custom groups keep their placement."),
		default: false,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_AGENT_TOOLS_SETTING]: {
		type: 'boolean',
		// Not from workspace settings, which could turn the tools on again for a user who turned them off
		scope: ConfigurationScope.APPLICATION,
		tags: ['preview'],
		description: localize('sessions.list.agentTools.enabled', "Controls whether agents can read and organize the Sessions list: create, nest, and reorder custom groups, move, pin, and archive sessions, and change the list's grouping, sorting, and filters. This applies to the Sessions list of the Agents window and to the one that the Chat view of editor windows can show."),
		default: true,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_INBOX_ENABLED_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		description: localize('sessions.list.inboxEnabled', "Shows a toggle on the Sessions list to open Inbox Mode and keeps session attention up to date even outside Inbox Mode. Turning the toggle off restores the previous grouping. Disabling this setting also leaves Inbox Mode."),
		default: false,
		experiment: { mode: 'auto' },
	},
	[SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING]: {
		type: 'string',
		tags: ['accessibility'],
		enum: ['auto', 'on', 'off', 'newSession'],
		enumDescriptions: [
			localize('sessions.list.inboxAutoAdvance.auto', "Automatically move to the next Inbox session after sending a reply or approving a request, unless a screen reader is attached."),
			localize('sessions.list.inboxAutoAdvance.on', "Always move to the next Inbox session after sending a reply or approving a request."),
			localize('sessions.list.inboxAutoAdvance.off', "Stay in the current session after sending a reply or approving a request."),
			localize('sessions.list.inboxAutoAdvance.newSession', "Open New Session and focus its chat input after sending a reply or approving a request."),
		],
		description: localize('sessions.list.inboxAutoAdvance', "Controls where focus moves after sending a reply or approving a request in an Inbox session of the Agents window: the next visible Inbox session (or the Inbox heading when none remain), the current session, or the New Session chat input. In the Chat view of an editor window, focus stays in the current session."),
		default: 'auto',
	},
	[SESSIONS_LIST_INBOX_HIGH_PRIORITY_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		markdownDescription: localize('sessions.list.inboxHighPriority.enabled', "Lets you mark sessions as high priority from their context menu in Inbox Mode (`#sessions.list.inboxEnabled#`). Marked sessions show a flag and appear first in their current section."),
		default: true,
	},
	[SESSIONS_LIST_NEEDS_YOU_SETTING]: {
		type: 'boolean',
		tags: ['experimental', 'advanced'],
		markdownDescription: localize('sessions.list.needsYou.enabled', "Asks a Copilot decision model whether the last response of each recently finished session ends with a question for you that the agent didn't ask with a question prompt. Such sessions show the same icon as sessions waiting for your input, and their hover says why. In Inbox Mode (`#sessions.list.inboxEnabled#`), they are also listed above other finished sessions, but below sessions with notifications. Sends each session's title and last message to the decision model with your Copilot account."),
		default: false,
		// Application-wide, like the host permission it mirrors to, which reads only global layers. Mirrored to the ambient
		// host, which is the one the sessions list asks, also in a remote editor window.
		scope: ConfigurationScope.APPLICATION,
		experiment: { mode: 'auto' },
		agentHost: { key: NeedsYouDecisionsConfigKey, scope: AgentHostConfigurationSyncScope.Ambient },
		policy: {
			name: 'ChatSessionsDecisionModels',
			category: PolicyCategory.InteractiveSession,
			minimumVersion: '1.150',
			localization: {
				description: {
					key: 'sessions.list.decisionModels.policy',
					value: localize('sessions.list.decisionModels.policy', "Controls whether the sessions list may ask Copilot decision models about sessions in the background: whether a finished session needs the user (`sessions.list.needsYou.enabled`) and which of the user's Inbox priorities a session matches (`sessions.list.inboxPriorities.enabled`). Asking sends session titles, the agents' last messages and the user's priorities to a decision model with the user's Copilot account."),
				},
			},
		},
	},
	[SESSIONS_LIST_INBOX_PRIORITIES_SETTING]: {
		type: 'boolean',
		tags: ['experimental', 'advanced'],
		markdownDescription: localize('sessions.list.inboxPriorities.enabled', "In Inbox Mode (`#sessions.list.inboxEnabled#`), asks a Copilot decision model which of your priorities in `~/.copilot/inbox.md` each session in Inbox matches, including working sessions and ones you put on hold or acknowledged. Write each priority as a heading, optionally followed by a description. Matching sessions are listed first in their Inbox section, ahead of sessions with notifications, and their hover names the priority. Sends each session's title and last message, and your priorities, to the decision model with your Copilot account."),
		default: false,
		scope: ConfigurationScope.APPLICATION,
		experiment: { mode: 'auto' },
		agentHost: { key: InboxPrioritiesDecisionsConfigKey, scope: AgentHostConfigurationSyncScope.Ambient },
		policyReference: { name: 'ChatSessionsDecisionModels' },
	},
	[SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		markdownDescription: localize('sessions.list.inboxPrioritiesHint.enabled', "In Inbox Mode, while `#sessions.list.inboxPriorities.enabled#` is on and `~/.copilot/inbox.md` lists no priorities, shows a notification at the top of Inbox with an action to open the file so you can write them."),
		default: false,
		experiment: { mode: 'auto' },
	},
	[SESSIONS_LIST_INBOX_PRIORITY_ORDER_SETTING]: {
		type: 'string',
		tags: ['experimental'],
		enum: [InboxPriorityOrder.HeadStart, InboxPriorityOrder.Strict],
		enumDescriptions: [
			localize('sessions.list.inboxPriorityOrder.headStart', "When sorting by Updated, always list sessions waiting for your input first, and give other sessions that need attention a head start instead of always listing them first: one with failing CI or review comments sorts as if updated a day later, and one with a pull request ready to merge or merged as if updated two hours later. Older notifications then no longer stay above recent activity."),
			localize('sessions.list.inboxPriorityOrder.strict', "Always list sessions that need attention first, however long ago they were updated."),
		],
		description: localize('sessions.list.inboxPriorityOrder', "Controls how Inbox Mode orders sessions that need attention against recent activity within each Inbox category. When sorting by Created, sessions that need attention are always listed first."),
		default: InboxPriorityOrder.HeadStart,
	},
	[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: {
		type: 'string',
		tags: ['experimental'],
		enum: [
			ExternalSessionApplicationBadgeMode.Off,
			ExternalSessionApplicationBadgeMode.Title,
			ExternalSessionApplicationBadgeMode.Details,
		],
		enumDescriptions: [
			localize('sessions.list.externalApplicationBadge.off', "Do not show the creating application."),
			localize('sessions.list.externalApplicationBadge.title', "Show the creating application next to the session title."),
			localize('sessions.list.externalApplicationBadge.details', "Show the creating application first in the session details."),
		],
		description: localize('sessions.list.externalApplicationBadge', "Controls where sessions created in an application other than VS Code show the creating application."),
		default: ExternalSessionApplicationBadgeMode.Title,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING]: {
		type: 'boolean',
		tags: ['experimental', 'advanced'],
		description: localize('sessions.list.externalApplicationBadgeShowFrom', "Controls whether session application badges include the word 'From'."),
		default: false,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING]: {
		type: 'boolean',
		tags: ['preview'],
		description: localize('sessions.list.showEmptyDefaultGroups', "Controls whether the Chats group is shown in the sessions list even when it is empty."),
		default: true,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: {
		type: 'boolean',
		tags: ['preview'],
		description: localize('sessions.list.showUnreadInCollapsedSections', "Controls whether collapsed sections in the sessions list show needs-attention, CI-failure, or unread indicators for the unarchived sessions they contain."),
		default: false,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING]: {
		type: 'boolean',
		tags: ['experimental', 'advanced'],
		description: localize('sessions.list.showArchivedByDefault', "Controls whether the Done or Archived section is shown by default in the sessions list. This default is ignored after the corresponding filter is changed."),
		default: true,
		scope: ConfigurationScope.APPLICATION,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]: {
		type: 'string',
		tags: ['advanced'],
		enum: [AutomationSessionsListMode.Always, AutomationSessionsListMode.AfterReply, AutomationSessionsListMode.Never],
		enumDescriptions: [
			localize('sessions.list.showAutomationSessions.always', "Show every automation session in the sessions list."),
			localize('sessions.list.showAutomationSessions.afterReply', "Show an automation session in the sessions list once you send a message in it."),
			localize('sessions.list.showAutomationSessions.never', "Show automation sessions only in Automations."),
		],
		description: localize('sessions.list.showAutomationSessions', "Controls when automation sessions automatically also appear in the sessions list. They always remain in Automations. Use Show in Sessions List or Hide from Sessions List in a session's context menu to override this for that session."),
		default: AutomationSessionsListMode.AfterReply,
	},
	[SESSIONS_LIST_CANVASES_SECTION_SETTING]: {
		type: 'boolean',
		tags: ['experimental'],
		description: localize('sessions.list.canvasesSection', "Controls whether canvases pinned to the sidebar are listed in a Canvases section, whose Open Canvas action starts a session with a canvas without sending a message. Pinned canvases otherwise follow the navigation shortcuts."),
		default: false,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_LIST_INDENT_ITEMS_SETTING]: {
		type: 'boolean',
		tags: ['experimental', 'advanced'],
		description: localize('sessions.list.indentItems', "Controls whether sessions and other rows in the sessions list are indented below their section header to show the list's hierarchy."),
		default: true,
		experiment: { mode: 'auto' }
	},
	[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: {
		type: 'boolean',
		description: localize('sessions.markAsDoneConfetti', "Controls whether a confetti animation is shown when marking a session as done."),
		default: true,
		experiment: { mode: 'auto' }
		// https://github.com/microsoft/vscode/issues/335801
	},
	[USE_WORKTREE_SETTING]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.useWorktree', "Controls whether New Worktree is checked for a workspace that has not started a session before. Each workspace otherwise uses the choice from its last started session."),
	},
	[WORKSPACE_OPT_OUT_SETTING]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.WINDOW,
		description: localize('sessions.chat.experimental.workspaceOptOut', "Controls whether hovering over or focusing the workspace picker shows a button to chat without a workspace. Requires a compatible harness and environment. Chat remains available in the workspace list when this setting is disabled."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[NEW_SESSION_WELCOME_GRAPHIC_SETTING]: {
		type: 'string',
		enum: [...NEW_SESSION_WELCOME_GRAPHICS],
		enumDescriptions: [
			localize('sessions.chat.welcomeGraphic.none', "Show no graphic."),
			localize('sessions.chat.welcomeGraphic.windowOverview', "Show an animation in which the single task of the editor window becomes several tasks side by side in the Agents window."),
			localize('sessions.chat.welcomeGraphic.windowOverviewStatic', "Show the single task of the editor window next to several tasks side by side in the Agents window."),
			localize('sessions.chat.welcomeGraphic.workingCopies', "Show an animation in which a project becomes sessions that work in separate copies of that project and in another project."),
			localize('sessions.chat.welcomeGraphic.workingCopiesStatic', "Show a project in the editor window next to sessions that work in separate copies of that project and in another project in the Agents window."),
			localize('sessions.chat.welcomeGraphic.windowComparison', "Show an animated comparison of one task at a time in the editor window with parallel tasks across copies and projects in the Agents window."),
		],
		default: 'none',
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.welcomeGraphic', "Controls which graphic is shown above the welcome message of a new session until you have started two sessions in the Agents window."),
		tags: ['advanced', 'experimental'],
		experiment: { mode: 'auto' },
	},
	[SESSIONS_WORKSPACES_ENABLED_SETTING]: {
		type: 'boolean',
		default: product.quality !== 'stable',
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
		experiment: { mode: 'auto' },
		description: localize('sessions.workspaces.enabled', "Controls whether the Agents window offers workspaces: named sets of folders, saved as workspace files, that sessions start in together. Working in several folders in a session does not need workspaces."),
	},
	[ENVIRONMENT_PICKER_SETTING]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.WINDOW,
		description: localize('sessions.chat.experimental.environmentPicker', "Controls whether a separate Environment picker chooses where new sessions run in the desktop Agents Window. When disabled, environment choices remain in the workspace and harness pickers."),
		experiment: { mode: 'auto' },
	},
	[ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.WINDOW,
		description: localize('sessions.chat.experimental.environmentPickerManageRemotes', "Controls whether Remote Environments management and its picker visibility preferences are enabled. Adds a command, a Sessions menu entry, and a Manage Remote Environments entry when the Environment picker and remote agent hosts are enabled. When disabled, saved visibility preferences are ignored but retained."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[NEW_SESSION_COMPOSER_OPTIONS_EXPANDED_SETTING]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.experimental.newSessionComposerOptionsExpanded', "Controls whether session options are expanded before you first expand or collapse them. Your last choice takes precedence afterward."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[COLLAPSED_SESSION_OPTIONS_SHOW_ICONS_SETTING]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.experimental.collapsedSessionOptionsShowIcons', "Controls whether the collapsed session options above the new-session input keep the repository and harness pickers as icons, so they stay accessible without their labels. When disabled, collapsing hides these controls entirely."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[NEW_SESSION_CONNECTOR_RECOMMENDATIONS_SETTING]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.experimental.connectorRecommendations', "Controls whether the new-session composer recommends connectors that can add work context to chats."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[BRANCH_PICKER_PULL_REQUESTS_SETTING]: {
		type: 'boolean',
		default: false,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.branchPicker.pullRequests.enabled', "Controls whether the Branch picker of a new session also lists the open pull requests of its GitHub repository, to start the session from one: in a new worktree of the pull request, or by checking out its branch in the folder."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[NEW_SESSION_WELCOME_PHRASES_SETTING]: {
		type: 'boolean',
		default: true,
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.experimental.welcomePhrases', "Controls whether rotating welcome phrases are shown above the new-session composer."),
		tags: ['experimental'],
		experiment: { mode: 'auto' },
	},
	[NEW_SESSION_WELCOME_NAME_SETTING]: {
		type: 'string',
		default: '',
		scope: ConfigurationScope.APPLICATION,
		description: localize('sessions.chat.experimental.welcomeName', "Specifies the name used in new-session welcome messages. Leave empty to use the first name from your signed-in GitHub profile when available; otherwise, welcome messages omit the name."),
		tags: ['experimental'],
	},
	[NEW_SESSION_WELCOME_MESSAGES_SETTING]: {
		type: 'object',
		default: {
			mode: 'append',
			phrases: []
		},
		properties: {
			mode: {
				type: 'string',
				enum: ['replace', 'append'],
				default: 'append',
				description: localize('sessions.chat.experimental.welcomeMessages.mode', "'replace' uses only your phrases; 'append' adds your phrases to the defaults."),
			},
			phrases: {
				type: 'array',
				items: { type: 'string' },
				default: [],
				markdownDescription: localize('sessions.chat.experimental.welcomeMessages.phrases', "Welcome phrases shown above the new-session composer. Use `${name}` to position the welcome name, for example `Back at it, ${name}`. When no name is known, `${name}` and its surrounding separator are removed."),
			}
		},
		additionalProperties: false,
		markdownDescription: localize('sessions.chat.experimental.welcomeMessages', "Customize the welcome phrases shown above the new-session composer. Use `\"mode\": \"replace\"` to use only your phrases, or `\"mode\": \"append\"` to add them to the defaults. Use `${name}` inside a phrase to position the welcome name."),
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
	},
} satisfies IStringDictionary<IConfigurationPropertySchema>;

let sessionsListConfiguration: IConfigurationNode | undefined;
let sessionsListConfigurationHolds = 0;

/**
 * Registers the settings of the sessions list and of the sessions it opens, as the Agents window registers them, for as long
 * as anything of an editor window needs them: the sessions list, the chat part, whose header sets one of them, and the New
 * Session composer, which reads its own, such as its Environment picker and welcome phrases, as the Agents window's does.
 * They register once, however many hold them.
 */
export function registerSessionsListConfiguration(): IDisposable {
	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	if (sessionsListConfigurationHolds++ === 0) {
		// Of a copy of the properties: the registry drops a property that another node registers already, such as the Agents
		// window's, from the node it registers, which must not change the shared properties
		sessionsListConfiguration = { id: 'sessionsList', properties: { ...sessionsListConfigurationProperties } };
		configurationRegistry.registerConfiguration(sessionsListConfiguration);
	}
	return toDisposable(() => {
		if (--sessionsListConfigurationHolds === 0 && sessionsListConfiguration) {
			configurationRegistry.deregisterConfigurations([sessionsListConfiguration]);
			sessionsListConfiguration = undefined;
		}
	});
}
