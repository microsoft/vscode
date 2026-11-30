/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { SubmenuAction } from '../../../../../base/common/actions.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { $, getActiveElement } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, retry, timeout } from '../../../../../base/common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { isICommandActionToggleInfo } from '../../../../../platform/action/common/action.js';
import { ActionWidgetService, IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { getActionBarActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ChatExternalSessionsMode } from '../../../../../platform/chat/common/chatSettings.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextMenuHandler } from '../../../../../platform/contextview/browser/contextMenuHandler.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IInputOptions, IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../../workbench/common/contextkeys.js';
import { IWorkspaceContextService, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { ChatConfiguration } from '../../../../../workbench/contrib/chat/common/constants.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { findOnboardingTarget } from '../../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IAgentsModeService, IAgentsModeWillChangeEvent } from '../../../../../workbench/services/agentsMode/common/agentsMode.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IWorkbenchWorkspaceContextService } from '../../../../../workbench/services/workspaces/common/workbenchWorkspaceContextService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentHostSessionsProvider, LocalAgentHostRegistration } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { IsPhoneLayoutContext, SessionIsArchivedContext, SessionIsReadContext, SessionItemIsMultiSelectionContext, SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID, ARCHIVE_SESSION_COMMAND_ID, SHOW_SESSION_APPLICATION_FILTERS_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { AutomationSessionsListMode, SESSIONS_LIST_FILTER_CHIPS_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, SESSIONS_SEND_LATER_ENABLED_SETTING, SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISession, ISessionChangeset, ISessionChangesetOperation, ISessionEnvironment, ISessionWorkspace, SessionChangesetOperationScope, SessionChangesetOperationStatus, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionAttentionService, IInboxSessionAttention, InboxNotificationPriority, InboxTab } from '../../../../../workbench/contrib/sessions/common/sessionAttentionService.js';
import { buildTestSession } from '../../../../../workbench/contrib/sessions/test/common/testSessionBuilder.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { getSessionArchiveOnboardingTargetId } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListRenderers.js';
import { SessionItemCanAcknowledgeContext, SessionItemCanMergePullRequestContext, SessionItemContextMenuId, SessionItemInboxStateContext, SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { getInboxPullRequestMergeOperation, SessionInboxSection } from '../../../../../workbench/contrib/sessions/common/sessionInbox.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { TestSessionWorkspacesService } from '../../../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { getInboxWorkspaceFilter, getSessionFilterEnvironments, getSessionFilterOptions, ISessionFilterOption, SessionsListFilters } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListFilters.js';
import { SessionsInboxScope } from '../../../../../workbench/contrib/sessions/browser/views/sessionsInboxScope.js';
import { IPendingSessionItem, IPendingSessionSection } from '../../../../../workbench/contrib/sessions/browser/views/pendingSessions.js';
import { IAgentsModeWindowSession, SessionsAgentsModeStartPick, SessionsWindowScopeController } from '../../../../../workbench/contrib/sessions/browser/views/sessionsWindowScopeController.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsListChange, ISessionsListUndoService } from '../../../../../workbench/contrib/sessions/browser/sessionsListUndoService.js';
import { IsWorkspaceGroupCappedContext, ISessionsViewLocator, SessionsView, SessionsViewCompactContext, SessionsViewGroupingContext, SessionsViewSeparateGroupsAndWorkspacesContext, SessionsViewSortingContext, DEFAULT_SESSIONS_GROUPINGS, bindSessionsViewGroupings, renderSessionsHeader, SessionsViewGroupingState } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { MobileSessionFilterChips } from '../../../../../workbench/contrib/sessions/browser/mobile/mobileSessionFilterChips.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { AGENTS_MODE_SESSIONS_GROUPINGS, CHAT_VIEW_AGENTS_MODE_SESSIONS_GROUPINGS, CHAT_VIEW_SESSIONS_GROUPINGS, EDITOR_WINDOW_SESSIONS_GROUPINGS } from '../../../../../workbench/contrib/sessions/browser/agentsView/editorWindowSessionsList.js';
import { ChatViewSessionsListProvider } from '../../../../../workbench/contrib/sessions/browser/agentsView/chatViewSessionsList.js';
import { SessionsFilterRow } from '../../../../../workbench/contrib/sessions/browser/views/sessionsFilterRow.js';
import { createListHarness, TestCommandService } from './sessionsListTestUtils.js';
import { SessionsArchiveActionsContribution } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { SessionWorkspacesContextKeys } from '../../../../../workbench/contrib/sessions/browser/sessionWorkspacesContextKeys.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import '../../browser/views/sessionsViewActions.js';

suite('Sessions - View Menu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('scope pickers and filter actions share a row that Find replaces', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const store = new DisposableStore();
		try {
			const container = mainWindow.document.body.appendChild($('.agent-sessions-viewpane'));
			store.add(toDisposable(() => container.remove()));
			container.style.width = '900px';
			container.style.setProperty('--vscode-contrastBorder', 'initial');
			container.style.setProperty('--vscode-widget-border', 'initial');
			container.style.setProperty('--vscode-editorWidget-border', '#607080');
			container.style.setProperty('--vscode-strokeThickness', '1px');
			container.style.setProperty('--vscode-spacing-size40', '4px');
			container.style.setProperty('--vscode-spacing-size60', '6px');
			container.style.setProperty('--vscode-spacing-size80', '8px');
			container.style.setProperty('--vscode-spacing-size100', '10px');
			const titleRow = container.appendChild($('.agent-sessions-header-row'));
			const header = { row: titleRow, label: titleRow.appendChild($('span.agent-sessions-header-label')), actions: titleRow.appendChild($('.agent-sessions-header-actions')) };
			const findRow = container.appendChild($('div'));
			findRow.style.display = 'none';
			const find = findRow.appendChild($('div'));
			const hint = findRow.appendChild($('div', { id: 'sessions-test-filter-hint' }));
			const harnessState = createListHarness(store, [buildTestSession({ id: 'matching', title: 'Needle' }).session]);
			harnessState.instantiationService.stub(ISessionsListModelService, store.add(harnessState.instantiationService.createInstance(SessionsListModelService)));
			let grouping = SessionsGrouping.Workspace;
			const scopeBar = observableValue('scopeBar', false);
			const scopePickFixed = observableValue('scopePickFixed', false);
			const list = store.add(harnessState.instantiationService.createInstance(TestSessionsList, container, {
				grouping: () => grouping, sorting: () => SessionsSorting.Created, onSessionOpen: () => { }, scopeBar, scopePickFixed,
				scopeChips: derived(reader => !scopePickFixed.read(reader)),
				findWidgetContainer: find, findAriaDescribedBy: hint.id,
			}));
			list.layout(400, 900);
			const filters = list.filters;
			const harness = { kind: 'harness', id: 'claude' } as const;
			const environment = { kind: 'environment', id: 'remote' } as const;
			const worktree = 'feature';
			const availableWorktrees = new Set([worktree]);
			const configurationService = new TestConfigurationService({
				[SESSIONS_SEND_LATER_ENABLED_SETTING]: true,
				[ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone,
			});
			store.add(configurationService.onDidChangeConfigurationEmitter);
			const scopedContextKeyService = store.add(new ContextKeyService(configurationService));
			SessionsViewGroupingContext.bindTo(scopedContextKeyService).set(SessionsGrouping.Workspace);
			const menuService = store.add(harnessState.instantiationService.createInstance(MenuService));
			let shown: IContextMenuDelegate | undefined;
			harnessState.instantiationService.stub(IContextMenuService, { showContextMenu: (delegate: IContextMenuDelegate) => { shown = delegate; } });
			const showFilterMenu = Reflect.get(SessionsView.prototype, 'showFilterMenu') as (this: SessionsView, anchor: HTMLElement, onHide: () => void) => void;
			const filterRow = store.add(harnessState.instantiationService.createInstance(SessionsFilterRow, container,
				(anchor, onHide) => showFilterMenu.call(view, anchor, onHide), () => view.openFind()));
			harnessState.instantiationService.stub(IActionWidgetService, store.add(harnessState.instantiationService.createInstance(ActionWidgetService)));
			store.add(harnessState.instantiationService.createInstance(SessionsInboxScope, filterRow.scopeContainer, filters,
				constObservable([]), constObservable([]), constObservable(new Set<string>()), constObservable(false), constObservable([]), scopePickFixed, undefined));
			const view: SessionsView = Object.assign(Object.create(SessionsView.prototype), {
				sessionsControl: list, configurationService, findWidgetContainer: find, findRow, filterChipsEnabled: true, menuService, scopedContextKeyService,
				contextMenuService: harnessState.instantiationService.get(IContextMenuService),
				hoverService: harnessState.instantiationService.get(IHoverService),
				_register: <T extends IDisposable>(disposable: T) => store.add(disposable),
				sessionsHeaders: [header], layoutService: { mainContainer: container },
				layoutSidebarSplitView: () => { },
			});
			type FilterOptions = { readonly options: readonly (ISessionFilterOption & { readonly checked: boolean })[] };
			const options = constObservable<FilterOptions>({
				get options(): FilterOptions['options'] {
					return [
						{ filter: harness, label: 'Claude', group: 'harness', checked: !filters.isExcluded(harness) },
						{ filter: environment, label: 'Remote', group: 'environment', checked: !filters.isExcluded(environment) },
						{ filter: { kind: 'worktree', id: worktree }, label: 'feature', group: 'worktrees', checked: filters.getSelectedWorktree(availableWorktrees) === worktree },
					];
				},
			});
			const bindFilterRow = Reflect.get(SessionsView.prototype, 'bindFilterRow') as (this: SessionsView, list: SessionsList, find: HTMLElement, hint: HTMLElement, row: SessionsFilterRow, options: IObservable<FilterOptions>, onFindOpen: (open: boolean) => void) => void;
			list.setExcludeArchived(true);
			bindFilterRow.call(view, list, find, hint, filterRow, options, () => { });
			const row = filterRow.element;
			const button = (label: string) => row.querySelector<HTMLElement>(`.action-label[aria-label="${label}"]`)!;
			const before = [...row.querySelectorAll('.action-label')].map(control => control.getAttribute('aria-label'));
			assert.deepStrictEqual([...row.querySelectorAll('.scope-picker .action-label')].map(control => mainWindow.getComputedStyle(control).borderTopColor),
				['rgb(96, 112, 128)', 'rgb(96, 112, 128)']);
			const funnel = button('Filter Sessions');
			const findAction = button('Find Session');
			const environmentPill = row.querySelector<HTMLElement>('.environment-picker .action-label')!;
			const geometry = () => {
				const filterBounds = funnel.getBoundingClientRect();
				const findBounds = findAction.getBoundingClientRect();
				return {
					aligned: Math.abs(findBounds.right - header.actions.getBoundingClientRect().right) < 1,
					noOverlap: environmentPill.getBoundingClientRect().right <= filterBounds.left && filterBounds.right <= findBounds.left,
					sameRow: filterBounds.top === findBounds.top,
					actionWidths: [filterBounds.width, findBounds.width],
				};
			};
			const wide = geometry();
			container.style.width = '180px';
			const narrow = geometry();
			const truncates = [...row.querySelectorAll('.scope-label')].some(label => label.scrollWidth > label.clientWidth);
			container.style.width = '900px';
			assert.deepStrictEqual({ wide, narrow, truncates }, {
				wide: { aligned: true, noOverlap: true, sameRow: true, actionWidths: narrow.actionWidths },
				narrow: { aligned: true, noOverlap: true, sameRow: true, actionWidths: wide.actionWidths },
				truncates: true,
			});
			const checked = () => funnel.classList.contains('checked');
			const initial = checked();
			funnel.click();
			assert.ok(shown, 'Expected the funnel to open its menu');
			const hasDuplicateScopePickers = shown.getActions().some(action => action.label === 'All Workspaces' || action.label === 'All Environments');
			const expanded = funnel.getAttribute('aria-expanded');
			shown.onHide?.(false);
			list.setWorkspaceGroupCapped(false);
			const showAllOnly = checked();
			filters.setInboxWorkspace('none');
			filters.setInboxEnvironment({ id: 'remote', label: 'Remote' });
			const scopeOnly = checked();
			filters.setInboxWorkspace(undefined);
			filters.setInboxEnvironment(undefined);
			filters.setExcluded(harness, true);
			const excluded = checked();
			assert.deepStrictEqual({
				role: funnel.getAttribute('role'),
				hasPopup: funnel.getAttribute('aria-haspopup'),
				expanded,
				dismissed: funnel.getAttribute('aria-expanded'),
				pressed: funnel.getAttribute('aria-pressed'),
				description: funnel.getAttribute('aria-description'),
			}, { role: 'button', hasPopup: 'menu', expanded: 'true', dismissed: 'false', pressed: null, description: 'Additional session filters are active.' });
			filters.setExcluded(harness, false);
			const cleared = checked();
			const setExternalFilter = async (value: ChatExternalSessionsMode | undefined) => {
				const key = ChatConfiguration.ShowExternalAgentSessions;
				await configurationService.setUserConfiguration(key, value);
				configurationService.onDidChangeConfigurationEmitter.fire({
					affectsConfiguration: section => section === key,
					affectedKeys: new Set([key]),
					change: { keys: [key], overrides: [] },
					source: ConfigurationTarget.USER,
				});
				return checked();
			};
			const externalOnly = await setExternalFilter(ChatExternalSessionsMode.None);
			const externalCleared = await setExternalFilter(undefined);
			filters.setSelectedWorktree(worktree);
			filters.setScheduledOnly(true);
			list.setExcludeArchived(false);
			button('Find Session').focus();
			button('Find Session').click();
			const findInput = () => find.querySelector<HTMLInputElement>('.monaco-tree-type-filter:not(.disabled) input')!;
			const input = findInput();
			input.value = 'needle';
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			list.focus();
			const searching = {
				rowHidden: row.hidden, searchHidden: findRow.style.display === 'none', hint: hint.hidden ? undefined : hint.textContent,
				headerVisible: [header.row, header.actions].every(element => element.style.display !== 'none'),
				describedByHint: input.getAttribute('aria-describedby') === hint.id, queryAfterBlur: findInput().value,
			};
			input.focus();
			input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			const closed = { rowHidden: row.hidden, searchHidden: findRow.style.display === 'none', hintHidden: hint.hidden, checked: checked(), focused: getActiveElement()?.getAttribute('aria-label') };
			button('Find Session').click();
			find.querySelector<HTMLElement>('.monaco-tree-type-filter:not(.disabled) .codicon-close')!.click();
			const after = { rowHidden: row.hidden, searchHidden: findRow.style.display === 'none', checked: checked(), scheduled: filters.isScheduledOnly(), worktree: filters.getSelectedWorktree(availableWorktrees), done: !list.isExcludeArchived() };
			filters.setExcluded(environment, true);
			view.openFind();
			const environmentFilterState = () => hint.textContent;
			const workspaceGrouping = environmentFilterState();
			grouping = SessionsGrouping.Inbox;
			list.update();
			const inboxGrouping = environmentFilterState();
			grouping = SessionsGrouping.Workspace;
			scopeBar.set(true, undefined);
			list.update();
			const scopeBarShown = environmentFilterState();
			filters.setInboxEnvironment({ id: 'remote', label: 'Remote' });
			const environmentPicked = environmentFilterState();
			filters.setInboxEnvironment(undefined);
			scopePickFixed.set(true, undefined);
			const fixedFolderScope = environmentFilterState();
			scopePickFixed.set(false, undefined);
			scopeBar.set(false, undefined);
			assert.deepStrictEqual({ workspaceGrouping, inboxGrouping, scopeBarShown, environmentPicked, fixedFolderScope, restored: environmentFilterState() }, {
				workspaceGrouping: '4 filters applied',
				inboxGrouping: '3 filters applied',
				scopeBarShown: '3 filters applied',
				environmentPicked: '4 filters applied',
				fixedFolderScope: '4 filters applied',
				restored: '4 filters applied',
			});
			list.closeFind();
			await timeout(300);
			Object.assign(view, { filterChipsEnabled: false });
			container.appendChild(find);
			view.openFind();
			const descriptionId = findInput().getAttribute('aria-describedby');
			const legacySearchHint = descriptionId ? mainWindow.document.getElementById(descriptionId)?.textContent : '';
			assert.deepStrictEqual({ before, hasDuplicateScopePickers, initial, showAllOnly, scopeOnly, excluded, cleared, externalOnly, externalCleared, searching, closed, after, legacySearchHint }, {
				before: ['Scope Sessions to Workspace: All Workspaces', 'Filter Sessions by Environment: All Environments', 'Filter Sessions', 'Find Session'],
				hasDuplicateScopePickers: false, initial: false, showAllOnly: false, scopeOnly: false, excluded: true, cleared: false, externalOnly: true, externalCleared: false,
				searching: { rowHidden: true, searchHidden: false, hint: '3 filters applied', headerVisible: true, describedByHint: true, queryAfterBlur: 'needle' },
				closed: { rowHidden: false, searchHidden: true, hintHidden: true, checked: true, focused: 'Find Session' },
				after: { rowHidden: false, searchHidden: true, checked: true, scheduled: true, worktree, done: true },
				legacySearchHint: '',
			});
		} finally {
			store.dispose();
		}
	}));

	function createMenu(
		sessions: readonly ISession[] = [],
		environments: readonly ISessionEnvironment[] = [],
		wording = ChatSessionArchiveActionWording.MarkAsDone,
		providers?: readonly ISessionsProvider[],
		windowOptions?: { readonly sessionsWindow?: boolean; readonly emptyWindow?: boolean; readonly offersWorktreeFilter?: IObservable<boolean>; readonly scopesWindow?: IObservable<boolean>; readonly barShown?: IObservable<boolean> },
	) {
		const configurationService = new class extends TestConfigurationService {
			readonly updates: unknown[][] = [];
			override async updateValue(key: string, value: unknown, ...rest: unknown[]): Promise<void> {
				this.updates.push([key, value, ...rest]);
				await this.setUserConfiguration(key, value);
				this.onDidChangeConfigurationEmitter.fire({
					affectsConfiguration: section => section === key,
					affectedKeys: new Set([key]),
					change: { keys: [key], overrides: [] },
					source: ConfigurationTarget.USER,
				});
			}
		}({
			[ChatConfiguration.ShowExternalAgentSessions]: ChatExternalSessionsMode.Last7Days,
			[SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]: AutomationSessionsListMode.AfterReply,
			[ChatSessionArchiveActionWordingSettingId]: wording,
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		store.add(new SessionsArchiveActionsContribution(configurationService));
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const sorting = SessionsViewSortingContext.bindTo(contextKeyService);
		const grouping = SessionsViewGroupingContext.bindTo(contextKeyService);
		const capped = IsWorkspaceGroupCappedContext.bindTo(contextKeyService);
		const compact = SessionsViewCompactContext.bindTo(contextKeyService);
		const uriIdentityService = upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase });
		const filters = store.add(new SessionsListFilters(store.add(new InMemoryStorageService()), store.add(new NullLogService()), configurationService, uriIdentityService));
		const viewInstantiationService = store.add(new TestInstantiationService());
		viewInstantiationService.stub(IUriIdentityService, uriIdentityService);
		const sessionsChanged = store.add(new Emitter<void>());
		const providersChanged = store.add(new Emitter<void>());
		let excludeArchived = true;
		let workspaceGroupCapped = true;
		const sessionsControl = upcastPartial<SessionsList>({
			filters,
			onDidUpdate: sessionsChanged.event,
			isSessionInScope: (session, reader) => !session.isAutomation?.read(reader),
			ignoresEnvironmentExclusions: reader => grouping.get() === SessionsGrouping.Inbox || (windowOptions?.barShown ?? windowOptions?.scopesWindow)?.read(reader) === true,
			isExcludeArchived: () => excludeArchived,
			setExcludeArchived: excluded => { excludeArchived = excluded; },
			isWorkspaceGroupCapped: () => workspaceGroupCapped,
			setWorkspaceGroupCapped: value => { workspaceGroupCapped = value; },
			resetFilters: () => {
				const previous = { excludeArchived, workspaceGroupCapped, restoreFilters: filters.capture() };
				excludeArchived = true;
				workspaceGroupCapped = true;
				filters.reset();
				return () => {
					({ excludeArchived, workspaceGroupCapped } = previous);
					previous.restoreFilters();
				};
			},
		});
		const notices: ISessionsListChange[] = [];
		// The session the window shows, and the sessions opened as from the list
		const shown = observableValue<ISession | undefined>('shown', undefined);
		const opened: string[] = [];
		// Whether a session may open, such as whether its folder is trusted, as the list asks before it opens one
		let canOpenSession: (session: ISession) => Promise<boolean> = async () => true;
		if (windowOptions?.sessionsWindow) {
			IsSessionsWindowContext.bindTo(contextKeyService).set(true);
			WorkbenchModeContext.bindTo(contextKeyService).set('agents');
		}
		const host = {
			_mainWindowHost: { session: shown },
			sessionsService: {
				canOpenSession: (session: ISession) => canOpenSession(session),
				openSession: async (resource: URI) => { opened.push(sessions.find(session => session.resource.toString() === resource.toString())?.sessionId ?? resource.toString()); },
			},
			_handleSessionOpened: () => { },
			// As the view offers it: with worktree grouping, which the Agents window doesn't offer
			offersWorktreeFilter: windowOptions?.offersWorktreeFilter ?? constObservable(!windowOptions?.sessionsWindow),
			get grouping() { return contextKeyService.getContextKeyValue<string>(SessionsViewGroupingContext.key); },
			scopedContextKeyService: contextKeyService,
			configurationService,
			windowScope: { isScopeBarWindow: constObservable(true), barShown: windowOptions?.barShown ?? windowOptions?.scopesWindow ?? constObservable(false), scopesWindow: windowOptions?.scopesWindow ?? constObservable(false) },
			instantiationService: viewInstantiationService,
			uriIdentityService,
			workspaceContextService: { getWorkbenchScope: () => windowOptions?.sessionsWindow || windowOptions?.emptyWindow ? undefined : URI.file('/workspace'), getWorkbenchMode: () => windowOptions?.sessionsWindow ? WorkbenchMode.Agents : WorkbenchMode.Editor },
			workspaceGroupCappedContextKey: capped,
			filterContextKeys: new Map<string, { key: IContextKey<boolean>; read: () => boolean }>(),
			archivedFilterRegistration: store.add(new DisposableStore()),
			undoService: upcastPartial<ISessionsListUndoService>({ offerUndo: change => { notices.push(change); return true; } }),
			sessionsManagementService: {
				onDidChangeSessions: sessionsChanged.event,
				onDidChangeSessionTypes: Event.None,
				getSessions: () => sessions,
			},
			sessionsProvidersService: {
				onDidChangeProviders: providersChanged.event,
				getProviders: () => providers ?? environments.map(environment => ({ id: environment.id, environment })),
			},
			_register: <T extends IDisposable>(disposable: T): T => store.add(disposable),
			sessionsControl,
			registerSessionFilters: Reflect.get(SessionsView.prototype, 'registerSessionFilters') as (control: SessionsList) => void,
			registerScheduledFilter: Reflect.get(SessionsView.prototype, 'registerScheduledFilter') as (control: SessionsList) => void,
			registerArchivedFilter: Reflect.get(SessionsView.prototype, 'registerArchivedFilter') as (control: SessionsList) => void,
			registerResetFiltersAction: Reflect.get(SessionsView.prototype, 'registerResetFiltersAction') as () => void,
			resetFilters: SessionsView.prototype.resetFilters,
			syncFilterContextKeys: Reflect.get(SessionsView.prototype, 'syncFilterContextKeys') as (control: SessionsList) => void,
		};
		host.registerSessionFilters(sessionsControl);
		host.registerScheduledFilter(sessionsControl);
		host.registerArchivedFilter(sessionsControl);
		host.registerResetFiltersAction();

		const snapshot = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(item => contextKeyService.contextMatchesRules(item.when))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => {
				const title = isIMenuItem(item) ? item.command.title : item.title;
				const toggled = isIMenuItem(item) ? item.command.toggled : undefined;
				const precondition = isIMenuItem(item) ? item.command.precondition : undefined;
				return {
					title: typeof title === 'string' ? title : title.value,
					group: item.group,
					...(isISubmenuItem(item) ? { submenu: item.submenu.id } : {}),
					...(toggled ? { checked: contextKeyService.contextMatchesRules(isICommandActionToggleInfo(toggled) ? toggled.condition : toggled) } : {}),
					...(precondition ? { enabled: contextKeyService.contextMatchesRules(precondition) } : {}),
				};
			});
		const run = async (id: string) => {
			const command = CommandsRegistry.getCommand(id);
			assert.ok(command);
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, configurationService);
			await instantiationService.invokeFunction(accessor => command.handler(accessor));
		};
		return {
			snapshot, sorting, grouping, capped, compact, contextKeyService, configurationService, filters, run, sessionsControl, notices, shown, opened,
			setCanOpenSession: (value: (session: ISession) => Promise<boolean>) => { canOpenSession = value; },
			/** Chooses Show: All, as its action does. */
			showAll: () => {
				sessionsControl.setWorkspaceGroupCapped(false);
				capped.set(false);
			},
			setSessions: (value: readonly ISession[]) => {
				sessions = value;
				sessionsChanged.fire();
			},
			setEnvironments: (value: readonly ISessionEnvironment[]) => {
				environments = value;
				providersChanged.fire();
			},
		};
	}

	test('Agents-mode folder scope starts on the folder and follows both editable pills when the filter row is on', async () => {
		const inside = buildTestSession({ id: 'inside', title: 'Inside', workspace: 'app' }).session;
		const outside = buildTestSession({ id: 'outside', title: 'Outside', workspace: 'other', environment: 'ssh:work' }).session;
		const folder = inside.workspace.get()!.folders[0].root;
		const sessions = [inside, outside];
		const harness = createListHarness(store, sessions);
		const { instantiationService } = harness;
		const onWillChange = store.add(new Emitter<IAgentsModeWillChangeEvent>());
		const onDidChange = store.add(new Emitter<boolean>());
		let active = false;
		let windowScope: URI | undefined = folder;
		const workspaceContext = upcastPartial<IWorkbenchWorkspaceContextService>({
			getWorkbenchState: () => WorkbenchState.FOLDER,
			getWorkbenchMode: () => active ? WorkbenchMode.Agents : WorkbenchMode.Editor,
			onDidChangeWorkbenchMode: Event.None,
			onDidChangeWorkbenchState: Event.None,
			getWorkbenchScope: () => windowScope,
			setWorkbenchScope: scope => { windowScope = scope; },
			resetWorkbenchScope: () => { windowScope = folder; },
		});
		const config = instantiationService.get(IConfigurationService);
		const context = instantiationService.get(IContextKeyService);
		ChatContextKeys.enabled.bindTo(context).set(true);
		const rowShown = observableValue('rowShown', true);
		const entitlement = upcastPartial<IChatEntitlementService>({ sentimentObs: constObservable({ hidden: false }), sentiment: { hidden: false } });
		const agentsMode = upcastPartial<IAgentsModeService>({ windowFolders: [folder], get isActive() { return active; }, onWillChange: onWillChange.event, onDidChange: onDidChange.event });
		await (config as TestConfigurationService).setUserConfiguration(SESSIONS_LIST_FILTER_CHIPS_SETTING, true);
		const logService = store.add(new NullLogService());
		const sessionsManagement = upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, onDidDeleteSession: Event.None, onDidDeleteChat: Event.None });
		store.add(new SessionsAgentsModeStartPick(agentsMode, config, context, entitlement, upcastPartial<IWorkbenchLayoutService>({ mainContainer: document.createElement('div') }),
			instantiationService.get(IStorageService), logService, instantiationService.get(IUriIdentityService), new TestSessionWorkspacesService(), upcastPartial<ISessionsService>({}),
			sessionsManagement, upcastPartial<ILifecycleService>({})));
		const scope = store.add(new SessionsWindowScopeController(rowShown, workspaceContext, config, instantiationService.get(IUriIdentityService), context, entitlement, agentsMode,
			instantiationService.get(IStorageService), new TestSessionWorkspacesService(), sessionsManagement, logService));
		const draft: IPendingSessionItem = {
			pendingSession: true, id: 'draft', kind: 'draft', title: 'Draft', description: 'Unsent request', folderUri: folder,
			providerId: 'test', sessionType: 'copilot', harness: 'copilot', environmentId: 'local', applicationId: 'vscode',
			actions: [], open: async () => { },
		};
		const container = harness.createContainer(400, 800);
		const list = store.add(instantiationService.createInstance(TestSessionsList, container, {
			grouping: () => SessionsGrouping.Date, sorting: () => SessionsSorting.Updated, onSessionOpen: () => { },
			scopeBar: scope.scopesWindow, scopePickFixed: scope.scopePickFixed, scopeChips: rowShown,
			pendingSections: constObservable<readonly IPendingSessionSection[]>([{ id: 'drafts', label: 'Drafts', items: [draft] }]),
		}));
		list.layout(800, 400);
		scope.setScopeBarFilters(list.filters);
		instantiationService.stub(IActionWidgetService, store.add(instantiationService.createInstance(ActionWidgetService)));
		const picker = store.add(instantiationService.createInstance(SessionsInboxScope, container, list.filters, constObservable(sessions),
			constObservable([{ id: 'ssh:work', label: 'Workstation' }]), constObservable(new Set<string>()), constObservable(false), scope.windowWorkspaces, scope.scopePickFixed, undefined));
		const workspace = picker.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
		const environment = picker.element.querySelector<HTMLElement>('.environment-picker .action-label')!;
		const state = () => ({
			pills: [workspace, environment].map(trigger => [trigger.textContent, trigger.getAttribute('aria-disabled')]),
			rows: list.getVisibleSessions().map(session => session.sessionId).sort(),
			pending: !!list.getItemRow({ pendingSession: draft.id }),
		});
		const select = (trigger: HTMLElement, label: string) => {
			trigger.click();
			const choice = [...mainWindow.document.querySelectorAll<HTMLElement>('.action-widget .monaco-list-row .title')].find(item => item.textContent === label);
			assert.ok(choice, `Expected picker choice ${label}`);
			choice.click();
		};
		onWillChange.fire({ active: true, resumed: false });
		active = true;
		onDidChange.fire(true);
		list.setItemCollapsed({ section: 'drafts' }, false);
		const entered = state();
		assert.throws(() => list.revealSessionForOnboarding(outside), /Reset the scope/);
		select(workspace, 'All Workspaces');
		const allWorkspaces = state();
		select(environment, 'Workstation');
		const remote = state();
		rowShown.set(false, undefined);
		assert.throws(() => list.revealSessionForOnboarding(outside), /outside the folders of this window/);
		assert.deepStrictEqual({ entered, allWorkspaces, remote, locked: state() }, {
			entered: { pills: [['app', null], ['All Environments', null]], rows: [inside.sessionId], pending: true },
			allWorkspaces: { pills: [['All Workspaces', null], ['All Environments', null]], rows: [inside.sessionId, outside.sessionId].sort(), pending: true },
			remote: { pills: [['All Workspaces', null], ['Workstation', null]], rows: [outside.sessionId], pending: false },
			locked: { pills: [['app', 'true'], ['All Environments', 'true']], rows: [inside.sessionId], pending: true },
		});
	});

	test('Inbox scope controls filter the real pinned list, preserve unavailable choices and restore focus', async () => {
		const local = buildTestSession({ id: 'local', title: 'Local', workspace: 'app' }).session;
		const remote = buildTestSession({ id: 'remote', title: 'Remote', workspace: 'app', environment: 'ssh:work' }).session;
		const sessions = [local, remote];
		const harness = createListHarness(store, sessions);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		model.pinSession(local);
		model.pinSession(remote);
		const offered: string[][] = [];
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const container = harness.createContainer();
		const list = store.add(harness.instantiationService.createInstance(TestSessionsList, container, {
			grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Updated, onSessionOpen: () => { },
		}));
		list.layout(400, 320);
		list.setItemCollapsed({ section: 'pinned' }, false);
		const connected = observableValue('connected', true);
		const environments = observableValue<readonly ISessionEnvironment[]>('environments', [{ id: 'ssh:work', label: 'Workstation', isConnected: connected }]);
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, container, list.filters, constObservable(sessions), environments, constObservable(new Set<string>()), constObservable(true), constObservable([]), constObservable(false), undefined));
		const workspace = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
		const environment = scope.element.querySelector<HTMLElement>('.environment-picker .action-label')!;
		const icons = () => [workspace, environment].map(trigger => {
			const icon = trigger.querySelector('.codicon');
			return { classes: icon?.className, hidden: icon?.getAttribute('aria-hidden') };
		});
		const initialIcons = icons();
		const rows = () => list.getVisibleSessions().map(session => session.sessionId).sort();
		const select = (trigger: HTMLElement, label: string) => {
			trigger.click();
			const popup = mainWindow.document.querySelector('.action-widget .sessions-new-chat-picker-list');
			assert.ok(popup);
			const items = [...popup.querySelectorAll<HTMLElement>('.monaco-list-row .title')];
			offered.push(items.map(item => item.textContent ?? ''));
			const item = items.find(item => item.textContent === label);
			assert.ok(item);
			item.click();
		};
		select(workspace, 'app');
		await retry(async () => assert.strictEqual(workspace.textContent, 'app'), 10, 20);
		const selectedWorkspace = { rows: rows(), focused: getActiveElement() === workspace, accessible: workspace.getAttribute('aria-label'), icons: icons() };
		select(environment, 'Workstation');
		await retry(async () => assert.strictEqual(environment.textContent, 'Workstation'), 10, 20);
		const selectedEnvironment = { rows: rows(), workspace: workspace.textContent, focused: getActiveElement() === environment, icons: icons() };
		connected.set(false, undefined);
		const disconnected = environment.textContent;
		environments.set([], undefined);
		const unavailable = { label: environment.textContent, rows: rows(), scope: list.filters.inboxScope };
		select(workspace, 'app');
		select(environment, 'All Environments');
		await retry(async () => assert.strictEqual(environment.textContent, 'All Environments'), 10, 20);
		const allEnvironments = { rows: rows(), workspace: workspace.textContent };
		select(workspace, 'All Workspaces');
		await retry(async () => assert.strictEqual(workspace.textContent, 'All Workspaces'), 10, 20);
		assert.deepStrictEqual({
			offered, initialIcons, selectedWorkspace, selectedEnvironment, disconnected, unavailable, allEnvironments,
			cleared: {
				rows: rows(), focused: getActiveElement() === workspace, scoped: list.filters.hasInboxScope,
				controls: [...scope.element.querySelectorAll('.action-label')].map(control => control.textContent),
				chevrons: scope.element.querySelectorAll('.codicon-chevron-down-compact').length,
				icons: icons(),
			},
		}, {
			offered: [
				['All Workspaces', 'app', 'app'],
				['All Environments', 'This Computer', 'Cloud', 'Workstation'],
				['All Workspaces', 'app'],
				['All Environments', 'This Computer', 'Cloud', 'Workstation'],
				['All Workspaces', 'app', 'app'],
			],
			initialIcons: [{ classes: 'codicon codicon-folder-compact', hidden: 'true' }, { classes: 'codicon codicon-globe', hidden: 'true' }],
			selectedWorkspace: {
				rows: ['local'], focused: true, accessible: 'Filter Inbox by Workspace: app',
				icons: [{ classes: 'codicon codicon-folder-compact', hidden: 'true' }, { classes: 'codicon codicon-globe', hidden: 'true' }],
			},
			selectedEnvironment: {
				rows: ['remote'], workspace: 'All Workspaces', focused: true,
				icons: [{ classes: 'codicon codicon-folder-compact', hidden: 'true' }, { classes: 'codicon codicon-remote-compact', hidden: 'true' }],
			},
			disconnected: 'Disconnected: Workstation',
			unavailable: { label: 'Unavailable: Workstation', rows: ['remote'], scope: { environment: { id: 'ssh:work', label: 'Workstation' }, workspace: undefined } },
			allEnvironments: { rows: ['remote'], workspace: 'app' },
			cleared: {
				rows: ['local', 'remote'], focused: true, scoped: false, controls: ['All Workspaces', 'All Environments'],
				chevrons: 2,
				icons: [{ classes: 'codicon codicon-folder-compact', hidden: 'true' }, { classes: 'codicon codicon-globe', hidden: 'true' }],
			},
		});
	});

	test('Inbox offers connected and disconnected environments without sessions and labels their connection status', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
		const connected = observableValue('connected', false);
		const providers = [
			upcastPartial<ISessionsProvider>({
				id: 'connected-host',
				environment: { id: 'connected-host', label: 'Connected Host', isConnected: constObservable(true) },
			}),
			upcastPartial<ISessionsProvider>({
				id: 'disconnected-host',
				environment: { id: 'disconnected-host', label: 'Disconnected Host', isConnected: connected },
			}),
		];
		const environments = getSessionFilterEnvironments(providers);
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters,
			constObservable([]), constObservable(environments.environments), constObservable(environments.localEnvironmentIds), constObservable(true), constObservable([]), constObservable(false), undefined));
		const trigger = scope.element.querySelector<HTMLElement>('.environment-picker .action-label')!;
		const snapshot = () => {
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
			const rows = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row')].map(row => ({
				label: row.querySelector('.title')?.textContent,
				description: row.querySelector('.description')?.textContent ?? '',
				accessible: row.getAttribute('aria-label'),
			}));
			actionWidgetService.hide(true);
			return rows;
		};
		const before = snapshot();
		trigger.click();
		const disconnected = [...mainWindow.document.querySelectorAll<HTMLElement>('.action-widget .monaco-list-row .title')]
			.find(item => item.textContent === 'Disconnected Host');
		assert.ok(disconnected);
		disconnected.click();
		const selected = { scope: filters.inboxScope, label: trigger.textContent, focused: getActiveElement() === trigger };
		connected.set(true, undefined);
		assert.deepStrictEqual({ before, selected, after: snapshot(), label: trigger.textContent }, {
			before: [
				{ label: 'All Environments', description: '', accessible: 'All Environments' },
				{ label: 'This Computer', description: '', accessible: 'This Computer' },
				{ label: 'Cloud', description: '', accessible: 'Cloud' },
				{ label: 'Connected Host', description: 'Connected', accessible: 'Connected Host, Connected' },
				{ label: 'Disconnected Host', description: 'Disconnected', accessible: 'Disconnected Host, Disconnected' },
			],
			selected: { scope: { environment: { id: 'disconnected-host', label: 'Disconnected Host' }, workspace: undefined }, label: 'Disconnected: Disconnected Host', focused: true },
			after: [
				{ label: 'All Environments', description: '', accessible: 'All Environments' },
				{ label: 'This Computer', description: '', accessible: 'This Computer' },
				{ label: 'Cloud', description: '', accessible: 'Cloud' },
				{ label: 'Connected Host', description: 'Connected', accessible: 'Connected Host, Connected' },
				{ label: 'Disconnected Host', description: 'Connected', accessible: 'Disconnected Host, Connected' },
			],
			label: 'Disconnected Host',
		});
	});

	test('environment filters exclude this computer sharing registrations as their identity becomes known', () => {
		const github = observableValue<LocalAgentHostRegistration | undefined>('github', undefined);
		const tunnel = observableValue<LocalAgentHostRegistration | undefined>('tunnel', undefined);
		const providers = [
			upcastPartial<IAgentHostSessionsProvider>({
				id: 'agenthost-github',
				environment: { id: 'github', label: 'My Computer (GitHub)', isConnected: constObservable(false) },
				localRegistration: github,
			}),
			upcastPartial<IAgentHostSessionsProvider>({
				id: 'agenthost-tunnel',
				environment: { id: 'tunnel', label: 'My Computer (Tunnel)' },
				localRegistration: tunnel,
			}),
			upcastPartial<IAgentHostSessionsProvider>({
				id: 'agenthost-remote',
				environment: { id: 'remote', label: 'Workstation', isConnected: constObservable(false) },
				isVisibleInEnvironmentPicker: constObservable(false),
			}),
		];
		const menu = createMenu([], [], ChatSessionArchiveActionWording.MarkAsDone, providers);
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const environmentOptions = derived(reader => getSessionFilterEnvironments(providers, reader));
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), menu.filters,
			constObservable([]), derived(reader => environmentOptions.read(reader).environments), derived(reader => environmentOptions.read(reader).localEnvironmentIds), constObservable(true), constObservable([]), constObservable(false), undefined));
		const trigger = scope.element.querySelector<HTMLElement>('.environment-picker .action-label')!;
		const snapshot = () => {
			trigger.click();
			const rows = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row')].map(row => ({
				label: row.querySelector('.title')?.textContent,
				description: row.querySelector('.description')?.textContent ?? '',
			}));
			actionWidgetService.hide(true);
			return {
				inbox: rows,
				menu: menu.snapshot(Menus.SessionsViewEnvironment).map(item => item.title),
				applications: menu.snapshot(Menus.SessionsViewSource).map(item => item.title),
				focused: getActiveElement() === trigger,
			};
		};
		const before = snapshot();
		transaction(tx => {
			github.set('githubEnvironment', tx);
			tunnel.set('devTunnel', tx);
		});
		assert.deepStrictEqual({ before, after: snapshot() }, {
			before: {
				inbox: [
					{ label: 'All Environments', description: '' },
					{ label: 'This Computer', description: '' },
					{ label: 'Cloud', description: '' },
					{ label: 'My Computer (GitHub)', description: 'Disconnected' },
					{ label: 'My Computer (Tunnel)', description: '' },
					{ label: 'Workstation', description: 'Disconnected' },
				],
				menu: ['This Computer', 'Cloud', 'My Computer (Tunnel)'],
				applications: ['VS Code (This Computer)', 'VS Code (Cloud)', 'VS Code (My Computer (Tunnel))'],
				focused: true,
			},
			after: {
				inbox: [
					{ label: 'All Environments', description: '' },
					{ label: 'This Computer', description: '' },
					{ label: 'Cloud', description: '' },
					{ label: 'Workstation', description: 'Disconnected' },
				],
				menu: ['This Computer', 'Cloud'],
				applications: ['VS Code (This Computer)', 'VS Code (Cloud)'],
				focused: true,
			},
		});
	});

	for (const restored of [false, true]) {
		test(`Inbox reconciles a ${restored ? 'restored' : 'selected'} local registration without losing unavailable remote selections`, () => {
			const harness = createListHarness(store, []);
			const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
			harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
			const storage = store.add(new InMemoryStorageService());
			let filters = store.add(new SessionsListFilters(storage, store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase })));
			const registration = observableValue<LocalAgentHostRegistration | undefined>('registration', undefined);
			const localSession = buildTestSession({ id: 'local', title: 'Local', workspace: 'app' }).session;
			const registrationSession = buildTestSession({ id: 'registration', title: 'Registration', workspace: 'app', environment: 'github' }).session;
			const provider = upcastPartial<IAgentHostSessionsProvider>({
				id: 'agenthost-github',
				environment: { id: 'github', label: 'My Computer (GitHub)' },
				localRegistration: registration,
			});
			const environmentOptions = derived(reader => getSessionFilterEnvironments([provider], reader));
			if (restored) {
				filters.setInboxEnvironment({ id: 'github', label: 'My Computer (GitHub)' });
				filters.setInboxWorkspace({ environment: 'github', resource: 'file:///app', label: 'app' });
				filters = store.add(new SessionsListFilters(storage, store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase })));
				registration.set('githubEnvironment', undefined);
			}
			const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters,
				constObservable([localSession, registrationSession]),
				derived(reader => environmentOptions.read(reader).environments), derived(reader => environmentOptions.read(reader).localEnvironmentIds), constObservable(true), constObservable([]), constObservable(false), undefined));
			const trigger = scope.element.querySelector<HTMLElement>('.environment-picker .action-label')!;
			if (!restored) {
				trigger.click();
				const item = [...mainWindow.document.querySelectorAll<HTMLElement>('.action-widget .monaco-list-row .title')]
					.find(item => item.textContent === 'My Computer (GitHub)');
				assert.ok(item);
				item.click();
				filters.setInboxWorkspace({ environment: 'github', resource: 'file:///app', label: 'app' });
				registration.set('githubEnvironment', undefined);
			}
			trigger.click();
			const rows = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row .title')].map(row => row.textContent);
			actionWidgetService.hide(true);
			const normalized = {
				scope: filters.inboxScope,
				label: trigger.textContent,
				workspace: scope.element.querySelector('.workspace-picker .action-label')?.textContent,
				rows,
				localMatches: filters.matchesInboxScope(localSession),
				persisted: store.add(new SessionsListFilters(storage, store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase }))).inboxScope,
			};
			filters.setInboxEnvironment({ id: 'missing', label: 'Other Computer' });
			assert.deepStrictEqual({ normalized, unavailable: { scope: filters.inboxScope, label: trigger.textContent } }, {
				normalized: {
					scope: { environment: { id: 'local', label: 'This Computer' }, workspace: undefined },
					label: 'This Computer',
					workspace: 'All Workspaces',
					rows: ['All Environments', 'This Computer', 'Cloud'],
					localMatches: true,
					persisted: { environment: { id: 'local', label: 'This Computer' } },
				},
				unavailable: {
					scope: { environment: { id: 'missing', label: 'Other Computer' }, workspace: undefined },
					label: 'Unavailable: Other Computer',
				},
			});
		});
	}

	test('Inbox scope dropdowns cancel and close when hidden or disposed', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
		const container = harness.createContainer();
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, container, filters, constObservable([]), constObservable([]), constObservable(new Set<string>()), constObservable(true), constObservable([]), constObservable(false), undefined));
		const trigger = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
		const open = () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		open();
		const opened = {
			visible: actionWidgetService.isVisible,
			popup: trigger.getAttribute('aria-haspopup'),
			expanded: trigger.getAttribute('aria-expanded'),
			searchFocused: getActiveElement()?.classList.contains('action-list-filter-input'),
		};
		actionWidgetService.hide(true);
		const cancelled = { visible: actionWidgetService.isVisible, expanded: trigger.getAttribute('aria-expanded'), focused: getActiveElement() === trigger, scope: filters.inboxScope };
		open();
		scope.setVisible(false);
		const hidden = { visible: actionWidgetService.isVisible, expanded: trigger.getAttribute('aria-expanded') };
		scope.setVisible(true);
		open();
		scope.dispose();
		assert.deepStrictEqual({ opened, cancelled, hidden, disposed: { visible: actionWidgetService.isVisible, expanded: trigger.getAttribute('aria-expanded') } }, {
			opened: { visible: true, popup: 'listbox', expanded: 'true', searchFocused: true },
			cancelled: { visible: false, expanded: 'false', focused: true, scope: {} },
			hidden: { visible: false, expanded: 'false' },
			disposed: { visible: false, expanded: 'false' },
		});
	});

	test('hiding the Inbox scope hands over only the focus it had: in its controls or its open picker, its filter or results, not focus moved elsewhere as the picker closes', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
		const container = harness.createContainer();
		const elsewhere = container.appendChild(document.createElement('button'));
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, container, filters, constObservable([]), constObservable([]), constObservable(new Set<string>()), constObservable(true), constObservable([]), constObservable(false), undefined));
		const trigger = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
		const open = () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		const hide = () => {
			const handedOver = scope.setVisible(false);
			const result = { handedOver, focusKeptElsewhere: getActiveElement() === elsewhere, picker: actionWidgetService.isVisible };
			scope.setVisible(true);
			return result;
		};
		trigger.focus();
		const inControls = hide();
		open();
		const inPicker = hide();
		// Down (the widget's focus next command) moves the focus from the picker's filter into its results
		open();
		actionWidgetService.focusNext();
		const resultsFocused = !!getActiveElement()?.closest('.action-widget .monaco-list');
		const inResults = hide();
		// The picker closes as its blur is noticed, later: the bar hides first
		open();
		elsewhere.focus();
		const movedElsewhere = hide();
		elsewhere.focus();
		const notInScope = hide();
		assert.deepStrictEqual({ inControls, inPicker, resultsFocused, inResults, movedElsewhere, notInScope }, {
			inControls: { handedOver: true, focusKeptElsewhere: false, picker: false },
			inPicker: { handedOver: true, focusKeptElsewhere: false, picker: false },
			resultsFocused: true,
			inResults: { handedOver: true, focusKeptElsewhere: false, picker: false },
			movedElsewhere: { handedOver: false, focusKeptElsewhere: true, picker: false },
			notInScope: { handedOver: false, focusKeptElsewhere: true, picker: false },
		});
	});

	test('Inbox scope shows fixed picks without letting the user change them, and offers them again once they are not fixed', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
		const repo = getInboxWorkspaceFilter(buildTestSession({ id: 'repo', title: 'repo', workspace: 'repo' }).session);
		filters.setInboxWorkspace(repo);
		const fixed = observableValue('fixed', true);
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters, constObservable([]), constObservable([]), constObservable(new Set<string>()), constObservable(true), constObservable([]), fixed, undefined));
		const triggers = ['workspace', 'environment'].map(kind => scope.element.querySelector<HTMLElement>(`.${kind}-picker .action-label`)!);
		const state = () => ({
			workspace: filters.inboxScope.workspace !== undefined && filters.inboxScope.workspace !== 'none' ? filters.inboxScope.workspace.label : filters.inboxScope.workspace,
			opened: triggers.map(trigger => {
				trigger.click();
				trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
				const visible = actionWidgetService.isVisible;
				actionWidgetService.hide(true);
				return visible;
			}),
			disabled: triggers.map(trigger => trigger.getAttribute('aria-disabled')),
			popup: triggers.map(trigger => trigger.getAttribute('aria-haspopup')),
		});
		const whileFixed = state();
		fixed.set(false, undefined);
		assert.deepStrictEqual({ whileFixed, unfixed: state() }, {
			whileFixed: { workspace: 'repo', opened: [false, false], disabled: ['true', 'true'], popup: [null, null] },
			unfixed: { workspace: 'repo', opened: [true, true], disabled: [null, null], popup: ['listbox', 'listbox'] },
		});
	});

	test('the shared bar labels its controls for the current grouping', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
		const inbox = observableValue('inbox', false);
		const session = buildTestSession({ id: 'repo', title: 'Repo', workspace: 'repo' }).session;
		const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters,
			constObservable([session]), constObservable([]), constObservable(new Set<string>()), inbox, constObservable([]), constObservable(false), undefined));
		filters.setInboxWorkspace(getInboxWorkspaceFilter(session)!);
		const trigger = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
		const label = trigger.getAttribute('aria-label');
		trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		const offered = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row .title')].map(row => row.textContent);
		actionWidgetService.hide(true);
		inbox.set(true, undefined);
		assert.deepStrictEqual({ label, offered, inbox: trigger.getAttribute('aria-label') }, {
			label: 'Scope Sessions to Workspace: repo',
			offered: ['All Workspaces', 'repo'],
			inbox: 'Filter Inbox by Workspace: repo',
		});
	});

	test('the bar shows the window\'s session with the session icon and live title, and offers it first only in a window opened for it', () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const fixBug = buildTestSession({ id: 'fix', title: 'Fix bug', workspace: 'app', chats: [{ id: 'side', title: 'Side task' }] });
		const run = (offer: boolean, chat: boolean, listed: boolean) => {
			const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
			const resource = fixBug.session.resource;
			const chatResource = chat ? fixBug.chats.get('side')!.chat.resource : undefined;
			const windowSession = offer ? { windowSession: constObservable({ resource, chat: chatResource, label: 'Stored title' }), removeWindowSession: () => { } } : undefined;
			const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters,
				constObservable(listed ? [fixBug.session] : []), constObservable([]), constObservable(new Set<string>()), constObservable(false), constObservable([]), constObservable(false), windowSession));
			if (offer) {
				filters.pickInboxSession({ resource: resource.toString(), chat: chatResource?.toString() });
			} else {
				// The runs share the storage the pick is kept in
				filters.setInboxWorkspace(undefined);
			}
			const trigger = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
			const shown = () => ({ label: trigger.textContent, icon: trigger.querySelector('.codicon')?.className });
			const picked = shown();
			if (listed && !chat) {
				fixBug.title.set('Fix login redirect', undefined);
			}
			const renamed = shown();
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
			const offered = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row .title')].map(row => row.textContent);
			const removable = [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row')].filter(row => row.querySelector('.codicon-close-small')).map(row => row.querySelector('.title')?.textContent);
			actionWidgetService.hide(true);
			fixBug.title.set('Fix bug', undefined);
			return { picked, renamed, offered, removable };
		};
		assert.deepStrictEqual({ session: run(true, false, true), chat: run(true, true, true), notListed: run(true, false, false), plainWindow: run(false, false, true) }, {
			session: {
				picked: { label: 'Fix bug', icon: 'codicon codicon-comment-discussion' },
				renamed: { label: 'Fix login redirect', icon: 'codicon codicon-comment-discussion' },
				offered: ['Fix login redirect', 'All Workspaces', 'app'],
				removable: ['Fix login redirect'],
			},
			chat: {
				picked: { label: 'Side task', icon: 'codicon codicon-comment-discussion' },
				renamed: { label: 'Side task', icon: 'codicon codicon-comment-discussion' },
				offered: ['Side task', 'All Workspaces', 'app'],
				removable: ['Side task'],
			},
			// Before the session is listed, the bar shows the title it was opened with
			notListed: {
				picked: { label: 'Stored title', icon: 'codicon codicon-comment-discussion' },
				renamed: { label: 'Stored title', icon: 'codicon codicon-comment-discussion' },
				offered: ['Stored title', 'All Workspaces'],
				removable: ['Stored title'],
			},
			plainWindow: {
				picked: { label: 'All Workspaces', icon: 'codicon codicon-folder-compact' },
				renamed: { label: 'All Workspaces', icon: 'codicon codicon-folder-compact' },
				offered: ['All Workspaces', 'app'],
				removable: [],
			},
		});
	});

	test('removing the window\'s session with its "x" drops it from the menu without picking it, and picks All Workspaces where it was picked', async () => {
		const harness = createListHarness(store, []);
		const actionWidgetService = store.add(harness.instantiationService.createInstance(ActionWidgetService));
		harness.instantiationService.stub(IActionWidgetService, actionWidgetService);
		const fixBug = buildTestSession({ id: 'fix', title: 'Fix bug', workspace: 'app' }).session;
		const run = async (pickFolder: boolean) => {
			const filters = store.add(harness.instantiationService.createInstance(SessionsListFilters));
			const offered = observableValue<IAgentsModeWindowSession | undefined>('windowSession', { resource: fixBug.resource, label: 'Fix bug' });
			const windowSession = {
				windowSession: offered,
				removeWindowSession: () => {
					if (filters.isInboxScopeSession(offered.get()!)) {
						filters.setInboxWorkspace(undefined);
					}
					offered.set(undefined, undefined);
				},
			};
			const scope = store.add(harness.instantiationService.createInstance(SessionsInboxScope, harness.createContainer(), filters,
				constObservable([fixBug]), constObservable([]), constObservable(new Set<string>()), constObservable(false), constObservable([]), constObservable(false), windowSession));
			filters.pickInboxSession({ resource: fixBug.resource.toString() });
			if (pickFolder) {
				filters.setInboxWorkspace(getInboxWorkspaceFilter(fixBug)!);
			}
			const trigger = scope.element.querySelector<HTMLElement>('.workspace-picker .action-label')!;
			const rows = () => [...mainWindow.document.querySelectorAll('.action-widget .monaco-list-row .title')].map(row => row.textContent);
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
			mainWindow.document.querySelector<HTMLElement>('.action-widget .monaco-list-row .codicon-close-small')!.click();
			await timeout(0);
			const afterRemove = { open: actionWidgetService.isVisible, rows: rows(), label: trigger.textContent };
			actionWidgetService.hide(true);
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
			const reopened = rows();
			actionWidgetService.hide(true);
			return { afterRemove, reopened };
		};
		assert.deepStrictEqual({ picked: await run(false), folderPicked: await run(true) }, {
			picked: { afterRemove: { open: true, rows: ['All Workspaces', 'app'], label: 'All Workspaces' }, reopened: ['All Workspaces', 'app'] },
			folderPicked: { afterRemove: { open: true, rows: ['All Workspaces', 'app'], label: 'app' }, reopened: ['All Workspaces', 'app'] },
		});
	});

	test('a nested session the bar picks is listed alone as a standalone chat row, and a picked session is listed without the other sessions', () => {
		const fixBug = buildTestSession({ id: 'fix', title: 'Fix bug', workspace: 'app', chats: [{ id: 'side', title: 'Side task' }] });
		const other = buildTestSession({ id: 'other', title: 'Other', workspace: 'app' }).session;
		const run = (grouping: SessionsGrouping) => {
			const harness = createListHarness(store, [fixBug.session, other]);
			const container = harness.createContainer(400, 800);
			const list = store.add(harness.instantiationService.createInstance(TestSessionsList, container, {
				grouping: () => grouping, sorting: () => SessionsSorting.Updated, onSessionOpen: () => { },
				scopeBar: constObservable(true), scopePickFixed: constObservable(false), scopeChips: constObservable(true),
			}));
			list.layout(800, 400);
			const rows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].flatMap(row => {
				const chat = row.querySelector('.session-chat-title')?.textContent;
				const session = row.querySelector('.session-title')?.textContent;
				return chat ? [`chat: ${chat}`] : session ? [`session: ${session}`] : [];
			});
			list.filters.pickInboxSession({ resource: fixBug.session.resource.toString(), chat: fixBug.chats.get('side')!.chat.resource.toString() });
			list.update();
			const chatPicked = rows();
			list.filters.pickInboxSession({ resource: fixBug.session.resource.toString() });
			list.update();
			const sessionPicked = rows().filter(row => row.startsWith('session: '));
			return { chatPicked, sessionPicked };
		};
		assert.deepStrictEqual({ date: run(SessionsGrouping.Date), workspace: run(SessionsGrouping.Workspace) }, {
			date: { chatPicked: ['chat: Side task'], sessionPicked: ['session: Fix bug'] },
			workspace: { chatPicked: ['chat: Side task'], sessionPicked: ['session: Fix bug'] },
		});
	});

	test('Inbox replaces the environment submenu while preserving ordinary choices and scoping applications', () => {
		const sessions = [buildTestSession({ id: 'remote', title: 'Remote', environment: 'ssh:work' }).session];
		const menu = createMenu(sessions, [{ id: 'ssh:work', label: 'Workstation' }]);
		menu.filters.setExcluded({ kind: 'environment', id: 'local' }, true);
		const ordinary = menu.snapshot(Menus.SessionsViewFilter).some(item => item.title === 'Environment');
		menu.grouping.set(SessionsGrouping.Inbox);
		menu.filters.setInboxEnvironment({ id: 'local', label: 'This Computer' });
		const inbox = {
			environmentMenu: menu.snapshot(Menus.SessionsViewFilter).some(item => item.title === 'Environment'),
			sources: menu.snapshot(Menus.SessionsViewSource).map(item => item.title),
		};
		menu.grouping.set(SessionsGrouping.Workspace);
		menu.setSessions(sessions);
		assert.deepStrictEqual({ ordinary, inbox, restored: menu.snapshot(Menus.SessionsViewSource).map(item => item.title) }, {
			ordinary: true,
			inbox: { environmentMenu: false, sources: ['VS Code (This Computer)'] },
			restored: ['VS Code (Cloud)', 'VS Code (Workstation)'],
		});
	});

	test('the workspace scope bar replaces the environment submenu in every grouping while it shows, and scopes applications to its environment', () => {
		const sessions = [buildTestSession({ id: 'remote', title: 'Remote', environment: 'ssh:work' }).session];
		const scopesWindow = observableValue('scopesWindow', false);
		const menu = createMenu(sessions, [{ id: 'ssh:work', label: 'Workstation' }], undefined, undefined, { sessionsWindow: true, scopesWindow });
		menu.grouping.set(SessionsGrouping.Workspace);
		menu.filters.setInboxEnvironment({ id: 'local', label: 'This Computer' });
		const state = () => ({
			environmentMenu: menu.snapshot(Menus.SessionsViewFilter).some(item => item.title === 'Environment'),
			sources: menu.snapshot(Menus.SessionsViewSource).map(item => item.title),
		});
		const off = state();
		scopesWindow.set(true, undefined);
		const on = state();
		scopesWindow.set(false, undefined);
		assert.deepStrictEqual({ off, on, offAgain: state() }, {
			off: { environmentMenu: true, sources: ['VS Code (This Computer)', 'VS Code (Cloud)', 'VS Code (Workstation)'] },
			on: { environmentMenu: false, sources: ['VS Code (This Computer)'] },
			offAgain: { environmentMenu: true, sources: ['VS Code (This Computer)', 'VS Code (Cloud)', 'VS Code (Workstation)'] },
		});
	});

	test('a window scoped to a fixed pick without the bar keeps the environment submenu and its environment filtering', () => {
		const sessions = [buildTestSession({ id: 'remote', title: 'Remote', environment: 'ssh:work' }).session];
		const menu = createMenu(sessions, [{ id: 'ssh:work', label: 'Workstation' }], undefined, undefined, { scopesWindow: constObservable(true), barShown: constObservable(false) });
		menu.grouping.set(SessionsGrouping.Workspace);
		menu.filters.setInboxEnvironment({ id: 'local', label: 'This Computer' });
		assert.deepStrictEqual({
			environmentMenu: menu.snapshot(Menus.SessionsViewFilter).some(item => item.title === 'Environment'),
			sources: menu.snapshot(Menus.SessionsViewSource).map(item => item.title),
		}, { environmentMenu: true, sources: ['VS Code (This Computer)', 'VS Code (Cloud)', 'VS Code (Workstation)'] });
	});

	test('keeps Open to the Side without Open in Grid in the session context menu', () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionItemOpenIn);
		assert.deepStrictEqual({
			openToTheSide: items.filter(isIMenuItem).some(item => item.command.id === 'sessionsViewPane.openToTheSide'),
			openInGridSubmenu: items.filter(isISubmenuItem).some(item => item.submenu.id === 'SessionsGridOpen'),
			openInGridCommands: ['left', 'right', 'up', 'down'].filter(direction => CommandsRegistry.getCommand(`sessionsViewPane.openInGrid.${direction}`)),
		}, {
			openToTheSide: true,
			openInGridSubmenu: false,
			openInGridCommands: [],
		});
	});

	test('Inbox toggle is offered beside filters on desktop and phone only when enabled and supported', async () => {
		const { snapshot, grouping, configurationService, contextKeyService } = createMenu();
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		const offered = () => [Menus.SidebarSessionsHeader, Menus.MobileSessionsListActions].map(menu =>
			snapshot(menu).filter(item => item.title === 'Toggle Inbox'));
		const initial = offered();
		await configurationService.updateValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
		const enabled = offered();
		const header = snapshot(Menus.SidebarSessionsHeader).filter(item => item.group === 'navigation').map(item => item.title);
		grouping.set(SessionsGrouping.Inbox);
		const checked = offered();
		bindSessionsViewGroupings(contextKeyService, EDITOR_WINDOW_SESSIONS_GROUPINGS.offered);
		const unsupported = offered();
		bindSessionsViewGroupings(contextKeyService, DEFAULT_SESSIONS_GROUPINGS);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const hiddenAI = offered();
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		await configurationService.updateValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, false);
		assert.deepStrictEqual({ initial, enabled, checked, unsupported, hiddenAI, disabled: offered(), adjacent: header.indexOf('Toggle Inbox') + 1 === header.indexOf('Filter Sessions') }, {
			initial: [[], []],
			enabled: [false, false].map(checked => [{ title: 'Toggle Inbox', group: 'navigation', checked, enabled: true }]),
			checked: [true, true].map(checked => [{ title: 'Toggle Inbox', group: 'navigation', checked, enabled: true }]),
			unsupported: [[], []], hiddenAI: [[], []], disabled: [[], []], adjacent: true,
		});
	});

	test('Inbox toggle is hidden on both toolbars and in the command palette while an activated chat participant remains enabled', async () => {
		const { snapshot, configurationService, contextKeyService } = createMenu();
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		await configurationService.updateValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
		const hidden = ChatEntitlementContextKeys.Setup.hidden.bindTo(contextKeyService);
		const offered = () => [Menus.SidebarSessionsHeader, Menus.MobileSessionsListActions, MenuId.CommandPalette]
			.map(menu => snapshot(menu).some(item => item.title === 'Toggle Inbox'));
		const visible = offered();
		hidden.set(true);
		const hiddenAI = offered();
		hidden.set(false);
		assert.deepStrictEqual({ visible, hiddenAI, visibleAgain: offered(), participantEnabled: contextKeyService.getContextKeyValue(ChatContextKeys.enabled.key) }, {
			visible: [true, true, true], hiddenAI: [false, false, false], visibleAgain: [true, true, true], participantEnabled: true,
		});
	});

	test('Separate Groups and Workspaces is a toggle next to Compact View in the Sessions header, offered only while grouped by workspace with workspaces and AI features enabled', () => {
		const { snapshot, grouping, contextKeyService } = createMenu();
		const workspacesEnabled = SessionWorkspacesEnabledContext.bindTo(contextKeyService);
		const separate = SessionsViewSeparateGroupsAndWorkspacesContext.bindTo(contextKeyService);
		const offered = () => snapshot(Menus.SidebarSessionsHeader).filter(item => item.title === 'Compact View' || item.title === 'Separate Groups and Workspaces');
		grouping.set(SessionsGrouping.Workspace);
		const workspacesOff = offered();
		workspacesEnabled.set(true);
		separate.set(true);
		const on = offered();
		separate.set(false);
		const off = offered();
		grouping.set(SessionsGrouping.Repository);
		const byRepository = offered();
		grouping.set(SessionsGrouping.Workspace);
		// The phone offers it in its sort and group sheet
		const phone = IsPhoneLayoutContext.bindTo(contextKeyService);
		phone.set(true);
		const onPhone = offered().map(item => item.title);
		phone.set(false);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const withoutAI = offered().map(item => item.title);

		assert.deepStrictEqual({ workspacesOff, on, off, byRepository, onPhone, withoutAI }, {
			workspacesOff: [{ title: 'Compact View', group: '1_view', checked: false }],
			on: [{ title: 'Compact View', group: '1_view', checked: false }, { title: 'Separate Groups and Workspaces', group: '1_view', checked: true, enabled: true }],
			off: [{ title: 'Compact View', group: '1_view', checked: false }, { title: 'Separate Groups and Workspaces', group: '1_view', checked: false, enabled: true }],
			byRepository: [{ title: 'Compact View', group: '1_view', checked: false }],
			onPhone: [],
			withoutAI: [],
		});
	});

	async function isSeparateGroupsAndWorkspacesOffered(quality: string): Promise<boolean> {
		const { snapshot, grouping, contextKeyService, configurationService } = createMenu();
		await configurationService.updateValue(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		store.add(new SessionWorkspacesContextKeys(contextKeyService, configurationService, upcastPartial<IProductService>({ quality })));
		grouping.set(SessionsGrouping.Workspace);
		return snapshot(Menus.SidebarSessionsHeader).some(item => item.title === 'Separate Groups and Workspaces');
	}

	test('Separate Groups and Workspaces is not offered in Stable, also with workspaces enabled by hand in settings.json', async () => {
		assert.strictEqual(await isSeparateGroupsAndWorkspacesOffered('stable'), false);
	});

	test('Separate Groups and Workspaces is offered in Insiders with workspaces enabled', async () => {
		assert.strictEqual(await isSeparateGroupsAndWorkspacesOffered('insider'), true);
	});

	test('the Grouping menu offers the groupings of its view: Time and Environment in the editor window, and also Workspace while it is about all sessions', () => {
		const { snapshot, contextKeyService } = createMenu();
		const sessionsWindow = IsSessionsWindowContext.bindTo(contextKeyService);
		const workbenchMode = WorkbenchModeContext.bindTo(contextKeyService);
		const offered = (isSessionsWindow: boolean, groupings: readonly SessionsGrouping[]) => {
			sessionsWindow.set(isSessionsWindow);
			workbenchMode.set(isSessionsWindow ? 'agents' : 'editor');
			bindSessionsViewGroupings(contextKeyService, groupings);
			return snapshot(Menus.SessionsViewGrouping).map(item => item.title);
		};
		assert.deepStrictEqual({
			agentsWindow: offered(true, DEFAULT_SESSIONS_GROUPINGS),
			editorWindow: offered(false, EDITOR_WINDOW_SESSIONS_GROUPINGS.offered),
			sessionsWindowOffering: offered(true, EDITOR_WINDOW_SESSIONS_GROUPINGS.offered),
			allSessions: offered(false, AGENTS_MODE_SESSIONS_GROUPINGS.offered),
		}, {
			agentsWindow: ['Time', 'Workspace', 'Repository', 'Environment'],
			editorWindow: ['Time', 'Environment'],
			sessionsWindowOffering: ['Time', 'Environment'],
			allSessions: ['Time', 'Workspace', 'Environment'],
		});
	});

	test('Agents title switches between legacy filter actions and Grouping when filter chips change', async () => {
		const { configurationService, contextKeyService } = createMenu();
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		bindSessionsViewGroupings(contextKeyService, DEFAULT_SESSIONS_GROUPINGS);
		const instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
			contextKeyService: () => contextKeyService,
		}, store);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const container = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		const { actions } = renderSessionsHeader(container, false, instantiationService, contextKeyService, store.add(new DisposableStore()));
		const snapshot = () => [...actions.querySelectorAll('.codicon-filter, .codicon-search, .codicon-group-by-ref-type')]
			.map(element => element.getAttribute('aria-label'));

		const before = snapshot();
		await configurationService.updateValue(SESSIONS_LIST_FILTER_CHIPS_SETTING, true);
		const enabled = snapshot();
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const withoutChat = snapshot();
		await configurationService.updateValue(SESSIONS_LIST_FILTER_CHIPS_SETTING, false);
		assert.deepStrictEqual([before, enabled, withoutChat, snapshot()], [
			['Filter Sessions', 'Find Session'],
			['Grouping'],
			['Grouping'],
			['Filter Sessions', 'Find Session'],
		]);
	});

	test('desktop filter row shows titled Grouping sections with inline ordering and view options', async () => {
		const { configurationService, snapshot, contextKeyService, grouping, sorting } = createMenu();
		bindSessionsViewGroupings(contextKeyService, DEFAULT_SESSIONS_GROUPINGS);
		grouping.set(SessionsGrouping.Workspace);
		sorting.set(SessionsSorting.Created);
		SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(true);
		const actions = (menu: MenuId) => snapshot(menu).filter(item => ['Ordering', 'Separate Groups and Workspaces', 'Collapse All Groups', 'Compact View'].includes(item.title)).map(item => item.title);
		const placement = () => ({ filter: actions(Menus.SessionsViewFilter), title: actions(Menus.SidebarSessionsHeader) });
		const legacy = placement();
		const legacyHeadings = snapshot(Menus.SessionsViewGrouping).map(item => MenuRegistry.getMenuGroup(Menus.SessionsViewGrouping, item.group!)?.title);
		await configurationService.updateValue(SESSIONS_LIST_FILTER_CHIPS_SETTING, true);
		const desktop = placement();
		const entries = snapshot(Menus.SessionsViewGrouping).map(item => [MenuRegistry.getMenuGroup(Menus.SessionsViewGrouping, item.group!)?.title, item.title, item.checked]);
		sorting.set(SessionsSorting.Updated);
		const updated = snapshot(Menus.SessionsViewGrouping).filter(item => item.group === '2_orderBy').map(item => [item.title, item.checked]);
		IsPhoneLayoutContext.bindTo(contextKeyService).set(true);
		assert.deepStrictEqual({ legacy, legacyHeadings, desktop, entries, updated, phone: placement() }, {
			legacy: { filter: ['Ordering'], title: ['Compact View', 'Separate Groups and Workspaces', 'Collapse All Groups'] },
			legacyHeadings: [undefined, undefined, undefined, undefined],
			desktop: { filter: [], title: [] },
			entries: [
				['Group By', 'Time', false],
				['Group By', 'Workspace', true],
				['Group By', 'Repository', false],
				['Group By', 'Environment', false],
				['Order By', 'Created', true],
				['Order By', 'Updated', false],
				[undefined, 'Separate Groups and Workspaces', false],
				[undefined, 'Collapse All Groups', undefined],
				[undefined, 'Compact View', false],
			],
			updated: [['Created', false], ['Updated', true]],
			phone: { filter: ['Ordering'], title: ['Collapse All Groups'] },
		});
	});

	for (const phone of [false, true]) {
		test(`Inbox toolbar supports pointer and keyboard toggling with focus retained (${phone ? 'phone' : 'desktop'})`, async () => {
			const { configurationService, contextKeyService, grouping } = createMenu();
			await configurationService.updateValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
			IsSessionsWindowContext.bindTo(contextKeyService).set(true);
			const instantiationService = workbenchInstantiationService({
				configurationService: () => configurationService,
				contextKeyService: () => contextKeyService,
			}, store);
			const container = mainWindow.document.body.appendChild($('div'));
			store.add(toDisposable(() => container.remove()));
			const listFocus = container.appendChild($('div', { tabIndex: 0 }));
			const view = {
				element: container,
				focus: () => listFocus.focus(),
				currentGrouping: SessionsGrouping.Repository,
				get grouping(): SessionsGrouping { return this.currentGrouping; },
				get nonInboxGrouping(): SessionsGrouping { return Reflect.get(SessionsView.prototype, 'nonInboxGrouping', this); },
				get storedNonInboxGrouping(): SessionsGrouping { return Reflect.get(SessionsView.prototype, 'storedNonInboxGrouping', this); },
				mountedNonInboxGrouping: undefined,
				get inboxAvailable(): boolean { return Reflect.get(SessionsView.prototype, 'inboxAvailable', this); },
				get canEnterInbox(): boolean { return Reflect.get(SessionsView.prototype, 'canEnterInbox', this); },
				offeredGroupings: DEFAULT_SESSIONS_GROUPINGS,
				configurationService,
				groupingState: new SessionsViewGroupingState(undefined, store.add(new InMemoryStorageService()), configurationService),
				chatEntitlementService: { sentiment: { hidden: false } },
				groupingContextKey: grouping,
				scopedContextKeyService: contextKeyService,
				isHeaderInTitle: false,
				isInboxToggleFocused: () => false,
				offersGrouping: SessionsView.prototype.offersGrouping,
				setGrouping: SessionsView.prototype.setGrouping,
				toggleInbox: SessionsView.prototype.toggleInbox,
				updateInboxAvailability: Reflect.get(SessionsView.prototype, 'updateInboxAvailability') as () => void,
				leaveInbox: Reflect.get(SessionsView.prototype, 'leaveInbox') as () => void,
				updateHeaderLayout: () => { },
			};
			grouping.set(view.grouping);
			store.add(configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(SESSIONS_LIST_INBOX_ENABLED_SETTING)) {
					view.updateInboxAvailability();
				}
			}));
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => view);
			instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => undefined }));
			instantiationService.stub(ICommandService, upcastPartial<ICommandService>({}), 'executeCommand', async (id: string) => CommandsRegistry.getCommand(id)!.handler(instantiationService));
			instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			if (phone) {
				store.add(instantiationService.createInstance(MobileSessionFilterChips, container));
			} else {
				renderSessionsHeader(container, false, instantiationService, contextKeyService, store.add(new DisposableStore()));
			}
			const button = () => container.querySelector<HTMLElement>('.codicon-inbox')!;
			const snapshot = () => ({ mode: view.grouping, pressed: button().getAttribute('aria-pressed'), focused: getActiveElement() === button() });
			button().focus();
			button().dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			button().click();
			await retry(async () => assert.strictEqual(button().getAttribute('aria-pressed'), 'true'), 10, 30);
			const pointer = snapshot();
			button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			button().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
			await retry(async () => assert.strictEqual(button().getAttribute('aria-pressed'), 'false', JSON.stringify(snapshot())), 10, 30);
			const keyboard = snapshot();
			await configurationService.updateValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, false);
			await retry(async () => assert.strictEqual(button(), null), 10, 30);
			assert.deepStrictEqual({ pointer, keyboard, disabledFocus: getActiveElement() === listFocus }, {
				pointer: { mode: SessionsGrouping.Inbox, pressed: 'true', focused: true },
				keyboard: { mode: SessionsGrouping.Repository, pressed: 'false', focused: true },
				disabledFocus: true,
			});
		});
	}

	test('inbox triage menu respects the mode, triage state, and disabled AI', () => {
		const { snapshot, grouping, contextKeyService } = createMenu();
		const state = SessionItemInboxStateContext.bindTo(contextKeyService);
		const actions = () => snapshot(SessionItemContextMenuId).filter(item => ['Acknowledge', 'Return to Inbox', 'Put on Hold', 'Snooze...', 'Mark as Done'].includes(item.title)).map(item => item.title);
		const archiveFilter = () => snapshot(Menus.SessionsViewShow).filter(item => ['Show Done', 'Show Archived'].includes(item.title)).map(item => item.title);
		const ordinary = actions();
		const ordinaryFilter = archiveFilter();
		grouping.set(SessionsGrouping.Inbox);
		const active = actions();
		state.set('done');
		const done = actions();
		state.set('hold');
		const held = actions();
		state.set('mixed');
		SessionItemIsMultiSelectionContext.bindTo(contextKeyService).set(true);
		const mixed = actions();
		const archivedContext = SessionIsArchivedContext.bindTo(contextKeyService);
		archivedContext.set(true);
		const archived = actions();
		archivedContext.set(false);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		assert.deepStrictEqual({ ordinary, ordinaryFilter, active, done, held, mixed, archived, hidden: actions(), inboxFilter: archiveFilter() }, {
			ordinary: ['Mark as Done'], ordinaryFilter: ['Show Done'], active: ['Acknowledge', 'Put on Hold', 'Snooze...', 'Mark as Done'], done: ['Return to Inbox', 'Put on Hold', 'Snooze...', 'Mark as Done'],
			held: ['Acknowledge', 'Return to Inbox', 'Snooze...', 'Mark as Done'], mixed: ['Acknowledge', 'Return to Inbox', 'Put on Hold', 'Snooze...', 'Mark as Done'],
			archived: [], hidden: [], inboxFilter: ['Show Done'],
		});
	});

	test('inbox rows use the ordinary archive action in the toolbar and context menu', () => {
		const { grouping, contextKeyService } = createMenu();
		SessionItemInboxStateContext.bindTo(contextKeyService);
		const actions = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => ['sessionsViewPane.inboxDone', ARCHIVE_SESSION_COMMAND_ID].includes(item.command.id) && contextKeyService.contextMatchesRules(item.when))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => [item.command.id, typeof item.command.title === 'string' ? item.command.title : item.command.title.value, item.command.icon]);
		const snapshot = () => ({ toolbar: actions(Menus.SessionItemToolbar), contextMenu: actions(SessionItemContextMenuId) });
		const ordinary = snapshot();
		grouping.set(SessionsGrouping.Inbox);
		const active = snapshot();
		SessionItemInboxStateContext.bindTo(contextKeyService).set('done');
		const acknowledged = snapshot();
		const archivedContext = SessionIsArchivedContext.bindTo(contextKeyService);
		archivedContext.set(true);
		const archived = snapshot();
		archivedContext.set(false);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const archiveAction = [ARCHIVE_SESSION_COMMAND_ID, 'Mark as Done', Codicon.check];
		assert.deepStrictEqual({ ordinary, active, acknowledged, archived, hidden: snapshot() }, {
			ordinary: { toolbar: [archiveAction], contextMenu: [archiveAction] },
			active: { toolbar: [archiveAction], contextMenu: [archiveAction] },
			acknowledged: { toolbar: [archiveAction], contextMenu: [archiveAction] },
			archived: { toolbar: [], contextMenu: [] },
			hidden: { toolbar: [], contextMenu: [] },
		});
	});

	test('Acknowledge is available inline and in the context menu independently of read state only in Inbox with AI enabled', () => {
		const { grouping, contextKeyService } = createMenu();
		const eligible = SessionItemCanAcknowledgeContext.bindTo(contextKeyService);
		eligible.set(true);
		const actions = () => [Menus.SessionItemToolbar, SessionItemContextMenuId].flatMap(id =>
			MenuRegistry.getMenuItems(id).filter(isIMenuItem)
				.filter(item => item.command.id === ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID && contextKeyService.contextMatchesRules(item.when))
				.map(item => ({ group: item.group, enabled: contextKeyService.contextMatchesRules(item.command.precondition) })));
		const ordinary = actions();
		grouping.set(SessionsGrouping.Inbox);
		SessionIsReadContext.bindTo(contextKeyService).set(false);
		const unread = actions();
		SessionIsReadContext.bindTo(contextKeyService).set(true);
		const read = actions();
		SessionItemIsMultiSelectionContext.bindTo(contextKeyService).set(true);
		const multiple = actions();
		eligible.set(false);
		const ineligible = actions();
		eligible.set(true);
		SessionIsArchivedContext.bindTo(contextKeyService).set(true);
		const archived = actions();
		SessionIsArchivedContext.bindTo(contextKeyService).set(false);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const available = [{ group: 'navigation', enabled: true }, { group: '1_state', enabled: true }];
		assert.deepStrictEqual({ ordinary, unread, read, multiple, ineligible, archived, hidden: actions() }, {
			ordinary: [], unread: available, read: available, multiple: available, ineligible: [{ group: '1_state', enabled: true }], archived: [], hidden: [],
		});
	});

	test('bulk Acknowledge quietly changes local Inbox triage without changing read or archive state', async () => {
		const sessions = [
			...['unread', 'read', 'held'].map(id => buildTestSession({ id, title: id, isRead: id === 'read' }).session),
			buildTestSession({ id: 'working', title: 'Working', status: SessionStatus.InProgress }).session,
			buildTestSession({ id: 'archived', title: 'Archived', isArchived: true }).session,
		];
		const harness = createListHarness(store, sessions);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		model.setInboxState([sessions[2]], 'hold');
		const notices: ISessionsListChange[] = [];
		harness.instantiationService.stub(ISessionsListUndoService, upcastPartial<ISessionsListUndoService>({ offerUndo: change => { notices.push(change); return true; } }));
		harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => upcastPartial<SessionsView>({}));
		await CommandsRegistry.getCommand(ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID)!.handler(harness.instantiationService, sessions);
		const acknowledged = sessions.map(session => model.getInboxState(session)?.kind);
		assert.deepStrictEqual({
			acknowledged, notices,
			read: sessions.map(session => session.isRead.get()), archived: sessions.map(session => session.isArchived.get()),
			providerActions: { read: harness.managementService.readSessions, archived: harness.managementService.archived, cancelled: harness.managementService.cancelled, deleted: harness.managementService.deleted },
		}, {
			acknowledged: ['done', 'done', 'done', 'done', undefined], notices: [],
			read: [false, true, false, true, true], archived: [false, false, false, false, true],
			providerActions: { read: [], archived: [], cancelled: [], deleted: [] },
		});
	});

	for (const mixedSelection of [false, true]) {
		test(`inbox can acknowledge pinned historical completions${mixedSelection ? ' alongside acknowledged sessions' : ''} and return them to Inbox after unpinning`, async () => {
			const sessions = ['historical', 'acknowledged'].map(id => buildTestSession({ id, title: id, isRead: true }).session);
			const [historical, acknowledged] = sessions;
			const harness = createListHarness(store, sessions);
			harness.instantiationService.stub(ISessionAttentionService, upcastPartial<ISessionAttentionService>({
				sessionAttention: constObservable(new Map(sessions.map(session => [session.sessionId, {
					tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
				}]))),
				acquireSessionAttention: () => toDisposable(() => { }),
			}));
			const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
			harness.instantiationService.stub(ISessionsListModelService, model);
			model.pinSession(historical);
			model.pinSession(acknowledged);
			model.setInboxState([acknowledged], 'done');
			const context = store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(context).set(true);
			SessionsViewGroupingContext.bindTo(context).set(SessionsGrouping.Inbox);
			harness.instantiationService.stub(IContextKeyService, context);
			harness.instantiationService.stub(IMenuService, store.add(harness.instantiationService.createInstance(MenuService)));
			harness.instantiationService.stub(ICommandService, 'executeCommand', async (id: string, ...args: unknown[]) =>
				CommandsRegistry.getCommand(id)!.handler(harness.instantiationService, ...args));
			harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => undefined);
			let shown: IContextMenuDelegate | undefined;
			harness.instantiationService.stub(IContextMenuService, {
				showContextMenu: (delegate: IContextMenuDelegate) => { shown = delegate; },
			});
			const list = store.add(harness.instantiationService.createInstance(TestSessionsList, harness.createContainer(), {
				grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Created, onSessionOpen: () => { },
			}));
			list.layout(600, 400);
			await timeout(100);
			const showMenu = (selection: ISession[]) => {
				assert.ok(list.setSelectedItems(selection.map(session => ({ session: session.resource }))));
				list.getItemRow({ session: historical.resource })!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
				assert.ok(shown);
				return shown;
			};
			const triageActions = (menu: IContextMenuDelegate) => menu.getActions()
				.filter(action => ['sessionsViewPane.inboxAcknowledge', 'sessionsViewPane.inboxResume'].includes(action.id))
				.map(action => ({ label: action.label, enabled: action.enabled }));
			const run = async (menu: IContextMenuDelegate, id: string) => {
				const action = menu.getActions().find(action => action.id === id);
				assert.ok(action);
				await menu.actionRunner!.run(action, menu.getActionsContext?.());
			};
			const toolbarCanResume = () => !!list.getItemRow({ session: historical.resource })!
				.querySelector('.session-title-toolbar [aria-label="Return to Inbox"]');
			const toolbarCanAcknowledge = () => !!list.getItemRow({ session: historical.resource })!
				.querySelector('.session-title-toolbar [aria-label^="Acknowledge"]');
			const sectionSessions = (section: SessionInboxSection) => list.getTreeSnapshot().flatMap(node =>
				node.type === 'section' && node.id === section ? node.children.flatMap(child => child.type === 'session' ? [child.session.sessionId] : []) : []);
			const menu = showMenu(mixedSelection ? sessions : [historical]);
			await retry(async () => assert.strictEqual(toolbarCanAcknowledge(), true), 10, 100);
			const initial = { actions: triageActions(menu), toolbarCanResume: toolbarCanResume(), toolbarCanAcknowledge: toolbarCanAcknowledge() };
			await run(menu, 'sessionsViewPane.inboxAcknowledge');
			list.unpinSession(historical);
			list.update(true);
			const acknowledgedSections = sectionSessions(SessionInboxSection.Acknowledged);
			const acknowledgedMenu = showMenu([historical]);
			const afterAcknowledgement = triageActions(acknowledgedMenu);
			await run(acknowledgedMenu, 'sessionsViewPane.inboxResume');
			list.update(true);
			assert.deepStrictEqual({
				initial, acknowledgedSections, afterAcknowledgement,
				resumed: model.getInboxState(historical),
				inboxSessions: sectionSessions(SessionInboxSection.ReadyForYou),
				otherState: model.getInboxState(acknowledged)?.kind,
			}, {
				initial: { actions: [{ label: 'Acknowledge', enabled: true }], toolbarCanResume: false, toolbarCanAcknowledge: true },
				acknowledgedSections: ['historical'], afterAcknowledgement: [{ label: 'Return to Inbox', enabled: true }],
				resumed: undefined, inboxSessions: ['historical'], otherState: 'done',
			});
		});
	}

	test('bulk inbox triage remains undoable without archiving or closing sessions', async () => {
		const sessions = ['first', 'second', 'archived'].map(id => buildTestSession({ id, title: id, isArchived: id === 'archived', isRead: false }).session);
		const harness = createListHarness(store, sessions);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		const closed: string[] = [];
		harness.instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({
			closeSession: session => { closed.push(session!.sessionId); },
		}));
		const notices: ISessionsListChange[] = [];
		harness.instantiationService.stub(ISessionsListUndoService, upcastPartial<ISessionsListUndoService>({ offerUndo: change => { notices.push(change); return true; } }));
		harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => upcastPartial<SessionsView>({ grouping: SessionsGrouping.Inbox }));
		const run = (id: string) => CommandsRegistry.getCommand(id)!.handler(harness.instantiationService, sessions);
		const states = () => sessions.map(session => {
			assert.strictEqual(session.isRead.get(), false);
			return model.getInboxState(session)?.kind;
		});
		model.setInboxState([sessions[0]], 'untilActivity');
		await run('sessionsViewPane.inboxResume');
		const resumed = states();
		await notices[0].undo();
		const restored = states();
		await run('sessionsViewPane.inboxHold');
		const held = states();
		await notices[1].undo();
		const holdUndone = states();
		assert.deepStrictEqual({ resumed, restored, held, holdUndone, archived: sessions.map(session => session.isArchived.get()), countdowns: notices.map(notice => notice.showCountdown), closed }, {
			resumed: [undefined, undefined, undefined], restored: ['untilActivity', undefined, undefined],
			held: ['hold', 'hold', undefined], holdUndone: ['untilActivity', undefined, undefined],
			archived: [false, false, true], countdowns: [true, true],
			closed: [],
		});
	});

	test('acknowledge, hold, resume, and snooze leave the session open without single-session notices', async () => {
		const session = buildTestSession({ id: 'session', title: 'Session' }).session;
		const harness = createListHarness(store, [session]);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		const closed: string[] = [];
		harness.instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({
			closeSession: session => { closed.push(session!.sessionId); },
		}));
		const notices: ISessionsListChange[] = [];
		harness.instantiationService.stub(ISessionsListUndoService, upcastPartial<ISessionsListUndoService>({ offerUndo: change => { notices.push(change); return true; } }));
		harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => upcastPartial<SessionsView>({ grouping: SessionsGrouping.Inbox }));
		harness.instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({}), 'pick', async (items: IQuickPickItem[]) => items[0]);
		const counts: { notices: number; closed: number }[] = [];
		for (const action of ['inboxAcknowledge', 'inboxHold', 'inboxResume', 'inboxSnooze']) {
			await CommandsRegistry.getCommand(`sessionsViewPane.${action}`)!.handler(harness.instantiationService, session);
			counts.push({ notices: notices.length, closed: closed.length });
		}
		assert.deepStrictEqual({ counts, closed, dismissal: CommandsRegistry.getCommand('sessionsViewPane.inboxDone'), archived: session.isArchived.get() }, {
			counts: [{ notices: 0, closed: 0 }, { notices: 0, closed: 0 }, { notices: 0, closed: 0 }, { notices: 0, closed: 0 }],
			closed: [], dismissal: undefined, archived: false,
		});
	});

	test('Inbox navigation and submenu actions preserve selected sessions without acknowledging them', async () => {
		const sessions = ['first', 'second'].map(id => buildTestSession({ id, title: id, isRead: false }).session);
		const harness = createListHarness(store, sessions);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		const context = store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionsViewGroupingContext.bindTo(context).set(SessionsGrouping.Inbox);
		harness.instantiationService.stub(IContextKeyService, context);
		harness.instantiationService.stub(IMenuService, store.add(harness.instantiationService.createInstance(MenuService)));
		const submenuId = MenuId.for('sessions.test.inboxActionSubmenu');
		store.add(MenuRegistry.appendMenuItem(SessionItemContextMenuId, {
			command: { id: 'sessions.test.open', title: 'Open' }, group: 'navigation',
		}));
		store.add(MenuRegistry.appendMenuItem(SessionItemContextMenuId, {
			submenu: submenuId, title: 'Session Actions', group: '4_manage',
		}));
		store.add(MenuRegistry.appendMenuItem(submenuId, {
			command: { id: 'sessions.test.apply', title: 'Apply' },
		}));
		let shown: IContextMenuDelegate | undefined;
		harness.instantiationService.stub(IContextMenuService, {
			showContextMenu: (delegate: IContextMenuDelegate) => { shown = delegate; },
		});
		const list = store.add(harness.instantiationService.createInstance(TestSessionsList, harness.createContainer(), {
			grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Created, onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		list.setSelectedItems(sessions.map(session => ({ session: session.resource })));
		list.getItemRow({ session: sessions[0].resource })!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.ok(shown);
		const actions = shown.getActions();
		await shown.actionRunner!.run(actions.find(action => action.id === 'sessions.test.open')!, shown.getActionsContext?.());
		const afterNavigation = sessions.map(session => model.getInboxState(session)?.kind);
		const submenu = actions.find(action => action.label === 'Session Actions');
		assert.ok(submenu instanceof SubmenuAction);
		await shown.actionRunner!.run(submenu.actions[0], shown.getActionsContext?.());
		list.update();
		assert.deepStrictEqual({ afterNavigation, states: sessions.map(session => model.getInboxState(session)?.kind), visible: list.getVisibleSessions().map(session => session.sessionId).sort(), archived: sessions.map(session => session.isArchived.get()), read: sessions.map(session => session.isRead.get()) }, {
			afterNavigation: [undefined, undefined], states: [undefined, undefined], visible: ['first', 'second'], archived: [false, false], read: [false, false],
		});
	});

	for (const { source, section, acknowledgedExpanded, hasOther, unrelatedSelection } of ['toolbar', 'context menu', 'toolbar click'].flatMap(source => [
		...(source === 'toolbar click' ? [] : [SessionInboxSection.ReadyForYou, SessionInboxSection.Working, SessionInboxSection.OnHold].map(section => ({ source, section, acknowledgedExpanded: false, hasOther: true, unrelatedSelection: false }))),
		...[true, false].map(hasOther => ({ source, section: SessionInboxSection.ReadyForYou, acknowledgedExpanded: true, hasOther, unrelatedSelection: false })),
		...(source === 'toolbar click' ? [{ source, section: SessionInboxSection.ReadyForYou, acknowledgedExpanded: true, hasOther: true, unrelatedSelection: true }] : []),
	])) {
		test(`Acknowledge from the ${source} quietly moves an already-read active ${section} session to ${acknowledgedExpanded ? 'expanded' : 'collapsed'} Acknowledged with ${hasOther ? 'another' : 'no other'} Inbox item${unrelatedSelection ? ' preserving unrelated selection' : ''} and returns on activity`, async () => {
			const built = buildTestSession({ id: 'first', title: 'First', isRead: true, status: section === SessionInboxSection.Working ? SessionStatus.InProgress : SessionStatus.Completed });
			const other = buildTestSession({ id: 'second', title: 'Second', isRead: false }).session;
			const existingAcknowledged = buildTestSession({ id: 'acknowledged', title: 'Already Acknowledged' }).session;
			const session = built.session;
			const activeSession = constObservable({ ...session, activeChat: session.mainChat });
			const harness = createListHarness(store, [session, ...(hasOther ? [other] : []), existingAcknowledged], { activeSession });
			const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
			harness.instantiationService.stub(ISessionsListModelService, model);
			model.setInboxState([existingAcknowledged], 'done');
			if (section === SessionInboxSection.OnHold) {
				model.setInboxState([session], 'hold');
			}
			harness.instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
				executeCommand: async (id, ...args) => {
					await CommandsRegistry.getCommand(id)!.handler(harness.instantiationService, ...args);
					return undefined;
				},
			}));
			const context = store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(context).set(true);
			SessionsViewGroupingContext.bindTo(context).set(SessionsGrouping.Inbox);
			harness.instantiationService.stub(IContextKeyService, context);
			harness.instantiationService.stub(IMenuService, store.add(harness.instantiationService.createInstance(MenuService)));
			const notices: ISessionsListChange[] = [];
			harness.instantiationService.stub(ISessionsListUndoService, upcastPartial<ISessionsListUndoService>({ offerUndo: change => { notices.push(change); return true; } }));
			harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => upcastPartial<SessionsView>({}));
			let shown: IContextMenuDelegate | undefined;
			harness.instantiationService.stub(IContextMenuService, {
				showContextMenu: (delegate: IContextMenuDelegate) => { shown = delegate; },
			});
			let grouping = SessionsGrouping.Inbox;
			let opened = 0;
			const container = harness.createContainer();
			const list = store.add(harness.instantiationService.createInstance(TestSessionsList, container, {
				grouping: () => grouping, sorting: () => SessionsSorting.Created, onSessionOpen: () => { opened++; },
			}));
			list.layout(600, 400);
			list.setItemCollapsed({ section }, false);
			list.setItemCollapsed({ section: SessionInboxSection.Acknowledged }, !acknowledgedExpanded);
			list.setSelectedItems(unrelatedSelection ? [{ session: other.resource }, { session: existingAcknowledged.resource }] : [{ session: session.resource }]);
			list.setFocusedItem({ session: source === 'toolbar click' ? existingAcknowledged.resource : session.resource });
			list.focus();
			const row = list.getItemRow({ session: session.resource })!;
			await retry(async () => assert.ok(row.querySelector('.session-title-toolbar [aria-label^="Acknowledge"]')), 10, 100);
			const button = row.querySelector<HTMLElement>('.session-title-toolbar [aria-label^="Acknowledge"]')!;
			if (source !== 'toolbar click') {
				button.focus();
				assert.strictEqual(getActiveElement(), button);
				button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			}
			if (source === 'toolbar click') {
				button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			} else if (source === 'toolbar') {
				button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
				button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
			} else {
				button.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', keyCode: 121, shiftKey: true, bubbles: true }));
				button.dispatchEvent(new KeyboardEvent('keyup', { key: 'F10', keyCode: 121, shiftKey: true, bubbles: true }));
				assert.ok(shown);
				const action = shown.getActions().find(action => action.id === ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID)!;
				await shown.actionRunner!.run(action, shown.getActionsContext?.());
			}
			await retry(async () => assert.deepStrictEqual(list.getVisibleSessions().map(session => session.sessionId).sort(), [
				...(hasOther ? [other.sessionId] : []), ...(acknowledgedExpanded ? [session.sessionId, existingAcknowledged.sessionId] : []),
			].sort()), 10, 100);
			const acknowledged = model.getInboxState(session)?.kind;
			const acknowledgedCategory = list.getItemRow({ section: SessionInboxSection.Acknowledged })?.getAttribute('aria-label');
			const stillActive = activeSession.get().sessionId;
			const keyboardFocusRetained = list.element.contains(getActiveElement());
			const focusedSessions = list.getVisibleSessions().filter(session => list.getItemRow({ session: session.resource })?.classList.contains('focused')).map(session => session.sessionId);
			const emptyInboxFocused = list.getItemRow({ section: SessionInboxSection.ReadyForYou })?.classList.contains('focused');
			const selectedSessions = list.getVisibleSessions().filter(session => list.getItemRow({ session: session.resource })?.getAttribute('aria-selected') === 'true').map(session => session.sessionId);
			grouping = SessionsGrouping.Workspace;
			list.update();
			const availableElsewhere = list.getVisibleSessions().includes(session);
			grouping = SessionsGrouping.Inbox;
			built.status.set(SessionStatus.InProgress, undefined);
			built.status.set(SessionStatus.Completed, undefined);
			list.update();
			assert.deepStrictEqual({
				acknowledged, acknowledgedCategory, notices, stillActive, keyboardFocusRetained, focusedSessions, emptyInboxFocused, selectedSessions, opened, availableElsewhere, resurfaced: list.getVisibleSessions().includes(session),
				read: session.isRead.get(), otherRead: other.isRead.get(), archived: session.isArchived.get(),
				providerActions: { read: harness.managementService.readSessions, archived: harness.managementService.archived, cancelled: harness.managementService.cancelled, deleted: harness.managementService.deleted },
			}, {
				acknowledged: 'done', acknowledgedCategory: 'Acknowledged, 2', notices: [], stillActive: session.sessionId, keyboardFocusRetained: true,
				focusedSessions: hasOther ? [other.sessionId] : [], selectedSessions: [...(hasOther ? [other.sessionId] : []), ...(unrelatedSelection ? [existingAcknowledged.sessionId] : [])], emptyInboxFocused: !hasOther, opened: 0, availableElsewhere: true, resurfaced: true,
				read: true, otherRead: false, archived: false,
				providerActions: { read: [], archived: [], cancelled: [], deleted: [] },
			});
		});
	}

	test('inbox keeps the real archive toolbar target visible throughout onboarding', async () => {
		const sessions = ['first', 'second'].map(id => buildTestSession({ id, title: id }).session);
		const harness = createListHarness(store, sessions);
		store.add(new SessionsArchiveActionsContribution(harness.instantiationService.get(IConfigurationService)));
		harness.instantiationService.stub(ISessionsListModelService, store.add(harness.instantiationService.createInstance(SessionsListModelService)));
		const context = store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionsViewGroupingContext.bindTo(context).set(SessionsGrouping.Inbox);
		harness.instantiationService.stub(IContextKeyService, context);
		harness.instantiationService.stub(IMenuService, store.add(harness.instantiationService.createInstance(MenuService)));
		const container = harness.createContainer();
		const list = store.add(harness.instantiationService.createInstance(TestSessionsList, container, {
			grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Created, onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		const outside = container.appendChild($('button'));
		outside.focus();
		const firstId = getSessionArchiveOnboardingTargetId(sessions[0]);
		const secondId = getSessionArchiveOnboardingTargetId(sessions[1]);
		assert.strictEqual(findOnboardingTarget(mainWindow, firstId), undefined);
		const reveal = store.add(list.revealArchiveAction(sessions[0]));
		list.clearFocus();
		outside.focus();
		await retry(async () => assert.strictEqual(findOnboardingTarget(mainWindow, reveal.targetId)?.checkVisibility(), true), 10, 100);
		const during = {
			visible: findOnboardingTarget(mainWindow, firstId)?.checkVisibility(),
			unrelatedTarget: !!findOnboardingTarget(mainWindow, secondId),
		};
		list.update();
		await retry(async () => assert.strictEqual(findOnboardingTarget(mainWindow, firstId)?.checkVisibility(), true), 10, 100);
		reveal.dispose();
		await retry(async () => assert.strictEqual(findOnboardingTarget(mainWindow, firstId), undefined), 10, 100);
		assert.deepStrictEqual({ during, remainingClasses: container.querySelectorAll('.archive-onboarding').length }, {
			during: { visible: true, unrelatedTarget: false }, remainingClasses: 0,
		});
	});

	test('inbox merge invokes one repeated provider operation and rejects stale or multiple targets', async () => {
		const built = buildTestSession({ id: 'merge', title: 'Merge', workspace: 'Project', repository: 'owner/repo', pullRequest: { number: 1, title: 'PR' } });
		const merge: ISessionChangesetOperation = {
			id: 'pr-merge', label: 'Merge', scopes: [SessionChangesetOperationScope.Changeset], status: SessionChangesetOperationStatus.Idle,
		};
		const operations = ['branch', 'uncommitted', 'session'].map(id => observableValue<readonly ISessionChangesetOperation[]>(id, [merge]));
		const started = new DeferredPromise<void>();
		const completed = new DeferredPromise<void>();
		const calls: string[] = [];
		const changesets = ['branch', 'uncommitted', 'session'].map((changesetId, index) => upcastPartial<ISessionChangeset>({
			id: changesetId, isEnabled: constObservable(true), operations: operations[index],
			invokeOperation: async id => {
				calls.push(`${changesetId}:${id}`);
				operations[index].set([{ ...merge, status: SessionChangesetOperationStatus.Running }], undefined);
				await started.complete();
				await completed.p;
				operations[index].set([merge], undefined);
			},
		}));
		const session: ISession = { ...built.session, mainChat: constObservable({ ...built.mainChat.chat, changesets: constObservable(changesets) }) };
		const harness = createListHarness(store, [session]);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		const attention = new Map<string, IInboxSessionAttention>([[session.sessionId, { tab: InboxTab.ReadyToMerge, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: false }]]);
		harness.instantiationService.stub(ISessionAttentionService, upcastPartial<ISessionAttentionService>({ sessionAttention: constObservable(attention) }));
		const run = async (target: ISession | ISession[] = session) => CommandsRegistry.getCommand('sessionsViewPane.inboxMergePullRequest')!.handler(harness.instantiationService, target);
		const first = run();
		await started.p;
		const blocked = assert.rejects(run(), /no longer available/);
		await completed.complete();
		await first;
		await blocked;
		await assert.rejects(run([session, session]), /no longer available/);
		model.setInboxState([session], 'hold');
		await assert.rejects(run(), /no longer available/);
		model.setInboxState([session], undefined);
		for (const operation of operations) {
			operation.set([{ ...merge, status: SessionChangesetOperationStatus.Disabled }], undefined);
		}
		await assert.rejects(run(), /no longer available/);
		assert.deepStrictEqual(calls, ['branch:pr-merge']);
	});

	test('inbox merge checks every changeset for a running copy before selecting an idle operation', () => {
		const built = buildTestSession({ id: 'merge', title: 'Merge', workspace: 'Project', repository: 'owner/repo', pullRequest: { number: 1, title: 'PR' } });
		const merge: ISessionChangesetOperation = { id: 'pr-merge', label: 'Merge', scopes: [SessionChangesetOperationScope.Changeset], status: SessionChangesetOperationStatus.Idle };
		const operations = ['branch', 'uncommitted', 'session'].map(id => observableValue<readonly ISessionChangesetOperation[]>(id, [merge]));
		const changesets = operations.map(operations => upcastPartial<ISessionChangeset>({ isEnabled: constObservable(true), operations }));
		const session: ISession = { ...built.session, mainChat: constObservable({ ...built.mainChat.chat, changesets: constObservable(changesets) }) };
		const results = operations.map(operations => {
			operations.set([{ ...merge, status: SessionChangesetOperationStatus.Running }], undefined);
			const result = getInboxPullRequestMergeOperation(session);
			operations.set([merge], undefined);
			return result;
		});
		assert.deepStrictEqual(results, [undefined, undefined, undefined]);
	});

	test('inbox merge is context-menu-only, AI-gated and disabled for multi-selection', () => {
		const { grouping, contextKeyService } = createMenu();
		grouping.set(SessionsGrouping.Inbox);
		SessionItemCanMergePullRequestContext.bindTo(contextKeyService).set(true);
		const multiple = SessionItemIsMultiSelectionContext.bindTo(contextKeyService);
		const snapshot = () => [Menus.SessionItemToolbar, SessionItemContextMenuId].flatMap(id =>
			MenuRegistry.getMenuItems(id).filter(isIMenuItem)
				.filter(item => item.command.id === 'sessionsViewPane.inboxMergePullRequest' && contextKeyService.contextMatchesRules(item.when))
				.map(item => ({ group: item.group, enabled: contextKeyService.contextMatchesRules(item.command.precondition) })));
		const available = snapshot();
		multiple.set(true);
		const multi = snapshot();
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		assert.deepStrictEqual({ available, multi, hidden: snapshot() }, {
			available: [{ group: '1_state', enabled: true }],
			multi: [{ group: '1_state', enabled: false }], hidden: [],
		});
	});

	test('inbox merge rejects local, resource-only, disabled and running operations and ambiguous pull requests', () => {
		const built = buildTestSession({ id: 'merge', title: 'Merge', workspace: 'Project', repository: 'owner/repo', pullRequest: { number: 1, title: 'PR' } });
		const merge: ISessionChangesetOperation = { id: 'pr-merge', label: 'Merge', scopes: [SessionChangesetOperationScope.Changeset], status: SessionChangesetOperationStatus.Idle };
		const operations = observableValue<readonly ISessionChangesetOperation[]>('operations', []);
		const enabled = observableValue('enabled', true);
		const changeset = upcastPartial<ISessionChangeset>({ isEnabled: enabled, operations });
		const session: ISession = { ...built.session, mainChat: constObservable({ ...built.mainChat.chat, changesets: constObservable([changeset]) }) };
		const rejected = [
			[{ ...merge, id: 'merge' }],
			[{ ...merge, scopes: [SessionChangesetOperationScope.Resource] }],
			[{ ...merge, status: SessionChangesetOperationStatus.Disabled }],
			[{ ...merge, status: SessionChangesetOperationStatus.Running }],
		].map(candidates => {
			operations.set(candidates, undefined);
			return getInboxPullRequestMergeOperation(session);
		});
		operations.set([merge], undefined);
		enabled.set(false, undefined);
		rejected.push(getInboxPullRequestMergeOperation(session));
		enabled.set(true, undefined);
		rejected.push(getInboxPullRequestMergeOperation({ ...session, workspace: constObservable(undefined) }));
		const workspace = session.workspace.get()!;
		const other = buildTestSession({ id: 'other', title: 'Other', workspace: 'Other', repository: 'owner/repo', pullRequest: { number: 2, title: 'Other PR' } }).session.workspace.get()!;
		rejected.push(getInboxPullRequestMergeOperation({
			...session, workspace: constObservable({ ...workspace, folders: [...workspace.folders, ...other.folders] }),
		}));
		assert.deepStrictEqual({ rejected, available: getInboxPullRequestMergeOperation(session) }, {
			rejected: Array(7).fill(undefined), available: { changeset, operation: merge },
		});
	});

	test('inbox merge context menu follows actual selection without adding an inline action', async () => {
		const built = buildTestSession({ id: 'merge', title: 'Merge', workspace: 'Project', repository: 'owner/repo', pullRequest: { number: 1, title: 'PR' } });
		const changeset = upcastPartial<ISessionChangeset>({
			isEnabled: constObservable(true),
			operations: constObservable([{ id: 'pr-merge', label: 'Merge', scopes: [SessionChangesetOperationScope.Changeset], status: SessionChangesetOperationStatus.Idle }]),
		});
		const session: ISession = { ...built.session, mainChat: constObservable({ ...built.mainChat.chat, changesets: constObservable([changeset]) }) };
		const others = ['first', 'second'].map(id => buildTestSession({ id, title: id }).session);
		const harness = createListHarness(store, [session, ...others]);
		harness.instantiationService.stub(ISessionsListModelService, store.add(harness.instantiationService.createInstance(SessionsListModelService)));
		const attention = new Map<string, IInboxSessionAttention>([[session.sessionId, { tab: InboxTab.ReadyToMerge, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: false }]]);
		harness.instantiationService.stub(ISessionAttentionService, upcastPartial<ISessionAttentionService>({
			sessionAttention: constObservable(attention), acquireSessionAttention: () => toDisposable(() => { }),
		}));
		const context = store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionsViewGroupingContext.bindTo(context).set(SessionsGrouping.Inbox);
		harness.instantiationService.stub(IContextKeyService, context);
		harness.instantiationService.stub(IMenuService, store.add(harness.instantiationService.createInstance(MenuService)));
		let shown: IContextMenuDelegate | undefined;
		harness.instantiationService.stub(IContextMenuService, {
			showContextMenu: (delegate: IContextMenuDelegate) => { shown = delegate; },
		});
		const list = store.add(harness.instantiationService.createInstance(TestSessionsList, harness.createContainer(), {
			grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Created, onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		list.reveal(session.resource);
		const row = list.getItemRow({ session: session.resource })!;
		const select = async (sessions: readonly ISession[]) => {
			assert.ok(list.setSelectedItems(sessions.map(session => ({ session: session.resource }))));
			row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
			assert.ok(shown);
			return shown.getActions().find(action => action.id === 'sessionsViewPane.inboxMergePullRequest')!;
		};
		const single = (await select([session])).enabled;
		await retry(async () => assert.ok(row.querySelector('.session-title-toolbar [aria-label^="Acknowledge"]')), 10, 100);
		const inlineMerge = !!row.querySelector('.session-title-toolbar [aria-label="Merge Pull Request"]');
		const inlineAcknowledge = !!row.querySelector('.session-title-toolbar [aria-label^="Acknowledge"]');
		const multipleAction = await select([session, others[0]]);
		const multiple = multipleAction.enabled;
		await shown!.actionRunner!.run(multipleAction, shown!.getActionsContext?.());
		const blockedCalls = harness.commandService.calls.filter(call => call.commandId === 'sessionsViewPane.inboxMergePullRequest');
		const unrelated = (await select(others)).enabled;
		const restoredAction = await select([session]);
		const restored = restoredAction.enabled;
		await shown!.actionRunner!.run(restoredAction, shown!.getActionsContext?.());
		const calls = harness.commandService.calls.filter(call => call.commandId === 'sessionsViewPane.inboxMergePullRequest');
		assert.deepStrictEqual({
			single, multiple, unrelated, restored, blockedCalls, calls, inlineMerge, inlineAcknowledge,
		}, {
			single: true, multiple: false, unrelated: true, restored: true, blockedCalls: [],
			inlineMerge: false, inlineAcknowledge: true,
			calls: [{ commandId: 'sessionsViewPane.inboxMergePullRequest', args: [[session]] }],
		});
	});

	test('inbox snooze handles cancellation, timed presets, and validated custom dates', async () => {
		const session = buildTestSession({ id: 'first', title: 'First' }).session;
		const harness = createListHarness(store, [session]);
		const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
		harness.instantiationService.stub(ISessionsListModelService, model);
		harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => undefined);
		let choice: string | undefined;
		let input: string | undefined = undefined;
		const validation: (string | undefined | null)[] = [];
		harness.instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({}), 'pick', async (items: IQuickPickItem[]) => items.find(item => item.label === choice));
		harness.instantiationService.stub(IQuickInputService, 'input', async (options: IInputOptions) => {
			for (const value of ['not a date', '2000-01-01 09:00', '2099-02-30 09:00', '2099-12-01 09:00']) {
				const result = await options.validateInput!(value);
				validation.push(typeof result === 'object' && result ? result.content : result);
			}
			return input;
		});
		const run = () => CommandsRegistry.getCommand('sessionsViewPane.inboxSnooze')!.handler(harness.instantiationService, session);
		await run();
		const cancelled = model.getInboxState(session);
		choice = 'Tomorrow Morning';
		const now = new Date();
		await run();
		const timed = model.getInboxState(session);
		choice = 'Pick a Date and Time...';
		await run();
		const cancelledCustom = model.getInboxState(session);
		input = '2099-12-01 09:00';
		await run();
		assert.deepStrictEqual({ cancelled, timed, cancelledCustom, custom: model.getInboxState(session), validation: validation.map(Boolean), archived: session.isArchived.get() }, {
			cancelled: undefined,
			timed: { kind: 'snoozed', until: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9).getTime() },
			cancelledCustom: timed,
			custom: { kind: 'snoozed', until: new Date(2099, 11, 1, 9).getTime() },
			validation: [true, true, true, false, true, true, true, false], archived: false,
		});
	});

	for (const minutes of [10, 30]) {
		test(`inbox snooze for ${minutes} minutes applies the deadline to every selected session`, () => runWithFakedTimers({ useFakeTimers: true, startTime: new Date(2026, 10, 20, 23, 55).getTime() }, async () => {
			const sessions = ['first', 'second'].map(id => buildTestSession({ id, title: id }).session);
			const harness = createListHarness(store, sessions);
			const model = store.add(harness.instantiationService.createInstance(SessionsListModelService));
			harness.instantiationService.stub(ISessionsListModelService, model);
			harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}), 'getViewWithId', () => undefined);
			harness.instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({}), 'pick', async (items: IQuickPickItem[]) => items.find(item => item.label === `In ${minutes} Minutes`));
			const until = Date.now() + minutes * 60 * 1000;
			await CommandsRegistry.getCommand('sessionsViewPane.inboxSnooze')!.handler(harness.instantiationService, sessions);
			assert.deepStrictEqual(sessions.map(session => ({ state: model.getInboxState(session), archived: session.isArchived.get() })), sessions.map(() => ({
				state: { kind: 'snoozed', until },
				archived: false,
			})));
		}));
	}

	test('application filter command opens the registered Sessions view, and uses an embedded one only without it', async () => {
		const run = async (registered: boolean, embedded: boolean) => {
			const instantiationService = store.add(new TestInstantiationService());
			const calls: string[] = [];
			const view = (name: string) => upcastPartial<SessionsView>({ showApplicationFilters: () => calls.push(`${name}.showApplicationFilters`) });
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({
				openView: async (id: string) => {
					calls.push(`open ${id}`);
					return registered ? view('registered') as never : null;
				},
			}));
			instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => embedded ? view('embedded') : undefined }));
			await CommandsRegistry.getCommand(SHOW_SESSION_APPLICATION_FILTERS_COMMAND_ID)!.handler(instantiationService);
			return calls;
		};

		assert.deepStrictEqual({
			registeredAndEmbedded: await run(true, true),
			embeddedOnly: await run(false, true),
			neither: await run(false, false),
		}, {
			registeredAndEmbedded: ['open sessions.workbench.view.sessionsView', 'registered.showApplicationFilters'],
			embeddedOnly: ['open sessions.workbench.view.sessionsView', 'embedded.showApplicationFilters'],
			neither: ['open sessions.workbench.view.sessionsView'],
		});
	});

	test('opens the filter menu with Created In focused and returns focus to the list', () => {
		const { contextKeyService } = createMenu([buildTestSession({ id: 'external', title: 'External', application: 'copilot-cli' }).session]);
		const menuService = store.add(new MenuService(new TestCommandService(), new MockKeybindingService(), store.add(new InMemoryStorageService())));
		const container = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		const contextViewService = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				store.add(delegate.render(container));
				delegate.focus?.();
				return { close: () => delegate.onHide?.() };
			},
		});
		const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
		let shownMenu: IContextMenuDelegate | undefined;
		let shown = 0;
		let focused = 0;
		let hoverHidden = 0;
		const view = {
			sessionsHeaders: new Set(),
			sessionsControlContainer: container,
			scopedContextKeyService: contextKeyService,
			menuService,
			hoverService: { hideHover: () => hoverHidden++ },
			sessionsControl: { reportFilterMenuShown: () => shown++, focus: () => focused++ },
			contextMenuService: {
				showContextMenu: (delegate: IContextMenuDelegate) => {
					shownMenu = delegate;
					handler.showContextMenu(delegate);
				},
			},
			showApplicationFilters: SessionsView.prototype.showApplicationFilters,
		};
		view.showApplicationFilters();
		const focusedAction = getActiveElement()?.textContent;
		shownMenu?.onHide?.(true);

		assert.deepStrictEqual({ focusedAction, shown, focused, hoverHidden }, {
			focusedAction: 'Created In',
			shown: 1,
			focused: 1,
			hoverHidden: 1,
		});
	});

	test('exposes each category at the top level and keeps view actions separate from filters', () => {
		const { snapshot } = createMenu();
		assert.deepStrictEqual(snapshot(Menus.SessionsViewFilter), [
			{ title: 'Ordering', group: '1_presentation', submenu: Menus.SessionsViewOrdering.id },
			{ title: 'Grouping', group: '1_presentation', submenu: Menus.SessionsViewGrouping.id },
			{ title: 'Show', group: '1_presentation', submenu: Menus.SessionsViewShow.id },
			{ title: 'Environment', group: '2_filters', submenu: Menus.SessionsViewEnvironment.id },
			{ title: 'Created In', group: '2_filters', submenu: Menus.SessionsViewSource.id },
			{ title: 'Harness', group: '2_filters', submenu: Menus.SessionsViewHarness.id },
			{ title: 'Created Externally', group: '3_visibility', submenu: Menus.SessionsViewExternalFilter.id },
			{ title: 'Reset Filters', group: '5_reset' },
		]);
	});

	test('places Compact View and Collapse All Groups before the management overflow group', () => {
		const { snapshot, contextKeyService } = createMenu();
		store.add(MenuRegistry.appendMenuItem(Menus.SidebarSessionsHeader, {
			command: { id: 'test.manage', title: 'Manage' },
			group: '2_manage',
		}));
		const menuService = store.add(new MenuService(new TestCommandService(), new MockKeybindingService(), store.add(new InMemoryStorageService())));
		const { primary, secondary } = getActionBarActions(
			menuService.getMenuActions(Menus.SidebarSessionsHeader, contextKeyService),
			group => group.startsWith('navigation'),
		);
		const viewActionIds = ['sessionsViewPane.toggleCompact', 'sessionsViewPane.collapseAllGroups'];
		assert.deepStrictEqual({
			group: snapshot(Menus.SidebarSessionsHeader).filter(item => item.group === '1_view'),
			primary: primary.filter(action => viewActionIds.includes(action.id)).map(action => action.id),
			secondary: secondary.filter(action => [...viewActionIds, 'test.manage'].includes(action.id)).map(action => action.id),
			filter: snapshot(Menus.SessionsViewFilter).filter(item => item.title === 'Compact View' || item.title === 'Collapse All Groups'),
		}, {
			group: [
				{ title: 'Compact View', group: '1_view', checked: false },
				{ title: 'Collapse All Groups', group: '1_view' },
			],
			primary: [],
			secondary: [...viewActionIds, 'test.manage'],
			filter: [],
		});
	});

	test('preserves the Compact View toggle and hides header view actions when AI is disabled', () => {
		const { snapshot, compact, contextKeyService } = createMenu();
		const viewActions = () => snapshot(Menus.SidebarSessionsHeader).filter(item => item.group === '1_view');
		compact.set(true);
		const checked = viewActions();
		IsPhoneLayoutContext.bindTo(contextKeyService).set(true);
		const phone = viewActions();
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		assert.deepStrictEqual({ checked, phone, disabled: viewActions() }, {
			checked: [
				{ title: 'Compact View', group: '1_view', checked: true },
				{ title: 'Collapse All Groups', group: '1_view' },
			],
			phone: [{ title: 'Collapse All Groups', group: '1_view' }],
			disabled: [],
		});
	});

	test('Created Externally keeps its time choice independent from the opt-in External section', async () => {
		const { snapshot, run } = createMenu();
		const selected = () => ({
			title: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewExternalFilter.id)?.title,
			checked: snapshot(Menus.SessionsViewExternalFilter).filter(item => item.checked).map(item => item.title),
		});
		const defaults = snapshot(Menus.SessionsViewExternalFilter);
		await run('sessionsViewPane.toggleExternalSessionsSection');
		const grouped = selected();
		await run(`agentSessions.filter.external.last30Days.${Menus.SessionsViewExternalFilter.id.toLowerCase()}`);
		const changedTime = selected();
		await run('sessionsViewPane.toggleExternalSessionsSection');

		assert.deepStrictEqual({ defaults, grouped, changedTime, ungrouped: selected() }, {
			defaults: [
				{ title: 'None', group: '1_modes', checked: false },
				{ title: 'Recent', group: '1_modes', checked: false },
				{ title: 'Last 24 Hours', group: '1_modes', checked: false },
				{ title: 'Last 7 Days', group: '1_modes', checked: true },
				{ title: 'Last 30 Days', group: '1_modes', checked: false },
				{ title: 'Show in External Section', group: '2_grouping', checked: false },
			],
			grouped: {
				title: 'Created Externally',
				checked: ['Last 7 Days', 'Show in External Section'],
			},
			changedTime: {
				title: 'Created Externally',
				checked: ['Last 30 Days', 'Show in External Section'],
			},
			ungrouped: { title: 'Created Externally', checked: ['Last 30 Days'] },
		});
	});

	test('picking a worktree folder opens the session of it shown last, else its most recent one, and nothing for All Worktrees, a shown session of it, or a stored folder that applies again', async () => {
		const inFolder = (id: string, path: string, minutesAgo: number): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id, minutesAgo }).session, workspace: constObservable(workspace) };
		};
		const main = inFolder('main', '/work/vscode', 1);
		const older = inFolder('older', '/work/vscode.worktrees/first', 30);
		const newer = inFolder('newer', '/work/vscode.worktrees/first', 20);
		const second = inFolder('second', '/work/vscode.worktrees/second', 10);
		const menu = createMenu([main]);
		menu.shown.set(main, undefined);
		// Stored before, its sessions not there yet, as at startup: applying again opens nothing
		const first = getSessionFilterOptions([older], [], () => true, extUriBiasedIgnorePathCase).find(option => option.filter.kind === 'worktree')!.filter.id;
		menu.filters.setSelectedWorktree(first);
		menu.setSessions([main, older, newer, second]);
		const late = [...menu.opened];
		const pick = async (label: string) => {
			const item = MenuRegistry.getMenuItems(Menus.SessionsViewWorktree).filter(isIMenuItem).find(candidate => (typeof candidate.command.title === 'string' ? candidate.command.title : candidate.command.title.value) === label)!;
			await menu.run(item.command.id);
			// It opens once allowed to, which it asks first
			await timeout(0);
		};
		await pick('All Worktrees');
		const all = [...menu.opened];
		await pick('first');
		const mostRecent = [...menu.opened];
		menu.shown.set(older, undefined);
		menu.shown.set(second, undefined);
		await pick('first');
		const remembered = menu.opened.slice(mostRecent.length);
		menu.shown.set(newer, undefined);
		await pick('first');

		assert.deepStrictEqual({ late, all, mostRecent, remembered, alreadyShown: menu.opened.slice(mostRecent.length + remembered.length) }, {
			late: [],
			all: [],
			mostRecent: ['newer'],
			remembered: ['older'],
			alreadyShown: [],
		});
	});

	test('a worktree row keeps picking its own folder when the folders offered change while the menu shows it', async () => {
		const inFolder = (id: string, path: string, minutesAgo: number): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id, minutesAgo }).session, workspace: constObservable(workspace) };
		};
		const main = inFolder('main', '/work/vscode', 1);
		const first = inFolder('first', '/work/vscode.worktrees/first', 20);
		const second = inFolder('second', '/work/vscode.worktrees/second', 10);
		const menu = createMenu([main, first, second]);
		menu.shown.set(main, undefined);
		const rows = () => MenuRegistry.getMenuItems(Menus.SessionsViewWorktree).filter(isIMenuItem).map(item => ({
			label: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
			command: item.command.id,
			order: item.order ?? 0,
		}));
		const [earlier, later] = rows().filter(row => row.label === 'first' || row.label === 'second').sort((a, b) => a.order - b.order);
		// The earlier folder goes away while the menu still shows the later one's row
		menu.setSessions([main, earlier.label === 'first' ? second : first]);
		await menu.run(later.command);
		await timeout(0);

		assert.deepStrictEqual({
			sameCommand: rows().find(row => row.label === later.label)?.command === later.command,
			opened: menu.opened,
		}, {
			sameCommand: true,
			opened: [later.label],
		});
	});

	test('picking a worktree folder opens its session only once allowed to, as a click in the list does, and not where a later change came meanwhile', async () => {
		const inFolder = (id: string, path: string, minutesAgo: number): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id, minutesAgo }).session, workspace: constObservable(workspace) };
		};
		const main = inFolder('main', '/work/vscode', 1);
		const first = inFolder('first', '/work/vscode.worktrees/first', 20);
		const menu = createMenu([main, first]);
		menu.shown.set(main, undefined);
		const pick = async (label: string) => {
			const item = MenuRegistry.getMenuItems(Menus.SessionsViewWorktree).filter(isIMenuItem).find(candidate => (typeof candidate.command.title === 'string' ? candidate.command.title : candidate.command.title.value) === label)!;
			await menu.run(item.command.id);
			await timeout(0);
		};
		const asked: string[] = [];
		menu.setCanOpenSession(async session => { asked.push(session.sessionId); return false; });
		await pick('first');
		const refused = { asked: [...asked], opened: [...menu.opened], shown: menu.shown.get()?.sessionId };
		// Allowed only after the user changed the filters again
		const allowed = new DeferredPromise<boolean>();
		menu.setCanOpenSession(() => allowed.p);
		const picking = pick('first');
		await timeout(0);
		await pick('All Worktrees');
		allowed.complete(true);
		await picking;
		await timeout(0);
		const superseded = [...menu.opened];
		menu.setCanOpenSession(async () => true);
		await pick('vscode');
		await pick('first');
		const opened = [...menu.opened];
		// A failure to ask is reported, rather than swallowed or opening anyway
		const errors: unknown[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(error));
		try {
			menu.setCanOpenSession(async () => { throw new Error('trust failed'); });
			await pick('vscode');
			await pick('first');
			await timeout(0);
		} finally {
			setUnexpectedErrorHandler(previousHandler);
		}

		assert.deepStrictEqual({ refused, superseded, opened, failed: { opened: menu.opened.length - opened.length, errors: errors.map(error => (error as Error).message) } }, {
			refused: { asked: ['first'], opened: [], shown: 'main' },
			superseded: [],
			opened: ['first'],
			failed: { opened: 0, errors: ['trust failed'] },
		});
	});

	test('offers the Worktrees filter in a plain empty window, which has no scope but is not in the Agents mode', () => {
		const inFolder = (id: string, path: string): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id }).session, workspace: constObservable(workspace) };
		};
		const sessions = [inFolder('main', '/work/vscode'), inFolder('first', '/work/vscode.worktrees/first')];
		const menu = createMenu(sessions, [], undefined, undefined, { emptyWindow: true });

		assert.deepStrictEqual({
			submenu: menu.snapshot(Menus.SessionsViewFilter).some(item => item.submenu === Menus.SessionsViewWorktree.id),
			entries: MenuRegistry.getMenuItems(Menus.SessionsViewWorktree).filter(isIMenuItem).length > 0,
		}, { submenu: true, entries: true });
	});

	test('offers no Worktrees filter in the Agents window, where a folder selected in an editor window selects nothing', () => {
		const inFolder = (id: string, path: string): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id }).session, workspace: constObservable(workspace) };
		};
		const sessions = [inFolder('main', '/work/vscode'), inFolder('first', '/work/vscode.worktrees/first')];
		// A folder selected in an editor window, whose profile the Agents window shares
		const menu = createMenu(sessions, [], undefined, undefined, { sessionsWindow: true });
		menu.filters.setSelectedWorktree(getSessionFilterOptions(sessions, [], () => true, extUriBiasedIgnorePathCase).find(option => option.filter.kind === 'worktree' && option.label === 'first')!.filter.id);

		assert.deepStrictEqual({
			submenu: menu.snapshot(Menus.SessionsViewFilter).some(item => item.submenu === Menus.SessionsViewWorktree.id),
			entries: MenuRegistry.getMenuItems(Menus.SessionsViewWorktree).filter(isIMenuItem).length,
		}, { submenu: false, entries: 0 });
	});

	test('offers the Worktrees filter and groups as an editor window outside the Agents mode, following the mode as the window enters and leaves Agents mode', () => {
		const inFolder = (id: string, path: string): ISession => {
			const root = URI.file(path);
			const workspace: ISessionWorkspace = {
				uri: root, label: id, icon: Codicon.folder, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
				folders: [{ root, workingDirectory: root, name: id, description: undefined, gitRepository: undefined }],
			};
			return { ...buildTestSession({ id, title: id }).session, workspace: constObservable(workspace) };
		};
		const sessions = [inFolder('main', '/work/vscode'), inFolder('first', '/work/vscode.worktrees/first')];
		const onDidChangeWorkbenchMode = store.add(new Emitter<WorkbenchMode>());
		let mode = WorkbenchMode.Editor;
		// A plain empty window, which has no scope in both modes
		const window = upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkbenchMode: onDidChangeWorkbenchMode.event,
			getWorkbenchMode: () => mode,
			onDidChangeWorkbenchScope: Event.None,
			getWorkbenchScope: () => undefined,
		});
		const setMode = (value: WorkbenchMode) => { mode = value; onDidChangeWorkbenchMode.fire(value); };
		const groupings = new ChatViewSessionsListProvider(window).groupings;
		const createOffersWorktreeFilter = Reflect.get(SessionsView.prototype, 'createOffersWorktreeFilter') as (this: { readonly workspaceContextService: IWorkspaceContextService }) => IObservable<boolean>;
		const menu = createMenu(sessions, [], undefined, undefined, { emptyWindow: true, offersWorktreeFilter: createOffersWorktreeFilter.call({ workspaceContextService: window }) });
		const state = () => ({
			worktreeFilter: menu.snapshot(Menus.SessionsViewFilter).some(item => item.submenu === Menus.SessionsViewWorktree.id),
			offered: groupings.get().offered,
		});

		const editor = state();
		setMode(WorkbenchMode.Agents);
		const agents = state();
		setMode(WorkbenchMode.Editor);

		assert.deepStrictEqual({ editor, agents, back: state() }, {
			editor: { worktreeFilter: true, offered: CHAT_VIEW_SESSIONS_GROUPINGS.offered },
			agents: { worktreeFilter: false, offered: CHAT_VIEW_AGENTS_MODE_SESSIONS_GROUPINGS.offered },
			back: { worktreeFilter: true, offered: CHAT_VIEW_SESSIONS_GROUPINGS.offered },
		});
	});

	test('Show lists Show Automations, Show Done and Show Only Scheduled below Recent and All, and Show Automations chooses the setting', async () => {
		const { snapshot, run, grouping, contextKeyService, configurationService } = createMenu();
		const disabled = snapshot(Menus.SessionsViewShow);
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		await configurationService.updateValue(SESSIONS_SEND_LATER_ENABLED_SETTING, true);
		const enabled = snapshot(Menus.SessionsViewShow);
		grouping.set(SessionsGrouping.Date);
		const time = snapshot(Menus.SessionsViewShow);
		const defaults = snapshot(Menus.SessionsViewAutomations);
		configurationService.updates.length = 0;
		await run(`sessionsViewPane.showAutomations.${AutomationSessionsListMode.Always}`);

		const capping = [
			{ title: 'Recent', group: '1_show', checked: true },
			{ title: 'All', group: '1_show', checked: false },
		];
		const visibility = [
			{ title: 'Show Automations', group: '2_visibility', submenu: Menus.SessionsViewAutomations.id },
			{ title: 'Show Done', group: '2_visibility', checked: false },
			{ title: 'Show Only Scheduled', group: '2_visibility', checked: false, enabled: true },
		];
		assert.deepStrictEqual({
			disabled,
			enabled,
			time,
			defaults,
			checked: snapshot(Menus.SessionsViewAutomations).filter(item => item.checked).map(item => item.title),
			updates: configurationService.updates,
		}, {
			disabled: [...capping, { title: 'Show Done', group: '2_visibility', checked: false }],
			enabled: [...capping, ...visibility],
			time: visibility,
			defaults: [
				{ title: 'Always', group: '1_modes', checked: false },
				{ title: 'After Reply', group: '1_modes', checked: true },
				{ title: 'Never', group: '1_modes', checked: false },
			],
			checked: ['Always'],
			updates: [[SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, AutomationSessionsListMode.Always]],
		});
	});

	test('keeps submenu titles unchanged while checked items track the selected choices', () => {
		const { snapshot, sorting, grouping, capped } = createMenu();
		sorting.set(SessionsSorting.Updated);
		capped.set(false);
		const workspaceTitles = snapshot(Menus.SessionsViewFilter).filter(item => item.group === '1_presentation').map(item => item.title);
		const show = snapshot(Menus.SessionsViewShow);
		grouping.set(SessionsGrouping.Repository);
		const repositoryTitles = snapshot(Menus.SessionsViewFilter).filter(item => item.group === '1_presentation').map(item => item.title);
		const repositoryShow = snapshot(Menus.SessionsViewShow);
		grouping.set(SessionsGrouping.Environment);
		const environmentTitles = snapshot(Menus.SessionsViewFilter).filter(item => item.group === '1_presentation').map(item => item.title);
		const environmentGrouping = snapshot(Menus.SessionsViewGrouping);
		const environmentShow = snapshot(Menus.SessionsViewShow);
		grouping.set(SessionsGrouping.Date);

		assert.deepStrictEqual({
			workspaceTitles,
			repositoryTitles,
			environmentTitles,
			environmentGrouping,
			environmentShow,
			timeTitles: snapshot(Menus.SessionsViewFilter).filter(item => item.group === '1_presentation').map(item => item.title),
			timeShow: snapshot(Menus.SessionsViewShow),
			ordering: snapshot(Menus.SessionsViewOrdering),
			grouping: snapshot(Menus.SessionsViewGrouping),
			show,
			repositoryShow,
		}, {
			workspaceTitles: ['Ordering', 'Grouping', 'Show'],
			repositoryTitles: ['Ordering', 'Grouping', 'Show'],
			environmentTitles: ['Ordering', 'Grouping', 'Show'],
			environmentGrouping: [
				{ title: 'Time', group: '1_group', checked: false },
				{ title: 'Workspace', group: '1_group', checked: false },
				{ title: 'Repository', group: '1_group', checked: false },
				{ title: 'Environment', group: '1_group', checked: true },
			],
			environmentShow: [
				{ title: 'Recent', group: '1_show', checked: false },
				{ title: 'All', group: '1_show', checked: true },
				{ title: 'Show Done', group: '2_visibility', checked: false },
			],
			timeTitles: ['Ordering', 'Grouping', 'Show'],
			timeShow: [{ title: 'Show Done', group: '2_visibility', checked: false }],
			ordering: [
				{ title: 'Created', group: '1_sort', checked: false },
				{ title: 'Updated', group: '1_sort', checked: true },
			],
			grouping: [
				{ title: 'Time', group: '1_group', checked: true },
				{ title: 'Workspace', group: '1_group', checked: false },
				{ title: 'Repository', group: '1_group', checked: false },
				{ title: 'Environment', group: '1_group', checked: false },
			],
			show: [
				{ title: 'Recent', group: '1_show', checked: false },
				{ title: 'All', group: '1_show', checked: true },
				{ title: 'Show Done', group: '2_visibility', checked: false },
			],
			repositoryShow: [
				{ title: 'Recent', group: '1_show', checked: false },
				{ title: 'All', group: '1_show', checked: true },
				{ title: 'Show Done', group: '2_visibility', checked: false },
			],
		});
	});

	test('routes filters to their own submenus and separates sources by ordered environments', () => {
		const sessions = [
			buildTestSession({ id: 'remote-z', title: 'Remote Z', environment: 'remote-z' }).session,
			buildTestSession({ id: 'cloud-slack', title: 'Slack', environment: 'cloud', application: 'slack' }).session,
			buildTestSession({ id: 'local', title: 'Local' }).session,
			buildTestSession({ id: 'local-claude', title: 'Claude', harness: 'claude', application: 'claude' }).session,
			buildTestSession({ id: 'local-codex', title: 'Codex', harness: 'codex', application: 'codex' }).session,
			buildTestSession({ id: 'local-cli', title: 'CLI', application: 'github/cli' }).session,
			buildTestSession({ id: 'local-third-party', title: 'Third Party', application: 'third-party' }).session,
			buildTestSession({ id: 'remote-a', title: 'Remote A', environment: 'remote-a' }).session,
			buildTestSession({ id: 'remote-a-cli', title: 'CLI', environment: 'remote-a', application: 'github/cli' }).session,
			buildTestSession({ id: 'remote-z-claude', title: 'Claude', environment: 'remote-z', application: 'claude' }).session,
			buildTestSession({ id: 'cloud-app', title: 'App', environment: 'cloud', application: 'github/autopilot' }).session,
			buildTestSession({ id: 'cloud-cli', title: 'CLI', environment: 'cloud', application: 'github/cli' }).session,
		];
		const { snapshot } = createMenu(sessions, [{ id: 'remote-z', label: 'Z Host' }, { id: 'remote-a', label: 'A Host' }]);
		assert.deepStrictEqual({
			environments: snapshot(Menus.SessionsViewEnvironment),
			sources: snapshot(Menus.SessionsViewSource),
			harnesses: snapshot(Menus.SessionsViewHarness),
		}, {
			environments: [
				{ title: 'This Computer', group: '2_environments', checked: true },
				{ title: 'Cloud', group: '2_environments', checked: true },
				{ title: 'A Host', group: '2_environments', checked: true },
				{ title: 'Z Host', group: '2_environments', checked: true },
			],
			sources: [
				{ title: 'Claude (This Computer)', group: '3_applications_000000', checked: false },
				{ title: 'Codex (This Computer)', group: '3_applications_000000', checked: false },
				{ title: 'Copilot CLI (This Computer)', group: '3_applications_000000', checked: false },
				{ title: 'Third-party (This Computer)', group: '3_applications_000000', checked: false },
				{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: true },
				{ title: 'Copilot App (Cloud)', group: '3_applications_000001', checked: true },
				{ title: 'Copilot CLI (Cloud)', group: '3_applications_000001', checked: true },
				{ title: 'Slack (Cloud)', group: '3_applications_000001', checked: false },
				{ title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true },
				{ title: 'Copilot CLI (A Host)', group: '3_applications_000002', checked: false },
				{ title: 'VS Code (A Host)', group: '3_applications_000002', checked: true },
				{ title: 'Claude (Z Host)', group: '3_applications_000003', checked: false },
				{ title: 'VS Code (Z Host)', group: '3_applications_000003', checked: true },
			],
			harnesses: [
				{ title: 'Copilot', group: '1_harnesses', checked: true },
				{ title: 'Claude', group: '1_harnesses', checked: true },
				{ title: 'Codex', group: '1_harnesses', checked: true },
			],
		});
	});

	test('remote application opt-ins stay scoped to their host and Reset restores VS Code-only defaults', async () => {
		const sessions = [
			buildTestSession({ id: 'local-codex', title: 'Local Codex', application: 'codex' }).session,
			buildTestSession({ id: 'cloud-codex', title: 'Cloud Codex', environment: 'cloud', application: 'codex' }).session,
			buildTestSession({ id: 'first-vscode', title: 'First VS Code', environment: 'first-host' }).session,
			buildTestSession({ id: 'first-codex', title: 'First Codex', environment: 'first-host', application: 'codex' }).session,
			buildTestSession({ id: 'second-vscode', title: 'Second VS Code', environment: 'second-host' }).session,
			buildTestSession({ id: 'second-codex', title: 'Second Codex', environment: 'second-host', application: 'codex' }).session,
		];
		const { snapshot, filters, run } = createMenu(sessions, [{ id: 'first-host', label: 'First Host' }, { id: 'second-host', label: 'Second Host' }]);
		const state = () => ({
			visible: sessions.filter(session => filters.matches(session)).map(session => session.sessionId),
			sources: snapshot(Menus.SessionsViewSource).map(item => [item.title, item.checked]),
		});
		const defaults = state();
		const codexAction = MenuRegistry.getMenuItems(Menus.SessionsViewSource).filter(isIMenuItem).find(item => item.command.title === 'Codex (First Host)');
		assert.ok(codexAction);
		await run(codexAction.command.id);
		const optedIn = state();
		await run('sessionsViewPane.resetFilters');
		assert.deepStrictEqual({ defaults, optedIn, reset: state() }, {
			defaults: {
				visible: ['cloud-codex', 'first-vscode', 'second-vscode'],
				sources: [['Codex (This Computer)', false], ['VS Code (This Computer)', true], ['Codex (Cloud)', true], ['VS Code (Cloud)', true], ['Codex (First Host)', false], ['VS Code (First Host)', true], ['Codex (Second Host)', false], ['VS Code (Second Host)', true]],
			},
			optedIn: {
				visible: ['cloud-codex', 'first-vscode', 'first-codex', 'second-vscode'],
				sources: [['Codex (This Computer)', false], ['VS Code (This Computer)', true], ['Codex (Cloud)', true], ['VS Code (Cloud)', true], ['Codex (First Host)', true], ['VS Code (First Host)', true], ['Codex (Second Host)', false], ['VS Code (Second Host)', true]],
			},
			reset: defaults,
		});
	});

	test('VS Code toggles work before any sessions and Reset restores defaults and Show Recent', async () => {
		const local = buildTestSession({ id: 'local', title: 'Local' }).session;
		const cloud = buildTestSession({ id: 'cloud', title: 'Cloud', environment: 'cloud' }).session;
		const { snapshot, filters, capped, run, sessionsControl, setSessions, showAll } = createMenu();
		const localAction = MenuRegistry.getMenuItems(Menus.SessionsViewSource).filter(isIMenuItem)[0];
		await run(localAction.command.id);
		await run('sessionsViewPane.filterArchived');
		showAll();
		setSessions([local, cloud]);
		const selected = {
			local: filters.matches(local),
			cloud: filters.matches(cloud),
			archived: !sessionsControl.isExcludeArchived(),
			sources: snapshot(Menus.SessionsViewSource),
			environments: snapshot(Menus.SessionsViewEnvironment),
		};
		await run('sessionsViewPane.resetFilters');
		assert.deepStrictEqual({
			selected,
			reset: {
				local: filters.matches(local),
				cloud: filters.matches(cloud),
				archived: !sessionsControl.isExcludeArchived(),
				show: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewShow.id)?.title,
				capped: capped.get(),
			},
		}, {
			selected: {
				local: false,
				cloud: true,
				archived: true,
				sources: [
					{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: false },
					{ title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true },
				],
				environments: [
					{ title: 'This Computer', group: '2_environments', checked: true },
					{ title: 'Cloud', group: '2_environments', checked: true },
				],
			},
			reset: { local: true, cloud: true, archived: false, show: 'Show', capped: true },
		});
	});

	test('Reset Filters shows an undo notice that restores the previous filters and their checked menu items', async () => {
		const local = buildTestSession({ id: 'local', title: 'Local' }).session;
		const { snapshot, filters, capped, run, notices, showAll } = createMenu([local]);
		const localAction = MenuRegistry.getMenuItems(Menus.SessionsViewSource).filter(isIMenuItem).find(item => item.command.title === 'VS Code (This Computer)');
		assert.ok(localAction);
		await run(localAction.command.id);
		await run('sessionsViewPane.filterArchived');
		showAll();
		const state = () => ({
			local: filters.matches(local),
			localChecked: snapshot(Menus.SessionsViewSource).find(item => item.title === 'VS Code (This Computer)')?.checked,
			showDoneChecked: snapshot(Menus.SessionsViewShow).find(item => item.title === 'Show Done')?.checked,
			showRecent: capped.get(),
		});
		const before = state();
		await run('sessionsViewPane.resetFilters');
		const reset = state();
		await notices[0].undo();

		assert.deepStrictEqual({ before, reset, notices: notices.map(notice => notice.message(notice.count)), undone: state() }, {
			before: { local: false, localChecked: false, showDoneChecked: true, showRecent: false },
			reset: { local: true, localChecked: true, showDoneChecked: false, showRecent: true },
			notices: ['Filters reset'],
			undone: { local: false, localChecked: false, showDoneChecked: true, showRecent: false },
		});
	});

	test('scopes Created In to included environments without changing application selections', async () => {
		const sessions = [
			buildTestSession({ id: 'local', title: 'Local' }).session,
			buildTestSession({ id: 'cloud', title: 'Cloud', environment: 'cloud' }).session,
			buildTestSession({ id: 'slack', title: 'Slack', environment: 'cloud', application: 'slack' }).session,
			buildTestSession({ id: 'teams', title: 'Teams', environment: 'cloud', application: 'teams' }).session,
			buildTestSession({ id: 'remote', title: 'Remote', environment: 'remote' }).session,
		];
		const { snapshot, filters, run } = createMenu(sessions, [{ id: 'remote', label: 'Build Server' }]);
		filters.setExcluded({ kind: 'application', environment: 'cloud', id: 'vscode' }, true);
		filters.setExcluded({ kind: 'application', environment: 'cloud', id: 'slack' }, false);
		const before = snapshot(Menus.SessionsViewSource);
		const cloudAction = MenuRegistry.getMenuItems(Menus.SessionsViewEnvironment).filter(isIMenuItem)[1];
		await run(cloudAction.command.id);
		const excluded = {
			title: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewEnvironment.id)?.title,
			sources: snapshot(Menus.SessionsViewSource),
			visible: sessions.filter(session => filters.matches(session)).map(session => session.sessionId),
		};
		await run(cloudAction.command.id);
		const restored = {
			title: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewEnvironment.id)?.title,
			sources: snapshot(Menus.SessionsViewSource),
			visible: sessions.filter(session => filters.matches(session)).map(session => session.sessionId),
		};
		assert.deepStrictEqual({ excluded, restored }, {
			excluded: {
				title: 'Environment',
				sources: [
					{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: true },
					{ title: 'VS Code (Build Server)', group: '3_applications_000002', checked: true },
				],
				visible: ['local', 'remote'],
			},
			restored: { title: 'Environment', sources: before, visible: ['local', 'slack', 'remote'] },
		});
	});

	test('keeps creation choices when application, harness, and archive filters exclude every session', () => {
		const session = buildTestSession({ id: 'archived', title: 'Archived', isArchived: true }).session;
		const { snapshot, filters, sessionsControl } = createMenu([session]);
		filters.setExcluded({ kind: 'harness', id: 'copilot' }, true);
		filters.setExcluded({ kind: 'application', environment: 'local', id: 'vscode' }, true);
		assert.deepStrictEqual({
			visible: filters.matches(session),
			excludeArchived: sessionsControl.isExcludeArchived(),
			sources: snapshot(Menus.SessionsViewSource),
			environments: snapshot(Menus.SessionsViewEnvironment),
		}, {
			visible: false,
			excludeArchived: true,
			sources: [
				{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: false },
				{ title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true },
			],
			environments: [
				{ title: 'This Computer', group: '2_environments', checked: true },
				{ title: 'Cloud', group: '2_environments', checked: true },
			],
		});
	});

	test('keeps the Environment filter where the workspaces filter setting is on but shows no bar', () => {
		const sessions = [
			buildTestSession({ id: 'local', title: 'Local' }).session,
			buildTestSession({ id: 'cloud', title: 'Cloud', environment: 'cloud' }).session,
		];
		const { snapshot, filters } = createMenu(sessions, [], undefined, undefined, { scopesWindow: constObservable(false) });
		filters.setExcluded({ kind: 'environment', id: 'cloud' }, true);
		assert.deepStrictEqual({
			environment: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewEnvironment.id)?.title,
			sources: snapshot(Menus.SessionsViewSource).map(item => item.title),
		}, {
			environment: 'Environment',
			sources: ['VS Code (This Computer)'],
		});
	});

	test('offers VS Code in an empty catalog and scopes its choices to included environments', () => {
		const { snapshot, filters } = createMenu();
		const state = () => ({
			title: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewEnvironment.id)?.title,
			sources: snapshot(Menus.SessionsViewSource),
		});
		const empty = state();
		filters.setExcluded({ kind: 'environment', id: 'cloud' }, true);
		const local = state();
		filters.setExcluded({ kind: 'environment', id: 'local' }, true);
		const none = state();
		filters.setExcluded({ kind: 'environment', id: 'cloud' }, false);
		const cloud = state();
		const localApplication = { title: 'VS Code (This Computer)', group: '3_applications_000000', checked: true };
		const cloudApplication = { title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true };
		assert.deepStrictEqual({ empty, local, none, cloud }, {
			empty: { title: 'Environment', sources: [localApplication, cloudApplication] },
			local: { title: 'Environment', sources: [localApplication] },
			none: {
				title: 'Environment',
				sources: [{ title: 'Select an Environment First', group: '3_applications', enabled: false }],
			},
			cloud: { title: 'Environment', sources: [cloudApplication] },
		});
	});

	test('offers a VS Code toggle for a connected remote host before it has any sessions', async () => {
		const { snapshot, filters, run, setSessions } = createMenu([], [{ id: 'remote', label: 'Build Server' }]);
		const before = snapshot(Menus.SessionsViewSource);
		const vscodeAction = MenuRegistry.getMenuItems(Menus.SessionsViewSource).filter(isIMenuItem).find(item => item.command.title === 'VS Code (Build Server)');
		assert.ok(vscodeAction);
		await run(vscodeAction.command.id);
		const remote = buildTestSession({ id: 'remote-vscode', title: 'Remote VS Code', environment: 'remote' }).session;
		setSessions([remote]);
		assert.deepStrictEqual({ before, after: snapshot(Menus.SessionsViewSource), visible: filters.matches(remote) }, {
			before: [
				{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: true },
				{ title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true },
				{ title: 'VS Code (Build Server)', group: '3_applications_000002', checked: true },
			],
			after: [
				{ title: 'VS Code (This Computer)', group: '3_applications_000000', checked: true },
				{ title: 'VS Code (Cloud)', group: '3_applications_000001', checked: true },
				{ title: 'VS Code (Build Server)', group: '3_applications_000002', checked: false },
			],
			visible: false,
		});
	});

	test('keeps the Environment title and cached creation choices through disconnect, rename, and catalog changes', () => {
		const connected = observableValue('connected', true);
		const remote = buildTestSession({ id: 'remote', title: 'Remote', environment: 'remote' }).session;
		const { snapshot, filters, setSessions, setEnvironments } = createMenu([remote], [{ id: 'remote', label: 'Build Server', isConnected: connected }]);
		filters.setExcluded({ kind: 'environment', id: 'local' }, true);
		filters.setExcluded({ kind: 'environment', id: 'cloud' }, true);
		filters.setExcluded({ kind: 'application', environment: 'remote', id: 'vscode' }, true);
		connected.set(false, undefined);
		setEnvironments([{ id: 'remote', label: 'Renamed Server', isConnected: connected }]);
		const state = () => ({
			title: snapshot(Menus.SessionsViewFilter).find(item => item.submenu === Menus.SessionsViewEnvironment.id)?.title,
			environments: snapshot(Menus.SessionsViewEnvironment),
			sources: snapshot(Menus.SessionsViewSource),
		});
		const cached = state();
		setSessions([]);
		const absent = state();
		setSessions([remote]);
		const restored = state();
		filters.setExcluded({ kind: 'environment', id: 'remote' }, true);
		const excluded = state();
		filters.setExcluded({ kind: 'environment', id: 'remote' }, false);
		const includedAgain = state();
		const expectedCached = {
			title: 'Environment',
			environments: [
				{ title: 'This Computer', group: '2_environments', checked: false },
				{ title: 'Cloud', group: '2_environments', checked: false },
			],
			sources: [{ title: 'VS Code (Renamed Server)', group: '3_applications_000002', checked: false }],
		};
		const expectedNone = {
			title: 'Environment',
			environments: expectedCached.environments,
			sources: [{ title: 'Select an Environment First', group: '3_applications', enabled: false }],
		};
		assert.deepStrictEqual({ cached, absent, restored, excluded, includedAgain }, {
			cached: expectedCached, absent: expectedNone, restored: expectedCached, excluded: expectedNone, includedAgain: expectedCached,
		});
	});

	test('uses Show Archived when the archive wording is configured', () => {
		const { snapshot } = createMenu([], [], ChatSessionArchiveActionWording.Archive);
		assert.deepStrictEqual(snapshot(Menus.SessionsViewShow).filter(item => item.group === '2_visibility'), [
			{ title: 'Show Archived', group: '2_visibility', checked: false },
		]);
	});
});
