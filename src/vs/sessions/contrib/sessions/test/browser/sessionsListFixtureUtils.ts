/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { getContextMenuAutoSelectItem, IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { getAnchorRect } from '../../../../../base/browser/ui/contextview/contextview.js';
import { Menu } from '../../../../../base/browser/ui/menu/menu.js';
import { ActionRunner, Separator } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { OS } from '../../../../../base/common/platform.js';
import { ExtUri, isEqual } from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ICommandAction } from '../../../../../platform/action/common/action.js';
import { IActionViewItemFactory, IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { getMenuActionGroupTitle, IMenu, IMenuActionOptions, IMenuCreateOptions, IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId, getChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextMenuMenuDelegate } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { createUSLayoutResolvedKeybinding } from '../../../../../platform/keybinding/test/common/keybindingsTestUtils.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { defaultMenuStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { EditorMarkdownCodeBlockRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import { AgentSessionApprovalKind, AgentSessionApprovalModel, IAgentSessionApprovalInfo } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentSessionApprovalModel.js';
import { IAgentHostCustomizationService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { IAICustomizationItemsModel } from '../../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationItemsModel.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IAICustomizationWorkspaceService } from '../../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatSessionItemArchiveState } from '../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { ICustomizationHarnessService } from '../../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { ICustomizationMigrationService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/customizationMigrationService.js';
import { IMcpService } from '../../../../../workbench/contrib/mcp/common/mcpTypes.js';
import { IChatEntitlementService, IChatSentiment } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IChatModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { IVoicePlaybackService } from '../../../../../workbench/contrib/chat/common/voicePlaybackService.js';
import { IChatSessionAttentionService } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { IWorkbenchAssignmentService } from '../../../../../workbench/services/assignment/common/assignmentService.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { ComponentFixtureContext, ComponentFixtureOptions, createEditorServices, defineComponentFixture, registerWorkbenchServices } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { TestProductService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { TestEditorGroupsService, TestQuickInputService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { IsPhoneLayoutContext, SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { ISessionsListPresentation } from '../../../../../workbench/contrib/sessions/browser/sessionsListPresentation.js';
import { DefaultSessionsListPresentation } from '../../../../../workbench/contrib/sessions/browser/defaultSessionsListPresentation.js';
import { IPinnedCanvasService } from '../../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';
import { ISideChatPlacementService } from '../../../../../workbench/contrib/sessions/browser/sideChatPlacement.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { getSessionGroupSectionId, ISessionGroupsService, SessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionAgentMergeService, SessionAgentMergeService } from '../../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../../../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { IWorkspaceFolderRepositories } from '../../../../../workbench/contrib/sessions/browser/workspaceFolderRepositories.js';
import { ISessionsListUndoService, SessionsListUndoService } from '../../../../../workbench/contrib/sessions/browser/sessionsListUndoService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService, MainWindowSessionHost } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionsNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { ITestSessionWithChat, navigationServiceOf, sessionHostServiceOf, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChat, ISession, ISessionEnvironment } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionComparison, ISessionComparisonService } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { buildTestSession, ITestChat, ITestChatSpec, ITestSession, ITestSessionSpec } from '../../../../../workbench/contrib/sessions/test/common/testSessionBuilder.js';
import { BlockedSessionReason, BlockedSessions } from '../../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import { NEW_SESSION_ACTION_ID } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { ISessionAttentionService, IInboxSessionAttention } from '../../../../../workbench/contrib/sessions/common/sessionAttentionService.js';
import { ISessionInboxDecisionsService } from '../../../../../workbench/contrib/sessions/common/sessionInboxDecisions.js';
import { ISessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { IScheduledChatsService } from '../../../../../workbench/contrib/sessions/browser/scheduledChatsService.js';
import { SessionInboxAction } from '../../../../../workbench/contrib/sessions/common/sessionInbox.js';
import { NEW_SESSION_BUTTON_STYLE_SETTING, NEW_SESSION_BUTTON_STYLE_TREATMENT, NewSessionActionViewItemContribution, type NewSessionButtonStyle } from '../../browser/sessionsActions.js';
import { SessionsList, SessionsListItemReference } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { SessionChatItem, SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { ISessionsHeaderElements, ISessionsViewLocator, ISessionsViewOptions, renderSessionsHeader, SessionsView, SessionsViewGroupingContext, SessionsViewId, SessionsViewLocator, SessionsViewSeparateGroupsAndWorkspacesContext, SessionsViewSortingContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { IAgentsModeService } from '../../../../../workbench/services/agentsMode/common/agentsMode.js';
import { SessionsArchiveActionsContribution, getSessionsArchiveActionConstructors } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import '../../browser/views/sessionsViewActions.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';

import '../../browser/views/sessionsViewActions.js';
import '../../../../../workbench/contrib/sessions/browser/media/sessionsList.css';
import '../../../../../workbench/contrib/sessions/browser/media/sessionsViewPane.css';
import '../../browser/media/newSessionActionViewItem.css';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, IViewPaneContainer, ViewContainer, ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsHostLayoutService } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IAICustomizationMcpServerCountService } from '../../../../../workbench/contrib/sessions/browser/customizationMcpServerCount.js';
import { ILanguageModelToolsService } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { IAgentHostToolSetEnablementService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { IAgentsWindowExtensionSuggestionsService } from '../../../../../workbench/contrib/sessions/browser/agentsWindowExtensionSuggestions.js';
import { ISessionWorktreeCleanupService } from '../../../../../workbench/contrib/sessions/browser/sessionInputBanners/sessionWorktreeCleanupService.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { localize2 } from '../../../../../nls.js';
import { ILifecycleService, LifecyclePhase, StartupKind } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';

//#region State

/** A peer chat of a {@link ISessionsListFixtureSession}. */
export interface ISessionsListFixtureChat extends ITestChatSpec {
	/** Terminal command awaiting approval, shown on the chat row. */
	readonly approvalCommand?: string;
}

/** A session in the list, described as plain data. */
export interface ISessionsListFixtureSession extends ITestSessionSpec {
	readonly chats?: readonly ISessionsListFixtureChat[];
	readonly hasScheduledMessages?: boolean;
	/** Pinned to the sidebar's Pinned section. */
	readonly pinned?: boolean;
	readonly inboxState?: SessionInboxAction;
	readonly inboxAttention?: Pick<IInboxSessionAttention, 'tab' | 'priority'>;
	/** The session's view is pinned in the sessions grid. */
	readonly sticky?: boolean;
	readonly hasFailingCI?: boolean;
	/** Terminal command awaiting approval on the main chat, shown on the session row. */
	readonly approvalCommand?: string;
}

/** A custom group. Groups render in the order they are listed, after the group they are nested in. */
export interface ISessionsListFixtureGroup {
	/** Fixture-local id used by row references. */
	readonly id: string;
	readonly name: string;
	/** Registered icon id or emoji, stored as the production groups service stores it. */
	readonly icon?: string;
	readonly color?: string;
	/** Ids of the member sessions. */
	readonly sessions?: readonly string[];
	/** Fixture id of the group this group is nested in, listed before it. */
	readonly parent?: string;
}

/**
 * Addresses a row by the fixture data it renders: a session, one of its chats,
 * a custom group, a workspace section, or any section by id (such as `pinned`,
 * `quickchats`, `external`, `archived`, `recent`, or `older`).
 */
export type SessionsListFixtureRow =
	| { readonly session: string; readonly chat?: string }
	| { readonly group: string }
	| { readonly workspace: string }
	| { readonly section: string };

/** How the list presents its rows. */
export interface ISessionsListFixtureView {
	readonly grouping?: SessionsGrouping;
	readonly sorting?: SessionsSorting;
	readonly compact?: boolean;
	/** Whether Group by Workspace lists the custom groups and the workspaces under headers of their own. */
	readonly separateGroupsAndWorkspaces?: boolean;
	readonly phone?: boolean;
	readonly width?: number;
	readonly height?: number;
	/** Rows to collapse, or `'all'` for every section. */
	readonly collapsed?: 'all' | readonly SessionsListFixtureRow[];
	/** Rows to expand, such as the Pinned section, which starts collapsed. */
	readonly expanded?: readonly SessionsListFixtureRow[];
	/** Defaults to whether any session is archived. */
	readonly showArchived?: boolean;
	readonly reducedMotion?: boolean;
	/** Lets the list show nested session status, as in the Agents window; the setting still turns it on. */
	readonly nestedStatus?: boolean;
}

/** Pointer and keyboard state, applied after the list renders. */
export interface ISessionsListFixtureInteraction {
	/**
	 * The query typed into the find widget of the Sessions header, which {@link ISessionsListFixtureState.header}
	 * renders. Applied first, since searching moves the keyboard focus to the first result.
	 */
	readonly search?: string;
	readonly selected?: readonly SessionsListFixtureRow[];
	/** The row with keyboard focus. */
	readonly focused?: SessionsListFixtureRow;
	/** Whether the list owns DOM focus. Defaults to `true` when {@link focused} is set. */
	readonly listFocused?: boolean;
	/** The pane or row under the pointer, rendered with the `.hovered` class. */
	readonly hovered?: SessionsListFixtureRow | 'pane';
	/** The session, chat, or group row showing its inline rename editor. */
	readonly renaming?: SessionsListFixtureRow;
	/** Creates a group from these sessions and shows its name editor, like Create Group. */
	readonly createGroupFrom?: readonly string[];
	/** Creates an empty subgroup in this group and shows its name editor, like Create Subgroup. */
	readonly createSubgroupIn?: string;
	/**
	 * Drags the source row over the target row without dropping it, so the list
	 * shows its drop feedback. `at` is the part of the target row under the pointer.
	 */
	readonly dragging?: { readonly source: SessionsListFixtureRow; readonly target: SessionsListFixtureRow; readonly at: 'top' | 'middle' | 'bottom' };
	/** The row whose production context menu is open, as after a right-click. Applied last, since the menu takes focus. */
	readonly contextMenu?: SessionsListFixtureRow;
	/** Opens the context menu of the list's empty space, as after a right-click below its rows. */
	readonly emptySpaceContextMenu?: boolean;
}

/** The Sessions header above the list. */
export interface ISessionsListFixtureHeader {
	/** Applied as a setting change after the header renders. */
	readonly newSessionButtonStyle?: NewSessionButtonStyle;
	/** Applied through the experiment treatment. */
	readonly newSessionButtonTreatment?: NewSessionButtonStyle;
	/** Shows New Session, Automations, and Customizations as navigation rows above the Sessions header. */
	readonly navigationShortcuts?: boolean;
	readonly automationsEnabled?: boolean;
	/** Customization count exposed in the navigation row's accessibility label. */
	readonly customizationsCount?: number;
	/** Shows the Customizations navigation row's migrations-available indicator. */
	readonly customizationMigrationsAvailable?: boolean;
	/** Describes the Customizations navigation row's badge, which shows none unless given. */
	readonly customizationsBadge?: string;
	/** Opens the New split button's menu. */
	readonly newMenuOpen?: boolean;
}

/** Everything a sessions list fixture renders. */
export interface ISessionsListFixtureState {
	readonly sessions: readonly ISessionsListFixtureSession[];
	readonly groups?: readonly ISessionsListFixtureGroup[];
	/** Comparisons reference fixture-local group ids. */
	readonly comparisons?: readonly ISessionComparison[];
	readonly view?: ISessionsListFixtureView;
	readonly interaction?: ISessionsListFixtureInteraction;
	/** Renders the Sessions header above the list. */
	readonly header?: ISessionsListFixtureHeader;
	/** Configuration values by setting id. */
	readonly settings?: Readonly<Record<string, unknown>>;
	/** Environments, each served by a provider whose id is the environment's id, for sessions to name as their `providerId`. */
	readonly environments?: readonly ISessionEnvironment[];
	/** Room around the list, e.g. for an onboarding callout. */
	readonly frame?: { readonly width: number; readonly height: number };
	/** The Agents window's workspaces, which Group by Workspace lists while it separates groups and workspaces. */
	readonly workspaces?: readonly IRecentSessionWorkspace[];
	/** Section ids pinned as headers, such as `workspace:<label>`, in pin order. */
	readonly pinnedSections?: readonly string[];
}

/** A rendered sessions list fixture. */
export interface ISessionsListFixture {
	readonly list: TestSessionsList;
	readonly container: HTMLElement;
	readonly listHost: HTMLElement;
	readonly instantiationService: TestInstantiationService;
	/** Built sessions by fixture id, with handles to change their state. */
	readonly sessions: ReadonlyMap<string, ITestSession>;
	resolve(row: SessionsListFixtureRow): SessionsListItemReference;
}

/** Defines a themed fixture that renders the given state. */
export function defineSessionsListFixture(
	state: ISessionsListFixtureState,
	options: Omit<ComponentFixtureOptions, 'render'> & { readonly afterRender?: (fixture: ISessionsListFixture, context: ComponentFixtureContext) => void | Promise<void> } = {},
): ReturnType<typeof defineComponentFixture> {
	const { afterRender, ...fixtureOptions } = options;
	return defineComponentFixture({
		...fixtureOptions,
		render: async context => {
			const fixture = await renderSessionsListFixture(context, state);
			await afterRender?.(fixture, context);
		},
	});
}

//#endregion

//#region Services

/** Production timers settle within this delay, e.g. the 50ms menu debounce and next-frame list updates. */
const SETTLE_DELAY = 100;

/** The sessions list still reads this Copilot-internal service (#320480); fixtures stub it by id instead of importing it. */
const IFixtureAgentSessionsService = createDecorator<object>('agentSessions');

export class FixtureActionViewItemService extends Disposable implements IActionViewItemService {
	declare _serviceBrand: undefined;

	private readonly providers = new Map<string, IActionViewItemFactory>();
	private readonly changeEmitter = this._register(new Emitter<MenuId>());
	readonly onDidChange = this.changeEmitter.event;

	register(menu: MenuId, commandId: string | MenuId, provider: IActionViewItemFactory, event?: Event<unknown>): IDisposable {
		const key = `${menu.id}/${commandId instanceof MenuId ? commandId.id : commandId}`;
		this.providers.set(key, provider);
		const listener = event?.(() => this.changeEmitter.fire(menu));
		return toDisposable(() => {
			listener?.dispose();
			this.providers.delete(key);
		});
	}

	lookUp(menu: MenuId, commandId: string | MenuId): IActionViewItemFactory | undefined {
		return this.providers.get(`${menu.id}/${commandId instanceof MenuId ? commandId.id : commandId}`);
	}
}

type MenuActionGroups = [string, Array<MenuItemAction | SubmenuItemAction>][];

/**
 * Renders context menus in the fixture with the production menu widget and
 * styles, where the shared fixture services show nothing.
 */
export class FixtureContextMenuService extends Disposable implements IContextMenuService {
	declare readonly _serviceBrand: undefined;

	private readonly shownMenu = this._register(new MutableDisposable());
	private readonly onDidShowContextMenuEmitter = this._register(new Emitter<void>());
	readonly onDidShowContextMenu = this.onDidShowContextMenuEmitter.event;
	private readonly onDidHideContextMenuEmitter = this._register(new Emitter<void>());
	readonly onDidHideContextMenu = this.onDidHideContextMenuEmitter.event;

	constructor(
		private readonly container: HTMLElement,
		private readonly focus: (target: { focus(): void }) => void,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super();
	}

	showContextMenu(menuDelegate: IContextMenuDelegate | IContextMenuMenuDelegate): void {
		const delegate = ContextMenuMenuDelegate.transform(menuDelegate, this.menuService, this.contextKeyService);
		const actions = delegate.getActions();
		if (!actions.length) {
			return;
		}
		this.shownMenu.clear();

		const store = new DisposableStore();
		if (DOM.getComputedStyle(this.container).position === 'static') {
			this.container.style.position = 'relative';
		}
		// Like the product context view: below and left-aligned to the anchor.
		const anchor = getAnchorRect(delegate.getAnchor());
		const origin = DOM.getDomNodePagePosition(this.container);
		const view = DOM.append(this.container, DOM.$('.context-view'));
		store.add(toDisposable(() => view.remove()));
		view.style.left = `${anchor.left - origin.left}px`;
		view.style.top = `${anchor.top + anchor.height - origin.top}px`;
		view.style.zIndex = '2575';
		const className = delegate.getMenuClassName?.();
		if (className) {
			view.classList.add(...className.split(' '));
		}

		const actionRunner = delegate.actionRunner ?? store.add(new ActionRunner());
		const menu = store.add(new Menu(view, actions, {
			actionViewItemProvider: delegate.getActionViewItem,
			context: delegate.getActionsContext?.() ?? null,
			actionRunner,
			getKeyBinding: delegate.getKeyBinding ?? (action => this.keybindingService.lookupKeybinding(action.id)),
			getGroupTitle: getMenuActionGroupTitle,
		}, defaultMenuStyles));
		// Like the product context view, moved left as far as it needs to fit, as a menu opened near the right edge would not
		const overflow = view.offsetLeft + view.offsetWidth - this.container.clientWidth;
		if (overflow > 0) {
			view.style.left = `${Math.max(0, view.offsetLeft - overflow)}px`;
		}
		store.add(menu.onDidCancel(() => this.shownMenu.clear()));
		store.add(actionRunner.onDidRun(event => {
			this.shownMenu.clear();
			if (event.error) {
				onUnexpectedError(event.error);
			}
		}));
		store.add(toDisposable(() => {
			delegate.onHide?.(false);
			this.onDidHideContextMenuEmitter.fire();
		}));
		this.shownMenu.value = store;
		this.focus({
			focus: () => {
				const selection = getContextMenuAutoSelectItem(delegate, actions);
				if (typeof selection === 'number') {
					menu.focus(selection);
				} else {
					menu.focus(selection);
				}
			},
		});
		this.onDidShowContextMenuEmitter.fire();
	}
}

/** The wording the shared archive action registrations use; each fixture's menus show its own wording. */
const REGISTERED_ARCHIVE_WORDING = ChatSessionArchiveActionWording.Archive;

/**
 * Whether the Sessions header shows its New menu, which the Agents window shows where the sidebar shows no New Session row
 * above the header.
 */
const FixtureHeaderNewContext = new RawContextKey<boolean>('sessionsListFixtureHeaderNew', false);

/**
 * Production menus, plus the header's New Session action, which the fixture
 * bundle does not register. Archive actions show in this fixture's wording.
 */
class SessionsListFixtureMenuService extends MenuService {
	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(commandService, keybindingService, storageService);
	}

	/** The New menu's groups, as its contributions fill it: the ways to start a session, then New Workspace... and New Group... while workspaces are on. */
	private getNewMenuGroups(contextKeyService: IContextKeyService): [string, MenuItemAction[]][] {
		const item = (command: { id: string; title: string; icon?: ThemeIcon }) => new MenuItemAction(command, undefined, undefined, undefined, undefined, contextKeyService, this.commandService);
		const workspacesOn = SessionWorkspacesEnabledContext.getValue(contextKeyService) && SessionWorkspaceEditorAvailableContext.getValue(contextKeyService);
		const groups: [string, MenuItemAction[]][] = [['1_new', [
			item({ id: NEW_SESSION_ACTION_ID, title: 'New Session', icon: Codicon.add }),
			item({ id: 'sessionsView.newQuickChat', title: 'New Quick Chat' }),
			item({ id: 'workbench.action.sessions.newSession.pickFolderQuickPick', title: 'New Session in Folder...' }),
		]]];
		if (workspacesOn) {
			groups.push(['2_workspace', [item({ id: NEW_SESSION_WORKSPACE_COMMAND_ID, title: 'New Workspace...' })]]);
			if (SessionsViewGroupingContext.getValue(contextKeyService) !== SessionsGrouping.Inbox) {
				groups.push(['3_group', [item({ id: NEW_SESSION_GROUP_COMMAND_ID, title: 'New Group...' })]]);
			}
		}
		return groups;
	}

	override createMenu(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuCreateOptions): IMenu {
		if (id === Menus.SidebarSessionsNew) {
			return { onDidChange: Event.None, getActions: () => this.getNewMenuGroups(contextKeyService), dispose: () => { } };
		}
		if (id === Menus.SidebarSessionsHeader) {
			const newMenu = new SubmenuItemAction({ submenu: Menus.SidebarSessionsNew, title: 'New', icon: Codicon.add }, undefined, Separator.join(...this.getNewMenuGroups(contextKeyService).map(([, actions]) => actions)));
			const menu = super.createMenu(id, contextKeyService, options);
			return {
				onDidChange: menu.onDidChange,
				getActions: actionOptions => {
					const actions: SubmenuItemAction[] = FixtureHeaderNewContext.getValue(contextKeyService) ? [newMenu] : [];
					for (const [, entries] of menu.getActions(actionOptions)) {
						for (const entry of entries) {
							if (entry instanceof SubmenuItemAction && entry.item.submenu === Menus.SessionsViewGrouping) {
								actions.push(entry);
							}
						}
					}
					return actions.length ? [['navigation', actions]] : [];
				},
				dispose: () => menu.dispose(),
			};
		}
		const menu = super.createMenu(id, contextKeyService, options);
		return {
			onDidChange: menu.onDidChange,
			getActions: actionOptions => this.applyArchiveWording(menu.getActions(actionOptions), contextKeyService, actionOptions),
			dispose: () => menu.dispose(),
		};
	}

	override getMenuActions(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuActionOptions): MenuActionGroups {
		if (id === Menus.SidebarSessionsNew) {
			return this.getNewMenuGroups(contextKeyService);
		}
		return this.applyArchiveWording(super.getMenuActions(id, contextKeyService, options), contextKeyService, options);
	}

	/**
	 * Shows the shared archive action registrations in this fixture's wording.
	 * Both wordings define the same command ids, menus, and conditions, so this
	 * wording's action descriptors replace the registered presentation by id.
	 */
	private applyArchiveWording(groups: MenuActionGroups, contextKeyService: IContextKeyService, options: IMenuActionOptions | undefined): MenuActionGroups {
		const wording = getChatSessionArchiveActionWording(this.configurationService);
		if (wording === REGISTERED_ARCHIVE_WORDING) {
			return groups;
		}
		const commands = getArchiveWordingCommands(wording);
		return groups.map(([group, actions]) => [group, actions.map(action => {
			if (!(action instanceof MenuItemAction)) {
				return action;
			}
			const command = commands.get(action.id);
			if (!command) {
				return action;
			}
			const { title, shortTitle, icon, tooltip, toggled } = command;
			return new MenuItemAction({ ...action.item, title, shortTitle, icon, tooltip, toggled }, action.alt?.item, options, action.hideActions, action.menuKeybinding, contextKeyService, this.commandService);
		})]);
	}
}

const archiveWordingCommands = new Map<ChatSessionArchiveActionWording, ReadonlyMap<string, ICommandAction>>();

/** A wording's archive action descriptors by command id, read from the production actions without registering them. */
function getArchiveWordingCommands(wording: ChatSessionArchiveActionWording): ReadonlyMap<string, ICommandAction> {
	let commands = archiveWordingCommands.get(wording);
	if (!commands) {
		commands = new Map(getSessionsArchiveActionConstructors(wording).map(ctor => {
			const { desc } = new ctor();
			return [desc.id, desc];
		}));
		archiveWordingCommands.set(wording, commands);
	}
	return commands;
}

/** A live sessions catalog: renames, archiving, and read state update the rendered sessions. */
class FixtureSessionsManagementService extends mock<ISessionsManagementService>() {
	override readonly archivedSessionItems = constObservable<IChatSessionItemArchiveState>({ available: false, state: 'loaded' });
	private readonly store = new DisposableStore();
	private readonly changeEmitter = this.store.add(new Emitter<ISessionsChangeEvent>());
	private readonly archiveEmitter = this.store.add(new Emitter<ISession>());
	private readonly unarchiveEmitter = this.store.add(new Emitter<ISession>());
	override readonly onDidChangeSessions = this.changeEmitter.event;
	override readonly onDidArchiveSession = this.archiveEmitter.event;
	override readonly onDidUnarchiveSession = this.unarchiveEmitter.event;
	override readonly onDidChangeSessionTypes = Event.None;
	override readonly onDidStartSession = Event.None;
	override readonly onWillSendRequest = Event.None;
	override readonly onDidSendRequest = Event.None;
	override readonly onDidDeleteSession = Event.None;
	override readonly onDidDeleteChat = Event.None;
	override readonly onDidRenameChat = Event.None;
	override readonly onDidRenameSession = Event.None;
	override readonly onDidReplaceSession = Event.None;
	override readonly onDidDiscardNewSession = Event.None;
	override readonly onDidReplaceNewDraftSession = Event.None;
	override readonly onDidAcceptNewSessionRequest = Event.None;
	override readonly onDidEndNewSessionRequest = Event.None;
	override readonly onDidMoveChat = Event.None;

	constructor(private readonly sessions: ReadonlyMap<string, ITestSession>) {
		super();
	}

	override getSessions(): ISession[] {
		return [...this.sessions.values()].map(session => session.session);
	}

	override canMoveChat(): boolean {
		return false;
	}

	override canMoveSessionUnder(): boolean {
		return false;
	}

	override getSession(resource: URI): ISession | undefined {
		return this.find(resource)?.session;
	}

	override async markRead(session: ISession): Promise<void> {
		this.find(session.resource)?.mainChat.isRead.set(true, undefined);
	}

	override async markUnread(session: ISession): Promise<void> {
		this.find(session.resource)?.mainChat.isRead.set(false, undefined);
	}

	override async markAllRead(sessions: readonly ISession[]): Promise<void> {
		for (const session of sessions) {
			await this.markRead(session);
		}
	}

	override async renameSession(session: ISession, title: string): Promise<void> {
		this.find(session.resource)?.title.set(title, undefined);
	}

	override async renameChat(session: ISession, chatUri: URI, title: string): Promise<void> {
		this.findChat(session, chatUri)?.title.set(title, undefined);
	}

	override async archiveChat(session: ISession, chat: IChat): Promise<void> {
		this.findChat(session, chat.resource)?.isArchived.set(true, undefined);
		this.changeEmitter.fire({ added: [], removed: [], changed: [session] });
	}

	override async unarchiveChat(session: ISession, chat: IChat): Promise<void> {
		this.findChat(session, chat.resource)?.isArchived.set(false, undefined);
		this.changeEmitter.fire({ added: [], removed: [], changed: [session] });
	}

	override async archiveSession(session: ISession): Promise<void> {
		this.find(session.resource)?.isArchived.set(true, undefined);
		this.archiveEmitter.fire(session);
		this.changeEmitter.fire({ added: [], removed: [], changed: [session] });
	}

	override async unarchiveSession(session: ISession): Promise<void> {
		this.find(session.resource)?.isArchived.set(false, undefined);
		this.unarchiveEmitter.fire(session);
		this.changeEmitter.fire({ added: [], removed: [], changed: [session] });
	}

	override async cancelCurrentRequest(): Promise<void> { }
	override async sendRequestInBackground(): Promise<void> { }

	override async importSession(): Promise<void> { }

	dispose(): void {
		this.store.dispose();
	}

	private find(resource: URI): ITestSession | undefined {
		return [...this.sessions.values()].find(session => isEqual(session.session.resource, resource));
	}

	private findChat(session: ISession, chatUri: URI): ITestChat | undefined {
		const chats = this.find(session.resource)?.chats.values() ?? [];
		return [...chats].find(chat => isEqual(chat.chat.resource, chatUri));
	}
}

let archiveActions: { readonly contribution: SessionsArchiveActionsContribution; refs: number } | undefined;

/**
 * Registers the production archive actions while any fixture is mounted. Both
 * wordings share command ids, so they are registered once and never switched:
 * {@link SessionsListFixtureMenuService} shows them in each fixture's wording,
 * which keeps concurrently mounted fixtures independent.
 */
export function acquireArchiveActions(): IDisposable {
	archiveActions ??= {
		contribution: new SessionsArchiveActionsContribution(new TestConfigurationService({ [ChatSessionArchiveActionWordingSettingId]: REGISTERED_ARCHIVE_WORDING })),
		refs: 0,
	};
	const acquired = archiveActions;
	acquired.refs++;
	return toDisposable(() => {
		if (--acquired.refs === 0) {
			acquired.contribution.dispose();
			archiveActions = undefined;
		}
	});
}

function collectApprovals(state: ISessionsListFixtureState, sessions: ReadonlyMap<string, ITestSession>): Map<string, IAgentSessionApprovalInfo> {
	const approvals = new Map<string, IAgentSessionApprovalInfo>();
	const add = (resource: URI, command: string, since: Date) => approvals.set(resource.toString(), {
		approvalId: resource.toString(),
		kind: AgentSessionApprovalKind.Terminal,
		label: command,
		languageId: 'shellscript',
		since,
		confirm: () => { },
	});
	for (const spec of state.sessions) {
		const session = sessions.get(spec.id)!;
		const since = session.session.updatedAt.get();
		if (spec.approvalCommand !== undefined) {
			add(session.mainChat.chat.resource, spec.approvalCommand, since);
		}
		for (const chat of spec.chats ?? []) {
			if (chat.approvalCommand !== undefined) {
				add(session.chats.get(chat.id)!.chat.resource, chat.approvalCommand, since);
			}
		}
	}
	return approvals;
}

//#endregion

//#region Rendering

/**
 * Renders the production sessions list for the given state. Sessions, groups,
 * and pins flow through the real list-state services and toolbars show the
 * production actions, so a fixture only describes data and interaction.
 */
/** The services, sessions and list state that a sessions list fixture renders with. */
interface ISessionsListFixtureServices {
	readonly instantiationService: TestInstantiationService;
	readonly sessions: ReadonlyMap<string, ITestSession>;
	readonly getSession: (id: string) => ITestSession;
	readonly resolve: (row: SessionsListFixtureRow) => SessionsListItemReference;
	readonly approvalModel: AgentSessionApprovalModel;
	readonly groupIds: Map<string, string>;
}

async function createSessionsListFixtureServices(context: ComponentFixtureContext, state: ISessionsListFixtureState): Promise<ISessionsListFixtureServices> {
	const { container, disposableStore } = context;
	const view = state.view ?? {};
	const header = state.header;

	const sessions = new Map(state.sessions.map(spec => [spec.id, buildTestSession(spec)]));
	const getSession = (id: string): ITestSession => {
		const session = sessions.get(id);
		if (!session) {
			throw new Error(`Unknown fixture session '${id}'.`);
		}
		return session;
	};
	const approvals = collectApprovals(state, sessions);
	const approvalModel = new class extends mock<AgentSessionApprovalModel>() {
		override getApproval(resource: URI): IObservable<IAgentSessionApprovalInfo | undefined> {
			return constObservable(approvals.get(resource.toString()));
		}
	}();
	const visibleSessions = state.sessions.filter(spec => spec.sticky).map(spec => new class extends mock<ITestSessionWithChat>() {
		override readonly sessionId = spec.id;
		override readonly sticky: IObservable<boolean> = constObservable(true);
	}());
	const newSessionButtonStyle = header?.newSessionButtonStyle ?? header?.newSessionButtonTreatment;
	const newSessionKeybinding = newSessionButtonStyle || header?.navigationShortcuts ? createUSLayoutResolvedKeybinding(KeyMod.CtrlCmd | KeyCode.KeyN, OS) : undefined;

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: context.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.defineInstance(IQuickInputService, new TestQuickInputService());
			reg.defineInstance(IStorageService, disposableStore.add(new InMemoryStorageService()));
			reg.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() { }());
			reg.defineInstance(IAICustomizationItemsModel, new class extends mock<IAICustomizationItemsModel>() { }());
			reg.defineInstance(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
				override readonly activeSessionResource = constObservable(URI.parse('copilot:/fixture'));
				override getActiveDescriptor() { return { id: 'copilot', label: 'Copilot', icon: Codicon.copilot }; }
			}());
			reg.defineInstance(IAICustomizationWorkspaceService, new class extends mock<IAICustomizationWorkspaceService>() { }());
			reg.defineInstance(IMcpService, new class extends mock<IMcpService>() { }());
			reg.defineInstance(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() { }());
			reg.defineInstance(ICustomizationMigrationService, new class extends mock<ICustomizationMigrationService>() { }());
			reg.define(IContextKeyService, ContextKeyService);
			reg.define(IMenuService, SessionsListFixtureMenuService);
			reg.defineInstance(IActionViewItemService, new FixtureActionViewItemService());
			reg.define(IListService, ListService);
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			reg.defineInstance(IProductService, TestProductService);
			reg.defineInstance(ISessionsManagementService, new FixtureSessionsManagementService(sessions));
			reg.define(ISessionsListPresentation, DefaultSessionsListPresentation);
			reg.defineInstance(IPinnedCanvasService, new class extends mock<IPinnedCanvasService>() {
				override readonly enabled = constObservable(false);
				override readonly entries = constObservable([]);
				override readonly selected = constObservable(undefined);
			}());
			reg.defineInstance(ISideChatPlacementService, { _serviceBrand: undefined, inSidePane: constObservable(false) });
			reg.define(ISessionsListModelService, SessionsListModelService);
			reg.define(ISessionsListUndoService, SessionsListUndoService);
			reg.define(ISessionGroupsService, SessionGroupsService);
			reg.define(ISessionAgentMergeService, SessionAgentMergeService);
			reg.defineInstance(ISessionWorkspacesService, new TestSessionWorkspacesService(state.workspaces));
			reg.define(ISessionSectionOrderService, SessionSectionOrderService);
			const reducedMotion = view.reducedMotion;
			if (reducedMotion !== undefined) {
				reg.defineInstance(IAccessibilityService, new class extends TestAccessibilityService {
					override isMotionReduced(): boolean { return reducedMotion; }
				}());
			}
			if (newSessionKeybinding) {
				reg.defineInstance(IKeybindingService, new class extends MockKeybindingService {
					override lookupKeybinding(commandId: string) {
						return commandId === NEW_SESSION_ACTION_ID ? newSessionKeybinding : undefined;
					}

					override lookupKeybindings(commandId: string) {
						return commandId === NEW_SESSION_ACTION_ID ? [newSessionKeybinding] : [];
					}
				}());
			}
			reg.defineInstance(IEditorGroupsService, new TestEditorGroupsService());
			reg.defineInstance(IEditorService, new class extends mock<IEditorService>() {
				override readonly onDidActiveEditorChange = Event.None;
				override readonly activeEditor = undefined;
			}());
			reg.defineInstance(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() { }());
			reg.defineInstance(IChatService, new class extends mock<IChatService>() {
				override readonly chatModels: IObservable<Iterable<IChatModel>> = constObservable([]);
				override readonly onDidAcceptRequest = Event.None;
				override readonly onDidPerformUserAction = Event.None;
			}());
			reg.defineInstance(IFixtureAgentSessionsService, {
				model: { observeSession: () => constObservable(undefined) },
			});
			const sessionsService = new class extends mock<ISessionsService>() {
				readonly gridShown: IObservable<readonly (ITestSessionWithChat | undefined)[]> = constObservable(visibleSessions);
				override readonly slotPanes = testGridPanes(this.gridShown);
				readonly activeSession: IObservable<ITestSessionWithChat | undefined> = constObservable(undefined);
			}();
			reg.defineInstance(ISessionsService, sessionsService);
			reg.defineInstance(ISessionsNavigationService, navigationServiceOf(sessionsService));
			reg.defineInstance(ISessionHostService, sessionHostServiceOf(disposableStore, { mainWindowActiveSession: constObservable(undefined), gridShown: constObservable(visibleSessions), windowSessions: constObservable([]) }));
			reg.define(ISessionHost, MainWindowSessionHost);
			reg.defineInstance(IAgentHostFilterService, new class extends mock<IAgentHostFilterService>() {
				override readonly onDidChange = Event.None;
				override readonly selectedHostId = undefined;
				override readonly selectedHost = undefined;
			}());
			reg.defineInstance(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
				private readonly providers = (state.environments ?? []).map(environment => upcastPartial<ISessionsProvider>({ id: environment.id, environment }));
				override readonly onDidChangeProviders = Event.None;
				override getProviders() { return this.providers; }
				override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined { return this.providers.find(provider => provider.id === providerId) as T | undefined; }
			}());
			reg.defineInstance(IChatSessionAttentionService, new class extends mock<IChatSessionAttentionService>() { override readonly onDidChangeAttention = Event.None; override getAttention() { return undefined; } }());
			reg.defineInstance(IVoicePlaybackService, new class extends mock<IVoicePlaybackService>() {
				override readonly pendingResponseVersion: IObservable<number> = constObservable(0);
				override hasPendingResponse() { return false; }
			}());
			reg.defineInstance(IAutomationService, new class extends mock<IAutomationService>() {
				override readonly automations = constObservable([]);
				override readonly runs = constObservable([]);
				override readonly catalogueState = constObservable('ready' as const);
			}());
			reg.defineInstance(IWorkbenchAssignmentService, new class extends mock<IWorkbenchAssignmentService>() {
				override readonly onDidRefetchAssignments = Event.None;
				override async getTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
					return name === NEW_SESSION_BUTTON_STYLE_TREATMENT ? header?.newSessionButtonTreatment as T | undefined : undefined;
				}
			}());
			reg.defineInstance(IUriIdentityService, new class extends mock<IUriIdentityService>() {
				override readonly extUri = new ExtUri(() => true);
			}());
			reg.defineInstance(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
				override readonly onDidChangeSentiment = Event.None;
				override readonly sentiment: IChatSentiment = {};
			}());
			reg.defineInstance(ICustomViewService, new class extends mock<ICustomViewService>() {
				override readonly activeCustomView = constObservable(undefined);
				override hideCustomView(): void { }
			}());
			reg.defineInstance(IScheduledChatsService, new class extends mock<IScheduledChatsService>() {
				override readonly enabled = constObservable(false);
				override readonly items = constObservable([]);
				override readonly claimedDraftIds = constObservable(new Set<string>());
			}());
			reg.define(ISessionsViewLocator, SessionsViewLocator);
			reg.defineInstance(IAgentsModeService, new class extends mock<IAgentsModeService>() {
				override readonly windowFolders = [];
				override readonly isActive = false;
				override readonly onWillChange = Event.None;
				override readonly onDidChange = Event.None;
			}());
			reg.defineInstance(ISessionDraftsService, new class extends mock<ISessionDraftsService>() {
				override readonly enabled = constObservable(false);
				override readonly sections = constObservable([]);
				override readonly onDidOpenDraft = Event.None;
			}());
			reg.defineInstance(ISessionAttentionService, new class extends mock<ISessionAttentionService>() {
				override readonly sessionAttention = constObservable(new Map(state.sessions.flatMap(spec => spec.inboxAttention ? [[spec.id, { ...spec.inboxAttention, notificationIds: [], isHistoricalCompletion: false }] as const] : [])));
				override acquireSessionAttention() { return Disposable.None; }
			}());
			reg.defineInstance(ISessionInboxDecisionsService, new class extends mock<ISessionInboxDecisionsService>() {
				override readonly decisions = constObservable(new Map());
				override readonly hasPriorities = constObservable(undefined);
				override readonly prioritiesHintDismissed = constObservable(false);
			}());
		},
	});

	const failingCISessions = state.sessions.filter(spec => spec.hasFailingCI).map(spec => getSession(spec.id).session);
	instantiationService.stub(IContextMenuService, disposableStore.add(instantiationService.createInstance(FixtureContextMenuService, container, target => context.focus(target))));
	instantiationService.stubInstance(BlockedSessions, new class extends mock<BlockedSessions>() {
		override readonly blockedSessionsWithReasons = constObservable(failingCISessions.map(session => ({ session, reason: BlockedSessionReason.FailingCI, occurrenceId: 'failingCI:fixture' })));
		override readonly failingCIIncludingWorking = constObservable(new Map(failingCISessions.map(session => [session, new Set([session.mainChat.get().resource])])));
		override dispose = Disposable.None.dispose;
	}());

	const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
	// Pin the Linux screenshot font instead of depending on Chromium's generic monospace fallback.
	await configurationService.setUserConfiguration('editor', { fontFamily: 'Liberation Mono, monospace' });
	for (const [key, value] of Object.entries(state.settings ?? {})) {
		await configurationService.setUserConfiguration(key, value);
	}
	disposableStore.add(acquireArchiveActions());
	instantiationService.get(IMarkdownRendererService).setDefaultCodeBlockRenderer(instantiationService.createInstance(EditorMarkdownCodeBlockRenderer));

	const contextKeyService = instantiationService.get(IContextKeyService);
	ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
	SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(!!state.workspaces);
	SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(!!state.workspaces);
	SessionsViewGroupingContext.bindTo(contextKeyService).set(view.grouping ?? SessionsGrouping.Workspace);
	if (view.sorting !== undefined) {
		SessionsViewSortingContext.bindTo(contextKeyService).set(view.sorting);
	}
	if (view.separateGroupsAndWorkspaces !== undefined) {
		SessionsViewSeparateGroupsAndWorkspacesContext.bindTo(contextKeyService).set(view.separateGroupsAndWorkspaces);
	}
	FixtureHeaderNewContext.bindTo(contextKeyService).set(!header?.navigationShortcuts);
	// Phone layout drives both the visual CSS class and the tree delegate's row heights.
	if (view.phone) {
		IsPhoneLayoutContext.bindTo(contextKeyService).set(true);
	}
	if (header?.navigationShortcuts || header?.automationsEnabled) {
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
	}

	const groupIds = seedListState(instantiationService, state, getSession);
	const comparisons = (state.comparisons ?? []).map(comparison => {
		const groupId = groupIds.get(comparison.groupId);
		if (!groupId) {
			throw new Error(`Unknown comparison group '${comparison.groupId}'.`);
		}
		return { ...comparison, groupId };
	});
	instantiationService.stub(ISessionComparisonService, new class extends mock<ISessionComparisonService>() {
		override readonly comparisons = constObservable(comparisons);
		override getComparison(id: string) { return comparisons.find(comparison => comparison.id === id); }
		override getComparisonForSession(resource: URI) {
			return comparisons.find(comparison => comparison.participants.some(participant => isEqual(participant.sessionResource, resource)));
		}
	}());
	const resolve = (row: SessionsListFixtureRow): SessionsListItemReference => {
		if (hasKey(row, { group: true })) {
			const groupId = groupIds.get(row.group);
			if (!groupId) {
				throw new Error(`Unknown fixture group '${row.group}'.`);
			}
			return { group: groupId };
		}
		if (hasKey(row, { workspace: true })) {
			return { section: `workspace:${row.workspace}` };
		}
		if (hasKey(row, { section: true })) {
			return { section: row.section };
		}
		const session = getSession(row.session);
		if (row.chat === undefined) {
			return { session: session.session.resource };
		}
		const chat = session.chats.get(row.chat);
		if (!chat) {
			throw new Error(`Unknown chat '${row.chat}' of fixture session '${row.session}'.`);
		}
		return { session: session.session.resource, chat: chat.chat.resource };
	};

	return { instantiationService, sessions, getSession, resolve, approvalModel, groupIds };
}

