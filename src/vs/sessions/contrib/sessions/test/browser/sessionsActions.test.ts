/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Direction } from '../../../../../base/browser/ui/grid/grid.js';
import { addDisposableListener, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { EVENT_KEY_CODE_MAP, KeyChord, KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { decodeKeybinding, KeyCodeChord } from '../../../../../base/common/keybindings.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { OperatingSystem, OS } from '../../../../../base/common/platform.js';
import { extUri, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import '../../../../../editor/browser/coreCommands.js';
import '../../../../../editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.js';
import '../../../../../editor/contrib/wordOperations/browser/wordOperations.js';
import '../../../../../workbench/browser/actions/listCommands.js';
import { isICommandActionToggleInfo } from '../../../../../platform/action/common/action.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuItemAction, MenuRegistry, registerAction2, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { IChatWidget, IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../../workbench/services/panecomposite/browser/panecomposite.js';
import { CloseEditorTabAction } from '../../../../../workbench/browser/parts/editor/editorActions.js';
import { NAVIGATE_VIEW_COMMANDS } from '../../../../../workbench/browser/actions/navigationActions.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { IWorkbenchAssignmentService } from '../../../../../workbench/services/assignment/common/assignmentService.js';
import { Menus, SessionHeaderMenus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SESSION_CONVERSATION_SIDE_CHATS_GROUP } from '../../../../../workbench/contrib/sessions/browser/sessionConversationGroups.js';
import { SessionView } from '../../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { createSessionsPartTestHarness, createTestActiveSession, renderTestPanes } from '../../../../test/browser/sessionViewTestUtils.js';
import { ISessionsPartService, ISessionView } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { SessionsServiceNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsServiceNavigationService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { ISessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { type ICloseChatOptions, type IOpenNewSessionOptions, type IOpenNewSessionResult, type IOpenSessionOptions, type IOpenSessionsOptions, ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ICreateNewSessionOptions, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISideChatPlacementService } from '../../../../../workbench/contrib/sessions/browser/sideChatPlacement.js';
import { VisibleSessions } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';

import { Action } from '../../../../../base/common/actions.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { getSessionsPickerChatWindow, MOVE_CHAT_TO_SESSION_ACTION_ID, MOVE_SESSION_INTO_SESSION_ACTION_ID, NewSessionActionViewItem, NewSessionSplitButtonActionViewItem, openPickedNewSession, openPickedSessionInChatWindow, type NewSessionButtonStyle, PROMOTE_CHAT_TO_SESSION_ACTION_ID, SessionConversationActionsContribution, SessionListActionsExperimentContribution } from '../../browser/sessionsActions.js';
import '../../../chat/browser/chat.contribution.js';
import { NEW_SESSION_ACTION_ID, NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { ArchiveChatAction, ArchiveSessionAction } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { createTestSession, TestCommandService } from './sessionsListTestUtils.js';
import { INewSessionComposerService, NewSessionComposerService } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { ISessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { ISessionSection, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, SessionItemIsCloudContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { WorkspaceSelectionOrigin, ISelectWorkspaceOptions, WorkspaceSelectionResult } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ARCHIVE_CHAT_COMMAND_ID, ARCHIVE_SESSION_COMMAND_ID, ARRANGE_SESSIONS_COMMAND_ID, CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, CLOSE_SESSION_COMMAND_ID, DETACH_CHAT_COMMAND_ID, EVEN_SESSION_SIZES_COMMAND_ID, FOCUS_ACTIVE_SESSION_COMMAND_ID, FOCUS_NEXT_CHAT_GROUP_COMMAND_ID, FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID, MARK_SESSION_READ_COMMAND_ID, MARK_SESSION_UNREAD_COMMAND_ID, MOVE_CHAT_TO_NEXT_GROUP_COMMAND_ID, MOVE_CHAT_TO_PREVIOUS_GROUP_COMMAND_ID, RENAME_CHAT_COMMAND_ID, RENAME_SESSION_COMMAND_ID, SESSION_GRID_DOCK_COMMANDS, SESSION_GRID_FOCUS_COMMANDS, SESSION_GRID_MOVE_COMMANDS, SPLIT_CHAT_GROUP_DOWN_COMMAND_ID, SPLIT_CHAT_GROUP_RIGHT_COMMAND_ID, TOGGLE_MAXIMIZE_SESSION_COMMAND_ID, TOGGLE_PIN_CHAT_COMMAND_ID, TOGGLE_PIN_SESSION_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionInChatEditorContext, IsPhoneLayoutContext, MultipleSessionsVisibleContext, SessionHasSplitChatsContext, SessionActiveChatHasSideChatsContext, SessionActiveChatIsClosableContext, SessionActiveChatResourceContext, SessionIdContext, SessionIsArchivedContext, SessionIsCreatedContext, SessionsFocusContext, SessionsListPromoteNewChatActionContext, SessionsListRearrangeContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { IAgentHostSessionsProvider } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService, SessionHostKind } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { IChatWindow, IChatWindowService } from '../../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ISessionEditorWorkingSetService, SessionEditorWorkingSetService } from '../../../layout/common/sessionEditorWorkingSet.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { ChatHostOpenerService, IChatHostOpenerService } from '../../../../../workbench/services/sessions/browser/chatHostOpener.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { resolveOnboardingTarget } from '../../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { ICustomViewService, ICustomViewDescriptor } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { WindowCanvasInput, IWindowCanvasService } from '../../../../../workbench/contrib/sessions/browser/windowCanvas.js';
import { ITestSessionsService, ITestSessionWithChat, ITestShownChat, stubMissingSessionHostsFromSessionsService, stubPaneHost, testGridPane, testGridPanes, withCreatedStatus } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionGridPane, SessionGridPaneKind } from '../../../../../workbench/services/sessions/browser/sessionGridPane.js';
import '../../browser/views/sessionsViewActions.js';

suite('Sessions - Actions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('keybindings of grid commands do not match in a chat window, so its chat editors and editor groups keep their keys', () => {
		const commands = [
			'sessions.chatCompositeBar.addChat', 'sessions.chatCompositeBar.navigateNextChat', 'sessions.chatCompositeBar.navigatePreviousChat',
			CLOSE_CHAT_COMMAND_ID, 'sessions.chatCompositeBar.closeAllChats', 'sessions.chatCompositeBar.deleteChat', 'sessions.showChatsPicker',
			'sessions.quickSwitchNextChat', 'sessions.quickSwitchPreviousChat', 'sessions.sessionHeader.rename', CLOSE_SESSION_COMMAND_ID,
			FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID, FOCUS_NEXT_CHAT_GROUP_COMMAND_ID, 'sessions.focusSessionInGrid1', SESSION_GRID_FOCUS_COMMANDS.left,
			EVEN_SESSION_SIZES_COMMAND_ID,
		];
		// Whether any value of the keys of `when` other than the auxiliary window key matches it.
		const matchesSome = (when: ContextKeyExpression, auxiliaryWindow: boolean): boolean => {
			const keys = when.keys().filter(key => key !== IsAuxiliaryWindowContext.key);
			for (let assignment = 0; assignment < 2 ** keys.length; assignment++) {
				const values = new Map<string, unknown>(keys.map((key, index) => [key, (assignment & (1 << index)) !== 0]));
				values.set(IsAuxiliaryWindowContext.key, auxiliaryWindow);
				if (when.evaluate({ getValue: <T>(key: string) => values.get(key) as T })) {
					return true;
				}
			}
			return false;
		};
		const bindings = KeybindingsRegistry.getDefaultKeybindings();
		const result = commands.map(command => {
			const whens = bindings.filter(binding => binding.command === command).map(binding => binding.when);
			return {
				command,
				bound: whens.length > 0,
				inMainWindow: whens.some(when => !when || matchesSome(when, false)),
				inChatWindow: whens.some(when => !when || matchesSome(when, true)),
			};
		});
		assert.deepStrictEqual(result, commands.map(command => ({ command, bound: true, inMainWindow: true, inChatWindow: false })));
	});

	test('does not contribute New Nested Session to the session or chat header overflow', () => {
		const action = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'sessions.chatCompositeBar.addChat');

		assert.strictEqual(action, undefined);
	});

	test('contributes New Nested Session to the session list toolbar and context menu', () => {
		const action = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'sessions.chatCompositeBar.addChat');
		const toolbarAction = action(Menus.SessionItemToolbar);
		const contextMenuAction = action(Menus.SessionItemContextMenu);

		assert.deepStrictEqual({
			toolbar: {
				title: toolbarAction && (typeof toolbarAction.command.title === 'string' ? toolbarAction.command.title : toolbarAction.command.title.value),
				group: toolbarAction?.group,
				order: toolbarAction?.order,
				when: toolbarAction?.when?.serialize(),
			},
			contextMenu: {
				title: contextMenuAction && (typeof contextMenuAction.command.title === 'string' ? contextMenuAction.command.title : contextMenuAction.command.title.value),
				group: contextMenuAction?.group,
				order: contextMenuAction?.order,
				when: contextMenuAction?.when?.serialize(),
			},
		}, {
			toolbar: {
				title: 'New Nested Session',
				group: 'navigation',
				order: 1,
				when: 'sessionSupportsMultipleChats && sessionsListPromoteNewChatAction && !sessionIsArchived && !sessionItem.inExternalSection && !sessionItem.isCloud',
			},
			contextMenu: {
				title: 'New Nested Session',
				group: 'navigation',
				order: 2,
				when: 'sessionSupportsMultipleChats && !sessionIsArchived && !sessionItem.inExternalSection',
			},
		});
	});

	test('hides only the inline New Nested Session action for cloud sessions', () => {
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		contextKeyService.createKey('sessionSupportsMultipleChats', true);
		const isCloud = SessionItemIsCloudContext.bindTo(contextKeyService);
		const promoteNewChatAction = SessionsListPromoteNewChatActionContext.bindTo(contextKeyService);
		const hasAction = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.some(item => item.command.id === 'sessions.chatCompositeBar.addChat' && contextKeyService.contextMatchesRules(item.when));
		const snapshots = [];
		for (const promoted of [false, true]) {
			promoteNewChatAction.set(promoted);
			for (const cloud of [false, true]) {
				isCloud.set(cloud);
				snapshots.push({
					promoted,
					cloud,
					toolbar: hasAction(Menus.SessionItemToolbar),
					contextMenu: hasAction(Menus.SessionItemContextMenu),
				});
			}
		}
		assert.deepStrictEqual(snapshots, [
			{ promoted: false, cloud: false, toolbar: false, contextMenu: true },
			{ promoted: false, cloud: true, toolbar: false, contextMenu: true },
			{ promoted: true, cloud: false, toolbar: true, contextMenu: true },
			{ promoted: true, cloud: true, toolbar: false, contextMenu: true },
		]);
	});

	test('swaps the primary session row action when New Chat is promoted', () => {
		const actionRegistration = disposables.add(new DisposableStore());
		actionRegistration.add(registerAction2(ArchiveSessionAction));
		const actionIds = new Set([
			'sessions.chatCompositeBar.addChat',
			'sessionsViewPane.pinSession',
			'sessionsViewPane.unpinSession',
			ARCHIVE_SESSION_COMMAND_ID,
		]);
		const snapshot = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.filter(item => actionIds.has(item.command.id))
			.sort((a, b) => a.command.id.localeCompare(b.command.id))
			.map(item => ({ id: item.command.id, group: item.group, order: item.order, when: item.when?.serialize() }));

		assert.deepStrictEqual({
			toolbar: snapshot(Menus.SessionItemToolbar),
			contextMenu: snapshot(Menus.SessionItemContextMenu),
		}, {
			toolbar: [
				{ id: 'sessions.chatCompositeBar.addChat', group: 'navigation', order: 1, when: 'sessionSupportsMultipleChats && sessionsListPromoteNewChatAction && !sessionIsArchived && !sessionItem.inExternalSection && !sessionItem.isCloud' },
				{ id: ARCHIVE_SESSION_COMMAND_ID, group: 'navigation', order: 2, when: 'chatIsEnabled && !sessionIsArchived' },
				{ id: 'sessionsViewPane.pinSession', group: 'navigation', order: 1, when: '!sessionIsArchived && !sessionItem.isPinned && !sessionsListPromoteNewChatAction' },
				{ id: 'sessionsViewPane.unpinSession', group: 'navigation', order: 1, when: 'sessionItem.isPinned && !sessionIsArchived && !sessionsListPromoteNewChatAction' },
			],
			contextMenu: [
				{ id: 'sessions.chatCompositeBar.addChat', group: 'navigation', order: 2, when: 'sessionSupportsMultipleChats && !sessionIsArchived && !sessionItem.inExternalSection' },
				{ id: ARCHIVE_SESSION_COMMAND_ID, group: '1_state', order: 3, when: 'chatIsEnabled && !sessionIsArchived' },
				{ id: 'sessionsViewPane.pinSession', group: '2_organize', order: 1, when: '!sessionIsArchived && !sessionItem.isPinned' },
				{ id: 'sessionsViewPane.unpinSession', group: '2_organize', order: 1, when: 'sessionItem.isPinned && !sessionIsArchived' },
			],
		});
	});

	test('uses the promoted session row action by default and preserves experiment assignments', async () => {
		const assignmentsChanged = disposables.add(new Emitter<void>());
		const treatments: string[] = [];
		const warnings: string[] = [];
		const state: { treatment?: boolean; fail: boolean } = { fail: false };
		const assignmentService = new class extends mock<IWorkbenchAssignmentService>() {
			override readonly onDidRefetchAssignments = assignmentsChanged.event;
			override async getTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
				treatments.push(name);
				if (state.fail) {
					throw new Error('Treatment failed');
				}
				return state.treatment as T | undefined;
			}
		};
		const logService = new class extends mock<ILogService>() {
			override warn(message: string): void {
				warnings.push(message);
			}
		};
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		disposables.add(new SessionListActionsExperimentContribution(contextKeyService, assignmentService, logService));
		const initialValue = SessionsListPromoteNewChatActionContext.getValue(contextKeyService);
		await timeout(0);
		const defaultValue = SessionsListPromoteNewChatActionContext.getValue(contextKeyService);

		state.treatment = false;
		assignmentsChanged.fire();
		await timeout(0);
		const explicitFalseValue = SessionsListPromoteNewChatActionContext.getValue(contextKeyService);

		state.treatment = true;
		assignmentsChanged.fire();
		await timeout(0);
		const explicitTrueValue = SessionsListPromoteNewChatActionContext.getValue(contextKeyService);

		state.fail = true;
		assignmentsChanged.fire();
		await timeout(0);

		assert.deepStrictEqual({
			treatments,
			initialValue,
			defaultValue,
			explicitFalseValue,
			explicitTrueValue,
			errorValue: SessionsListPromoteNewChatActionContext.getValue(contextKeyService),
			warnings,
		}, {
			treatments: [
				'sessions.promoteNewChatAction',
				'sessions.promoteNewChatAction',
				'sessions.promoteNewChatAction',
				'sessions.promoteNewChatAction',
			],
			initialValue: true,
			defaultValue: true,
			explicitFalseValue: false,
			explicitTrueValue: true,
			errorValue: true,
			warnings: ['[SessionListActionsExperimentContribution] Failed to resolve the promoted New Chat action treatment; using the default session row action.'],
		});
	});

	test('cancels stale primary session row action treatments', async () => {
		const assignmentsChanged = disposables.add(new Emitter<void>());
		const requests: DeferredPromise<boolean | undefined>[] = [];
		const warnings: string[] = [];
		const assignmentService = new class extends mock<IWorkbenchAssignmentService>() {
			override readonly onDidRefetchAssignments = assignmentsChanged.event;
			override getTreatment<T extends string | number | boolean>(): Promise<T | undefined> {
				const request = new DeferredPromise<boolean | undefined>();
				requests.push(request);
				return request.p as Promise<T | undefined>;
			}
		};
		const logService = new class extends mock<ILogService>() {
			override warn(message: string): void {
				warnings.push(message);
			}
		};
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		disposables.add(new SessionListActionsExperimentContribution(contextKeyService, assignmentService, logService));

		assignmentsChanged.fire();
		requests[1].complete(true);
		await timeout(0);
		requests[0].complete(false);
		await timeout(0);

		assert.deepStrictEqual({
			value: SessionsListPromoteNewChatActionContext.getValue(contextKeyService),
			warnings,
		}, {
			value: true,
			warnings: [],
		});
	});

	test('orders nested chat context menu actions by open, state, organize, and manage groups', () => {
		disposables.add(registerAction2(ArchiveChatAction));
		const actionIds = new Set([
			'sessions.list.openParentSession',
			MARK_SESSION_READ_COMMAND_ID,
			ARCHIVE_CHAT_COMMAND_ID,
			'sessionsViewPane.moveChatUp',
			'sessionsViewPane.moveChatDown',
			MOVE_CHAT_TO_SESSION_ACTION_ID,
			PROMOTE_CHAT_TO_SESSION_ACTION_ID,
			RENAME_CHAT_COMMAND_ID,
			'sessions.list.deleteChat',
		]);
		const groupRank = (group: string | undefined) => group === 'navigation' ? '' : group ?? '';
		const actions = MenuRegistry.getMenuItems(Menus.SessionChatItemContext)
			.filter(isIMenuItem)
			.filter(item => actionIds.has(item.command.id))
			.sort((a, b) => groupRank(a.group).localeCompare(groupRank(b.group)) || (a.order ?? 0) - (b.order ?? 0))
			.map(item => ({ id: item.command.id, group: item.group, order: item.order }));

		assert.deepStrictEqual(actions, [
			{ id: 'sessions.list.openParentSession', group: 'navigation', order: 1 },
			{ id: MARK_SESSION_READ_COMMAND_ID, group: '1_state', order: 1 },
			{ id: ARCHIVE_CHAT_COMMAND_ID, group: '1_state', order: 2 },
			{ id: 'sessionsViewPane.moveChatUp', group: '2_organize', order: 1 },
			{ id: 'sessionsViewPane.moveChatDown', group: '2_organize', order: 2 },
			{ id: MOVE_CHAT_TO_SESSION_ACTION_ID, group: '2_organize', order: 3 },
			{ id: PROMOTE_CHAT_TO_SESSION_ACTION_ID, group: '2_organize', order: 4 },
			{ id: RENAME_CHAT_COMMAND_ID, group: '4_manage', order: 1 },
			{ id: 'sessions.list.deleteChat', group: '4_manage', order: 2 },
		]);
	});

	test('orders session list context menu actions by open, triage, organize, and manage groups', () => {
		const actionIds = new Set([
			'sessions.chatCompositeBar.addChat',
			'sessionsViewPane.importSession',
			MARK_SESSION_READ_COMMAND_ID,
			MARK_SESSION_UNREAD_COMMAND_ID,
			'sessionsViewPane.markAllNestedRead',
			'sessionsViewPane.pinSession',
			'sessionsViewPane.unpinSession',
			MOVE_SESSION_INTO_SESSION_ACTION_ID,
			RENAME_SESSION_COMMAND_ID,
			'sessionsViewPane.deleteSession',
		]);
		const groupRank = (group: string | undefined) => group === 'navigation' ? '' : group ?? '';
		const actions = MenuRegistry.getMenuItems(Menus.SessionItemContextMenu)
			.filter(isIMenuItem)
			.filter(item => actionIds.has(item.command.id))
			.sort((a, b) => groupRank(a.group).localeCompare(groupRank(b.group)) || (a.order ?? 0) - (b.order ?? 0) || a.command.id.localeCompare(b.command.id))
			.map(item => ({
				id: item.command.id,
				group: item.group,
				order: item.order,
			}));

		assert.deepStrictEqual(actions, [
			{ id: 'sessions.chatCompositeBar.addChat', group: 'navigation', order: 2 },
			{ id: 'sessionsViewPane.importSession', group: 'navigation', order: 3 },
			{ id: MARK_SESSION_READ_COMMAND_ID, group: '1_state', order: 1 },
			{ id: MARK_SESSION_UNREAD_COMMAND_ID, group: '1_state', order: 1 },
			{ id: 'sessionsViewPane.markAllNestedRead', group: '1_state', order: 2 },
			{ id: 'sessionsViewPane.pinSession', group: '2_organize', order: 1 },
			{ id: 'sessionsViewPane.unpinSession', group: '2_organize', order: 1 },
			{ id: MOVE_SESSION_INTO_SESSION_ACTION_ID, group: '2_organize', order: 3 },
			{ id: RENAME_SESSION_COMMAND_ID, group: '4_manage', order: 2 },
			{ id: 'sessionsViewPane.deleteSession', group: '4_manage', order: 3 },
		]);
	});

	test('marking a side chat as done archives and closes only that chat', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('side-chat-done');
		const main = session.mainChat.get();
		const side: IChat = {
			...main,
			resource: session.resource.with({ fragment: 'side' }),
			origin: { kind: ChatOriginKind.SideChat, parentChat: main.resource, turnId: 'turn-1' },
			isArchived: constObservable(false),
			capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }),
		};
		const peer: IChat = { ...side, resource: session.resource.with({ fragment: 'peer' }), origin: { kind: ChatOriginKind.User } };
		const activeSession = upcastPartial<ITestSessionWithChat>({
			...session,
			chats: constObservable([main, peer, side]),
			openChats: constObservable([main, peer, side]),
			activeChat: constObservable(side),
		});
		const operations: string[] = [];
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async archiveChat(target: ISession, chat: IChat): Promise<void> {
				assert.strictEqual(target, activeSession);
				operations.push(`archive:${chat.resource.toString()}`);
			}
		});
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(activeSession);
			override async closeChat(target: ISession, chat: IChat): Promise<void> {
				assert.strictEqual(target, activeSession);
				operations.push(`close:${chat.resource.toString()}`);
			}
		});
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getActiveSessionView() { return upcastPartial<SessionView>({ getSession: () => activeSession, pane: constObservable(testGridPane(activeSession)) }); }
		});
		instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));

		await instantiationService.invokeFunction(accessor => new ArchiveChatAction().run(accessor, { session: activeSession, chat: side }));

		assert.deepStrictEqual({
			operations,
			sessionArchived: session.isArchived.get(),
		}, {
			operations: [`archive:${side.resource.toString()}`, `close:${side.resource.toString()}`],
			sessionArchived: false,
		});
	});

	test('session row read actions target each selected main chat', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const sessions = [createTestSession('First').session, createTestSession('Second').session];
		const markedRead: string[] = [];
		const markedUnread: string[] = [];
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async markRead(session: ISession): Promise<void> {
				markedRead.push(session.mainChat.get().resource.toString());
			}
			override async markUnread(session: ISession): Promise<void> {
				markedUnread.push(session.mainChat.get().resource.toString());
			}
			override async markAllRead(): Promise<void> {
				throw new Error('Session row action must not use the aggregate read operation');
			}
		});

		await CommandsRegistry.getCommand(MARK_SESSION_READ_COMMAND_ID)?.handler(instantiationService, sessions);
		await CommandsRegistry.getCommand(MARK_SESSION_UNREAD_COMMAND_ID)?.handler(instantiationService, sessions);

		assert.deepStrictEqual({
			markedRead,
			markedUnread,
		}, {
			markedRead: sessions.map(session => session.mainChat.get().resource.toString()),
			markedUnread: sessions.map(session => session.mainChat.get().resource.toString()),
		});
	});

	test('the menus of two panes of one session object name their own pane by its host; session-level commands still get the session first', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		// One session object for both panes, as once hosts share it: only the host tells the panes apart.
		const { session: model } = createTestSession('two-panes');
		const session = upcastPartial<ITestSessionWithChat>({ ...model, activeChat: model.mainChat });
		const calls: string[] = [];
		const viewOf = (name: string) => upcastPartial<SessionView>({ toggleActiveChatPin: () => { calls.push(`pin chat in ${name}`); } });
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async markRead(read: ISession): Promise<void> {
				calls.push(`mark read ${read === session ? 'the session' : 'another object'}`);
			}
		});
		const slotArgs = stubPaneHost(instantiationService, { grid: true, session, view: viewOf('slot') });
		const detachedArgs = stubPaneHost(instantiationService, { grid: true, session, view: viewOf('detached pane') });

		await CommandsRegistry.getCommand(TOGGLE_PIN_CHAT_COMMAND_ID)!.handler(instantiationService, ...detachedArgs);
		await CommandsRegistry.getCommand(TOGGLE_PIN_CHAT_COMMAND_ID)!.handler(instantiationService, ...slotArgs);
		await CommandsRegistry.getCommand(MARK_SESSION_READ_COMMAND_ID)!.handler(instantiationService, ...detachedArgs);

		assert.deepStrictEqual(calls, ['pin chat in detached pane', 'pin chat in slot', 'mark read the session']);
	});

	test('keeps session header read actions in parity with the overflow menu', () => {
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const isCreated = contextKeyService.createKey<boolean>('sessionIsCreated', true);
		const isRead = contextKeyService.createKey<boolean>('sessionIsRead', true);
		const isArchived = contextKeyService.createKey<boolean>('sessionIsArchived', false);
		const readActionIds = new Set([MARK_SESSION_READ_COMMAND_ID, MARK_SESSION_UNREAD_COMMAND_ID]);
		const getActions = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.filter(item => readActionIds.has(item.command.id) && contextKeyService.contextMatchesRules(item.when))
			.map(item => ({ id: item.command.id, group: item.group, order: item.order }));
		const snapshots = [];
		for (const archived of [false, true]) {
			for (const read of [false, true]) {
				isArchived.set(archived);
				isRead.set(read);
				snapshots.push({
					read,
					archived,
					contextMenu: getActions(Menus.SessionHeaderContext),
					overflow: getActions(Menus.SessionBarToolbar),
				});
			}
		}

		isCreated.set(false);
		for (const read of [false, true]) {
			isArchived.set(false);
			isRead.set(read);
			snapshots.push({
				read,
				archived: false,
				contextMenu: getActions(Menus.SessionHeaderContext),
				overflow: getActions(Menus.SessionBarToolbar),
			});
		}

		assert.deepStrictEqual(snapshots, [
			{
				read: false, archived: false,
				contextMenu: [{ id: MARK_SESSION_READ_COMMAND_ID, group: 'secondary/1_state', order: 10 }],
				overflow: [{ id: MARK_SESSION_READ_COMMAND_ID, group: 'secondary/1_state', order: 10 }],
			},
			{
				read: true, archived: false,
				contextMenu: [{ id: MARK_SESSION_UNREAD_COMMAND_ID, group: 'secondary/1_state', order: 10 }],
				overflow: [{ id: MARK_SESSION_UNREAD_COMMAND_ID, group: 'secondary/1_state', order: 10 }],
			},
			{ read: false, archived: true, contextMenu: [], overflow: [] },
			{ read: true, archived: true, contextMenu: [], overflow: [] },
			{ read: false, archived: false, contextMenu: [], overflow: [] },
			{ read: true, archived: false, contextMenu: [], overflow: [] },
		]);
	});

	test('keeps all session header and overflow menu contributions identical', () => {
		const registration = disposables.add(new DisposableStore());
		registration.add(registerAction2(ArchiveSessionAction));
		registration.add(registerAction2(ArchiveChatAction));
		const getItems = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(item => item.group?.startsWith('secondary/'))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => ({
				action: isIMenuItem(item) ? item.command : { submenu: item.submenu, title: item.title },
				group: item.group,
				order: item.order,
				when: item.when?.serialize(),
			}));

		assert.deepStrictEqual(getItems(Menus.SessionHeaderContext), getItems(Menus.SessionBarToolbar));
	});

	test('uses the designed action order and dividers in both session menus', () => {
		disposables.add(registerAction2(ArchiveSessionAction));
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		for (const key of ['sessionIsCreated', 'sessionSupportsRename', 'sessionIsRead', 'multipleSessionsVisible', IsSessionsWindowContext.key, ChatContextKeys.enabled.key]) {
			contextKeyService.createKey(key, true);
		}
		const getGroups = (menuId: MenuId) => {
			const groups = new Map<string, string[]>();
			const items = MenuRegistry.getMenuItems(menuId)
				.filter(item => item.group?.startsWith('secondary/') && contextKeyService.contextMatchesRules(item.when))
				.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0));
			for (const item of items) {
				const group = item.group ?? '';
				const actions = groups.get(group) ?? [];
				actions.push(isIMenuItem(item) ? item.command.id : item.submenu.id);
				groups.set(group, actions);
			}
			return [...groups.values()];
		};
		const expected = [
			[CLOSE_SESSION_COMMAND_ID, 'sessions.chatCompositeBar.toggleMaximize', Menus.SessionGridLayout.id],
			[MARK_SESSION_UNREAD_COMMAND_ID, ARCHIVE_SESSION_COMMAND_ID],
			[TOGGLE_PIN_SESSION_COMMAND_ID],
			[MenuId.ChatViewMode.id, 'sessions.sessionHeader.rename'],
			['sessions.openInChatWindow'],
		];

		assert.deepStrictEqual({
			contextMenu: getGroups(Menus.SessionHeaderContext),
			overflow: getGroups(Menus.SessionBarToolbar),
		}, { contextMenu: expected, overflow: expected });
	});

	test('parent session action marks unread nested sessions as read', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const firstTestSession = createTestSession('First');
		const secondTestSession = createTestSession('Second');
		const unsupportedTestSession = createTestSession('Unsupported');
		for (const testSession of [firstTestSession, secondTestSession]) {
			testSession.capabilities.set({ ...testSession.capabilities.get(), supportsIndependentChatReadState: true }, undefined);
		}
		const first = firstTestSession.session;
		const second = secondTestSession.session;
		const unsupported = unsupportedTestSession.session;
		const createChat = (session: ISession, id: string, isRead: boolean, interactivity = ChatInteractivity.Full): IChat => upcastPartial<IChat>({
			resource: session.resource.with({ fragment: id }),
			isArchived: constObservable(false),
			isRead: constObservable(isRead),
			interactivity: constObservable(interactivity),
		});
		const firstUnread = createChat(first, 'first-unread', false);
		const firstRead = createChat(first, 'first-read', true);
		const secondUnread = createChat(second, 'second-unread', false);
		const hiddenUnread = createChat(second, 'hidden-unread', false, ChatInteractivity.Hidden);
		const unsupportedUnread = createChat(unsupported, 'unsupported-unread', false);
		const sessions: ISession[] = [{
			...first,
			chats: constObservable([first.mainChat.get(), firstUnread, firstRead]),
		}, {
			...second,
			chats: constObservable([second.mainChat.get(), secondUnread, hiddenUnread]),
		}, {
			...unsupported,
			chats: constObservable([unsupported.mainChat.get(), unsupportedUnread]),
		}];
		const markedRead: { session: string; chats: string[] }[] = [];
		const pendingRead = new DeferredPromise<void>();
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override markChatsRead(session: ISession, chats: readonly IChat[]): Promise<void> {
				markedRead.push({
					session: session.sessionId,
					chats: chats.map(chat => chat.resource.toString()),
				});
				return pendingRead.p;
			}
		});
		instantiationService.stub(ISideChatPlacementService, { _serviceBrand: undefined, inSidePane: constObservable(false) });

		const result = CommandsRegistry.getCommand('sessionsViewPane.markAllNestedRead')?.handler(instantiationService, sessions);

		assert.deepStrictEqual({
			markedRead,
			result,
		}, {
			markedRead: [
				{ session: first.sessionId, chats: [firstUnread.resource.toString()] },
				{ session: second.sessionId, chats: [secondUnread.resource.toString()] },
			],
			result: undefined,
		});
		pendingRead.complete();
	});

	test('the main session context menu opens its main chat to the side', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('Session');
		const activeSession = upcastPartial<ITestSessionWithChat>({
			...session,
			activeChat: session.mainChat,
			isCreated: constObservable(true),
			sticky: constObservable(false),
		});
		const opens: IOpenSessionOptions[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([activeSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
			override async openSessionToSide(_session: ISession, options?: IOpenSessionOptions): Promise<void> {
				if (options) {
					opens.push(options);
				}
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override focusNewSessionSlot(): void { }
		});

		const command = CommandsRegistry.getCommand('sessionsViewPane.openToTheSide');
		assert.ok(command);
		await command.handler(instantiationService, session);

		assert.deepStrictEqual(opens, [{ source: 'sessionsList', forceMainChat: true }]);
	});

	test('the multi-session context menu batches side-opens and selects the last main chat', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const sessions = [createTestSession('First').session, createTestSession('Last').session];
		const reference = upcastPartial<ITestSessionWithChat>({
			...sessions[1],
			activeChat: sessions[1].mainChat,
			isCreated: constObservable(true),
			sticky: constObservable(false),
		});
		const opens: { sessions: readonly ISession[]; reference: string | undefined; direction: string; options: IOpenSessionsOptions | undefined }[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([reference]);
			override readonly slotPanes = testGridPanes(this.gridShown);
			override async openSessionsAt(...[sessions, reference, direction, options]: Parameters<ISessionsService['openSessionsAt']>): Promise<void> {
				opens.push({ sessions, reference, direction, options });
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);

		const command = CommandsRegistry.getCommand('sessionsViewPane.openToTheSide');
		assert.ok(command);
		await command.handler(instantiationService, sessions);

		assert.deepStrictEqual(opens, [{
			sessions, reference: reference.sessionId, direction: 'right',
			options: { source: 'sessionsList', activate: 'last', forceMainChat: true },
		}]);
	});

	test('disables single-session context menu actions for multiselection', () => {
		const actionIds = new Set([
			'sessions.chatCompositeBar.addChat',
			RENAME_SESSION_COMMAND_ID,
		]);
		const actions = MenuRegistry.getMenuItems(Menus.SessionItemContextMenu)
			.filter(isIMenuItem)
			.filter(item => actionIds.has(item.command.id))
			.map(item => ({
				id: item.command.id,
				precondition: item.command.precondition?.serialize(),
			}))
			.sort((a, b) => a.id.localeCompare(b.id));

		assert.deepStrictEqual(actions, [{
			id: 'sessions.chatCompositeBar.addChat',
			precondition: '!sessionItem.isMultiSelection',
		}, {
			id: RENAME_SESSION_COMMAND_ID,
			precondition: '!sessionItem.isMultiSelection',
		}]);
	});

	test('groups the session pane actions before the session management actions', () => {
		const actions = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.filter(item => item.command.id === 'sessions.chatCompositeBar.togglePin' || item.command.id === 'sessions.sessionHeader.rename' || item.command.id === 'sessions.chatCompositeBar.close')
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => ({ id: item.command.id, group: item.group }));

		assert.deepStrictEqual(actions, [
			{ id: 'sessions.chatCompositeBar.togglePin', group: 'navigation' },
			{ id: 'sessions.chatCompositeBar.close', group: 'navigation' },
			{ id: 'sessions.chatCompositeBar.close', group: 'secondary/0_pane' },
			{ id: 'sessions.chatCompositeBar.togglePin', group: 'secondary/2_organize' },
			{ id: 'sessions.sessionHeader.rename', group: 'secondary/4_manage' },
		]);
	});

	test('contributes the Side Chats submenu to the pane group of the session overflow', () => {
		const chats = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isISubmenuItem)
			.find(item => item.submenu === Menus.SessionConversations);
		const addChat = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'sessions.chatCompositeBar.addChat');

		assert.deepStrictEqual({
			chatsTitle: chats && (typeof chats.title === 'string' ? chats.title : chats.title.value),
			chatsGroup: chats?.group,
			chatsOrder: chats?.order,
			chatsWhen: chats?.when?.serialize(),
			hasNewNestedSession: !!addChat,
		}, {
			chatsTitle: 'Side Chats',
			chatsGroup: 'secondary/0_pane',
			chatsOrder: 40,
			chatsWhen: 'sessionActiveChatHasSideChats && sessionIsCreated && !sessionIsArchived',
			hasNewNestedSession: false,
		});
	});

	test('shares View Mode between session header menus with AI hiding', () => {
		assert.deepStrictEqual(SessionHeaderMenus.map(menu => {
			const item = MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === MenuId.ChatViewMode);
			return {
				title: item && (typeof item.title === 'string' ? item.title : item.title.value),
				group: item?.group,
				order: item?.order,
				when: item?.when?.serialize(),
			};
		}), SessionHeaderMenus.map(() => ({
			title: 'View Mode',
			group: 'secondary/4_manage',
			order: 10,
			when: ChatContextKeys.enabled.serialize(),
		})));
	});

	test('contributes chat tab presentation to the session header overflow', async () => {
		const submenu = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isISubmenuItem)
			.find(item => item.submenu === Menus.SessionChatTabs);
		const items = MenuRegistry.getMenuItems(Menus.SessionChatTabs)
			.filter(isIMenuItem)
			.map(item => {
				const toggled = isICommandActionToggleInfo(item.command.toggled) ? item.command.toggled.condition : item.command.toggled;
				return {
					id: item.command.id,
					title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
					toggled: toggled?.serialize(),
				};
			});
		const updates: Array<{ key: string; value: unknown }> = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown): Promise<void> {
				updates.push({ key, value });
				return Promise.resolve();
			}
		}());
		await CommandsRegistry.getCommand('sessions.action.showSingleChat')?.handler(instantiationService);
		await CommandsRegistry.getCommand('sessions.action.showMultipleChatTabs')?.handler(instantiationService);

		assert.deepStrictEqual({
			submenu: {
				title: submenu && (typeof submenu.title === 'string' ? submenu.title : submenu.title.value),
				group: submenu?.group,
				order: submenu?.order,
				when: submenu?.when?.serialize(),
			},
			items,
			updates,
		}, {
			submenu: {
				title: 'Show Chat Tabs',
				group: 'secondary/0_pane',
				order: 50,
				when: 'sessionIsCreated && sessionSupportsMultipleChats',
			},
			items: [{
				id: 'sessions.action.showMultipleChatTabs',
				title: 'Multiple',
				toggled: 'config.sessions.showChatTabs == \'multiple\'',
			}, {
				id: 'sessions.action.showSingleChat',
				title: 'Single',
				toggled: 'config.sessions.showChatTabs == \'single\'',
			}],
			updates: [{
				key: SESSIONS_CHAT_TABS_SETTING,
				value: SessionsChatTabsMode.Single,
			}, {
				key: SESSIONS_CHAT_TABS_SETTING,
				value: SessionsChatTabsMode.Multiple,
			}],
		});
	});

	test('shows the pinned session or chat in the session toolbar navigation group', () => {
		const pinItems = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.filter(item => item.command.id === TOGGLE_PIN_SESSION_COMMAND_ID || item.command.id === TOGGLE_PIN_CHAT_COMMAND_ID)
			.sort((a, b) => `${a.command.id}:${a.group}`.localeCompare(`${b.command.id}:${b.group}`))
			.map(item => {
				const toggled = isICommandActionToggleInfo(item.command.toggled) ? item.command.toggled.condition : item.command.toggled;
				return {
					id: item.command.id,
					title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
					group: item.group,
					order: item.order,
					when: item.when?.serialize(),
					toggled: toggled?.serialize(),
				};
			});

		assert.deepStrictEqual(pinItems, [{
			id: TOGGLE_PIN_SESSION_COMMAND_ID,
			title: 'Pin',
			group: 'navigation',
			order: 10,
			when: 'sessionIsCreated && sessionIsSticky && !sessionHeaderShowsChat && !sessionInChatEditor && !sessionIsArchived',
			toggled: 'sessionIsSticky',
		}, {
			id: TOGGLE_PIN_SESSION_COMMAND_ID,
			title: 'Pin',
			group: 'secondary/2_organize',
			order: 10,
			when: 'sessionIsCreated && !sessionHeaderShowsChat && !sessionInChatEditor && !sessionIsArchived',
			toggled: 'sessionIsSticky',
		}, {
			id: TOGGLE_PIN_CHAT_COMMAND_ID,
			title: 'Pin',
			group: 'navigation',
			order: 10,
			when: 'sessionHeaderActiveChatIsPinned && sessionHeaderShowsChat && sessionIsCreated && !sessionInChatEditor && !sessionIsArchived',
			toggled: 'sessionHeaderActiveChatIsPinned',
		}, {
			id: TOGGLE_PIN_CHAT_COMMAND_ID,
			title: 'Pin',
			group: 'secondary/2_organize',
			order: 10,
			when: 'sessionHeaderShowsChat && sessionIsCreated && !sessionInChatEditor && !sessionIsArchived',
			toggled: 'sessionHeaderActiveChatIsPinned',
		}]);
	});

	test('keeps the Command Palette delete action explicit', () => {
		const deleteChat = MenuRegistry.getCommand('sessions.chatCompositeBar.deleteChat');

		assert.strictEqual(deleteChat && (typeof deleteChat.title === 'string' ? deleteChat.title : deleteChat.title.value), 'Delete Chat');
	});

	test('skips delete confirmation only for an untitled nested session', async () => {
		const handler = CommandsRegistry.getCommand('sessions.chatCompositeBar.deleteChat')?.handler;
		assert.ok(handler);
		const instantiationService = disposables.add(new TestInstantiationService());
		const { session } = createTestSession('Session');
		const createChat = (id: string, status: SessionStatus): IChat => upcastPartial<IChat>({
			resource: URI.parse(`test-chat://${id}`),
			status: constObservable(status),
			capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }),
		});
		const completed = createChat('completed', SessionStatus.Completed);
		const untitled = createChat('untitled', SessionStatus.Untitled);
		const options: Array<{ readonly skipConfirmation?: boolean } | undefined> = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(undefined);
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async deleteChat(_session: ISession, _chatResource: URI, deleteOptions?: { readonly skipConfirmation?: boolean }): Promise<boolean> {
				options.push(deleteOptions);
				return true;
			}
		});

		await handler(instantiationService, session, completed);
		await handler(instantiationService, session, untitled);

		assert.deepStrictEqual(options, [undefined, { skipConfirmation: true }]);
	});

	test('switches nested session headers from Delete Chat to archive after commit', () => {
		const actionRegistration = disposables.add(new DisposableStore());
		actionRegistration.add(registerAction2(ArchiveSessionAction));
		actionRegistration.add(registerAction2(ArchiveChatAction));
		const getItems = (commandId: string) => MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.filter(item => item.command.id === commandId)
			.map(item => ({
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				group: item.group,
				order: item.order,
				when: item.when?.serialize(),
			}));

		assert.deepStrictEqual({
			archiveSession: getItems(ARCHIVE_SESSION_COMMAND_ID),
			archiveNestedSession: getItems(ARCHIVE_CHAT_COMMAND_ID),
			deleteChat: getItems('sessions.chatCompositeBar.deleteChat'),
		}, {
			archiveSession: [{
				title: 'Archive',
				group: 'secondary/1_state',
				order: 20,
				when: 'sessionIsCreated && !sessionHeaderTargetsChat && !sessionIsArchived',
			}],
			archiveNestedSession: [{
				title: 'Archive',
				group: 'secondary/1_state',
				order: 20,
				when: 'sessionActiveChatCanArchive && sessionHeaderTargetsChat && !sessionActiveChatIsUntitled',
			}],
			deleteChat: [{
				title: 'Delete Chat',
				group: 'secondary/4_manage',
				order: 20,
				when: 'sessionActiveChatIsDeletable && sessionActiveChatIsUntitled && sessionHeaderTargetsChat',
			}],
		});
	});

	test('routes New Quick Chat through the new-session composer', async () => {
		const handler = CommandsRegistry.getCommand('sessionsView.newQuickChat')?.handler;
		assert.ok(handler);

		const run = async (quickChatAvailable = true) => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
			const quickChat = upcastPartial<ITestSessionWithChat>({ sessionId: 'quick-chat' });
			const existingSession = upcastPartial<ITestSessionWithChat>({ sessionId: 'existing-session' });
			const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', existingSession);
			let unsetNewSessionCalls = 0;
			let openQuickChatCalls = 0;
			let selectNoWorkspaceCalls = 0;
			let focusedSessionId: string | undefined;

			instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
				override isQuickChatTargetAvailable(): boolean {
					return quickChatAvailable;
				}
			});
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				readonly activeSession = activeSession;
				override unsetNewSession() {
					unsetNewSessionCalls++;
					activeSession.set(undefined, undefined);
				}
				override openQuickChat() {
					openQuickChatCalls++;
					activeSession.set(quickChat, undefined);
					return quickChat as NonNullable<ReturnType<ISessionsService['openQuickChat']>>;
				}
				override focusActiveSession() {
					focusedSessionId = activeSession.get()?.sessionId;
				}
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getSessionView(sessionId: string | undefined) {
					if (sessionId !== undefined) {
						return undefined;
					}
					return new class extends mock<SessionView>() {
						override selectNoWorkspace(): WorkspaceSelectionResult {
							selectNoWorkspaceCalls++;
							activeSession.set(quickChat, undefined);
							return 'applied';
						}
					};
				}
				override focusNewSessionSlot(): void {
					focusedSessionId = undefined;
				}
			});

			// The Agents window's navigation, which the action starts the quick chat through
			instantiationService.stub(ICommandService, upcastPartial<ICommandService>({}));
			instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
			await handler(instantiationService);
			return { unsetNewSessionCalls, openQuickChatCalls, selectNoWorkspaceCalls, focusedSessionId };
		};

		assert.deepStrictEqual({
			available: await run(),
			unavailable: await run(false),
		}, {
			available: { unsetNewSessionCalls: 1, openQuickChatCalls: 0, selectNoWorkspaceCalls: 1, focusedSessionId: 'quick-chat' },
			unavailable: { unsetNewSessionCalls: 0, openQuickChatCalls: 0, selectNoWorkspaceCalls: 0, focusedSessionId: 'existing-session' },
		});
	});

	test('groups session toolbar actions with concise titles', () => {
		const actions = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.filter(item => [TOGGLE_PIN_SESSION_COMMAND_ID, TOGGLE_PIN_CHAT_COMMAND_ID, 'sessions.chatCompositeBar.toggleMaximize', CLOSE_SESSION_COMMAND_ID, CLOSE_CHAT_COMMAND_ID].includes(item.command.id))
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.command.id.localeCompare(b.command.id) || (a.group ?? '').localeCompare(b.group ?? ''))
			.map(item => ({
				id: item.command.id,
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				group: item.group,
			}));

		assert.deepStrictEqual(actions, [
			{ id: CLOSE_SESSION_COMMAND_ID, title: 'Close', group: 'secondary/0_pane' },
			{ id: CLOSE_CHAT_COMMAND_ID, title: 'Close', group: 'secondary/0_pane' },
			{ id: TOGGLE_PIN_SESSION_COMMAND_ID, title: 'Pin', group: 'navigation' },
			{ id: TOGGLE_PIN_SESSION_COMMAND_ID, title: 'Pin', group: 'secondary/2_organize' },
			{ id: TOGGLE_PIN_CHAT_COMMAND_ID, title: 'Pin', group: 'navigation' },
			{ id: TOGGLE_PIN_CHAT_COMMAND_ID, title: 'Pin', group: 'secondary/2_organize' },
			{ id: 'sessions.chatCompositeBar.toggleMaximize', title: 'Maximize', group: 'secondary/0_pane' },
			{ id: CLOSE_SESSION_COMMAND_ID, title: 'Close', group: 'navigation' },
			{ id: CLOSE_CHAT_COMMAND_ID, title: 'Close', group: 'navigation' },
		]);
	});

	test('uses the small close icon for headers and tabs', () => {
		const chatTabClose = MenuRegistry.getMenuItems(Menus.SessionChatTab)
			.filter(isIMenuItem)
			.find(item => item.command.id === CLOSE_CHAT_COMMAND_ID);
		const chatHeaderClose = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.find(item => item.command.id === CLOSE_CHAT_COMMAND_ID && item.group === 'navigation');
		const sessionHeaderClose = MenuRegistry.getMenuItems(Menus.SessionBarToolbar)
			.filter(isIMenuItem)
			.find(item => item.command.id === CLOSE_SESSION_COMMAND_ID && item.group === 'navigation');
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const editorClose = disposables.add(instantiationService.createInstance(CloseEditorTabAction, CloseEditorTabAction.ID, CloseEditorTabAction.LABEL));
		assert.deepStrictEqual({
			chatTabIcon: chatTabClose?.command.icon,
			chatHeaderIcon: chatHeaderClose?.command.icon,
			chatHeaderTooltip: chatHeaderClose?.command.tooltip,
			sessionHeaderIcon: sessionHeaderClose?.command.icon,
			sessionHeaderTooltip: typeof sessionHeaderClose?.command.tooltip === 'string' ? sessionHeaderClose.command.tooltip : sessionHeaderClose?.command.tooltip?.value,
			editorClass: editorClose.class,
		}, {
			chatTabIcon: Codicon.closeSmall,
			chatHeaderIcon: Codicon.closeSmall,
			chatHeaderTooltip: 'Close Chat Group',
			sessionHeaderIcon: Codicon.closeSmall,
			sessionHeaderTooltip: 'Close Session',
			editorClass: 'codicon codicon-close-small',
		});
	});

	test('the commands of the main window\'s grid are not enabled in a chat window, and do nothing while a chat window is the focused host, rather than act on the main window\'s grid', async () => {
		const active = createTestActiveSession('main');
		const calls: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestSessionWithChat | undefined>(active);
			override activatePane() { calls.push('activatePane'); }
			override arrangeSessions() { calls.push('arrange'); }
			override evenSessionSizes() { calls.push('evenSessionSizes'); }
			override focusPaneInDirection() { calls.push('focusPaneInDirection'); }
			override movePaneInDirection() { calls.push('movePaneInDirection'); }
			override resizePaneInDirection() { calls.push('resizePaneInDirection'); }
			override async detachChat() { calls.push('detach'); }
			override async openChat() { calls.push('openChat'); }
			override async closeChat() { calls.push('closeChat'); }
			override closeSession() { calls.push('closeSession'); }
			override async openNewChatInSession() { calls.push('newChat'); }
			override focusActiveSession() { calls.push('focusActiveSession'); }
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView() { calls.push('view'); return undefined; }
			override getActiveSessionView() { calls.push('activeView'); return undefined; }
			override getPaneAtPosition() { calls.push('position'); return undefined; }
			override focusNewSessionSlot() { calls.push('focusSession'); }
			override focusPane() { calls.push('focusPane'); }
			override toggleMaximizePane() { calls.push('toggleMaximizePane'); }
		});
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ deleteChat: async () => { calls.push('deleteChat'); return true; } }));
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({}));
		instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({
			getFocusedHost: () => upcastPartial<ISessionHost>({ kind: SessionHostKind.ChatWindow, session: constObservable(undefined), chat: constObservable(undefined) }),
		}));
		const ids = [
			FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID, FOCUS_NEXT_CHAT_GROUP_COMMAND_ID, SPLIT_CHAT_GROUP_RIGHT_COMMAND_ID, SPLIT_CHAT_GROUP_DOWN_COMMAND_ID,
			MOVE_CHAT_TO_PREVIOUS_GROUP_COMMAND_ID, MOVE_CHAT_TO_NEXT_GROUP_COMMAND_ID, DETACH_CHAT_COMMAND_ID, ARRANGE_SESSIONS_COMMAND_ID, EVEN_SESSION_SIZES_COMMAND_ID,
			SESSION_GRID_FOCUS_COMMANDS.left, SESSION_GRID_MOVE_COMMANDS.left, SESSION_GRID_DOCK_COMMANDS.left, 'sessions.narrowSession', 'sessions.chatCompositeBar.toggleMaximize', 'sessions.focusSessionInGrid1',
		];
		// Commands of the grid's active pane, which act on panes they are passed and are enabled in chat editors' headers.
		const paneIds = [
			'sessions.chatCompositeBar.addChat', 'sessions.chatCompositeBar.navigateNextChat', CLOSE_CHAT_COMMAND_ID, 'sessions.chatCompositeBar.closeAllChats',
			'sessions.chatCompositeBar.deleteChat', 'sessions.chatCompositeBar.reopenLastClosedChat', TOGGLE_PIN_CHAT_COMMAND_ID, CLOSE_SESSION_COMMAND_ID,
		];
		for (const id of paneIds) {
			await CommandsRegistry.getCommand(id)!.handler(instantiationService);
		}
		for (const id of ids) {
			await CommandsRegistry.getCommand(id)!.handler(instantiationService);
		}
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		IsSessionsWindowContext.bindTo(context).set(true);
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionIsCreatedContext.bindTo(context).set(true);
		SessionActiveChatIsClosableContext.bindTo(context).set(true);
		MultipleSessionsVisibleContext.bindTo(context).set(true);
		IsAuxiliaryWindowContext.bindTo(context).set(true);
		const palette = MenuRegistry.getMenuItems(MenuId.CommandPalette).filter(isIMenuItem);
		const enabledInChatWindow = ids.filter(id => context.contextMatchesRules(palette.find(item => item.command.id === id)?.command.precondition));

		assert.deepStrictEqual({ calls, enabledInChatWindow }, { calls: [], enabledInChatWindow: [] });
	});

	test('Focus Chat Input focuses the input of the chat the focused chat window shows, in that window, and leaves the main window and its grid alone', async () => {
		const chat = upcastPartial<IChat>({ resource: URI.parse('test-chat:/in-window') });
		const calls: string[] = [];
		const run = async (kind: SessionHostKind) => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				override focusActiveSession() { calls.push(`${kind}: grid focus`); }
				override activatePane() { calls.push(`${kind}: grid activatePane`); }
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override focusNewSessionSlot() { calls.push(`${kind}: grid focusSession`); }
			});
			instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({}));
			instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({
				getFocusedHost: () => upcastPartial<ISessionHost>({ kind, session: constObservable(undefined), chat: constObservable(chat) }),
			}));
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: resource => upcastPartial<IChatWidget>({ focusInput: () => { calls.push(`${kind}: input of ${resource.toString()}`); } }),
			}));
			await CommandsRegistry.getCommand(FOCUS_ACTIVE_SESSION_COMMAND_ID)!.handler(instantiationService);
		};
		await run(SessionHostKind.ChatWindow);
		await run(SessionHostKind.MainWindow);

		assert.deepStrictEqual(calls, [
			`${SessionHostKind.ChatWindow}: input of test-chat:/in-window`,
			`${SessionHostKind.MainWindow}: grid focus`,
		]);
	});

	test('the header of a chat editor closes the chat\'s editor, and leaves the main window\'s grid alone, which shows the same session: Close and Close Session close the editor; Pin, which pins in the grid, does not show and does nothing', async () => {
		const { session } = createTestSession('editor');
		const chat: IChat = { ...session.mainChat.get(), resource: URI.parse('test-chat:/in-editor') };
		const editorSession = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: constObservable(chat), detachedChat: chat.resource });
		const calls: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestSessionWithChat | undefined>(createTestActiveSession('grid'));
			override async closeChat() { calls.push('grid closeChat'); }
			override closeSession() { calls.push('grid closeSession'); }
			override toggleSessionStickiness() { calls.push('grid pin'); }
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView() { return undefined; }
			override focusNewSessionSlot() { calls.push('grid focus'); }
		});
		const opener = new ChatHostOpenerService();
		disposables.add(opener.register({
			showsChat: shown => isEqual(shown, chat.resource),
			reveal: async () => { },
			openBeside: async () => { },
			close: async closed => {
				calls.push(`editor close ${closed.path}`);
				return { restore: async () => { } };
			},
		}));
		instantiationService.stub(IChatHostOpenerService, opener);

		// The editor's header passes its host, which is not a pane of the grid.
		const editorArgs = stubPaneHost(instantiationService, { grid: false, session: editorSession });
		for (const id of [CLOSE_CHAT_COMMAND_ID, CLOSE_SESSION_COMMAND_ID, TOGGLE_PIN_CHAT_COMMAND_ID, TOGGLE_PIN_SESSION_COMMAND_ID]) {
			await CommandsRegistry.getCommand(id)!.handler(instantiationService, ...editorArgs);
		}
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		SessionIsCreatedContext.bindTo(context).set(true);
		SessionInChatEditorContext.bindTo(context).set(true);
		const shownPins = SessionHeaderMenus.flatMap(menu => MenuRegistry.getMenuItems(menu).filter(isIMenuItem))
			.filter(item => (item.command.id === TOGGLE_PIN_SESSION_COMMAND_ID || item.command.id === TOGGLE_PIN_CHAT_COMMAND_ID) && context.contextMatchesRules(item.when));

		assert.deepStrictEqual({ calls, shownPins: shownPins.length }, { calls: ['editor close /in-editor', 'editor close /in-editor'], shownPins: 0 });
	});

	test('Close Session and Pin act on a pane of the grid in the grid, even when a chat window shows the chat it falls back to', async () => {
		const { session: model } = createTestSession('slot');
		const mainChat: IChat = { ...model.mainChat.get(), interactivity: constObservable(ChatInteractivity.Full) };
		const toolChat: IChat = { ...mainChat, resource: URI.parse('test-chat:/tool'), origin: { kind: ChatOriginKind.Tool } };
		const session: ISession = { ...model, mainChat: constObservable(mainChat), chats: constObservable([mainChat, toolChat]) };
		const grid = disposables.add(new VisibleSessions(candidate => candidate.mainChat.get(), () => [], () => [], () => { }, upcastPartial<IUriIdentityService>({ extUri })));
		grid.restoreGrid([{ session, sticky: false }], 0);
		// A chat window shows the main chat: the slot stays for the unshown tool chat, and falls back to the main chat.
		disposables.add(grid.hideChatFromGrid(session.sessionId, mainChat.resource));
		const slot = grid.slotPanes.get()[0];
		const pane: ITestShownChat = { session, chat: slot.chat.get()! };
		const calls: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestShownChat | undefined>(pane);
			override closePane() { calls.push('grid closeSession'); }
			override toggleSessionStickiness() { calls.push('grid pin'); }
			override focusActiveSession() { }
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView() { return undefined; }
			override focusNewSessionSlot() { calls.push('grid focus'); }
		});
		const opener = new ChatHostOpenerService();
		disposables.add(opener.register({
			showsChat: shown => isEqual(shown, mainChat.resource),
			reveal: async () => { },
			openBeside: async () => { },
			close: async closed => {
				calls.push(`window close ${closed.path}`);
				return { restore: async () => { } };
			},
		}));
		instantiationService.stub(IChatHostOpenerService, opener);

		const paneArgs = stubPaneHost(instantiationService, { grid: true, session: pane, view: upcastPartial<SessionView>({ getActiveChat: () => undefined }) });
		for (const id of [CLOSE_SESSION_COMMAND_ID, TOGGLE_PIN_SESSION_COMMAND_ID]) {
			await CommandsRegistry.getCommand(id)!.handler(instantiationService, ...paneArgs);
		}

		assert.deepStrictEqual({ fallenBackTo: slot.chat.get()?.resource.toString(), calls }, {
			fallenBackTo: mainChat.resource.toString(),
			calls: ['grid closeSession', 'grid pin'],
		});
	});

	test('the Detach Chat command is keyboard-discoverable and detaches the active child', async () => {
		const { session } = createTestSession('detach-child');
		const child: IChat = { ...session.mainChat.get(), resource: URI.parse('test-chat:/child') };
		const active = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: constObservable(child) });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({ getFocusedHost: () => upcastPartial<ISessionHost>({ kind: SessionHostKind.MainWindow, session: constObservable(active), chat: constObservable(child) }) }));
		const viewHost = upcastPartial<ISessionHost>({ kind: SessionHostKind.Pane });
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getActiveSessionView() { return upcastPartial<SessionView>({ getSession: () => active, host: viewHost }); }
		});
		const calls: { session: ISession | undefined; resource: string }[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(active);
			override getPaneOfHost(host: ISessionHost) { return host === viewHost ? testGridPane(active, child) : undefined; }
			override async detachChat(pane: ISessionGridPane, resource: URI): Promise<void> { calls.push({ session: pane.session.get(), resource: resource.toString() }); }
		});
		const command = CommandsRegistry.getCommand(DETACH_CHAT_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService);
		const palette = MenuRegistry.getMenuItems(MenuId.CommandPalette).filter(isIMenuItem).find(item => item.command.id === DETACH_CHAT_COMMAND_ID);
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		IsSessionsWindowContext.bindTo(context).set(true);
		SessionIsCreatedContext.bindTo(context).set(true);
		const closable = SessionActiveChatIsClosableContext.bindTo(context);
		closable.set(true);
		const aiEnabled = ChatContextKeys.enabled.bindTo(context);
		aiEnabled.set(true);
		const enabledForChild = context.contextMatchesRules(palette?.when);
		closable.set(false);
		const enabledForMain = context.contextMatchesRules(palette?.when);
		closable.set(true);
		aiEnabled.set(false);
		assert.deepStrictEqual({
			palette: !!palette,
			enabledForChild,
			enabledForMain,
			enabledWithAiDisabled: context.contextMatchesRules(palette?.when),
			calls,
		}, { palette: true, enabledForChild: true, enabledForMain: false, enabledWithAiDisabled: false, calls: [{ session: active, resource: child.resource.toString() }] });
	});

	test('positional focus commands follow visual pane order and work with only a standalone child', async () => {
		const { part, content, container } = createSessionsPartTestHarness(disposables);
		const parent = createTestActiveSession('parent', true, { chatCount: 2 });
		const chat = parent.chats.get()[1];
		const child: ITestSessionWithChat = {
			...parent, detachedChat: chat.resource, activeChat: constObservable(chat), visibleChatTabs: constObservable([chat]),
		};
		const other = createTestActiveSession('other');
		part.layout(1202, 802, 0, 0);
		renderTestPanes(content, [parent, other, child], parent, [
			{ id: 'parent' }, { id: 'other' }, { id: 'child', placement: { reference: 'other', direction: Direction.Left } },
		]);
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({ getFocusedHost: () => upcastPartial<ISessionHost>({ kind: SessionHostKind.MainWindow }) }));
		const selected: (string | undefined)[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			override activatePane(pane: ISessionGridPane | undefined): void {
				selected.push(pane?.kind === SessionGridPaneKind.Detached ? 'child' : pane?.session.get()?.sessionId);
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getPaneAtPosition(index: number) { return content.getPaneAtPosition(index); }
			override focusPane(pane: ISessionGridPane): void { content.focusPane(pane.id); }
		});
		for (const position of [2, 9, 8]) {
			await CommandsRegistry.getCommand(`sessions.focusSessionInGrid${position}`)!.handler(instantiationService);
		}
		renderTestPanes(content, [child], child, [{ id: 'child' }]);
		for (const position of [1, 9]) {
			await CommandsRegistry.getCommand(`sessions.focusSessionInGrid${position}`)!.handler(instantiationService);
		}
		assert.deepStrictEqual({
			selected,
			panes: container.querySelectorAll('.session-view').length,
			focused: content.getFocusedSessionView()?.pane.get()?.chat.get()?.resource.toString(),
		}, { selected: ['child', 'other', 'child', 'child'], panes: 1, focused: chat.resource.toString() });
	});

	test('routes generic directional navigation commands only while the session grid is focused', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const contextKeyService = disposables.add(new ContextKeyService(configurationService));
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		IsPhoneLayoutContext.bindTo(contextKeyService).set(false);
		MultipleSessionsVisibleContext.bindTo(contextKeyService).set(true);
		const sessionsFocus = SessionsFocusContext.bindTo(contextKeyService);
		sessionsFocus.set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);

		const routedCommands: string[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override executeCommand<T>(commandId: string): Promise<T | undefined> {
				routedCommands.push(commandId);
				return Promise.resolve(undefined);
			}
		});

		let editorFocusCount = 0;
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({
			hasFocus: part => part === Parts.EDITOR_PART,
		}));
		instantiationService.stub(IEditorGroupsService, upcastPartial<IEditorGroupsService>({
			activeGroup: upcastPartial<IEditorGroup>({}),
			findGroup: () => upcastPartial<IEditorGroup>({ focus: () => editorFocusCount++ }),
		}));
		instantiationService.stub(IPaneCompositePartService, new class extends mock<IPaneCompositePartService>() { });

		for (const commandId of Object.values(NAVIGATE_VIEW_COMMANDS)) {
			const command = CommandsRegistry.getCommand(commandId);
			assert.ok(command);
			await command.handler(instantiationService);
		}

		sessionsFocus.set(false);
		await CommandsRegistry.getCommand(NAVIGATE_VIEW_COMMANDS.left)?.handler(instantiationService);

		assert.deepStrictEqual({
			routedCommands,
			editorFocusCount,
		}, {
			routedCommands: [
				'sessions.focusSessionLeft',
				'sessions.focusSessionRight',
				'sessions.focusSessionAbove',
				'sessions.focusSessionBelow',
			],
			editorFocusCount: 1,
		});
	});

	test('uses mutually exclusive close actions for session and chat group headers', () => {
		const getCloseItems = (menu: MenuId, commandId: string) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => item.command.id === commandId)
			.map(item => ({ group: item.group, when: item.when?.serialize() }))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? ''));

		assert.deepStrictEqual({
			toolbar: {
				chat: getCloseItems(Menus.SessionBarToolbar, CLOSE_CHAT_COMMAND_ID),
				session: getCloseItems(Menus.SessionBarToolbar, CLOSE_SESSION_COMMAND_ID),
			},
			contextMenu: {
				chat: getCloseItems(Menus.SessionHeaderContext, CLOSE_CHAT_COMMAND_ID),
				session: getCloseItems(Menus.SessionHeaderContext, CLOSE_SESSION_COMMAND_ID),
			},
		}, {
			toolbar: {
				chat: [
					{ group: 'navigation', when: 'sessionActiveChatIsClosable && sessionHeaderShowsChat' },
					{ group: 'secondary/0_pane', when: 'sessionActiveChatIsClosable && sessionHeaderShowsChat' },
				],
				session: [
					{ group: 'navigation', when: 'multipleSessionsVisible && sessionToolbarShowsSession' },
					{ group: 'secondary/0_pane', when: 'sessionIsCreated && !sessionHeaderShowsChat || multipleSessionsVisible && !sessionHeaderShowsChat && !sessionInChatEditor' },
				],
			},
			contextMenu: {
				chat: [
					{ group: 'secondary/0_pane', when: 'sessionActiveChatIsClosable && sessionHeaderShowsChat' },
				],
				session: [
					{ group: 'secondary/0_pane', when: 'sessionIsCreated && !sessionHeaderShowsChat || multipleSessionsVisible && !sessionHeaderShowsChat && !sessionInChatEditor' },
				],
			},
		});
	});

	test('uses chat rename only for chat group headers', () => {
		const getRenameWhen = (menu: MenuId, commandId: string) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.find(item => item.command.id === commandId)
			?.when?.serialize();

		assert.deepStrictEqual({
			toolbar: {
				chat: getRenameWhen(Menus.SessionBarToolbar, RENAME_CHAT_COMMAND_ID),
				session: getRenameWhen(Menus.SessionBarToolbar, 'sessions.sessionHeader.rename'),
			},
			contextMenu: {
				chat: getRenameWhen(Menus.SessionHeaderContext, RENAME_CHAT_COMMAND_ID),
				session: getRenameWhen(Menus.SessionHeaderContext, 'sessions.sessionHeader.rename'),
			},
		}, {
			toolbar: {
				chat: 'sessionFocusedChatIsRenameTarget && sessionHeaderShowsChat && sessionIsCreated && !sessionIsArchived',
				session: 'sessionIsCreated && sessionSupportsRename && !sessionHeaderShowsChat && !sessionIsArchived',
			},
			contextMenu: {
				chat: 'sessionFocusedChatIsRenameTarget && sessionHeaderShowsChat && sessionIsCreated && !sessionIsArchived',
				session: 'sessionIsCreated && sessionSupportsRename && !sessionHeaderShowsChat && !sessionIsArchived',
			},
		});
	});

	for (const os of [OperatingSystem.Windows, OperatingSystem.Macintosh, OperatingSystem.Linux]) {
		test(`binds Alt+Left/Right to session navigation outside ordinary editors (${os})`, () => {
			const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
			const bindings = KeybindingsRegistry.getDefaultKeybindingsForOS(os);
			const navigationBindings = [
				{ command: 'sessions.goBack', key: KeyCode.LeftArrow },
				{ command: 'sessions.goForward', key: KeyCode.RightArrow },
			].map(({ command, key }) => {
				const hash = decodeKeybinding(KeyMod.Alt | key, os)?.getHashCode();
				return bindings.filter(binding => binding.command === command && binding.keybinding?.getHashCode() === hash)
					.map(binding => ({
						command: binding.command,
						enabled: [
							{ editorAreaFocus: false, activeEditor: '', inputFocus: false },
							{ editorAreaFocus: true, activeEditor: 'workbench.editors.textEditor', inputFocus: false },
							{ editorAreaFocus: true, activeEditor: WindowCanvasInput.EDITOR_ID, inputFocus: false },
							{ editorAreaFocus: true, activeEditor: WindowCanvasInput.EDITOR_ID, inputFocus: true },
						].map(focus => {
							for (const [key, value] of Object.entries({ isSessionsWindow: true, sessionsCanGoBack: true, sessionsCanGoForward: true, textInputFocus: false, ...focus })) {
								context.createKey(key, value).set(value);
							}
							return context.contextMatchesRules(binding.when ?? undefined);
						}),
					}));
			});

			assert.deepStrictEqual(navigationBindings, [
				[{ command: 'sessions.goBack', enabled: [true, false, true, os !== OperatingSystem.Macintosh] }],
				[{ command: 'sessions.goForward', enabled: [true, false, true, os !== OperatingSystem.Macintosh] }],
			]);
		});
	}

	/** A resolver of the default keybindings of `os`, limited to `commands` when given. */
	function createKeybindingResolver(os: OperatingSystem, commands?: readonly string[], overrides: ResolvedKeybindingItem[] = []): KeybindingResolver {
		const items = KeybindingsRegistry.getDefaultKeybindingsForOS(os)
			.filter(binding => binding.command !== null && (!commands || commands.includes(binding.command)))
			.flatMap(binding => binding.keybinding ? USLayoutResolvedKeybinding.resolveKeybinding(binding.keybinding, os)
				.map(resolved => new ResolvedKeybindingItem(resolved, binding.command, binding.commandArgs, binding.when ?? undefined, true, null, false)) : []);
		return new KeybindingResolver(items, overrides, () => { });
	}

	test('macOS Alt-arrow aliases preserve word movement in composers and native inputs', () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const contextKeyService = disposables.add(new ContextKeyService(configuration));
		const resolver = createKeybindingResolver(OperatingSystem.Macintosh, ['sessions.goBack', 'sessions.goForward', 'cursorWordLeft', 'cursorWordEndRight']);
		const resolved = [
			{ inputFocus: false, textInputFocus: false, editorAreaFocus: false },
			{ inputFocus: true, textInputFocus: true, editorAreaFocus: false },
			{ inputFocus: false, textInputFocus: true, editorAreaFocus: false },
			{ inputFocus: true, textInputFocus: false, editorAreaFocus: false },
			{ inputFocus: true, textInputFocus: true, editorAreaFocus: true },
			{ inputFocus: true, textInputFocus: true, editorAreaFocus: true, activeEditor: WindowCanvasInput.EDITOR_ID },
		].map(focus => {
			for (const [key, value] of Object.entries({ isSessionsWindow: true, sessionsCanGoBack: true, sessionsCanGoForward: true, ...focus })) {
				contextKeyService.createKey(key, value).set(value);
			}
			return ['alt+LeftArrow', 'alt+RightArrow', 'ctrl+-'].map(chord => {
				const result = resolver.resolve(contextKeyService.getContext(mainWindow.document.documentElement), [], chord);
				return result.kind === ResultKind.KbFound ? result.commandId : undefined;
			});
		});

		assert.deepStrictEqual(resolved, [
			['sessions.goBack', 'sessions.goForward', 'sessions.goBack'],
			['cursorWordLeft', 'cursorWordEndRight', 'sessions.goBack'],
			['cursorWordLeft', 'cursorWordEndRight', 'sessions.goBack'],
			[undefined, undefined, 'sessions.goBack'],
			['cursorWordLeft', 'cursorWordEndRight', undefined],
			['cursorWordLeft', 'cursorWordEndRight', 'sessions.goBack'],
		]);
	});

	for (const os of [OperatingSystem.Macintosh, OperatingSystem.Windows]) {
		test(`a layout key of editor groups reaches a command of the session grid, or nothing, while a session pane has focus, and no command of the grid while an editor part has focus (${os})`, () => {
			// The commands of the Agents window, and the keys it reserves without a command.
			const sessionCommands = KeybindingsRegistry.getDefaultKeybindingsForOS(os).map(binding => binding.command).filter((command): command is string => command === '' || !!command?.startsWith('sessions.'));
			const resolver = createKeybindingResolver(os, sessionCommands);
			const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
			IsSessionsWindowContext.bindTo(context).set(true);
			ChatContextKeys.enabled.bindTo(context).set(true);
			const focusKeys = ['sessionsFocus', 'multipleSessionsVisible', 'editorAreaFocus', 'inputFocus', 'textInputFocus'].map(key => ({ key, contextKey: context.createKey<boolean>(key, false) }));
			// Where focus is: the chat input of a session pane beside others or alone, an inline rename field of a pane, the Sessions list, or an editor of the editor part.
			const focusStates = {
				pane: ['sessionsFocus', 'multipleSessionsVisible', 'inputFocus', 'textInputFocus'],
				alone: ['sessionsFocus', 'inputFocus', 'textInputFocus'],
				field: ['sessionsFocus', 'multipleSessionsVisible', 'inputFocus'],
				list: ['multipleSessionsVisible'],
				editor: ['multipleSessionsVisible', 'editorAreaFocus', 'inputFocus', 'textInputFocus'],
			};
			const resolve = (keybinding: number) => {
				const [first, second] = USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(keybinding, os)!, os)[0].getDispatchChords() as string[];
				const contextValue = context.getContext(mainWindow.document.documentElement);
				const started = resolver.resolve(contextValue, [], first);
				const result = started.kind === ResultKind.MoreChordsNeeded ? resolver.resolve(contextValue, [first], second) : started;
				return result.kind !== ResultKind.KbFound ? 'none' : result.commandId || 'nothing';
			};
			const mac = os === OperatingSystem.Macintosh;
			const keys: Record<string, number> = {
				'Focus Left Editor Group': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.LeftArrow),
				'Focus Editor Group Above': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.UpArrow),
				'Move Editor Group Left': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.LeftArrow),
				'Move Editor Group Up': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.UpArrow),
				'Dock Session Left, which editor groups lack': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.Shift | KeyCode.LeftArrow),
				'Reset Editor Group Sizes': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.Equal),
				'Toggle Maximize Editor Group': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyM),
				'Focus Second Editor Group': KeyMod.CtrlCmd | KeyCode.Digit2,
				'Split Editor': KeyMod.CtrlCmd | KeyCode.Backslash,
				'Split Editor Orthogonal': KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.Backslash),
				'Toggle Vertical/Horizontal Editor Layout': mac ? KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Digit0 : KeyMod.Shift | KeyMod.Alt | KeyCode.Digit0,
				'Move Editor into Next Group': mac ? KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.RightArrow : KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.RightArrow,
				'Move Editor into First Group': mac ? KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.Digit1 : KeyMod.Shift | KeyMod.Alt | KeyCode.Digit1,
			};
			const resolved = Object.fromEntries(Object.entries(keys).map(([name, keybinding]) => [name, Object.entries(focusStates).map(([state, focused]) => {
				focusKeys.forEach(({ key, contextKey }) => contextKey.set(focused.includes(key)));
				return `${state}: ${resolve(keybinding)}`;
			})]));

			const blocked = ['pane: nothing', 'alone: nothing', 'field: nothing', 'list: none', 'editor: none'];
			assert.deepStrictEqual(resolved, {
				'Focus Left Editor Group': [`pane: ${SESSION_GRID_FOCUS_COMMANDS.left}`, `alone: ${FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID}`, `field: ${SESSION_GRID_FOCUS_COMMANDS.left}`, `list: ${FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID}`, 'editor: none'],
				'Focus Editor Group Above': [`pane: ${SESSION_GRID_FOCUS_COMMANDS.up}`, 'alone: nothing', `field: ${SESSION_GRID_FOCUS_COMMANDS.up}`, 'list: none', 'editor: none'],
				'Move Editor Group Left': [`pane: ${SESSION_GRID_MOVE_COMMANDS.left}`, 'alone: nothing', 'field: nothing', 'list: none', 'editor: none'],
				'Move Editor Group Up': [`pane: ${SESSION_GRID_MOVE_COMMANDS.up}`, 'alone: nothing', 'field: nothing', 'list: none', 'editor: none'],
				'Dock Session Left, which editor groups lack': [`pane: ${SESSION_GRID_DOCK_COMMANDS.left}`, 'alone: none', 'field: none', 'list: none', 'editor: none'],
				'Reset Editor Group Sizes': [`pane: ${EVEN_SESSION_SIZES_COMMAND_ID}`, `alone: ${EVEN_SESSION_SIZES_COMMAND_ID}`, 'field: none', `list: ${EVEN_SESSION_SIZES_COMMAND_ID}`, 'editor: none'],
				'Toggle Maximize Editor Group': [`pane: ${TOGGLE_MAXIMIZE_SESSION_COMMAND_ID}`, 'alone: none', 'field: none', 'list: none', 'editor: none'],
				'Focus Second Editor Group': ['pane', 'alone', 'field', 'list'].map(state => `${state}: sessions.focusSessionInGrid2`).concat('editor: none'),
				'Split Editor': blocked,
				'Split Editor Orthogonal': blocked,
				'Toggle Vertical/Horizontal Editor Layout': blocked,
				'Move Editor into Next Group': blocked,
				'Move Editor into First Group': blocked,
			});
		});
	}

	const gridCommands: readonly string[] = [SESSION_GRID_FOCUS_COMMANDS, SESSION_GRID_MOVE_COMMANDS, SESSION_GRID_DOCK_COMMANDS].flatMap(commands => Object.values(commands));
	const repeatOf = (command: string) => `${command}.repeat`;
	const gridKeyCommands = [...gridCommands, ...gridCommands.map(repeatOf), 'cursorRight', 'cursorEnd', 'cursorWordEndRight', 'cursorRightSelect', 'list.stickyScroll.collapse', 'editor.action.inlineSuggest.acceptNextWord'];

	/** A context in which the chat input of a session pane beside others has focus. */
	function createSessionPaneContext(): ContextKeyService {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		IsSessionsWindowContext.bindTo(context).set(true);
		ChatContextKeys.enabled.bindTo(context).set(true);
		for (const key of ['sessionsFocus', 'multipleSessionsVisible', 'inputFocus', 'textInputFocus']) {
			context.createKey(key, true);
		}
		return context;
	}

	for (const os of [OperatingSystem.Macintosh, OperatingSystem.Windows, OperatingSystem.Linux]) {
		test(`while Focus, Move or Dock Session repeats, the last key of its chord alone reaches its repeat, before the keys of the chat input and of a tree's sticky rows but not in a plain text field, a question carousel, or with suggestions or inline suggestions shown, and labels show only the chords (${os})`, () => {
			const resolver = createKeybindingResolver(os, gridKeyCommands);
			const context = createSessionPaneContext();
			const focusKeys: Record<string, string[]> = { input: ['inputFocus', 'textInputFocus'], stickyRow: ['treestickyScrollFocused'], carousel: ['inChatQuestionCarousel'], suggest: ['inputFocus', 'textInputFocus', 'suggestWidgetVisible'], field: ['inputFocus'], inlineSuggestion: ['inputFocus', 'textInputFocus', 'inlineSuggestionVisible', 'cursorBeforeGhostText'] };
			const resolve = (focus: string, repeating: string | undefined, keybinding: number) => {
				for (const key of Object.values(focusKeys).flat()) {
					context.createKey(key, focusKeys[focus].includes(key));
				}
				context.createKey('sessionsGridKeyRepeat', repeating);
				const result = resolver.resolve(context.getContext(mainWindow.document.documentElement), [], USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(keybinding, os)!, os)[0].getDispatchChords()[0]!);
				return result.kind === ResultKind.KbFound ? result.commandId : undefined;
			};
			// With the chord of Move Session Left removed in Keyboard Shortcuts.
			const removal = new ResolvedKeybindingItem(USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.LeftArrow), os)!, os)[0], `-${SESSION_GRID_MOVE_COMMANDS.left}`, null, undefined, false, null, false);
			const noContext = disposables.add(new ContextKeyService(new TestConfigurationService()));
			const label = (keys: KeybindingResolver, command: string) => keys.lookupPrimaryKeybinding(command, noContext)?.resolvedKeybinding?.getUserSettingsLabel();

			const mac = os === OperatingSystem.Macintosh;
			const ctrlCmd = mac ? 'cmd' : 'ctrl';
			const end = mac ? 'cursorEnd' : 'cursorWordEndRight';
			assert.deepStrictEqual({
				input: [undefined, 'focus', 'move', 'dock'].map(repeating => [KeyMod.CtrlCmd | KeyCode.RightArrow, KeyCode.RightArrow, KeyMod.Shift | KeyCode.RightArrow].map(key => resolve('input', repeating, key))),
				stickyRow: [undefined, 'move'].map(repeating => resolve('stickyRow', repeating, KeyCode.LeftArrow)),
				carousel: resolve('carousel', 'move', KeyCode.LeftArrow),
				suggest: resolve('suggest', 'move', KeyCode.DownArrow),
				field: resolve('field', 'focus', KeyMod.CtrlCmd | KeyCode.LeftArrow),
				inlineSuggestion: resolve('inlineSuggestion', 'focus', KeyMod.CtrlCmd | KeyCode.RightArrow),
				labels: gridCommands.map(command => label(resolver, command)),
				unbound: label(createKeybindingResolver(os, gridKeyCommands, [removal]), SESSION_GRID_MOVE_COMMANDS.left),
			}, {
				input: [
					[end, 'cursorRight', 'cursorRightSelect'],
					[repeatOf(SESSION_GRID_FOCUS_COMMANDS.right), 'cursorRight', 'cursorRightSelect'],
					[end, repeatOf(SESSION_GRID_MOVE_COMMANDS.right), 'cursorRightSelect'],
					[end, 'cursorRight', repeatOf(SESSION_GRID_DOCK_COMMANDS.right)],
				],
				stickyRow: ['list.stickyScroll.collapse', repeatOf(SESSION_GRID_MOVE_COMMANDS.left)],
				carousel: undefined,
				suggest: undefined,
				field: undefined,
				inlineSuggestion: 'editor.action.inlineSuggest.acceptNextWord',
				labels: [`${ctrlCmd}+`, '', 'shift+'].flatMap(modifier => ['left', 'right', 'up', 'down'].map(key => `${ctrlCmd}+k ${modifier}${key}`)),
				unbound: undefined,
			});
		});
	}

	test('for a second after its chord runs Focus, Move or Dock Session, which each repeat restarts, the last key of the chord alone repeats it, until another key, a key a widget handles, a click or focus leaving the window', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		// With a user's keybinding of Left, which outranks the repeat of Move Session Left.
		const resolver = createKeybindingResolver(OS, gridKeyCommands, [new ResolvedKeybindingItem(USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(KeyCode.LeftArrow, OS)!, OS)[0], 'cursorLeft', null, undefined, false, null, false)]);
		const context = createSessionPaneContext();
		const ran: string[] = [];
		const directions = ['up', 'down', 'left', 'right']; // By `Direction`.
		const host = upcastPartial<ISessionHost>({ kind: SessionHostKind.MainWindow, session: constObservable(undefined), chat: constObservable(undefined) });
		let pane: ISessionGridPane | undefined = upcastPartial<ISessionGridPane>({});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IContextKeyService, context);
		instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({ getFocusedHost: () => host }));
		instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({}));
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({ getActiveSessionView: () => upcastPartial<ISessionView>({ host }) }));
		instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({
			getPaneOfHost: () => pane,
			focusPaneInDirection: (_pane, direction) => {
				ran.push(`focus ${directions[direction]}`);
				// The session to the left keeps focus in its webview, and the one below in its chat input.
				if (direction === Direction.Left) {
					webview.focus();
				} else if (direction === Direction.Down) {
					webview.blur();
				}
			},
			movePaneInDirection: (_pane, direction, dock) => { ran.push(`${dock ? 'dock' : 'move'} ${directions[direction]}`); },
		}));
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(command: string, ...args: unknown[]): Promise<T | undefined> {
				run(command, ...args);
				return undefined;
			}
		});
		const run = (command: string, ...args: unknown[]) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(command)!.handler(accessor, ...args));
		// The keybinding service, which listens to the window since before any repeat.
		let pendingChords: string[] = [];
		disposables.add(addDisposableListener(mainWindow, EventType.KEY_DOWN, e => {
			const chord = new USLayoutResolvedKeybinding([new StandardKeyboardEvent(e).toKeyCodeChord()], OS).getDispatchChords()[0];
			if (!chord) {
				return;
			}
			const result = resolver.resolve(context.getContext(mainWindow.document.documentElement), pendingChords, chord);
			pendingChords = result.kind === ResultKind.MoreChordsNeeded ? [chord] : [];
			if (result.kind === ResultKind.KbFound && result.commandId?.startsWith('sessions.')) {
				run(result.commandId, result.commandArgs);
			} else if (result.kind === ResultKind.KbFound && result.commandId) {
				ran.push(result.commandId);
			}
		}));
		// Presses `keybinding` where `target` has focus, with the modifiers of the platform the test runs on.
		const press = (keybinding: number, target: EventTarget = mainWindow.document.body) => {
			for (const { keyCode, ctrlKey, shiftKey, altKey, metaKey } of decodeKeybinding(keybinding, OS)!.chords as KeyCodeChord[]) {
				target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, keyCode: Number(Object.keys(EVENT_KEY_CODE_MAP).find(code => EVENT_KEY_CODE_MAP[Number(code)] === keyCode)), ctrlKey, shiftKey, altKey, metaKey }));
			}
		};
		const chord = (key: number) => KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, key);
		// A widget that handles and stops the keys and clicks it gets, as a question carousel does Enter or its details the
		// arrows, and a webview in it.
		const widget = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => widget.remove()));
		disposables.add(addDisposableListener(widget, EventType.KEY_DOWN, e => EventHelper.stop(e, true)));
		disposables.add(addDisposableListener(widget, EventType.POINTER_DOWN, e => e.stopPropagation()));
		const webview = widget.appendChild(mainWindow.document.createElement('iframe'));
		// A widget that handles the arrows it gets, as a resize handle or a question carousel's list does.
		const handle = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => handle.remove()));
		disposables.add(addDisposableListener(handle, EventType.KEY_DOWN, e => e.preventDefault()));

		press(chord(KeyCode.RightArrow));
		await timeout(999);
		press(KeyCode.UpArrow);
		await timeout(999);
		press(KeyCode.DownArrow);
		// An arrow with other modifiers ends it.
		press(KeyMod.Shift | KeyCode.RightArrow);
		press(KeyCode.RightArrow);
		// A modifier alone does not, but a click does, even one a widget takes.
		press(chord(KeyMod.Shift | KeyCode.RightArrow));
		press(KeyMod.Shift | KeyCode.Shift);
		press(KeyMod.Shift | KeyCode.LeftArrow);
		widget.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		press(KeyMod.Shift | KeyCode.RightArrow);
		// Another key does, even one a widget takes.
		press(chord(KeyMod.CtrlCmd | KeyCode.RightArrow));
		press(KeyMod.CtrlCmd | KeyCode.UpArrow);
		press(KeyCode.Enter, widget);
		press(KeyMod.CtrlCmd | KeyCode.RightArrow);
		// A key a widget handles does, even one it stops, as does one another keybinding takes.
		press(chord(KeyCode.RightArrow));
		press(KeyCode.DownArrow, handle);
		press(KeyCode.RightArrow);
		press(chord(KeyCode.RightArrow));
		press(KeyCode.DownArrow, widget);
		press(KeyCode.RightArrow);
		press(chord(KeyCode.RightArrow));
		press(KeyCode.LeftArrow);
		// Even when a modifier alone follows it.
		press(KeyMod.Shift | KeyCode.Shift);
		ran.push(context.getContextKeyValue<string>('sessionsGridKeyRepeat') ?? 'ended');
		press(KeyCode.RightArrow);
		// Focus leaving the window does, as into a webview.
		press(chord(KeyCode.RightArrow));
		mainWindow.dispatchEvent(new FocusEvent('blur'));
		press(KeyCode.RightArrow);
		// A second does.
		press(chord(KeyCode.RightArrow));
		await timeout(1000);
		press(KeyCode.RightArrow);
		// Neither the Command Palette, nor a user's keybinding of a repeat, nor a chord that finds no pane, or that leaves focus
		// in a webview or starts there, starts it.
		run(SESSION_GRID_MOVE_COMMANDS.right);
		run(repeatOf(SESSION_GRID_MOVE_COMMANDS.right), {});
		press(KeyCode.RightArrow);
		pane = undefined;
		press(chord(KeyCode.RightArrow));
		pane = upcastPartial<ISessionGridPane>({});
		press(KeyCode.RightArrow);
		press(chord(KeyMod.CtrlCmd | KeyCode.LeftArrow));
		press(KeyMod.CtrlCmd | KeyCode.RightArrow);
		press(chord(KeyMod.CtrlCmd | KeyCode.DownArrow));
		press(KeyMod.CtrlCmd | KeyCode.RightArrow);

		const wordEnd = OS === OperatingSystem.Macintosh ? 'cursorEnd' : 'cursorWordEndRight';
		assert.deepStrictEqual(ran, [
			'move right', 'move up', 'move down',
			'cursorRightSelect', 'cursorRight',
			'dock right', 'dock left', 'cursorRightSelect',
			'focus right', 'focus up', wordEnd,
			'move right', 'cursorRight',
			'move right', 'cursorRight',
			'move right', 'cursorLeft', 'ended', 'cursorRight',
			'move right', 'cursorRight',
			'move right', 'cursorRight',
			'move right', 'move right', 'cursorRight',
			'cursorRight',
			'focus left', wordEnd,
			'focus down', wordEnd,
		]);
	}));

	test('the Session Layout menu shows for one session whose chats are split, offering only Reset Session Sizes', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		IsSessionsWindowContext.bindTo(context).set(true);
		ChatContextKeys.enabled.bindTo(context).set(true);
		const splitChats = SessionHasSplitChatsContext.bindTo(context);
		const multipleSessions = MultipleSessionsVisibleContext.bindTo(context);
		const menu = () => ({
			shown: MenuRegistry.getMenuItems(Menus.SessionHeaderContext).some(item => isISubmenuItem(item) && item.submenu === Menus.SessionGridLayout && context.contextMatchesRules(item.when)),
			items: MenuRegistry.getMenuItems(Menus.SessionGridLayout).filter(item => isIMenuItem(item) && context.contextMatchesRules(item.when)).length,
		});
		const single = menu();
		splitChats.set(true);
		const split = menu();
		multipleSessions.set(true);
		assert.deepStrictEqual({ single, split, multiple: menu() }, { single: { shown: false, items: 1 }, split: { shown: true, items: 1 }, multiple: { shown: true, items: 18 } });
	});

	test('associates the close shortcut with the header close commands', () => {
		const bindings = KeybindingsRegistry.getDefaultKeybindingsForOS(OperatingSystem.Linux);
		const closeKeybindingHash = decodeKeybinding(KeyMod.CtrlCmd | KeyCode.KeyW, OperatingSystem.Linux)?.getHashCode();
		const sessionCloseBindings = bindings.filter(binding => binding.command === CLOSE_SESSION_COMMAND_ID);
		const chatCloseBindings = bindings.filter(binding => binding.command === CLOSE_CHAT_COMMAND_ID);

		assert.deepStrictEqual({
			session: sessionCloseBindings.map(binding => ({
				keybinding: binding.keybinding?.getHashCode(),
				when: binding.when?.serialize().split(' && ').sort(),
			})),
			chat: chatCloseBindings.map(binding => binding.keybinding?.getHashCode()),
			legacySessionClose: bindings.filter(binding => binding.command === 'sessionsViewPane.closeSession').length,
		}, {
			session: [{
				keybinding: closeKeybindingHash,
				when: ['!editorAreaFocus', '!isAuxiliaryWindow', '!isNewChatSession', 'isSessionsWindow', 'sessionsFocus'],
			}],
			chat: [closeKeybindingHash],
			legacySessionClose: 0,
		});
	});

	test('closes the active session when invoked from its keybinding', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('close-active-session');
		const activeSession = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: session.mainChat });
		instantiationService.stub(IChatHostOpenerService, new ChatHostOpenerService());
		const closedSessions: Array<ITestSessionWithChat | undefined> = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(activeSession);
			// The grid's active pane.
			override getPaneOfHost() { return testGridPane(activeSession); }
			override closePane(pane: ISessionGridPane): void {
				closedSessions.push(pane.session.get() as ITestSessionWithChat | undefined);
			}
			override focusActiveSession(): void { }
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView(): undefined {
				return undefined;
			}
			override getActiveSessionView() { return upcastPartial<SessionView>({ getSession: () => activeSession, getActiveChat: () => undefined }); }
			override focusNewSessionSlot(): void { }
		});

		const command = CommandsRegistry.getCommand(CLOSE_SESSION_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService);

		assert.deepStrictEqual(closedSessions, [activeSession]);
	});

	test('closes the active main chat group before the session when invoked from its keybinding', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('close-active-main-group');
		const activeSession = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: session.mainChat });
		instantiationService.stub(IChatHostOpenerService, new ChatHostOpenerService());
		let closeSessionCalls = 0;
		const closedGroups: string[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(activeSession);
			// The grid's active pane.
			override getPaneOfHost() { return testGridPane(activeSession); }
			override closePane(): void {
				closeSessionCalls++;
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			// The active pane's view, which shows its main chat.
			override getActiveSessionView(): SessionView {
				return new class extends mock<SessionView>() {
					override getSession() { return activeSession; }
					override getActiveChat(): IChat {
						return activeSession.mainChat.get();
					}
					override closeChatGroup(chatResource: URI): Promise<boolean> {
						closedGroups.push(chatResource.toString());
						return Promise.resolve(true);
					}
				}();
			}
			override focusNewSessionSlot(): void { }
		});

		const command = CommandsRegistry.getCommand(CLOSE_SESSION_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService);

		assert.deepStrictEqual({
			closeSessionCalls,
			closedGroups,
		}, {
			closeSessionCalls: 0,
			closedGroups: [activeSession.mainChat.get().resource.toString()],
		});
	});

	test('closes the chat supplied by a tab or represented by a chat group header', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		instantiationService.stub(IChatHostOpenerService, new ChatHostOpenerService());
		const { session } = createTestSession('close-header-chat');
		const mainChat = session.mainChat.get();
		const headerChat: IChat = {
			...mainChat,
			resource: URI.parse('test-chat://header-chat'),
			title: constObservable('Header Chat'),
			status: constObservable(SessionStatus.Completed),
		};
		const tabChat: IChat = {
			...headerChat,
			resource: URI.parse('test-chat://tab-chat'),
			title: constObservable('Tab Chat'),
		};
		const activeSession = upcastPartial<ITestSessionWithChat>({
			...session,
			activeChat: constObservable(mainChat),
		});

		const operations: string[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(activeSession);
			override async closeChat(_session: ISession, chat: IChat): Promise<void> {
				operations.push(`close:${chat.resource.toString()}`);
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() { });
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView(): SessionView {
				return new class extends mock<SessionView>() {
					override getActiveChat(): IChat {
						return headerChat;
					}
					override closeChatGroup(chatResource: URI): Promise<boolean> {
						operations.push(`closeGroup:${chatResource.toString()}`);
						return Promise.resolve(true);
					}
				}();
			}
		});

		const command = CommandsRegistry.getCommand(CLOSE_CHAT_COMMAND_ID);
		assert.ok(command);
		const view = instantiationService.get(ISessionsPartService).getSessionView(activeSession);
		const [, , paneContext] = stubPaneHost(instantiationService, { grid: true, session: activeSession, view });
		await command.handler(instantiationService, activeSession, undefined, paneContext);
		await command.handler(instantiationService, activeSession, tabChat, paneContext);
		await command.handler(instantiationService, activeSession, mainChat, paneContext);

		assert.deepStrictEqual(operations, [
			`closeGroup:${headerChat.resource.toString()}`,
			`close:${headerChat.resource.toString()}`,
			`closeGroup:${tabChat.resource.toString()}`,
			`close:${tabChat.resource.toString()}`,
			`closeGroup:${mainChat.resource.toString()}`,
		]);
	});

	test('Close Others closes every other chat of the strip, the main chat included, in one batch Reopen Closed Chat does not offer', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const { session } = createTestSession('close-others');
		const mainChat = session.mainChat.get();
		const createChat = (name: string, status: SessionStatus): IChat => ({ ...mainChat, resource: URI.parse(`test-chat://${name}`), title: constObservable(name), status: constObservable(status) });
		const keptChat = createChat('kept', SessionStatus.Completed);
		const otherChat = createChat('other', SessionStatus.Completed);
		const draftChat = createChat('draft', SessionStatus.Untitled);
		const operations: string[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			override async closeChat(_session: ISession, chat: IChat, options?: ICloseChatOptions): Promise<void> {
				operations.push(`close:${chat.resource.toString()}:skipHistory=${options?.skipHistory}:allowMainChat=${options?.allowMainChat}`);
			}
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async deleteChat(_session: ISession, chatResource: URI, options?: { readonly skipConfirmation?: boolean }): Promise<boolean> {
				operations.push(`delete:${chatResource.toString()}:skipConfirmation=${options?.skipConfirmation}`);
				return true;
			}
		});
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));

		const command = CommandsRegistry.getCommand(CLOSE_OTHER_CHATS_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService, session, keptChat, undefined, [mainChat, otherChat, keptChat, draftChat]);
		// Without the tabs of a strip there is nothing to close.
		await command.handler(instantiationService, session, keptChat, undefined, undefined);

		assert.deepStrictEqual(operations, [
			`close:${mainChat.resource.toString()}:skipHistory=true:allowMainChat=true`,
			`close:${otherChat.resource.toString()}:skipHistory=true:allowMainChat=true`,
			`delete:${draftChat.resource.toString()}:skipConfirmation=true`,
		]);
	});

	test('Close Others hides an untitled main chat instead of deleting it, which would delete the session', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const { session: model } = createTestSession('close-others-untitled-main');
		const mainChat: IChat = { ...model.mainChat.get(), status: constObservable(SessionStatus.Untitled) };
		const session: ISession = { ...model, mainChat: constObservable(mainChat) };
		const keptChat: IChat = { ...mainChat, resource: URI.parse('test-chat://kept'), title: constObservable('kept'), status: constObservable(SessionStatus.Completed) };
		const operations: string[] = [];
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			override async closeChat(_session: ISession, chat: IChat, options?: ICloseChatOptions): Promise<void> {
				operations.push(`close:${chat.resource.toString()}:allowMainChat=${options?.allowMainChat}`);
			}
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override async deleteChat(_session: ISession, chatResource: URI): Promise<boolean> {
				operations.push(`delete:${chatResource.toString()}`);
				return true;
			}
		});
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));

		await CommandsRegistry.getCommand(CLOSE_OTHER_CHATS_COMMAND_ID)!.handler(instantiationService, session, keptChat, undefined, [mainChat, keptChat]);

		assert.deepStrictEqual(operations, [`close:${mainChat.resource.toString()}:allowMainChat=true`]);
	});

	// `beside` stands for a chat of another group of the pane: it is listed last, so closing the shown chat falls back to it.
	for (const scenario of [
		{ name: 'selects the kept chat before it closes the chat the pane shows, so the pane does not fall back to a chat of another group', shown: 'closing', expected: { shown: 'kept', operations: ['open:kept', 'close:main', 'close:closing'] } },
		{ name: 'selects the kept chat before it closes the main chat the pane shows', shown: 'main', expected: { shown: 'kept', operations: ['open:kept', 'close:main', 'close:closing'] } },
		{ name: 'keeps the chat of the tab selected', shown: 'kept', expected: { shown: 'kept', operations: ['close:main', 'close:closing'] } },
		{ name: 'keeps a chat of another group selected', shown: 'beside', expected: { shown: 'beside', operations: ['close:main', 'close:closing'] } },
	] as const) {
		test(`Close Others ${scenario.name}`, async () => {
			const { session: model } = createTestSession('close-others-selection');
			const mainChat: IChat = { ...model.mainChat.get(), resource: URI.parse('test-chat://main'), interactivity: constObservable(ChatInteractivity.Full), status: constObservable(SessionStatus.Completed) };
			const createChat = (name: string): IChat => ({ ...mainChat, resource: URI.parse(`test-chat://${name}`), title: constObservable(name) });
			const chats = { main: mainChat, kept: createChat('kept'), closing: createChat('closing'), beside: createChat('beside') };
			const session: ISession = { ...model, mainChat: constObservable(mainChat), chats: constObservable(Object.values(chats)) };
			const grid = disposables.add(new VisibleSessions(candidate => candidate.mainChat.get(), () => [], () => [], () => { }, upcastPartial<IUriIdentityService>({ extUri })));
			grid.restoreGrid([{ session, sticky: false }], 0);
			grid.setActiveChat(session, chats[scenario.shown]);
			const pane = grid.slotPanes.get()[0];
			const host = upcastPartial<ISessionHost>({ id: 'pane:close-others', kind: SessionHostKind.Pane, session: constObservable(session), chat: pane.chat, commandContext: { sessionHostId: 'pane:close-others' } });
			const operations: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({ getHost: id => id === host.id ? host : undefined }));
			// As the sessions service does, the grid keeps the selection the chat it opens makes and falls back when it closes the shown one.
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				override async openChat(target: ISession, chatResource: URI): Promise<void> {
					operations.push(`open:${chatResource.authority}`);
					const chat = target.chats.get().find(candidate => isEqual(candidate.resource, chatResource))!;
					grid.openChat(target, chat);
					grid.setActiveChat(target, chat);
				}
				override async closeChat(target: ISession, chat: IChat, options?: ICloseChatOptions): Promise<void> {
					operations.push(`close:${chat.resource.authority}`);
					grid.closeChat(target, chat, options);
				}
			});
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
			instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));

			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(CLOSE_OTHER_CHATS_COMMAND_ID)!.handler(accessor, session, chats.kept, host.commandContext, [chats.main, chats.kept, chats.closing]));

			assert.deepStrictEqual({ shown: pane.chat.get()?.resource.authority, tabs: pane.tabs.visibleChatTabs.get().map(chat => chat.resource.authority), operations }, { ...scenario.expected, tabs: ['kept', 'beside'] });
		});
	}

	for (const scenario of [
		{ name: 'succeeds', deleteResult: true, expectedOperations: ['delete', 'closeGroup'] },
		{ name: 'is a no-op', deleteResult: false, expectedOperations: ['delete'] },
		{ name: 'fails', deleteResult: new Error('delete failed'), expectedOperations: ['delete'] },
	] as const) {
		test(`removes an untitled chat group only when deletion ${scenario.name}`, async () => {
			const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
			instantiationService.stub(IChatHostOpenerService, new ChatHostOpenerService());
			const { session } = createTestSession(`close-untitled-${scenario.name}`);
			const untitledChat: IChat = {
				...session.mainChat.get(),
				resource: URI.parse('test-chat://untitled'),
				title: constObservable('Untitled Chat'),
				status: constObservable(SessionStatus.Untitled),
			};
			const activeSession = upcastPartial<ITestSessionWithChat>({
				...session,
				activeChat: constObservable(untitledChat),
			});
			const operations: string[] = [];
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable(activeSession);
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
				override async deleteChat(): Promise<boolean> {
					operations.push('delete');
					if (scenario.deleteResult instanceof Error) {
						throw scenario.deleteResult;
					}
					return scenario.deleteResult;
				}
			});
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getSessionView(): SessionView {
					return new class extends mock<SessionView>() {
						override closeChatGroup(): Promise<boolean> {
							operations.push('closeGroup');
							return Promise.resolve(true);
						}
					}();
				}
			});

			const command = CommandsRegistry.getCommand(CLOSE_CHAT_COMMAND_ID);
			assert.ok(command);
			const args = stubPaneHost(instantiationService, { grid: true, session: activeSession, view: instantiationService.get(ISessionsPartService).getSessionView(activeSession), chat: untitledChat });
			if (scenario.deleteResult instanceof Error) {
				await assert.rejects(async () => command.handler(instantiationService, ...args), /delete failed/);
			} else {
				await command.handler(instantiationService, ...args);
			}

			assert.deepStrictEqual(operations, scenario.expectedOperations);
		});
	}

	test('renames the chat represented by a chat group header', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('rename-header-chat');
		const headerChat: IChat = {
			...session.mainChat.get(),
			resource: URI.parse('test-chat://header-chat'),
			title: constObservable('Header Chat'),
			status: constObservable(SessionStatus.Completed),
		};
		const activeSession = upcastPartial<ITestSessionWithChat>(session);
		const renamedChats: string[] = [];
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView(): SessionView {
				return new class extends mock<SessionView>() {
					override startChatTitleEditing(chatResource: URI): boolean {
						renamedChats.push(chatResource.toString());
						return true;
					}
				}();
			}
		});

		const command = CommandsRegistry.getCommand(RENAME_CHAT_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService, ...stubPaneHost(instantiationService, { grid: true, session: activeSession, view: instantiationService.get(ISessionsPartService).getSessionView(activeSession), chat: headerChat }));

		assert.deepStrictEqual(renamedChats, [headerChat.resource.toString()]);
	});

	test('pins the chat represented by a chat group header', async () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('pin-header-chat');
		const activeSession = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: session.mainChat });
		let toggleCalls = 0;
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(activeSession);
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
			override getSessionView(): SessionView {
				return new class extends mock<SessionView>() {
					override toggleActiveChatPin(): void {
						toggleCalls++;
					}
				}();
			}
		});

		const command = CommandsRegistry.getCommand(TOGGLE_PIN_CHAT_COMMAND_ID);
		assert.ok(command);
		await command.handler(instantiationService, ...stubPaneHost(instantiationService, { grid: true, session: activeSession, view: instantiationService.get(ISessionsPartService).getSessionView(activeSession) }));

		assert.strictEqual(toggleCalls, 1);
	});

	test('the Side Chats menu surfaces only side chats belonging to the represented chat', () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const { session } = createTestSession('Session');
		const completed = constObservable(SessionStatus.Completed);
		const mainChat: IChat = { ...session.mainChat.get(), resource: URI.parse('test-chat://main'), title: constObservable('Main chat'), status: completed, origin: undefined };
		const peerChat: IChat = { ...mainChat, resource: URI.parse('test-chat://peer'), title: constObservable('Peer chat'), origin: { kind: ChatOriginKind.User } };
		const mainSideChat: IChat = { ...mainChat, resource: URI.parse('test-chat://main-side'), title: constObservable('Main side chat'), origin: { kind: ChatOriginKind.SideChat, parentChat: mainChat.resource } };
		const peerSideChat: IChat = { ...mainChat, resource: URI.parse('test-chat://peer-side'), title: constObservable('Peer side chat'), origin: { kind: ChatOriginKind.SideChat, parentChat: peerChat.resource } };
		const orphanSideChat: IChat = { ...mainChat, resource: URI.parse('test-chat://orphan-side'), title: constObservable('Orphan side chat'), origin: { kind: ChatOriginKind.SideChat } };
		const subagentChat: IChat = { ...mainChat, resource: URI.parse('test-chat://subagent'), title: constObservable('Subagent chat'), origin: { kind: ChatOriginKind.Tool, parentChat: mainChat.resource } };
		const allChats = [mainChat, peerChat, mainSideChat, peerSideChat, orphanSideChat, subagentChat];

		const activeSession = upcastPartial<ITestSessionWithChat>({
			...session,
			chats: constObservable(allChats),
			activeChat: constObservable(mainChat),
			isCreated: constObservable(true),
			sticky: constObservable(false),
		});

		const panes = observableValue<readonly ITestSessionWithChat[]>('panes', [activeSession]);
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			override readonly panes = testGridPanes(panes);
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);

		disposables.add(instantiationService.createInstance(SessionConversationActionsContribution));

		const registered = MenuRegistry.getMenuItems(Menus.SessionConversations)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`sessions.openChat.${session.sessionId}.`));
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		SessionIdContext.bindTo(contextKeyService).set(session.sessionId);
		SessionIsCreatedContext.bindTo(contextKeyService).set(true);
		SessionIsArchivedContext.bindTo(contextKeyService).set(false);
		SessionActiveChatHasSideChatsContext.bindTo(contextKeyService).set(true);
		const activeChatResource = SessionActiveChatResourceContext.bindTo(contextKeyService);
		const visibleTitles = (chat: IChat) => {
			activeChatResource.set(chat.resource.toString());
			return registered
				.filter(item => contextKeyService.contextMatchesRules(item.when))
				.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value);
		};
		const standalone = { ...activeSession, detachedChat: peerChat.resource, activeChat: constObservable(peerChat) };
		panes.set([activeSession, standalone], undefined);
		const sharedOwnerEntries = MenuRegistry.getMenuItems(Menus.SessionConversations).filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`sessions.openChat.${session.sessionId}.`)).length;
		panes.set([standalone], undefined);
		const hiddenParentEntries = MenuRegistry.getMenuItems(Menus.SessionConversations).filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`sessions.openChat.${session.sessionId}.`)).length;

		assert.deepStrictEqual({
			registered: registered.map(item => ({
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				group: item.group,
			})),
			forMain: visibleTitles(mainChat),
			forPeer: visibleTitles(peerChat),
			sharedOwnerEntries,
			hiddenParentEntries,
		}, {
			registered: [
				{ title: 'Main side chat', group: SESSION_CONVERSATION_SIDE_CHATS_GROUP },
				{ title: 'Peer side chat', group: SESSION_CONVERSATION_SIDE_CHATS_GROUP },
			],
			forMain: ['Main side chat'],
			forPeer: ['Peer side chat'],
			sharedOwnerEntries: 2,
			hiddenParentEntries: 2,
		});
	});

	test('does not register a separate New Session to the Side command or shortcut', () => {
		const commandId = 'workbench.action.sessions.newChatToSide';
		assert.deepStrictEqual({
			command: CommandsRegistry.getCommand(commandId),
			keybindings: KeybindingsRegistry.getDefaultKeybindings().filter(binding => binding.command === commandId),
		}, {
			command: undefined,
			keybindings: [],
		});
	});

	test('New button hover only includes the existing keyboard shortcut', () => {
		class TestNewSessionActionViewItem extends NewSessionActionViewItem {
			override getHoverContent(keybindingLabel: string | undefined): string {
				return super.getHoverContent(keybindingLabel);
			}
		}

		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		instantiationService.stub(ICommandService, new TestCommandService());
		const action = disposables.add(new Action(NEW_SESSION_ACTION_ID, 'New'));
		const item = disposables.add(instantiationService.createInstance(
			TestNewSessionActionViewItem, action, 'sidebar', constObservable<NewSessionButtonStyle>('default')
		));

		assert.deepStrictEqual({
			withKeybinding: item.getHoverContent('Ctrl+N'),
			withoutKeybinding: item.getHoverContent(undefined),
		}, {
			withKeybinding: 'New Session (Ctrl+N)',
			withoutKeybinding: 'New Session',
		});
	});

	for (const source of ['sidebar', 'titleBar'] as const) {
		test(`New button in the ${source} opens to the side only on Alt-click`, () => {
			const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
			const commandService = new TestCommandService();
			instantiationService.stub(ICommandService, commandService);
			let primaryRuns = 0;
			const action = disposables.add(new Action(NEW_SESSION_ACTION_ID, 'New', undefined, true, async () => {
				primaryRuns++;
			}));
			const style = observableValue<NewSessionButtonStyle>('newButtonStyle', 'default');
			const item = disposables.add(instantiationService.createInstance(NewSessionActionViewItem, action, source, style));
			const container = document.createElement('div');
			mainWindow.document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			item.render(container);

			const button = container.querySelector<HTMLElement>('.agent-sessions-compact-new-button.monaco-button');
			assert.ok(button);
			const target = resolveOnboardingTarget(mainWindow, 'sessions.newSession.button');
			assert.ok(target?.onDidActivate);
			let activations = 0;
			disposables.add(target.onDidActivate(() => activations++));
			assert.deepStrictEqual({
				buttonCount: container.querySelectorAll('.monaco-button').length,
				dropdown: container.querySelector('.monaco-button-dropdown'),
				popup: button.getAttribute('aria-haspopup'),
				label: button.querySelector('.new-session-button-label')?.textContent,
			}, {
				buttonCount: 1,
				dropdown: null,
				popup: null,
				label: 'New',
			});

			button.click();
			button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true, cancelable: true }));
			button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
			action.enabled = false;
			button.click();
			button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));

			assert.deepStrictEqual({ primaryRuns, commands: commandService.calls, activations }, {
				primaryRuns: 3,
				commands: [{ commandId: NEW_SESSION_ACTION_ID, args: [{ toSide: true }] }],
				activations: 4,
			});

			style.set('lightweightWithKeybindingBackground', undefined);
			assert.deepStrictEqual({
				lightweight: button.classList.contains('lightweight'),
				keybindingBackground: button.classList.contains('lightweight-keybinding-background'),
			}, { lightweight: true, keybindingBackground: true });
			style.set('default', undefined);
			assert.deepStrictEqual({
				lightweight: button.classList.contains('lightweight'),
				keybindingBackground: button.classList.contains('lightweight-keybinding-background'),
			}, { lightweight: false, keybindingBackground: false });
		});
	}

	test('New split button of the sessions header starts a session, to the side with Alt, by mouse and keyboard, and offers the New menu', () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const commandService = new TestCommandService();
		instantiationService.stub(ICommandService, commandService);
		const logged: unknown[] = [];
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: unknown) { logged.push({ eventName, data }); }
		}());
		const contextKeyService = instantiationService.get(IContextKeyService);
		const [newSession, newQuickChat] = [NEW_SESSION_ACTION_ID, 'sessionsView.newQuickChat'].map(id =>
			new MenuItemAction({ id, title: id }, undefined, undefined, undefined, undefined, contextKeyService, commandService));
		const menu = new SubmenuItemAction({ submenu: Menus.SidebarSessionsNew, title: 'New' }, undefined, [newSession, newQuickChat]);
		const style = observableValue<NewSessionButtonStyle>('newButtonStyle', 'default');
		const container = document.createElement('div');
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		// As the sessions header's toolbar shows it
		const actionBar = disposables.add(new ActionBar(container, {
			actionViewItemProvider: (candidate, options) => candidate === menu ? instantiationService.createInstance(NewSessionSplitButtonActionViewItem, menu, newSession, options, style) : undefined,
		}));
		actionBar.push(menu);
		const element = container.querySelector<HTMLElement>('.action-item.new-split-button')!;
		const label = element.querySelector<HTMLElement>('.action-label.filled-label')!;
		const target = resolveOnboardingTarget(mainWindow, 'sessions.newSession.button');
		let activations = 0;
		disposables.add(target!.onDidActivate!(() => activations++));

		label.click();
		label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
		actionBar.focus(0);
		const focused = mainWindow.document.activeElement!;
		focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		focused.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		style.set('lightweightWithKeybindingBackground', undefined);

		assert.deepStrictEqual({
			label: label.textContent,
			hasDropdown: !!element.querySelector('.monaco-dropdown'),
			onboardingTargetIsLabel: target?.element === label,
			commands: commandService.calls,
			logged,
			activations,
			classes: ['lightweight', 'lightweight-keybinding-background'].filter(name => element.classList.contains(name)),
		}, {
			label: 'New',
			hasDropdown: true,
			onboardingTargetIsLabel: true,
			// Click, Alt-click, Enter
			commands: [
				{ commandId: NEW_SESSION_ACTION_ID, args: [] },
				{ commandId: NEW_SESSION_ACTION_ID, args: [{ toSide: true }] },
				{ commandId: NEW_SESSION_ACTION_ID, args: [] },
			],
			logged: Array.from({ length: 3 }, () => ({ eventName: 'vscodeAgents.interaction', data: { button: 'newSession', source: 'sidebar' } })),
			activations: 3,
			classes: ['lightweight', 'lightweight-keybinding-background'],
		});
	});

	test('sessions header shows New as a menu of New Session, New Quick Chat and New Session in Folder, outside rearranging', () => {
		const header = MenuRegistry.getMenuItems(Menus.SidebarSessionsHeader).filter(isISubmenuItem).find(item => item.submenu === Menus.SidebarSessionsNew);
		assert.deepStrictEqual({
			header: header && { group: header.group, order: header.order, when: header.when?.serialize() },
			newSessionInHeader: MenuRegistry.getMenuItems(Menus.SidebarSessionsHeader).filter(isIMenuItem).some(item => item.command.id === NEW_SESSION_ACTION_ID),
			// The ways to start a session; other groups, such as New Workspace..., register with their own contributions
			menu: MenuRegistry.getMenuItems(Menus.SidebarSessionsNew).filter(isIMenuItem).filter(item => item.group === '1_new').sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(item => item.command.id),
		}, {
			header: { group: 'navigation', order: 0, when: SessionsListRearrangeContext.negate().serialize() },
			newSessionInHeader: false,
			menu: [NEW_SESSION_ACTION_ID, 'sessionsView.newQuickChat', 'workbench.action.sessions.newSession.pickFolderQuickPick'],
		});
	});

	test('New button of a chat window\'s title bar starts the session in the window it is in also as its toolbar runs it by the keyboard, once', () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const commandService = new TestCommandService();
		instantiationService.stub(ICommandService, commandService);
		const action = new MenuItemAction({ id: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, title: 'New Session' }, undefined, undefined, undefined, undefined, instantiationService.get(IContextKeyService), commandService);
		const container = document.createElement('div');
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		// As the title bar's toolbar shows it
		const actionBar = disposables.add(new ActionBar(container, {
			actionViewItemProvider: candidate => candidate === action ? instantiationService.createInstance(NewSessionActionViewItem, candidate, 'titleBar', constObservable<NewSessionButtonStyle>('default')) : undefined,
		}));
		actionBar.push(action);
		actionBar.focus(0);
		const focused = mainWindow.document.activeElement!;
		for (const [key, keyCode] of [['Enter', 13], [' ', 32]] as const) {
			focused.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
			focused.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true, cancelable: true }));
		}

		assert.deepStrictEqual({
			focusedIsItem: focused.classList.contains('action-item'),
			commands: commandService.calls,
		}, {
			focusedIsItem: true,
			commands: Array.from({ length: 2 }, () => ({ commandId: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, args: [{ windowId: mainWindow.vscodeWindowId }] })),
		});
	});

	test('New button of a chat window\'s title bar starts the session in the window it is in, also on Alt-click, keys and Ctrl+click, and offers the window\'s key', () => {
		const instantiationService = disposables.add(workbenchInstantiationService(undefined, disposables));
		const commandService = new TestCommandService();
		instantiationService.stub(ICommandService, commandService);
		const keybinding = new USLayoutResolvedKeybinding([new KeyCodeChord(true, false, false, false, KeyCode.KeyN)], OperatingSystem.Windows);
		const lookedUp: string[] = [];
		instantiationService.stub(IKeybindingService, new class extends mock<IKeybindingService>() {
			override readonly onDidUpdateKeybindings = Event.None;
			override lookupKeybinding(commandId: string) {
				lookedUp.push(commandId);
				return commandId === NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID ? keybinding : undefined;
			}
			override lookupKeybindings() { return []; }
		}());
		// As the title bar's menu creates it: without forwarding the arguments it runs with
		const action = new MenuItemAction({ id: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, title: 'New Session' }, undefined, undefined, undefined, undefined, instantiationService.get(IContextKeyService), commandService);
		const item = disposables.add(instantiationService.createInstance(NewSessionActionViewItem, action, 'titleBar', constObservable<NewSessionButtonStyle>('default')));
		const container = document.createElement('div');
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		item.render(container);
		const button = container.querySelector<HTMLElement>('.agent-sessions-compact-new-button.monaco-button')!;

		button.click();
		button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true, cancelable: true }));
		// Activated otherwise than by the button's click, such as by Ctrl+click on macOS, which the item handles as its click
		item.onClick(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));
		// Not while disabled
		const disabled = new MenuItemAction({ id: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, title: 'New Session', precondition: ContextKeyExpr.false() }, undefined, undefined, undefined, undefined, instantiationService.get(IContextKeyService), commandService);
		const disabledItem = disposables.add(instantiationService.createInstance(NewSessionActionViewItem, disabled, 'titleBar', constObservable<NewSessionButtonStyle>('default')));
		disabledItem.render(container);
		disabledItem.onClick(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));

		assert.deepStrictEqual({
			label: button.querySelector('.new-session-button-label')?.textContent,
			ariaLabel: button.getAttribute('aria-label'),
			lookedUp: [...new Set(lookedUp)],
			onboardingTarget: !!resolveOnboardingTarget(mainWindow, 'sessions.newSession.button'),
			commands: commandService.calls,
		}, {
			label: 'New',
			ariaLabel: 'New Session (Control+N)',
			lookedUp: [NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID],
			onboardingTarget: false,
			// Click, Alt-click, Enter, Space and Ctrl+click; not once disabled
			commands: Array.from({ length: 5 }, () => ({ commandId: NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, args: [{ windowId: mainWindow.vscodeWindowId }] })),
		});
	});

	test('New Session prefills a supplied prompt and only inherits available quick-chat targets', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		const { session } = createTestSession('prompted');
		const activeSession = upcastPartial<ITestSessionWithChat>(session);
		const quickChat = upcastPartial<ITestSessionWithChat>({ ...session, sessionId: 'quick-chat' });
		const currentSession = observableValue<ITestSessionWithChat | undefined>('activeSession', activeSession);
		const quickChatRequests: { options: ICreateNewSessionOptions | undefined; preserveNavigation: boolean | undefined }[] = [];
		let openNewSessionCalls = 0;
		let accessorValid = true;
		let targetAvailable = true;
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = currentSession;
			override openQuickChat(options?: ICreateNewSessionOptions, preserveNavigation?: boolean): ReturnType<ISessionsService['openQuickChat']> {
				quickChatRequests.push({ options, preserveNavigation });
				currentSession.set(quickChat, undefined);
				accessorValid = false;
				return quickChat as NonNullable<ReturnType<ISessionsService['openQuickChat']>>;
			}
			override async openNewSession(): Promise<IOpenNewSessionResult> {
				openNewSessionCalls++;
				return { session: quickChat, trustDeclined: false };
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override isQuickChatTargetAvailable(): boolean { return targetAvailable; }
		});
		const queries: string[] = [];
		const viewSessionIds: (string | undefined)[] = [];
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
			getSessionView: session => {
				viewSessionIds.push(typeof session === 'object' ? session.sessionId : session);
				return upcastPartial<SessionView>({
					prefillInput: query => queries.push(query),
				});
			},
		}));

		const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
		assert.ok(command);
		const invocationAccessor: ServicesAccessor = {
			get: <T>(id: ServiceIdentifier<T>): T => {
				if (!accessorValid) {
					throw new Error('Service accessor used after asynchronous invocation');
				}
				return instantiationService.get(id);
			},
		};
		for (const available of [true, false]) {
			targetAvailable = available;
			accessorValid = true;
			currentSession.set(activeSession, undefined);
			await command.handler(invocationAccessor, { prompt: 'Review this change', prefillPrompt: true, noWorkspace: true });
		}

		assert.deepStrictEqual({ quickChatRequests, openNewSessionCalls, viewSessionIds, queries }, {
			quickChatRequests: [
				{ options: { providerId: activeSession.providerId, sessionTypeId: activeSession.sessionType }, preserveNavigation: true },
				{ options: undefined, preserveNavigation: true },
			],
			openNewSessionCalls: 0,
			viewSessionIds: [quickChat.sessionId, quickChat.sessionId],
			queries: ['Review this change', 'Review this change'],
		});
	});

	for (const toSide of [undefined, true]) {
		for (const scenario of [
			{ name: 'workspace', isQuickChat: false, targetAvailable: true },
			{ name: 'unavailable provider', isQuickChat: false, targetAvailable: false },
			{ name: 'quick chat', isQuickChat: true, targetAvailable: true },
		]) {
			test(`New Session preserves ${scenario.name} inheritance with toSide=${toSide}`, async () => {
				const instantiationService = disposables.add(new TestInstantiationService());
				instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
				instantiationService.stub(ICustomViewService, { activeCustomView: constObservable(undefined) });
				instantiationService.stub(IWindowCanvasService, { openNewSession: () => undefined });
				const composerService = disposables.add(new NewSessionComposerService());
				instantiationService.stub(INewSessionComposerService, composerService);
				instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
					override getProvider<T extends ISessionsProvider>(): T | undefined { return undefined; }
				});
				const { session } = createTestSession('active');
				const activeSession = upcastPartial<ITestSessionWithChat>({
					...session,
					isQuickChat: constObservable(scenario.isQuickChat),
				});
				const requests: (IOpenNewSessionOptions | undefined)[] = [];
				instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
					readonly activeSession = constObservable(activeSession);
					override async openNewSession(options?: IOpenNewSessionOptions): Promise<IOpenNewSessionResult> {
						requests.push(options);
						return { session: undefined, trustDeclined: false };
					}
				});
				stubMissingSessionHostsFromSessionsService(instantiationService);
				instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
					override getNewSessionTarget(): undefined { return undefined; }
					override isNewSessionTargetAvailable(): boolean { return scenario.targetAvailable; }
				});

				const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
				assert.ok(command);
				await command.handler(instantiationService, toSide ? { toSide } : undefined);

				assert.deepStrictEqual({ navigationVersion: composerService.userNavigationVersion.get(), requests }, {
					navigationVersion: 1, requests: [{
						folderUri: scenario.isQuickChat ? undefined : session.workspace.get()?.uri,
						toSide,
						...(!scenario.isQuickChat && scenario.targetAvailable ? {
							providerId: session.providerId,
							sessionTypeId: session.sessionType,
						} : {}),
					}]
				});
			});
		}
	}

	for (const toSide of [undefined, true]) {
		for (const pending of [false, true]) {
			test(`New Session preserves container intent across repeated New (pending: ${pending}, toSide: ${toSide})`, async () => {
				const instantiationService = disposables.add(new TestInstantiationService());
				instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
				instantiationService.stub(ICustomViewService, { activeCustomView: constObservable(undefined) });
				instantiationService.stub(IWindowCanvasService, { openNewSession: () => undefined });
				const composerService = disposables.add(new NewSessionComposerService());
				instantiationService.stub(INewSessionComposerService, composerService);
				const sourceAddress = 'wsl:Ubuntu';
				const sourceFolder = toAgentHostUri(URI.file('/home/test/project'), agentHostAuthority(sourceAddress));
				const containerAddress = 'devcontainer:project';
				const containerFolder = URI.from({
					scheme: AGENT_HOST_SCHEME,
					authority: agentHostAuthority(containerAddress),
					path: '/workspaces/project',
				});
				const containerProvider = new class extends mock<IAgentHostSessionsProvider>() {
					override readonly id = `agenthost-${agentHostAuthority(containerAddress)}`;
					override readonly devContainerSourceWorkspace = sourceFolder;
				}();
				const { session } = createTestSession('active');
				const workspace: ISessionWorkspace = {
					uri: containerFolder,
					label: 'project',
					icon: Codicon.remote,
					folders: [{ root: containerFolder, workingDirectory: containerFolder, name: 'project', description: undefined }],
					requiresWorkspaceTrust: false,
					isVirtualWorkspace: false,
				};
				const activeSession = observableValue('activeSession', upcastPartial<ITestSessionWithChat>({
					...session,
					providerId: `agenthost-${agentHostAuthority(containerAddress)}`,
					sessionType: 'copilotcli',
					workspace: constObservable(workspace),
					isQuickChat: constObservable(false),
				}));
				const sourceProviderId = `agenthost-${agentHostAuthority(sourceAddress)}`;
				const requested = new Set<string>();
				const sourceProvider = new class extends mock<IAgentHostSessionsProvider>() {
					override readonly id = sourceProviderId;
					override isDevContainerEnabled(sessionId: string): boolean { return !pending && requested.has(sessionId); }
					override isDevContainerRequested(sessionId: string): boolean { return requested.has(sessionId); }
				}();
				instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
					override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
						const provider: ISessionsProvider | undefined = providerId === sourceProviderId ? sourceProvider : containerProvider;
						return provider as T | undefined;
					}
				});
				const requests: (IOpenNewSessionOptions | undefined)[] = [];
				instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
					readonly activeSession = activeSession;
					override async openNewSession(options?: IOpenNewSessionOptions): Promise<IOpenNewSessionResult> {
						requests.push(options);
						requested.delete(activeSession.get().sessionId);
						const draft = upcastPartial<ITestSessionWithChat>({
							...session,
							sessionId: `draft-${requests.length}`,
							providerId: sourceProviderId,
							sessionType: 'copilotcli',
							workspace: constObservable({
								...workspace,
								uri: sourceFolder,
								folders: [{ root: sourceFolder, workingDirectory: sourceFolder, name: 'project', description: undefined }],
							}),
							isQuickChat: constObservable(false),
						});
						if (options?.requireDevContainer) {
							requested.add(draft.sessionId);
						}
						activeSession.set(draft, undefined);
						return { session: draft, trustDeclined: false };
					}
				});
				stubMissingSessionHostsFromSessionsService(instantiationService);
				instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
					override getNewSessionTarget(): undefined { return undefined; }
					override isNewSessionTargetAvailable(folderUri: URI, options?: ICreateNewSessionOptions): boolean {
						return isEqual(folderUri, sourceFolder)
							&& options?.providerId === `agenthost-${agentHostAuthority(sourceAddress)}`
							&& options.sessionTypeId === activeSession.get().sessionType;
					}
				});

				const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
				assert.ok(command);
				await command.handler(instantiationService, { toSide });
				await command.handler(instantiationService, { toSide });
				requested.clear();
				await command.handler(instantiationService, { toSide });

				const target = {
					folderUri: sourceFolder,
					toSide,
					providerId: `agenthost-${agentHostAuthority(sourceAddress)}`,
					sessionTypeId: activeSession.get().sessionType,
				};
				assert.deepStrictEqual(requests, [
					{ ...target, requireDevContainer: true },
					{ ...target, requireDevContainer: true },
					target,
				]);
			});
		}
	}

	test('New Session leaves an uncreated quick chat and opens the workspace picker', async () => {
		const run = async (toSide: boolean | undefined, noWorkspaceChecked: boolean) => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
			instantiationService.stub(ICustomViewService, { activeCustomView: constObservable(undefined) });
			instantiationService.stub(IWindowCanvasService, { openNewSession: () => undefined });
			const composerService = disposables.add(new NewSessionComposerService());
			instantiationService.stub(INewSessionComposerService, composerService);
			const { session } = createTestSession('quick-chat-draft');
			const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', upcastPartial<ITestSessionWithChat>({
				...session,
				...withCreatedStatus(constObservable(false)),
				isQuickChat: constObservable(true),
			}));
			const events: string[] = [];
			const requests: (IOpenNewSessionOptions | undefined)[] = [];
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				readonly activeSession = activeSession;
				override unsetNewSession(): void {
					events.push('unset');
					activeSession.set(undefined, undefined);
				}
				override async openNewSession(options?: IOpenNewSessionOptions): Promise<IOpenNewSessionResult> {
					events.push('open');
					requests.push(options);
					return { session: undefined, trustDeclined: false };
				}
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() { });
			instantiationService.stub(ISessionsRecentWorkspacesService, upcastPartial<ISessionsRecentWorkspacesService>({
				isNoWorkspaceChecked: () => noWorkspaceChecked,
				clearCheckedWorkspace: () => { events.push('clearNoWorkspace'); },
			}));
			instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
				getSessionView: sessionId => {
					events.push(`view:${sessionId ?? 'empty'}`);
					return upcastPartial<SessionView>({
						focusWorkspacePicker: () => { events.push('focusPicker'); },
					});
				},
			}));

			const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
			assert.ok(command);
			await command.handler(instantiationService, toSide ? { toSide } : undefined);
			return { navigationVersion: composerService.userNavigationVersion.get(), events, requests };
		};

		const primary = {
			checked: { navigationVersion: 1, events: ['clearNoWorkspace', 'unset', 'open', 'view:empty', 'focusPicker'], requests: [undefined] },
			unchecked: { navigationVersion: 1, events: ['unset', 'open', 'view:empty', 'focusPicker'], requests: [undefined] },
		};
		const toSide = { navigationVersion: 1, events: ['open'], requests: [{ folderUri: undefined, toSide: true }] };
		assert.deepStrictEqual({
			primaryChecked: await run(undefined, true),
			primaryUnchecked: await run(undefined, false),
			toSide: await run(true, true),
		}, {
			primaryChecked: primary.checked, primaryUnchecked: primary.unchecked, toSide,
		});
	});

	test('choosing a workspace section cancels older defaults before waiting for its composer', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const composerService = disposables.add(new NewSessionComposerService());
		const opening = new DeferredPromise<IOpenNewSessionResult>();
		const { session } = createTestSession('workspace-section');
		const workspace = session.workspace.get();
		assert.ok(workspace);
		const folder = URI.file('/workspace-section');
		workspace.folders.push({ root: folder, workingDirectory: folder, name: 'workspace-section', description: undefined });
		const selections: { folder: URI; options?: ISelectWorkspaceOptions }[] = [];
		instantiationService.stub(INewSessionComposerService, composerService);
		instantiationService.stub(ISessionsManagementService, {
			getNewSessionTarget: () => undefined,
			isNewSessionTargetAvailable: () => true,
		});
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(undefined),
			gridHost: upcastPartial<ISessionHost>({ session: constObservable(undefined) }),
			focusActiveSession: () => { },
			openNewSession: () => opening.p,
		}));
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
			getSessionView: () => upcastPartial<SessionView>({
				selectWorkspace: (folder, options) => {
					selections.push({ folder, options });
					return 'applied';
				},
			}),
			focusNewSessionSlot: () => { },
		}));
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
		const command = CommandsRegistry.getCommand(NEW_SESSION_FOR_WORKSPACE_ACTION_ID);
		assert.ok(command);
		const request = command.handler(instantiationService, upcastPartial<ISessionSection>({ sessions: [session] }));
		const beforeOpening = { userSelections: composerService.userWorkspaceSelectionVersion.get(), selections: selections.length };
		await opening.complete({ session: undefined, trustDeclined: false });
		await request;
		assert.deepStrictEqual({ beforeOpening, selections }, {
			beforeOpening: { userSelections: 1, selections: 0 },
			selections: [{
				folder,
				options: { providerId: session.providerId, selectionOrigin: WorkspaceSelectionOrigin.User },
			}],
		});
	});

	for (const enabled of [true, false]) {
		test(`a workspace section starts its new session in its workspace, with or without sessions (workspaces enabled: ${enabled})`, async () => {
			const folder = URI.file('/work/api');
			const workspaceFile = URI.file('/workspaces/product.code-workspace');
			const workspace: IRecentSessionWorkspace = { uri: workspaceFile, name: 'Product', folders: [folder, URI.file('/work/web')], owned: true };
			const standalone: IRecentSessionWorkspace = { uri: URI.file('/work/tools'), name: 'tools', folders: [URI.file('/work/tools')], owned: false };
			const missing: IRecentSessionWorkspace = { uri: URI.file('/workspaces/gone.code-workspace'), name: 'gone', folders: [URI.file('/work/gone')], owned: true, missing: true };
			// Another workspace of the same name, which lists under the same label
			const namesake: IRecentSessionWorkspace = { uri: URI.file('/other/product.code-workspace'), name: 'Product', folders: [URI.file('/other/app')], owned: true };
			// A workspace named like the row of sessions without a workspace
			const unknown: IRecentSessionWorkspace = { uri: URI.file('/workspaces/Unknown.code-workspace'), name: 'Unknown', folders: [URI.file('/work/unknown')], owned: true };
			const workspaces = [workspace, standalone, missing, namesake, unknown];
			// The session recorded the workspace's folders as they were when it was created
			const { session } = createTestSession('in-workspace', { providerId: 'local-provider', folders: [folder], workspaceFile, workspaceLabel: 'product' });
			const instantiationService = disposables.add(new TestInstantiationService());
			let opened = 0;
			const selections: string[] = [];
			const picks: string[][] = [];
			const warnings: string[] = [];
			instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
			instantiationService.stub(ILabelService, upcastPartial<ILabelService>({ getUriLabel: uri => uri.path }));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ warn: message => { warnings.push(String(message)); return undefined!; } }));
			instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
				pick: async <T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>) => {
					const resolved = (await items).filter((item): item is T => item.type !== 'separator');
					picks.push(resolved.map(item => `${item.label} ${item.description}`));
					return resolved[1];
				},
			}));
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
				getNewSessionTarget: () => undefined,
				isNewSessionTargetAvailable: () => true,
				resolveWorkspace: () => ({ providerId: 'resolved-provider', workspace: upcastPartial<ISessionWorkspace>({}) }),
			}));
			instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
				enabled: constObservable(enabled),
				getWorkspace: uri => workspaces.find(candidate => isEqual(candidate.uri, uri)),
			}));
			instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
				activeSession: constObservable(undefined),
				gridHost: upcastPartial<ISessionHost>({ session: constObservable(undefined) }),
				focusActiveSession: () => { },
				openNewSession: async () => {
					opened++;
					return { session: undefined, trustDeclined: false };
				},
			}));
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
				getSessionView: () => upcastPartial<SessionView>({
					selectWorkspace: (folder, options) => {
						selections.push(`${options?.providerId} ${folder.path} ${options?.workspaceConfig?.uri.path}`);
						return 'applied';
					},
				}),
				focusNewSessionSlot: () => { },
			}));
			instantiationService.stub(ICommandService, new TestCommandService());
			instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
			const run = (section: Partial<ISessionSection>) => CommandsRegistry.getCommand(NEW_SESSION_FOR_WORKSPACE_ACTION_ID)!.handler(instantiationService, upcastPartial<ISessionSection>(section));

			// With sessions, by its sessions' workspace
			await run({ label: 'product', sessions: [session] });
			// Without sessions, by the workspace the separate Workspaces header lists, or by the one listed under the label otherwise
			await run({ label: 'Product', sessions: [], workspace: { uri: workspaceFile, known: true } });
			await run({ label: 'tools', sessions: [], listedWorkspaces: [standalone.uri] });
			// Of workspaces of the same name, the one the user picks
			await run({ label: 'Product', sessions: [], listedWorkspaces: [workspaceFile, namesake.uri] });
			await run({ label: 'Unknown', sessions: [], listedWorkspaces: [unknown.uri] });
			// A missing workspace, or one the workspaces service no longer has, has nothing to start in, which the user is told
			await run({ label: 'gone', sessions: [], workspace: { uri: missing.uri, known: true } });
			await run({ label: 'removed', sessions: [], listedWorkspaces: [URI.file('/workspaces/removed.code-workspace')] });

			assert.deepStrictEqual({ opened, selections, picks, warnings: warnings.length }, enabled ? {
				opened: 5,
				selections: [
					'local-provider /work/api /workspaces/product.code-workspace',
					'resolved-provider /work/api /workspaces/product.code-workspace',
					'resolved-provider /work/tools /work/tools',
					'resolved-provider /other/app /other/product.code-workspace',
					'resolved-provider /work/unknown /workspaces/Unknown.code-workspace',
				],
				picks: [['Product /workspaces/product.code-workspace', 'Product /other/product.code-workspace']],
				warnings: 2,
			} : {
				opened: 1,
				selections: ['local-provider /work/api undefined'],
				picks: [],
				warnings: 0,
			});
		});
	}

	test('a repository section starts like its most recent session in an available environment, or in a chosen environment', async () => {
		const providers = [
			{ id: 'local-provider', environment: { id: 'local', label: 'This Computer' } },
			{ id: 'cloud-provider', environment: { id: 'cloud', label: 'Cloud' } },
			{ id: 'sandbox-provider', environment: { id: 'cloud', label: 'Cloud' } },
			{ id: 'host-provider', environment: { id: 'host', label: 'My Host', isConnected: constObservable(false) } },
		].map(provider => upcastPartial<ISessionsProvider>(provider));
		const session = (title: string, environment: string, minutesAgo: number) => createTestSession(title, {
			providerId: `${environment}-provider`,
			environment,
			repository: 'microsoft/vscode',
			workspaceResource: URI.file(`/${title}`),
			createdAt: new Date(Date.now() - minutesAgo * 60_000),
		}).session;
		// The newest session runs on a host that is disconnected, so it can't start new sessions.
		// A cloud sandbox session names only its repository URL, which has no checkout to start in.
		const sandbox = createTestSession('sandbox', { providerId: 'sandbox-provider', environment: 'cloud', createdAt: new Date() }).session;
		const sandboxRoot = URI.parse('https://github.com/microsoft/vscode');
		const section = upcastPartial<ISessionSection>({
			repository: { owner: 'microsoft', name: 'vscode' },
			sessions: [
				session('host', 'host', 1), session('older-local', 'local', 4), session('cloud', 'cloud', 3), session('local', 'local', 2),
				{ ...sandbox, workspace: constObservable({ uri: sandboxRoot, label: 'microsoft/vscode', icon: Codicon.repo, folders: [{ root: sandboxRoot, workingDirectory: sandboxRoot, name: 'microsoft/vscode', description: undefined }], requiresWorkspaceTrust: true, isVirtualWorkspace: false }) },
			],
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		const selections: string[] = [];
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(ISessionsManagementService, {
			getNewSessionTarget: () => undefined,
			isNewSessionTargetAvailable: () => true,
		});
		instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
			getProvider: <T extends ISessionsProvider>(providerId: string) => providers.find(provider => provider.id === providerId) as T | undefined,
		}));
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(undefined),
			gridHost: upcastPartial<ISessionHost>({ session: constObservable(undefined) }),
			focusActiveSession: () => { },
			openNewSession: async () => ({ session: undefined, trustDeclined: false }),
		}));
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
			getSessionView: () => upcastPartial<SessionView>({
				selectWorkspace: (folder, options) => {
					selections.push(`${options?.providerId} ${folder.path}`);
					return 'applied';
				},
			}),
			focusNewSessionSlot: () => { },
		}));
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
		const run = (commandId: string, ...args: unknown[]) => CommandsRegistry.getCommand(commandId)!.handler(instantiationService, ...args);

		await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section);
		await run(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, section, 'cloud');
		await run(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, section, 'host');

		assert.deepStrictEqual(selections, ['local-provider /local', 'cloud-provider /cloud']);
	});

	for (const grouping of ['workspace', 'repository', 'environment']) {
		for (const available of [true, false]) {
			test(`${grouping} section only inherits an available creation target (${available})`, async () => {
				const instantiationService = disposables.add(new TestInstantiationService());
				const composerService = disposables.add(new NewSessionComposerService());
				const backendFolder = URI.parse('vscode-agent-host://sandbox/workspaces/repo');
				const { session } = createTestSession('Cloud session', {
					providerId: 'sandbox-backend',
					environment: 'cloud',
					repository: 'owner/repo',
					workspaceResource: backendFolder,
				});
				const creationTarget = { providerId: 'cloud-creator', folderUri: URI.parse('github-remote-file://github/owner/repo/HEAD') };
				const environment = { id: 'cloud', label: 'Cloud' };
				const provider = upcastPartial<ISessionsProvider>({ id: session.providerId, environment });
				const section = upcastPartial<ISessionSection>({
					sessions: [session],
					repository: grouping === 'repository' ? { owner: 'owner', name: 'repo' } : undefined,
					environment: grouping === 'environment' ? environment : undefined,
				});
				const draft = upcastPartial<ITestSessionWithChat>({ sessionId: 'new-draft' });
				const selections: { folder: URI; options?: ISelectWorkspaceOptions }[] = [];
				const sources: { providerId: string; resource: URI }[] = [];
				const focused: (ISession | undefined)[] = [];
				instantiationService.stub(INewSessionComposerService, composerService);
				instantiationService.stub(ISessionsProvidersService, {
					getProvider: <T extends ISessionsProvider>(providerId: string) => providerId === provider.id ? provider as T : undefined,
				});
				instantiationService.stub(ISessionsManagementService, {
					getNewSessionTarget: (providerId, resource) => {
						sources.push({ providerId, resource });
						return providerId === session.providerId && isEqual(resource, session.resource) ? creationTarget : undefined;
					},
					isNewSessionTargetAvailable: (folder, target) => available && isEqual(folder, creationTarget.folderUri) && target?.providerId === creationTarget.providerId,
				});
				instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
					activeSession: constObservable(draft),
					gridHost: upcastPartial<ISessionHost>({ session: constObservable(draft) }),
					openNewSession: async () => ({ session: draft, trustDeclined: false }),
					focusActiveSession: () => { focused.push(draft); },
				}));
				stubMissingSessionHostsFromSessionsService(instantiationService);
				instantiationService.stub(ISessionsPartService, {
					getSessionView: () => upcastPartial<SessionView>({
						selectWorkspace: (folder, options) => {
							selections.push({ folder, options });
							return 'applied';
						},
					}),
				});
				instantiationService.stub(ICommandService, new TestCommandService());
				instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));

				const commands = grouping === 'repository'
					? [NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_ENVIRONMENT_ACTION_ID]
					: [NEW_SESSION_FOR_WORKSPACE_ACTION_ID];
				for (const commandId of commands) {
					await CommandsRegistry.getCommand(commandId)!.handler(instantiationService, section, 'cloud');
				}

				assert.deepStrictEqual({ selections, sources, focused, userSelections: composerService.userWorkspaceSelectionVersion.get() }, {
					selections: commands.map(() => ({
						folder: available ? creationTarget.folderUri : backendFolder,
						options: { providerId: available ? creationTarget.providerId : undefined, selectionOrigin: WorkspaceSelectionOrigin.User },
					})),
					sources: commands.map(() => ({ providerId: session.providerId, resource: session.resource })),
					focused: commands.map(() => draft),
					userSelections: commands.length,
				});
			});
		}
	}

	for (const available of [true, false]) {
		test(`repository URL sections honor an available cloud creation target (${available})`, async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			const repository = { owner: 'owner', name: 'repo' };
			const environment = { id: 'cloud', label: 'Cloud' };
			const { session } = createTestSession('cloud', {
				providerId: 'sandbox-backend',
				environment: environment.id,
				repository: 'owner/repo',
				workspaceResource: URI.parse('https://github.com/owner/repo'),
			});
			const localFolder = URI.file('/repo');
			const local = createTestSession('local', {
				providerId: 'local-provider', repository: 'owner/repo', workspaceResource: localFolder, createdAt: new Date(0),
			}).session;
			const creationTarget = { providerId: 'cloud-creator', folderUri: URI.parse('github-remote-file://github/owner/repo/HEAD') };
			const providers = [
				{ id: session.providerId, environment },
				{ id: local.providerId, environment: { id: 'local', label: 'This Computer' } },
			].map(provider => upcastPartial<ISessionsProvider>(provider));
			const selections: { folder: URI; options?: ISelectWorkspaceOptions }[] = [];
			const environments: string[] = [];
			instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
			instantiationService.stub(ISessionsProvidersService, {
				getProvider: <T extends ISessionsProvider>(providerId: string) => providers.find(provider => provider.id === providerId) as T | undefined,
			});
			instantiationService.stub(ISessionsManagementService, {
				getNewSessionTarget: (providerId, resource) => providerId === session.providerId && isEqual(resource, session.resource) ? creationTarget : undefined,
				isNewSessionTargetAvailable: (folder, target) => available && isEqual(folder, creationTarget.folderUri) && target?.providerId === creationTarget.providerId
					|| isEqual(folder, localFolder) && target?.providerId === local.providerId,
			});
			instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
				activeSession: constObservable(undefined),
				gridHost: upcastPartial<ISessionHost>({ session: constObservable(undefined) }),
				focusActiveSession: () => { },
				openNewSession: async () => ({ session: undefined, trustDeclined: false }),
			}));
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsPartService, {
				getSessionView: () => upcastPartial<SessionView>({
					selectWorkspace: (folder, options) => {
						selections.push({ folder, options });
						return 'applied';
					},
					selectEnvironment: providerId => {
						environments.push(providerId);
						return 'applied';
					},
				}),
			});
			instantiationService.stub(ICommandService, new TestCommandService());
			instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
			const run = (commandId: string, context: Partial<ISessionSection>) =>
				CommandsRegistry.getCommand(commandId)!.handler(instantiationService, upcastPartial<ISessionSection>(context), environment.id);

			await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, { repository, sessions: [session] });
			await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, { repository, sessions: [local, session] });
			await run(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, { repository, sessions: [local, session] });
			await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, { sessions: [session] });
			await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, { environment, sessions: [session] });

			// Without a creation target, the workspace and environment sections still start in their environment.
			assert.deepStrictEqual({ selections, environments }, available
				? {
					selections: Array.from({ length: 5 }, () => ({
						folder: creationTarget.folderUri,
						options: { providerId: creationTarget.providerId, selectionOrigin: WorkspaceSelectionOrigin.User },
					})),
					environments: [],
				}
				: {
					selections: [{
						folder: localFolder,
						options: { providerId: local.providerId, selectionOrigin: WorkspaceSelectionOrigin.User },
					}],
					environments: [session.providerId, session.providerId],
				});
		});
	}

	test('New Session never starts like a session that only names its repository by URL without a creation target, but in its environment', async () => {
		const sandboxRoot = URI.parse('https://github.com/microsoft/vscode');
		const sandbox = (title: string) => {
			const { session } = createTestSession(title, { providerId: 'sandbox-provider', environment: 'cloud' });
			return { ...session, workspace: constObservable({ uri: sandboxRoot, label: 'microsoft/vscode', icon: Codicon.repo, folders: [{ root: sandboxRoot, workingDirectory: sandboxRoot, name: 'microsoft/vscode', description: undefined }], requiresWorkspaceTrust: true, isVirtualWorkspace: false }) };
		};
		const local = createTestSession('local', { providerId: 'local-provider', repository: 'microsoft/vscode', workspaceResource: URI.file('/local') }).session;
		const instantiationService = disposables.add(new TestInstantiationService());
		let opened = 0;
		const selections: string[] = [];
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(ISessionsManagementService, {
			getNewSessionTarget: () => undefined,
			isNewSessionTargetAvailable: () => true,
		});
		instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
			getProvider: <T extends ISessionsProvider>(providerId: string) => upcastPartial<ISessionsProvider>({ id: providerId, environment: { id: providerId === 'local-provider' ? 'local' : 'cloud', label: providerId } }) as T,
		}));
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(undefined),
			gridHost: upcastPartial<ISessionHost>({ session: constObservable(undefined) }),
			focusActiveSession: () => { },
			openNewSession: async () => {
				opened++;
				return { session: undefined, trustDeclined: false };
			},
		}));
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
			getSessionView: () => upcastPartial<SessionView>({
				selectWorkspace: (folder, options) => {
					selections.push(`${options?.providerId} ${folder.toString()}`);
					return 'applied';
				},
				selectEnvironment: providerId => {
					selections.push(`environment of ${providerId}`);
					return 'applied';
				},
			}),
			focusNewSessionSlot: () => { },
		}));
		instantiationService.stub(ICommandService, new TestCommandService());
		instantiationService.stub(ISessionsNavigationService, instantiationService.createInstance(SessionsServiceNavigationService));
		const run = (section: Partial<ISessionSection>) => CommandsRegistry.getCommand(NEW_SESSION_FOR_WORKSPACE_ACTION_ID)!.handler(instantiationService, upcastPartial<ISessionSection>(section));

		// A repository section of only cloud sandbox sessions opens a new session in the composer's own workspace.
		await run({ repository: { owner: 'microsoft', name: 'vscode' }, sessions: [sandbox('sandbox-1'), sandbox('sandbox-2')] });
		// A workspace section starts like its first session that it can start like.
		await run({ sessions: [sandbox('sandbox'), local] });
		// A workspace section of only such sessions, such as those of an extension's host of jobs, starts in their environment.
		await run({ sessions: [sandbox('sandbox-1'), sandbox('sandbox-2')] });
		// An environment section of only such sessions, such as an extension's host of jobs, starts in its environment.
		await run({ environment: { id: 'cloud', label: 'Cloud' }, sessions: [sandbox('sandbox-1'), sandbox('sandbox-2')] });

		assert.deepStrictEqual({ opened, selections }, { opened: 4, selections: ['local-provider file:///local', 'environment of sandbox-provider', 'environment of sandbox-provider'] });
	});

	test('New Session uses the active native canvas for plain invocations and incidental toolbar context', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(ICustomViewService, { activeCustomView: constObservable(undefined) });
		let canvasRequests = 0;
		let sessionRequests = 0;
		let canvasHandlesNewSession = true;
		instantiationService.stub(IWindowCanvasService, {
			activeCanvasId: constObservable('test.inbox'),
			openNewSession: () => {
				if (!canvasHandlesNewSession) {
					return undefined;
				}
				canvasRequests++;
				return Promise.resolve();
			},
		});
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(undefined),
			openNewSession: async () => { sessionRequests++; return { session: undefined, trustDeclined: false }; },
		}));
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
		const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
		assert.ok(command);
		await command.handler(instantiationService);
		await command.handler(instantiationService, {});
		await command.handler(instantiationService, { preserveFocus: true });
		await command.handler(instantiationService, { toSide: false });
		await command.handler(instantiationService, { toSide: true });
		canvasHandlesNewSession = false;
		await command.handler(instantiationService);
		assert.deepStrictEqual({ canvasRequests, sessionRequests }, { canvasRequests: 4, sessionRequests: 2 });
	});

	test('New Session propagates native canvas failures without opening the standard composer', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const error = new Error('Inbox composer unavailable');
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(ICustomViewService, { activeCustomView: constObservable(undefined) });
		instantiationService.stub(IWindowCanvasService, {
			openNewSession: async () => { throw error; },
		});
		const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
		assert.ok(command);
		await assert.rejects(async () => command.handler(instantiationService), error);
	});

	test('New Session keyboard navigation works inside native canvases but leaves ordinary editors alone', () => {
		const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const enabled = [OperatingSystem.Windows, OperatingSystem.Macintosh, OperatingSystem.Linux].map(os => {
			const binding = KeybindingsRegistry.getDefaultKeybindingsForOS(os).find(binding => binding.command === NEW_SESSION_ACTION_ID);
			assert.ok(binding);
			return [
				{ editorAreaFocus: false, activeEditor: '' },
				{ editorAreaFocus: true, activeEditor: WindowCanvasInput.EDITOR_ID },
				{ editorAreaFocus: true, activeEditor: 'workbench.editors.textEditor' },
			].map(focus => {
				for (const [key, value] of Object.entries(focus)) {
					context.createKey(key, value).set(value);
				}
				return context.contextMatchesRules(binding.when ?? undefined);
			});
		});
		assert.deepStrictEqual(enabled, [[true, true, false], [true, true, false], [true, true, false]]);
	});

	test('New Session uses the displayed custom view for plain invocations and incidental toolbar context', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionDraftsService, { stowAndClear: () => undefined });
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		let hosted = 0;
		let opened = 0;
		const descriptor = upcastPartial<ICustomViewDescriptor>({ id: 'inbox', openNewSession: async () => { hosted++; } });
		const activeCustomView = observableValue<ICustomViewDescriptor | undefined>('customView', descriptor);
		instantiationService.stub(ICustomViewService, { activeCustomView });
		instantiationService.stub(IWindowCanvasService, { openNewSession: () => undefined });
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(undefined),
			openNewSession: async () => { opened++; return { session: undefined, trustDeclined: false }; },
		}));
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, {});
		const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID)!;
		await command.handler(instantiationService);
		await command.handler(instantiationService, {});
		await command.handler(instantiationService, { preserveFocus: true });
		await command.handler(instantiationService, { toSide: false });
		await command.handler(instantiationService, { toSide: true });
		activeCustomView.set(undefined, undefined);
		await command.handler(instantiationService);
		assert.deepStrictEqual({ hosted, opened }, { hosted: 4, opened: 2 });
	});

	test('New Session propagates opening failures', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const error = new Error('Opening failed');
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable(undefined);
			override async openNewSession(): Promise<IOpenNewSessionResult> {
				throw error;
			}
		});
		stubMissingSessionHostsFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() { });
		const command = CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID);
		assert.ok(command);
		await assert.rejects(async () => command.handler(instantiationService, { toSide: true }), error);
	});

	test('the Sessions picker, picked in a chat window, opens the session as a tab of that window, beside its active chat to the side; in the main window it opens in the main window', async () => {
		const host = (kind: SessionHostKind, windowId: number, parent?: ISessionHost) => upcastPartial<ISessionHost>({ kind, parent, windowId: constObservable(windowId) });
		const chatWindowHost = host(SessionHostKind.ChatWindow, 7);
		const opened: string[] = [];
		const chatWindow = upcastPartial<IChatWindow>({ windowId: 7, chat: constObservable(URI.parse('test-chat:/in-window')) });
		const chatWindowService = upcastPartial<IChatWindowService>({
			getWindow: windowId => windowId === 7 ? chatWindow : undefined,
			open: async (chat, options) => {
				opened.push(`${chat.path} in ${options?.window?.windowId}${options?.beside ? ` beside ${options.beside.path}` : ''}${options?.preserveFocus ? ' preserving focus' : ''}`);
				return undefined;
			},
		});
		const target = (targetHost: ISessionHost) => ({ host: targetHost, session: undefined, chat: undefined });
		const windows = {
			mainWindow: getSessionsPickerChatWindow(target(host(SessionHostKind.MainWindow, 1)), chatWindowService)?.windowId,
			paneOfMainWindow: getSessionsPickerChatWindow(target(host(SessionHostKind.Pane, 1, host(SessionHostKind.MainWindow, 1))), chatWindowService)?.windowId,
			chatWindow: getSessionsPickerChatWindow(target(chatWindowHost), chatWindowService)?.windowId,
			paneOfChatWindow: getSessionsPickerChatWindow(target(host(SessionHostKind.Pane, 7, chatWindowHost)), chatWindowService)?.windowId,
			noHost: getSessionsPickerChatWindow(undefined, chatWindowService)?.windowId,
		};

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IChatWindowService, chatWindowService);
		instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({ slotPanes: constObservable([]) }));
		instantiationService.stub(IEditorGroupsService, upcastPartial<IEditorGroupsService>({ mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ groups: [] }) }));
		instantiationService.stub(IAgentWorkbenchLayoutService, upcastPartial<IAgentWorkbenchLayoutService>({}));
		instantiationService.stub(ISessionEditorWorkingSetService, new SessionEditorWorkingSetService());
		instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({ getHostOfWindow: () => upcastPartial<ISessionHost>({ kind: SessionHostKind.MainWindow, session: constObservable(undefined), chat: constObservable(undefined) }) }));
		const picked = upcastPartial<ISession>({ sessionId: 'picked', resource: URI.parse('test-session:/picked') });
		await instantiationService.invokeFunction(accessor => openPickedSessionInChatWindow(accessor, picked, chatWindow, { preserveFocus: false, toSide: false }));
		await instantiationService.invokeFunction(accessor => openPickedSessionInChatWindow(accessor, picked, chatWindow, { preserveFocus: true, toSide: true }));

		assert.deepStrictEqual({ windows, opened }, {
			windows: { mainWindow: undefined, paneOfMainWindow: undefined, chatWindow: 7, paneOfChatWindow: 7, noHost: undefined },
			opened: ['/picked in 7', '/picked in 7 beside /in-window preserving focus'],
		});
	});

	test('New Session, picked in the Sessions picker of a chat window, opens a new session of that window: as a tab of its active chat, or beside it to the side, without focus in the background; in the main window it opens in the main window', async () => {
		const opened: string[] = [];
		const chatWindow = upcastPartial<IChatWindow>({ windowId: 7 });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IChatWindowService, upcastPartial<IChatWindowService>({
			openNewChat: async (window, options) => { opened.push(`new chat in ${window.windowId}${options?.beside ? ' beside' : ''}${options?.preserveFocus ? ' preserving focus' : ''}`); },
		}));
		instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({
			openNewSession: async () => {
				opened.push('new session in the main window');
				return { session: undefined, trustDeclined: false } satisfies IOpenNewSessionResult;
			},
			focusActiveSession: () => { opened.push('focus the active session'); },
		}));

		await instantiationService.invokeFunction(accessor => openPickedNewSession(accessor, chatWindow, { preserveFocus: false, toSide: false }));
		await instantiationService.invokeFunction(accessor => openPickedNewSession(accessor, chatWindow, { preserveFocus: true, toSide: true }));
		await instantiationService.invokeFunction(accessor => openPickedNewSession(accessor, undefined, { preserveFocus: true, toSide: true }));

		assert.deepStrictEqual(opened, ['new chat in 7', 'new chat in 7 beside preserving focus', 'new session in the main window', 'focus the active session']);
	});
});
