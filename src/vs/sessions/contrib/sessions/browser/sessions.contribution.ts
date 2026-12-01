/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IViewDescriptor, IViewsRegistry, Extensions as ViewContainerExtensions, WindowEnablement, ViewContainer, IViewContainersRegistry, ViewContainerLocation } from '../../../../workbench/common/views.js';
import { localize, localize2 } from '../../../../nls.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../../workbench/browser/parts/views/viewPaneContainer.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { SessionWorkspacesContextKeys } from '../../../../workbench/contrib/sessions/browser/sessionWorkspacesContextKeys.js';
import { SessionsTitleBarContribution } from './sessionsTitleBarWidget.js';
import { SessionsTelemetryContribution } from './sessionsTelemetry.contribution.js';
import { SessionsAccountTelemetryContribution } from './sessionsAccountTelemetry.js';
import { NEW_SESSION_BUTTON_STYLE_SETTING, NEW_SESSION_BUTTON_STYLE_TREATMENT, NewSessionActionViewItemContribution, SessionConversationActionsContribution, SessionListActionsExperimentContribution } from './sessionsActions.js';
import { SessionsViewId } from '../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { AgentsInboxFocusView, FocusEditor, FocusEditorInput, ShowManageInboxFocus } from './views/inboxFocus.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { EditorExtensions } from '../../../../workbench/common/editor.js';
import { AutomationsCustomViewContribution } from './views/automationsView.js';
import { AutomationHistoryActionsContribution } from '../../automations/browser/automationRunHistory.js';
import '../../automations/browser/automationsEditor.js';
import './views/sessionsViewActions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { getEnabledViewContainerContextKey } from '../../../../workbench/common/contextkeys.js';
import { ChatViewContainerId, ChatViewOpenKeybindings } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { SessionsListStateMigrationContribution } from '../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { SESSIONS_LIST_CANVASES_SECTION_SETTING, SESSIONS_LIST_INDENT_ITEMS_SETTING, SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING, SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING, SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING } from '../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionsMouseNavigationContribution } from './sessionsMouseNavigation.js';
import { SessionsListToolsContribution } from './sessionsListTools.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISessionFocusService, SessionFocusService } from './sessionFocus.js';
import { SessionFocusToolContribution } from './sessionFocusTool.js';
import './sessionDetailsAction.js';
import './updateSessionFoldersAction.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../platform/chat/common/sessionArchiveActions.js';
import { SessionsWindowNotifier } from './sessionsWindowNotifier.js';
import { AutomationSessionsListingContribution } from './automationSessionsListing.js';
import { SessionsUnattendedRestartParticipant } from './sessionsUnattendedRestart.js';
import '../../../../workbench/contrib/sessions/browser/sessionAttentionService.js';
import { SESSIONS_CHAT_TABS_DEFAULT, SESSIONS_CHAT_TABS_SETTING, SESSIONS_DRAFTS_ENABLED_SETTING, SESSIONS_SEND_LATER_ENABLED_SETTING, SESSIONS_LIST_AGENT_TOOLS_SETTING, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING, SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING, SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_FOCUS_ENABLED_SETTING, SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, SESSIONS_SIDEBAR_SEPARATE_NAVIGATION_SETTING, SESSIONS_SIDEBAR_CUSTOMIZATIONS_AT_BOTTOM_SETTING, SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING, SESSIONS_LIST_REARRANGE_TREATMENT, SessionsChatTabsMode, SessionsSidebarCustomizationsCategories, SESSIONS_WORKSPACES_ENABLED_SETTING, USE_WORKTREE_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { sessionsListConfigurationProperties } from '../../../../workbench/contrib/sessions/browser/sessionsConfiguration.js';

const agentSessionsViewIcon = registerIcon('chat-sessions-icon', Codicon.commentDiscussionSparkle, localize('agentSessionsViewIcon', 'Icon for Agent Sessions View'));
const AGENT_SESSIONS_VIEW_TITLE = localize2('agentSessions.view.label', "Sessions");
const SessionsContainerId = 'agentic.workbench.view.sessionsContainer';

const agentSessionsViewContainer: ViewContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer({
	id: SessionsContainerId,
	title: AGENT_SESSIONS_VIEW_TITLE,
	icon: agentSessionsViewIcon,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [SessionsContainerId, { mergeViewWithContainerWhenSingleView: true, }]),
	storageId: SessionsContainerId,
	hideIfEmpty: true,
	order: 6,
	openCommandActionDescriptor: {
		id: SessionsContainerId,
		mnemonicTitle: localize({ key: 'miSessions', comment: ['&& denotes a mnemonic'] }, "&&Sessions"),
		order: 0
	},
	windowEnablement: WindowEnablement.Sessions
}, ViewContainerLocation.Sidebar, { isDefault: true });