export async function renderSessionsListFixture(context: ComponentFixtureContext, state: ISessionsListFixtureState): Promise<ISessionsListFixture> {
	const { container, disposableStore } = context;
	const view = state.view ?? {};
	const header = state.header;
	const interaction = state.interaction ?? {};
	const { instantiationService, sessions, getSession, resolve, approvalModel, groupIds } = await createSessionsListFixtureServices(context, state);
	const contextKeyService = instantiationService.get(IContextKeyService);

	const width = view.width ?? 340;
	const height = view.height ?? (view.phone ? 260 : header && !header.navigationShortcuts ? 180 : 220);
	container.style.width = `${state.frame?.width ?? width}px`;
	container.style.height = `${state.frame?.height ?? view.height ?? (view.phone ? 260 : 220)}px`;
	container.style.backgroundColor = 'var(--vscode-sideBar-background, var(--vscode-editor-background))';
	container.classList.add('agent-sessions-viewpane');
	if (state.frame) {
		container.style.position = 'relative';
	}
	if (view.phone) {
		container.classList.add('agent-sessions-workbench', 'phone-layout');
	}

	let listParent = container;
	let navigationContainer: HTMLElement | undefined;
	let renderedHeader: ISessionsHeaderElements | undefined;
	let findWidgetContainer: HTMLElement | undefined;
	if (header) {
		container.classList.add('agent-sessions-section');
		const content = DOM.append(container, DOM.$('.agent-sessions-content'));
		navigationContainer = DOM.append(content, DOM.$('.agent-sessions-navigation-container'));
		const sessionsHeaderContainer = DOM.append(content, DOM.$('.agent-sessions-header-container'));
		disposableStore.add(instantiationService.createInstance(NewSessionActionViewItemContribution));
		renderedHeader = renderSessionsHeader(sessionsHeaderContainer, false, instantiationService, contextKeyService, disposableStore, () => view.grouping ?? SessionsGrouping.Workspace);
		renderedHeader.toolbar?.refresh();
		findWidgetContainer = DOM.append(renderedHeader.row, DOM.$('.agent-sessions-find-widget-container'));
		findWidgetContainer.style.display = 'none';
		listParent = content;
	}
	const listHost = DOM.append(listParent, DOM.$(header ? '.agent-sessions-control-container' : 'div'));
	if (state.frame) {
		listHost.style.width = `${width}px`;
	}

	// Disposed before the list, so a held drag ends while the list can still clear its feedback.
	const interactionStore = disposableStore.add(new DisposableStore());
	const list = disposableStore.add(instantiationService.createInstance(TestSessionsList, listHost, {
		grouping: () => view.grouping ?? SessionsGrouping.Workspace,
		sorting: () => view.sorting ?? SessionsSorting.Created,
		compact: () => view.compact ?? false,
		enableNestedStatus: view.nestedStatus,
		separateGroupsAndWorkspaces: () => view.separateGroupsAndWorkspaces ?? false,
		scheduledSessionResources: constObservable(new Set(state.sessions
			.filter(spec => spec.hasScheduledMessages)
			.map(spec => getSession(spec.id).session.resource.toString()))),
		showNavigationShortcuts: () => header?.navigationShortcuts ?? false,
		customizationsCount: constObservable(header?.customizationsCount ?? 0),
		customizationMigrationsAvailable: constObservable(header?.customizationMigrationsAvailable ?? false),
		customizationsBadge: constObservable(header?.customizationsBadge),
		navigationContainer,
		findWidgetContainer,
		onSessionOpen: () => { },
		approvalModel,
	}));
	if (renderedHeader && findWidgetContainer) {
		disposableStore.add(showFindWidgetInHeader(list, renderedHeader, findWidgetContainer));
	}
	for (const spec of state.sessions) {
		if (spec.application) {
			const session = getSession(spec.id).session;
			list.filters.setExcluded({ kind: 'application', environment: session.environment, id: session.application.get().id }, false);
		}
	}
	if (view.showArchived ?? state.sessions.some(spec => spec.isArchived)) {
		list.setExcludeArchived(false);
	}
	list.layout(height, width);
	if (view.grouping === SessionsGrouping.Inbox && renderedHeader) {
		list.layout(Math.max(0, height - renderedHeader.row.offsetHeight - (navigationContainer?.offsetHeight ?? 0)), width);
	}
	if (view.collapsed === 'all') {
		list.collapseAllSections();
	} else {
		for (const row of view.collapsed ?? []) {
			setCollapsed(list, resolve(row), true);
		}
	}
	for (const row of view.expanded ?? []) {
		setCollapsed(list, resolve(row), false);
	}

	if (header) {
		await renderHeaderState(container, instantiationService, header);
	}

	await timeout(SETTLE_DELAY);
	if (interaction.search !== undefined) {
		typeSearch(list, findWidgetContainer, interaction.search);
	}
	applyInteraction(context, list, interaction, resolve, getSession, groupIds, interactionStore);
	await timeout(SETTLE_DELAY);

	return { list, container, listHost, instantiationService, sessions, resolve };
}

