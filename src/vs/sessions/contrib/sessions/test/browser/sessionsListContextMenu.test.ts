/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { Menu, unthemedMenuStyles } from '../../../../../base/browser/ui/menu/menu.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IAction, Separator, SubmenuAction } from '../../../../../base/common/actions.js';
import { retry, timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../../../base/common/keybindings.js';
import { isDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, transaction } from '../../../../../base/common/observable.js';
import { isWeb, OperatingSystem, OS } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenu, IMenuService, isIMenuItem, MenuId, MenuItemAction, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { AgentHostOpenOnWebAndMobileSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxTaskResource, cloudSandboxTaskWebUrl } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { OPEN_SESSION_ON_WEB_COMMAND_ID } from '../../../../../workbench/contrib/sessions/browser/openOn/sessionOpenOn.contribution.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID, ARCHIVE_SESSION_COMMAND_ID, DELETE_SESSION_GROUP_WITH_UNDO_COMMAND_ID, HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, RENAME_CHAT_COMMAND_ID, RENAME_SESSION_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionsListPromoteNewChatActionContext, SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionGroup, ISessionGroupsService, SessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { AppearanceEditorInput } from '../../../../../workbench/browser/appearanceCustomization/appearanceEditor.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { AppearanceCustomizationSettings } from '../../../../../workbench/browser/appearanceCustomization/appearanceCustomizationModel.js';
import { IWorkbenchEnvironmentService } from '../../../../../workbench/services/environment/common/environmentService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ChatInteractivity, IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionComparison, SessionComparisonParticipantRole } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import type { SessionView } from '../../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { NEW_SESSION_IN_FOCUSED_GROUP_COMMAND_ID, NEW_SESSION_IN_GROUP_ACTION_ID, RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID, RENAME_SESSION_GROUP_ACTION_ID, SessionsGrouping, SessionsListFocusedGroupContext, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionsArchiveActionsContribution } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { SessionInboxSection } from '../../../../../workbench/contrib/sessions/common/sessionInbox.js';
import { InSessionsViewContext, ISessionsViewLocator, SessionsView, SessionsViewGroupingContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { INewSessionComposerService } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { NewChatInSessionsWindowAction } from '../../../../../workbench/contrib/sessions/browser/chat/newSessionAction.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';
import { createListHarness, createSession, createTestSession, TestCommandService, TestSessionsManagementService } from './sessionsListTestUtils.js';
import { ISessionChatMoveTarget, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionMoveRefusedError } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { MOVE_CHAT_TO_SESSION_ACTION_ID, MOVE_SESSION_INTO_SESSION_ACTION_ID, PROMOTE_CHAT_TO_SESSION_ACTION_ID } from '../../browser/sessionsActions.js';
import { NEW_SESSION_ACTION_ID } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { EDIT_SESSION_GROUP_COMMAND_ID, EDIT_SESSION_WORKSPACE_COMMAND_ID, NEW_SESSION_GROUP_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import '../../../chatWindow/browser/openChatInWindow.js';
import { testGridPanes, stubSessionsService } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import '../../browser/views/sessionsViewActions.js';

class TestContextMenuService extends mock<IContextMenuService>() {
	override readonly onDidShowContextMenu = Event.None;
	override readonly onDidHideContextMenu = Event.None;
	delegate: IContextMenuDelegate | undefined;

	override showContextMenu(delegate: IContextMenuDelegate): void {
		this.delegate = delegate;
	}
}

function dispatchContextMenu(target: HTMLElement): void {
	target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
}

function selectRow(target: HTMLElement, additive = false): void {
	const options = { bubbles: true, cancelable: true, button: 0, ctrlKey: additive, metaKey: additive };
	target.dispatchEvent(new MouseEvent('mousedown', options));
	target.dispatchEvent(new MouseEvent('mouseup', options));
	target.dispatchEvent(new MouseEvent('click', options));
}

function snapshotActions(actions: readonly IAction[]): { ids: string[]; disposableIds: string[] } {
	const allActions = actions.flatMap(action => action instanceof SubmenuAction ? [action, ...action.actions] : [action]);
	return {
		ids: allActions.map(action => action.id),
		disposableIds: allActions.filter(isDisposable).map(action => action.id),
	};
}

suite('Sessions list context menus', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());
	const group: ISessionGroup = { id: 'group', name: 'Group', createdAt: 1 };
	const targetGroup: ISessionGroup = { id: 'target', name: 'Target', createdAt: 2 };

	function createList(grouped: boolean, includeExtensionAction: boolean, grouping = SessionsGrouping.Date, sessions = [createSession('Session').session], menuActionsOrComparison: readonly { id: string; run: () => void }[] | boolean = [], showNavigationShortcuts = false, pinnedSessionIds: ReadonlySet<string> = new Set()) {
		const contextMenuService = new TestContextMenuService();
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		let menuDisposed = false;
		let menuContextKeyService: IContextKeyService | undefined;
		const isComparison = typeof menuActionsOrComparison === 'boolean' ? menuActionsOrComparison : false;
		const menuActions = typeof menuActionsOrComparison === 'boolean' ? [] : menuActionsOrComparison;
		const comparisons: readonly ISessionComparison[] = isComparison ? [{
			id: 'comparison',
			groupId: group.id,
			title: 'Comparison',
			createdAt: 1,
			workspace: URI.file('/workspace'),
			prompt: 'Implement',
			participants: sessions.map((session, index) => ({
				id: `attempt-${index}`,
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Agent' },
				sessionResource: session.resource,
			})),
		}] : [];
		const harness = createListHarness(disposables, sessions, {
			groups: [group, targetGroup],
			memberships: grouped ? new Map(sessions.map(session => [session.sessionId, group.id])) : new Map(),
			comparisons,
			pinnedSessionIds,
		});
		// The list reads the setting when it opens a menu, so tests can switch it before opening one
		const configurationService = harness.instantiationService.get(IConfigurationService) as TestConfigurationService;
		const setAppearanceEnabled = (enabled: boolean) => configurationService.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, enabled);
		const commandService = harness.instantiationService.get(ICommandService);
		if (grouping === SessionsGrouping.Inbox) {
			harness.instantiationService.stub(ISessionsListModelService, disposables.add(harness.instantiationService.createInstance(SessionsListModelService)));
		}
		harness.instantiationService.stub(IContextKeyService, contextKeyService);
		harness.instantiationService.stub(IContextMenuService, contextMenuService);
		harness.instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
			override createMenu(id: MenuId, contextKeyServiceOfMenu: IContextKeyService): IMenu {
				menuContextKeyService = contextKeyServiceOfMenu;
				const disposable = toDisposable(() => menuDisposed = true);
				const isItemMenu = id === Menus.SessionItemContextMenu || id === Menus.SessionChatItemContext;
				const extensionAction = new MenuItemAction({
					id: 'extension.action',
					title: 'Extension Action',
					source: { id: 'test.extension', title: 'Test Extension' },
				}, undefined, undefined, undefined, undefined, contextKeyService, commandService);
				const testMenuActions = menuActions.map(action => new class extends MenuItemAction {
					override run(): Promise<void> {
						action.run();
						return Promise.resolve();
					}
				}({
					id: action.id,
					title: 'Test Action',
				}, undefined, undefined, undefined, undefined, contextKeyService, commandService));
				return {
					onDidChange: Event.None,
					getActions: () => {
						// The sessions header's New menu, which empty space offers
						if (id === Menus.SidebarSessionsNew) {
							return [
								['1_new', [new MenuItemAction({ id: NEW_SESSION_ACTION_ID, title: 'New Session' }, undefined, undefined, undefined, undefined, contextKeyService, commandService)]],
								['3_group', [new MenuItemAction({ id: NEW_SESSION_GROUP_COMMAND_ID, title: 'New Group...' }, undefined, undefined, undefined, undefined, contextKeyService, commandService)]],
							];
						}
						const actions = includeExtensionAction ? [...testMenuActions, extensionAction] : testMenuActions;
						return isItemMenu && actions.length ? [['navigation', actions]] : [];
					},
					dispose: () => disposable.dispose(),
				};
			}
		});
		const container = harness.createContainer();
		const navigationContainer = showNavigationShortcuts ? mainWindow.document.createElement('div') : undefined;
		const sessionsHeader = mainWindow.document.createElement('div');
		sessionsHeader.className = 'sessions-list-header';
		sessionsHeader.textContent = 'Sessions';
		const treeContainer = mainWindow.document.createElement('div');
		container.append(...[navigationContainer, sessionsHeader, treeContainer].filter(element => element !== undefined));
		let newSessionFocusCount = 0;
		const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, treeContainer, {
			grouping: () => grouping,
			sorting: () => SessionsSorting.Created,
			showNavigationShortcuts: () => showNavigationShortcuts,
			navigationContainer,
			onSessionOpen: () => { },
			focusNewSessionInput: () => newSessionFocusCount++,
		}));
		list.layout(300, 400);
		return { container, contextMenuService, contextKeyService, list, instantiationService: harness.instantiationService, managementService: harness.managementService, commandService: harness.commandService, deletedGroupIds: harness.deletedGroupIds, menuDisposed: () => menuDisposed, menuContextKeyService: () => menuContextKeyService, newSessionFocusCount: () => newSessionFocusCount, setAppearanceEnabled };
	}

	test('empty area actions are transient non-disposable values', () => {
		const { container, contextMenuService } = createList(false, false);
		const listRows = container.querySelector<HTMLElement>('.monaco-list-rows');
		assert.ok(listRows);

		dispatchContextMenu(listRows);

		assert.deepStrictEqual(snapshotActions(contextMenuService.delegate!.getActions()), {
			ids: [NEW_SESSION_ACTION_ID, 'vs.actions.separator', 'sessions.createGroup'],
			disposableIds: [],
		});
	});

	test('session actions and extension wrappers are transient and menu-scoped', () => {
		for (const grouped of [false, true]) {
			const { container, contextMenuService, menuDisposed } = createList(grouped, true);
			const sessionRow = container.querySelector<HTMLElement>('.session-item');
			assert.ok(sessionRow);

			dispatchContextMenu(sessionRow);
			const snapshot = snapshotActions(contextMenuService.delegate!.getActions());
			contextMenuService.delegate!.onHide?.(false);

			assert.deepStrictEqual({
				grouped,
				...snapshot,
				menuDisposed: menuDisposed(),
			}, {
				grouped,
				ids: grouped
					? ['extension.action', 'vs.actions.separator', 'sessions.addToGroupSubmenu', 'sessions.addToGroup.target', 'sessions.createGroup', 'sessions.removeFromGroup']
					: ['extension.action', 'vs.actions.separator', 'sessions.addToGroupSubmenu', 'sessions.addToGroup.target', 'sessions.addToGroup.group', 'sessions.createGroup'],
				disposableIds: [],
				menuDisposed: true,
			});
		}
	});

	test('the menu of a session, also from the keyboard, does not reach a context menu of the view the list is in; one of empty space does', () => {
		const { container, contextMenuService } = createList(false, true);
		const reachedView: string[] = [];
		const onViewContextMenu = (e: MouseEvent) => reachedView.push((e.target as HTMLElement).classList.contains('session-item') ? 'session' : 'empty');
		container.addEventListener('contextmenu', onViewContextMenu);
		const shown = () => {
			const ids = contextMenuService.delegate?.getActions().map(action => action.id) ?? [];
			contextMenuService.delegate?.onHide?.(false);
			contextMenuService.delegate = undefined;
			return ids;
		};
		const sessionRow = container.querySelector<HTMLElement>('.session-item')!;

		dispatchContextMenu(sessionRow);
		const session = shown();
		selectRow(sessionRow);
		const tree = container.querySelector<HTMLElement>('.monaco-list')!;
		tree.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F10', keyCode: 121, shiftKey: true }));
		tree.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: 'F10', keyCode: 121, shiftKey: true }));
		const keyboard = shown();
		dispatchContextMenu(container.querySelector<HTMLElement>('.monaco-list-rows')!);
		container.removeEventListener('contextmenu', onViewContextMenu);

		assert.deepStrictEqual({ session, keyboard, reachedView }, {
			session: ['extension.action', 'vs.actions.separator', 'sessions.addToGroupSubmenu', 'sessions.createGroup'],
			keyboard: ['extension.action', 'vs.actions.separator', 'sessions.addToGroupSubmenu', 'sessions.createGroup'],
			reachedView: ['empty'],
		});
	});

	test('inbox does not offer unsupported group creation in empty space or category menus', () => {
		const { container, contextMenuService } = createList(false, false, SessionsGrouping.Inbox);
		dispatchContextMenu(container.querySelector<HTMLElement>('.monaco-list-rows')!);
		const empty = contextMenuService.delegate?.getActions().some(action => action.id === 'sessions.createGroup') ?? false;
		dispatchContextMenu(container.querySelector<HTMLElement>('.session-section')!);
		const section = contextMenuService.delegate?.getActions().some(action => action.id === 'sessions.createGroup') ?? false;
		assert.deepStrictEqual({ empty, section }, { empty: false, section: false });
	});

	for (const surface of ['context menu', 'toolbar'] as const) {
		test(`Inbox only acknowledges the explicit Acknowledge action from the ${surface}`, async () => {
			const sessions = [createTestSession('First').session, createTestSession('Second', { createdAt: new Date(1) }).session];
			const harness = createListHarness(disposables, sessions);
			const { instantiationService, store } = harness;
			const model = store.add(instantiationService.createInstance(SessionsListModelService));
			instantiationService.stub(ISessionsListModelService, model);
			const contextKeyService = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			SessionsViewGroupingContext.bindTo(contextKeyService).set(SessionsGrouping.Inbox);
			instantiationService.stub(IContextKeyService, contextKeyService);
			instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			const contextMenuService = new TestContextMenuService();
			instantiationService.stub(IContextMenuService, contextMenuService);
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: () => null }));
			const actionId = 'test.sessionAction';
			store.add(MenuRegistry.appendMenuItem(surface === 'toolbar' ? Menus.SessionItemToolbar : Menus.SessionItemContextMenu, {
				command: { id: actionId, title: 'Test Session Action', icon: Codicon.edit },
				group: surface === 'toolbar' ? 'navigation' : '1_state',
			}));
			const invoked: string[][] = [];
			instantiationService.stub(ICommandService, 'executeCommand', async (id: string, targets: ISession[]) => {
				if (id === actionId) {
					invoked.push(targets.map(session => session.sessionId));
				} else {
					await CommandsRegistry.getCommand(id)!.handler(instantiationService, targets);
				}
			});
			const list = store.add(instantiationService.createInstance(TestSessionsList, harness.createContainer(), {
				grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Created, onSessionOpen: () => { },
			}));
			list.layout(600, 400);
			list.setSelectedItems(sessions.map(session => ({ session: session.resource })));
			await timeout(100);
			const run = async (id: string, label: string) => {
				const row = list.getItemRow({ session: sessions[0].resource })!;
				if (surface === 'context menu') {
					dispatchContextMenu(row);
					const delegate = contextMenuService.delegate!;
					const action = delegate.getActions().find(action => action.id === id)!;
					await delegate.actionRunner!.run(action, delegate.getActionsContext?.());
					delegate.onHide?.(false);
				} else {
					row.querySelector<HTMLElement>(`.session-title-toolbar [aria-label^="${label}"]`)!.click();
					await timeout(0);
				}
			};
			await run(actionId, 'Test Session Action');
			const afterOtherAction = sessions.map(session => model.getInboxState(session)?.kind);
			await run(ACKNOWLEDGE_INBOX_SESSION_COMMAND_ID, 'Acknowledge');
			assert.deepStrictEqual({ invoked, afterOtherAction, acknowledged: sessions.map(session => model.getInboxState(session)?.kind) }, {
				invoked: [sessions.map(session => session.sessionId)], afterOtherAction: [undefined, undefined], acknowledged: ['done', 'done'],
			});
		});

		test(`Inbox pin and unpin preserve triage state from the ${surface}`, async () => {
			const sessions = [createTestSession('First').session, createTestSession('Second', { createdAt: new Date(1) }).session];
			const harness = createListHarness(disposables, sessions);
			const { instantiationService, store } = harness;
			const model = store.add(instantiationService.createInstance(SessionsListModelService));
			instantiationService.stub(ISessionsListModelService, model);
			const contextKeyService = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			SessionsViewGroupingContext.bindTo(contextKeyService).set(SessionsGrouping.Inbox);
			instantiationService.stub(IContextKeyService, contextKeyService);
			instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			const contextMenuService = new TestContextMenuService();
			instantiationService.stub(IContextMenuService, contextMenuService);
			instantiationService.stub(ICommandService, 'executeCommand', async (id: string, targets: ISession[]) => {
				for (const session of targets) {
					if (id === 'sessionsViewPane.pinSession') {
						model.pinSession(session);
					} else if (id === 'sessionsViewPane.unpinSession') {
						model.unpinSession(session);
					}
				}
			});
			const container = harness.createContainer(400, 600);
			const list = store.add(instantiationService.createInstance(TestSessionsList, container, {
				grouping: () => SessionsGrouping.Inbox,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(600, 400);
			const snapshot = () => ({
				states: sessions.map(session => model.getInboxState(session)?.kind),
				pinned: sessions.map(session => model.isSessionPinned(session)),
				sections: list.getTreeSnapshot().flatMap(node => node.type === 'section' ? [[node.id, node.children.flatMap(child => child.type === 'session' ? [child.session.sessionId] : [])]] : []),
			});
			const results = [];
			for (const state of [undefined, 'hold', 'done'] as const) {
				if (state) {
					model.setInboxState(sessions, state);
				}
				list.update();
				if (state) {
					list.setItemCollapsed({ section: state === 'hold' ? SessionInboxSection.OnHold : SessionInboxSection.Acknowledged }, false);
				}
				list.setSelectedItems(sessions.map(session => ({ session: session.resource })));
				await timeout(100);
				for (const pin of [true, false]) {
					const row = list.getItemRow({ session: sessions[0].resource })!;
					if (surface === 'context menu') {
						dispatchContextMenu(row);
						const delegate = contextMenuService.delegate!;
						const action = delegate.getActions().find(action => action.id === `sessionsViewPane.${pin ? 'pinSession' : 'unpinSession'}`)!;
						await delegate.actionRunner!.run(action, delegate.getActionsContext?.());
						delegate.onHide?.(false);
					} else {
						row.querySelector<HTMLElement>(`.session-title-toolbar [aria-label="${pin ? 'Pin' : 'Unpin'}"]`)!.click();
						await timeout(0);
					}
					list.update();
					await timeout(100);
					if (pin) {
						const pinnedRow = list.getItemRow({ session: sessions[0].resource })!;
						dispatchContextMenu(pinnedRow);
						results.push({
							state, ...snapshot(),
							returnToInboxInMenu: contextMenuService.delegate!.getActions().some(action => action.id === 'sessionsViewPane.inboxResume'),
							returnToInboxInToolbar: !!pinnedRow.querySelector('.session-title-toolbar [aria-label="Return to Inbox"]'),
						});
						contextMenuService.delegate!.onHide?.(false);
					} else {
						results.push({ state, ...snapshot() });
					}
				}
			}
			const ids = sessions.map(session => session.sessionId);
			assert.deepStrictEqual(results, [undefined, 'hold', 'done'].flatMap(state => [
				{ state, states: [state, state], pinned: [true, true], sections: [['pinned', ids], [SessionInboxSection.ReadyForYou, []]], returnToInboxInMenu: false, returnToInboxInToolbar: false },
				{ state, states: [state, state], pinned: [false, false], sections: state ? [[SessionInboxSection.ReadyForYou, []], [state === 'hold' ? SessionInboxSection.OnHold : SessionInboxSection.Acknowledged, ids]] : [[SessionInboxSection.ReadyForYou, ids]] },
			]));
		});
	}

	for (const promoteNewChat of [false, true]) {
		test(`Inbox triage actions share a toolbar position with ${promoteNewChat ? 'New Nested Session' : 'Pin'}`, async () => {
			const ready = createTestSession('Ready');
			const acknowledged = createTestSession('Acknowledged');
			for (const item of [ready, acknowledged]) {
				item.capabilities.set({ ...item.capabilities.get(), supportsMultipleChats: true }, undefined);
			}
			const harness = createListHarness(disposables, [ready.session, acknowledged.session]);
			const { instantiationService, store } = harness;
			const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(ChatSessionArchiveActionWordingSettingId, ChatSessionArchiveActionWording.MarkAsDone);
			const model = store.add(instantiationService.createInstance(SessionsListModelService));
			instantiationService.stub(ISessionsListModelService, model);
			model.setInboxState([acknowledged.session], 'done');
			const contextKeyService = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			SessionsViewGroupingContext.bindTo(contextKeyService).set(SessionsGrouping.Inbox);
			SessionsListPromoteNewChatActionContext.bindTo(contextKeyService).set(promoteNewChat);
			instantiationService.stub(IContextKeyService, contextKeyService);
			instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			store.add(instantiationService.createInstance(SessionsArchiveActionsContribution));
			const list = store.add(instantiationService.createInstance(TestSessionsList, harness.createContainer(), {
				grouping: () => SessionsGrouping.Inbox,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(600, 400);
			list.setItemCollapsed({ section: SessionInboxSection.Acknowledged }, false);
			const actions = (session: ISession) => [...list.getItemRow({ session: session.resource })!
				.querySelectorAll('.session-title-toolbar .action-label')].map(action => action.getAttribute('aria-label'));
			const organizeAction = promoteNewChat ? 'New Nested Session' : 'Pin';
			await retry(async () => assert.deepStrictEqual({
				inbox: actions(ready.session),
				acknowledged: actions(acknowledged.session),
			}, {
				inbox: ['Acknowledge: Move to Acknowledged until new activity', organizeAction, 'Mark as Done'],
				acknowledged: ['Return to Inbox', organizeAction, 'Mark as Done'],
			}), 10, 100);
		});
	}

	test('multiselection disables single-session context menu actions', async () => {
		const first = createTestSession('First');
		const second = createTestSession('Second');
		for (const session of [first, second]) {
			session.capabilities.set({ ...session.capabilities.get(), supportsMultipleChats: true, supportsRename: true }, undefined);
		}
		const harness = createListHarness(disposables, [first.session, second.session]);
		const contextKeyService = harness.store.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		harness.instantiationService.stub(IContextKeyService, contextKeyService);
		harness.instantiationService.stub(IMenuService, harness.store.add(harness.instantiationService.createInstance(MenuService)));
		const contextMenuService = new TestContextMenuService();
		harness.instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer();
		const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Date,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(300, 400);
		await timeout(0);

		const rows = container.querySelectorAll<HTMLElement>('.session-item');
		assert.strictEqual(rows.length, 2);
		selectRow(rows[0]);
		selectRow(rows[1], true);
		dispatchContextMenu(rows[1]);

		const actions = contextMenuService.delegate!.getActions();
		assert.deepStrictEqual([
			actions.find(action => action.id === 'sessions.chatCompositeBar.addChat'),
			actions.find(action => action.id === RENAME_SESSION_COMMAND_ID),
		].map(action => ({ id: action?.id, enabled: action?.enabled })), [{
			id: 'sessions.chatCompositeBar.addChat',
			enabled: false,
		}, {
			id: RENAME_SESSION_COMMAND_ID,
			enabled: false,
		}]);
		contextMenuService.delegate!.onHide?.(false);
	});

	test('session menus list open, triage, organize, and manage actions with group membership after Pin', async () => {
		const session = createTestSession('Session');
		session.capabilities.set({ ...session.capabilities.get(), supportsMultipleChats: true, supportsRename: true, supportsDelete: true }, undefined);
		const harness = createListHarness(disposables, [session.session], { groups: [group] });
		const { instantiationService, store } = harness;
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(ChatSessionArchiveActionWordingSettingId, ChatSessionArchiveActionWording.MarkAsDone);
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		store.add(instantiationService.createInstance(SessionsArchiveActionsContribution));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(100);
		const row = container.querySelector<HTMLElement>('.session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const toLabel = (action: IAction) => action instanceof Separator ? '---' : action.label;
		const actions = contextMenuService.delegate!.getActions();
		contextMenuService.delegate!.onHide?.(false);

		assert.deepStrictEqual({
			menu: actions.map(toLabel),
			groupSubmenu: actions.find((action): action is SubmenuAction => action instanceof SubmenuAction && action.label === 'Add to Group')?.actions.map(toLabel),
		}, {
			menu: [
				'Open in',
				'New Nested Session',
				'Open Customizations',
				'---',
				'Mark as Unread',
				'Mark as Done',
				'---',
				'Pin',
				'Add to Group',
				'Create Group',
				'---',
				'Rename...',
				'Delete...',
			],
			groupSubmenu: ['Group'],
		});
	});

	test('Open in offers ordered targets and forwards the clicked session to the editor action', async () => {
		const session = createTestSession('Session').session;
		const harness = createListHarness(disposables, [session]);
		const { instantiationService, store } = harness;
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		const menuService = store.add(instantiationService.createInstance(MenuService));
		const describe = (id: MenuId) => Separator.join(...menuService.getMenuActions(id, contextKeyService)
			.map(([, actions]) => actions)).map(action => action instanceof Separator ? '---' : action.label);
		const command = CommandsRegistry.getCommand('sessions.list.openInEditorWindow')!;
		const chatContext = { session, chat: session.mainChat.get() };
		await instantiationService.invokeFunction(command.handler, [session]);
		await instantiationService.invokeFunction(command.handler, chatContext);
		await instantiationService.invokeFunction(command.handler, [session, session]);

		assert.deepStrictEqual({
			session: describe(Menus.SessionItemOpenIn),
			chat: describe(Menus.SessionChatItemOpenIn),
			multiSelection: menuService.getMenuActions(Menus.SessionItemOpenIn, contextKeyService.createOverlay([['sessionItem.isMultiSelection', true]]))
				.flatMap(([, actions]) => actions.map(action => ({ label: action.label, enabled: action.enabled }))),
			calls: harness.commandService.calls,
		}, {
			session: ['Split View', 'New Window', '---', 'Editor Window'],
			chat: ['Split View', 'New Window', '---', 'Editor Window'],
			multiSelection: [
				{ label: 'Split View', enabled: true },
				{ label: 'New Window', enabled: false },
				{ label: 'Editor Window', enabled: false },
			],
			calls: [
				{ commandId: isWeb ? 'sessions.openInVSCode' : 'agents.openSessionInVSCode', args: [chatContext] },
				{ commandId: isWeb ? 'sessions.openInVSCode' : 'agents.openSessionInVSCode', args: [chatContext] },
			],
		});
	});

	test('Open on offers the web and GitHub Mobile for a session with a web page, and opens it on vscode.dev', async () => {
		const session: ISession = { ...createTestSession('Cloud').session, resource: cloudSandboxTaskResource('task-1'), webUrl: constObservable(cloudSandboxTaskWebUrl('task-1')) };
		const harness = createListHarness(disposables, [session]);
		const { instantiationService, store } = harness;
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(AgentHostOpenOnWebAndMobileSettingId, true);
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		const menuService = store.add(instantiationService.createInstance(MenuService));
		instantiationService.stub(IMenuService, menuService);
		store.add(instantiationService.createInstance(SessionsArchiveActionsContribution));
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, { open: async (resource: URI | string) => { opened.push(resource.toString()); return true; } });
		instantiationService.stub(IProductService, upcastPartial<IProductService>({ quality: 'stable' }));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(0);
		const row = container.querySelector<HTMLElement>('.session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const actions = contextMenuService.delegate!.getActions();
		const openOn = actions.find((action): action is SubmenuAction => action instanceof SubmenuAction && action.label === 'Continue on');
		contextMenuService.delegate!.onHide?.(false);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(OPEN_SESSION_ON_WEB_COMMAND_ID)!.handler, [session]);

		assert.deepStrictEqual({
			navigation: actions.slice(0, actions.findIndex(action => action instanceof Separator)).map(action => action.label),
			openOn: openOn?.actions.map(action => action.label),
			multiSelection: menuService.getMenuActions(Menus.SessionOpenOn, contextKeyService.createOverlay([['sessionItem.isMultiSelection', true]]))
				.flatMap(([, actions]) => actions.map(action => ({ label: action.label, enabled: action.enabled }))),
			opened,
		}, {
			navigation: ['Open in', 'Continue on', 'Open Customizations'],
			openOn: isWeb ? ['Mobile'] : ['Web', 'Mobile'],
			multiSelection: [...isWeb ? [] : [{ label: 'Web', enabled: false }], { label: 'Mobile', enabled: false }],
			opened: ['https://vscode.dev/agents/cloud/task-1'],
		});
	});

	test('session menus offer Hide from Sessions List after Pin for automation sessions the list shows', async () => {
		const session: ISession = { ...createTestSession('Automation').session, isAutomation: constObservable(true) };
		const harness = createListHarness(disposables, [session], { groups: [group], shownAutomationSessionIds: new Set([session.sessionId]) });
		const { instantiationService, store } = harness;
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(ChatSessionArchiveActionWordingSettingId, ChatSessionArchiveActionWording.MarkAsDone);
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IAutomationService, new class extends mock<IAutomationService>() {
			override readonly automations = constObservable([]);
			override readonly runs = constObservable([]);
			override readonly catalogueState = constObservable('ready' as const);
		});
		instantiationService.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override readonly activeCustomView = constObservable(undefined);
		});
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		store.add(instantiationService.createInstance(SessionsArchiveActionsContribution));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(100);
		const row = container.querySelector<HTMLElement>('.session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const actions = contextMenuService.delegate!.getActions();
		contextMenuService.delegate!.onHide?.(false);
		await actions.find(action => action.id === HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID)?.run();

		assert.deepStrictEqual({
			menu: actions.map(action => action instanceof Separator ? '---' : action.label),
			commands: harness.commandService.calls,
		}, {
			menu: [
				'Open in',
				'Open Customizations',
				'---',
				'Mark as Unread',
				'Mark as Done',
				'---',
				'Pin',
				'Hide from Sessions List',
				'Add to Group',
				'Create Group',
				'---',
				'Rename...',
			],
			commands: [{ commandId: HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, args: [[session]] }],
		});
	});

	test('New navigation shortcut runs the existing command and navigation rows have no context menus', async () => {
		const { container, contextMenuService, commandService, newSessionFocusCount } = createList(false, false, SessionsGrouping.Date, [createSession('Session').session], [], true);
		const shortcutRows = Array.from(container.querySelectorAll<HTMLElement>('.session-section-shortcut'));
		const newRow = shortcutRows.find(element => element.querySelector('.session-section-label')?.textContent === 'New Session');
		const customizationsRow = shortcutRows.find(element => element.querySelector('.session-section-label')?.textContent === 'Customizations');
		const sessionsHeader = container.querySelector<HTMLElement>('.sessions-list-header');
		assert.ok(newRow);
		assert.ok(customizationsRow);
		assert.ok(sessionsHeader);

		selectRow(newRow);
		await timeout(0);
		dispatchContextMenu(customizationsRow);
		dispatchContextMenu(sessionsHeader);

		assert.deepStrictEqual({
			commands: (commandService as TestCommandService).calls,
			contextMenu: contextMenuService.delegate,
			newSessionFocusCount: newSessionFocusCount(),
		}, {
			commands: [{ commandId: NEW_SESSION_ACTION_ID, args: [undefined] }],
			contextMenu: undefined,
			newSessionFocusCount: 1,
		});
	});

	test('session and chat rename context menu actions start inline editing', async () => {
		let fallbackRuns = 0;
		const session = createSession('Session').session;
		const sessionRenameAction = {
			id: RENAME_SESSION_COMMAND_ID,
			run: () => fallbackRuns++,
		};
		const sessionList = createList(false, false, SessionsGrouping.Date, [session], [sessionRenameAction]);
		const sessionRow = sessionList.container.querySelector<HTMLElement>('.session-item');
		assert.ok(sessionRow);
		dispatchContextMenu(sessionRow);
		await sessionList.contextMenuService.delegate!.getActions().find(action => action.id === RENAME_SESSION_COMMAND_ID)?.run(undefined);
		sessionList.contextMenuService.delegate!.onHide?.(false);
		const sessionInput = sessionList.container.querySelector<HTMLInputElement>('.session-title-input input')?.value;

		const mainChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/main'),
			updatedAt: constObservable(new Date()),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			isRead: constObservable(true),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const peerChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/peer'),
			workspace: constObservable(undefined),
			title: constObservable('Peer'),
			updatedAt: constObservable(new Date()),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			isRead: constObservable(true),
			capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const chatSession: ISession = {
			...createSession('Session with chat').session,
			chats: constObservable([mainChat, peerChat]),
			mainChat: constObservable(mainChat),
		};
		const chatRenameAction = {
			id: RENAME_CHAT_COMMAND_ID,
			run: () => fallbackRuns++,
		};
		const chatList = createList(false, false, SessionsGrouping.Date, [chatSession], [chatRenameAction]);
		const chatRow = chatList.container.querySelector<HTMLElement>('.session-chat-item');
		assert.ok(chatRow);
		dispatchContextMenu(chatRow);
		const chatRename = chatList.contextMenuService.delegate!.getActions().find(action => action.id === RENAME_CHAT_COMMAND_ID);
		assert.ok(chatRename);
		chatList.managementService.sessions = [{
			...chatSession,
			chats: constObservable([mainChat, peerChat]),
			mainChat: constObservable(mainChat),
		}];
		chatList.list.refresh();
		await chatRename?.run(undefined);
		chatList.contextMenuService.delegate!.onHide?.(false);

		assert.deepStrictEqual({
			sessionInput,
			chatInput: chatList.container.querySelector<HTMLInputElement>('.session-chat-title-input input')?.value,
			fallbackRuns,
		}, {
			sessionInput: 'Session',
			chatInput: 'Peer',
			fallbackRuns: 0,
		});
	});

	test('group header offers only Edit Group before Delete Group', () => {
		const { container, contextMenuService } = createList(true, false);
		const groupHeader = container.querySelector<HTMLElement>('.session-group');
		assert.ok(groupHeader);

		dispatchContextMenu(groupHeader);

		assert.deepStrictEqual(snapshotActions(contextMenuService.delegate!.getActions()), {
			ids: ['sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.editGroupAction', 'sessions.deleteGroupAction'],
			disposableIds: [],
		});
	});

	test('with the appearance setting, Edit Group uses the shared window even when the legacy Group editor is available', async () => {
		const { container, contextMenuService, contextKeyService, commandService, instantiationService } = createList(true, false);
		const openEditor = sinon.stub(instantiationService.get(IEditorService), 'openEditor').resolves(undefined);
		for (const key of [SessionWorkspaceEditorAvailableContext, ChatContextKeys.enabled, SessionWorkspacesEnabledContext]) {
			key.bindTo(contextKeyService).set(true);
		}
		const groupHeader = [...container.querySelectorAll<HTMLElement>('.session-group')]
			.find(header => header.querySelector('.session-section-label')?.textContent === group.name)!;
		dispatchContextMenu(groupHeader);
		const actions = contextMenuService.delegate!.getActions();
		await actions.find(action => action.id === 'sessions.editGroupAction')!.run();
		const input = openEditor.firstCall.args[0];
		assert.ok(input instanceof AppearanceEditorInput);
		disposables.add(input);
		contextMenuService.delegate!.onHide?.(false);
		groupHeader.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));

		assert.deepStrictEqual({
			actions: snapshotActions(actions),
			commands: commandService.calls,
			title: input.options.title,
			opens: openEditor.callCount,
			renaming: !!container.querySelector('.session-group-rename-input'),
		}, {
			actions: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.editGroupAction', 'sessions.deleteGroupAction'],
				disposableIds: [],
			},
			commands: [],
			title: 'Edit Group',
			opens: 1,
			renaming: false,
		});
	});

	test('without the appearance setting, a window with the Workspace editor offers Edit Group', async () => {
		const { container, contextMenuService, contextKeyService, commandService, setAppearanceEnabled } = createList(true, false);
		setAppearanceEnabled(false);
		for (const key of [SessionWorkspaceEditorAvailableContext, ChatContextKeys.enabled, SessionWorkspacesEnabledContext]) {
			key.bindTo(contextKeyService).set(true);
		}
		const groupHeader = [...container.querySelectorAll<HTMLElement>('.session-group')]
			.find(header => header.querySelector('.session-section-label')?.textContent === group.name)!;
		dispatchContextMenu(groupHeader);
		const actions = contextMenuService.delegate!.getActions();
		await actions.find(action => action.id === 'sessions.editGroupAction')!.run();
		contextMenuService.delegate!.onHide?.(false);
		groupHeader.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));

		assert.deepStrictEqual({
			actions: snapshotActions(actions),
			commands: commandService.calls,
		}, {
			actions: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.editGroupAction', 'sessions.deleteGroupAction'],
				disposableIds: [],
			},
			commands: [
				{ commandId: EDIT_SESSION_GROUP_COMMAND_ID, args: [group.id, 'sessionsList'] },
				{ commandId: EDIT_SESSION_GROUP_COMMAND_ID, args: [group.id, 'sessionsList'] },
			],
		});
		contextMenuService.delegate!.onHide?.(false);
	});

	test('double-click edits groups only with appearance customization off and keeps workspace editing', async () => {
		const workspaceUri = URI.file('/workspace.code-workspace');
		const session = createTestSession('Session', { workspaceLabel: 'Workspace', workspaceFile: workspaceUri }).session;
		const harness = createListHarness(disposables, [session], {
			groups: [group],
			workspaces: [{ uri: workspaceUri, name: 'Workspace', folders: [URI.file('/workspace')], owned: true }],
		});
		const { instantiationService, store } = harness;
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }));
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		const context = store.add(new ContextKeyService(configurationService));
		IsSessionsWindowContext.bindTo(context).set(true);
		ChatContextKeys.enabled.bindTo(context).set(true);
		SessionWorkspacesEnabledContext.bindTo(context).set(true);
		SessionWorkspaceEditorAvailableContext.bindTo(context).set(true);
		instantiationService.stub(IContextKeyService, context);
		const openEditor = sinon.stub(instantiationService.get(IEditorService), 'openEditor').resolves(undefined);
		const container = harness.createContainer();
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		const beginRename = sinon.spy(list, 'beginRenameGroup');
		const commands = [];
		for (const enabled of [true, false]) {
			await configurationService.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, enabled);
			harness.commandService.calls.length = 0;
			for (const name of ['Group', 'Workspace']) {
				const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
					.find(element => element.querySelector('.session-section-label')?.textContent === name);
				assert.ok(header);
				header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
			}
			commands.push([...harness.commandService.calls]);
		}
		assert.deepStrictEqual({ commands, editors: openEditor.callCount, renames: beginRename.callCount }, {
			commands: [[
				{ commandId: EDIT_SESSION_WORKSPACE_COMMAND_ID, args: [workspaceUri, 'sessionsList'] },
			], [
				{ commandId: EDIT_SESSION_GROUP_COMMAND_ID, args: [group.id, 'sessionsList'] },
				{ commandId: EDIT_SESSION_WORKSPACE_COMMAND_ID, args: [workspaceUri, 'sessionsList'] },
			]],
			editors: 0,
			renames: 0,
		});
	});

	test('reopening a group menu reflects changes to the appearance setting', () => {
		const { container, contextMenuService, setAppearanceEnabled } = createList(true, false);
		const header = container.querySelector<HTMLElement>('.session-group')!;
		const menu = (enabled: boolean) => {
			setAppearanceEnabled(enabled);
			dispatchContextMenu(header);
			const delegate = contextMenuService.delegate!;
			const ids = delegate.getActions().map(action => action.id).filter(id => [
				'appearanceCustomization.appearance', 'sessions.editGroupAction', 'sessions.changeGroupIcon', 'sessions.changeGroupColor', RENAME_SESSION_GROUP_ACTION_ID,
			].includes(id));
			delegate.onHide?.(false);
			return ids;
		};

		assert.deepStrictEqual([menu(false), menu(true), menu(false)], [
			['sessions.changeGroupIcon', 'sessions.changeGroupColor', RENAME_SESSION_GROUP_ACTION_ID],
			['sessions.editGroupAction'],
			['sessions.changeGroupIcon', 'sessions.changeGroupColor', RENAME_SESSION_GROUP_ACTION_ID],
		]);
	});

	test('without the appearance setting, group and section headers keep their separate icon and color items', () => {
		const snapshot = (grouped: boolean, label: string) => {
			const { container, contextMenuService, setAppearanceEnabled } = createList(grouped, false, SessionsGrouping.Workspace, [createTestSession('Session', { workspaceLabel: 'Workspace' }).session]);
			setAppearanceEnabled(false);
			const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
				.find(element => element.querySelector('.session-section-label')?.textContent === label);
			assert.ok(header, label);
			dispatchContextMenu(header);
			const result = snapshotActions(contextMenuService.delegate!.getActions());
			contextMenuService.delegate!.onHide?.(false);
			return result;
		};

		assert.deepStrictEqual({
			group: snapshot(true, group.name),
			section: snapshot(false, 'Workspace'),
		}, {
			group: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.changeGroupIcon', 'sessions.changeGroupColor', 'sessions.renameGroupAction', 'sessions.deleteGroupAction'],
				disposableIds: [],
			},
			section: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.moveSectionToGroup', 'sessions.moveSectionToGroup.target', 'sessions.moveSectionToGroup.group', 'sessions.createGroup', 'vs.actions.separator', 'sessions.changeGroupIcon', 'sessions.changeGroupColor'],
				disposableIds: [],
			},
		});
	});

	for (const isSessionsWindow of [true, false]) {
		for (const grouped of [true, false]) {
			test(`Edit Group for a ${grouped ? 'group' : 'section'} in the ${isSessionsWindow ? 'Agents' : 'editor'} window saves appearance and resets one property at a time`, async () => {
				const session = createTestSession('Session', { workspaceLabel: 'Workspace' }).session;
				const harness = createListHarness(disposables, [session]);
				const { instantiationService, store } = harness;
				for (const event of ['onDidArchiveSession', 'onWillSendRequest', 'onDidAcceptNewSessionRequest', 'onDidEndNewSessionRequest', 'onDidReplaceNewDraftSession', 'onDidStartSession', 'onDidDiscardNewSession', 'onDidMoveChat'] as const) {
					instantiationService.stub(ISessionsManagementService, event, Event.None);
				}
				const groupsService = store.add(instantiationService.createInstance(SessionGroupsService));
				instantiationService.stub(ISessionGroupsService, groupsService);
				instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow }));
				const telemetry: { name: string | undefined; data: object | undefined }[] = [];
				instantiationService.stub(ITelemetryService, new class extends NullTelemetryServiceShape {
					override publicLog2(name?: string, data?: object): void { telemetry.push({ name, data }); }
				});
				const group = groupsService.createGroup('Builds', grouped ? [session.sessionId] : []);
				const contextMenuService = new TestContextMenuService();
				instantiationService.stub(IContextMenuService, contextMenuService);
				const openEditor = sinon.stub(instantiationService.get(IEditorService), 'openEditor').resolves(undefined);
				const container = harness.createContainer();
				const list = store.add(instantiationService.createInstance(SessionsList, container, {
					grouping: () => SessionsGrouping.Workspace,
					sorting: () => SessionsSorting.Created,
					onSessionOpen: () => { },
				}));
				list.layout(600, 400);
				const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
					.find(element => element.querySelector('.session-section-label')?.textContent === (grouped ? 'Builds' : 'Workspace'))!;
				const beginRename = sinon.spy(list, 'beginRenameGroup');
				header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
				assert.deepStrictEqual({ editors: openEditor.callCount, renames: beginRename.callCount, commands: harness.commandService.calls }, {
					editors: 0, renames: 0, commands: [],
				});
				if (grouped) {
					selectRow(header);
					const tree = container.querySelector<HTMLElement>('.monaco-list')!;
					for (const type of ['keydown', 'keyup']) {
						tree.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'F10', keyCode: 121, shiftKey: true }));
					}
				} else {
					dispatchContextMenu(header);
				}
				const actions = contextMenuService.delegate!.getActions();
				await actions.find(action => action.id === 'sessions.editGroupAction')!.run();
				const input = openEditor.firstCall.args[0];
				assert.ok(input instanceof AppearanceEditorInput);
				disposables.add(input);
				const opened = input.options.appearance;
				const opening = {
					name: opened.name,
					capabilities: opened.capabilities,
					appearance: opened.appearance,
					initialInteractionCount: opened.initialInteractionCount,
				};
				await input.options.save({ name: grouped ? 'Renamed' : 'Ignored rename', icon: 'rocket', color: 'terminal.ansiGreen', submitting: false, canSubmit: true }, true);
				const appearance = () => {
					if (grouped) {
						return { icon: groupsService.getGroup(group.id)?.icon, color: groupsService.getGroup(group.id)?.color };
					}
					const icon = container.querySelector<HTMLElement>('.session-section-icon.codicon-rocket');
					return { icon: icon ? 'rocket' : undefined, color: icon?.style.color || undefined };
				};
				const applied = appearance();
				await input.options.save({ name: 'Renamed', icon: 'rocket', color: undefined, submitting: false, canSubmit: true }, false);
				const colorReset = appearance();
				await input.options.save({ name: 'Renamed', icon: undefined, color: undefined, submitting: false, canSubmit: true }, false);
				const iconReset = appearance();
				const summary = {
					hadChanges: false, changedParts: [], iconKind: 'default', colorKind: 'default', durationMs: 200,
					interactionCount: 1, pointerInteractionCount: 0, keyboardInteractionCount: 0, usedIconFilter: false, usedCustomColor: false,
				} as const;
				opened.onClose(summary);
				opened.onClose({ ...summary, hadChanges: true, changedParts: ['icon'], interactionCount: 2, pointerInteractionCount: 1 });
				contextMenuService.delegate!.onHide?.(false);
				assert.deepStrictEqual({
					opening,
					applied,
					colorReset,
					iconReset,
					sectionRename: !grouped && actions.some(action => action.id === 'sessions.renameGroupAction'),
					group: groupsService.getGroup(group.id)?.name,
					newSession: actions.some(action => action.id === 'sessionsView.newSessionInGroup'),
					lastAction: actions.at(-1)?.id,
					telemetry,
				}, {
					opening: {
						name: grouped ? { value: 'Builds', state: 'editable', emptyValue: 'New Group' } : { value: 'Workspace', state: 'disabled', emptyValue: 'Workspace' },
						capabilities: { name: grouped, customColor: true, emoji: true },
						appearance: { icon: undefined, color: undefined },
						initialInteractionCount: 1,
					},
					applied: { icon: 'rocket', color: grouped ? 'terminal.ansiGreen' : 'var(--session-group-label-foreground, var(--vscode-terminal-ansiGreen))' },
					colorReset: { icon: 'rocket', color: undefined },
					iconReset: { icon: undefined, color: undefined },
					sectionRename: false,
					group: grouped ? 'Renamed' : 'Builds',
					newSession: false,
					lastAction: grouped ? 'sessions.deleteGroupAction' : 'sessions.editGroupAction',
					telemetry: [{
						name: 'appearanceCustomizationApplied',
						data: {
							surface: isSessionsWindow ? grouped ? 'agentsGroup' : 'agentsSection' : grouped ? 'editorGroup' : 'editorSection',
							entryPoint: grouped ? 'keyboardContext' : 'pointerContext',
							durationMs: 200, changedParts: 'icon', iconKind: 'default', colorKind: 'default',
							interactionCount: 2, usedIconFilter: false, usedCustomColor: false, isNewGroup: false,
						},
					}, {
						name: 'appearanceCustomizationDismissed',
						data: {
							surface: isSessionsWindow ? grouped ? 'agentsGroup' : 'agentsSection' : grouped ? 'editorGroup' : 'editorSection',
							entryPoint: grouped ? 'keyboardContext' : 'pointerContext',
							durationMs: 200, hadChanges: true,
						},
					}],
				});
			});
		}
	}

	test('group header Rename... starts inline rename of the group', () => {
		const beginRename = sinon.stub(SessionsList.prototype, 'beginRenameGroup');
		const { container, contextMenuService, setAppearanceEnabled } = createList(true, false);
		setAppearanceEnabled(false);
		const groupHeader = container.querySelector<HTMLElement>('.session-group');
		assert.ok(groupHeader);
		dispatchContextMenu(groupHeader);
		contextMenuService.delegate!.getActions().find(action => action.id === 'sessions.renameGroupAction')!.run();
		contextMenuService.delegate!.onHide?.(false);
		assert.strictEqual(beginRename.callCount, 1);
	});

	function groupShortcutDefaults(os: OperatingSystem): ResolvedKeybindingItem[] {
		return KeybindingsRegistry.getDefaultKeybindingsForOS(os).flatMap(binding => binding.keybinding
			? USLayoutResolvedKeybinding.resolveKeybinding(binding.keybinding, os).map(resolved => new ResolvedKeybindingItem(resolved, binding.command, binding.commandArgs, binding.when ?? undefined, true, null, false))
			: []);
	}

	function createGroupShortcutsList(appearanceEnabled = true, editorAvailable = false) {
		const harness = createListHarness(disposables, [createTestSession('Session', { workspaceLabel: 'Workspace' }).session], { groups: [group, targetGroup] });
		const { instantiationService, store } = harness;
		(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(AppearanceCustomizationSettings.ENABLED, appearanceEnabled);
		const rootContext = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
		IsSessionsWindowContext.bindTo(rootContext).set(true);
		ChatContextKeys.enabled.bindTo(rootContext).set(true);
		SessionWorkspacesEnabledContext.bindTo(rootContext).set(true);
		SessionWorkspaceEditorAvailableContext.bindTo(rootContext).set(editorAvailable);
		const container = harness.createContainer(400, 600);
		const context = store.add(rootContext.createScoped(container));
		InSessionsViewContext.bindTo(context).set(true);
		instantiationService.stub(IContextKeyService, context);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		let resolver = new KeybindingResolver(groupShortcutDefaults(OS), [], () => { });
		instantiationService.stub(IKeybindingService, new class extends MockKeybindingService {
			override lookupKeybinding(id: string, scope = context, enforceContextCheck = false) {
				return resolver.lookupPrimaryKeybinding(id, scope, enforceContextCheck)?.resolvedKeybinding;
			}
		});
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		const view = upcastPartial<SessionsView>({ sessionsControl: list });
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: () => null }));
		instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => view }));
		const header = (name: string) => [...container.querySelectorAll<HTMLElement>('.session-group')].find(element => element.querySelector('.session-section-label')?.textContent === name)!;
		const tree = container.querySelector<HTMLElement>('.monaco-list')!;
		const resolve = (key: number) => {
			const binding = USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(key, OS)!, OS)[0];
			const result = resolver.resolve(rootContext.getContext(mainWindow.document.activeElement), [], binding.getDispatchChords()[0]!);
			return result.kind === ResultKind.KbFound ? result.commandId : undefined;
		};
		return { ...harness, list, container, rootContext, contextMenuService, header, tree, resolve, setBindings: (bindings: ResolvedKeybindingItem[]) => { resolver = new KeybindingResolver(groupShortcutDefaults(OS), bindings, () => { }); } };
	}

	test('the keyboard group menu follows the appearance setting and editor availability', () => {
		const menu = (appearanceEnabled: boolean, editorAvailable: boolean) => {
			const { contextMenuService, header, tree } = createGroupShortcutsList(appearanceEnabled, editorAvailable);
			selectRow(header('Group'));
			tree.focus();
			tree.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F10', keyCode: 121, shiftKey: true }));
			tree.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: 'F10', keyCode: 121, shiftKey: true }));
			const delegate = contextMenuService.delegate!;
			const actions = delegate.getActions().map(action => action.id).filter(id => [
				'appearanceCustomization.appearance', 'sessions.editGroupAction', 'sessions.changeGroupIcon', 'sessions.changeGroupColor', RENAME_SESSION_GROUP_ACTION_ID,
			].includes(id));
			delegate.onHide?.(false);
			return actions;
		};

		assert.deepStrictEqual({
			enabledWithEditor: menu(true, true),
			enabledWithoutEditor: menu(true, false),
			disabledWithEditor: menu(false, true),
			disabledWithoutEditor: menu(false, false),
		}, {
			enabledWithEditor: ['sessions.editGroupAction'],
			enabledWithoutEditor: ['sessions.editGroupAction'],
			disabledWithEditor: ['sessions.editGroupAction'],
			disabledWithoutEditor: ['sessions.changeGroupIcon', 'sessions.changeGroupColor', RENAME_SESSION_GROUP_ACTION_ID],
		});
	});

	for (const os of [OperatingSystem.Windows, OperatingSystem.Macintosh, OperatingSystem.Linux]) {
		test(`group shortcuts preserve other scopes and the window New Session command (${os})`, () => {
			// Registered here unless another suite of the run has
			if (!CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID)) {
				disposables.add(registerAction2(NewChatInSessionsWindowAction));
			}
			const resolver = new KeybindingResolver(groupShortcutDefaults(os), [], () => { });
			const resolveAll = (appearanceEnabled: boolean) => {
				const context = disposables.add(new ContextKeyService(new TestConfigurationService({ [AppearanceCustomizationSettings.ENABLED]: appearanceEnabled })));
				const resolve = (key: number) => {
					const binding = USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(key, os)!, os)[0];
					const result = resolver.resolve(context.getContext(mainWindow.document.documentElement), [], binding.getDispatchChords()[0]!);
					return result.kind === ResultKind.KbFound ? result.commandId : undefined;
				};
				return [
					{},
					{ 'sessionsList.focusedGroup': false },
					{ inputFocus: true },
					{ listFocus: false },
					{ inSessionsView: false },
					{ isSessionsWindow: false },
					{ 'chatIsEnabled': false },
				].map(overrides => {
					for (const [key, value] of Object.entries({ isSessionsWindow: true, chatIsEnabled: true, inSessionsView: true, listFocus: true, inputFocus: false, 'sessionsList.focusedGroup': true, ...overrides })) {
						context.createKey(key, value).set(value);
					}
					return [resolve(KeyMod.CtrlCmd | KeyCode.KeyN), resolve(KeyCode.F2)];
				});
			};
			const enabled = resolveAll(true);
			// Without the appearance setting, a focused group keeps the window's New Session and the session Rename
			const disabled = resolveAll(false);
			assert.deepStrictEqual({
				enabled: enabled.map(([create, rename]) => [create === NEW_SESSION_IN_FOCUSED_GROUP_COMMAND_ID, rename === RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID]),
				enabledFallback: enabled[1][0],
				disabled: disabled[0],
			}, {
				enabled: [[true, true], [false, false], [false, false], [false, false], [false, false], [false, true], [false, true]],
				enabledFallback: NEW_SESSION_ACTION_ID,
				disabled: [NEW_SESSION_ACTION_ID, RENAME_SESSION_COMMAND_ID],
			});
		});
	}

	test('group shortcuts execute against the focused header and menu actions against the clicked header', async () => {
		const { instantiationService, commandService, list, container, header, tree, resolve, contextMenuService } = createGroupShortcutsList();
		const openEditor = sinon.stub(instantiationService.get(IEditorService), 'openEditor').resolves(undefined);
		const calls: string[] = [];
		instantiationService.stub(INewSessionComposerService, upcastPartial<INewSessionComposerService>({ notifyUserNavigation: () => calls.push('navigate') }));
		instantiationService.stub(ISessionsService, 'openNewSession', () => calls.push('open'));
		instantiationService.stub(ISessionsService, 'focusActiveSession', () => calls.push('focus'));
		instantiationService.stub(ISessionGroupsService, 'setPendingNewSessionGroup', (id: string) => calls.push(id));
		const rename = sinon.spy(list, 'beginRenameGroup');
		selectRow(header('Group'));
		tree.focus();
		const focusedGroup = list.getFocusedGroup()?.group.id;
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(resolve(KeyMod.CtrlCmd | KeyCode.KeyN)!)!.handler);
		dispatchContextMenu(header('Target'));
		const newSession = contextMenuService.delegate!.getActions().find(action => action.id === NEW_SESSION_IN_GROUP_ACTION_ID)!;
		await newSession.run();
		const call = commandService.calls.find(call => call.commandId === NEW_SESSION_IN_GROUP_ACTION_ID)!;
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(call.commandId)!.handler, ...call.args);
		await contextMenuService.delegate!.getActions().find(action => action.id === 'sessions.editGroupAction')!.run();
		contextMenuService.delegate!.onHide?.(false);
		const input = openEditor.firstCall.args[0];
		assert.ok(input instanceof AppearanceEditorInput);
		disposables.add(input);
		selectRow(header('Group'));
		tree.focus();
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(resolve(KeyCode.F2)!)!.handler);
		const finalInput = container.querySelector<HTMLInputElement>('.session-group-editing input');
		assert.deepStrictEqual({ focusedGroup, calls, renames: rename.args, editedGroup: input.options.appearance.targetLabel, finalInput: finalInput?.value }, {
			focusedGroup: group.id, calls: ['navigate', 'open', group.id, 'focus', 'navigate', 'open', targetGroup.id, 'focus'],
			renames: [[group.id]], editedGroup: targetGroup.name, finalInput: group.name,
		});
		finalInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
	});

	for (const finish of ['Enter', 'Escape', 'blur'] as const) {
		test(`group rename finished by ${finish} ${finish === 'blur' ? 'leaves focus where it went' : 'returns focus to the group row'}`, () => {
			const { instantiationService, list, container, tree } = createGroupShortcutsList();
			const renames: string[] = [];
			instantiationService.stub(ISessionGroupsService, 'renameGroup', (_id: string, name: string) => renames.push(name));
			const outside = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
			disposables.add(toDisposable(() => outside.remove()));
			list.beginRenameGroup(group.id);
			const input = container.querySelector<HTMLInputElement>('.session-group-editing input')!;
			input.focus();
			input.value = 'Renamed';
			if (finish === 'blur') {
				outside.focus();
				input.dispatchEvent(new FocusEvent('blur'));
			} else {
				input.dispatchEvent(new KeyboardEvent('keydown', { key: finish, keyCode: finish === 'Enter' ? 13 : 27, bubbles: true, cancelable: true }));
			}
			const active = mainWindow.document.activeElement;
			assert.deepStrictEqual({ renames, focusInTree: tree.contains(active), focusOutside: active === outside, focusedGroup: list.getFocusedGroup()?.group.id }, {
				renames: finish === 'Escape' ? [] : ['Renamed'],
				focusInTree: finish !== 'blur',
				focusOutside: finish === 'blur',
				focusedGroup: finish === 'blur' ? undefined : group.id,
			});
		});
	}

	test('without the appearance setting, finishing a group rename does not focus the group row', () => {
		const { instantiationService, list, container } = createGroupShortcutsList(false);
		const renames: string[] = [];
		instantiationService.stub(ISessionGroupsService, 'renameGroup', (_id: string, name: string) => renames.push(name));
		const results = (['Enter', 'Escape'] as const).map(finish => {
			list.beginRenameGroup(group.id);
			const input = container.querySelector<HTMLInputElement>('.session-group-editing input')!;
			input.focus();
			input.value = 'Renamed';
			input.dispatchEvent(new KeyboardEvent('keydown', { key: finish, keyCode: finish === 'Enter' ? 13 : 27, bubbles: true, cancelable: true }));
			return { finish, focusedGroup: list.getFocusedGroup()?.group.id };
		});
		assert.deepStrictEqual({ renames, results }, {
			renames: ['Renamed'],
			results: [
				{ finish: 'Enter', focusedGroup: undefined },
				{ finish: 'Escape', focusedGroup: undefined },
			],
		});
	});

	function groupMenuShortcuts({ container, contextMenuService, header }: ReturnType<typeof createGroupShortcutsList>) {
		dispatchContextMenu(header('Group'));
		const delegate = contextMenuService.delegate!;
		const actions = delegate.getActions().filter(action => action.id === NEW_SESSION_IN_GROUP_ACTION_ID || action.id === RENAME_SESSION_GROUP_ACTION_ID || action.id === 'sessions.editGroupAction');
		const menuContainer = mainWindow.document.createElement('div');
		container.append(menuContainer);
		const menu = disposables.add(new Menu(menuContainer, actions, { getKeyBinding: delegate.getKeyBinding }, unthemedMenuStyles));
		try {
			return [...menuContainer.querySelectorAll('.action-menu-item')].map(row => ({
				label: row.querySelector('.action-label')?.textContent,
				key: row.querySelector('.keybinding')?.textContent ?? '',
			}));
		} finally {
			menu.dispose();
			menuContainer.remove();
			delegate.onHide?.(false);
		}
	}

	test('without the appearance setting, group menu actions show no shortcuts and have no keybindings', () => {
		const actionIds = [NEW_SESSION_IN_GROUP_ACTION_ID, RENAME_SESSION_GROUP_ACTION_ID];
		assert.deepStrictEqual({
			labels: groupMenuShortcuts(createGroupShortcutsList(false)),
			bindings: groupShortcutDefaults(OS).filter(item => actionIds.includes(item.command!)).map(item => item.command),
		}, {
			labels: [{ label: 'New Session', key: '' }, { label: 'Rename...', key: '' }],
			bindings: [],
		});
	});

	test('group menu trailing labels follow resolved remaps, unbindings and context without changing action text', () => {
		const harness = createGroupShortcutsList();
		const { setBindings, resolve, tree, list, rootContext, header } = harness;
		const shortcuts = [NEW_SESSION_IN_FOCUSED_GROUP_COMMAND_ID, RENAME_FOCUSED_SESSION_GROUP_COMMAND_ID];
		const binding = (key: number, command: string, when: ContextKeyExpression = SessionsListFocusedGroupContext) => new ResolvedKeybindingItem(
			USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(key, OS)!, OS)[0], command, undefined, when, false, null, false);
		const unbound = shortcuts.map(id => new ResolvedKeybindingItem(undefined, `-${id}`, undefined, undefined, false, null, false));
		const snapshot = () => groupMenuShortcuts(harness);
		const defaults = snapshot();
		setBindings([...unbound, binding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyY, shortcuts[0]), binding(KeyMod.Alt | KeyCode.KeyR, shortcuts[1])]);
		const remapped = snapshot();
		tree.focus();
		selectRow(header('Target'));
		selectRow(header('Group'));
		assert.deepStrictEqual({
			focused: list.getFocusedGroup()?.group.id,
			context: rootContext.getContext(tree).getValue(SessionsListFocusedGroupContext.key),
			domFocus: mainWindow.document.activeElement === tree,
		}, { focused: group.id, context: true, domFocus: true });
		const remappedCommands = [resolve(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyY), resolve(KeyMod.Alt | KeyCode.KeyR)];
		setBindings(unbound);
		const removed = snapshot();
		setBindings([...unbound, binding(KeyCode.F3, shortcuts[1], ContextKeyExpr.has('inputFocus'))]);
		const elsewhere = snapshot();
		assert.deepStrictEqual({ defaults, remapped, remappedCommands, removed, elsewhere }, {
			defaults: [{ label: 'New Session', key: OS === OperatingSystem.Macintosh ? '⌘N' : 'Ctrl+N' }, { label: 'Edit Group...', key: '' }],
			remapped: [{ label: 'New Session', key: OS === OperatingSystem.Macintosh ? '⇧⌘Y' : 'Ctrl+Shift+Y' }, { label: 'Edit Group...', key: '' }],
			remappedCommands: shortcuts,
			removed: [{ label: 'New Session', key: '' }, { label: 'Edit Group...', key: '' }],
			elsewhere: [{ label: 'New Session', key: '' }, { label: 'Edit Group...', key: '' }],
		});
	});

	test('comparison parents offer group moves while participants retain membership and idle deletion stays last', async () => {
		const session = createSession('Attempt').session;
		const { container, contextMenuService, commandService } = createList(true, true, SessionsGrouping.Date, [session], true);
		const sessionRow = container.querySelector<HTMLElement>('.session-item');
		const groupHeader = container.querySelector<HTMLElement>('.session-comparison-group');
		assert.ok(sessionRow);
		assert.ok(groupHeader);

		dispatchContextMenu(sessionRow);
		const sessionActions = snapshotActions(contextMenuService.delegate!.getActions());
		contextMenuService.delegate!.onHide?.(false);
		dispatchContextMenu(groupHeader);
		const groupMenuActions = contextMenuService.delegate!.getActions();
		const groupActions = snapshotActions(groupMenuActions);
		await groupMenuActions.at(-1)?.run();

		assert.deepStrictEqual({ sessionActions, groupActions, deletedGroups: commandService.calls.filter(call => call.commandId === DELETE_SESSION_GROUP_WITH_UNDO_COMMAND_ID).map(call => call.args) }, {
			sessionActions: {
				ids: ['extension.action'],
				disposableIds: [],
			},
			groupActions: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.moveComparisonToGroup', 'sessions.moveComparisonToGroup.target', 'vs.actions.separator', 'sessions.deleteGroupAction'],
				disposableIds: [],
			},
			deletedGroups: [[group.id]],
		});
	});

	test('double-clicking a comparison header does not edit its group in either mode', () => {
		const results = [true, false].map(enabled => {
			const { container, contextKeyService, commandService, setAppearanceEnabled } = createList(true, false, SessionsGrouping.Date, [createSession('Attempt').session], true);
			setAppearanceEnabled(enabled);
			for (const key of [SessionWorkspaceEditorAvailableContext, ChatContextKeys.enabled, SessionWorkspacesEnabledContext]) {
				key.bindTo(contextKeyService).set(true);
			}
			const header = container.querySelector<HTMLElement>('.session-comparison-group')!;
			header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
			return { commands: commandService.calls, editing: !!container.querySelector('.session-group-editing input') };
		});
		assert.deepStrictEqual(results, [
			{ commands: [], editing: false },
			{ commands: [], editing: false },
		]);
	});

	test('nested groups offer Create Subgroup, nest groups created from their sessions, and are listed by path', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release work', createdAt: 3 };
		const hotfixes: ISessionGroup = { id: 'hotfixes', name: 'Hotfixes', createdAt: 4, parentId: 'release' };
		const urgent: ISessionGroup = { id: 'urgent', name: 'Urgent', createdAt: 5, parentId: 'hotfixes' };
		const triage: ISessionGroup = { id: 'triage', name: 'Triage', createdAt: 2 };
		const fix = createTestSession('Fix login').session;
		const loose = createTestSession('Loose').session;
		const harness = createListHarness(disposables, [fix, loose], {
			groups: [release, hotfixes, urgent, triage],
			memberships: new Map([[fix.sessionId, hotfixes.id]]),
		});
		const contextMenuService = new TestContextMenuService();
		harness.instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer();
		const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(600, 400);
		const menuOf = (label: string) => {
			const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
				.find(candidate => (candidate.querySelector('.session-section-label') ?? candidate.querySelector('.session-title'))?.textContent === label);
			assert.ok(row, `Expected a row for "${label}"`);
			dispatchContextMenu(row);
			const actions = contextMenuService.delegate!.getActions();
			contextMenuService.delegate!.onHide?.(false);
			return actions;
		};

		const groupMenu = menuOf('Hotfixes');
		await groupMenu.find(action => action.id === 'sessions.createSubgroup')?.run();
		const sessionMenu = menuOf('Fix login');
		const moveToGroup = sessionMenu.find((action): action is SubmenuAction => action instanceof SubmenuAction);
		await sessionMenu.find(action => action.id === 'sessions.createGroup')?.run();
		await menuOf('Loose').find(action => action.id === 'sessions.createGroup')?.run();

		assert.deepStrictEqual({
			groupMenu: groupMenu.map(action => action.id),
			moveToGroup: { label: moveToGroup?.label, targets: moveToGroup?.actions.map(action => action.label) },
			created: harness.createdGroups,
		}, {
			groupMenu: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.editGroupAction', 'sessions.deleteGroupAction'],
			moveToGroup: { label: 'Move to Group', targets: ['Release work', 'Release work › Hotfixes › Urgent', 'Triage'] },
			created: [
				{ name: 'New Group', sessionIds: [], parentId: hotfixes.id },
				{ name: 'New Group', sessionIds: [fix.sessionId], parentId: hotfixes.id },
				{ name: 'New Group', sessionIds: [loose.sessionId], parentId: undefined },
			],
		});
	});

	test('comparison groups with hidden input waits do not expose Delete Group', () => {
		const completed = createTestSession('Completed attempt').session;
		const waiting = createTestSession('Waiting attempt', { status: SessionStatus.NeedsInput }).session;
		const { container, contextMenuService } = createList(true, false, SessionsGrouping.Date, [completed, waiting], true, false, new Set([waiting.sessionId]));
		const groupHeader = container.querySelector<HTMLElement>('.session-comparison-group');
		assert.ok(groupHeader);

		dispatchContextMenu(groupHeader);

		assert.deepStrictEqual(snapshotActions(contextMenuService.delegate!.getActions()), {
			ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.moveComparisonToGroup', 'sessions.moveComparisonToGroup.target'],
			disposableIds: [],
		});
	});

	test('External menus offer Import before Mark as Done without New Chat', async () => {
		const external = createTestSession('External', { isExternal: true });
		const second = createTestSession('Second external', { isExternal: true }).session;
		const regular = createTestSession('Regular').session;
		external.capabilities.set({ ...external.capabilities.get(), supportsMultipleChats: true, supportsImport: true }, undefined);
		const harness = createListHarness(disposables, [external.session, second, regular]);
		const { instantiationService, store, commandService, managementService } = harness;
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(ChatSessionArchiveActionWordingSettingId, ChatSessionArchiveActionWording.MarkAsDone);
		await configurationService.setUserConfiguration(SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING, true);
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		SessionsListPromoteNewChatActionContext.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm() { return { confirmed: true }; }
		}());
		instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
			override getViewWithId() { return null; }
		}());
		store.add(instantiationService.createInstance(SessionsArchiveActionsContribution));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(100);
		const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
			.find(element => element.querySelector('.session-section-label')?.textContent === 'External');
		assert.ok(header);
		dispatchContextMenu(header);
		const sectionActions = contextMenuService.delegate!.getActions();
		const configure = sectionActions.find(action => action instanceof SubmenuAction);
		const markAllDone = sectionActions.find(action => action.id === 'sessionsView.sectionArchive');
		assert.ok(markAllDone);
		await markAllDone.run();
		const call = commandService.calls.find(call => call.commandId === markAllDone.id);
		assert.ok(call);
		const command = CommandsRegistry.getCommand(call.commandId);
		assert.ok(command);
		await instantiationService.invokeFunction(command.handler, ...call.args);

		const row = [...container.querySelectorAll<HTMLElement>('.session-item')]
			.find(element => element.querySelector('.session-title')?.textContent === 'External');
		assert.ok(row);
		dispatchContextMenu(row);
		const rowActions = contextMenuService.delegate!.getActions();
		const toolbarLabels = [...row.querySelectorAll('.session-title-toolbar .action-label')].map(action => action.getAttribute('aria-label'));
		const importAction = rowActions.find(action => action.id === 'sessionsViewPane.importSession');
		assert.ok(importAction);
		await importAction.run();
		const importCall = commandService.calls.find(call => call.commandId === importAction.id);
		assert.ok(importCall);
		const importCommand = CommandsRegistry.getCommand(importCall.commandId);
		assert.ok(importCommand);
		await instantiationService.invokeFunction(importCommand.handler, ...importCall.args);
		await instantiationService.invokeFunction(importCommand.handler, [external.session, second, regular]);

		assert.deepStrictEqual({
			configure: configure?.label,
			options: configure instanceof SubmenuAction ? configure.actions.map(action => action instanceof Separator ? 'separator' : action.label) : [],
			archived: managementService.archived.map(session => session.sessionId).sort(),
			newRowAction: rowActions.some(action => action.id === 'sessions.chatCompositeBar.addChat'),
			rowDone: rowActions.find(action => action.id === ARCHIVE_SESSION_COMMAND_ID)?.label,
			imported: managementService.imported.map(session => session.sessionId),
			toolbarLabels,
		}, {
			configure: 'Configure External Sessions',
			options: ['None', 'Recent', 'Last 24 Hours', 'Last 7 Days', 'Last 30 Days', 'separator', 'Show in External Section'],
			archived: ['External', 'Second external'],
			newRowAction: false,
			rowDone: 'Mark as Done',
			imported: ['External', 'External'],
			toolbarLabels: ['Import', 'Mark as Done'],
		});
		contextMenuService.delegate!.onHide?.(false);
		const importVisibility = [];
		for (const variant of ['owned', 'unsupported', 'disabled', 'archived', 'external']) {
			transaction(tx => {
				external.isExternal.set(variant !== 'owned', tx);
				external.capabilities.set({ ...external.capabilities.get(), supportsImport: variant !== 'unsupported' }, tx);
				external.isArchived.set(variant === 'archived', tx);
			});
			ChatContextKeys.enabled.bindTo(contextKeyService).set(variant !== 'disabled');
			await timeout(100);
			const updatedRow = [...container.querySelectorAll<HTMLElement>('.session-item')]
				.find(element => element.querySelector('.session-title')?.textContent === 'External');
			importVisibility.push(!!updatedRow?.querySelector('[aria-label="Import"]'));
		}
		assert.deepStrictEqual(importVisibility, [false, false, false, false, true]);
	});

	test('Delete is enabled and executes for external sandbox sessions, including multi-selection', async () => {
		const sandbox = createTestSession('Offline sandbox', { isExternal: true });
		const second = createTestSession('Second sandbox', { isExternal: true });
		for (const session of [sandbox, second]) {
			session.capabilities.set({ ...session.capabilities.get(), supportsDelete: true }, undefined);
		}
		const harness = createListHarness(disposables, [sandbox.session, second.session]);
		const { instantiationService, store, commandService, managementService } = harness;
		const contextKeyService = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm() { return { confirmed: true }; }
		}());
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(100);
		const rows = [sandbox, second].map(session => {
			const row = [...container.querySelectorAll<HTMLElement>('.session-item')]
				.find(element => element.querySelector('.session-title')?.textContent === session.session.title.get());
			assert.ok(row);
			return row;
		});
		selectRow(rows[0]);
		selectRow(rows[1], true);
		dispatchContextMenu(rows[0]);
		const action = contextMenuService.delegate!.getActions().find(action => action.id === 'sessionsViewPane.deleteSession');
		assert.ok(action);
		await action.run();
		const call = commandService.calls.find(call => call.commandId === action.id)!;
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(call.commandId)!.handler, ...call.args);
		assert.deepStrictEqual({
			enabled: action.enabled,
			deleted: managementService.deleted.map(session => session.sessionId).sort(),
		}, { enabled: true, deleted: ['Offline sandbox', 'Second sandbox'] });
		contextMenuService.delegate!.onHide?.(false);

	});

	test('parent session context menu offers marking unread nested sessions as read', async () => {
		const parentTestSession = createTestSession('Parent');
		parentTestSession.capabilities.set({ ...parentTestSession.capabilities.get(), supportsIndependentChatReadState: true }, undefined);
		const parent = parentTestSession.session;
		const nested = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/nested'),
			workspace: constObservable(undefined),
			title: constObservable('Nested'),
			updatedAt: constObservable(new Date()),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			isRead: constObservable(false),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const session: ISession = {
			...parent,
			chats: constObservable([parent.mainChat.get(), nested]),
		};
		const harness = createListHarness(disposables, [session]);
		const { instantiationService, store } = harness;
		const contextKeyService = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const contextMenuService = new TestContextMenuService();
		instantiationService.stub(IContextMenuService, contextMenuService);
		const container = harness.createContainer(400, 500);
		const list = store.add(instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(500, 400);
		await timeout(100);
		const row = container.querySelector<HTMLElement>('.session-item');
		assert.ok(row);

		dispatchContextMenu(row);

		assert.strictEqual(
			contextMenuService.delegate!.getActions().find(action => action.id === 'sessionsViewPane.markAllNestedRead')?.label,
			'Mark Nested Sessions as Read',
		);
		contextMenuService.delegate!.onHide?.(false);
	});

	test('workspace and custom-group headers mark all unfiltered unread sessions as read', async () => {
		for (const grouped of [false, true]) {
			const visible = createTestSession('Visible', { workspaceLabel: 'Workspace', isRead: false }).session;
			const filtered = createTestSession('Filtered', { workspaceLabel: 'Workspace', harness: 'claude', isRead: false }).session;
			const read = createTestSession('Read', { workspaceLabel: 'Workspace', isRead: true }).session;
			const archived = createTestSession('Archived', { workspaceLabel: 'Workspace', isArchived: true, isRead: false }).session;
			const { container, contextMenuService, managementService, list } = createList(grouped, false, SessionsGrouping.Workspace, [visible, filtered, read, archived]);
			list.filters.setExcluded({ kind: 'harness', id: 'claude' }, true);
			const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
				.find(element => element.querySelector('.session-section-label')?.textContent === (grouped ? group.name : 'Workspace'));
			assert.ok(header);

			dispatchContextMenu(header);
			const actions = contextMenuService.delegate!.getActions();
			await actions[0].run();

			assert.deepStrictEqual({
				grouped,
				actions: snapshotActions(actions),
				readSessions: managementService.readSessions.map(session => session.title.get()),
			}, {
				grouped,
				actions: {
					ids: grouped
						? ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.createSubgroup', 'vs.actions.separator', 'sessions.editGroupAction', 'sessions.deleteGroupAction']
						: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.pinHeader', 'sessions.moveSectionToGroup', 'sessions.moveSectionToGroup.target', 'sessions.moveSectionToGroup.group', 'sessions.createGroup', 'vs.actions.separator', 'sessions.editGroupAction'],
					disposableIds: [],
				},
				readSessions: ['Visible', 'Filtered'],
			});
		}
	});

	test('Date section headers mark only their own unread sessions as read', async () => {
		const recentUnread = createTestSession('Recent unread', { isRead: false }).session;
		const recentRead = createTestSession('Recent read').session;
		const olderUnread = createTestSession('Older unread', { isRead: false, createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) }).session;
		const { container, contextMenuService, managementService } = createList(false, false, SessionsGrouping.Date, [recentUnread, recentRead, olderUnread]);
		const header = [...container.querySelectorAll<HTMLElement>('.session-section')]
			.find(element => element.querySelector('.session-section-label')?.textContent === 'Recent');
		assert.ok(header);

		dispatchContextMenu(header);
		const actions = contextMenuService.delegate!.getActions();
		await actions[0].run();

		assert.deepStrictEqual({
			actions: snapshotActions(actions),
			readSessions: managementService.readSessions.map(session => session.title.get()),
		}, {
			actions: {
				ids: ['sessionsViewPane.markAllInSectionRead', 'vs.actions.separator', 'sessions.createGroup'],
				disposableIds: [],
			},
			readSessions: ['Recent unread'],
		});
	});

	test('a nested session\'s context menu knows whether the chat can move, for Move to New Session', () => {
		const chat = (title: string) => upcastPartial<IChat>({
			resource: URI.parse(`test-chat:/${title}`),
			workspace: constObservable(undefined),
			title: constObservable(title),
			updatedAt: constObservable(new Date()),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			isRead: constObservable(true),
			capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const [main, movable, fixed] = [chat('Main'), chat('Movable'), chat('Fixed')];
		const session: ISession = { ...createSession('Session').session, chats: constObservable([main, movable, fixed]), mainChat: constObservable(main) };
		const list = createList(false, false, SessionsGrouping.Date, [session], [{ id: 'test.action', run: () => { } }]);
		list.managementService.canMoveChat = (_session, candidate) => candidate === movable;
		const canMove = (title: string) => {
			const row = [...list.container.querySelectorAll<HTMLElement>('.session-chat-item')].find(item => item.querySelector('.session-chat-title')?.textContent === title)!;
			dispatchContextMenu(row);
			list.contextMenuService.delegate?.onHide?.(false);
			return list.menuContextKeyService()?.getContextKeyValue('sessionChatItem.canMove');
		};

		assert.deepStrictEqual({ movable: canMove('Movable'), fixed: canMove('Fixed') }, { movable: true, fixed: false });
	});

	test('the Move to Session... commands show on a nested session and on a session, only when moving is enabled and there is a destination', () => {
		const item = (menu: MenuId, id: string) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(candidate => candidate.command.id === id);
		const describe = (menu: MenuId, id: string, enabled: Record<string, unknown>, destinationKey: string) => {
			const found = item(menu, id);
			const shownWhen = (values: Record<string, unknown>) => !!found?.when?.evaluate({ getValue: <T>(key: string) => values[key] as T });
			return {
				title: found && (typeof found.command.title === 'string' ? found.command.title : found.command.title.value),
				group: found?.group,
				order: found?.order,
				enabled: shownWhen(enabled),
				settingOff: shownWhen({ ...enabled, 'config.chat.agentHost.moveChats.enabled': false }),
				aiDisabled: shownWhen({ ...enabled, [ChatContextKeys.enabled.key]: false }),
				noDestination: shownWhen({ ...enabled, [destinationKey]: false }),
			};
		};
		const base = { 'config.chat.agentHost.moveChats.enabled': true, [ChatContextKeys.enabled.key]: true };

		assert.deepStrictEqual({
			chat: describe(Menus.SessionChatItemContext, MOVE_CHAT_TO_SESSION_ACTION_ID, { ...base, 'sessionChatItem.canMove': true, 'sessionChatItem.hasMoveDestination': true }, 'sessionChatItem.hasMoveDestination'),
			session: { ...describe(MenuId.SessionItemContextMenu, MOVE_SESSION_INTO_SESSION_ACTION_ID, { ...base, 'sessionItem.hasMoveDestination': true }, 'sessionItem.hasMoveDestination'), multiSelection: { shown: !!item(MenuId.SessionItemContextMenu, MOVE_SESSION_INTO_SESSION_ACTION_ID)?.when?.evaluate({ getValue: <T>(key: string) => ({ ...base, 'sessionItem.hasMoveDestination': true, 'sessionItem.isMultiSelection': true } as Record<string, unknown>)[key] as T }), enabled: !!item(MenuId.SessionItemContextMenu, MOVE_SESSION_INTO_SESSION_ACTION_ID)?.command.precondition?.evaluate({ getValue: <T>(key: string) => ({ 'sessionItem.isMultiSelection': true } as Record<string, unknown>)[key] as T }) } },
		}, {
			chat: { title: 'Move to Session...', group: '2_organize', order: 3, enabled: true, settingOff: false, aiDisabled: false, noDestination: false },
			session: { title: 'Move to Session...', group: '2_organize', order: 3, enabled: true, settingOff: false, aiDisabled: false, noDestination: false, multiSelection: { shown: true, enabled: false } },
		});
	});

	test('a nested session\'s context menu knows whether another session can take it', () => {
		const chat = (title: string) => upcastPartial<IChat>({
			resource: URI.parse(`test-chat:/${title}`),
			workspace: constObservable(undefined),
			title: constObservable(title),
			updatedAt: constObservable(new Date()),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			isRead: constObservable(true),
			capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const [main, nested] = [chat('Main'), chat('Nested')];
		const own: ISession = { ...createSession('Own').session, chats: constObservable([main, nested]), mainChat: constObservable(main) };
		const other = createSession('Other').session;
		const hasDestination = (sessions: ISession[]) => {
			const list = createList(false, false, SessionsGrouping.Date, sessions, [{ id: 'test.action', run: () => { } }]);
			list.managementService.canMoveChat = () => true;
			const row = [...list.container.querySelectorAll<HTMLElement>('.session-chat-item')].find(item => item.querySelector('.session-chat-title')?.textContent === 'Nested')!;
			dispatchContextMenu(row);
			list.contextMenuService.delegate?.onHide?.(false);
			return list.menuContextKeyService()?.getContextKeyValue('sessionChatItem.hasMoveDestination');
		};

		assert.deepStrictEqual({ withOther: hasDestination([own, { ...other, capabilities: constObservable({ ...other.capabilities.get(), supportsMultipleChats: true }) }]), alone: hasDestination([own]) }, { withOther: true, alone: false });
	});

	test('Move to New Session moves a nested session into a new session without a dialog, explaining a refusal', async () => {
		const item = MenuRegistry.getMenuItems(Menus.SessionChatItemContext).filter(isIMenuItem).find(candidate => candidate.command.id === PROMOTE_CHAT_TO_SESSION_ACTION_ID);
		const shownWhen = (values: Record<string, unknown>) => !!item?.when?.evaluate({ getValue: <T>(key: string) => values[key] as T });
		const enabled = { 'config.chat.agentHost.moveChats.enabled': true, [ChatContextKeys.enabled.key]: true, 'sessionChatItem.canMove': true };

		const main = upcastPartial<IChat>({ resource: URI.parse('test-chat:/main'), title: constObservable('Main') });
		const peer = upcastPartial<IChat>({ resource: URI.parse('test-chat:/peer'), title: constObservable('Peer') });
		const { session: baseSession } = createSession('Session');
		const session: ISession = { ...baseSession, chats: constObservable([main, peer]), mainChat: constObservable(main) };
		const events: string[] = [];
		let refusal: string | undefined;
		const configurationService = new TestConfigurationService({ 'chat.agentHost.moveChats.enabled': true });
		const harness = createListHarness(disposables, [session], instantiationService => {
			instantiationService.stub(IConfigurationService, configurationService);
			// No sessions list view showing: nothing to reveal the new session in, and a refusal is a notification.
			instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
				override isViewVisible() { return false; }
				override getViewWithId() { return null; }
			});
			instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
				override async confirm(confirmation: IConfirmation): Promise<IConfirmationResult> { events.push(`dialog: ${confirmation.message}`); return { confirmed: true }; }
			});
			instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
				override error(message: string) { events.push(`error: ${message}`); }
			});
			instantiationService.stub(ISessionsManagementService, new class extends TestSessionsManagementService {
				override canMoveChat(_session: ISession, chat: IChat): boolean { return chat === peer; }
				override async moveChat(_session: ISession, chat: IChat, destination: ISessionChatMoveTarget): Promise<void> {
					if (refusal) {
						throw new SessionMoveRefusedError(refusal);
					}
					events.push(`move ${chat.title.get()} -> ${destination.kind}`);
				}
			}([session]));
		});
		const promote = (chat: IChat) => harness.instantiationService.invokeFunction(CommandsRegistry.getCommand(PROMOTE_CHAT_TO_SESSION_ACTION_ID)!.handler, { session, chat });

		const results = [await promote(peer)];
		refusal = 'Send a message in this chat before moving it.';
		results.push(await promote(peer));
		refusal = undefined;
		results.push(await promote(main));
		await configurationService.setUserConfiguration('chat.agentHost.moveChats.enabled', false);
		results.push(await promote(peer));

		assert.deepStrictEqual({
			title: item && (typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			group: item?.group,
			order: item?.order,
			shown: {
				enabled: shownWhen(enabled),
				settingOff: shownWhen({ ...enabled, 'config.chat.agentHost.moveChats.enabled': false }),
				aiDisabled: shownWhen({ ...enabled, [ChatContextKeys.enabled.key]: false }),
				notMovable: shownWhen({ ...enabled, 'sessionChatItem.canMove': false }),
			},
			results,
			events,
		}, {
			title: 'Move to New Session',
			group: '2_organize',
			order: 4,
			shown: { enabled: true, settingOff: false, aiDisabled: false, notMovable: false },
			results: [true, false, false, false],
			events: [
				'move Peer -> newSession',
				'error: Could not move \'Peer\'. Send a message in this chat before moving it.',
				// The main chat and a disabled setting don't move.
			],
		});
	});

	test('chat rows expose capability-gated rename, side-open, and deletion', async () => {
		const createChat = (title: string, canRename: boolean, canDelete: boolean, status = SessionStatus.Completed): IChat => upcastPartial<IChat>({
			resource: URI.parse(`test-chat:/${title}`),
			workspace: constObservable(undefined),
			title: constObservable(title),
			updatedAt: constObservable(new Date()),
			status: constObservable(status),
			interactivity: constObservable(ChatInteractivity.Full),
			isArchived: constObservable(false),
			capabilities: constObservable({ canRename, canArchive: true, canDelete }),
			changes: constObservable([]),
			changesets: constObservable([]),
		});
		const main = createChat('Session', true, true);
		const peer = createChat('Peer', true, true);
		const untitled = createChat('New Chat', true, true, SessionStatus.Untitled);
		const nonDeletable = createChat('Read Only', false, false);
		const { session: baseSession } = createSession('Session');
		const session: ISession = {
			...baseSession,
			chats: constObservable([main, peer, untitled, nonDeletable]),
			mainChat: constObservable(main),
		};
		const renameInputs: string[] = [];
		const openedToSide: IChat[] = [];
		const harness = createListHarness(disposables, [session], instantiationService => {
			instantiationService.stub(IQuickInputService, new class extends mock<IQuickInputService>() {
				override async input(options?: { value?: string }): Promise<string | undefined> {
					renameInputs.push(options?.value ?? '');
					return ' Renamed Peer ';
				}
			});
			stubSessionsService(instantiationService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable(undefined);
				readonly gridShown = constObservable([]);
				override readonly slotPanes = testGridPanes(this.gridShown);
				override async canOpenSession(): Promise<boolean> { return true; }
				override showSession(): void { }
				override async openChatToSide(_session: ISession, chatResource: URI): Promise<void> {
					const chat = session.chats.get().find(candidate => candidate.resource.toString() === chatResource.toString());
					if (chat) {
						openedToSide.push(chat);
					}
				}
			});
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getSessionView(): SessionView {
					return upcastPartial<SessionView>({
						openChatToSide: async (resource: URI) => {
							const chat = session.chats.get().find(candidate => candidate.resource.toString() === resource.toString());
							if (chat) {
								openedToSide.push(chat);
							}
						},
					});
				}
			});
		});
		const coreActionIds = new Set([RENAME_CHAT_COMMAND_ID, 'sessions.list.openChatToSide', 'sessions.list.deleteChat']);
		const menuItems = [...MenuRegistry.getMenuItems(Menus.SessionChatItemContext), ...MenuRegistry.getMenuItems(Menus.SessionChatItemOpenIn)]
			.filter(isIMenuItem)
			.filter(item => coreActionIds.has(item.command.id));
		assert.deepStrictEqual(menuItems.map(item => ({
			id: item.command.id,
			title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
			group: item.group,
			order: item.order,
			when: item.when?.serialize(),
		})), [
			{ id: RENAME_CHAT_COMMAND_ID, title: 'Rename...', group: '4_manage', order: 1, when: 'sessionChatItem.canRename && !sessionChatItem.isUntitled' },
			{ id: 'sessions.list.deleteChat', title: 'Delete...', group: '4_manage', order: 2, when: 'sessionChatItem.canDelete' },
			{ id: 'sessions.list.openChatToSide', title: 'Split View', group: 'navigation', order: 1, when: undefined },
		]);
		const deleteToolbarItem = MenuRegistry.getMenuItems(Menus.SessionChatItemToolbar)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'sessions.list.deleteChat');
		assert.deepStrictEqual({
			title: deleteToolbarItem && (typeof deleteToolbarItem.command.title === 'string' ? deleteToolbarItem.command.title : deleteToolbarItem.command.title.value),
			icon: deleteToolbarItem?.command.icon,
			group: deleteToolbarItem?.group,
			order: deleteToolbarItem?.order,
			when: deleteToolbarItem?.when?.serialize(),
		}, {
			title: 'Delete...',
			icon: Codicon.trash,
			group: 'navigation',
			order: 1,
			when: 'sessionChatItem.canDelete && sessionChatItem.isUntitled',
		});
		const chatContext = { session, chat: peer };
		for (const actionId of [RENAME_CHAT_COMMAND_ID, 'sessions.list.openChatToSide', 'sessions.list.deleteChat']) {
			await harness.instantiationService.invokeFunction(CommandsRegistry.getCommand(actionId)!.handler, chatContext);
		}
		const readOnlyContext = { session, chat: nonDeletable };
		await harness.instantiationService.invokeFunction(CommandsRegistry.getCommand('sessions.list.deleteChat')!.handler, { session, chat: untitled });
		await harness.instantiationService.invokeFunction(CommandsRegistry.getCommand(RENAME_CHAT_COMMAND_ID)!.handler, readOnlyContext);
		await harness.instantiationService.invokeFunction(CommandsRegistry.getCommand('sessions.list.deleteChat')!.handler, readOnlyContext);

		assert.deepStrictEqual({
			renameInputs,
			renamedChats: harness.managementService.renamedChats,
			openedToSide,
			deletedChats: harness.managementService.deletedChats,
			deleteChatOptions: harness.managementService.deleteChatOptions,
		}, {
			renameInputs: ['Peer'],
			renamedChats: [{ session, chatResource: peer.resource, title: 'Renamed Peer' }],
			openedToSide: [peer],
			deletedChats: [{ session, chatResource: peer.resource }, { session, chatResource: untitled.resource }],
			deleteChatOptions: [undefined, { skipConfirmation: true }],
		});
	});
});