// Like View: Toggle Chat in editor windows, including the keybindings the user gives it. Registered here rather than with the
// open command, whose keybindings are WorkbenchContrib, so that it outranks Open Chat, which the Agents window also registers.
const sessionsContainerKeybindingWhen = ContextKeyExpr.has(getEnabledViewContainerContextKey(SessionsContainerId));
KeybindingsRegistry.registerKeybindingRule({
	...ChatViewOpenKeybindings,
	id: SessionsContainerId,
	weight: KeybindingWeight.SessionsContrib,
	when: sessionsContainerKeybindingWhen,
});
KeybindingsRegistry.registerKeybindingAlias({ command: SessionsContainerId, source: ChatViewContainerId, when: sessionsContainerKeybindingWhen });

const sessionsViewPaneDescriptor: IViewDescriptor = {
	id: SessionsViewId,
	containerIcon: agentSessionsViewIcon,
	containerTitle: AGENT_SESSIONS_VIEW_TITLE.value,
	singleViewPaneContainerTitle: AGENT_SESSIONS_VIEW_TITLE.value,
	name: AGENT_SESSIONS_VIEW_TITLE,
	canToggleVisibility: true,
	canMoveView: false,
	ctorDescriptor: new SyncDescriptor(AgentsInboxFocusView),
	windowEnablement: WindowEnablement.Sessions
};

Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry).registerViews([sessionsViewPaneDescriptor], agentSessionsViewContainer);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(FocusEditor, FocusEditor.ID, localize('focus.manage', "Manage Focus")),
	[new SyncDescriptor(FocusEditorInput)],
);