/** Seeds pins, groups, and group order through the list-state services, returning real group ids by fixture id. */
function seedListState(instantiationService: TestInstantiationService, state: ISessionsListFixtureState, getSession: (id: string) => ITestSession): Map<string, string> {
	const listModelService = instantiationService.get(ISessionsListModelService);
	for (const sectionId of state.pinnedSections ?? []) {
		listModelService.pinSection(sectionId);
	}
	for (const spec of state.sessions) {
		if (spec.pinned) {
			listModelService.pinSession(getSession(spec.id).session);
		}
		if (spec.inboxState !== undefined) {
			listModelService.setInboxState([getSession(spec.id).session], spec.inboxState);
		}
	}

	const groupsService = instantiationService.get(ISessionGroupsService);
	const groupIds = new Map<string, string>();
	// Groups created together share a timestamp, so persist the listed order explicitly.
	const topLevelIds: string[] = [];
	const lastSubgroupIds = new Map<string, string>();
	for (const group of state.groups ?? []) {
		const parentId = group.parent === undefined ? undefined : groupIds.get(group.parent);
		if (group.parent !== undefined && parentId === undefined) {
			throw new Error(`Fixture group '${group.id}' must be listed after its parent '${group.parent}'.`);
		}
		const created = groupsService.createGroup(group.name, (group.sessions ?? []).map(id => getSession(id).session.sessionId), parentId);
		if (group.icon !== undefined || group.color !== undefined) {
			groupsService.setGroupAppearance(created.id, {
				...(group.icon !== undefined ? { icon: group.icon } : {}),
				...(group.color !== undefined ? { color: group.color } : {}),
			});
		}
		groupIds.set(group.id, created.id);
		if (parentId === undefined) {
			topLevelIds.push(getSessionGroupSectionId(created.id));
		} else {
			const lastSubgroupId = lastSubgroupIds.get(parentId);
			groupsService.moveGroup(created.id, parentId, lastSubgroupId === undefined ? undefined : { siblingId: lastSubgroupId, position: 'after' });
			lastSubgroupIds.set(parentId, created.id);
		}
	}
	if (topLevelIds.length > 1) {
		const sectionOrderService = instantiationService.get(ISessionSectionOrderService);
		sectionOrderService.reorder(topLevelIds, topLevelIds[1], topLevelIds[0], 'after');
	}
	return groupIds;
}

function setCollapsed(list: TestSessionsList, item: SessionsListItemReference, collapsed: boolean): void {
	if (!list.setItemCollapsed(item, collapsed)) {
		throw new Error(`Expected a collapsible row for ${JSON.stringify(item)}.`);
	}
}

async function renderHeaderState(container: HTMLElement, instantiationService: TestInstantiationService, header: ISessionsListFixtureHeader): Promise<void> {
	await Promise.resolve();
	if (header.newSessionButtonStyle) {
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(NEW_SESSION_BUTTON_STYLE_SETTING, header.newSessionButtonStyle);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([NEW_SESSION_BUTTON_STYLE_SETTING]),
			change: { keys: [NEW_SESSION_BUTTON_STYLE_SETTING], overrides: [] },
			affectsConfiguration: configuration => configuration === NEW_SESSION_BUTTON_STYLE_SETTING,
		});
	}
	const newSessionButton = container.querySelector('.agent-sessions-header-row .action-item.new-split-button, .agent-sessions-header-row.inbox-layout .action-label.codicon-add');
	if (header.navigationShortcuts && newSessionButton) {
		throw new Error('Expected the New Session navigation row to replace the Sessions header New Session action.');
	}
	if (!header.navigationShortcuts && !newSessionButton) {
		throw new Error('Expected the production New Session action in the Sessions header.');
	}
	const style = header.newSessionButtonStyle ?? header.newSessionButtonTreatment;
	if (style === 'lightweight' && !container.querySelector('.agent-sessions-header-row .action-item.new-split-button.lightweight:not(.lightweight-keybinding-background)')) {
		throw new Error('Expected the New Session action to render the lightweight style.');
	}
	if (style === 'lightweightWithKeybindingBackground' && !container.querySelector('.agent-sessions-header-row .action-item.new-split-button.lightweight.lightweight-keybinding-background')) {
		throw new Error('Expected the New Session action to render the lightweight keybinding-background style.');
	}
	if (header.newMenuOpen) {
		const chevron = container.querySelector<HTMLElement>('.agent-sessions-header-row .action-item.new-split-button .codicon-drop-down-button');
		if (!chevron) {
			throw new Error('Expected the New split button\'s menu chevron.');
		}
		chevron.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
		if (!container.querySelector('.context-view')) {
			throw new Error('Expected the New split button\'s menu to open.');
		}
	}
}