registerAction2(class extends Action2 {
	constructor() {
		const when = ContextKeyExpr.and(ChatContextKeys.enabled, ShowManageInboxFocus);
		super({
			id: 'sessionsViewPane.manageFocus', title: localize2('focus.manage', "Manage Focus"), icon: Codicon.target,
			precondition: when,
			menu: [Menus.SidebarSessionsHeader, Menus.MobileSessionsListActions].map(id => ({ id, group: 'navigation', order: 11, when })),
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IViewsService).getActiveViewWithId<AgentsInboxFocusView>(SessionsViewId)?.manageFocus();
	}
});

export const sessionsConfiguration = {
	id: 'sessions',
	properties: {
		[SESSIONS_DRAFTS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('sessions.drafts.enabled', "Save unsent new sessions in the Agents window's Drafts section when you navigate away. Disabling this setting keeps saved drafts without showing them or saving new drafts."),
			experiment: { mode: 'auto' },
		},
		[SESSIONS_SEND_LATER_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('sessions.sendLater.enabled', "Schedule requests from new-session and existing-chat inputs to be sent later in the Agents window. Requires Automations and a supported local agent host. Disabling this setting does not cancel scheduled requests; manage them in Automations."),
			experiment: { mode: 'auto' },
		},
		[SESSIONS_SIDEBAR_SEPARATE_NAVIGATION_SETTING]: {
			type: 'boolean',
			tags: ['experimental'],
			description: localize('sessions.sidebar.separateNavigation', "Controls whether New Session, Automations, and Customizations are shown in a separate navigation list above the Sessions header. When disabled, Automations is shown inside the sessions tree, New Session remains a toolbar button, and Customizations remains a separate section."),
			default: false,
			experiment: {
				mode: 'auto',
				name: SESSIONS_LIST_REARRANGE_TREATMENT,
			},
		},
		[SESSIONS_SIDEBAR_CUSTOMIZATIONS_AT_BOTTOM_SETTING]: {
			type: 'boolean',
			tags: ['experimental'],
			markdownDescription: localize('sessions.sidebar.customizationsAtBottom', "Controls whether Customizations remains a separate section below the Sessions list instead of joining the separate navigation list above the Sessions header. Only applies when `#sessions.sidebar.separateNavigation#` is enabled."),
			default: false,
			experiment: { mode: 'auto' },
		},
		[SESSIONS_SIDEBAR_CUSTOMIZATIONS_CATEGORIES_SETTING]: {
			type: 'string',
			enum: [SessionsSidebarCustomizationsCategories.All, SessionsSidebarCustomizationsCategories.Reduced],
			enumDescriptions: [
				localize('sessions.sidebar.customizationsCategories.all', "Show all customization categories."),
				localize('sessions.sidebar.customizationsCategories.reduced', "Show Overview, Plugins, MCP Servers, Skills, and Instructions. More shows the other categories, and Less hides them again."),
			],
			tags: ['experimental'],
			description: localize('sessions.sidebar.customizationsCategories', "Controls which customization categories the Customizations section below the Sessions list shows."),
			default: SessionsSidebarCustomizationsCategories.Reduced,
			experiment: { mode: 'auto' },
		},
		[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING],
		[SESSIONS_LIST_INBOX_ENABLED_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_INBOX_ENABLED_SETTING],
		[SESSIONS_FOCUS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('sessions.focus.enabled', "Groups linked sessions under your personal focus priorities in the Inbox, after requests waiting for confirmation. You can edit priorities in Markdown. Agents in matching workspaces can suggest links for their own session."),
		},
		[SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING],
		[SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING],
		[SESSIONS_LIST_AGENT_TOOLS_SETTING]: {
			type: 'boolean',
			tags: ['preview'],
			description: localize('sessions.list.agentTools.enabled', "Controls whether agents can read and organize the Sessions list: create, nest, and reorder custom groups, move, pin, and archive sessions, and change the list's grouping, sorting, and filters. This only applies to the Sessions list of the Agents window."),
			default: true,
			experiment: { mode: 'auto' }
		},
		[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING],
		[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING],
		[SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_SHOW_EMPTY_DEFAULT_GROUPS_SETTING],
		[SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING],
		[SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_SHOW_ARCHIVED_BY_DEFAULT_SETTING],
		[SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING],
		[SESSIONS_LIST_CANVASES_SECTION_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_CANVASES_SECTION_SETTING],
		[SESSIONS_LIST_INDENT_ITEMS_SETTING]: sessionsListConfigurationProperties[SESSIONS_LIST_INDENT_ITEMS_SETTING],
		[SESSIONS_CHAT_TABS_SETTING]: {
			type: 'string',
			tags: ['preview'],
			enum: [SessionsChatTabsMode.Multiple, SessionsChatTabsMode.Single],
			enumDescriptions: [
				localize('sessions.showChatTabs.multiple', "Each chat is displayed as a tab in the session view."),
				localize('sessions.showChatTabs.single', "The active chat is displayed as the session view."),
			],
			description: localize('sessions.showChatTabs', "Controls whether chats in a session are shown as individual tabs or whether the active chat is shown as the session view."),
			default: SESSIONS_CHAT_TABS_DEFAULT,
			experiment: { mode: 'auto' },
		},
		[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: sessionsListConfigurationProperties[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING],
		[NEW_SESSION_BUTTON_STYLE_SETTING]: {
			type: 'string',
			enum: ['default', 'lightweight', 'lightweightWithKeybindingBackground'],
			default: 'default',
			scope: ConfigurationScope.APPLICATION,
			included: false,
			tags: ['experimental'],
			experiment: {
				mode: 'auto',
				name: NEW_SESSION_BUTTON_STYLE_TREATMENT,
			},
			description: localize('sessions.newSessionButton.style', "Controls the visual style of the New Session button."),
		},
		[USE_WORKTREE_SETTING]: sessionsListConfigurationProperties[USE_WORKTREE_SETTING],
		[SESSIONS_WORKSPACES_ENABLED_SETTING]: sessionsListConfigurationProperties[SESSIONS_WORKSPACES_ENABLED_SETTING],
	},
} satisfies IConfigurationNode;

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration(sessionsConfiguration);

registerWorkbenchContribution2(AutomationHistoryActionsContribution.ID, AutomationHistoryActionsContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(AutomationsCustomViewContribution.ID, AutomationsCustomViewContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionsTitleBarContribution.ID, SessionsTitleBarContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionWorkspacesContextKeys.ID, SessionWorkspacesContextKeys, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(NewSessionActionViewItemContribution.ID, NewSessionActionViewItemContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionListActionsExperimentContribution.ID, SessionListActionsExperimentContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionsMouseNavigationContribution.ID, SessionsMouseNavigationContribution, WorkbenchPhase.BlockRestore);
// Before the sessions view restores the list from the migrated state.
registerWorkbenchContribution2(SessionsListStateMigrationContribution.ID, SessionsListStateMigrationContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionsUnattendedRestartParticipant.ID, SessionsUnattendedRestartParticipant, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(SessionsTelemetryContribution.ID, SessionsTelemetryContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SessionsAccountTelemetryContribution.ID, SessionsAccountTelemetryContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SessionsWindowNotifier.ID, SessionsWindowNotifier, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AutomationSessionsListingContribution.ID, AutomationSessionsListingContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SessionConversationActionsContribution.ID, SessionConversationActionsContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SessionsListToolsContribution.ID, SessionsListToolsContribution, WorkbenchPhase.Eventually);
registerSingleton(ISessionFocusService, SessionFocusService, InstantiationType.Delayed);
registerWorkbenchContribution2(SessionFocusToolContribution.ID, SessionFocusToolContribution, WorkbenchPhase.AfterRestored);