/** Like the Sessions view, replaces the label and actions of the header with the find widget while it is open. */
function showFindWidgetInHeader(list: SessionsList, header: ISessionsHeaderElements, findWidgetContainer: HTMLElement): IDisposable {
	return list.onDidChangeFindOpenState(open => {
		findWidgetContainer.style.display = open ? '' : 'none';
		header.label.style.display = open ? 'none' : '';
		header.actions.style.display = open ? 'none' : '';
	});
}

/** Opens the find widget like the Sessions view, which shows its container first so it can take focus, and types the query. */
function typeSearch(list: SessionsList, findWidgetContainer: HTMLElement | undefined, query: string): void {
	if (!findWidgetContainer) {
		throw new Error('Searching needs the Sessions header, which hosts the find widget.');
	}
	findWidgetContainer.style.display = '';
	list.openFind();
	const input = findWidgetContainer.querySelector<HTMLInputElement>('.monaco-tree-type-filter input');
	if (!input) {
		throw new Error('Expected the find widget to open in the Sessions header.');
	}
	input.value = query;
	input.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

function applyInteraction(context: ComponentFixtureContext, list: TestSessionsList, interaction: ISessionsListFixtureInteraction, resolve: (row: SessionsListFixtureRow) => SessionsListItemReference, getSession: (id: string) => ITestSession, groupIds: ReadonlyMap<string, string>, interactionStore: DisposableStore): void {
	if (interaction.selected && !list.setSelectedItems(interaction.selected.map(resolve))) {
		throw new Error(`Expected selectable session or chat rows for ${JSON.stringify(interaction.selected)}.`);
	}
	if (interaction.focused && !list.setFocusedItem(resolve(interaction.focused))) {
		throw new Error(`Expected a row to focus for ${JSON.stringify(interaction.focused)}.`);
	}
	if (interaction.listFocused ?? (interaction.focused !== undefined)) {
		context.focus(list);
	}
	if (interaction.hovered) {
		context.container.classList.add('hovered');
		context.disposableStore.add(toDisposable(() => context.container.classList.remove('hovered')));
		if (interaction.hovered !== 'pane') {
			simulateHover(list, resolve(interaction.hovered), context.disposableStore);
		}
	}
	if (interaction.createGroupFrom) {
		list.createGroupFromSessions(interaction.createGroupFrom.map(id => getSession(id).session));
		if (!list.element.querySelector('.session-group-input input')) {
			throw new Error('Expected the new group to show its name editor.');
		}
	}
	if (interaction.createSubgroupIn) {
		const parentId = groupIds.get(interaction.createSubgroupIn);
		if (!parentId) {
			throw new Error(`Unknown fixture group '${interaction.createSubgroupIn}'.`);
		}
		list.createSubgroup(parentId);
		if (!list.element.querySelector('.session-group-input input')) {
			throw new Error('Expected the new subgroup to show its name editor.');
		}
	}
	if (interaction.dragging) {
		simulateDragOver(list, resolve(interaction.dragging.source), resolve(interaction.dragging.target), interaction.dragging.at, interactionStore);
	}
	if (interaction.renaming) {
		startRename(list, interaction.renaming, getSession, groupIds);
	}
	if (interaction.contextMenu) {
		openContextMenu(context.container, list, resolve(interaction.contextMenu));
	}
	if (interaction.emptySpaceContextMenu) {
		const rows = context.container.querySelector<HTMLElement>('.sessions-list-control .monaco-list-rows');
		if (!rows) {
			throw new Error('Expected the rows of the list.');
		}
		const { left, bottom, width } = rows.getBoundingClientRect();
		rows.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: left + width / 2, clientY: bottom - 4 }));
		if (!context.container.querySelector('.context-view .monaco-menu')) {
			throw new Error('Expected the context menu of the empty space to open.');
		}
	}
}

/** Right-clicks the row, which opens its production context menu in the fixture. */
function openContextMenu(container: HTMLElement, list: TestSessionsList, item: SessionsListItemReference): void {
	const row = list.getItemRow(item);
	if (!row) {
		throw new Error(`Expected a row to open the context menu of ${JSON.stringify(item)}.`);
	}
	const { left, top, width, height } = row.getBoundingClientRect();
	row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: left + width / 2, clientY: top + height / 2 }));
	if (!container.querySelector('.context-view .monaco-menu')) {
		throw new Error(`Expected the context menu of ${JSON.stringify(item)} to open.`);
	}
}

/** Starts dragging the source row and holds it over a part of the target row, ending the drag when the fixture is disposed. */
function simulateDragOver(list: TestSessionsList, source: SessionsListItemReference, target: SessionsListItemReference, at: 'top' | 'middle' | 'bottom', store: DisposableStore): void {
	const sourceRow = list.getItemRow(source);
	const targetRow = list.getItemRow(target);
	if (!sourceRow || !targetRow) {
		throw new Error(`Expected rows to drag ${JSON.stringify(source)} over ${JSON.stringify(target)}.`);
	}
	const dataTransfer = new DataTransfer();
	sourceRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
	store.add(toDisposable(() => (sourceRow.isConnected ? sourceRow : list.element.querySelector('.monaco-list'))?.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }))));
	const { left, top, height } = targetRow.getBoundingClientRect();
	const clientY = top + height * (at === 'top' ? 0.1 : at === 'bottom' ? 0.9 : 0.5);
	const dragOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientX: left + 10, clientY });
	// Synthetic events don't compute `offsetY`, which the list reads for the part of the row under the pointer.
	Object.defineProperty(dragOver, 'offsetY', { value: clientY - top });
	targetRow.dispatchEvent(dragOver);
}

function startRename(list: SessionsList, row: SessionsListFixtureRow, getSession: (id: string) => ITestSession, groupIds: ReadonlyMap<string, string>): void {
	if (hasKey(row, { group: true })) {
		const groupId = groupIds.get(row.group);
		if (!groupId) {
			throw new Error(`Unknown fixture group '${row.group}'.`);
		}
		list.beginRenameGroup(groupId);
		if (!list.element.querySelector('.session-group-input input')) {
			throw new Error(`Expected group '${row.group}' to show its name editor.`);
		}
		return;
	}
	if (!hasKey(row, { session: true })) {
		throw new Error('Only session, chat, and group rows can be renamed.');
	}
	const session = getSession(row.session);
	const chat = row.chat === undefined ? undefined : session.chats.get(row.chat);
	const started = chat
		? list.beginRenameChat(new SessionChatItem(session.session, chat.chat))
		: list.beginRenameSession(session.session);
	if (!started || !list.element.querySelector('.session-inline-rename-input input')) {
		throw new Error(`Expected ${JSON.stringify(row)} to show its inline rename editor.`);
	}
}

/**
 * Renders pointer hover on a row: the `.hovered` class stands in for CSS
 * `:hover`, and a `mouseover` drives JavaScript that reacts to the pointer,
 * such as the list revealing its scrollbar. Reapplied after list updates,
 * which can recycle row elements.
 */
function simulateHover(list: TestSessionsList, item: SessionsListItemReference, store: DisposableStore): void {
	let hoveredRow: HTMLElement | undefined;
	const apply = () => {
		const row = list.getItemRow(item);
		if (row === hoveredRow) {
			return;
		}
		hoveredRow?.classList.remove('hovered');
		hoveredRow = row;
		row?.classList.add('hovered');
		row?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
	};
	list.revealItem(item);
	apply();
	if (!hoveredRow) {
		throw new Error(`Expected a rendered row to hover for ${JSON.stringify(item)}.`);
	}
	store.add(list.onDidUpdate(apply));
	store.add(toDisposable(() => hoveredRow?.classList.remove('hovered')));
}

//#endregion

//#region Sessions view

/**
 * Renders the Sessions view as the Agents view of an editor window shows it: the real {@link SessionsView}, whose title
 * shows the actions of the sessions header and which offers no customizations, in the Primary Side Bar of a window without
 * any class of the Agents window, with the sessions of `state`.
 */
export interface ISessionsViewFixtureOptions {
	/** The workspaces, by label, of the editor window whose providers list only their sessions: the others are not listed. */
	readonly scopeWorkspaces?: readonly string[];
}

export async function renderSessionsViewFixture(context: ComponentFixtureContext, state: ISessionsListFixtureState, options: ISessionsViewFixtureOptions = {}): Promise<SessionsView> {
	const { container, disposableStore } = context;
	const scopeWorkspaces = options.scopeWorkspaces;
	if (scopeWorkspaces) {
		// The providers of a scoped editor window list only the sessions of its workspaces
		state = { ...state, sessions: state.sessions.filter(spec => !!spec.workspace && scopeWorkspaces.includes(spec.workspace)) };
	}
	const { instantiationService } = await createSessionsListFixtureServices(context, state);
	const width = state.view?.width ?? 300;
	const height = state.view?.height ?? 360;

	const viewContainer: ViewContainer = { id: 'workbench.view.agents', title: localize2('fixtureAgentsView', 'Sessions'), ctorDescriptor: new SyncDescriptor(class extends mock<IViewPaneContainer>() { }) };
	const viewDescriptor: IViewDescriptor = { id: SessionsViewId, name: localize2('fixtureSessionsView', 'Sessions'), ctorDescriptor: new SyncDescriptor(SessionsView), containerIcon: Codicon.agent };
	instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
		override readonly onDidChangeContainerLocation = Event.None;
		override readonly onDidChangeContainer = Event.None;
		override readonly onDidChangeLocation = Event.None;
		override getViewContainerByViewId() { return viewContainer; }
		override getDefaultContainerById() { return viewContainer; }
		override getViewDescriptorById() { return viewDescriptor; }
		override getViewLocationById() { return ViewContainerLocation.Sidebar; }
		override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
		override getViewContainerModel() {
			return new class extends mock<IViewContainerModel>() {
				override readonly onDidChangeContainerInfo = Event.None;
				override readonly onDidChangeActiveViewDescriptors = Event.None;
				override readonly visibleViewDescriptors = [viewDescriptor];
				override readonly activeViewDescriptors = [viewDescriptor];
			}();
		}
	}());
	instantiationService.stub(ILifecycleService, new class extends mock<ILifecycleService>() {
		override readonly startupKind = StartupKind.NewWindow;
		override phase = LifecyclePhase.Restored;
		override readonly onBeforeShutdown = Event.None;
		override readonly onWillShutdown = Event.None;
		override readonly onDidShutdown = Event.None;
		override async when(): Promise<void> { }
	}());
	instantiationService.stub(ICustomizationMigrationService, new class extends mock<ICustomizationMigrationService>() {
		override readonly onDidChangeCustomizations = Event.None;
	}());
	instantiationService.stub(IHostService, new class extends mock<IHostService>() {
		override readonly onDidChangeFocus = Event.None;
		override readonly hasFocus = true;
	}());
	instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
		override readonly mainContainer = container;
		override readonly onDidChangePartVisibility = Event.None;
		override isVisible() { return true; }
	}());
	instantiationService.stub(ISessionsHostLayoutService, new class extends mock<ISessionsHostLayoutService>() { }());
	instantiationService.stub(ISideChatPlacementService, { _serviceBrand: undefined, inSidePane: constObservable(false) });
	instantiationService.stub(IPinnedCanvasService, new class extends mock<IPinnedCanvasService>() {
		override readonly enabled = constObservable(false);
		override readonly entries = constObservable([]);
		override readonly selected = constObservable(undefined);
	}());
	instantiationService.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
		override readonly onDidChangeSentiment = Event.None;
		override readonly sentiment: IChatSentiment = {};
		override readonly sentimentObs = constObservable<IChatSentiment>({});
	}());
	instantiationService.stub(IFocusedSessionHostService, new class extends mock<IFocusedSessionHostService>() { }());
	instantiationService.stub(IWorkspaceFolderRepositories, new class extends mock<IWorkspaceFolderRepositories>() {
		override readonly folders = constObservable([]);
		override readonly repositories = constObservable([]);
		override readonly gitHubRepositories = constObservable([]);
	}());
	instantiationService.stub(IAICustomizationMcpServerCountService, new class extends mock<IAICustomizationMcpServerCountService>() { }());
	instantiationService.stub(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() { }());
	instantiationService.stub(IAgentHostToolSetEnablementService, new class extends mock<IAgentHostToolSetEnablementService>() { }());
	instantiationService.stub(IAgentsWindowExtensionSuggestionsService, new class extends mock<IAgentsWindowExtensionSuggestionsService>() {
		override readonly showBadge = constObservable(false);
	}());
	instantiationService.stub(ISessionWorktreeCleanupService, new class extends mock<ISessionWorktreeCleanupService>() {
		override readonly suggestion = constObservable(undefined);
		override async activate() { }
	}());

	// The Primary Side Bar of an editor window, whose single view shows the actions of its header in its title
	container.classList.add('monaco-workbench');
	container.style.width = `${width}px`;
	container.style.height = `${height}px`;
	const sideBar = DOM.append(container, DOM.$('.part.sidebar.left'));
	sideBar.style.width = '100%';
	sideBar.style.height = '100%';
	sideBar.style.backgroundColor = 'var(--vscode-sideBar-background)';
	const paneView = DOM.append(DOM.append(sideBar, DOM.$('.content')), DOM.$('.monaco-pane-view'));
	paneView.style.height = '100%';

	const view = disposableStore.add(instantiationService.createInstance(SessionsView, {
		id: SessionsViewId,
		title: 'Sessions',
		headerInTitle: true,
		showNavigation: false,
		minimumBodySize: 0,
		maximumBodySize: Number.POSITIVE_INFINITY,
		scoped: scopeWorkspaces && constObservable(true),
	} satisfies ISessionsViewOptions));
	view.render();
	paneView.appendChild(view.element);
	view.setVisible(true);
	view.orthogonalSize = width;
	// As the split view of a pane view sizes its panes
	view.element.style.height = `${height}px`;
	view.layout(height);

	await timeout(SETTLE_DELAY);
	return view;
}

//#endregion
